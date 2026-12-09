// D2/D4: 0002 마이그레이션의 CHECK/UNIQUE/인덱스 (서비스 코드를 우회한 직접 쓰기에도 DB 가 막는다)
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { filing } from '@/db/schema/filings';
import { llmCall } from '@/db/schema/summaries';
import { createTestDb, truncateAll } from '../../support/db';

const { db, close } = createTestDb();

beforeEach(async () => truncateAll(db));
afterAll(async () => close());

const pgCode = (err: unknown) => {
  const e = err as { code?: string; cause?: { code?: string } };
  return e.code ?? e.cause?.code;
};
const expectPg = async (promise: Promise<unknown>, code: string, constraint?: string) => {
  const err = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err, `DB 오류가 나야 합니다 (${code})`).toBeDefined();
  expect(pgCode(err)).toBe(code);
  if (constraint) {
    const e = err as { constraint?: string; cause?: { constraint?: string } };
    expect(e.constraint ?? e.cause?.constraint).toBe(constraint);
  }
};

const llm = (over: Partial<typeof llmCall.$inferInsert> = {}): typeof llmCall.$inferInsert => ({
  calledAt: new Date('2026-03-02T00:00:00.000Z'),
  kstDate: '2026-03-02',
  purpose: 'filing_summary',
  rceptNo: '20260302000001',
  provider: 'mock',
  status: 'succeeded',
  ...over,
});

describe('llm_call', () => {
  it('filing_summary 호출은 rcept_no 가 필수다 (NULL 이면 부분 유니크가 중복을 못 막으므로)', async () => {
    await expectPg(
      db.insert(llmCall).values(llm({ rceptNo: null })),
      '23514',
      'llm_call_filing_summary_rcept_chk',
    );
    expect(await db.select().from(llmCall)).toHaveLength(0);
  });

  it('다른 용도(예: Phase 2 qa_answer)는 rcept_no 없이도, 여러 건도 허용된다 (용도 enum CHECK 없음)', async () => {
    await db
      .insert(llmCall)
      .values([
        llm({ purpose: 'qa_answer' as never, rceptNo: null }),
        llm({ purpose: 'qa_answer' as never, rceptNo: null }),
        llm({ purpose: 'qa_answer' as never, rceptNo: '20260302000001' }),
      ]);
    expect(await db.select().from(llmCall)).toHaveLength(3);
  });

  it.each(['pending', 'succeeded', 'failed'])('상태 %s 는 허용된다', async (status) => {
    await db
      .insert(llmCall)
      .values(llm({ status: status as never, rceptNo: `2026030200${status.length}001` }));
    expect(await db.select().from(llmCall)).toHaveLength(1);
  });

  it.each(['ok', 'error', '', 'SUCCEEDED', 'cap_exceeded'])(
    '잘못된 상태 %j 는 거부된다',
    async (status) => {
      await expectPg(
        db.insert(llmCall).values(llm({ status: status as never })),
        '23514',
        'llm_call_status_chk',
      );
    },
  );

  it('같은 rcept_no 의 filing_summary 호출을 한 번 더 넣으면 유니크 위반 (AC22: rcept_no 당 최대 1회)', async () => {
    await db.insert(llmCall).values(llm());
    await expectPg(
      db.insert(llmCall).values(llm({ status: 'failed' })),
      '23505',
      'llm_call_filing_summary_uq',
    );
    expect(await db.select().from(llmCall)).toHaveLength(1);
  });

  it('다른 rcept_no 이거나 다른 용도이면 같은 rcept_no 도 허용된다', async () => {
    await db.insert(llmCall).values(llm());
    await db.insert(llmCall).values(llm({ rceptNo: '20260302000002' }));
    await db.insert(llmCall).values(llm({ purpose: 'qa_answer' as never }));
    expect(await db.select().from(llmCall)).toHaveLength(3);
  });

  it('동시에 같은 rcept_no 로 2건을 넣으면 정확히 1건만 성공한다', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () => db.insert(llmCall).values(llm())),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results) if (r.status === 'rejected') expect(pgCode(r.reason)).toBe('23505');
  });
});

describe('filing', () => {
  const row = (over: Partial<typeof filing.$inferInsert> = {}): typeof filing.$inferInsert => ({
    rceptNo: '20260302000001',
    corpCode: '00126380',
    corpName: '삼성전자',
    stockCode: '005930',
    corpCls: 'Y',
    reportNm: '주요사항보고서',
    baseReportNm: '주요사항보고서',
    category: '기타',
    classifierVersion: 1,
    rceptDt: '2026-03-02',
    firstSeenAt: new Date('2026-03-02T00:00:00.000Z'),
    raw: {},
    ...over,
  });

  it('올바른 값(숫자/영숫자 종목코드, 시장 구분 Y/K/N/E, NULL)은 허용된다', async () => {
    let n = 1;
    for (const [stockCode, corpCls] of [
      ['005930', 'Y'],
      ['0001A0', 'K'],
      ['9999A9', 'N'],
      [null, 'E'],
      [null, null],
    ] as const) {
      await db.insert(filing).values(row({ rceptNo: `2026030200000${n++}`, stockCode, corpCls }));
    }
    expect(await db.select().from(filing)).toHaveLength(5);
  });

  it.each(['X', 'y', '1', ' ', 'YK'])('잘못된 corp_cls %j 는 거부된다', async (corpCls) => {
    await expectPg(
      db.insert(filing).values(row({ corpCls: corpCls as never })),
      // 'YK' 는 char(1) 길이 초과(22001), 나머지는 CHECK 위반(23514)
      corpCls === 'YK' ? '22001' : '23514',
    );
  });

  it.each(['12345', 'abc123', '00-001', 'ABC12!', '가나다라마바'])(
    '잘못된 stock_code %j 는 거부된다 (영숫자 대문자 6자만)',
    async (stockCode) => {
      await expectPg(
        db.insert(filing).values(row({ stockCode })),
        '23514',
        'filing_stock_code_chk',
      );
    },
  );

  it('공백만 있는 stock_code(" ")는 거부된다 (수집 시 NULL 로 정규화해야 한다)', async () => {
    await expectPg(
      db.insert(filing).values(row({ stockCode: ' ' })),
      '23514',
      'filing_stock_code_chk',
    );
  });

  it('stock_code 컬럼은 corp 와 같은 char(6) 이다', async () => {
    const cols = (
      await db.execute(sql`
        SELECT table_name, character_maximum_length AS len FROM information_schema.columns
        WHERE column_name = 'stock_code' AND table_name IN ('corp', 'filing')`)
    ).rows as Array<{ table_name: string; len: number }>;
    expect(Object.fromEntries(cols.map((c) => [c.table_name, Number(c.len)]))).toEqual({
      corp: 6,
      filing: 6,
    });
  });
});

describe('인덱스와 제약 존재 확인', () => {
  const names = async (table: string, kind: 'index' | 'constraint') => {
    const q =
      kind === 'index'
        ? sql`SELECT indexname AS n FROM pg_indexes WHERE tablename = ${table}`
        : sql`SELECT conname AS n FROM pg_constraint WHERE conrelid = ${table}::regclass`;
    return (await db.execute(q)).rows.map((r) => (r as { n: string }).n);
  };

  it('login_attempt: 실패 기록 전용 부분 인덱스(전역 상한 집계용)', async () => {
    expect(await names('login_attempt', 'index')).toEqual(
      expect.arrayContaining(['login_attempt_failed_time_idx', 'login_attempt_ip_time_idx']),
    );
    const def = (
      await db.execute(
        sql`SELECT indexdef FROM pg_indexes WHERE indexname = 'login_attempt_failed_time_idx'`,
      )
    ).rows[0] as { indexdef: string };
    expect(def.indexdef).toMatch(/WHERE/i);
    expect(def.indexdef).toMatch(/success/i);
  });

  it('filing: poll_run 삭제 시 전체 스캔을 피하는 first_seen_poll_run_id 인덱스', async () => {
    expect(await names('filing', 'index')).toContain('filing_first_seen_poll_run_idx');
  });

  it('CHECK 이름이 계획한 대로 존재한다', async () => {
    expect(await names('llm_call', 'constraint')).toEqual(
      expect.arrayContaining(['llm_call_filing_summary_rcept_chk', 'llm_call_status_chk']),
    );
    expect(await names('filing', 'constraint')).toEqual(
      expect.arrayContaining(['filing_stock_code_chk', 'filing_corp_cls_chk']),
    );
  });
});

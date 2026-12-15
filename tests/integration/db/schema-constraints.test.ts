// D2/D4: 0002 마이그레이션의 CHECK/UNIQUE/인덱스 (서비스 코드를 우회한 직접 쓰기에도 DB 가 막는다)
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { filingDocument } from '@/db/schema/documents';
import { filing } from '@/db/schema/filings';
import { corp } from '@/db/schema/master';
import { report, reportChunk, reportDiscoveryState } from '@/db/schema/reports';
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

describe('filing.origin (0007)', () => {
  const base = (
    rceptNo: string,
    over: Partial<typeof filing.$inferInsert> = {},
  ): typeof filing.$inferInsert => ({
    rceptNo,
    corpCode: '00126380',
    corpName: '삼성전자',
    reportNm: '사업보고서 (2024.12)',
    baseReportNm: '사업보고서',
    category: 'periodic_report',
    classifierVersion: 1,
    rceptDt: '2026-03-02',
    firstSeenAt: new Date('2026-03-02T00:00:00.000Z'),
    raw: {},
    ...over,
  });

  it('origin 을 생략하면 list 가 기본값이다 (Phase 1 삽입 호환)', async () => {
    await db.insert(filing).values(base('20260302000001'));
    expect((await db.select().from(filing))[0]!.origin).toBe('list');
  });

  it.each(['list', 'report_discovery'] as const)('origin %s 는 허용된다', async (origin) => {
    await db.insert(filing).values(base('20260302000001', { origin }));
    expect((await db.select().from(filing))[0]!.origin).toBe(origin);
  });

  it.each(['', 'LIST', 'discovery', 'poll', 'report'])(
    '잘못된 origin %j 는 거부된다',
    async (origin) => {
      await expectPg(
        db.insert(filing).values(base('20260302000001', { origin: origin as never })),
        '23514',
        'filing_origin_chk',
      );
    },
  );

  it('origin 은 NOT NULL 이다', async () => {
    await expectPg(
      db.execute(sql`
        INSERT INTO filing (rcept_no, corp_code, corp_name, report_nm, base_report_nm, category, classifier_version, rcept_dt, first_seen_at, raw, origin)
        VALUES ('20260302000001', '00126380', 'x', 'x', 'x', 'c', 1, '2026-03-02', now(), '{}'::jsonb, NULL)`),
      '23502',
    );
  });
});

describe('report (0007)', () => {
  const doc = async (rceptNo: string) => {
    await db.insert(filing).values({
      rceptNo,
      corpCode: '00126380',
      corpName: '삼성전자',
      reportNm: '사업보고서 (2024.12)',
      baseReportNm: '사업보고서',
      category: 'periodic_report',
      classifierVersion: 1,
      rceptDt: '2026-03-02',
      firstSeenAt: new Date('2026-03-02T00:00:00.000Z'),
      raw: {},
      origin: 'report_discovery',
    });
    await db.insert(filingDocument).values({ rceptNo, status: 'pending' });
    return rceptNo;
  };
  const at = new Date('2026-03-02T00:00:00.000Z');
  const row = (
    rceptNo: string,
    over: Partial<typeof report.$inferInsert> = {},
  ): typeof report.$inferInsert => ({
    rceptNo,
    corpCode: '00126380',
    fiscalPeriod: '2024.12',
    discoveredAt: at,
    updatedAt: at,
    ...over,
  });

  it('기본값: is_current true, index_status waiting_source, error_code·superseded_at NULL', async () => {
    await doc('20260302000001');
    await db.insert(report).values(row('20260302000001'));
    const [r] = await db.select().from(report);
    expect(r).toMatchObject({
      isCurrent: true,
      indexStatus: 'waiting_source',
      errorCode: null,
      supersededAt: null,
    });
    expect(r!.id).toBeGreaterThan(0);
  });

  it.each(['waiting_source', 'queued', 'indexing', 'ready', 'failed'] as const)(
    '색인 상태 %s 는 허용된다',
    async (indexStatus) => {
      await doc('20260302000001');
      // ready 는 색인 메타데이터가 필요하다 (0008 의 report_ready_chk, P2-7)
      const meta =
        indexStatus === 'ready' ? { chunkCount: 1, embedModel: 'bge-m3', indexedAt: at } : {};
      await db.insert(report).values(row('20260302000001', { indexStatus, ...meta }));
      expect((await db.select().from(report))[0]!.indexStatus).toBe(indexStatus);
    },
  );

  it.each(['', 'pending', 'READY', 'done', 'fetched'])(
    '잘못된 색인 상태 %j 는 거부된다 (닫힌 집합)',
    async (indexStatus) => {
      await doc('20260302000001');
      await expectPg(
        db.insert(report).values(row('20260302000001', { indexStatus: indexStatus as never })),
        '23514',
        'report_index_status_chk',
      );
    },
  );

  it.each(['1234567', 'abcdefgh', '0012638a', '0012-380'])(
    '잘못된 corp_code %j 는 거부된다 (숫자 8자리)',
    async (corpCode) => {
      await doc('20260302000001');
      await expectPg(
        db.insert(report).values(row('20260302000001', { corpCode })),
        // 7자는 char(8) 로 공백 채움 → CHECK 위반, 나머지는 CHECK 위반
        '23514',
        'report_corp_code_chk',
      );
    },
  );

  it.each(['2024.12', '2025.03', '1999.01', '2030.09'])(
    'fiscal_period %s 는 허용된다',
    async (fiscalPeriod) => {
      await doc('20260302000001');
      await db.insert(report).values(row('20260302000001', { fiscalPeriod }));
      expect(await db.select().from(report)).toHaveLength(1);
    },
  );

  it.each(['2024.13', '2024.00', '2024-12', '24.12', '2024.1', '202412', 'abcd.12'])(
    '잘못된 fiscal_period %j 는 거부된다',
    async (fiscalPeriod) => {
      await doc('20260302000001');
      const err = await db
        .insert(report)
        .values(row('20260302000001', { fiscalPeriod }))
        .then(
          () => undefined,
          (e: unknown) => e,
        );
      expect(err).toBeDefined();
      // 길이 초과(22001)이거나 CHECK 위반(23514)
      expect(['22001', '23514']).toContain(pgCode(err));
    },
  );

  it('fiscal_period 정규식은 CHECK 가 막는다 (길이 7자 형식 오류)', async () => {
    await doc('20260302000001');
    await expectPg(
      db.insert(report).values(row('20260302000001', { fiscalPeriod: '2024.13' })),
      '23514',
      'report_fiscal_period_chk',
    );
  });

  it('rcept_no 는 filing_document 를 참조한다 (원문 행이 없으면 FK 위반)', async () => {
    await expectPg(db.insert(report).values(row('20260302000009')), '23503');
  });

  it('원문 행이 있는 보고서의 filing_document 는 삭제할 수 없다 (CASCADE 없음)', async () => {
    await doc('20260302000001');
    await db.insert(report).values(row('20260302000001'));
    await expectPg(db.delete(filingDocument).where(sql`rcept_no = '20260302000001'`), '23503');
  });

  it('rcept_no 는 유니크하다 (한 접수번호당 보고서 1행)', async () => {
    await doc('20260302000001');
    await db.insert(report).values(row('20260302000001', { isCurrent: false }));
    await expectPg(
      db.insert(report).values(row('20260302000001', { isCurrent: false })),
      '23505',
      'report_rcept_no_uq',
    );
  });

  describe('report_current_uq: 회사·사업연도당 현재 버전은 1개', () => {
    it('같은 회사·사업연도에 현재 버전 둘은 거부된다', async () => {
      await doc('20260302000001');
      await doc('20260302000002');
      await db.insert(report).values(row('20260302000001'));
      await expectPg(db.insert(report).values(row('20260302000002')), '23505', 'report_current_uq');
    });

    it('이전 버전(is_current=false)은 여러 개 있어도 된다', async () => {
      await doc('20260302000001');
      await doc('20260302000002');
      await doc('20260302000003');
      await db
        .insert(report)
        .values([
          row('20260302000001', { isCurrent: false }),
          row('20260302000002', { isCurrent: false }),
          row('20260302000003'),
        ]);
      expect(await db.select().from(report)).toHaveLength(3);
    });

    it('사업연도가 다르거나 회사가 다르면 각각 현재 버전을 가질 수 있다', async () => {
      await doc('20260302000001');
      await doc('20260302000002');
      await doc('20260302000003');
      await db
        .insert(report)
        .values([
          row('20260302000001', { fiscalPeriod: '2024.12' }),
          row('20260302000002', { fiscalPeriod: '2023.12' }),
          row('20260302000003', { fiscalPeriod: '2024.12', corpCode: '00356361' }),
        ]);
      expect(await db.select().from(report)).toHaveLength(3);
    });

    it('이전 버전을 내린 뒤에야 새 현재 버전을 넣을 수 있다 (같은 트랜잭션의 대체 순서)', async () => {
      await doc('20260302000001');
      await doc('20260302000002');
      await db.insert(report).values(row('20260302000001'));
      await db.transaction(async (tx) => {
        await tx.execute(
          sql`UPDATE report SET is_current = false WHERE rcept_no = '20260302000001'`,
        );
        await tx.insert(report).values(row('20260302000002'));
      });
      const rows = await db.select().from(report).orderBy(report.id);
      expect(rows.map((r) => r.isCurrent)).toEqual([false, true]);
    });

    it('동시에 같은 연도의 현재 버전을 넣으면 정확히 하나만 성공한다', async () => {
      await doc('20260302000001');
      await doc('20260302000002');
      const results = await Promise.allSettled([
        db.insert(report).values(row('20260302000001')),
        db.insert(report).values(row('20260302000002')),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      for (const r of results) if (r.status === 'rejected') expect(pgCode(r.reason)).toBe('23505');
    });
  });
});

/** 1024차원 벡터 리터럴 (모든 값 v) */
const vec = (dims = 1024, v = 0.5) => `[${Array.from({ length: dims }, () => v).join(',')}]`;

describe('report (0008): 색인 메타데이터와 ready 보장 (M2-1, P2-7)', () => {
  const doc = async (rceptNo: string) => {
    await db.insert(filing).values({
      rceptNo,
      corpCode: '00126380',
      corpName: '삼성전자',
      reportNm: '사업보고서 (2024.12)',
      baseReportNm: '사업보고서',
      category: 'periodic_report',
      classifierVersion: 1,
      rceptDt: '2026-03-02',
      firstSeenAt: new Date('2026-03-02T00:00:00.000Z'),
      raw: {},
      origin: 'report_discovery',
    });
    await db.insert(filingDocument).values({ rceptNo, status: 'fetched' });
    return rceptNo;
  };
  const at = new Date('2026-03-02T00:00:00.000Z');
  const row = (
    rceptNo: string,
    over: Partial<typeof report.$inferInsert> = {},
  ): typeof report.$inferInsert => ({
    rceptNo,
    corpCode: '00126380',
    fiscalPeriod: '2024.12',
    discoveredAt: at,
    updatedAt: at,
    ...over,
  });

  it('새 열 4개는 기본값 NULL 이다', async () => {
    await doc('20260302000001');
    await db.insert(report).values(row('20260302000001'));
    const [r] = await db.select().from(report);
    expect(r).toMatchObject({
      chunkCount: null,
      chunkerVersion: null,
      embedModel: null,
      indexedAt: null,
    });
  });

  it.each([
    ['chunk_count 없음', { embedModel: 'bge-m3', indexedAt: at }],
    ['embed_model 없음', { chunkCount: 3, indexedAt: at }],
    ['indexed_at 없음', { chunkCount: 3, embedModel: 'bge-m3' }],
    ['메타데이터 전부 없음', {}],
  ] as const)('ready 인데 %s 이면 거부된다 (report_ready_chk)', async (_name, meta) => {
    await doc('20260302000001');
    await expectPg(
      db.insert(report).values(row('20260302000001', { indexStatus: 'ready', ...meta })),
      '23514',
      'report_ready_chk',
    );
  });

  it('ready 는 chunk_count 0 이어도 메타데이터가 모두 있으면 DB 는 허용한다 (0청크 방지는 작업이 맡는다)', async () => {
    await doc('20260302000001');
    await db.insert(report).values(
      row('20260302000001', {
        indexStatus: 'ready',
        chunkCount: 0,
        embedModel: 'bge-m3',
        indexedAt: at,
      }),
    );
    expect((await db.select().from(report))[0]!.chunkCount).toBe(0);
  });

  it('ready 가 아닌 상태는 메타데이터 없이도 허용되고, 기존 ready 를 메타데이터 제거로 만들 수 없다', async () => {
    await doc('20260302000001');
    await db.insert(report).values(
      row('20260302000001', {
        indexStatus: 'ready',
        chunkCount: 2,
        embedModel: 'bge-m3',
        indexedAt: at,
      }),
    );
    // ready 인 채로 embed_model 을 지우면 거부
    await expectPg(
      db.execute(sql`UPDATE report SET embed_model = NULL WHERE rcept_no = '20260302000001'`),
      '23514',
      'report_ready_chk',
    );
    // 상태를 queued 로 돌리면서 메타데이터를 지우는 것은 허용
    await db.execute(
      sql`UPDATE report SET index_status = 'queued', embed_model = NULL, indexed_at = NULL, chunk_count = NULL WHERE rcept_no = '20260302000001'`,
    );
    expect((await db.select().from(report))[0]).toMatchObject({
      indexStatus: 'queued',
      embedModel: null,
    });
  });

  it('chunk_count 는 0 이상이다 (report_chunk_count_chk)', async () => {
    await doc('20260302000001');
    await expectPg(
      db.insert(report).values(row('20260302000001', { chunkCount: -1 })),
      '23514',
      'report_chunk_count_chk',
    );
  });
});

describe('report_chunk (0008): 제약·FK·인덱스·벡터 (M2-1)', () => {
  const at = new Date('2026-03-02T00:00:00.000Z');
  const addReport = async (rceptNo = '20260302000001', period = '2024.12') => {
    await db.insert(filing).values({
      rceptNo,
      corpCode: '00126380',
      corpName: '삼성전자',
      reportNm: '사업보고서 (2024.12)',
      baseReportNm: '사업보고서',
      category: 'periodic_report',
      classifierVersion: 1,
      rceptDt: '2026-03-02',
      firstSeenAt: at,
      raw: {},
      origin: 'report_discovery',
    });
    await db.insert(filingDocument).values({ rceptNo, status: 'fetched' });
    const [r] = await db
      .insert(report)
      .values({
        rceptNo,
        corpCode: '00126380',
        fiscalPeriod: period,
        discoveredAt: at,
        updatedAt: at,
      })
      .returning({ id: report.id });
    return r!.id;
  };
  const chunk = (
    reportId: number,
    over: Partial<typeof reportChunk.$inferInsert> = {},
  ): typeof reportChunk.$inferInsert => ({
    reportId,
    chunkNo: 0,
    fileName: 'a.xml',
    startSeq: 0,
    endSeq: 0,
    body: '본문',
    ...over,
  });

  it('기본값: heading_path 는 빈 배열, table_context·임베딩 세 열은 NULL 이다', async () => {
    const id = await addReport();
    await db.insert(reportChunk).values(chunk(id));
    const [c] = await db.select().from(reportChunk);
    expect(c).toMatchObject({
      headingPath: [],
      tableContext: null,
      embedding: null,
      embeddingModel: null,
      embeddedAt: null,
    });
  });

  it('(report_id, chunk_no) 는 기본 키다 (같은 번호 중복 거부)', async () => {
    const id = await addReport();
    await db.insert(reportChunk).values(chunk(id));
    await expectPg(
      db.insert(reportChunk).values(chunk(id, { body: '다른 본문' })),
      '23505',
      'report_chunk_report_id_chunk_no_pk',
    );
    await db.insert(reportChunk).values(chunk(id, { chunkNo: 1 })); // 다른 번호는 허용
  });

  it.each([
    ['chunk_no < 0', { chunkNo: -1 }, 'report_chunk_no_chk'],
    ['start_seq < 0', { startSeq: -1, endSeq: 0 }, 'report_chunk_seq_chk'],
    ['end_seq < start_seq', { startSeq: 5, endSeq: 4 }, 'report_chunk_seq_chk'],
    ['빈 body', { body: '' }, 'report_chunk_body_chk'],
  ] as const)('%s 는 거부된다', async (_name, over, constraint) => {
    const id = await addReport();
    await expectPg(db.insert(reportChunk).values(chunk(id, over)), '23514', constraint);
  });

  it('start_seq == end_seq (문단 1개 청크) 는 허용된다', async () => {
    const id = await addReport();
    await db.insert(reportChunk).values(chunk(id, { startSeq: 7, endSeq: 7 }));
    expect(await db.select().from(reportChunk)).toHaveLength(1);
  });

  it('임베딩 세 열은 모두 NULL 이거나 모두 값이 있어야 한다 (report_chunk_embedding_chk)', async () => {
    const id = await addReport();
    const v = vec();
    const ins = (cols: string, vals: string) =>
      db.execute(
        sql.raw(
          `INSERT INTO report_chunk (report_id, chunk_no, file_name, start_seq, end_seq, body, ${cols}) VALUES (${id}, 0, 'a.xml', 0, 0, 'b', ${vals})`,
        ),
      );
    await expectPg(ins('embedding', `'${v}'`), '23514', 'report_chunk_embedding_chk');
    await expectPg(
      ins('embedding, embedding_model', `'${v}', 'bge-m3'`),
      '23514',
      'report_chunk_embedding_chk',
    );
    await expectPg(
      ins('embedding_model, embedded_at', `'bge-m3', now()`),
      '23514',
      'report_chunk_embedding_chk',
    );
    await expectPg(ins('embedded_at', 'now()'), '23514', 'report_chunk_embedding_chk');
    // 모두 값이 있으면 허용
    await ins('embedding, embedding_model, embedded_at', `'${v}', 'bge-m3', now()`);
    const res = await db.execute(sql`SELECT vector_dims(embedding) AS d FROM report_chunk`);
    expect((res.rows[0] as { d: number }).d).toBe(1024);
  });

  it.each([1023, 1025, 768])('vector(1024) 열은 %i 차원 벡터를 거부한다', async (dims) => {
    const id = await addReport();
    const err = await db
      .execute(
        sql.raw(
          `INSERT INTO report_chunk (report_id, chunk_no, file_name, start_seq, end_seq, body, embedding, embedding_model, embedded_at)
           VALUES (${id}, 0, 'a.xml', 0, 0, 'b', '${vec(dims)}', 'bge-m3', now())`,
        ),
      )
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    expect(err).toBeDefined();
    expect(
      String((err as Error).message + String((err as { cause?: Error }).cause?.message)),
    ).toMatch(/expected 1024 dimensions/);
    expect(await db.select().from(reportChunk)).toHaveLength(0);
  });

  it('NaN 벡터는 거부된다', async () => {
    const id = await addReport();
    const err = await db
      .execute(
        sql.raw(
          `INSERT INTO report_chunk (report_id, chunk_no, file_name, start_seq, end_seq, body, embedding, embedding_model, embedded_at)
           VALUES (${id}, 0, 'a.xml', 0, 0, 'b', '[${Array.from({ length: 1024 }, (_, i) => (i === 0 ? 'NaN' : '0.1')).join(',')}]', 'bge-m3', now())`,
        ),
      )
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    expect(err).toBeDefined();
  });

  it('report_id 는 report 를 참조한다 (없는 보고서는 FK 위반)', async () => {
    await expectPg(db.insert(reportChunk).values(chunk(999999)), '23503');
  });

  it('보고서를 지우면 그 청크도 함께 지워진다 (ON DELETE CASCADE), 다른 보고서의 청크는 남는다', async () => {
    const a = await addReport('20260302000001', '2024.12');
    const b = await addReport('20260302000002', '2023.12');
    await db.insert(reportChunk).values([chunk(a, { chunkNo: 0 }), chunk(a, { chunkNo: 1 })]);
    await db.insert(reportChunk).values(chunk(b));
    await db.execute(sql`DELETE FROM report WHERE id = ${a}`);
    const left = await db.select().from(reportChunk);
    expect(left).toHaveLength(1);
    expect(left[0]!.reportId).toBe(b);
  });

  it('인덱스는 기본 키뿐이다 (본문 trgm GIN 은 0010 에서 삭제, HNSW·IVFFlat 없음, ADR-054·ADR-082)', async () => {
    const rows = (
      await db.execute(
        sql`SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'report_chunk' ORDER BY indexname`,
      )
    ).rows as Array<{ indexname: string; indexdef: string }>;
    expect(rows.map((r) => r.indexname)).toEqual(['report_chunk_report_id_chunk_no_pk']);
    expect(rows.some((r) => /gin_trgm_ops|report_chunk_body_trgm_idx/.test(r.indexdef))).toBe(
      false,
    );
    const pk = rows.find((r) => r.indexname === 'report_chunk_report_id_chunk_no_pk')!;
    expect(pk.indexdef).toMatch(/UNIQUE INDEX .* USING btree \(report_id, chunk_no\)/);
    expect(rows.some((r) => /hnsw|ivfflat/i.test(r.indexdef))).toBe(false);
    // 같은 이름의 제약이 모두 있다
    const cons = (
      await db.execute(
        sql`SELECT conname FROM pg_constraint WHERE conrelid = 'report_chunk'::regclass`,
      )
    ).rows.map((r) => (r as { conname: string }).conname);
    expect(cons).toEqual(
      expect.arrayContaining([
        'report_chunk_no_chk',
        'report_chunk_seq_chk',
        'report_chunk_body_chk',
        'report_chunk_embedding_chk',
        'report_chunk_report_id_report_id_fk',
        'report_chunk_report_id_chunk_no_pk',
      ]),
    );
  });

  it('embedding 열 타입은 vector(1024) 이다', async () => {
    const res = await db.execute(
      sql`SELECT format_type(atttypid, atttypmod) AS t FROM pg_attribute WHERE attrelid = 'report_chunk'::regclass AND attname = 'embedding'`,
    );
    expect((res.rows[0] as { t: string }).t).toBe('vector(1024)');
  });

  it('trigram 키워드 검색이 한글 본문에서 동작한다 (M3 하이브리드의 키워드 경로 전제)', async () => {
    const id = await addReport();
    await db
      .insert(reportChunk)
      .values([
        chunk(id, { chunkNo: 0, body: '연구개발비용은 매출액 대비 비율로 표시한다' }),
        chunk(id, { chunkNo: 1, body: '임직원 현황과 평균 근속연수' }),
      ]);
    const res = await db.execute(
      sql`SELECT chunk_no FROM report_chunk WHERE report_id = ${id} AND body ILIKE '%연구개발%'`,
    );
    expect(res.rows).toEqual([{ chunk_no: 0 }]);
  });
});

describe('report_discovery_state (0007)', () => {
  it('corp 를 참조한다 (없는 회사는 FK 위반)', async () => {
    await expectPg(db.insert(reportDiscoveryState).values({ corpCode: '00126380' }), '23503');
    await db.insert(corp).values({ corpCode: '00126380', corpName: '삼성전자' });
    await db.insert(reportDiscoveryState).values({ corpCode: '00126380' });
    const [r] = await db.select().from(reportDiscoveryState);
    expect(r).toMatchObject({
      consecutiveFailures: 0,
      lastAttemptAt: null,
      lastSuccessAt: null,
      lastErrorClass: null,
    });
  });

  it('corp_code 는 기본 키다 (회사당 1행)', async () => {
    await db.insert(corp).values({ corpCode: '00126380', corpName: '삼성전자' });
    await db.insert(reportDiscoveryState).values({ corpCode: '00126380' });
    await expectPg(db.insert(reportDiscoveryState).values({ corpCode: '00126380' }), '23505');
  });

  it('consecutive_failures 는 0 이상이다', async () => {
    await db.insert(corp).values({ corpCode: '00126380', corpName: '삼성전자' });
    await expectPg(
      db.insert(reportDiscoveryState).values({ corpCode: '00126380', consecutiveFailures: -1 }),
      '23514',
      'report_discovery_state_consecutive_failures_chk',
    );
    await db.insert(reportDiscoveryState).values({ corpCode: '00126380', consecutiveFailures: 0 });
    expect(await db.select().from(reportDiscoveryState)).toHaveLength(1);
  });
});

describe('0007 객체 존재 확인', () => {
  it('report·report_discovery_state 테이블, report_current_uq 부분 유니크 인덱스, filing_origin_chk 가 있다', async () => {
    const tables = (
      await db.execute(
        sql`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('report', 'report_discovery_state')`,
      )
    ).rows as Array<{ tablename: string }>;
    expect(tables.map((t) => t.tablename).sort()).toEqual(['report', 'report_discovery_state']);
    const idx = (
      await db.execute(sql`SELECT indexdef FROM pg_indexes WHERE indexname = 'report_current_uq'`)
    ).rows as Array<{ indexdef: string }>;
    expect(idx).toHaveLength(1);
    expect(idx[0]!.indexdef).toMatch(/CREATE UNIQUE INDEX report_current_uq ON public\.report/);
    expect(idx[0]!.indexdef).toMatch(/\(corp_code, fiscal_period\)/);
    expect(idx[0]!.indexdef).toMatch(/WHERE is_current/);
    const cons = (
      await db.execute(
        sql`SELECT conname FROM pg_constraint WHERE conrelid IN ('report'::regclass, 'report_discovery_state'::regclass, 'filing'::regclass)`,
      )
    ).rows as Array<{ conname: string }>;
    expect(cons.map((c) => c.conname)).toEqual(
      expect.arrayContaining([
        'filing_origin_chk',
        'report_corp_code_chk',
        'report_fiscal_period_chk',
        'report_index_status_chk',
        'report_rcept_no_uq',
        'report_discovery_state_consecutive_failures_chk',
      ]),
    );
  });

  it('vector 확장이 설치되어 있다 (0007 의 CREATE EXTENSION)', async () => {
    const res = await db.execute(sql`SELECT extname FROM pg_extension WHERE extname = 'vector'`);
    expect(res.rows).toHaveLength(1);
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

// M3 (0003_llm_settings): 서비스 코드를 우회한 직접 쓰기에도 DB 가 막는다
describe('llm_settings (0003)', () => {
  it('허용된 활성 제공자는 저장되고 mock·알 수 없는 값은 CHECK 로 거부된다', async () => {
    for (const p of ['none', 'ollama', 'anthropic', 'openai']) {
      await db.execute(sql`DELETE FROM llm_settings`);
      await db.execute(sql`INSERT INTO llm_settings (id, active_provider) VALUES (1, ${p})`);
    }
    for (const bad of ['mock', 'gpt', '']) {
      await db.execute(sql`DELETE FROM llm_settings`);
      await expectPg(
        db.execute(sql`INSERT INTO llm_settings (id, active_provider) VALUES (1, ${bad})`),
        '23514',
        'llm_settings_active_provider_chk',
      );
    }
  });

  it('싱글턴: id 가 1 이 아니면 거부되고, 같은 id 의 두 번째 행은 PK 로 거부된다', async () => {
    await expectPg(
      db.execute(sql`INSERT INTO llm_settings (id, active_provider) VALUES (2, 'none')`),
      '23514',
      'llm_settings_singleton_chk',
    );
    await db.execute(sql`INSERT INTO llm_settings (id, active_provider) VALUES (1, 'none')`);
    await expectPg(
      db.execute(sql`INSERT INTO llm_settings (id, active_provider) VALUES (1, 'ollama')`),
      '23505',
    );
  });

  it('active_provider 는 NOT NULL', async () => {
    await expectPg(db.execute(sql`INSERT INTO llm_settings (id) VALUES (1)`), '23502');
  });
});

describe('llm_provider_config (0003)', () => {
  const iv = '\\x' + '11'.repeat(12);
  const tag = '\\x' + '22'.repeat(16);
  const ct = '\\x' + '33'.repeat(30);
  const KEY_ID = '0123456789abcdef';

  /** 키 컬럼 7개를 모두 채운 INSERT (일부만 덮어써 CHECK 를 검증한다) */
  const insertKey = (
    over: Partial<{
      provider: string;
      iv: string;
      tag: string;
      ct: string;
      version: number;
      keyId: string;
      last4: string;
    }> = {},
  ) => {
    const v = {
      provider: 'anthropic',
      iv,
      tag,
      ct,
      version: 1,
      keyId: KEY_ID,
      last4: 'abcd',
      ...over,
    };
    return db.execute(sql`
      INSERT INTO llm_provider_config
        (provider, api_key_ciphertext, api_key_iv, api_key_tag, api_key_version, api_key_key_id, api_key_last4, api_key_updated_at)
      VALUES (${v.provider}, ${v.ct}::bytea, ${v.iv}::bytea, ${v.tag}::bytea, ${v.version}, ${v.keyId}, ${v.last4}, now())
    `);
  };

  it('제공자는 ollama/anthropic/openai 만 허용한다', async () => {
    for (const p of ['ollama', 'anthropic', 'openai']) {
      await db.execute(sql`INSERT INTO llm_provider_config (provider) VALUES (${p})`);
    }
    await expectPg(
      db.execute(sql`INSERT INTO llm_provider_config (provider) VALUES ('mock')`),
      '23514',
      'llm_provider_config_provider_chk',
    );
    await expectPg(
      db.execute(sql`INSERT INTO llm_provider_config (provider) VALUES ('anthropic')`),
      '23505',
    );
  });

  it('기본값: revision 0, 모델·키·테스트 결과 없음', async () => {
    await db.execute(sql`INSERT INTO llm_provider_config (provider) VALUES ('openai')`);
    const row = (await db.execute(sql`SELECT * FROM llm_provider_config`)).rows[0] as Record<
      string,
      unknown
    >;
    expect(row.revision).toBe(0);
    expect(row.model).toBeNull();
    expect(row.api_key_ciphertext).toBeNull();
    expect(row.last_test_at).toBeNull();
  });

  it('모델 길이: 1–200자 또는 NULL (빈 문자열·201자 거부)', async () => {
    await db.execute(sql`INSERT INTO llm_provider_config (provider, model) VALUES ('openai', 'a')`);
    await db.execute(
      sql`INSERT INTO llm_provider_config (provider, model) VALUES ('anthropic', ${'a'.repeat(200)})`,
    );
    await expectPg(
      db.execute(sql`INSERT INTO llm_provider_config (provider, model) VALUES ('ollama', '')`),
      '23514',
      'llm_provider_config_model_len_chk',
    );
    await expectPg(
      db.execute(
        sql`UPDATE llm_provider_config SET model = ${'a'.repeat(201)} WHERE provider = 'openai'`,
      ),
      '23514',
      'llm_provider_config_model_len_chk',
    );
  });

  it('revision 은 음수가 될 수 없다', async () => {
    await expectPg(
      db.execute(sql`INSERT INTO llm_provider_config (provider, revision) VALUES ('openai', -1)`),
      '23514',
      'llm_provider_config_revision_chk',
    );
  });

  it('암호화된 키 7개 컬럼을 모두 채우면 저장된다', async () => {
    await insertKey();
    const row = (await db.execute(sql`SELECT api_key_last4 AS l FROM llm_provider_config`))
      .rows[0] as { l: string };
    expect(row.l).toBe('abcd');
  });

  it('키 컬럼은 전부 NULL 이거나 전부 채워져야 한다 (일부만 채우면 거부)', async () => {
    await expectPg(
      db.execute(sql`
        INSERT INTO llm_provider_config (provider, api_key_ciphertext, api_key_iv)
        VALUES ('anthropic', ${ct}::bytea, ${iv}::bytea)`),
      '23514',
      'llm_provider_config_api_key_all_or_none_chk',
    );
    await insertKey({ provider: 'openai' });
    await expectPg(
      db.execute(
        sql`UPDATE llm_provider_config SET api_key_last4 = NULL WHERE provider = 'openai'`,
      ),
      '23514',
      'llm_provider_config_api_key_all_or_none_chk',
    );
  });

  it.each([
    ['IV 11바이트', { iv: '\\x' + '11'.repeat(11) }],
    ['IV 13바이트', { iv: '\\x' + '11'.repeat(13) }],
    ['태그 15바이트', { tag: '\\x' + '22'.repeat(15) }],
    ['태그 17바이트', { tag: '\\x' + '22'.repeat(17) }],
    ['암호문 19바이트', { ct: '\\x' + '33'.repeat(19) }],
    ['암호문 513바이트', { ct: '\\x' + '33'.repeat(513) }],
    ['버전 2', { version: 2 }],
    ['키 ID 대문자', { keyId: '0123456789ABCDEF' }],
    ['키 ID 15자', { keyId: '0123456789abcde' }],
    ['키 ID 17자', { keyId: '0123456789abcdef0' }],
    ['last4 3자', { last4: 'abc' }],
    ['last4 5자', { last4: 'abcde' }],
  ])('키 형태 CHECK: %s 는 거부된다', async (_n, over) => {
    await expectPg(insertKey(over), '23514', 'llm_provider_config_api_key_shape_chk');
  });

  it('암호문 경계값(20, 512바이트)은 허용된다', async () => {
    await insertKey({ provider: 'anthropic', ct: '\\x' + '33'.repeat(20) });
    await insertKey({ provider: 'openai', ct: '\\x' + '33'.repeat(512) });
  });

  it('Ollama 행에는 API 키를 저장할 수 없다', async () => {
    await expectPg(
      insertKey({ provider: 'ollama' }),
      '23514',
      'llm_provider_config_ollama_no_key_chk',
    );
  });

  it('마지막 테스트 결과: job id / ok / at 은 전부 NULL 이거나 전부 채워져야 한다', async () => {
    await db.execute(sql`INSERT INTO llm_provider_config (provider) VALUES ('openai')`);
    await expectPg(
      db.execute(
        sql`UPDATE llm_provider_config SET last_test_job_id = 1, last_test_ok = true WHERE provider = 'openai'`,
      ),
      '23514',
      'llm_provider_config_test_all_or_none_chk',
    );
    await db.execute(sql`
      UPDATE llm_provider_config SET last_test_job_id = 1, last_test_ok = false, last_test_at = now(),
        last_test_error_code = 'auth_failed', last_test_http_status = 401, last_test_latency_ms = 0,
        last_test_key_source = 'db' WHERE provider = 'openai'`);
  });

  it('테스트 결과의 키 출처는 db/env 만, 지연 시간은 음수가 될 수 없다', async () => {
    await db.execute(sql`INSERT INTO llm_provider_config (provider) VALUES ('openai')`);
    await expectPg(
      db.execute(sql`UPDATE llm_provider_config SET last_test_key_source = 'file'`),
      '23514',
      'llm_provider_config_test_key_source_chk',
    );
    await expectPg(
      db.execute(sql`UPDATE llm_provider_config SET last_test_latency_ms = -1`),
      '23514',
      'llm_provider_config_test_latency_chk',
    );
  });

  it('CHECK 이름이 계획한 대로 존재한다', async () => {
    const names = async (table: string) =>
      (
        await db.execute(
          sql`SELECT conname AS n FROM pg_constraint WHERE conrelid = ${table}::regclass`,
        )
      ).rows.map((r) => (r as { n: string }).n);
    expect(await names('llm_provider_config')).toEqual(
      expect.arrayContaining([
        'llm_provider_config_provider_chk',
        'llm_provider_config_model_len_chk',
        'llm_provider_config_revision_chk',
        'llm_provider_config_api_key_all_or_none_chk',
        'llm_provider_config_api_key_shape_chk',
        'llm_provider_config_ollama_no_key_chk',
        'llm_provider_config_test_all_or_none_chk',
        'llm_provider_config_test_key_source_chk',
        'llm_provider_config_test_latency_chk',
      ]),
    );
    expect(await names('llm_settings')).toEqual(
      expect.arrayContaining(['llm_settings_singleton_chk', 'llm_settings_active_provider_chk']),
    );
  });

  it('truncateAll 이 새 테이블도 비운다 (테스트 격리)', async () => {
    await db.execute(sql`INSERT INTO llm_settings (id, active_provider) VALUES (1, 'none')`);
    await db.execute(sql`INSERT INTO llm_provider_config (provider) VALUES ('openai')`);
    await truncateAll(db);
    expect((await db.execute(sql`SELECT count(*)::int AS n FROM llm_settings`)).rows[0]).toEqual({
      n: 0,
    });
    expect(
      (await db.execute(sql`SELECT count(*)::int AS n FROM llm_provider_config`)).rows[0],
    ).toEqual({ n: 0 });
  });
});

// 0004 (watchlist): workspace_member 는 역할 없이 대량보유 알림 설정만 가진다. 서비스 코드를 우회한 쓰기에도 DB 가 막는다
describe('workspace_member / alert (0004)', () => {
  const t0 = new Date('2026-03-02T00:00:00.000Z');
  const seedCorp = async (...codes: string[]) => {
    for (const c of codes) {
      await db.execute(sql`INSERT INTO corp (corp_code, corp_name) VALUES (${c}, ${'회사' + c})`);
    }
  };
  const columnsOf = async (table: string) =>
    (
      await db.execute(
        sql`SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ${table}`,
      )
    ).rows as Array<{
      column_name: string;
      data_type: string;
      is_nullable: string;
      column_default: string | null;
    }>;
  const objectNames = async (table: string, kind: 'index' | 'constraint') =>
    (
      await db.execute(
        kind === 'index'
          ? sql`SELECT indexname AS n FROM pg_indexes WHERE tablename = ${table}`
          : sql`SELECT conname AS n FROM pg_constraint WHERE conrelid = ${table}::regclass`,
      )
    ).rows.map((r) => (r as { n: string }).n);

  it('large_holding_alert 는 boolean NOT NULL DEFAULT false 이고 role / role_at_detection 은 없다', async () => {
    const wm = await columnsOf('workspace_member');
    expect(wm.find((c) => c.column_name === 'large_holding_alert')).toMatchObject({
      data_type: 'boolean',
      is_nullable: 'NO',
      column_default: 'false',
    });
    expect(wm.map((c) => c.column_name)).not.toContain('role');
    expect((await columnsOf('alert')).map((c) => c.column_name)).not.toContain('role_at_detection');
  });

  it('role/our 관련 CHECK·인덱스는 없고 active_corp_uq 와 나머지 제약은 남아 있다', async () => {
    const constraints = await objectNames('workspace_member', 'constraint');
    expect(constraints).not.toContain('workspace_member_role_chk');
    expect(constraints).toEqual(
      expect.arrayContaining([
        'workspace_member_backfill_status_chk',
        'workspace_member_effective_range_chk',
      ]),
    );
    expect(await objectNames('alert', 'constraint')).not.toContain('alert_role_chk');
    const indexes = await objectNames('workspace_member', 'index');
    expect(indexes).not.toContain('workspace_member_active_our_uq');
    expect(indexes).toEqual(
      expect.arrayContaining(['workspace_member_active_corp_uq', 'workspace_member_corp_idx']),
    );
  });

  it('NULL 대량보유 알림 값은 거부되고 생략하면 false 로 저장된다', async () => {
    await seedCorp('00000001');
    await expectPg(
      db.execute(
        sql`INSERT INTO workspace_member (corp_code, large_holding_alert, effective_from, created_by) VALUES ('00000001', NULL, ${t0.toISOString()}, 't')`,
      ),
      '23502',
    );
    await db.execute(
      sql`INSERT INTO workspace_member (corp_code, effective_from, created_by) VALUES ('00000001', ${t0.toISOString()}, 't')`,
    );
    expect(
      (await db.execute(sql`SELECT large_holding_alert FROM workspace_member`)).rows[0],
    ).toEqual({ large_holding_alert: false });
  });

  it('같은 회사의 활성 행 2건은 active_corp_uq 로 거부되고, 활성 + 켜짐 행은 여러 회사에 공존한다', async () => {
    await seedCorp('00000001', '00000002', '00000003');
    const ins = (corp: string, on: boolean, to: string | null = null) =>
      db.execute(
        sql`INSERT INTO workspace_member (corp_code, large_holding_alert, effective_from, effective_to, created_by) VALUES (${corp}, ${on}, ${t0.toISOString()}, ${to}, 't')`,
      );
    await ins('00000001', true);
    await expectPg(ins('00000001', false), '23505', 'workspace_member_active_corp_uq');
    await ins('00000002', true);
    await ins('00000003', true);
    // 종료된 행과는 공존
    await ins('00000001', true, new Date(t0.getTime() + 1000).toISOString());
    expect(
      (
        await db.execute(
          sql`SELECT count(*)::int AS n FROM workspace_member WHERE large_holding_alert AND effective_to IS NULL`,
        )
      ).rows[0],
    ).toEqual({ n: 3 });
  });
});

// H4 (0005, ADR-034): admin_audit_log / rate_limit_bucket 의 컬럼·기본값·인덱스·제약
describe('admin_audit_log / rate_limit_bucket (0005)', () => {
  const T = '2026-03-02T00:00:00.000Z';
  const T_END = '2026-03-02T00:01:00.000Z';
  const columnsOf = async (table: string) =>
    (
      await db.execute(
        sql`SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ${table} ORDER BY ordinal_position`,
      )
    ).rows as Array<{
      column_name: string;
      data_type: string;
      is_nullable: string;
      column_default: string | null;
    }>;
  const indexDefs = async (table: string) =>
    (await db.execute(sql`SELECT indexname, indexdef FROM pg_indexes WHERE tablename = ${table}`))
      .rows as Array<{ indexname: string; indexdef: string }>;
  const constraintDefs = async (table: string) =>
    (
      await db.execute(
        sql`SELECT conname, contype, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = ${table}::regclass`,
      )
    ).rows as Array<{ conname: string; contype: string; def: string }>;
  const insertBucket = (bucket: string, count: number, start = T, end = T_END) =>
    db.execute(
      sql`INSERT INTO rate_limit_bucket (bucket, window_start, window_end, count) VALUES (${bucket}, ${start}::timestamptz, ${end}::timestamptz, ${count})`,
    );

  it('admin_audit_log: 컬럼 6개, id bigserial PK, detail jsonb 기본값 {}, target 만 NULL 허용', async () => {
    const cols = await columnsOf('admin_audit_log');
    expect(cols.map((c) => c.column_name)).toEqual([
      'id',
      'occurred_at',
      'actor',
      'action',
      'target',
      'detail',
    ]);
    const by = Object.fromEntries(cols.map((c) => [c.column_name, c]));
    expect(by.id).toMatchObject({ data_type: 'bigint', is_nullable: 'NO' });
    expect(by.id!.column_default).toMatch(/nextval/);
    expect(by.occurred_at).toMatchObject({
      data_type: 'timestamp with time zone',
      is_nullable: 'NO',
    });
    expect(by.actor).toMatchObject({ data_type: 'text', is_nullable: 'NO' });
    expect(by.action).toMatchObject({ data_type: 'text', is_nullable: 'NO' });
    expect(by.target).toMatchObject({ data_type: 'text', is_nullable: 'YES' });
    expect(by.detail).toMatchObject({ data_type: 'jsonb', is_nullable: 'NO' });
    expect(by.detail!.column_default).toContain("'{}'::jsonb");
    const cons = await constraintDefs('admin_audit_log');
    expect(cons.map((c) => c.contype)).toEqual(['p']); // PK 만 (action CHECK·FK 없음)
  });

  it('admin_audit_log: occurred_at DESC 인덱스가 있다', async () => {
    const idx = await indexDefs('admin_audit_log');
    const occurred = idx.find((i) => i.indexname === 'admin_audit_log_occurred_idx');
    expect(occurred).toBeDefined();
    expect(occurred!.indexdef).toMatch(/occurred_at DESC/);
  });

  it('admin_audit_log: detail 생략 시 {}, target 생략 시 NULL 로 저장되고 NOT NULL 컬럼은 NULL 을 거부한다', async () => {
    await db.execute(
      sql`INSERT INTO admin_audit_log (occurred_at, actor, action) VALUES (${T}::timestamptz, 'admin', 'x')`,
    );
    const [row] = (await db.execute(sql`SELECT target, detail FROM admin_audit_log`)).rows;
    expect(row).toEqual({ target: null, detail: {} });
    await expectPg(
      db.execute(
        sql`INSERT INTO admin_audit_log (occurred_at, actor, action) VALUES (NULL, 'a', 'x')`,
      ),
      '23502',
    );
    await expectPg(
      db.execute(
        sql`INSERT INTO admin_audit_log (occurred_at, actor, action) VALUES (${T}::timestamptz, NULL, 'x')`,
      ),
      '23502',
    );
    await expectPg(
      db.execute(
        sql`INSERT INTO admin_audit_log (occurred_at, actor, action) VALUES (${T}::timestamptz, 'a', NULL)`,
      ),
      '23502',
    );
    await expectPg(
      db.execute(
        sql`INSERT INTO admin_audit_log (occurred_at, actor, action, detail) VALUES (${T}::timestamptz, 'a', 'x', NULL)`,
      ),
      '23502',
    );
  });

  it('admin_audit_log: id 는 자동 증가하고 truncateAll 은 RESTART IDENTITY 로 1부터 다시 센다', async () => {
    const ins = () =>
      db.execute(
        sql`INSERT INTO admin_audit_log (occurred_at, actor, action) VALUES (${T}::timestamptz, 'a', 'x') RETURNING id`,
      );
    const a = Number(((await ins()).rows[0] as { id: string }).id);
    const b = Number(((await ins()).rows[0] as { id: string }).id);
    expect(b).toBe(a + 1);
    await truncateAll(db);
    expect(Number(((await ins()).rows[0] as { id: string }).id)).toBe(1);
  });

  it('rate_limit_bucket: 컬럼과 PK(bucket), 보조 인덱스 없음, CHECK 이름이 계획대로다', async () => {
    const cols = await columnsOf('rate_limit_bucket');
    expect(cols.map((c) => [c.column_name, c.data_type, c.is_nullable])).toEqual([
      ['bucket', 'text', 'NO'],
      ['window_start', 'timestamp with time zone', 'NO'],
      ['window_end', 'timestamp with time zone', 'NO'],
      ['count', 'integer', 'NO'],
    ]);
    const cons = await constraintDefs('rate_limit_bucket');
    expect(cons.map((c) => c.conname).sort()).toEqual(
      [
        'rate_limit_bucket_count_chk',
        'rate_limit_bucket_pkey',
        'rate_limit_bucket_window_chk',
      ].sort(),
    );
    expect(cons.find((c) => c.conname === 'rate_limit_bucket_pkey')).toMatchObject({
      contype: 'p',
      def: 'PRIMARY KEY (bucket)',
    });
    expect((await indexDefs('rate_limit_bucket')).map((i) => i.indexname)).toEqual([
      'rate_limit_bucket_pkey',
    ]);
  });

  it('rate_limit_bucket: count >= 1 (0·음수는 rate_limit_bucket_count_chk 로 거부, 1 은 허용)', async () => {
    await expectPg(insertBucket('admin.mutation', 0), '23514', 'rate_limit_bucket_count_chk');
    await expectPg(insertBucket('admin.mutation', -3), '23514', 'rate_limit_bucket_count_chk');
    await insertBucket('admin.mutation', 1);
    expect((await db.execute(sql`SELECT count FROM rate_limit_bucket`)).rows).toEqual([
      { count: 1 },
    ]);
  });

  it('rate_limit_bucket: window_end > window_start (같거나 이르면 rate_limit_bucket_window_chk 로 거부)', async () => {
    await expectPg(insertBucket('b1', 1, T, T), '23514', 'rate_limit_bucket_window_chk');
    await expectPg(insertBucket('b2', 1, T_END, T), '23514', 'rate_limit_bucket_window_chk');
    await insertBucket('b3', 1, T, '2026-03-02T00:00:00.001Z'); // 1ms 차이는 허용
  });

  it('rate_limit_bucket: 같은 bucket 의 두 번째 행은 PK 로 거부된다. NULL bucket 도 거부', async () => {
    await insertBucket('admin.mutation', 1);
    await expectPg(insertBucket('admin.mutation', 1), '23505', 'rate_limit_bucket_pkey');
    await expectPg(
      db.execute(
        sql`INSERT INTO rate_limit_bucket (bucket, window_start, window_end, count) VALUES (NULL, ${T}::timestamptz, ${T_END}::timestamptz, 1)`,
      ),
      '23502',
    );
  });

  it('0005 는 기존 테이블을 바꾸지 않았다: workspace_member / alert 컬럼은 0004 상태 그대로', async () => {
    expect((await columnsOf('workspace_member')).map((c) => c.column_name).sort()).toEqual(
      [
        'backfill_completed_at',
        'backfill_status',
        'corp_code',
        'created_at',
        'created_by',
        'effective_from',
        'effective_to',
        'id',
        'large_holding_alert',
      ].sort(),
    );
  });

  it('truncateAll 이 새 테이블도 비운다 (테스트 격리)', async () => {
    await insertBucket('admin.mutation', 2);
    await db.execute(
      sql`INSERT INTO admin_audit_log (occurred_at, actor, action) VALUES (${T}::timestamptz, 'a', 'x')`,
    );
    await truncateAll(db);
    expect((await db.execute(sql`SELECT 1 FROM rate_limit_bucket`)).rows).toHaveLength(0);
    expect((await db.execute(sql`SELECT 1 FROM admin_audit_log`)).rows).toHaveLength(0);
  });
});

// M6 (마이그레이션 0006): 인덱스 정의와 플래너 사용. drizzle 의 .desc() 는 NULLS LAST 를 내지만
// SQL 의 ORDER BY x DESC 는 NULLS FIRST 가 기본이라, NULLS LAST 인덱스는 정렬 키로 쓰이지 못한다 (회귀 방지)
describe('0006 인덱스 (M6)', () => {
  const defOf = async (name: string) => {
    const res = await db.execute(sql`SELECT indexdef FROM pg_indexes WHERE indexname = ${name}`);
    return (res.rows[0] as { indexdef?: string } | undefined)?.indexdef ?? null;
  };

  it('jobs_dedupe_key_terminal_idx: (dedupe_key, id DESC) 부분 인덱스 — 종료 상태 + dedupe_key 있음', async () => {
    const def = await defOf('jobs_dedupe_key_terminal_idx');
    expect(def).not.toBeNull();
    expect(def).toMatch(/USING btree \(dedupe_key, id DESC\)/);
    expect(def).not.toMatch(/NULLS LAST/);
    // 술어: 종료 상태 3종 + dedupe_key IS NOT NULL (스케줄러 쿼리의 상태 목록과 같아야 플래너가 쓴다)
    expect(def).toMatch(/WHERE .*status.*succeeded.*failed.*dead/s);
    expect(def).toMatch(/dedupe_key IS NOT NULL/);
    expect(def).not.toMatch(/queued|running/);
  });

  it('alert_created_id_idx: (created_at DESC, id DESC) 이고 NULLS LAST 가 아니다', async () => {
    const def = await defOf('alert_created_id_idx');
    expect(def).not.toBeNull();
    expect(def).toMatch(/USING btree \(created_at DESC, id DESC\)/);
    expect(def).not.toMatch(/NULLS LAST/);
  });

  it('대체된 alert_created_idx 는 없다 (alert_unread_idx 는 그대로)', async () => {
    expect(await defOf('alert_created_idx')).toBeNull();
    expect(await defOf('alert_unread_idx')).not.toBeNull();
  });

  it('스케줄러의 백필 재개 조회(종료 작업 최근 N건)가 부분 인덱스를 쓴다 (정렬 노드 없음)', async () => {
    // 종료 작업이 많은 큐를 합성해 플래너가 인덱스를 고르게 한다 (본 DB 데이터는 truncateAll 로 비워진 상태)
    await db.execute(sql`
      INSERT INTO jobs (queue, status, dedupe_key, payload, finished_at)
      SELECT 'backfill.company', CASE WHEN g % 7 = 0 THEN 'failed' ELSE 'succeeded' END,
             'backfill:' || (g % 4000)::text, '{}'::jsonb, now()
      FROM generate_series(1, 40000) g
    `);
    await db.execute(sql`ANALYZE jobs`);
    const plan = await db.transaction(async (tx) => {
      const res = await tx.execute(sql`
        EXPLAIN (FORMAT JSON)
        SELECT status, finished_at FROM jobs
        WHERE dedupe_key = 'backfill:7' AND status IN ('succeeded', 'failed', 'dead')
        ORDER BY id DESC
        LIMIT 5
      `);
      return JSON.stringify((res.rows[0] as Record<string, unknown>)['QUERY PLAN']);
    });
    expect(plan).toContain('jobs_dedupe_key_terminal_idx');
    expect(plan).not.toContain('"Node Type":"Sort"');
  });
});

// P2-M3 (0009): qa_question·qa_answer — 서비스 코드를 우회한 직접 쓰기에도 DB 가 막는다
describe('qa_question·qa_answer (0009)', () => {
  const at = new Date('2026-03-02T00:00:00.000Z');
  const NO = '20260302000001';
  let reportId: number;

  beforeEach(async () => {
    await db.insert(filing).values({
      rceptNo: NO,
      corpCode: '00126380',
      corpName: '삼성전자',
      reportNm: '사업보고서 (2025.12)',
      baseReportNm: '사업보고서',
      category: 'periodic_report',
      classifierVersion: 1,
      rceptDt: '2026-03-02',
      firstSeenAt: at,
      raw: {},
      origin: 'report_discovery',
    });
    await db.insert(filingDocument).values({ rceptNo: NO, status: 'fetched' });
    const [r] = await db
      .insert(report)
      .values({
        rceptNo: NO,
        corpCode: '00126380',
        fiscalPeriod: '2025.12',
        discoveredAt: at,
        updatedAt: at,
      })
      .returning({ id: report.id });
    reportId = r!.id;
  });

  /** 직접 SQL 삽입 (상태별 필수 열을 채운 기본 행) */
  const insQ = async (
    over: {
      status?: string;
      question?: string;
      completed?: boolean | null;
      callId?: number | null;
      reportId?: number;
      dropped?: [number, number];
    } = {},
  ) => {
    const status = over.status ?? 'failed';
    const pendingStatus = status === 'queued' || status === 'generating';
    const completed = over.completed === undefined ? !pendingStatus : over.completed;
    const res = await db.execute(sql`
      INSERT INTO qa_question
        (report_id, question, status, llm_call_id, dropped_statements, dropped_citations, created_at, completed_at)
      VALUES (${over.reportId ?? reportId}, ${over.question ?? '질문입니다'}, ${status}, ${over.callId ?? null},
              ${over.dropped?.[0] ?? 0}, ${over.dropped?.[1] ?? 0}, ${at}, ${completed ? at : null})
      RETURNING id
    `);
    return Number((res.rows[0] as { id: number | string }).id);
  };
  const insCall = async () => {
    const [c] = await db
      .insert(llmCall)
      .values(llm({ purpose: 'qa_answer' as never, rceptNo: NO }))
      .returning({ id: llmCall.id });
    return c!.id;
  };
  const insA = (questionId: number, seq: number, text = '답변 문장') =>
    db.execute(sql`
      INSERT INTO qa_answer (question_id, seq, text) VALUES (${questionId}, ${seq}, ${text})
    `);

  describe('qa_question CHECK', () => {
    it('질문은 1~500자 (char_length): 0자·501자는 거부, 1자·500자는 허용 (코드 포인트 기준)', async () => {
      await expectPg(insQ({ question: '' }), '23514', 'qa_question_text_chk');
      await expectPg(insQ({ question: '가'.repeat(501) }), '23514', 'qa_question_text_chk');
      await insQ({ question: '가' });
      await insQ({ question: '가'.repeat(500) });
      // 보충 평면 문자(이모지)는 JS 길이 2, PG char_length 1 — JS 500 이하이면 DB 도 통과한다
      await insQ({ question: '😀'.repeat(250) });
      expect(await db.execute(sql`SELECT count(*)::int AS n FROM qa_question`)).toMatchObject({
        rows: [{ n: 3 }],
      });
    });

    it('상태는 닫힌 집합 7개만 허용한다', async () => {
      await expectPg(insQ({ status: 'done' }), '23514', 'qa_question_status_chk');
      await expectPg(insQ({ status: '' }), '23514', 'qa_question_status_chk');
      const callId = await insCall();
      for (const status of [
        'no_evidence',
        'cap_exceeded',
        'failed',
        'validation_failed',
        'ready',
      ]) {
        // ready·no_evidence·validation_failed 는 호출 행이 필요하고 호출은 질문당 유니크라 호출마다 새로 만든다
        const needsCall = ['ready', 'no_evidence', 'validation_failed'].includes(status);
        await insQ({ status, callId: needsCall ? await insCall() : null });
      }
      expect(callId).toBeGreaterThan(0);
    });

    it('끝난 상태는 completed_at 이 반드시 있고, 대기 중 상태는 반드시 없다 (qa_question_terminal_chk)', async () => {
      await expectPg(
        insQ({ status: 'failed', completed: false }),
        '23514',
        'qa_question_terminal_chk',
      );
      await expectPg(
        insQ({ status: 'cap_exceeded', completed: false }),
        '23514',
        'qa_question_terminal_chk',
      );
      await expectPg(
        insQ({ status: 'queued', completed: true }),
        '23514',
        'qa_question_terminal_chk',
      );
      await expectPg(
        insQ({ status: 'generating', completed: true }),
        '23514',
        'qa_question_terminal_chk',
      );
      await insQ({ status: 'queued' });
    });

    it('ready·no_evidence·validation_failed 는 llm_call_id 가 필수다 (qa_question_call_chk), failed·cap_exceeded 는 없어도 된다', async () => {
      for (const status of ['ready', 'no_evidence', 'validation_failed']) {
        await expectPg(insQ({ status, callId: null }), '23514', 'qa_question_call_chk');
      }
      await insQ({ status: 'failed', callId: null });
      await insQ({ status: 'cap_exceeded', callId: null });
      await insQ({ status: 'ready', callId: await insCall() });
    });

    it('버린 문장·인용 수는 음수가 될 수 없다 (qa_question_dropped_chk)', async () => {
      await expectPg(insQ({ dropped: [-1, 0] }), '23514', 'qa_question_dropped_chk');
      await expectPg(insQ({ dropped: [0, -1] }), '23514', 'qa_question_dropped_chk');
      await insQ({ dropped: [2, 3] });
    });

    it('기본값: 상태 queued, 버린 수 0, 선택 열은 모두 NULL', async () => {
      const res = await db.execute(sql`
        INSERT INTO qa_question (report_id, question, created_at) VALUES (${reportId}, '질문', ${at}) RETURNING *
      `);
      expect(res.rows[0]).toMatchObject({
        status: 'queued',
        dropped_statements: 0,
        dropped_citations: 0,
        error_class: null,
        provider: null,
        llm_call_id: null,
        output_raw: null,
        completed_at: null,
        started_at: null,
      });
    });
  });

  describe('대기 중 질문은 전체에서 최대 1건 (qa_question_pending_uq, D9·P2-11)', () => {
    it('queued 가 있으면 queued·generating 을 더 넣을 수 없다 (23505, 제약 이름)', async () => {
      await insQ({ status: 'queued' });
      await expectPg(insQ({ status: 'queued' }), '23505', 'qa_question_pending_uq');
      await expectPg(insQ({ status: 'generating' }), '23505', 'qa_question_pending_uq');
    });

    it('generating 이 있어도 마찬가지이고, 다른 보고서의 질문도 막는다 (전체 1건)', async () => {
      await insQ({ status: 'generating' });
      await db.insert(filing).values({
        rceptNo: '20260302000009',
        corpCode: '00126380',
        corpName: '삼성전자',
        reportNm: '사업보고서 (2024.12)',
        baseReportNm: '사업보고서',
        category: 'periodic_report',
        classifierVersion: 1,
        rceptDt: '2026-03-02',
        firstSeenAt: at,
        raw: {},
        origin: 'report_discovery',
      });
      await db.insert(filingDocument).values({ rceptNo: '20260302000009', status: 'fetched' });
      const [other] = await db
        .insert(report)
        .values({
          rceptNo: '20260302000009',
          corpCode: '00126380',
          fiscalPeriod: '2024.12',
          isCurrent: false,
          discoveredAt: at,
          updatedAt: at,
        })
        .returning({ id: report.id });
      await expectPg(
        insQ({ status: 'queued', reportId: other!.id }),
        '23505',
        'qa_question_pending_uq',
      );
    });

    it('끝난 질문은 몇 건이든 허용되고, 대기 질문 1건과도 공존한다', async () => {
      await insQ({ status: 'failed' });
      await insQ({ status: 'failed' });
      await insQ({ status: 'cap_exceeded' });
      await insQ({ status: 'queued' });
      expect(await db.execute(sql`SELECT count(*)::int AS n FROM qa_question`)).toMatchObject({
        rows: [{ n: 4 }],
      });
    });

    it('대기 질문이 끝나면(failed) 슬롯이 비어 새 질문을 넣을 수 있다', async () => {
      const id = await insQ({ status: 'queued' });
      await expectPg(insQ({ status: 'queued' }), '23505', 'qa_question_pending_uq');
      await db.execute(
        sql`UPDATE qa_question SET status = 'failed', completed_at = ${at} WHERE id = ${id}`,
      );
      await insQ({ status: 'queued' });
    });

    it('대기 질문이 있는 상태에서 끝난 질문을 다시 대기로 되돌릴 수 없다 (UPDATE 도 막는다)', async () => {
      await insQ({ status: 'queued' });
      const done = await insQ({ status: 'failed' });
      await expectPg(
        db.execute(
          sql`UPDATE qa_question SET status = 'queued', completed_at = NULL WHERE id = ${done}`,
        ),
        '23505',
        'qa_question_pending_uq',
      );
    });

    it('동시에 대기 질문 2건을 넣으면 정확히 1건만 성공한다', async () => {
      const results = await Promise.allSettled([
        insQ({ status: 'queued' }),
        insQ({ status: 'queued' }),
        insQ({ status: 'queued' }),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      for (const r of results.filter((x) => x.status === 'rejected')) {
        expect(pgCode((r as PromiseRejectedResult).reason)).toBe('23505');
      }
      expect(
        await db.execute(sql`SELECT count(*)::int AS n FROM qa_question WHERE status = 'queued'`),
      ).toMatchObject({ rows: [{ n: 1 }] });
    });
  });

  describe('FK·유니크', () => {
    it('report_id 는 report 를 참조한다 (없는 보고서는 FK 위반)', async () => {
      await expectPg(insQ({ reportId: 999_999 }), '23503');
    });

    it('질문이 있는 보고서는 지울 수 없다 (CASCADE 없음)', async () => {
      await insQ({ status: 'failed' });
      await expectPg(db.execute(sql`DELETE FROM report WHERE id = ${reportId}`), '23503');
    });

    it('llm_call_id 는 llm_call 을 참조한다 (없는 호출은 FK 위반)', async () => {
      await expectPg(insQ({ status: 'ready', callId: 999_999 }), '23503');
    });

    it('질문이 참조하는 llm_call 행은 지울 수 없다 (원장 보존)', async () => {
      const callId = await insCall();
      await insQ({ status: 'ready', callId });
      await expectPg(db.execute(sql`DELETE FROM llm_call WHERE id = ${callId}`), '23503');
    });

    it('같은 llm_call 을 두 질문이 가질 수 없다 (qa_question_llm_call_uq: 질문당 호출 1건), NULL 은 여러 건 허용', async () => {
      const callId = await insCall();
      await insQ({ status: 'ready', callId });
      await expectPg(insQ({ status: 'no_evidence', callId }), '23505', 'qa_question_llm_call_uq');
      await insQ({ status: 'failed', callId: null });
      await insQ({ status: 'failed', callId: null });
    });

    it('질문을 지워도 llm_call 행은 남는다 (일일 상한 집계 유지)', async () => {
      const callId = await insCall();
      const id = await insQ({ status: 'ready', callId });
      await db.execute(sql`DELETE FROM qa_question WHERE id = ${id}`);
      expect(
        await db.execute(sql`SELECT count(*)::int AS n FROM llm_call WHERE id = ${callId}`),
      ).toMatchObject({ rows: [{ n: 1 }] });
    });
  });

  describe('qa_answer', () => {
    it('seq 는 1~5, 문장은 1~300자만 허용한다', async () => {
      const q1 = await insQ();
      await expectPg(insA(q1, 0), '23514', 'qa_answer_seq_chk');
      await expectPg(insA(q1, 6), '23514', 'qa_answer_seq_chk');
      await expectPg(insA(q1, 1, ''), '23514', 'qa_answer_text_chk');
      await expectPg(insA(q1, 1, '가'.repeat(301)), '23514', 'qa_answer_text_chk');
      await insA(q1, 1, '가');
      await insA(q1, 2, '가'.repeat(300));
      for (const seq of [3, 4, 5]) await insA(q1, seq);
    });

    it('같은 질문의 같은 seq 는 중복될 수 없고 다른 질문은 같은 seq 를 쓸 수 있다', async () => {
      const q1 = await insQ();
      const q2 = await insQ();
      await insA(q1, 1);
      await expectPg(insA(q1, 1), '23505', 'qa_answer_question_seq_uq');
      await insA(q2, 1);
    });

    it('question_id 는 qa_question 을 참조한다 (없는 질문은 FK 위반)', async () => {
      await expectPg(insA(999_999, 1), '23503');
    });

    it('기본값: number_warning false', async () => {
      const q1 = await insQ();
      await insA(q1, 1);
      expect(await db.execute(sql`SELECT number_warning FROM qa_answer`)).toMatchObject({
        rows: [{ number_warning: false }],
      });
    });

    it('질문을 지우면 답변 문장도 함께 지워진다 (ON DELETE CASCADE), 다른 질문의 문장은 남는다', async () => {
      const q1 = await insQ();
      const q2 = await insQ();
      await insA(q1, 1);
      await insA(q1, 2);
      await insA(q2, 1);
      await db.execute(sql`DELETE FROM qa_question WHERE id = ${q1}`);
      expect(
        await db.execute(sql`SELECT question_id::int AS question_id FROM qa_answer`),
      ).toMatchObject({ rows: [{ question_id: q2 }] });
    });
  });

  it('제약·인덱스 이름이 계획한 대로 존재한다', async () => {
    const names = async (table: string, kind: 'index' | 'constraint') => {
      const q =
        kind === 'index'
          ? sql`SELECT indexname AS n FROM pg_indexes WHERE tablename = ${table}`
          : sql`SELECT conname AS n FROM pg_constraint WHERE conrelid = ${table}::regclass`;
      return (await db.execute(q)).rows.map((r) => (r as { n: string }).n);
    };
    expect(await names('qa_question', 'constraint')).toEqual(
      expect.arrayContaining([
        'qa_question_text_chk',
        'qa_question_status_chk',
        'qa_question_dropped_chk',
        'qa_question_terminal_chk',
        'qa_question_call_chk',
      ]),
    );
    expect(await names('qa_question', 'index')).toEqual(
      expect.arrayContaining(['qa_question_pending_uq', 'qa_question_llm_call_uq']),
    );
    expect(await names('qa_answer', 'constraint')).toEqual(
      expect.arrayContaining(['qa_answer_seq_chk', 'qa_answer_text_chk']),
    );
    expect(await names('qa_answer', 'index')).toContain('qa_answer_question_seq_uq');
  });
});

// P3-M1 (P3-5, P3-25): 0011 의 fin_key_account / fin_load_period — 서비스 코드를 우회한 직접 쓰기에도 DB 가 막는다
describe('fin_key_account (P3-M1)', () => {
  const T = '2026-12-15T00:00:00.000Z';
  const valid = (over: Record<string, unknown> = {}) => ({
    corp_code: '00126380',
    bsns_year: 2025,
    reprt_code: '11011',
    fs_div: 'CFS',
    account_key: 'total_assets',
    sj_div: 'BS',
    account_nm: '자산총계',
    ord: 10,
    currency: 'KRW',
    rcept_no: '20260315000123',
    thstrm_dt: '2025.12.31 현재',
    period_start: null as string | null,
    period_end: '2025-12-31' as string | null,
    thstrm_amount: '123456789012' as string | null,
    ...over,
  });
  const ins = (over: Record<string, unknown> = {}) => {
    const v = valid(over);
    return db.execute(sql`
      INSERT INTO fin_key_account (corp_code, bsns_year, reprt_code, fs_div, account_key, sj_div, account_nm, ord,
                                   currency, rcept_no, thstrm_dt, period_start, period_end, thstrm_amount, updated_at)
      VALUES (${v.corp_code}, ${v.bsns_year}, ${v.reprt_code}, ${v.fs_div}, ${v.account_key}, ${v.sj_div},
              ${v.account_nm}, ${v.ord}, ${v.currency}, ${v.rcept_no}, ${v.thstrm_dt}, ${v.period_start},
              ${v.period_end}, ${v.thstrm_amount}, ${T})
    `);
  };
  const count = async () =>
    Number((await db.execute(sql`SELECT count(*)::int AS n FROM fin_key_account`)).rows[0]!.n);

  it('유효한 행은 들어가고 금액은 정확한 정수(bigint)로 보존된다. NULL 금액·NULL 기간도 허용된다', async () => {
    await ins();
    await ins({ account_key: 'revenue', sj_div: 'IS', thstrm_amount: null, period_end: null });
    await ins({ account_key: 'net_income', thstrm_amount: '-9223372036854775808' });
    await ins({ account_key: 'net_income_secondary', thstrm_amount: '9223372036854775807' });
    expect(await count()).toBe(4);
    const rows = (
      await db.execute(
        sql`SELECT account_key, thstrm_amount::text AS amount FROM fin_key_account ORDER BY account_key`,
      )
    ).rows as Array<{ account_key: string; amount: string | null }>;
    expect(rows.find((r) => r.account_key === 'total_assets')!.amount).toBe('123456789012');
    expect(rows.find((r) => r.account_key === 'revenue')!.amount).toBeNull();
    expect(rows.find((r) => r.account_key === 'net_income')!.amount).toBe('-9223372036854775808');
  });

  it('금액이 int64 범위를 넘으면 거부된다 (22003 numeric_value_out_of_range)', async () => {
    await expectPg(ins({ thstrm_amount: '9223372036854775808' }), '22003');
    expect(await count()).toBe(0);
  });

  it('기본 키(회사·연도·보고서·기준·계정 키)가 같으면 거부된다 (23505)', async () => {
    await ins();
    await expectPg(ins({ ord: 11 }), '23505', 'fin_key_account_pk');
    // 기준(fs_div)이나 계정 키가 다르면 다른 행이다
    await ins({ fs_div: 'OFS' });
    await ins({ account_key: 'total_equity' });
    expect(await count()).toBe(3);
  });

  it.each([
    ['corp_code 형식', { corp_code: '1234567a' }, 'fin_key_account_corp_code_chk'],
    ['bsns_year 범위 아래', { bsns_year: 1999 }, 'fin_key_account_bsns_year_chk'],
    ['bsns_year 범위 위', { bsns_year: 2101 }, 'fin_key_account_bsns_year_chk'],
    ['reprt_code 집합', { reprt_code: '11015' }, 'fin_key_account_reprt_code_chk'],
    ['fs_div 집합', { fs_div: 'XXX' }, 'fin_key_account_fs_div_chk'],
    ['account_key 대문자', { account_key: 'Total' }, 'fin_key_account_key_chk'],
    ['account_key 숫자 시작', { account_key: '1abc' }, 'fin_key_account_key_chk'],
    ['account_key 빈 값', { account_key: '' }, 'fin_key_account_key_chk'],
    ['sj_div 집합', { sj_div: 'ZZ' }, 'fin_key_account_sj_div_chk'],
    ['ord 음수', { ord: -1 }, 'fin_key_account_ord_chk'],
    ['currency 소문자', { currency: 'krw' }, 'fin_key_account_currency_chk'],
    ['rcept_no 13자리', { rcept_no: '2026031500012' }, 'fin_key_account_rcept_no_chk'],
    [
      '기간 시작이 종료보다 늦음',
      { period_start: '2025-12-31', period_end: '2025-01-01' },
      'fin_key_account_period_chk',
    ],
  ])('CHECK: %s 위반은 23514 로 거부된다', async (_name, over, constraint) => {
    await expectPg(ins(over), '23514', constraint);
    expect(await count()).toBe(0);
  });

  it('NOT NULL: account_nm·thstrm_dt·rcept_no·currency 는 비울 수 없다 (23502)', async () => {
    await expectPg(ins({ account_nm: null }), '23502');
    await expectPg(ins({ thstrm_dt: null }), '23502');
    await expectPg(ins({ rcept_no: null }), '23502');
    await expectPg(ins({ currency: null }), '23502');
  });

  it('회사(corp)에 대한 FK 가 없다 (마스터 동기화 순서와 무관하게 적재할 수 있다)', async () => {
    await ins({ corp_code: '99999999' }); // corp 행 없음
    expect(await count()).toBe(1);
  });

  it('제약 이름이 계획한 대로 존재하고 보조 인덱스는 기본 키 하나뿐이다', async () => {
    const cons = (
      await db.execute(
        sql`SELECT conname FROM pg_constraint WHERE conrelid = 'fin_key_account'::regclass`,
      )
    ).rows.map((r) => (r as { conname: string }).conname);
    expect(cons.sort()).toEqual(
      [
        'fin_key_account_pk',
        'fin_key_account_corp_code_chk',
        'fin_key_account_bsns_year_chk',
        'fin_key_account_reprt_code_chk',
        'fin_key_account_fs_div_chk',
        'fin_key_account_key_chk',
        'fin_key_account_sj_div_chk',
        'fin_key_account_ord_chk',
        'fin_key_account_currency_chk',
        'fin_key_account_rcept_no_chk',
        'fin_key_account_period_chk',
      ].sort(),
    );
    const idx = (
      await db.execute(sql`SELECT indexname FROM pg_indexes WHERE tablename = 'fin_key_account'`)
    ).rows.map((r) => (r as { indexname: string }).indexname);
    expect(idx).toEqual(['fin_key_account_pk']);
  });
});

describe('fin_load_period (P3-M1)', () => {
  const T = '2026-12-15T00:00:00.000Z';
  const ins = (over: Record<string, unknown> = {}) => {
    const v = {
      bsns_year: 2025,
      reprt_code: '11011',
      status: 'running',
      cursor_corp_code: null as string | null,
      corp_count: 0,
      batches_ok: 0,
      batches_no_data: 0,
      batches_failed: 0,
      failures: '[]',
      ...over,
    };
    return db.execute(sql`
      INSERT INTO fin_load_period (bsns_year, reprt_code, status, pass_started_at, last_attempt_at, cursor_corp_code,
                                   corp_count, batches_ok, batches_no_data, batches_failed, failures, updated_at)
      VALUES (${v.bsns_year}, ${v.reprt_code}, ${v.status}, ${T}, ${T}, ${v.cursor_corp_code}, ${v.corp_count},
              ${v.batches_ok}, ${v.batches_no_data}, ${v.batches_failed}, ${v.failures}::jsonb, ${T})
    `);
  };
  const count = async () =>
    Number((await db.execute(sql`SELECT count(*)::int AS n FROM fin_load_period`)).rows[0]!.n);

  it('유효한 행이 들어가고 기본값(corp_count 0, failures [])이 적용된다', async () => {
    await db.execute(sql`
      INSERT INTO fin_load_period (bsns_year, reprt_code, status, pass_started_at, last_attempt_at, updated_at)
      VALUES (2025, '11011', 'completed', ${T}, ${T}, ${T})
    `);
    const row = (
      await db.execute(
        sql`SELECT corp_count, batches_ok, failures, stop_reason FROM fin_load_period`,
      )
    ).rows[0] as {
      corp_count: number;
      batches_ok: number;
      failures: unknown;
      stop_reason: string | null;
    };
    expect(row).toEqual({ corp_count: 0, batches_ok: 0, failures: [], stop_reason: null });
  });

  it('기본 키(사업연도·보고서)가 같으면 거부된다 (23505)', async () => {
    await ins();
    await expectPg(ins(), '23505', 'fin_load_period_pk');
    await ins({ bsns_year: 2024 });
    expect(await count()).toBe(2);
  });

  it.each([
    ['bsns_year 범위', { bsns_year: 1999 }, 'fin_load_period_bsns_year_chk'],
    ['reprt_code 집합', { reprt_code: '99999' }, 'fin_load_period_reprt_code_chk'],
    ['status 집합', { status: 'done' }, 'fin_load_period_status_chk'],
    ['cursor 형식', { cursor_corp_code: 'abc' }, 'fin_load_period_cursor_chk'],
    ['corp_count 음수', { corp_count: -1 }, 'fin_load_period_counts_chk'],
    ['batches_ok 음수', { batches_ok: -1 }, 'fin_load_period_counts_chk'],
    ['batches_no_data 음수', { batches_no_data: -1 }, 'fin_load_period_counts_chk'],
    ['batches_failed 음수', { batches_failed: -1 }, 'fin_load_period_counts_chk'],
    ['failures 가 배열이 아님', { failures: '{"a":1}' }, 'fin_load_period_failures_chk'],
    ['failures 가 문자열', { failures: '"x"' }, 'fin_load_period_failures_chk'],
  ])('CHECK: %s 위반은 23514 로 거부된다', async (_name, over, constraint) => {
    await expectPg(ins(over), '23514', constraint);
    expect(await count()).toBe(0);
  });

  it('커서는 NULL(처음부터) 또는 8자리 숫자만 허용한다', async () => {
    await ins({ bsns_year: 2025, cursor_corp_code: null });
    await ins({ bsns_year: 2024, cursor_corp_code: '00126380' });
    expect(await count()).toBe(2);
  });

  it('제약 이름이 계획한 대로 존재하고 보조 인덱스는 기본 키 하나뿐이다', async () => {
    const cons = (
      await db.execute(
        sql`SELECT conname FROM pg_constraint WHERE conrelid = 'fin_load_period'::regclass`,
      )
    ).rows.map((r) => (r as { conname: string }).conname);
    expect(cons.sort()).toEqual(
      [
        'fin_load_period_pk',
        'fin_load_period_bsns_year_chk',
        'fin_load_period_reprt_code_chk',
        'fin_load_period_status_chk',
        'fin_load_period_cursor_chk',
        'fin_load_period_counts_chk',
        'fin_load_period_failures_chk',
      ].sort(),
    );
    const idx = (
      await db.execute(sql`SELECT indexname FROM pg_indexes WHERE tablename = 'fin_load_period'`)
    ).rows.map((r) => (r as { indexname: string }).indexname);
    expect(idx).toEqual(['fin_load_period_pk']);
  });
});

// P3-M3 (P3-25 analog): 0012 의 fin_full_statement / fin_raw_statement — 서비스 코드를 우회한 직접 쓰기에도 DB 가 막는다
describe('fin_full_statement (P3-M3)', () => {
  const T = '2026-12-15T00:00:00.000Z';
  const ROWS =
    '[{"sj":"BS","id":"ifrs-full_Assets","nm":"자산총계","detail":"-","ord":1,"amt":"9007199254740993"}]';
  const valid = (over: Record<string, unknown> = {}) => ({
    corp_code: '00126380',
    bsns_year: 2025,
    reprt_code: '11011',
    fs_div: 'CFS',
    status: 'ok',
    rcept_no: '20260315000123' as string | null,
    currency: 'KRW' as string | null,
    rows: ROWS,
    row_count: 1,
    main_row_count: 1,
    nonstandard_count: 0,
    rejected_count: 0,
    consecutive_failures: 0,
    ...over,
  });
  const ins = (over: Record<string, unknown> = {}) => {
    const v = valid(over);
    return db.execute(sql`
      INSERT INTO fin_full_statement (corp_code, bsns_year, reprt_code, fs_div, status, rcept_no, currency, rows,
                                      row_count, main_row_count, nonstandard_count, rejected_count,
                                      attempted_at, consecutive_failures, updated_at)
      VALUES (${v.corp_code}, ${v.bsns_year}, ${v.reprt_code}, ${v.fs_div}, ${v.status}, ${v.rcept_no},
              ${v.currency}, ${v.rows}::jsonb, ${v.row_count}, ${v.main_row_count}, ${v.nonstandard_count},
              ${v.rejected_count}, ${T}, ${v.consecutive_failures}, ${T})
    `);
  };
  const count = async () =>
    Number((await db.execute(sql`SELECT count(*)::int AS n FROM fin_full_statement`)).rows[0]!.n);

  it('유효한 행은 들어가고 금액 문자열은 jsonb 안에서 정확히 보존된다 (2^53 초과)', async () => {
    await ins();
    const r = (
      await db.execute(
        sql`SELECT rows->0->>'amt' AS amt, jsonb_typeof(rows->0->'amt') AS t FROM fin_full_statement`,
      )
    ).rows[0] as { amt: string; t: string };
    expect(r).toEqual({ amt: '9007199254740993', t: 'string' });
  });

  it('조회 결과 없음(no_data)은 rcept_no·currency 가 NULL 이고 빈 배열이어도 들어간다. 실패(failed)도 마찬가지다', async () => {
    await ins({
      fs_div: 'OFS',
      status: 'no_data',
      rcept_no: null,
      currency: null,
      rows: '[]',
      row_count: 0,
      main_row_count: 0,
    });
    await ins({
      bsns_year: 2024,
      status: 'failed',
      rcept_no: null,
      currency: null,
      rows: '[]',
      row_count: 0,
      main_row_count: 0,
      consecutive_failures: 3,
    });
    expect(await count()).toBe(2);
  });

  it('열 기본값: 행 배열은 [] 이고 건수·연속 실패는 0 이다', async () => {
    await db.execute(sql`
      INSERT INTO fin_full_statement (corp_code, bsns_year, reprt_code, fs_div, status, attempted_at, updated_at)
      VALUES ('00126380', 2025, '11011', 'OFS', 'no_data', ${T}, ${T})
    `);
    expect(
      (
        await db.execute(
          sql`SELECT rows::text AS rows, row_count, main_row_count, nonstandard_count, rejected_count, consecutive_failures FROM fin_full_statement`,
        )
      ).rows[0],
    ).toEqual({
      rows: '[]',
      row_count: 0,
      main_row_count: 0,
      nonstandard_count: 0,
      rejected_count: 0,
      consecutive_failures: 0,
    });
  });

  it('기본 키(회사·연도·보고서·기준)가 같으면 거부된다 (23505). 기준이나 연도가 다르면 다른 행이다', async () => {
    await ins();
    await expectPg(ins({ rcept_no: '20260316000999' }), '23505', 'fin_full_statement_pk');
    await ins({ fs_div: 'OFS' });
    await ins({ bsns_year: 2024 });
    await ins({ corp_code: '00164779' });
    expect(await count()).toBe(4);
  });

  it.each([
    ['corp_code 형식', { corp_code: '1234567a' }, 'fin_full_statement_corp_code_chk'],
    ['corp_code 7자리', { corp_code: '1234567' }, 'fin_full_statement_corp_code_chk'],
    ['bsns_year 범위 아래', { bsns_year: 1999 }, 'fin_full_statement_bsns_year_chk'],
    ['bsns_year 범위 위', { bsns_year: 2101 }, 'fin_full_statement_bsns_year_chk'],
    ['reprt_code 집합', { reprt_code: '99999' }, 'fin_full_statement_reprt_code_chk'],
    ['fs_div 집합', { fs_div: 'XXX' }, 'fin_full_statement_fs_div_chk'],
    ['status 집합', { status: 'done' }, 'fin_full_statement_status_chk'],
    ['rcept_no 13자리', { rcept_no: '2026031500012' }, 'fin_full_statement_rcept_no_chk'],
    ['rcept_no 숫자 아님', { rcept_no: '2026031500012a' }, 'fin_full_statement_rcept_no_chk'],
    ['ok 인데 rcept_no 없음', { status: 'ok', rcept_no: null }, 'fin_full_statement_ok_rcept_chk'],
    ['currency 소문자', { currency: 'krw' }, 'fin_full_statement_currency_chk'],
    ['rows 가 객체', { rows: '{"a":1}' }, 'fin_full_statement_rows_chk'],
    ['rows 가 문자열', { rows: '"x"' }, 'fin_full_statement_rows_chk'],
    ['rows 가 null 값', { rows: 'null' }, 'fin_full_statement_rows_chk'],
    ['row_count 음수', { row_count: -1 }, 'fin_full_statement_counts_chk'],
    ['main_row_count 음수', { main_row_count: -1 }, 'fin_full_statement_counts_chk'],
    ['nonstandard_count 음수', { nonstandard_count: -1 }, 'fin_full_statement_counts_chk'],
    ['rejected_count 음수', { rejected_count: -1 }, 'fin_full_statement_counts_chk'],
    ['consecutive_failures 음수', { consecutive_failures: -1 }, 'fin_full_statement_counts_chk'],
  ])('CHECK: %s 위반은 23514 로 거부된다', async (_name, over, constraint) => {
    await expectPg(ins(over), '23514', constraint);
    expect(await count()).toBe(0);
  });

  it('고정 길이 char 열은 길이 초과를 CHECK 보다 먼저 거부한다 (22001): currency 4자, fs_div 4자', async () => {
    await expectPg(ins({ currency: 'KRWW' }), '22001');
    await expectPg(ins({ fs_div: 'CFSS' }), '22001');
    expect(await count()).toBe(0);
  });

  it('필수 열이 NULL 이면 거부된다 (23502): status, rows, attempted_at', async () => {
    await expectPg(
      db.execute(sql`
        INSERT INTO fin_full_statement (corp_code, bsns_year, reprt_code, fs_div, status, attempted_at, updated_at)
        VALUES ('00126380', 2025, '11011', 'CFS', NULL, ${T}, ${T})`),
      '23502',
    );
    await expectPg(
      db.execute(sql`
        INSERT INTO fin_full_statement (corp_code, bsns_year, reprt_code, fs_div, status, rows, attempted_at, updated_at)
        VALUES ('00126380', 2025, '11011', 'CFS', 'no_data', NULL, ${T}, ${T})`),
      '23502',
    );
    await expectPg(
      db.execute(sql`
        INSERT INTO fin_full_statement (corp_code, bsns_year, reprt_code, fs_div, status, attempted_at, updated_at)
        VALUES ('00126380', 2025, '11011', 'CFS', 'no_data', NULL, ${T})`),
      '23502',
    );
    expect(await count()).toBe(0);
  });

  it('제약 이름이 계획한 대로 존재하고 보조 인덱스는 기본 키 하나뿐이며 FK 가 없다', async () => {
    const cons = (
      await db.execute(
        sql`SELECT conname, contype FROM pg_constraint WHERE conrelid = 'fin_full_statement'::regclass`,
      )
    ).rows as Array<{ conname: string; contype: string }>;
    expect(cons.map((c) => c.conname).sort()).toEqual(
      [
        'fin_full_statement_pk',
        'fin_full_statement_corp_code_chk',
        'fin_full_statement_bsns_year_chk',
        'fin_full_statement_reprt_code_chk',
        'fin_full_statement_fs_div_chk',
        'fin_full_statement_status_chk',
        'fin_full_statement_rcept_no_chk',
        'fin_full_statement_ok_rcept_chk',
        'fin_full_statement_currency_chk',
        'fin_full_statement_rows_chk',
        'fin_full_statement_counts_chk',
      ].sort(),
    );
    expect(cons.some((c) => c.contype === 'f')).toBe(false);
    const idx = (
      await db.execute(sql`SELECT indexname FROM pg_indexes WHERE tablename = 'fin_full_statement'`)
    ).rows.map((r) => (r as { indexname: string }).indexname);
    expect(idx).toEqual(['fin_full_statement_pk']);
  });
});

describe('fin_raw_statement (P3-M3)', () => {
  const T = '2026-12-15T00:00:00.000Z';
  const valid = (over: Record<string, unknown> = {}) => ({
    corp_code: '00126380',
    bsns_year: 2025,
    reprt_code: '11011',
    fs_div: 'CFS',
    rcept_no: '20260315000123',
    body: '{"status":"000","list":[]}',
    body_bytes: 25,
    ...over,
  });
  const ins = (over: Record<string, unknown> = {}) => {
    const v = valid(over);
    return db.execute(sql`
      INSERT INTO fin_raw_statement (corp_code, bsns_year, reprt_code, fs_div, rcept_no, body, body_bytes, first_seen_at, last_seen_at)
      VALUES (${v.corp_code}, ${v.bsns_year}, ${v.reprt_code}, ${v.fs_div}, ${v.rcept_no}, ${v.body}::jsonb,
              ${v.body_bytes}, ${T}, ${T})
    `);
  };
  const count = async () =>
    Number((await db.execute(sql`SELECT count(*)::int AS n FROM fin_raw_statement`)).rows[0]!.n);

  it('유효한 행이 들어간다. 정정공시(다른 rcept_no)는 같은 회사·연도·기준에서도 별도 버전으로 쌓인다', async () => {
    await ins();
    await ins({ rcept_no: '20260401000777' });
    expect(await count()).toBe(2);
  });

  it('기본 키(회사·연도·보고서·기준·접수번호)가 같으면 거부된다 (23505)', async () => {
    await ins();
    await expectPg(ins(), '23505', 'fin_raw_statement_pk');
    expect(await count()).toBe(1);
  });

  it.each([
    ['corp_code 형식', { corp_code: 'abc' }, 'fin_raw_statement_corp_code_chk'],
    ['bsns_year 범위', { bsns_year: 1999 }, 'fin_raw_statement_bsns_year_chk'],
    ['bsns_year 범위 위', { bsns_year: 2101 }, 'fin_raw_statement_bsns_year_chk'],
    ['reprt_code 집합', { reprt_code: '99999' }, 'fin_raw_statement_reprt_code_chk'],
    ['fs_div 집합', { fs_div: 'XXX' }, 'fin_raw_statement_fs_div_chk'],
    ['rcept_no 형식', { rcept_no: '2026031500012a' }, 'fin_raw_statement_rcept_no_chk'],
    ['body 가 배열', { body: '[]' }, 'fin_raw_statement_body_chk'],
    ['body 가 문자열', { body: '"x"' }, 'fin_raw_statement_body_chk'],
    ['body_bytes 음수', { body_bytes: -1 }, 'fin_raw_statement_body_bytes_chk'],
  ])('CHECK: %s 위반은 23514 로 거부된다', async (_name, over, constraint) => {
    await expectPg(ins(over), '23514', constraint);
    expect(await count()).toBe(0);
  });

  it('rcept_no 가 NULL 이면 거부된다 (기본 키 열, 23502). 원본은 접수번호가 있는 응답만 보관한다', async () => {
    await expectPg(ins({ rcept_no: null }), '23502');
    expect(await count()).toBe(0);
  });

  it('제약 이름이 계획한 대로 존재하고 보조 인덱스는 기본 키 하나뿐이며 FK 가 없다', async () => {
    const cons = (
      await db.execute(
        sql`SELECT conname, contype FROM pg_constraint WHERE conrelid = 'fin_raw_statement'::regclass`,
      )
    ).rows as Array<{ conname: string; contype: string }>;
    expect(cons.map((c) => c.conname).sort()).toEqual(
      [
        'fin_raw_statement_pk',
        'fin_raw_statement_corp_code_chk',
        'fin_raw_statement_bsns_year_chk',
        'fin_raw_statement_reprt_code_chk',
        'fin_raw_statement_fs_div_chk',
        'fin_raw_statement_rcept_no_chk',
        'fin_raw_statement_body_chk',
        'fin_raw_statement_body_bytes_chk',
      ].sort(),
    );
    expect(cons.some((c) => c.contype === 'f')).toBe(false);
    const idx = (
      await db.execute(sql`SELECT indexname FROM pg_indexes WHERE tablename = 'fin_raw_statement'`)
    ).rows.map((r) => (r as { indexname: string }).indexname);
    expect(idx).toEqual(['fin_raw_statement_pk']);
  });
});

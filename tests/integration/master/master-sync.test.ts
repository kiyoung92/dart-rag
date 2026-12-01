// AC2: 회사 마스터 동기화 멱등성 (합성 corpCode ZIP, 키 없음, 실제 Postgres 테스트 DB)
// - 같은 ZIP 을 두 번 → 두 번째는 sha256 로 건너뜀(변경 0)
// - corp_name 변경 → 갱신 1건, 중복 삽입 없음
// - 파일에서 사라진 회사는 삭제하지 않음
// - 공백 stock_code(" ") → NULL, 영숫자 종목코드 보존
import { eq, sql } from 'drizzle-orm';
import { strToU8, zipSync } from 'fflate';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  MASTER_UPSERT_BATCH_SIZE,
  getLastSuccessfulMasterSync,
  runMasterSync,
  sha256Hex,
  syncCorpMasterFromZip,
} from '@/core/master/sync';
import { CorpCodeParseError } from '@/core/master/parse-corp-code';
import { DartHaltedError } from '@/core/opendart/types';
import { noopLogger } from '@/core/shared/logger';
import { corp, corpMasterSync } from '@/db/schema/master';
import { createFakeClock } from '../../support/clock';
import { buildCorpCodeZip, corpCodeOf, type CorpFixtureRow } from '../../support/corp-zip';
import { createTestDb, truncateAll } from '../../support/db';

const { db, close } = createTestDb();
const clock = createFakeClock('2026-03-02T00:00:00.000Z');
const deps = { db, clock, logger: noopLogger };

beforeEach(async () => {
  clock.set('2026-03-02T00:00:00.000Z');
  await truncateAll(db);
});
afterAll(async () => close());

const baseRows = (): CorpFixtureRow[] => [
  {
    corpCode: '00126380',
    corpName: '삼성전자',
    corpEngName: 'SAMSUNG',
    stockCode: '005930',
    modifyDate: '20250101',
  },
  { corpCode: '00000001', corpName: '비상장 가나다', stockCode: ' ' },
  { corpCode: '00000002', corpName: '한진칼', stockCode: '0001A0' },
  { corpCode: '00000003', corpName: '소문자 코드', stockCode: '0001a1' },
];

async function snapshot() {
  const rows = await db.select().from(corp).orderBy(corp.corpCode);
  return rows.map((r) => ({
    ...r,
    firstSeenAt: r.firstSeenAt.toISOString(),
    lastSeenAt: r.lastSeenAt.toISOString(),
  }));
}

describe('첫 동기화', () => {
  it('모든 행을 삽입하고 이력을 success 로 기록한다', async () => {
    const zip = buildCorpCodeZip(baseRows());
    const res = await syncCorpMasterFromZip(deps, zip);
    expect(res).toMatchObject({
      status: 'success',
      rowsTotal: 4,
      inserted: 4,
      updated: 0,
      skippedRows: 0,
    });
    expect(res.sha256).toBe(sha256Hex(zip));

    const [log] = await db.select().from(corpMasterSync);
    expect(log).toMatchObject({
      status: 'success',
      rowsTotal: 4,
      inserted: 4,
      updated: 0,
      sourceSha256: sha256Hex(zip),
      errorCode: null,
    });
    expect(log!.finishedAt).not.toBeNull();
    expect((await getLastSuccessfulMasterSync(db))?.id).toBe(log!.id);
  });

  it('공백 stock_code 는 NULL, 영숫자 종목코드는 대문자로 보존한다 (AC1 전제)', async () => {
    await syncCorpMasterFromZip(deps, buildCorpCodeZip(baseRows()));
    const rows = await db.select().from(corp);
    const by = Object.fromEntries(rows.map((r) => [r.corpCode, r]));
    expect(by['00000001']!.stockCode).toBeNull();
    expect(by['00000002']!.stockCode).toBe('0001A0');
    expect(by['00000003']!.stockCode).toBe('0001A1');
    expect(by['00126380']).toMatchObject({
      stockCode: '005930',
      corpNameEng: 'SAMSUNG',
      modifyDate: '2025-01-01',
      corpCls: null,
    });
    // 공백 문자열이 어떤 형태로도 남지 않는다
    const { n } = (
      await db.execute(
        sql`SELECT count(*)::int AS n FROM corp WHERE stock_code IS NOT NULL AND btrim(stock_code) = ''`,
      )
    ).rows[0] as { n: number };
    expect(n).toBe(0);
  });
});

describe('멱등성', () => {
  it('같은 ZIP 을 두 번 실행하면 두 번째는 skipped 이고 행 내용이 완전히 같다', async () => {
    const zip = buildCorpCodeZip(baseRows());
    await syncCorpMasterFromZip(deps, zip);
    const before = await snapshot();

    clock.advance(60 * 60 * 1000);
    const second = await syncCorpMasterFromZip(deps, zip);
    expect(second).toMatchObject({ status: 'skipped', inserted: 0, updated: 0, rowsTotal: 4 });
    expect(await snapshot()).toEqual(before);

    const logs = await db.select().from(corpMasterSync).orderBy(corpMasterSync.id);
    expect(logs.map((l) => l.status)).toEqual(['success', 'skipped']);
    expect(logs[1]).toMatchObject({ sourceSha256: sha256Hex(zip), inserted: 0, updated: 0 });
  });

  it('바이트가 달라도(압축 수준 차이) 내용이 같으면 변경 0건이고 last_seen_at 도 그대로다', async () => {
    const rows = baseRows();
    const zip1 = buildCorpCodeZip(rows, { level: 6 });
    const zip2 = buildCorpCodeZip(rows, { level: 0 });
    expect(sha256Hex(zip1)).not.toBe(sha256Hex(zip2));

    await syncCorpMasterFromZip(deps, zip1);
    const before = await snapshot();
    clock.advance(24 * 60 * 60 * 1000);
    const res = await syncCorpMasterFromZip(deps, zip2);
    expect(res).toMatchObject({ status: 'success', inserted: 0, updated: 0, rowsTotal: 4 });
    expect(await snapshot()).toEqual(before);
  });

  it('행 순서만 바뀌어도 변경 0건', async () => {
    await syncCorpMasterFromZip(deps, buildCorpCodeZip(baseRows()));
    const before = await snapshot();
    const res = await syncCorpMasterFromZip(deps, buildCorpCodeZip([...baseRows()].reverse()));
    expect(res).toMatchObject({ status: 'success', inserted: 0, updated: 0 });
    expect(await snapshot()).toEqual(before);
  });
});

describe('변경 반영', () => {
  it('corp_name 이 바뀌면 갱신 1건, 삽입 0건이며 중복 행이 생기지 않는다', async () => {
    await syncCorpMasterFromZip(deps, buildCorpCodeZip(baseRows()));
    const before = await snapshot();

    clock.advance(24 * 60 * 60 * 1000);
    const changed = baseRows();
    changed[0] = { ...changed[0]!, corpName: '삼성전자(주)' };
    const res = await syncCorpMasterFromZip(deps, buildCorpCodeZip(changed));
    expect(res).toMatchObject({ status: 'success', inserted: 0, updated: 1, rowsTotal: 4 });

    const after = await snapshot();
    expect(after).toHaveLength(before.length);
    const target = after.find((r) => r.corpCode === '00126380')!;
    expect(target.corpName).toBe('삼성전자(주)');
    expect(target.firstSeenAt).toBe(before.find((r) => r.corpCode === '00126380')!.firstSeenAt);
    expect(target.lastSeenAt).not.toBe(before.find((r) => r.corpCode === '00126380')!.lastSeenAt);
    // 나머지 행은 그대로
    expect(after.filter((r) => r.corpCode !== '00126380')).toEqual(
      before.filter((r) => r.corpCode !== '00126380'),
    );
    const { n } = (
      await db.execute(sql`SELECT count(*)::int AS n FROM corp WHERE corp_code = '00126380'`)
    ).rows[0] as { n: number };
    expect(n).toBe(1);
  });

  it('stock_code 가 공백 → 값으로 바뀌어도 갱신 1건 (상장 반영)', async () => {
    await syncCorpMasterFromZip(deps, buildCorpCodeZip(baseRows()));
    const changed = baseRows();
    changed[1] = { ...changed[1]!, stockCode: '123456' };
    const res = await syncCorpMasterFromZip(deps, buildCorpCodeZip(changed));
    expect(res).toMatchObject({ inserted: 0, updated: 1 });
    const [r] = await db.select().from(corp).where(eq(corp.corpCode, '00000001'));
    expect(r!.stockCode).toBe('123456');
  });

  it('새 회사는 삽입 1건', async () => {
    await syncCorpMasterFromZip(deps, buildCorpCodeZip(baseRows()));
    const res = await syncCorpMasterFromZip(
      deps,
      buildCorpCodeZip([...baseRows(), { corpCode: '00000004', corpName: '신규 회사' }]),
    );
    expect(res).toMatchObject({ inserted: 1, updated: 0, rowsTotal: 5 });
  });

  it('파일에서 사라진 회사는 삭제하지 않는다', async () => {
    await syncCorpMasterFromZip(deps, buildCorpCodeZip(baseRows()));
    const res = await syncCorpMasterFromZip(deps, buildCorpCodeZip(baseRows().slice(0, 2)));
    expect(res).toMatchObject({ status: 'success', inserted: 0, updated: 0, rowsTotal: 2 });
    const codes = (await db.select({ c: corp.corpCode }).from(corp).orderBy(corp.corpCode)).map(
      (r) => r.c,
    );
    expect(codes).toEqual(['00000001', '00000002', '00000003', '00126380']);
  });

  it('동기화는 corp_cls (list.json 에서 채우는 값)를 건드리지 않는다', async () => {
    await syncCorpMasterFromZip(deps, buildCorpCodeZip(baseRows()));
    await db.update(corp).set({ corpCls: 'Y' }).where(eq(corp.corpCode, '00126380'));
    const changed = baseRows();
    changed[0] = { ...changed[0]!, corpName: '삼성전자 변경' };
    await syncCorpMasterFromZip(deps, buildCorpCodeZip(changed));
    const [r] = await db.select().from(corp).where(eq(corp.corpCode, '00126380'));
    expect(r).toMatchObject({ corpName: '삼성전자 변경', corpCls: 'Y' });
  });

  it('XML 안에서 같은 corp_code 가 반복되어도 한 행만 남는다 (마지막 값)', async () => {
    const zip = buildCorpCodeZip([
      { corpCode: '00000001', corpName: '이전' },
      { corpCode: '00000001', corpName: '이후' },
    ]);
    const res = await syncCorpMasterFromZip(deps, zip);
    expect(res).toMatchObject({ rowsTotal: 1, inserted: 1 });
    expect((await db.select().from(corp))[0]!.corpName).toBe('이후');
  });

  it('형식이 잘못된 행은 건너뛰고 skippedRows 로 보고한다', async () => {
    const res = await syncCorpMasterFromZip(
      deps,
      buildCorpCodeZip([...baseRows(), { corpCode: '123', corpName: '잘못된 코드' }]),
    );
    expect(res).toMatchObject({ rowsTotal: 4, skippedRows: 1 });
  });
});

describe('배치 upsert (1,000건 단위)', () => {
  it('배치 경계를 넘는 대량 행도 멱등이며 변경분만 갱신한다', async () => {
    const n = MASTER_UPSERT_BATCH_SIZE * 2 + 345;
    const rows: CorpFixtureRow[] = Array.from({ length: n }, (_, i) => ({
      corpCode: corpCodeOf(10_000 + i),
      corpName: `합성회사${i}`,
      stockCode: i % 7 === 0 ? String(100_000 + i) : ' ',
    }));
    const first = await syncCorpMasterFromZip(deps, buildCorpCodeZip(rows));
    expect(first).toMatchObject({ rowsTotal: n, inserted: n, updated: 0 });

    const second = await syncCorpMasterFromZip(deps, buildCorpCodeZip(rows, { level: 1 }));
    expect(second).toMatchObject({ status: 'success', inserted: 0, updated: 0 });

    const changed = rows.map((r, i) =>
      i % 500 === 0 ? { ...r, corpName: `${r.corpName}-변경` } : r,
    );
    const expectedUpdates = Math.ceil(n / 500);
    const third = await syncCorpMasterFromZip(deps, buildCorpCodeZip(changed));
    expect(third).toMatchObject({ inserted: 0, updated: expectedUpdates });
    const { total } = (await db.execute(sql`SELECT count(*)::int AS total FROM corp`)).rows[0] as {
      total: number;
    };
    expect(total).toBe(n);
  });
});

describe('실패 처리', () => {
  it('ZIP 이 아니면 CorpCodeParseError, 이력은 failed(parse_error), 회사 테이블은 변하지 않는다', async () => {
    await syncCorpMasterFromZip(deps, buildCorpCodeZip(baseRows()));
    const before = await snapshot();
    await expect(syncCorpMasterFromZip(deps, strToU8('not a zip'))).rejects.toBeInstanceOf(
      CorpCodeParseError,
    );
    expect(await snapshot()).toEqual(before);
    const logs = await db.select().from(corpMasterSync).orderBy(corpMasterSync.id);
    expect(logs.at(-1)).toMatchObject({ status: 'failed', errorCode: 'parse_error' });
    // 실패한 해시는 "마지막 성공"이 아니므로 같은 파일을 다시 시도할 수 있다
    expect((await getLastSuccessfulMasterSync(db))?.rowsTotal).toBe(4);
  });

  it('XML 엔트리가 없는 ZIP 도 실패로 기록한다', async () => {
    const zip = zipSync({ 'a.txt': strToU8('x') });
    await expect(syncCorpMasterFromZip(deps, zip)).rejects.toBeInstanceOf(CorpCodeParseError);
    expect((await db.select().from(corpMasterSync))[0]).toMatchObject({
      status: 'failed',
      errorCode: 'parse_error',
    });
  });

  it('동시에 같은 ZIP 을 두 번 실행해도 중복 행이 없고 합계가 맞다', async () => {
    const zip = buildCorpCodeZip(baseRows());
    const results = await Promise.allSettled([
      syncCorpMasterFromZip(deps, zip),
      syncCorpMasterFromZip(deps, zip),
    ]);
    expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
    const inserted = results.reduce(
      (s, r) => s + (r.status === 'fulfilled' ? r.value.inserted : 0),
      0,
    );
    expect(inserted).toBe(4);
    expect(await db.select().from(corp)).toHaveLength(4);
  });
});

describe('runMasterSync (master.sync 핸들러 본체)', () => {
  it('다운로드한 ZIP 으로 동기화하고, 같은 파일이면 skipped', async () => {
    const zip = buildCorpCodeZip(baseRows());
    const calls: unknown[] = [];
    const client = {
      downloadCorpCode: async (ctx?: unknown) => {
        calls.push(ctx);
        return zip;
      },
    };
    const a = await runMasterSync({ ...deps, client });
    const b = await runMasterSync({ ...deps, client });
    expect(a.status).toBe('success');
    expect(b.status).toBe('skipped');
    expect(calls[0]).toMatchObject({ purpose: 'master' });
  });

  it('다운로드 실패도 failed 이력으로 남기고 오류를 다시 던진다 (회사 테이블은 그대로)', async () => {
    const client = {
      downloadCorpCode: async () => {
        throw new DartHaltedError('rate_limited', null);
      },
    };
    await expect(runMasterSync({ ...deps, client })).rejects.toBeInstanceOf(DartHaltedError);
    const [log] = await db.select().from(corpMasterSync);
    expect(log).toMatchObject({ status: 'failed', errorCode: 'halted', sourceSha256: null });
    expect(await db.select().from(corp)).toHaveLength(0);
  });
});

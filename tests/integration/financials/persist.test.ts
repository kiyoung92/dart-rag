// P3-M1 persistFinRows / recordFinBatch 직접 검증 (DB-F1, DB-F2, CR-F3/DB-F3).
// - 1,000행을 넘는 한 번의 저장(여러 INSERT 청크): 건수 누적, 재실행 0행 변경(xmin 유지), 청크 경계를 넘는 정리 삭제
// - 실패 목록은 최근 50건만 남기고 batches_failed 는 전체 수를 센다
// - 정리 삭제 범위: 형식 오류 행의 아는 계정은 마지막 정상 값을 유지하고, 매핑된 행이 없는 회사·기준은 지우지 않는다
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  FIN_UPSERT_CHUNK,
  persistFinRows,
  recordFinBatch,
  startFinPass,
} from '@/core/financials/persist';
import { FIN_FAILURES_KEEP } from '@/core/financials/plan';
import { readFinBulkStatus } from '@/server/queries/status';
import { createTestDb, truncateAll } from '../../support/db';
import {
  FIN_YEAR,
  finPeriods,
  finRows,
  finRowsFor,
  seedListed,
  type RowOpts,
} from '../../support/fin-bulk';
import { code } from '../../support/ingestion';

const { db, close } = createTestDb();
const PERIOD = { bsnsYear: FIN_YEAR, reprtCode: '11011' as const };
const T0 = new Date('2026-12-15T03:00:00.000Z');

beforeEach(async () => {
  await truncateAll(db);
});
afterAll(async () => close());

const codesOf = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => code(from + i));

/** corp n 의 행 (옵션은 회사별) */
const rowsOf = (from: number, to: number, per: (n: number) => RowOpts = () => ({})) =>
  Array.from({ length: to - from + 1 }, (_, i) => finRowsFor(from + i, per(from + i))).flat();

const persist = (codes: string[], rows: Array<Record<string, string>>, now = T0) =>
  persistFinRows(db, { period: PERIOD, codes, rows: rows as never, now });

const snapshot = async () =>
  (
    await db.execute(
      sql`SELECT corp_code, fs_div, account_key, xmin::text AS x, updated_at FROM fin_key_account ORDER BY corp_code, fs_div, account_key`,
    )
  ).rows;

describe('DB-F1: 여러 INSERT 청크 (한 번에 1,000행 초과)', () => {
  const N = 130; // 130 × 8 = 1,040행 > FIN_UPSERT_CHUNK

  it('청크 크기보다 많은 행을 한 번에 저장하면 모두 들어가고 inserted 가 청크를 넘어 누적된다', async () => {
    expect(N * 8).toBeGreaterThan(FIN_UPSERT_CHUNK);
    await seedListed(db, N);
    const res = await persist(codesOf(1, N), rowsOf(1, N));
    expect(res).toMatchObject({
      inserted: N * 8,
      updated: 0,
      deleted: 0,
      unchanged: 0,
      presentCorps: N,
    });
    expect(await finRows(db)).toHaveLength(N * 8);
    // 둘째 청크에만 들어간 회사(마지막 회사)도 저장됐다
    expect((await finRows(db)).filter((r) => r.corpCode === code(N))).toHaveLength(8);
  });

  it('같은 응답으로 다시 저장하면 inserted/updated/deleted 가 0 이고 xmin·updated_at 이 그대로다', async () => {
    await seedListed(db, N);
    await persist(codesOf(1, N), rowsOf(1, N));
    const before = await snapshot();
    expect(before).toHaveLength(N * 8);
    const again = await persist(codesOf(1, N), rowsOf(1, N), new Date(T0.getTime() + 60_000));
    expect(again).toMatchObject({ inserted: 0, updated: 0, deleted: 0, unchanged: N * 8 });
    expect(await snapshot()).toEqual(before);
  });

  it('두 청크에 걸친 변경: 갱신 건수가 청크를 넘어 누적되고, 둘째 청크 회사의 사라진 계정도 정리 삭제된다', async () => {
    await seedListed(db, N);
    await persist(codesOf(1, N), rowsOf(1, N));
    // 회사 1(첫 청크)·129(둘째 청크): 자산총계 사라짐, 회사 130(둘째 청크): 매출액 변경
    const next = rowsOf(1, N, (n) => {
      if (n === 1 || n === 129) return { omitAssets: true };
      if (n === N) return { amounts: { revenue: '12,345' } };
      return {};
    });
    const res = await persist(codesOf(1, N), next, new Date(T0.getTime() + 60_000));
    expect(res).toMatchObject({
      inserted: 0,
      updated: 2, // 회사 130 의 CFS·OFS 매출액
      deleted: 4, // 회사 1·129 의 CFS·OFS 자산총계
      unchanged: N * 8 - 4 - 2,
    });
    const after = await finRows(db);
    expect(after).toHaveLength(N * 8 - 4);
    for (const n of [1, 129]) {
      expect(after.filter((r) => r.corpCode === code(n)).map((r) => r.accountKey)).not.toContain(
        'total_assets',
      );
    }
    expect(
      after
        .filter((r) => r.corpCode === code(N) && r.accountKey === 'revenue')
        .map((r) => r.thstrmAmount),
    ).toEqual([12345n, 12345n]);
  });
});

describe('DB-F2: 실패 목록은 최근 50건만 남긴다', () => {
  const failure = (i: number) => ({
    first: code(i),
    last: code(i),
    size: 1,
    errorClass: 'dart_021',
    dartStatus: '021',
    at: new Date(T0.getTime() + i * 1000).toISOString(),
  });

  it('배치마다 실패를 1건씩 55번 기록하면 최근 50건(#6..#55)이 오래된 순으로 남고 batches_failed 는 55 다', async () => {
    await startFinPass(db, PERIOD, T0);
    for (let i = 1; i <= 55; i++) {
      await recordFinBatch(
        db,
        PERIOD,
        { cursor: code(i), ok: 0, noData: 0, failures: [failure(i)] },
        T0,
      );
    }
    const [row] = await finPeriods(db);
    expect(row!.batchesFailed).toBe(55);
    const stored = row!.failures as Array<{ first: string }>;
    expect(stored).toHaveLength(FIN_FAILURES_KEEP);
    expect(stored[0]!.first).toBe(code(6));
    expect(stored.at(-1)!.first).toBe(code(55));
    expect(stored.map((f) => f.first)).toEqual(codesOf(6, 55)); // 저장 순서는 오래된 것부터

    // 관리자 DTO 는 최근 순
    const admin = await readFinBulkStatus(db, true);
    const failures = admin.periods[0]!.failures!;
    expect(failures).toHaveLength(50);
    expect(failures[0]!.firstCorpCode).toBe(code(55));
    expect(failures.at(-1)!.firstCorpCode).toBe(code(6));
    // 방문자 DTO 에는 실패 목록이 없다
    expect((await readFinBulkStatus(db, false)).periods[0]!.failures).toBeNull();
  });

  it('한 번에 60건을 기록해도 마지막 50건(#11..#60)만 남고 batches_failed 는 60 이다', async () => {
    await startFinPass(db, PERIOD, T0);
    const many = Array.from({ length: 60 }, (_, i) => failure(i + 1));
    await recordFinBatch(db, PERIOD, { cursor: code(60), ok: 0, noData: 0, failures: many }, T0);
    const [row] = await finPeriods(db);
    expect(row!.batchesFailed).toBe(60);
    const stored = row!.failures as Array<{ first: string }>;
    expect(stored.map((f) => f.first)).toEqual(codesOf(11, 60));
  });

  it('50건 이하이면 모두 그대로 남고 새 패스 시작 시 비워진다', async () => {
    await startFinPass(db, PERIOD, T0);
    await recordFinBatch(
      db,
      PERIOD,
      { cursor: code(3), ok: 1, noData: 1, failures: [failure(1), failure(2)] },
      T0,
    );
    const [row] = await finPeriods(db);
    expect(row).toMatchObject({ batchesOk: 1, batchesNoData: 1, batchesFailed: 2 });
    expect((row!.failures as unknown[]).length).toBe(2);
    await startFinPass(db, PERIOD, T0);
    const [reset] = await finPeriods(db);
    expect(reset).toMatchObject({ batchesFailed: 0, failures: [] });
  });
});

describe('CR-F3 / DB-F3: 정리 삭제 범위', () => {
  const stored = async (n: number) => (await finRows(db)).filter((r) => r.corpCode === code(n));
  const amountOf = (rows: Awaited<ReturnType<typeof stored>>, fs: string, key: string) =>
    rows.find((r) => r.fsDiv === fs && r.accountKey === key)?.thstrmAmount;

  it('(a) 아는 계정이 형식 오류(ord 가 숫자가 아님)로 오면 그 키의 저장 값을 지우지 않고 유지한다', async () => {
    await seedListed(db, 2);
    await persist(codesOf(1, 2), rowsOf(1, 2));
    const before = await stored(1);
    expect(before).toHaveLength(8);
    const assets = amountOf(before, 'CFS', 'total_assets');
    expect(assets).toBeDefined();

    // 회사 1: CFS 자산총계·당기순이익(손실) 두 행의 ord 가 깨졌다. 매출액은 정상(값 변경)
    const rows = finRowsFor(1, { amounts: { revenue: '555' } }).map((r) =>
      r.fs_div === 'CFS' && (r.account_nm === '자산총계' || r.account_nm === '당기순이익(손실)')
        ? { ...r, ord: 'abc' }
        : r,
    );
    const res = await persist(
      codesOf(1, 2),
      [...rows, ...finRowsFor(2)],
      new Date(T0.getTime() + 1000),
    );
    expect(res.invalidRows).toBe(3);
    expect(res.deleted).toBe(0);
    const after = await stored(1);
    expect(after).toHaveLength(8); // 아무 키도 지워지지 않았다
    expect(amountOf(after, 'CFS', 'total_assets')).toBe(assets); // 마지막 정상 값 유지
    expect(amountOf(after, 'CFS', 'net_income')).toBe(amountOf(before, 'CFS', 'net_income'));
    expect(amountOf(after, 'CFS', 'net_income_secondary')).toBe(
      amountOf(before, 'CFS', 'net_income_secondary'),
    );
    expect(amountOf(after, 'CFS', 'revenue')).toBe(555n); // 정상 행은 갱신된다
    expect(amountOf(after, 'OFS', 'revenue')).toBe(555n);
  });

  it('(a) 형식 오류가 아닌 정상 응답에서 사라진 계정은 여전히 지운다 (유지 규칙이 정리를 막지 않는다)', async () => {
    await seedListed(db, 1);
    await persist(codesOf(1, 1), rowsOf(1, 1));
    // 자산총계는 응답에서 완전히 사라지고, 매출액 한 행만 형식 오류
    const rows = finRowsFor(1, { omitAssets: true }).map((r) =>
      r.fs_div === 'CFS' && r.account_nm === '매출액' ? { ...r, currency: 'krw' } : r,
    );
    const res = await persist([code(1)], rows, new Date(T0.getTime() + 1000));
    expect(res.invalidRows).toBe(1);
    expect(res.deleted).toBe(2); // 자산총계 CFS·OFS
    const after = await stored(1);
    expect(after.map((r) => r.accountKey)).not.toContain('total_assets');
    expect(amountOf(after, 'CFS', 'revenue')).toBeDefined(); // 형식 오류 행의 키는 유지
  });

  it('(b) 형식은 맞지만 모두 매핑되지 않는 회사(계정명 변경 등)는 저장된 행을 하나도 지우지 않는다', async () => {
    await seedListed(db, 2);
    await persist(codesOf(1, 2), rowsOf(1, 2));
    const before1 = await stored(1);
    const renamed = finRowsFor(1).map((r) => ({ ...r, account_nm: `${r.account_nm} (개정)` }));
    const res = await persist(
      [code(1), code(2)],
      [...renamed, ...finRowsFor(2)],
      new Date(T0.getTime() + 1000),
    );
    expect(res.unknownAccounts).toBe(8);
    expect(res.deleted).toBe(0);
    expect(res.presentCorps).toBe(2); // 로그 집계는 형식이 맞는 행이 있는 회사 수 그대로
    expect(await stored(1)).toEqual(before1);
  });

  it('(c) CFS 행만 매핑된 회사는 저장된 OFS 행을 지우지 않는다. CFS 에서 사라진 계정은 지운다', async () => {
    await seedListed(db, 1);
    await persist(codesOf(1, 1), rowsOf(1, 1));
    const before = await stored(1);
    const ofsBefore = before.filter((r) => r.fsDiv === 'OFS');
    expect(ofsBefore).toHaveLength(4);

    // 이번 응답에는 CFS 만 있고 자산총계가 빠져 있다
    const res = await persist(
      [code(1)],
      finRowsFor(1, { fsDivs: ['CFS'], omitAssets: true }),
      new Date(T0.getTime() + 1000),
    );
    expect(res.deleted).toBe(1); // CFS 자산총계만
    const after = await stored(1);
    expect(after.filter((r) => r.fsDiv === 'OFS')).toEqual(ofsBefore);
    expect(after.filter((r) => r.fsDiv === 'CFS').map((r) => r.accountKey)).not.toContain(
      'total_assets',
    );
    expect(after).toHaveLength(before.length - 1);
  });

  it('응답에 행이 하나도 없는 회사와 요청하지 않은 회사의 행은 지우지 않는다', async () => {
    await seedListed(db, 3);
    await persist(codesOf(1, 3), rowsOf(1, 3));
    const before = await finRows(db);
    // 회사 1 만 응답에 있고(같은 값), 회사 2 는 요청했지만 응답이 없으며, 회사 3 은 요청하지 않았다
    const res = await persist([code(1), code(2)], finRowsFor(1), new Date(T0.getTime() + 1000));
    expect(res).toMatchObject({ deleted: 0, inserted: 0, updated: 0 });
    expect(await finRows(db)).toEqual(before);
  });
});

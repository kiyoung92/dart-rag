// P3-M1 일괄 적재 (fin.bulk_load 본체): 호출 수, 저장 값·출처, 멱등 재실행, 013·부분 응답, 정정 덮어쓰기, HTML-200 분할, 첫 적재 상한, 로그·last_error 비노출.
// 모의 모집단: 상장사 250곳(3배치). 실제 OpenDART 는 호출하지 않는다 (가짜 fetch).
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { persistFinRows } from '@/core/financials/persist';
import { runFinBulkLoad, type FinBulkConfig } from '@/core/financials/bulk-load';
import { enqueueJob } from '@/core/jobs/queues';
import { processNextJob } from '@/core/jobs/runner';
import { jobs } from '@/db/schema/ops';
import { createHandlers } from '@/worker/handlers';
import { FAKE_DART_KEY, ledgerRows, statusJson } from '../../support/dart-client';
import { createTestDb, truncateAll } from '../../support/db';
import {
  FIN_YEAR,
  HTML_SENTINEL,
  createFinHarness,
  finPeriods,
  finRows,
  finRowsFor,
  htmlResponse,
  rceptNoOf,
  seedListed,
  type FinHarness,
} from '../../support/fin-bulk';
import { code } from '../../support/ingestion';

const { db, close } = createTestDb();

beforeEach(async () => {
  await truncateAll(db);
});
afterAll(async () => close());

const run = (h: FinHarness, cfg: Partial<FinBulkConfig> = {}) =>
  runFinBulkLoad(
    { db, client: h.client, clock: h.clock, logger: h.captured.logger },
    { years: 1, reason: 'scheduled', ...cfg },
  );

/** 응답이 있는(HTTP 시도가 끝난) 원장 행 중 DART 가 000/013 으로 답한 것 */
const okCalls = async () =>
  (await ledgerRows(db)).filter((r) => r.dartStatus === '000' || r.dartStatus === '013');

describe('P3-2: 호출 수와 저장 (N = 250)', () => {
  it('기간 1개에 정확히 ceil(250/100) = 3 번 성공 호출하고, 모든 회사를 100개씩 corp_code 순으로 묶는다', async () => {
    await seedListed(db, 250);
    const h = createFinHarness({ db });
    const res = await run(h);
    expect(res.outcome).toBe('completed');
    expect((await okCalls()).length).toBe(3);
    expect((await ledgerRows(db)).length).toBe(3);
    const qs = h.queries();
    expect(qs.map((q) => q.codes.length)).toEqual([100, 100, 50]);
    expect(qs.map((q) => q.codes[0])).toEqual([code(1), code(101), code(201)]);
    expect(qs.every((q) => q.bsnsYear === FIN_YEAR && q.reprtCode === '11011')).toBe(true);
    // 같은 회사를 두 번 요청하지 않는다
    expect(new Set(qs.flatMap((q) => q.codes)).size).toBe(250);
    const [period] = await finPeriods(db);
    expect(period).toMatchObject({
      bsnsYear: FIN_YEAR,
      reprtCode: '11011',
      status: 'completed',
      stopReason: null,
      corpCount: 250,
      batchesOk: 3,
      batchesNoData: 0,
      batchesFailed: 0,
      cursorCorpCode: null,
    });
    expect(period!.lastCompletedAt).toEqual(h.clock.now());
    expect(period!.failures).toEqual([]);
  });

  it('상장사가 아닌 회사(stock_code 없음)는 조회하지 않는다', async () => {
    await seedListed(db, 3);
    await db.execute(sql`UPDATE corp SET stock_code = NULL WHERE corp_code = ${code(2)}`);
    const h = createFinHarness({ db });
    await run(h);
    expect(h.queries().flatMap((q) => q.codes)).toEqual([code(1), code(3)]);
  });
});

describe('P3-5: 저장 값과 출처 열', () => {
  it('회사·회계연도·보고서·기준·계정 키와 원문 출처(sj_div, account_nm, ord, currency, rcept_no, thstrm_dt, 기간)를 저장한다', async () => {
    await seedListed(db, 2);
    const h = createFinHarness({ db });
    h.setRows((n, q) => finRowsFor(n, { year: q.bsnsYear, withUnknown: true }));
    await run(h);
    const rows = await finRows(db);
    // 회사 2 × 기준 2 × (자산총계, 매출액, 당기순이익 2개) = 16, 모르는 계정은 저장하지 않는다
    expect(rows).toHaveLength(16);
    expect(rows.map((r) => r.accountKey)).not.toContain('알 수 없는 계정 XYZ');
    const assets = rows.find(
      (r) => r.corpCode === code(1) && r.fsDiv === 'CFS' && r.accountKey === 'total_assets',
    )!;
    expect(assets).toMatchObject({
      corpCode: code(1),
      bsnsYear: FIN_YEAR,
      reprtCode: '11011',
      fsDiv: 'CFS',
      accountKey: 'total_assets',
      sjDiv: 'BS',
      accountNm: '자산총계',
      ord: 10,
      currency: 'KRW',
      rceptNo: rceptNoOf(1),
      thstrmDt: '2025.12.31 현재',
      periodStart: null,
      periodEnd: '2025-12-31',
    });
    // 금액은 콤마 숫자를 정확한 정수(bigint)로 바꾼 값이다
    expect(assets.thstrmAmount).toBe(BigInt((1 * 1000 + 25) * 1_000_000 + 1));
    expect(typeof assets.thstrmAmount).toBe('bigint');
    const revenue = rows.find(
      (r) => r.corpCode === code(1) && r.fsDiv === 'CFS' && r.accountKey === 'revenue',
    )!;
    expect(revenue).toMatchObject({
      thstrmDt: '2025.01.01 ~ 2025.12.31',
      periodStart: '2025-01-01',
      periodEnd: '2025-12-31',
    });
  });

  it('당기순이익(손실) 두 행은 ord 가 작은 쪽이 net_income, 큰 쪽이 net_income_secondary 로 둘 다 저장된다', async () => {
    await seedListed(db, 1);
    const h = createFinHarness({ db });
    h.setRows((n, q) => {
      const rows = finRowsFor(n, {
        year: q.bsnsYear,
        fsDivs: ['CFS'],
        amounts: { netIncome1: '111', netIncome2: '222' },
      });
      return rows.reverse(); // 입력 순서와 무관해야 한다
    });
    await run(h);
    const rows = await finRows(db);
    const ni = rows.find((r) => r.accountKey === 'net_income')!;
    const ni2 = rows.find((r) => r.accountKey === 'net_income_secondary')!;
    expect(ni).toMatchObject({ ord: 29, thstrmAmount: 111n });
    expect(ni2).toMatchObject({ ord: 61, thstrmAmount: 222n });
  });

  it("금액 '-' 는 NULL 로, 음수와 매우 큰 값은 정확한 정수로 저장하고 0 이나 부동소수점이 되지 않는다", async () => {
    await seedListed(db, 1);
    const h = createFinHarness({ db });
    h.setRows((n, q) =>
      finRowsFor(n, {
        year: q.bsnsYear,
        fsDivs: ['CFS'],
        amounts: {
          assets: '9,007,199,254,740,993', // 2^53 + 1: Number 로는 표현할 수 없다
          revenue: '-',
          netIncome1: '-1,234,567',
          netIncome2: 'abc', // 형식 오류 → NULL (0 이 아니다)
        },
      }),
    );
    await run(h);
    const by = Object.fromEntries((await finRows(db)).map((r) => [r.accountKey, r.thstrmAmount]));
    expect(by.total_assets).toBe(9007199254740993n);
    expect(by.revenue).toBeNull();
    expect(by.net_income).toBe(-1234567n);
    expect(by.net_income_secondary).toBeNull();
  });
});

describe('P3-2: 같은 응답으로 다시 실행하면 값 행이 하나도 바뀌지 않는다', () => {
  it('manual 재실행(갱신)에서 xmin 과 updated_at 이 그대로이고 persistFinRows 의 inserted/updated/deleted 가 모두 0 이다', async () => {
    await seedListed(db, 120);
    const h = createFinHarness({ db });
    await run(h);
    const snapshot = async () =>
      (
        await db.execute(
          sql`SELECT corp_code, fs_div, account_key, xmin::text AS x, updated_at FROM fin_key_account ORDER BY corp_code, fs_div, account_key`,
        )
      ).rows;
    const before = await snapshot();
    expect(before.length).toBe(120 * 8);

    h.clock.advance(60_000);
    const callsBefore = h.queries().length;
    const res = await run(h, { reason: 'manual' });
    expect(res.outcome).toBe('completed');
    expect(res.periods[0]!.kind).toBe('refresh');
    expect(h.queries().length - callsBefore).toBe(2); // 120곳 = 2배치
    expect(await snapshot()).toEqual(before);

    // 저장 함수 단위: 응답이 같으면 0행 변경
    const codes = Array.from({ length: 100 }, (_, i) => code(i + 1));
    const rows = codes.flatMap((c) => finRowsFor(Number(c)));
    const again = await persistFinRows(db, {
      period: { bsnsYear: FIN_YEAR, reprtCode: '11011' },
      codes,
      rows: rows as never,
      now: new Date(h.clock.now().getTime() + 1000),
    });
    expect(again).toMatchObject({ inserted: 0, updated: 0, deleted: 0, unchanged: 100 * 8 });
    expect(await snapshot()).toEqual(before);
  });
});

describe('P3-4: 013 과 부분 응답', () => {
  it('013 배치는 batches_no_data 로 세고 실패가 아니며 다음 배치를 계속 처리한다', async () => {
    await seedListed(db, 250);
    const h = createFinHarness({ db });
    h.setRows((n, q) => (n >= 101 && n <= 200 ? null : finRowsFor(n, { year: q.bsnsYear })));
    const res = await run(h);
    expect(res.outcome).toBe('completed');
    expect(h.queries()).toHaveLength(3);
    const [period] = await finPeriods(db);
    expect(period).toMatchObject({
      status: 'completed',
      batchesOk: 2,
      batchesNoData: 1,
      batchesFailed: 0,
      corpCount: 150,
    });
    expect(period!.failures).toEqual([]);
    const rows = await ledgerRows(db);
    expect(rows.map((r) => r.dartStatus)).toEqual(['000', '013', '000']);
    expect(rows.every((r) => r.errorClass === null)).toBe(true);
  });

  it('000 이지만 일부 회사만 응답에 있어도 정상이다 (없는 회사는 저장되지 않고 실패도 아니다)', async () => {
    await seedListed(db, 100);
    const h = createFinHarness({ db });
    h.setRows((n, q) => (n % 2 === 0 ? null : finRowsFor(n, { year: q.bsnsYear })));
    await run(h);
    const [period] = await finPeriods(db);
    expect(period).toMatchObject({
      batchesOk: 1,
      batchesFailed: 0,
      batchesNoData: 0,
      corpCount: 50,
    });
    const corps = new Set((await finRows(db)).map((r) => r.corpCode));
    expect(corps.size).toBe(50);
    expect(corps.has(code(2))).toBe(false);
  });

  it('021 같은 요청 오류는 실패 배치로 기록하고 pass 는 끝까지 간다', async () => {
    await seedListed(db, 250);
    const h = createFinHarness({ db });
    h.onCall((_q, i) => (i === 1 ? statusJson('021') : undefined));
    const res = await run(h);
    expect(res.outcome).toBe('completed');
    expect(h.queries()).toHaveLength(3);
    const [period] = await finPeriods(db);
    expect(period).toMatchObject({ status: 'completed', batchesOk: 2, batchesFailed: 1 });
    expect(period!.failures).toEqual([
      expect.objectContaining({
        first: code(101),
        last: code(200),
        size: 100,
        errorClass: 'dart_021',
        dartStatus: '021',
      }),
    ]);
  });
});

describe('CR-F2: 갱신 대상이 아닌 연도의 실패 배치 재실행 (retry)', () => {
  it('L−2 의 실패 배치는 주기 안에서는 다시 요청하지 않고, 7일이 지나면 retry 로 그 연도를 다시 받아 채운다', async () => {
    await seedListed(db, 120); // 연도당 2배치
    const h = createFinHarness({ db });
    // 첫 적재: 2023(L−2)의 첫 배치만 021 로 실패한다
    h.onCall((q) =>
      q.bsnsYear === 2023 && q.codes[0] === code(1) ? statusJson('021') : undefined,
    );
    expect((await run(h, { years: 3 })).outcome).toBe('completed');
    const failed = (await finPeriods(db)).find((x) => x.bsnsYear === 2023)!;
    expect(failed).toMatchObject({ status: 'completed', batchesOk: 1, batchesFailed: 1 });
    expect((await finRows(db)).filter((r) => r.bsnsYear === 2023)).toHaveLength(20 * 8);

    // 주기 안(6일): 아무것도 다시 받지 않는다
    h.clock.advance(6 * 24 * 3600_000);
    const calls = h.queries().length;
    expect((await run(h, { years: 3 })).outcome).toBe('noop');
    expect(h.queries().length).toBe(calls);

    // 7일 경과: L, L−1 은 갱신, L−2 는 실패 재실행으로 계획되고 이번에는 성공한다
    h.clock.advance(24 * 3600_000);
    h.onCall(() => undefined);
    const res = await run(h, { years: 3 });
    expect(res.outcome).toBe('completed');
    expect(res.periods.map((p) => [p.bsnsYear, p.kind])).toEqual([
      [2025, 'refresh'],
      [2024, 'refresh'],
      [2023, 'retry'],
    ]);
    const retried = (await finPeriods(db)).find((x) => x.bsnsYear === 2023)!;
    expect(retried).toMatchObject({
      status: 'completed',
      batchesOk: 2,
      batchesFailed: 0,
      corpCount: 120,
      failures: [],
    });
    expect((await finRows(db)).filter((r) => r.bsnsYear === 2023)).toHaveLength(120 * 8);

    // 실패가 없어졌으므로 이후에는 L−2 를 다시 받지 않는다
    // (연도가 바뀌지 않도록 8일만 지난다: 2026-12-30)
    h.clock.advance(8 * 24 * 3600_000);
    const later = await run(h, { years: 3 });
    expect(later.periods.map((p) => p.bsnsYear)).toEqual([2025, 2024]);
  });

  it('수동 실행(force)은 실패 배치가 있는 L−2 를 경과 일수와 무관하게 다시 받고, 실패가 없는 L−2 는 받지 않는다', async () => {
    await seedListed(db, 120);
    const h = createFinHarness({ db });
    h.onCall((q) =>
      q.bsnsYear === 2023 && q.codes[0] === code(1) ? statusJson('021') : undefined,
    );
    await run(h, { years: 3 });
    h.onCall(() => undefined);
    h.clock.advance(60_000);
    const res = await run(h, { years: 3, reason: 'manual' });
    expect(res.periods.map((p) => [p.bsnsYear, p.kind])).toEqual([
      [2025, 'refresh'],
      [2024, 'refresh'],
      [2023, 'retry'],
    ]);
    expect((await finPeriods(db)).find((x) => x.bsnsYear === 2023)).toMatchObject({
      batchesFailed: 0,
      batchesOk: 2,
    });
    // 이제 실패가 없으니 수동 실행도 L−2 는 받지 않는다
    h.clock.advance(60_000);
    const again = await run(h, { years: 3, reason: 'manual' });
    expect(again.periods.map((p) => p.bsnsYear)).toEqual([2025, 2024]);
  });
});

describe('P3-6: 정정 공시(새 rcept_no) 덮어쓰기', () => {
  it('새 rcept_no 의 값·출처가 이전 값을 덮어쓰고, 사라진 계정은 응답에 있는 회사만 지운다', async () => {
    await seedListed(db, 3);
    const h = createFinHarness({ db });
    await run(h);
    const before = await finRows(db);
    expect(before).toHaveLength(3 * 8);

    h.clock.advance(60_000);
    h.setRows((n, q) => {
      if (n === 1) {
        // 정정: 새 접수번호 + 새 금액 + 자산총계 계정이 사라짐
        return finRowsFor(1, {
          year: q.bsnsYear,
          rceptNo: rceptNoOf(1, FIN_YEAR, 9),
          amounts: { revenue: '777', netIncome1: '888', netIncome2: '999' },
          omitAssets: true,
        });
      }
      if (n === 2) return null; // 이번 응답에는 없다 (013·실패 등) → 지우지 않는다
      return finRowsFor(n, { year: q.bsnsYear });
    });
    await run(h, { reason: 'manual' });
    const after = await finRows(db);

    const corp1 = after.filter((r) => r.corpCode === code(1));
    expect(corp1.every((r) => r.rceptNo === rceptNoOf(1, FIN_YEAR, 9))).toBe(true);
    expect(corp1.find((r) => r.accountKey === 'revenue' && r.fsDiv === 'CFS')!.thstrmAmount).toBe(
      777n,
    );
    expect(
      corp1.find((r) => r.accountKey === 'net_income' && r.fsDiv === 'OFS')!.thstrmAmount,
    ).toBe(888n);
    expect(corp1.map((r) => r.accountKey)).not.toContain('total_assets'); // 정정으로 사라진 계정
    expect(corp1).toHaveLength(6);

    // 응답에 없던 회사 2 는 그대로 남는다 (실패한 배치가 데이터를 지우지 않는다)
    expect(after.filter((r) => r.corpCode === code(2))).toEqual(
      before.filter((r) => r.corpCode === code(2)),
    );
    // 변경 없는 회사 3 도 그대로
    expect(after.filter((r) => r.corpCode === code(3))).toEqual(
      before.filter((r) => r.corpCode === code(3)),
    );
  });

  it('한 응답에 여러 접수번호가 섞이면 회사별 가장 큰 rcept_no 행만 저장한다', async () => {
    await seedListed(db, 1);
    const h = createFinHarness({ db });
    h.setRows((n, q) => [
      ...finRowsFor(n, {
        year: q.bsnsYear,
        rceptNo: rceptNoOf(n, FIN_YEAR, 1),
        amounts: { assets: '1' },
      }),
      ...finRowsFor(n, {
        year: q.bsnsYear,
        rceptNo: rceptNoOf(n, FIN_YEAR, 2),
        amounts: { assets: '2' },
      }),
    ]);
    await run(h);
    const rows = await finRows(db);
    expect(rows.every((r) => r.rceptNo === rceptNoOf(1, FIN_YEAR, 2))).toBe(true);
    expect(
      rows.find((r) => r.accountKey === 'total_assets' && r.fsDiv === 'CFS')!.thstrmAmount,
    ).toBe(2n);
  });
});

describe('P3-3: HTML-200 분할 재시도 (ADR-087)', () => {
  it('100곳 호출이 HTML-200 이면 50 + 50 으로 나눠 다시 요청하고 모든 행을 저장한다 (원장 3행, 첫 행만 invalid_response)', async () => {
    await seedListed(db, 100);
    const h = createFinHarness({ db });
    h.onCall((q) => (q.codes.length === 100 ? htmlResponse() : undefined));
    const res = await run(h);
    expect(res.outcome).toBe('completed');
    expect(h.queries().map((q) => q.codes.length)).toEqual([100, 50, 50]);
    expect(h.queries()[1]!.codes[0]).toBe(code(1));
    expect(h.queries()[2]!.codes[0]).toBe(code(51));
    const rows = await ledgerRows(db);
    expect(rows.map((r) => [r.httpStatus, r.dartStatus, r.errorClass])).toEqual([
      [200, null, 'invalid_response'],
      [200, '000', null],
      [200, '000', null],
    ]);
    expect(new Set((await finRows(db)).map((r) => r.corpCode)).size).toBe(100);
    const [period] = await finPeriods(db);
    // 원래 배치 1개는 성공으로 센다 (분할한 절반은 따로 세지 않는다)
    expect(period).toMatchObject({
      status: 'completed',
      batchesOk: 1,
      batchesFailed: 0,
      corpCount: 100,
    });
  });

  it('HTML 이 25곳까지 계속되면 100 → 50 → 25 로 총 7번 호출하고 실패 1건을 기록하되 pass 는 완료된다 (핫 루프 없음)', async () => {
    await seedListed(db, 100);
    const h = createFinHarness({ db });
    h.onCall(() => htmlResponse());
    const res = await run(h);
    expect(res.outcome).toBe('completed');
    expect(h.queries().map((q) => q.codes.length)).toEqual([100, 50, 25, 25, 50, 25, 25]);
    expect((await ledgerRows(db)).length).toBe(7);
    expect((await ledgerRows(db)).every((r) => r.errorClass === 'invalid_response')).toBe(true);
    const [period] = await finPeriods(db);
    expect(period).toMatchObject({
      status: 'completed',
      stopReason: null,
      batchesOk: 0,
      batchesNoData: 0,
      batchesFailed: 1,
      corpCount: 0,
    });
    expect(period!.failures).toEqual([
      expect.objectContaining({
        first: code(1),
        last: code(100),
        size: 100,
        errorClass: 'invalid_response',
        dartStatus: null,
      }),
    ]);
    expect(await finRows(db)).toHaveLength(0);
    // 실패해도 응답 본문은 어디에도 남기지 않는다
    expect(JSON.stringify(period!.failures)).not.toContain(HTML_SENTINEL);
  });

  it('50곳 배치(마지막 배치)는 25 이하로 나뉘고 25 이하에서는 더 나누지 않는다', async () => {
    await seedListed(db, 25);
    const h = createFinHarness({ db });
    h.onCall(() => htmlResponse());
    await run(h);
    expect(h.queries().map((q) => q.codes.length)).toEqual([25]);
    expect((await finPeriods(db))[0]).toMatchObject({ batchesFailed: 1, status: 'completed' });
  });

  it('5xx 재시도가 소진된 배치는 실패로 기록하고 분할하지 않으며 다음 배치를 계속한다', async () => {
    await seedListed(db, 250);
    const h = createFinHarness({ db });
    h.onCall((q) => (q.codes[0] === code(101) ? new Response('x', { status: 502 }) : undefined));
    const res = await run(h);
    expect(res.outcome).toBe('completed');
    const sizes = h.queries().map((q) => q.codes.length);
    expect(sizes[0]).toBe(100);
    expect(sizes.at(-1)).toBe(50);
    expect(sizes.filter((s) => s !== 100 && s !== 50)).toEqual([]);
    const [period] = await finPeriods(db);
    expect(period).toMatchObject({ status: 'completed', batchesOk: 2, batchesFailed: 1 });
    expect(period!.failures).toEqual([
      expect.objectContaining({ first: code(101), last: code(200), errorClass: 'http_5xx' }),
    ]);
  });
});

describe('P3-23: 첫 적재 호출 상한', () => {
  it('빈 상태에서 5개 연도를 한 번에 적재해도 성공 호출은 ceil(N/100) × 5 = 15 이하이고 당해 연도는 요청하지 않는다', async () => {
    await seedListed(db, 250);
    const h = createFinHarness({ db });
    const res = await run(h, { years: 5 });
    expect(res.outcome).toBe('completed');
    expect(res.periods.map((p) => p.bsnsYear)).toEqual([2025, 2024, 2023, 2022, 2021]);
    expect(res.periods.every((p) => p.kind === 'initial')).toBe(true);
    expect((await okCalls()).length).toBeLessThanOrEqual(15);
    expect((await okCalls()).length).toBe(15);
    expect(new Set(h.queries().map((q) => q.bsnsYear))).toEqual(
      new Set([2025, 2024, 2023, 2022, 2021]),
    );
    expect(h.queries().map((q) => q.bsnsYear)).not.toContain(2026);
    expect((await finPeriods(db)).map((p) => [p.bsnsYear, p.status, p.corpCount])).toEqual([
      [2021, 'completed', 250],
      [2022, 'completed', 250],
      [2023, 'completed', 250],
      [2024, 'completed', 250],
      [2025, 'completed', 250],
    ]);
    // 모든 연도의 값은 그 해 자신의 호출에서만 온다 (연도 열과 접수번호 연도가 일치)
    const rows = await finRows(db);
    expect(rows.every((r) => r.rceptNo.startsWith(String(r.bsnsYear + 1)))).toBe(true);
  });

  it('두 번째 실행(모두 완료·주기 안)은 호출 0회로 끝난다 (noop)', async () => {
    await seedListed(db, 100);
    const h = createFinHarness({ db });
    await run(h, { years: 5 });
    const calls = h.queries().length;
    h.clock.advance(3600_000);
    const res = await run(h, { years: 5 });
    expect(res.outcome).toBe('noop');
    expect(h.queries().length).toBe(calls);
  });

  it('상장사가 없으면 noop 이고 호출·원장 기록이 없다', async () => {
    const h = createFinHarness({ db });
    const res = await run(h);
    expect(res).toMatchObject({ outcome: 'noop', periods: [] });
    expect(h.queries()).toHaveLength(0);
    expect(await ledgerRows(db)).toHaveLength(0);
    expect(await finPeriods(db)).toHaveLength(0);
  });
});

describe('P3-23: 키·본문·이름은 로그와 last_error 에 남지 않는다', () => {
  it('전체 실행(성공·013·HTML 실패·정정 포함)의 로그에 인증키·HTML 본문·계정명·회사명이 없다', async () => {
    await seedListed(db, 250);
    const h = createFinHarness({ db });
    h.setRows((n, q) =>
      n >= 101 && n <= 200 ? null : finRowsFor(n, { year: q.bsnsYear, withUnknown: true }),
    );
    h.onCall((q) => (q.codes[0] === code(201) ? htmlResponse() : undefined));
    await run(h);
    const text = h.captured.text();
    expect(text.length).toBeGreaterThan(0);
    expect(text).toContain('fin_bulk.');
    for (const secret of [
      FAKE_DART_KEY,
      'crtfc_key',
      HTML_SENTINEL,
      '자산총계',
      '당기순이익',
      '알 수 없는 계정',
      '회사1',
      'opendart.test',
    ]) {
      expect(text, secret).not.toContain(secret);
    }
  });

  it('DB 오류 등 예상 밖 오류는 기간을 failed/internal_error 로 기록하고 다시 던지며, 작업 last_error 에 키·본문이 없다', async () => {
    await seedListed(db, 3);
    const h = createFinHarness({ db });
    const boom = {
      getMultiAccounts: async () => {
        throw new Error(`boom crtfc_key=${FAKE_DART_KEY}`);
      },
    };
    // 1) 함수 단위: 예외가 전파되고 기간 상태가 failed 로 남는다
    await expect(
      runFinBulkLoad(
        { db, client: boom, clock: h.clock, logger: h.captured.logger },
        { years: 1, reason: 'scheduled' },
      ),
    ).rejects.toThrow(/boom/);
    const [period] = await finPeriods(db);
    expect(period).toMatchObject({ status: 'failed', stopReason: 'internal_error' });

    // 2) 작업 실행기 경유: last_error 는 정제되어 키·본문을 담지 않는다
    await truncateAll(db);
    await seedListed(db, 3);
    const handlers = createHandlers({ db, client: boom as never });
    const { id } = await enqueueJob(
      db,
      'fin.bulk_load',
      { reason: 'manual' },
      { now: h.clock.now() },
    );
    const result = await processNextJob(
      {
        db,
        clock: h.clock,
        logger: h.captured.logger,
        workerId: 'w-fin',
        handlers: { 'fin.bulk_load': handlers['fin.bulk_load']! },
      },
      ['fin.bulk_load'],
    );
    expect(result).toBe('processed');
    const [job] = await db.select().from(jobs).where(eq(jobs.id, id!));
    expect(job!.status).toBe('dead'); // maxAttempts 1 → 재시도 없이 종료
    expect(job!.lastError).toBeTruthy();
    expect(job!.lastError).not.toContain(FAKE_DART_KEY);
    expect(h.captured.text()).not.toContain(FAKE_DART_KEY);
  });

  it('HTML-200 본문이 계속 오는 실제 경로를 작업 실행기로 돌려도 작업은 성공 종료하고 last_error·로그에 본문이 없다', async () => {
    await seedListed(db, 100);
    const h = createFinHarness({ db });
    h.onCall(() => htmlResponse());
    const handlers = createHandlers({ db, client: h.client });
    const { id } = await enqueueJob(
      db,
      'fin.bulk_load',
      { reason: 'manual' },
      { now: h.clock.now() },
    );
    const result = await processNextJob(
      {
        db,
        clock: h.clock,
        logger: h.captured.logger,
        workerId: 'w-fin',
        handlers: { 'fin.bulk_load': handlers['fin.bulk_load']! },
      },
      ['fin.bulk_load'],
    );
    expect(result).toBe('processed');
    const [job] = await db.select().from(jobs).where(eq(jobs.id, id!));
    expect(job).toMatchObject({ status: 'succeeded', lastError: null });
    expect(h.captured.text()).not.toContain(HTML_SENTINEL);
    expect(h.captured.text()).not.toContain(FAKE_DART_KEY);
    expect(JSON.stringify((await finPeriods(db))[0]!.failures)).not.toContain(HTML_SENTINEL);
  });
});

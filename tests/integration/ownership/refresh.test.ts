// P4-M1 (ownership.refresh 본체): P4-1 호출 수·순서·질의 / P4-3 013·형식 오류·실패 시 기존 데이터 보존 / P4-4 같은 응답 재실행 = 행 변경 0 /
// P4-5 정확 정수·정확 소수(콤마·'-'·빈 값·음수·형식 오류 → 정확값 또는 NULL, 0 이 아님) / P4-6 DS002 정정 교체, majorstock 최신본(대체됨 표시·창 밖·재등장),
// D001 은 전체 페이지를 받았을 때만 대체됨 표시 / P4-20 alert·notification_delivery 0 / P4-21 키·본문·이름 비노출 / P4-25 관심 회사에서 뺀 회사 호출 0.
// 실제 OpenDART 는 호출하지 않는다 (가짜 fetch).
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { enqueueJob } from '@/core/jobs/queues';
import { processNextJob } from '@/core/jobs/runner';
import {
  runOwnershipRefresh,
  type OwnershipRefreshConfig,
  type OwnershipRefreshDeps,
} from '@/core/ownership/refresh';
import { readOwnershipRun } from '@/core/ownership/run-state';
import { jobs } from '@/db/schema/ops';
import { createHandlers } from '@/worker/handlers';
import { FAKE_DART_KEY, ledgerRows, statusJson } from '../../support/dart-client';
import { createTestDb, truncateAll } from '../../support/db';
import { HTML_SENTINEL, htmlResponse, seedListed } from '../../support/fin-bulk';
import { jsonResponse } from '../../support/fake-fetch';
import { seedMember } from '../../support/ingestion';
import {
  alertCounts,
  callKey,
  changeRow,
  code,
  contentOnly,
  createOwnHarness,
  d001Item,
  expectedFirstOrder,
  holderRow,
  majorRow,
  ownChanges,
  ownHolders,
  ownMajors,
  ownMetas,
  ownPeriods,
  ownRceptNo,
  ownSnapshot,
  ownSourceStates,
  ownTotals,
  ownershipLedgerCount,
  seedFilingRow,
  totalRow,
  type OwnHarness,
} from '../../support/ownership';

const { db, close } = createTestDb({ max: 12 });
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const N = 7;
const CORP = code(N);

beforeEach(async () => {
  await truncateAll(db);
  await seedListed(db, 12);
  await seedMember(db, { n: N });
});
afterAll(async () => close());

const run = (
  h: OwnHarness,
  cfg: Partial<OwnershipRefreshConfig> = {},
  extra: Partial<OwnershipRefreshDeps> = {},
) =>
  runOwnershipRefresh(
    { db, client: h.client, clock: h.clock, logger: h.captured.logger, ...extra },
    { corpCode: CORP, reason: 'scheduled', ...cfg },
  );
/** 수동 전체 재조회 (requestedAt = 지금) */
const manual = (h: OwnHarness, extra: Partial<OwnershipRefreshDeps> = {}) =>
  run(h, { reason: 'manual', requestedAt: h.clock.now() }, extra);

const stateOf = async (source: string) =>
  (await ownSourceStates(db)).find((s) => s.source === source)!;
const periodOf = async (source: string, year: number) =>
  (await ownPeriods(db)).find((p) => p.source === source && p.bsnsYear === year)!;

describe('P4-1 첫 조회: 호출 수·순서·저장', () => {
  it('회사 1곳 = 16 + P 번(P=1 → 17번) 호출, 순서는 majorstock → D001 → 연도별(최신 먼저) hyslr·hyslr_chg·stock_tot (hyslr 도 해마다, 결정 8)', async () => {
    const h = createOwnHarness({ db });
    const res = await run(h);
    expect(res).toMatchObject({ outcome: 'completed', stopReason: null });
    expect(res.items).toHaveLength(17);
    expect(res.items.every((i) => i.outcome === 'ok' && i.kind === 'initial')).toBe(true);
    expect(h.queries().map(callKey)).toEqual(expectedFirstOrder(1));
    expect(h.queries()).toHaveLength(16 + 1);
    expect(h.queries().every((q) => q.corpCode === CORP)).toBe(true);
  });

  it('질의 키: majorstock {crtfc_key, corp_code}, DS002 {…, bsns_year, reprt_code=11011}, D001 은 고정 파라미터', async () => {
    const h = createOwnHarness({ db });
    await run(h);
    const qs = h.queries();
    const major = qs.find((q) => q.endpoint === 'majorstock')!;
    expect(major.keys).toEqual(['corp_code', 'crtfc_key']);
    for (const q of qs.filter((x) => ['hyslr', 'hyslr_chg', 'stock_tot'].includes(x.endpoint))) {
      expect(q.keys).toEqual(['bsns_year', 'corp_code', 'crtfc_key', 'reprt_code']);
      expect(q.reprtCode).toBe('11011');
    }
    const d001 = qs.find((q) => q.endpoint === 'd001')!;
    expect(Object.fromEntries(d001.url.searchParams)).toMatchObject({
      corp_code: CORP,
      bgn_de: '20150101',
      end_de: '20261215', // 2026-12-15 KST
      page_no: '1',
      page_count: '100',
      pblntf_detail_ty: 'D001',
      last_reprt_at: 'Y',
    });
    // DS002 연도: hyslr·hyslr_chg·stock_tot 모두 5개 연도 (결정 8)
    expect(qs.filter((q) => q.endpoint === 'hyslr').map((q) => q.bsnsYear)).toEqual([
      2025, 2024, 2023, 2022, 2021,
    ]);
    expect(qs.filter((q) => q.endpoint === 'hyslr_chg').map((q) => q.bsnsYear)).toEqual([
      2025, 2024, 2023, 2022, 2021,
    ]);
    expect(qs.filter((q) => q.endpoint === 'stock_tot').map((q) => q.bsnsYear)).toEqual([
      2025, 2024, 2023, 2022, 2021,
    ]);
  });

  it('호출마다 원장 1행: purpose ownership, corp_code 는 이 회사, 총 17행, 모두 000', async () => {
    const h = createOwnHarness({ db });
    await run(h);
    const rows = await ledgerRows(db);
    expect(rows).toHaveLength(17);
    expect(
      rows.every(
        (r) =>
          r.purpose === 'ownership' &&
          r.corpCode === CORP &&
          r.dartStatus === '000' &&
          r.errorClass === null,
      ),
    ).toBe(true);
    expect(new Set(rows.map((r) => r.endpoint))).toEqual(
      new Set([
        'majorstock.json',
        'list.json',
        'hyslrSttus.json',
        'hyslrChgSttus.json',
        'stockTotqySttus.json',
      ]),
    );
  });

  it('D001 이 2페이지면 호출은 16 + 2 = 18 번이다 (P 는 total_page)', async () => {
    const h = createOwnHarness({ db });
    h.policy({
      d001: () => [[d001Item(N, 1), d001Item(N, 2)], [d001Item(N, 3)]],
    });
    await run(h);
    expect(h.queries().map(callKey)).toEqual(expectedFirstOrder(2));
    expect(h.queries()).toHaveLength(18);
    expect(await ownMetas(db)).toHaveLength(3);
  });

  it('저장: 상태 2 + 헤더 15(hyslr 5·hyslr_chg 5·stock_tot 5)이 모두 ok 이고 행 테이블에 행이 있다', async () => {
    const h = createOwnHarness({ db });
    await run(h);
    const states = await ownSourceStates(db);
    expect(states.map((s) => [s.source, s.status, s.rowCount, s.consecutiveFailures])).toEqual([
      ['d001_list', 'ok', 1, 0],
      ['majorstock', 'ok', 2, 0],
    ]);
    const periods = await ownPeriods(db);
    expect(periods).toHaveLength(15);
    expect(periods.every((p) => p.status === 'ok' && p.reprtCode === '11011')).toBe(true);
    expect(
      periods.every((p) => p.rceptNo !== null && /^[0-9a-f]{64}$/.test(p.contentSha256!)),
    ).toBe(true);
    expect(periods.every((p) => p.fetchedAt!.getTime() === h.clock.now().getTime())).toBe(true);
    expect(await ownMajors(db)).toHaveLength(2);
    expect(await ownMetas(db)).toHaveLength(1);
    expect(await ownHolders(db)).toHaveLength(5 * 2);
    expect(await ownChanges(db)).toHaveLength(5);
    expect(await ownTotals(db)).toHaveLength(5 * 2);
    // 실행 기록
    expect(await readOwnershipRun(db)).toMatchObject({
      corpCode: CORP,
      outcome: 'completed',
      stopReason: null,
      deferredSince: null,
    });
  });

  it('모든 저장 행에 회사·접수번호·(기간 키 또는 접수일)이 있다 (P4-5 추적 가능성)', async () => {
    const h = createOwnHarness({ db });
    await run(h);
    for (const m of await ownMajors(db)) {
      expect(m.corpCode).toBe(CORP);
      expect(m.rceptNo).toMatch(/^[0-9]{14}$/);
      expect(m.rceptDt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    for (const r of [
      ...(await ownHolders(db)),
      ...(await ownChanges(db)),
      ...(await ownTotals(db)),
    ]) {
      expect(r.corpCode).toBe(CORP);
      expect(r.rceptNo).toMatch(/^[0-9]{14}$/);
      expect(r.bsnsYear).toBeGreaterThanOrEqual(2021);
      expect(r.reprtCode).toBe('11011');
    }
    for (const m of await ownMetas(db)) {
      expect(m.rceptNo).toMatch(/^[0-9]{14}$/);
      expect(m.rceptDt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it('할 일이 없으면 noop 이고 호출이 없다 (최근에 모두 성공)', async () => {
    const h = createOwnHarness({ db });
    await run(h);
    const before = h.queries().length;
    h.clock.advance(60 * MIN);
    expect(await run(h)).toMatchObject({ outcome: 'noop', stopReason: null, items: [] });
    expect(h.queries()).toHaveLength(before);
  });

  it('scheduled 주간 갱신은 majorstock 1건만 다시 받는다 (7일 경과, D001·DS002 는 자동 갱신 없음)', async () => {
    const h = createOwnHarness({ db });
    await run(h);
    h.clock.advance(7 * DAY);
    const before = h.queries().length;
    const res = await run(h);
    expect(h.queries().length - before).toBe(1);
    expect(res.items).toEqual([
      { source: 'majorstock', bsnsYear: null, kind: 'refresh', outcome: 'ok', errorClass: null },
    ]);
  });
});

describe('P4-5 정확한 정수·소수 (0 으로 바꾸지 않는다)', () => {
  it('majorstock: 콤마·부호·% 표기·2^53+1·소수 자릿수를 정확히 읽어 bigint/numeric 문자열로 되돌린다', async () => {
    const h = createOwnHarness({ db });
    h.policy({
      major: () => [
        majorRow(N, 1, {
          stkqy: '9,007,199,254,740,993',
          stkqyIrds: '-120,000',
          stkrt: '12.340%',
          stkrtIrds: '-1.50',
        }),
        majorRow(N, 2, { stkqy: '+5,000', stkqyIrds: '(주1) 7', stkrt: '0.07', stkrtIrds: '.5' }),
      ],
    });
    await run(h);
    const [a, b] = await ownMajors(db);
    expect(a).toMatchObject({
      stkqy: 9007199254740993n,
      stkqyIrds: -120000n,
      stkrt: '12.340', // 보고된 소수 자릿수 유지 (반올림 없음)
      stkrtIrds: '-1.50',
      rejectedFields: 0,
    });
    expect(typeof a!.stkqy).toBe('bigint');
    expect(typeof a!.stkrt).toBe('string');
    expect(b).toMatchObject({ stkqy: 5000n, stkqyIrds: 7n, stkrt: '0.07', stkrtIrds: '0.5' });
    // DB 열 타입도 정확형이다 (bigint / numeric, float 아님)
    const types = await db.execute(sql`
      SELECT column_name, data_type FROM information_schema.columns
      WHERE table_name = 'own_major_holding' AND column_name IN ('stkqy','stkqy_irds','stkrt','stkrt_irds','ctr_stkqy','ctr_stkrt')
      ORDER BY column_name`);
    expect(
      Object.fromEntries(
        (types.rows as Array<{ column_name: string; data_type: string }>).map((r) => [
          r.column_name,
          r.data_type,
        ]),
      ),
    ).toEqual({
      ctr_stkqy: 'bigint',
      ctr_stkrt: 'numeric',
      stkqy: 'bigint',
      stkqy_irds: 'bigint',
      stkrt: 'numeric',
      stkrt_irds: 'numeric',
    });
  });

  it("값 없음('-'·빈 값)은 NULL, 형식 오류는 NULL + rejected_fields 이고 어떤 칸도 0 이 되지 않는다", async () => {
    const h = createOwnHarness({ db });
    h.policy({
      major: () => [
        majorRow(N, 1, {
          stkqy: '-',
          stkqyIrds: '',
          stkrt: '자사주소각',
          stkrtIrds: 'abc',
          extra: { ctr_stkqy: '12 34', ctr_stkrt: '1,5' },
        }),
      ],
    });
    await run(h);
    const [row] = await ownMajors(db);
    expect(row).toMatchObject({
      stkqy: null,
      stkqyIrds: null,
      stkrt: null,
      stkrtIrds: null,
      ctrStkqy: null,
      ctrStkrt: null,
      rejectedFields: 4, // '-'·빈 값은 거부 아님, 나머지 4개가 형식 오류
    });
    const zero = await db.execute(sql`
      SELECT count(*)::int AS n FROM own_major_holding
      WHERE stkqy = 0 OR stkqy_irds = 0 OR stkrt = 0 OR stkrt_irds = 0 OR ctr_stkqy = 0 OR ctr_stkrt = 0`);
    expect((zero.rows[0] as { n: number }).n).toBe(0);
    // 상태의 rejected_count 에 해석하지 못한 값 수가 들어간다
    expect((await stateOf('majorstock')).rejectedCount).toBe(4);
  });

  it('DS002: 기초·기말 주식 수·지분율, 변동일, 총수 열을 정확히 읽는다 (콤마·% ·"년 월 일"·음수)', async () => {
    const h = createOwnHarness({ db });
    h.policy({
      holder: (q) => [
        holderRow(N, q.bsnsYear!, 1, { co: '1,000,000,000,000', rt: '33.33%' }),
        holderRow(N, q.bsnsYear!, 2, { nm: '계', co: '-', rt: '-' }),
      ],
      change: (q) => [
        changeRow(N, q.bsnsYear!, 1, { change_on: '2025년 3월 4일', posesn_stock_co: '-5,000' }),
      ],
      total: (q) => [totalRow(N, q.bsnsYear!, '보통주', { redc: '1,234', etc: '자사주소각' })],
    });
    await run(h);
    const holders = (await ownHolders(db)).filter((r) => r.bsnsYear === 2025);
    expect(holders[0]).toMatchObject({
      seq: 0,
      bsisPosesnStockCo: 1000000000000n,
      bsisPosesnStockQotaRt: '33.33',
      trmendPosesnStockCo: 1000000000000n,
      isTotal: false,
    });
    expect(holders[1]).toMatchObject({
      seq: 1,
      isTotal: true,
      bsisPosesnStockCo: null,
      bsisPosesnStockQotaRt: null,
    });
    const change = (await ownChanges(db)).find((r) => r.bsnsYear === 2025)!;
    expect(change).toMatchObject({ changeOn: '2025-03-04', posesnStockCo: -5000n });
    const total = (await ownTotals(db)).find((r) => r.bsnsYear === 2025)!;
    expect(total).toMatchObject({ redc: 1234n, etc: null });
    // 헤더의 거부 수: 총수 응답의 'etc=자사주소각' 1건
    expect((await periodOf('stock_tot', 2025)).rejectedCount).toBe(1);
    expect((await periodOf('hyslr', 2025)).rejectedCount).toBe(0);
  });

  it('응답 값의 NUL·짝 없는 서로게이트는 정리돼 저장되고 항목은 ok 이다 (저장 불가 문자로 실패하지 않는다)', async () => {
    const h = createOwnHarness({ db });
    h.policy({
      major: () => [majorRow(N, 1, { repror: '합성\u0000보고자', reportResn: '사유\uD800끝' })],
      holder: (q) => [holderRow(N, q.bsnsYear!, 1, { nm: '주주\u0000A' })],
    });
    const res = await run(h);
    expect(res.items.every((i) => i.outcome === 'ok')).toBe(true);
    const [m] = await ownMajors(db);
    expect(m!.repror).toBe('합성보고자');
    expect(JSON.stringify(m!.raw)).not.toContain('\\u0000');
    expect((await ownHolders(db))[0]!.nm).toBe('주주A');
  });

  it('D4 키와 보고자 원문: 표기가 다른 같은 주주의 reprorKey 는 같고 repror 원문은 그대로다', async () => {
    const h = createOwnHarness({ db });
    h.policy({
      major: () => [
        majorRow(N, 1, { repror: '주식회사 합성홀딩스' }),
        majorRow(N, 2, { repror: '㈜합성홀딩스' }),
      ],
    });
    await run(h);
    const [a, b] = await ownMajors(db);
    expect(a!.reprorKey).toBe(b!.reprorKey);
    expect([a!.repror, b!.repror].sort()).toEqual(['㈜합성홀딩스', '주식회사 합성홀딩스'].sort());
  });
});

describe('P4-4 멱등 재실행 (같은 응답 → 행 변경 0)', () => {
  it('manual 재실행: 내용 열·updated_at 은 모두 그대로, 데이터 행 테이블의 튜플(xmin)도 그대로이고 시도 시각만 움직인다', async () => {
    const h = createOwnHarness({ db });
    await run(h);
    const before = await ownSnapshot(db);
    const first = h.clock.now();
    h.clock.advance(60 * MIN);
    const res = await manual(h);
    expect(res.items).toHaveLength(17);
    expect(h.queries()).toHaveLength(34);
    const after = await ownSnapshot(db);
    // 내용·updated_at 은 전부 같다 (시도 시각 fetched_at·attempted_at 은 비교에서 뺀다)
    expect(contentOnly(after)).toEqual(contentOnly(before));
    // 데이터 행 테이블은 튜플 자체가 바뀌지 않았다
    for (const t of [
      'own_major_holding',
      'own_filing_meta',
      'own_holder',
      'own_holder_change',
      'own_share_total',
    ]) {
      expect(
        (after[t] as Array<{ _xmin: string }>).map((r) => r._xmin),
        t,
      ).toEqual((before[t] as Array<{ _xmin: string }>).map((r) => r._xmin));
      expect((after[t] as unknown[]).length).toBeGreaterThan(0);
    }
    // 시도 기록은 갱신된다
    for (const s of await ownSourceStates(db)) {
      expect(s.fetchedAt).toEqual(h.clock.now());
      expect(s.attemptedAt).toEqual(h.clock.now());
      expect(s.updatedAt).toEqual(first);
    }
    for (const p of await ownPeriods(db)) {
      expect(p.fetchedAt).toEqual(h.clock.now());
      expect(p.updatedAt).toEqual(first);
    }
  });

  it('같은 응답을 다른 소수 표기로 받으면(12.34 → 12.340) raw(원문 보관)가 달라져 갱신되고 numeric 값은 같다', async () => {
    // raw 는 원문 문자열을 그대로 보관하므로 표기만 달라도 행은 한 번 갱신된다 (값 열은 numeric 이라 12.34 = 12.340)
    const h = createOwnHarness({ db });
    h.policy({ major: () => [majorRow(N, 1, { stkrt: '12.34' })] });
    await run(h);
    h.clock.advance(MIN);
    h.policy({ major: () => [majorRow(N, 1, { stkrt: '12.340' })] });
    await manual(h);
    const [row] = await ownMajors(db);
    expect(row!.stkrt).toBe('12.340');
    expect((row!.raw as Record<string, string>).stkrt).toBe('12.340');
    const eq = await db.execute(sql`SELECT (stkrt = 12.34) AS same FROM own_major_holding`);
    expect((eq.rows[0] as { same: boolean }).same).toBe(true);
    // 그 뒤 같은 표기로 또 받으면 더는 바뀌지 않는다
    const xmin = ((await ownSnapshot(db)).own_major_holding as Array<{ _xmin: string }>).map(
      (r) => r._xmin,
    );
    h.clock.advance(MIN);
    await manual(h);
    expect(
      ((await ownSnapshot(db)).own_major_holding as Array<{ _xmin: string }>).map((r) => r._xmin),
    ).toEqual(xmin);
  });

  it('응답 내용이 바뀌면(majorstock 값 정정) 그 행만 updated_at 이 움직이고 값이 바뀐다', async () => {
    const h = createOwnHarness({ db });
    await run(h);
    const before = await ownMajors(db);
    h.clock.advance(60 * MIN);
    h.policy({
      major: () => [majorRow(N, 1), majorRow(N, 2, { rceptDt: '2026-03-12', stkqy: '2,000,001' })],
    });
    await manual(h);
    const after = await ownMajors(db);
    expect(after[0]!.updatedAt).toEqual(before[0]!.updatedAt);
    expect(after[1]!.stkqy).toBe(2000001n);
    expect(after[1]!.updatedAt).toEqual(h.clock.now());
    expect(after[1]!.firstSeenAt).toEqual(before[1]!.firstSeenAt); // 최초 확인 시각은 유지
  });
});

describe('P4-6 정정: DS002 새 접수번호는 값과 출처를 함께 교체한다', () => {
  it('새 rcept_no·다른 행 수의 응답이 머리·행을 통째로 바꾸고 이전 행은 남지 않는다', async () => {
    const h = createOwnHarness({ db });
    await run(h);
    const before = await periodOf('hyslr', 2025);
    expect((await ownHolders(db)).filter((r) => r.bsnsYear === 2025)).toHaveLength(2);
    h.clock.advance(60 * MIN);
    const corrected = ownRceptNo(N, 99, '20260601');
    h.policy({
      holder: (q) =>
        q.bsnsYear === 2025
          ? [
              holderRow(N, 2025, 1, { rceptNo: corrected, co: '2,222' }),
              holderRow(N, 2025, 2, { rceptNo: corrected, nm: '추가주주' }),
              holderRow(N, 2025, 3, { rceptNo: corrected, nm: '또추가' }),
            ]
          : [holderRow(N, q.bsnsYear!, 1), holderRow(N, q.bsnsYear!, 2)],
    });
    await manual(h);
    const after = await periodOf('hyslr', 2025);
    expect(after.rceptNo).toBe(corrected);
    expect(after.rceptNo).not.toBe(before.rceptNo);
    expect(after.contentSha256).not.toBe(before.contentSha256);
    expect(after.rowCount).toBe(3);
    expect(after.updatedAt).toEqual(h.clock.now());
    const rows = (await ownHolders(db)).filter((r) => r.bsnsYear === 2025);
    expect(rows.map((r) => [r.seq, r.rceptNo, r.nm])).toEqual([
      [0, corrected, '합성주주1'],
      [1, corrected, '추가주주'],
      [2, corrected, '또추가'],
    ]);
    expect(rows[0]!.trmendPosesnStockCo).toBe(2222n);
    // 정정이 없는 연도의 행은 그대로다
    expect((await periodOf('hyslr', 2023)).updatedAt).toEqual(before.updatedAt);
  });

  it('응답 행 수가 줄어도 이전 행이 남지 않는다 (2행 → 1행)', async () => {
    const h = createOwnHarness({ db });
    await run(h);
    h.clock.advance(MIN);
    h.policy({ holder: (q) => [holderRow(N, q.bsnsYear!, 1, { co: '5' })] });
    await manual(h);
    expect((await ownHolders(db)).filter((r) => r.bsnsYear === 2025)).toHaveLength(1);
    expect((await periodOf('hyslr', 2025)).rowCount).toBe(1);
  });
});

describe('P4-6 majorstock 최신본(대체됨 표시 · 창 밖 · 재등장)', () => {
  const X = ownRceptNo(N, 10, '20260310'); // 원본
  const Y = ownRceptNo(N, 11, '20260305'); // 변동 없는 다른 보고
  const XA = ownRceptNo(N, 12, '20260315'); // [기재정정] — 원본을 대체
  const OLD = ownRceptNo(N, 13, '20240101'); // 2년 창 밖으로 밀려난 옛 보고
  const rowX = () => majorRow(N, 10, { rceptNo: X, rceptDt: '2026-03-10', reportTp: '일반' });
  const rowY = () => majorRow(N, 11, { rceptNo: Y, rceptDt: '2026-03-05' });
  const rowXA = () =>
    majorRow(N, 12, {
      rceptNo: XA,
      rceptDt: '2026-03-15',
      reportTp: '일반',
      reportResn: '[기재정정]',
    });
  const rowOld = () => majorRow(N, 13, { rceptNo: OLD, rceptDt: '2024-01-01' });
  const supersededOf = async () =>
    Object.fromEntries((await ownMajors(db)).map((m) => [m.rceptNo, m.supersededAt]));

  it('원본이 응답에서 빠지고 정정본이 들어오면 원본에 superseded_at 이 찍히고 행은 지워지지 않는다', async () => {
    const h = createOwnHarness({ db });
    h.policy({ major: () => [rowX(), rowY()] });
    await run(h);
    h.clock.advance(60 * MIN);
    h.policy({ major: () => [rowY(), rowXA()] });
    await manual(h);
    const sup = await supersededOf();
    expect(sup[X]).toEqual(h.clock.now());
    expect(sup[Y]).toBeNull();
    expect(sup[XA]).toBeNull();
    expect(await ownMajors(db)).toHaveLength(3); // 지우지 않는다 (ADR-116)
    // 원본 행의 값은 그대로다
    expect((await ownMajors(db)).find((m) => m.rceptNo === X)!.stkqy).toBe(1234567n);
  });

  it('응답이 덮는 기간(최소 접수일) 밖의 옛 행은 빠져 있어도 대체됨 표시를 하지 않고 지우지 않는다 (창 밖 밀림)', async () => {
    const h = createOwnHarness({ db });
    h.policy({ major: () => [rowOld(), rowY(), rowX()] });
    await run(h);
    h.clock.advance(60 * MIN);
    h.policy({ major: () => [rowY(), rowX()] }); // OLD 는 2년 창을 벗어나 응답에서 빠졌다
    await manual(h);
    const sup = await supersededOf();
    expect(sup[OLD]).toBeNull();
    expect(sup[Y]).toBeNull();
    expect(sup[X]).toBeNull();
    expect(await ownMajors(db)).toHaveLength(3);
  });

  it('대체된 원본이 응답에 다시 나타나면 superseded_at 이 다시 비워진다', async () => {
    const h = createOwnHarness({ db });
    h.policy({ major: () => [rowX(), rowY()] });
    await run(h);
    h.clock.advance(MIN);
    h.policy({ major: () => [rowY(), rowXA()] });
    await manual(h);
    expect((await supersededOf())[X]).not.toBeNull();
    h.clock.advance(MIN);
    h.policy({ major: () => [rowY(), rowX(), rowXA()] });
    await manual(h);
    expect((await supersededOf())[X]).toBeNull();
  });

  it('접수번호를 읽지 못한 행이 섞인 응답은 대체됨 표시를 건너뛴다 (부분 응답으로 빠짐을 증명할 수 없다)', async () => {
    const h = createOwnHarness({ db });
    h.policy({ major: () => [rowX(), rowY()] });
    await run(h);
    h.clock.advance(MIN);
    h.policy({ major: () => [rowY(), { ...rowXA(), rcept_no: 'broken' }] });
    await manual(h);
    const sup = await supersededOf();
    expect(sup[X]).toBeNull();
    expect(sup[Y]).toBeNull();
  });

  it.each([
    ['형식이 다른 접수일(2026.03.10)', '2026.03.10'],
    ['빈 접수일', ''],
    ['달력에 없는 접수일', '2026-02-30'],
  ])(
    '접수번호는 맞지만 %s 인 행이 섞인 응답은 그 접수번호를 대체됨으로 표시하지 않는다 (DART 가 여전히 싣고 있다)',
    async (_label, rceptDt) => {
      const h = createOwnHarness({ db });
      h.policy({ major: () => [rowX(), rowY()] });
      await run(h);
      h.clock.advance(MIN);
      // X 는 응답에 있지만 접수일을 읽을 수 없다. 다른 행(Y, XA)은 X 의 접수일 이전부터 읽혀 최소 접수일 조건은 통과한다
      h.policy({ major: () => [rowY(), { ...rowX(), rcept_dt: rceptDt }, rowXA()] });
      const res = await manual(h);
      expect(res.items.find((i) => i.source === 'majorstock')).toMatchObject({ outcome: 'ok' });
      const sup = await supersededOf();
      expect(sup[X]).toBeNull(); // 읽지 못했을 뿐 빠진 것이 아니다
      expect(sup[Y]).toBeNull();
      expect(sup[XA]).toBeNull();
      expect(await ownMajors(db)).toHaveLength(3);
      expect((await ownMajors(db)).find((m) => m.rceptNo === X)!.stkqy).toBe(1234567n); // 값은 그대로
    },
  );

  it('읽지 못한 행이 사라진 다음 응답(모두 정상)에서는 다시 정상적으로 대체됨 표시를 한다 (건너뜀은 그 실행에만 적용)', async () => {
    const h = createOwnHarness({ db });
    h.policy({ major: () => [rowX(), rowY()] });
    await run(h);
    h.clock.advance(MIN);
    h.policy({ major: () => [rowY(), { ...rowX(), rcept_dt: '2026.03.10' }, rowXA()] });
    await manual(h);
    expect((await supersededOf())[X]).toBeNull();
    h.clock.advance(MIN);
    h.policy({ major: () => [rowY(), rowXA()] }); // 이번에는 X 가 정말 빠졌다
    await manual(h);
    expect((await supersededOf())[X]).toEqual(h.clock.now());
  });

  it('같은 접수번호가 두 번 온 응답(중복)은 건너뛰지 않는다: 첫 복사본이 present 에 남고 빠진 다른 원본은 정상 표시된다', async () => {
    const h = createOwnHarness({ db });
    h.policy({ major: () => [rowX(), rowY()] });
    await run(h);
    h.clock.advance(MIN);
    h.policy({ major: () => [rowY(), { ...rowY(), stkqy: '1' }, rowXA()] });
    await manual(h);
    const sup = await supersededOf();
    expect(sup[X]).toEqual(h.clock.now());
    expect(sup[Y]).toBeNull();
  });

  it('유효한 행이 하나도 없으면 all_rows_rejected 실패이고 기존 행·상태는 그대로이며 표시도 없다', async () => {
    const h = createOwnHarness({ db });
    h.policy({ major: () => [rowX(), rowY()] });
    await run(h);
    const before = await ownMajors(db);
    h.clock.advance(MIN);
    h.policy({
      major: () => [
        { ...rowXA(), corp_code: code(9) },
        { ...rowY(), rcept_dt: '2026-13-40' },
      ],
    });
    const res = await manual(h);
    expect(res.items.find((i) => i.source === 'majorstock')).toMatchObject({
      outcome: 'failed',
      errorClass: 'all_rows_rejected',
    });
    expect(await ownMajors(db)).toEqual(before);
    expect(await stateOf('majorstock')).toMatchObject({
      status: 'ok',
      consecutiveFailures: 1,
      lastErrorClass: 'all_rows_rejected',
    });
  });
});

describe('P4-6 D001: 전체 페이지를 받았을 때만 대체됨 표시', () => {
  /** rcept_no 키가 없는 목록 항목 */
  const omitRcept = (item: Record<string, string>): Record<string, unknown> => {
    const { rcept_no: _omit, ...rest } = item;
    return rest;
  };
  const A = () => d001Item(N, 1);
  const B = () => d001Item(N, 2);
  const C = () => d001Item(N, 3);
  const supersededOf = async () =>
    Object.fromEntries((await ownMetas(db)).map((m) => [m.rceptNo, m.supersededAt]));

  it('전체를 받았는데 이전에 저장된 항목이 빠져 있으면 대체됨 표시, 다시 나타나면 해제', async () => {
    const h = createOwnHarness({ db });
    h.policy({ d001: () => [[A(), B()]] });
    await run(h);
    h.clock.advance(MIN);
    h.policy({ d001: () => [[A(), C()]] });
    await manual(h);
    let sup = await supersededOf();
    expect(sup[B().rcept_no]).toEqual(h.clock.now());
    expect(sup[A().rcept_no]).toBeNull();
    expect(await ownMetas(db)).toHaveLength(3); // 지우지 않는다
    h.clock.advance(MIN);
    h.policy({ d001: () => [[A(), B(), C()]] });
    await manual(h);
    sup = await supersededOf();
    expect(sup[B().rcept_no]).toBeNull();
  });

  it.each([
    ['형식이 다른 접수일', { rcept_dt: '2019.03.05' }],
    ['빈 접수일', { rcept_dt: '' }],
    ['빈 보고서명', { report_nm: '' }],
  ])(
    '접수번호는 맞지만 %s 인 항목이 섞인 목록은 그 접수번호를 대체됨으로 표시하지 않는다',
    async (_label, over) => {
      const h = createOwnHarness({ db });
      h.policy({ d001: () => [[A(), B()]] });
      await run(h);
      h.clock.advance(MIN);
      h.policy({ d001: () => [[A(), { ...B(), ...over }, C()]] });
      const res = await manual(h);
      expect(res.items.find((i) => i.source === 'd001_list')).toMatchObject({ outcome: 'ok' });
      const sup = await supersededOf();
      expect(sup[B().rcept_no]).toBeNull(); // 읽지 못했을 뿐 빠진 것이 아니다
      expect(sup[A().rcept_no]).toBeNull();
      expect(sup[C().rcept_no]).toBeNull();
      expect((await ownMetas(db)).map((m) => m.rceptNo)).toContain(C().rcept_no);
      expect(await ownMetas(db)).toHaveLength(3);
      expect((await stateOf('d001_list')).rejectedCount).toBe(1);
    },
  );

  it('읽지 못한 항목이 정상으로 돌아온 뒤 목록에서 정말 빠지면 그때 대체됨 표시를 한다', async () => {
    const h = createOwnHarness({ db });
    h.policy({ d001: () => [[A(), B()]] });
    await run(h);
    h.clock.advance(MIN);
    h.policy({ d001: () => [[A(), { ...B(), rcept_dt: '' }]] });
    await manual(h);
    expect((await supersededOf())[B().rcept_no]).toBeNull();
    h.clock.advance(MIN);
    h.policy({ d001: () => [[A(), C()]] });
    await manual(h);
    expect((await supersededOf())[B().rcept_no]).toEqual(h.clock.now());
  });

  // 실제 클라이언트는 rcept_no 가 문자열이 아닌 응답을 통째로 거부하므로, 클라이언트 아래 계층에서
  // 그런 항목이 섞여 들어오는 경우(fetchAllListPages 방어 계층)를 목록 응답에 직접 끼워 넣어 재현한다
  const withUnreadable = (h: OwnHarness, bad: Record<string, unknown> | null) => ({
    ...h.client,
    listFilings: async (...args: Parameters<OwnHarness['client']['listFilings']>) => {
      const res = await h.client.listFilings(...args);
      if (bad === null || res.status !== '000') return res;
      return { ...res, list: [...res.list, bad as unknown as (typeof res.list)[number]] };
    },
  });

  it.each([
    ['접수번호 없음(키 자체가 없음)', omitRcept(d001Item(N, 9))],
    ['접수번호가 null', { ...d001Item(N, 9), rcept_no: null }],
    ['접수번호가 숫자', { ...d001Item(N, 9), rcept_no: 20190305000009 }],
  ])(
    '목록 항목 중 %s 인 것이 섞이면 완전한 목록이 아니므로 저장된 항목을 대체됨으로 표시하지 않는다',
    async (_label, bad) => {
      const h = createOwnHarness({ db });
      h.policy({ d001: () => [[A(), B()]] });
      await run(h);
      h.clock.advance(MIN);
      // B 는 응답에 없고, 접수번호를 읽을 수 없는 항목이 하나 섞여 있다 (fetchAllListPages 가 버린 항목)
      h.policy({ d001: () => [[A(), C()]] });
      const res = await manual(h, { client: withUnreadable(h, bad) });
      expect(res.items.find((i) => i.source === 'd001_list')).toMatchObject({ outcome: 'ok' });
      const sup = await supersededOf();
      expect(sup[B().rcept_no]).toBeNull(); // 빠진 것인지 알 수 없으므로 표시하지 않는다
      expect(sup[A().rcept_no]).toBeNull();
      expect(sup[C().rcept_no]).toBeNull();
      // 읽을 수 있는 항목은 그대로 저장된다
      expect((await ownMetas(db)).map((m) => m.rceptNo)).toContain(C().rcept_no);
      expect(await ownMetas(db)).toHaveLength(3);
    },
  );

  it('접수번호를 읽을 수 없는 항목이 사라진 다음 응답(모두 정상)에서는 다시 대체됨 표시를 한다', async () => {
    const h = createOwnHarness({ db });
    h.policy({ d001: () => [[A(), B()]] });
    await run(h);
    h.clock.advance(MIN);
    h.policy({ d001: () => [[A()]] });
    await manual(h, { client: withUnreadable(h, omitRcept(d001Item(N, 9))) });
    expect((await supersededOf())[B().rcept_no]).toBeNull();
    h.clock.advance(MIN);
    h.policy({ d001: () => [[A(), C()]] });
    await manual(h);
    expect((await supersededOf())[B().rcept_no]).toEqual(h.clock.now());
  });

  it('2페이지가 013 이어도 1페이지에서 받은 항목은 버리지 않는다: 항목 ok·저장, 대체됨 표시는 건너뛴다 (목록이 도중에 줄어듦)', async () => {
    const h = createOwnHarness({ db });
    h.policy({ d001: () => [[A(), B()]] });
    await run(h);
    const stateBefore = await stateOf('d001_list');
    h.clock.advance(MIN);
    h.onCall((q) => {
      if (q.endpoint !== 'd001') return undefined;
      if (q.pageNo === 1) {
        return jsonResponse({
          status: '000',
          message: '정상',
          page_no: 1,
          page_count: 100,
          total_count: 3,
          total_page: 2,
          list: [A(), C()],
        });
      }
      return statusJson('013', '조회된 데이터가 없습니다.');
    });
    const res = await manual(h);
    expect(res.items.find((i) => i.source === 'd001_list')).toMatchObject({
      outcome: 'ok',
      errorClass: null,
    });
    // 1페이지의 새 항목 C 가 저장되고 B 는 완전한 목록이 아니므로 표시하지 않는다
    expect((await ownMetas(db)).map((m) => m.rceptNo)).toContain(C().rcept_no);
    expect(await ownMetas(db)).toHaveLength(3);
    const sup = await supersededOf();
    expect(sup[B().rcept_no]).toBeNull();
    expect(sup[A().rcept_no]).toBeNull();
    const stateAfter = await stateOf('d001_list');
    expect(stateAfter).toMatchObject({ status: 'ok', consecutiveFailures: 0 });
    expect(stateAfter.fetchedAt!.getTime()).toBeGreaterThan(stateBefore.fetchedAt!.getTime());
  });

  it('첫 조회에서 2페이지가 013 이어도 1페이지 항목이 저장되고 상태는 ok 다 (no_data 가 아니다)', async () => {
    const h = createOwnHarness({ db });
    h.onCall((q) => {
      if (q.endpoint !== 'd001') return undefined;
      if (q.pageNo === 1) {
        return jsonResponse({
          status: '000',
          message: '정상',
          page_no: 1,
          page_count: 100,
          total_count: 3,
          total_page: 2,
          list: [A(), B()],
        });
      }
      return statusJson('013', '조회된 데이터가 없습니다.');
    });
    await run(h);
    expect((await ownMetas(db)).map((m) => m.rceptNo).sort()).toEqual(
      [A().rcept_no, B().rcept_no].sort(),
    );
    expect(await stateOf('d001_list')).toMatchObject({ status: 'ok', consecutiveFailures: 0 });
  });

  it('1페이지가 바로 013(항목 없음)이면 여전히 no_data 이고 저장된 항목을 지우지 않는다', async () => {
    const h = createOwnHarness({ db });
    h.policy({ d001: () => [[A(), B()]] });
    await run(h);
    h.clock.advance(MIN);
    h.policy({ d001: () => null });
    const res = await manual(h);
    expect(res.items.find((i) => i.source === 'd001_list')).toMatchObject({
      outcome: 'no_data',
    });
    expect(await ownMetas(db)).toHaveLength(2);
    expect(Object.values(await supersededOf()).every((v) => v === null)).toBe(true);
    expect(await stateOf('d001_list')).toMatchObject({ status: 'ok', consecutiveFailures: 0 });
  });

  it('페이징 도중 실패(2페이지 500)하면 받은 항목은 저장하되 대체됨 표시·상태 갱신은 하지 않고 항목 실패로 기록한다', async () => {
    const h = createOwnHarness({ db });
    h.policy({ d001: () => [[A(), B()]] });
    await run(h);
    const stateBefore = await stateOf('d001_list');
    h.clock.advance(MIN);
    h.onCall((q) => {
      if (q.endpoint !== 'd001') return undefined;
      if (q.pageNo === 1) {
        return jsonResponse({
          status: '000',
          message: '정상',
          page_no: 1,
          page_count: 100,
          total_count: 3,
          total_page: 2,
          list: [A(), C()],
        });
      }
      return new Response('x', { status: 500 });
    });
    const res = await manual(h);
    expect(res.items.find((i) => i.source === 'd001_list')).toMatchObject({
      outcome: 'failed',
      errorClass: 'http_5xx',
    });
    const sup = await supersededOf();
    expect(sup[B().rcept_no]).toBeNull(); // 일부만 받은 응답으로 대체됨을 증명할 수 없다
    expect((await ownMetas(db)).map((m) => m.rceptNo)).toContain(C().rcept_no); // 받은 항목은 저장
    const stateAfter = await stateOf('d001_list');
    expect(stateAfter).toMatchObject({
      status: 'ok',
      consecutiveFailures: 1,
      lastErrorClass: 'http_5xx',
    });
    expect(stateAfter.fetchedAt).toEqual(stateBefore.fetchedAt);
  });

  it('total_page 가 최대 페이지(10)를 넘으면 앞 10페이지만 받아 ok 로 기록하되 대체됨 표시를 건너뛴다', async () => {
    const h = createOwnHarness({ db });
    h.policy({ d001: () => [[A(), B()]] });
    await run(h);
    h.clock.advance(MIN);
    const pages = Array.from({ length: 11 }, (_v, i) => [d001Item(N, 20 + i)]);
    h.policy({ d001: () => pages });
    await manual(h);
    expect(
      h
        .queries()
        .filter((q) => q.endpoint === 'd001')
        .slice(-10),
    ).toHaveLength(10);
    const sup = await supersededOf();
    expect(sup[A().rcept_no]).toBeNull(); // 잘린 응답이라 표시하지 않는다
    expect(sup[B().rcept_no]).toBeNull();
    expect(await ownMetas(db)).toHaveLength(2 + 10);
    expect(await stateOf('d001_list')).toMatchObject({ status: 'ok', consecutiveFailures: 0 });
    expect(
      h.captured.records.some((r) => r.msg === 'ownership.d001_truncated' && r.totalPage === 11),
    ).toBe(true);
  });

  it('발행 회사가 다른 항목은 저장하지 않는다', async () => {
    const h = createOwnHarness({ db });
    h.policy({ d001: () => [[A(), { ...B(), corp_code: code(9) }]] });
    await run(h);
    expect((await ownMetas(db)).map((m) => m.rceptNo)).toEqual([A().rcept_no]);
    expect((await stateOf('d001_list')).rejectedCount).toBe(1);
  });
});

describe('P4-3 013 · 형식 오류 · 실패: 기존 데이터를 지우지 않는다', () => {
  it('013 은 no_data 이고 실패가 아니다 (consecutive_failures 0, 오류 분류 없음, 시도 시각은 성공으로 기록)', async () => {
    const h = createOwnHarness({ db });
    h.policy({
      major: () => null,
      holder: () => null,
      change: () => null,
      total: () => null,
      d001: () => null,
    });
    const res = await run(h);
    expect(res.outcome).toBe('completed');
    expect(res.items).toHaveLength(17);
    expect(res.items.every((i) => i.outcome === 'no_data' && i.errorClass === null)).toBe(true);
    const states = await ownSourceStates(db);
    expect(
      states.every(
        (s) => s.status === 'no_data' && s.consecutiveFailures === 0 && s.rowCount === 0,
      ),
    ).toBe(true);
    const periods = await ownPeriods(db);
    expect(periods).toHaveLength(15);
    expect(
      periods.every(
        (p) =>
          p.status === 'no_data' &&
          p.rceptNo === null &&
          p.contentSha256 === null &&
          p.consecutiveFailures === 0 &&
          p.lastErrorClass === null &&
          p.fetchedAt !== null,
      ),
    ).toBe(true);
    expect(await ownMajors(db)).toHaveLength(0);
    expect((await ledgerRows(db)).every((r) => r.errorClass === null)).toBe(true);
    // 성공으로 기록됐으므로 곧바로 다시 할 일이 없다
    h.clock.advance(MIN);
    expect((await run(h)).outcome).toBe('noop');
  });

  it('000 이고 list 가 빈 배열이어도 no_data 이다 (실패가 아니다)', async () => {
    const h = createOwnHarness({ db });
    h.onCall(() => jsonResponse({ status: '000', message: '정상', list: [] }));
    const res = await run(h);
    expect(
      res.items.filter((i) => i.source !== 'd001_list').every((i) => i.outcome === 'no_data'),
    ).toBe(true);
  });

  it('이미 ok 인 항목은 013 이 와도 상태·내용을 그대로 두고 시각만 찍는다 (no_data 로 덮지 않는다)', async () => {
    const h = createOwnHarness({ db });
    await run(h);
    const majorsBefore = await ownMajors(db);
    const holdersBefore = await ownHolders(db);
    const periodBefore = await periodOf('hyslr', 2025);
    const stateBefore = await stateOf('majorstock');
    h.clock.advance(60 * MIN);
    h.policy({ major: () => null, holder: () => null, d001: () => null });
    const res = await manual(h);
    expect(
      res.items
        .filter((i) => ['majorstock', 'hyslr', 'd001_list'].includes(i.source))
        .every((i) => i.outcome === 'no_data'),
    ).toBe(true);
    // 데이터·내용 상태는 그대로
    expect(await ownMajors(db)).toEqual(majorsBefore);
    expect(await ownHolders(db)).toEqual(holdersBefore);
    const periodAfter = await periodOf('hyslr', 2025);
    expect(periodAfter).toMatchObject({
      status: 'ok',
      rceptNo: periodBefore.rceptNo,
      contentSha256: periodBefore.contentSha256,
      rowCount: periodBefore.rowCount,
      updatedAt: periodBefore.updatedAt,
      consecutiveFailures: 0,
    });
    const stateAfter = await stateOf('majorstock');
    expect(stateAfter).toMatchObject({
      status: 'ok',
      rowCount: stateBefore.rowCount,
      updatedAt: stateBefore.updatedAt,
    });
    // 시각만 움직인다
    expect(stateAfter.fetchedAt).toEqual(h.clock.now());
    expect(stateAfter.attemptedAt).toEqual(h.clock.now());
    expect(
      h.captured.records.some(
        (r) => r.msg === 'ownership.no_data_kept_ok' && r.source === 'majorstock',
      ),
    ).toBe(true);
  });

  it('013 이 ok 항목의 이전 실패 카운터를 0 으로 되돌린다 (조회 자체는 성공이므로)', async () => {
    const h = createOwnHarness({ db });
    await run(h);
    h.clock.advance(7 * DAY);
    h.onCall((q) => (q.endpoint === 'majorstock' ? htmlResponse() : undefined));
    await run(h);
    expect((await stateOf('majorstock')).consecutiveFailures).toBe(1);
    h.clock.advance(16 * MIN);
    h.onCall((q) => (q.endpoint === 'majorstock' ? statusJson('013') : undefined));
    await run(h);
    expect(await stateOf('majorstock')).toMatchObject({
      status: 'ok',
      consecutiveFailures: 0,
      lastErrorClass: null,
    });
  });

  const failureCases: Array<[string, () => Response, string, string | null]> = [
    ['HTML-200', () => htmlResponse(), 'invalid_response', null],
    [
      '000 인데 list 없음',
      () => jsonResponse({ status: '000', message: '정상' }),
      'invalid_response',
      null,
    ],
    [
      'list 가 배열이 아님',
      () => jsonResponse({ status: '000', message: '정상', list: {} }),
      'invalid_response',
      null,
    ],
    ['깨진 JSON', () => new Response('{"broken": ', { status: 200 }), 'invalid_response', null],
    ['DART 021 상태', () => statusJson('021', 'x'), 'dart_021', '021'],
    ['5xx 재시도 소진', () => new Response('x', { status: 500 }), 'http_5xx', null],
  ];

  it.each(failureCases)(
    '%s: 그 항목만 실패로 기록하고 이미 저장된 ok 데이터(행·접수번호·fetched_at)는 지우지 않는다 (majorstock)',
    async (_name, response, errorClass, dartStatus) => {
      const h = createOwnHarness({ db });
      await run(h);
      const majorsBefore = await ownMajors(db);
      const before = await stateOf('majorstock');
      h.clock.advance(7 * DAY);
      h.onCall((q) => (q.endpoint === 'majorstock' ? response() : undefined));
      const res = await run(h);
      expect(res.outcome).toBe('completed');
      expect(res.items).toEqual([
        { source: 'majorstock', bsnsYear: null, kind: 'refresh', outcome: 'failed', errorClass },
      ]);
      expect(await ownMajors(db)).toEqual(majorsBefore);
      const after = await stateOf('majorstock');
      expect(after).toMatchObject({
        status: 'ok',
        rowCount: before.rowCount,
        consecutiveFailures: 1,
        lastErrorClass: errorClass,
        lastDartStatus: dartStatus,
      });
      expect(after.fetchedAt).toEqual(before.fetchedAt); // 마지막 성공 시각은 그대로
      expect(after.updatedAt).toEqual(before.updatedAt);
      expect(after.attemptedAt).toEqual(h.clock.now());
    },
  );

  it('첫 조회부터 실패한 항목은 failed 행(fetched_at 없음)이 되고 나머지 항목은 계속 저장한다', async () => {
    const h = createOwnHarness({ db });
    h.onCall((q) =>
      q.endpoint === 'hyslr_chg' && q.bsnsYear === 2024 ? htmlResponse() : undefined,
    );
    const res = await run(h);
    expect(res.outcome).toBe('completed');
    expect(res.items.filter((i) => i.outcome === 'failed')).toEqual([
      expect.objectContaining({
        source: 'hyslr_chg',
        bsnsYear: 2024,
        errorClass: 'invalid_response',
      }),
    ]);
    expect(res.items.filter((i) => i.outcome === 'ok')).toHaveLength(16);
    expect(await periodOf('hyslr_chg', 2024)).toMatchObject({
      status: 'failed',
      rceptNo: null,
      contentSha256: null,
      fetchedAt: null,
      consecutiveFailures: 1,
      lastErrorClass: 'invalid_response',
      lastDartStatus: null,
      attemptedAt: h.clock.now(),
    });
    expect((await ownPeriods(db)).filter((p) => p.status === 'ok')).toHaveLength(14);
  });

  it('연속 실패는 15분·1시간 쿨다운 후 그 항목만 재시도하고, 성공하면 0 으로 돌아가며 오류 분류가 지워진다', async () => {
    const h = createOwnHarness({ db });
    h.onCall((q) =>
      q.endpoint === 'stock_tot' && q.bsnsYear === 2022 ? htmlResponse() : undefined,
    );
    await run(h);
    h.clock.advance(14 * MIN);
    let before = h.queries().length;
    expect((await run(h)).outcome).toBe('noop');
    expect(h.queries()).toHaveLength(before);
    h.clock.advance(1 * MIN);
    before = h.queries().length;
    const second = await run(h);
    expect(second.items).toEqual([
      {
        source: 'stock_tot',
        bsnsYear: 2022,
        kind: 'retry',
        outcome: 'failed',
        errorClass: 'invalid_response',
      },
    ]);
    expect(h.queries().length - before).toBe(1);
    expect((await periodOf('stock_tot', 2022)).consecutiveFailures).toBe(2);
    h.clock.advance(59 * MIN);
    expect((await run(h)).outcome).toBe('noop');
    h.clock.advance(1 * MIN);
    h.onCall(() => undefined);
    const third = await run(h);
    expect(third.items).toEqual([
      { source: 'stock_tot', bsnsYear: 2022, kind: 'retry', outcome: 'ok', errorClass: null },
    ]);
    expect(await periodOf('stock_tot', 2022)).toMatchObject({
      status: 'ok',
      consecutiveFailures: 0,
      lastErrorClass: null,
      lastDartStatus: null,
    });
  });

  it('응답 행이 500 을 넘으면 그 항목은 too_many_rows 실패이고 다음 항목을 계속한다 (기존 데이터 보존)', async () => {
    const h = createOwnHarness({ db });
    await run(h);
    const majorsBefore = await ownMajors(db);
    h.clock.advance(7 * DAY);
    h.policy({
      major: () =>
        Array.from({ length: 501 }, (_v, i) =>
          majorRow(N, 1, {
            rceptNo: ownRceptNo(
              N,
              i % 100,
              `2026${String(1 + Math.floor(i / 100)).padStart(2, '0')}10`,
            ),
          }),
        ),
    });
    const res = await run(h);
    expect(res.items[0]).toMatchObject({
      source: 'majorstock',
      outcome: 'failed',
      errorClass: 'too_many_rows',
    });
    expect(await ownMajors(db)).toEqual(majorsBefore);
    expect(await stateOf('majorstock')).toMatchObject({
      status: 'ok',
      lastErrorClass: 'too_many_rows',
    });
  });

  it('정확히 500 행은 허용한다 (경계)', async () => {
    const h = createOwnHarness({ db });
    h.policy({
      major: () =>
        Array.from({ length: 500 }, (_v, i) =>
          majorRow(N, 1, {
            rceptNo: `2026${String(1 + Math.floor(i / 100)).padStart(2, '0')}10${String(i % 100).padStart(6, '0')}`,
          }),
        ),
    });
    const res = await run(h);
    expect(res.items[0]).toMatchObject({ source: 'majorstock', outcome: 'ok' });
    expect(await ownMajors(db)).toHaveLength(500);
  });

  it('DS002 행이 모두 거부되면 all_rows_rejected 실패이고 이미 저장된 행·머리는 그대로다', async () => {
    const h = createOwnHarness({ db });
    await run(h);
    const periodBefore = await periodOf('hyslr', 2025);
    const holdersBefore = await ownHolders(db);
    h.clock.advance(MIN);
    h.policy({ holder: (q) => [{ ...holderRow(N, q.bsnsYear!, 1), corp_code: code(9) }] });
    const res = await manual(h);
    expect(
      res.items
        .filter((i) => i.source === 'hyslr')
        .every((i) => i.errorClass === 'all_rows_rejected'),
    ).toBe(true);
    expect(await ownHolders(db)).toEqual(holdersBefore);
    const after = await periodOf('hyslr', 2025);
    expect(after).toMatchObject({
      status: 'ok',
      rceptNo: periodBefore.rceptNo,
      contentSha256: periodBefore.contentSha256,
      consecutiveFailures: 1,
      lastErrorClass: 'all_rows_rejected',
    });
  });
});

describe('P4-25 관심 회사에서 뺀 회사 · 알 수 없는 회사', () => {
  it('활성 관심 회사가 아니면 호출 0회로 noop 이고 저장된 데이터는 그대로다', async () => {
    const h = createOwnHarness({ db });
    await run(h);
    const before = await ownSnapshot(db);
    await db.execute(
      sql`UPDATE workspace_member SET effective_to = ${h.clock.now()} WHERE corp_code = ${CORP}`,
    );
    const callsBefore = h.fetch.calls.length;
    const ledgerBefore = await ownershipLedgerCount(db);
    h.clock.advance(30 * DAY);
    for (const reason of ['scheduled', 'manual'] as const) {
      expect(await run(h, { reason, requestedAt: h.clock.now() })).toMatchObject({
        outcome: 'noop',
        items: [],
      });
    }
    expect(h.fetch.calls).toHaveLength(callsBefore);
    expect(await ownershipLedgerCount(db)).toBe(ledgerBefore);
    expect(await ownSnapshot(db)).toEqual(before); // xmin 포함 변경 없음
    expect(h.captured.records.some((r) => r.msg === 'ownership.not_watched')).toBe(true);
  });

  it('관심 회사가 아닌 회사(멤버십 없음)도 호출 0회 noop 이다', async () => {
    const h = createOwnHarness({ db });
    expect(await run(h, { corpCode: code(3) })).toMatchObject({ outcome: 'noop' });
    expect(h.fetch.calls).toHaveLength(0);
  });
});

describe('P4-20 alert·notification_delivery 를 만들지 않는다 (large_holding 알림 설정 켬/끔)', () => {
  it.each([true, false])(
    '대량보유 공시가 있어도(알림 설정 %s) 지분 갱신은 alert 0·notification_delivery 0 이고 filing 을 건드리지 않는다',
    async (toggle) => {
      await truncateAll(db);
      await seedListed(db, 12);
      await seedMember(db, { n: N, largeHoldingAlert: toggle });
      const h = createOwnHarness({ db });
      await seedFilingRow(db, {
        n: N,
        serial: 1,
        category: 'large_holding',
        rceptDt: '2026-12-15',
        firstSeenAt: new Date(h.clock.now().getTime() - 1000),
      });
      const filingBefore = (await db.execute(sql`SELECT * FROM filing ORDER BY rcept_no`)).rows;
      await run(h);
      h.clock.advance(MIN);
      // 새 대량보유 공시가 들어와 이벤트 갱신까지 일으켜도
      await seedFilingRow(db, {
        n: N,
        serial: 2,
        category: 'large_holding',
        rceptDt: '2026-12-15',
        firstSeenAt: h.clock.now(),
      });
      h.clock.advance(MIN);
      const res = await run(h);
      expect(res.items).toEqual([
        { source: 'majorstock', bsnsYear: null, kind: 'event', outcome: 'ok', errorClass: null },
      ]);
      expect(await alertCounts(db)).toEqual({ alerts: 0, deliveries: 0 });
      const filingAfter = (await db.execute(sql`SELECT * FROM filing ORDER BY rcept_no`)).rows;
      expect(filingAfter.slice(0, filingBefore.length)).toEqual(filingBefore);
      expect(filingAfter).toHaveLength(2);
    },
  );
});

describe('P4-21 인증키·응답 본문·이름·URL 은 로그와 last_error 에 남지 않는다', () => {
  it('성공·013·HTML 실패·비표준 503·5xx 가 섞인 실행의 로그에 키·본문 표식·보고자·회사명·URL 이 없다', async () => {
    const h = createOwnHarness({ db });
    h.onCall((q) => {
      if (q.endpoint === 'hyslr_chg' && q.bsnsYear === 2024) return htmlResponse();
      if (q.endpoint === 'stock_tot' && q.bsnsYear === 2023)
        return jsonResponse({ resultCode: 'X', resultMsg: 'SENTINEL_503_BODY' }, { status: 503 });
      if (q.endpoint === 'hyslr' && q.bsnsYear === 2021) return statusJson('013');
      return undefined;
    });
    await run(h);
    h.clock.advance(7 * DAY);
    await run(h);
    const text = h.captured.text();
    expect(text.length).toBeGreaterThan(0);
    expect(text).toContain('ownership.');
    for (const secret of [
      FAKE_DART_KEY,
      'crtfc_key',
      HTML_SENTINEL,
      'SENTINEL_503_BODY',
      '합성보고자',
      '합성주주',
      '합성대주주',
      '합성제출인',
      '회사7',
      'opendart.test',
      '1,234,567',
      '단순 투자 목적',
    ]) {
      expect(text, secret).not.toContain(secret);
    }
    // 비표준 503 은 항목 실패(dart_db_error)로만 남고 다음 항목은 계속된다
    expect(await periodOf('stock_tot', 2023)).toMatchObject({
      status: 'failed',
      lastErrorClass: 'dart_db_error',
    });
  });

  it('비표준 503 은 재시도 없이 원장 1행(dart_db_error)이고 쿨다운(15분) 후에야 다시 시도한다', async () => {
    const h = createOwnHarness({ db });
    h.onCall((q) =>
      q.endpoint === 'hyslr' && q.bsnsYear === 2025
        ? jsonResponse({ resultCode: 'X', resultMsg: 'm' }, { status: 503 })
        : undefined,
    );
    await run(h);
    const failedCalls = h.queries().filter((q) => q.endpoint === 'hyslr' && q.bsnsYear === 2025);
    expect(failedCalls).toHaveLength(1);
    expect((await ledgerRows(db)).filter((r) => r.errorClass === 'dart_db_error')).toHaveLength(1);
    h.clock.advance(14 * MIN);
    expect((await run(h)).outcome).toBe('noop');
    h.clock.advance(1 * MIN);
    h.onCall(() => undefined);
    const again = await run(h);
    expect(again.items).toEqual([
      { source: 'hyslr', bsnsYear: 2025, kind: 'retry', outcome: 'ok', errorClass: null },
    ]);
  });

  it('DART 오류가 아닌 예외는 삼키지 않고 다시 던진다 (항목 실패로 덮지 않음)', async () => {
    const h = createOwnHarness({ db });
    const boom = {
      getMajorStock: async () => {
        throw new Error(`boom crtfc_key=${FAKE_DART_KEY}`);
      },
    };
    await expect(
      runOwnershipRefresh(
        { db, client: boom as never, clock: h.clock, logger: h.captured.logger },
        { corpCode: CORP, reason: 'scheduled' },
      ),
    ).rejects.toThrow(/boom/);
    expect(await ownSourceStates(db)).toHaveLength(0);
  });

  it('작업 실행기 경유: 예상 밖 오류의 작업은 dead(maxAttempts 1)이고 last_error·로그에 키가 없다', async () => {
    const h = createOwnHarness({ db });
    const boom = {
      getMajorStock: async () => {
        throw new Error(
          `boom https://opendart.test/api/majorstock.json?crtfc_key=${FAKE_DART_KEY}&corp_code=${CORP}`,
        );
      },
    };
    const handlers = createHandlers({ db, client: boom as never });
    const { id } = await enqueueJob(
      db,
      'ownership.refresh',
      { corpCode: CORP, reason: 'manual' },
      { now: h.clock.now() },
    );
    const result = await processNextJob(
      {
        db,
        clock: h.clock,
        logger: h.captured.logger,
        workerId: 'w-own',
        handlers: { 'ownership.refresh': handlers['ownership.refresh']! },
      },
      ['ownership.refresh'],
    );
    expect(result).toBe('processed');
    const [job] = await db.select().from(jobs).where(eq(jobs.id, id!));
    expect(job!.status).toBe('dead');
    expect(job!.lastError).toBeTruthy();
    expect(job!.lastError).not.toContain(FAKE_DART_KEY);
    expect(h.captured.text()).not.toContain(FAKE_DART_KEY);
  });

  it('HTML-200 이 계속 와도 작업 실행기는 성공 종료하고 last_error·로그·DB 에 본문이 없다', async () => {
    const h = createOwnHarness({ db });
    h.onCall(() => htmlResponse());
    const handlers = createHandlers({ db, client: h.client });
    const { id } = await enqueueJob(
      db,
      'ownership.refresh',
      { corpCode: CORP, reason: 'manual' },
      { now: h.clock.now() },
    );
    await processNextJob(
      {
        db,
        clock: h.clock,
        logger: h.captured.logger,
        workerId: 'w-own',
        handlers: { 'ownership.refresh': handlers['ownership.refresh']! },
      },
      ['ownership.refresh'],
    );
    const [job] = await db.select().from(jobs).where(eq(jobs.id, id!));
    expect(job).toMatchObject({ status: 'succeeded', lastError: null });
    expect(h.captured.text()).not.toContain(HTML_SENTINEL);
    expect(h.captured.text()).not.toContain(FAKE_DART_KEY);
    const states = await ownSourceStates(db);
    expect(
      states.every((s) => s.status === 'failed' && s.lastErrorClass === 'invalid_response'),
    ).toBe(true);
    expect(JSON.stringify(await ownPeriods(db))).not.toContain(HTML_SENTINEL);
    expect(JSON.stringify(await ledgerRows(db))).not.toContain(FAKE_DART_KEY);
  });
});

describe('정기 폴링 양보 (YIELD_JOB)', () => {
  it('shouldYield 가 true 면 첫 항목 뒤에 멈춘다 (yielded). 첫 항목 전에는 묻지 않는다', async () => {
    const h = createOwnHarness({ db });
    let asked = 0;
    const res = await run(
      h,
      {},
      {
        shouldYield: async () => {
          asked++;
          return true;
        },
      },
    );
    expect(res).toMatchObject({ outcome: 'yielded', stopReason: null });
    expect(res.items).toHaveLength(1);
    expect(asked).toBe(1);
    expect(h.queries()).toHaveLength(1);
    expect(await readOwnershipRun(db)).toMatchObject({ outcome: 'yielded', stopReason: null });
  });

  it('작업 실행기: 대기 중인 poll.run 이 있으면 양보하고 작업은 queued 로 남으며, 폴링 뒤 이어서 중복 호출 없이 끝낸다 (manual + requestedAt)', async () => {
    const h = createOwnHarness({ db });
    const handlers = createHandlers({ db, client: h.client });
    const runJob = () =>
      processNextJob(
        {
          db,
          clock: h.clock,
          logger: h.captured.logger,
          workerId: 'w-own',
          handlers: { 'ownership.refresh': handlers['ownership.refresh']! },
        },
        ['ownership.refresh'],
      );
    const { id } = await enqueueJob(
      db,
      'ownership.refresh',
      { corpCode: CORP, reason: 'manual', requestedAt: h.clock.now().toISOString() },
      { now: h.clock.now() },
    );
    await enqueueJob(db, 'poll.run', { kind: 'manual' }, { now: h.clock.now() });
    expect(await runJob()).toBe('processed');
    expect(h.queries()).toHaveLength(1);
    const [yielded] = await db.select().from(jobs).where(eq(jobs.id, id!));
    expect(yielded).toMatchObject({ status: 'queued', lastError: null });
    await db.execute(sql`UPDATE jobs SET status = 'succeeded' WHERE queue = 'poll.run'`);
    expect(await runJob()).toBe('processed');
    expect(h.queries().map(callKey)).toEqual(expectedFirstOrder(1)); // 첫 항목을 다시 받지 않는다
    const [done] = await db.select().from(jobs).where(eq(jobs.id, id!));
    expect(done).toMatchObject({ status: 'succeeded', lastError: null });
    expect(await ownershipLedgerCount(db)).toBe(17);
  });
});

// MK1: A 단계 — 시장 전체 list.json(여러 페이지)에서 마스터에 있는 모든 회사의 corp_cls 를 채우고, 같은 데이터 재실행은 0행.
// MK2: B 단계 — 상장사 중 corp_cls 미확인만 company.json 으로, MARKET_SYNC_MAX_COMPANY_CALLS 상한, 소프트 상한에서 차단(폴링은 계속), halt 시 중단.
// MK4: 회사 검색 결과가 일괄 갱신 뒤 시장 구분을 보여준다.
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { runPoll } from '@/core/ingestion/poll';
import { enqueueJob } from '@/core/jobs/queues';
import {
  hasPendingPollJob,
  listUnknownListedCorps,
  runMarketSync,
} from '@/core/master/market-sync';
import { readMarketSyncState } from '@/core/master/market-state';
import { searchCompanies } from '@/core/master/search';
import { getDartHalt } from '@/core/opendart/guard';
import { corp } from '@/db/schema/master';
import { apiCallLedger } from '@/db/schema/ops';
import { jsonResponse } from '../../support/fake-fetch';
import { listJson, statusJson } from '../../support/dart-client';
import { createTestDb, truncateAll } from '../../support/db';
import {
  code,
  createIngestHarness,
  listItem,
  paged,
  seedCorps,
  seedMember,
  stock,
} from '../../support/ingestion';

const { db, close } = createTestDb();

beforeEach(async () => {
  await truncateAll(db);
});
afterAll(async () => close());

type H = ReturnType<typeof createIngestHarness>;
const run = (
  h: H,
  cfg: Partial<{
    maxCompanyCalls: number;
    pageCount: number;
    windowDays: number[];
    yieldCheckEvery: number;
  }> = {},
  extra: { shouldYield?: () => Promise<boolean> } = {},
) =>
  runMarketSync(
    { db, client: h.client, clock: h.clock, logger: h.captured.logger, ...extra },
    { maxCompanyCalls: 100, pageCount: 100, ...cfg },
  );
const clsOf = async (n: number) =>
  (
    await db
      .select()
      .from(corp)
      .where(eq(corp.corpCode, code(n)))
  )[0]!.corpCls;
const cls = (n: number, c: string, rceptNo: string, dt = '20260301') =>
  listItem(n, { corp_cls: c, rcept_no: rceptNo, rcept_dt: dt });
const marketCalls = (h: H) => h.listCalls().filter((c) => c.corpCode === null);

describe('MK1: A 단계 (시장 전체 list.json)', () => {
  beforeEach(async () => {
    await seedCorps(db, 6, (n) => ({ stockCode: n === 6 ? null : stock(n) }));
  });

  it('corp_code 없이 pblntf_ty=A, 기간 오늘−89일~오늘, page_count=100, 전 페이지를 읽고 마스터 회사의 corp_cls 를 채운다', async () => {
    const h = createIngestHarness({ db });
    h.onList(
      paged([
        [
          cls(1, 'Y', '20260301000001'),
          cls(2, 'K', '20260301000002'),
          cls(99, 'K', '20260301000003'),
        ],
        [cls(3, 'N', '20260301000004'), cls(4, 'E', '20260301000005')],
        [cls(5, 'Y', '20260301000006'), cls(6, 'K', '20260301000007')],
      ]),
    );
    const res = await run(h, { maxCompanyCalls: 0 });
    const calls = marketCalls(h);
    expect(calls.map((c) => c.pageNo)).toEqual([1, 2, 3]);
    for (const c of calls) {
      expect(c).toMatchObject({
        corpCode: null,
        pblntfTy: 'A',
        bgnDe: '20251204', // 2026-03-03 − 89일
        endDe: '20260303',
        pageCount: 100,
      });
    }
    expect(await Promise.all([1, 2, 3, 4, 5, 6].map(clsOf))).toEqual([
      'Y',
      'K',
      'N',
      'E',
      'Y',
      'K',
    ]);
    // 마스터에 없는 회사(99)는 추가되지 않는다
    expect((await db.select().from(corp)).some((c) => c.corpCode === code(99))).toBe(false);
    expect(res).toMatchObject({
      status: 'success',
      phaseAPages: 3,
      phaseAUpdated: 6,
      phaseBCalls: 0,
      error: null,
    });
    // 원장 용도
    const ledger = await db.select().from(apiCallLedger);
    expect(ledger.every((l) => l.purpose === 'market_sync' && l.endpoint === 'list.json')).toBe(
      true,
    );
  });

  it('같은 데이터로 재실행하면 변경 0행 (IS DISTINCT FROM)', async () => {
    const h = createIngestHarness({ db });
    h.onList(paged([[cls(1, 'Y', '20260301000001'), cls(2, 'K', '20260301000002')]]));
    const first = await run(h, { maxCompanyCalls: 0 });
    expect(first.phaseAUpdated).toBe(2);
    const second = await run(h, { maxCompanyCalls: 0 });
    expect(second).toMatchObject({ phaseAUpdated: 0, updatedCount: 0, status: 'success' });
  });

  it('회사별로 가장 최근 공시의 값을 쓴다 (페이지 순서와 무관)', async () => {
    const h = createIngestHarness({ db });
    h.onList(
      paged([
        [cls(1, 'K', '20260301000009', '20260301')],
        [cls(1, 'Y', '20260101000001', '20260101'), cls(2, 'N', '20260210000001', '20260210')],
      ]),
    );
    await run(h, { maxCompanyCalls: 0 });
    expect(await clsOf(1)).toBe('K');
    expect(await clsOf(2)).toBe('N');
  });

  it('허용되지 않은 corp_cls 와 이미 같은 값인 회사는 변경하지 않는다', async () => {
    await db
      .update(corp)
      .set({ corpCls: 'Y' })
      .where(eq(corp.corpCode, code(1)));
    const h = createIngestHarness({ db });
    h.onList(
      paged([
        [
          cls(1, 'Y', '20260301000001'),
          cls(2, 'Z', '20260301000002'),
          cls(3, 'K', '20260301000003'),
        ],
      ]),
    );
    const res = await run(h, { maxCompanyCalls: 0 });
    expect(res.phaseAUpdated).toBe(1);
    expect(await clsOf(2)).toBeNull();
  });

  it('기간이 거부되면(100) 89 → 59 → 29일 순으로 줄여 다시 시도한다', async () => {
    const h = createIngestHarness({ db });
    h.onList((q) => {
      // 89일/59일 창은 거부, 29일 창은 허용
      if (q.bgnDe === '20251204' || q.bgnDe === '20260103')
        return statusJson('100', '필드의 부적절한 값');
      return paged([[cls(1, 'Y', '20260301000001')]])(q);
    });
    const res = await run(h, { maxCompanyCalls: 0 });
    expect(marketCalls(h).map((c) => c.bgnDe)).toEqual(['20251204', '20260103', '20260202']);
    expect(await clsOf(1)).toBe('Y');
    expect(res.status).toBe('success');
  });

  it('실행 기록을 system_state 에 남긴다 (startedAt, finishedAt, status, updatedCount, remainingUnknown, error)', async () => {
    const h = createIngestHarness({ db });
    h.onList(paged([[cls(1, 'Y', '20260301000001')]]));
    h.onCompany(() => statusJson('013'));
    const res = await run(h);
    const state = (await readMarketSyncState(db))!;
    expect(state).toMatchObject({
      status: 'success',
      startedAt: h.clock.now().toISOString(),
      finishedAt: h.clock.now().toISOString(),
      updatedCount: 1,
      remainingUnknown: 4, // 상장사 5곳 중 1곳만 확인, company.json 013 은 갱신 불가
      error: null,
      lastSuccessAt: h.clock.now().toISOString(),
    });
    expect(res.remainingUnknown).toBe(4);
  });
});

describe('MK2: B 단계 (company.json, 미확인 상장사만)', () => {
  beforeEach(async () => {
    // 1~4 상장, 5 비상장, 6 상장+이미 확인됨
    await seedCorps(db, 6, (n) => ({
      stockCode: n === 5 ? null : stock(n),
      corpCls: n === 6 ? 'Y' : null,
    }));
  });

  it('상장 && corp_cls 미확인 회사만 순차 호출한다 (비상장·이미 확인된 회사 호출 없음)', async () => {
    const h = createIngestHarness({ db });
    h.onCompany((c) =>
      jsonResponse({ status: '000', corp_code: c, corp_cls: 'K', stock_code: '' }),
    );
    const res = await run(h);
    expect(h.companyCalls()).toEqual([code(1), code(2), code(3), code(4)]);
    expect(res).toMatchObject({
      status: 'success',
      phaseBCalls: 4,
      phaseBUpdated: 4,
      remainingUnknown: 0,
    });
    expect(await Promise.all([1, 2, 3, 4, 5, 6].map(clsOf))).toEqual([
      'K',
      'K',
      'K',
      'K',
      null,
      'Y',
    ]);
    const ledger = await db.select().from(apiCallLedger);
    expect(
      ledger.filter((l) => l.endpoint === 'company.json').every((l) => l.purpose === 'market_sync'),
    ).toBe(true);
  });

  it('MARKET_SYNC_MAX_COMPANY_CALLS 상한: 초과분은 호출하지 않고 남은 수를 기록하며 partial(call_limit_reached) 이다', async () => {
    const h = createIngestHarness({ db });
    const res = await run(h, { maxCompanyCalls: 2 });
    expect(h.companyCalls()).toEqual([code(1), code(2)]);
    expect(res.phaseBCalls).toBe(2);
    expect(res.remainingUnknown).toBe(2);
    expect(res).toMatchObject({
      status: 'partial',
      error: 'call_limit_reached',
      phaseBCursor: code(2),
    });
  });

  it('상한 0 이면 B 단계를 건너뛴다', async () => {
    const h = createIngestHarness({ db });
    await run(h, { maxCompanyCalls: 0 });
    expect(h.companyCalls()).toEqual([]);
  });

  it('현재 워크스페이스 구성원을 먼저 처리한다', async () => {
    await seedMember(db, { n: 4, largeHoldingAlert: true });
    await seedMember(db, { n: 3 });
    const order = await listUnknownListedCorps(db, 10);
    expect(order).toEqual([code(3), code(4), code(1), code(2)]);
  });

  it('company.json 이 013 이거나 허용되지 않는 값이면 갱신하지 않고 계속 진행한다', async () => {
    const h = createIngestHarness({ db });
    h.onCompany((c) =>
      c === code(1)
        ? statusJson('013')
        : jsonResponse({
            status: '000',
            corp_code: c,
            corp_cls: c === code(2) ? 'Z' : 'N',
            stock_code: '',
          }),
    );
    const res = await run(h);
    expect(await Promise.all([1, 2, 3, 4].map(clsOf))).toEqual([null, null, 'N', 'N']);
    expect(res).toMatchObject({ phaseBCalls: 4, phaseBUpdated: 2, remainingUnknown: 2 });
  });

  it('한 회사의 5xx 실패는 건너뛰고 다음 회사를 계속한다', async () => {
    const h = createIngestHarness({ db });
    h.onCompany((c) =>
      c === code(2)
        ? new Response('x', { status: 500 })
        : jsonResponse({ status: '000', corp_code: c, corp_cls: 'K', stock_code: '' }),
    );
    const res = await run(h);
    expect(await Promise.all([1, 2, 3, 4].map(clsOf))).toEqual(['K', null, 'K', 'K']);
    expect(res.phaseBUpdated).toBe(3);
  });

  it('연속 5회 실패하면 중단하고 failed 로 기록한다', async () => {
    await db.insert(corp).values(
      Array.from({ length: 10 }, (_, i) => ({
        corpCode: code(100 + i),
        corpName: `추가${i}`,
        stockCode: stock(100 + i),
      })),
    );
    const h = createIngestHarness({ db });
    h.onCompany(() => new Response('x', { status: 500 }));
    const res = await run(h, { maxCompanyCalls: 50 });
    expect(res.status).toBe('failed');
    expect(res.error).toBe('phase_b_failed');
    expect(res.phaseBCalls).toBe(5);
  });

  it('halt(800) 이면 즉시 멈추고 halted, 이후 실행은 OpenDART 호출 0회', async () => {
    const h = createIngestHarness({ db });
    let n = 0;
    h.onCompany((c) =>
      n++ === 0
        ? jsonResponse({ status: '000', corp_code: c, corp_cls: 'K', stock_code: '' })
        : statusJson('800', '점검'),
    );
    const res = await run(h);
    expect(res).toMatchObject({
      status: 'halted',
      error: 'maintenance',
      stopReason: 'maintenance',
      phaseBUpdated: 1,
    });
    expect(await getDartHalt(db)).toMatchObject({ reason: 'maintenance' });
    const before = h.fetch.calls.length;
    const again = await run(h);
    expect(again).toMatchObject({ status: 'halted' });
    expect(h.fetch.calls).toHaveLength(before);
    const state = (await readMarketSyncState(db))!;
    expect(state.status).toBe('halted');
    expect(state.lastSuccessAt).toBeNull(); // 성공한 적 없음
  });

  it('A 단계에서 020 이면 B 단계로 가지 않는다', async () => {
    const h = createIngestHarness({ db });
    h.onList(() => statusJson('020', '한도 초과'));
    const res = await run(h);
    expect(res).toMatchObject({ status: 'halted', error: 'rate_limited', phaseBCalls: 0 });
    expect(h.companyCalls()).toEqual([]);
  });

  it('A 단계의 일시 실패(5xx)는 치명적이지 않다: 받은 만큼 반영하고 B 단계를 진행, 상태는 partial', async () => {
    const h = createIngestHarness({ db });
    h.onList((q) =>
      q.pageNo === 1
        ? listJson([cls(1, 'Y', '20260301000001')], { page_no: 1, total_page: 2, total_count: 2 })
        : new Response('x', { status: 500 }),
    );
    const res = await run(h);
    expect(res.status).toBe('partial');
    expect(res.error).toBe('phase_a_failed');
    expect(await clsOf(1)).toBe('Y');
    expect(h.companyCalls()).toEqual([code(2), code(3), code(4)]);
  });

  it('대기 중인 poll.run 이 있으면 B 단계를 양보하고 partial 로 끝낸다 (yieldCheckEvery)', async () => {
    const h = createIngestHarness({ db });
    await enqueueJob(db, 'poll.run', { kind: 'manual' }, { now: h.clock.now() });
    expect(await hasPendingPollJob(db, h.clock.now())).toBe(true);
    const res = await run(h, { yieldCheckEvery: 2 });
    expect(h.companyCalls()).toEqual([code(1), code(2)]);
    expect(res).toMatchObject({
      status: 'partial',
      stopReason: 'yielded',
      error: 'yielded_to_poll',
    });
  });

  it('주입한 shouldYield 가 false 면 양보하지 않고 끝까지 진행한다', async () => {
    const h = createIngestHarness({ db });
    let checks = 0;
    const res = await run(
      h,
      { yieldCheckEvery: 1 },
      { shouldYield: async () => (checks++, false) },
    );
    expect(res.phaseBCalls).toBe(4);
    expect(checks).toBe(3);
  });
});

describe('MK2: 소프트 상한', () => {
  beforeEach(async () => {
    await seedCorps(db, 3);
    await seedMember(db, { n: 1, largeHoldingAlert: true });
  });

  it('상한에 도달하면 market_sync 는 멈추고(partial, soft_cap) 정기 폴링은 계속된다', async () => {
    const h = createIngestHarness({ db, overrides: { softCap: 2 } });
    h.onList((q) =>
      q.corpCode === null
        ? listJson([cls(q.pageNo, 'Y', `2026030100000${q.pageNo}`)], {
            page_no: q.pageNo,
            total_page: 3,
            total_count: 3,
          })
        : listJson([]),
    );
    const res = await run(h);
    expect(res).toMatchObject({
      status: 'partial',
      error: 'soft_cap',
      stopReason: 'soft_cap',
      phaseAPages: 2,
      phaseAUpdated: 2,
      phaseBCalls: 0,
    });
    expect(h.companyCalls()).toEqual([]);
    const poll = await runPoll(
      { db, client: h.client, clock: h.clock, logger: h.captured.logger },
      { lookbackDays: 7, pageCount: 100 },
      { kind: 'manual' },
    );
    expect(poll.status).toBe('success');
    expect((await db.select().from(apiCallLedger)).map((l) => l.purpose)).toEqual([
      'market_sync',
      'market_sync',
      'poll',
    ]);
  });
});

describe('MK4: 일괄 갱신 후 회사 검색에 시장 구분이 보인다', () => {
  it('갱신 전 null("시장 미확인") → 갱신 후 corpCls', async () => {
    await seedCorps(db, 2);
    expect((await searchCompanies(db, '회사1'))[0]!.corpCls).toBeNull();
    const h = createIngestHarness({ db });
    h.onList(paged([[cls(1, 'K', '20260301000001')]]));
    h.onCompany((c) =>
      jsonResponse({ status: '000', corp_code: c, corp_cls: 'Y', stock_code: '' }),
    );
    await run(h);
    expect((await searchCompanies(db, '회사1'))[0]).toMatchObject({
      corpCode: code(1),
      corpCls: 'K',
    });
    expect((await searchCompanies(db, '회사2'))[0]).toMatchObject({
      corpCode: code(2),
      corpCls: 'Y',
    });
  });
});

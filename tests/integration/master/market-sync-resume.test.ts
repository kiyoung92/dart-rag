// B4: 시장 구분 갱신의 재시도·이어하기 — A 단계 건너뛰기(phaseACompletedAt), B 단계 커서(phaseBCursor),
// 호출 한도 도달(call_limit_reached), 고정 오류 코드, 가드 거부 시 커서 유지.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { listPhaseBTargets, runMarketSync } from '@/core/master/market-sync';
import { readMarketSyncState, writeMarketSyncState } from '@/core/master/market-state';
import { MARKET_SYNC_ERROR_CODES } from '@/lib/market-sync-errors';
import { statusJson } from '../../support/dart-client';
import { createTestDb, truncateAll } from '../../support/db';
import { jsonResponse } from '../../support/fake-fetch';
import {
  code,
  createIngestHarness,
  listItem,
  paged,
  seedCorps,
  seedMember,
} from '../../support/ingestion';

const { db, close } = createTestDb();
const DAY = 86_400_000;
const MIN = 60_000;

beforeEach(async () => {
  await truncateAll(db);
  await seedCorps(db, 4); // 4곳 모두 상장, 시장 미확인
});
afterAll(async () => close());

type H = ReturnType<typeof createIngestHarness>;
type Cfg = Partial<{
  maxCompanyCalls: number;
  intervalDays: number;
  yieldCheckEvery: number;
}>;
const run = (h: H, cfg: Cfg = {}, extra: { signal?: AbortSignal } = {}) =>
  runMarketSync(
    { db, client: h.client, clock: h.clock, logger: h.captured.logger, ...extra },
    { maxCompanyCalls: 100, pageCount: 100, ...cfg },
  );
const marketListCalls = (h: H) => h.listCalls().filter((c) => c.corpCode === null).length;
const state = async () => (await readMarketSyncState(db))!;

describe('A 단계 건너뛰기 (phaseACompletedAt)', () => {
  it('직전 실행이 미완료이고 A 단계를 주기 안에 끝냈다면 재시도에서 A 단계를 건너뛰고 B 단계만 이어간다', async () => {
    const h = createIngestHarness({ db });
    const first = await run(h, { maxCompanyCalls: 2 });
    expect(first).toMatchObject({ status: 'partial', error: 'call_limit_reached', phaseAPages: 1 });
    const completedAt = (await state()).phaseACompletedAt;
    expect(completedAt).toBe(h.clock.now().toISOString());
    expect(marketListCalls(h)).toBe(1);

    h.clock.advance(30 * MIN);
    const second = await run(h, { maxCompanyCalls: 2 });
    expect(marketListCalls(h)).toBe(1); // 시장 전체 list.json 재호출 없음
    expect(second.phaseAPages).toBe(0);
    expect(second.phaseAUpdated).toBe(0);
    expect(second.phaseBCalls).toBe(2);
    expect((await state()).phaseACompletedAt).toBe(completedAt); // 완료 시각 보존
    expect(h.companyCalls()).toEqual([code(1), code(2), code(3), code(4)]);
  });

  it('직전 실행이 성공이면 다음 실행은 A 단계를 다시 한다', async () => {
    const h = createIngestHarness({ db });
    const first = await run(h, { maxCompanyCalls: 4 });
    expect(first.status).toBe('success');
    h.clock.advance(30 * MIN);
    await run(h, { maxCompanyCalls: 0 });
    expect(marketListCalls(h)).toBe(2);
  });

  it('A 단계 완료 후 intervalDays 가 지나면 재시도에서도 A 단계를 다시 한다', async () => {
    const h = createIngestHarness({ db });
    await run(h, { maxCompanyCalls: 1 });
    h.clock.advance(8 * DAY);
    await run(h, { maxCompanyCalls: 1 }); // 기본 7일
    expect(marketListCalls(h)).toBe(2);
    h.clock.advance(2 * DAY);
    await run(h, { maxCompanyCalls: 1, intervalDays: 1 }); // 1일 설정 → 2일 지남
    expect(marketListCalls(h)).toBe(3);
    h.clock.advance(MIN);
    await run(h, { maxCompanyCalls: 1, intervalDays: 1 }); // 방금 완료 → 건너뜀
    expect(marketListCalls(h)).toBe(3);
  });

  it('A 단계를 끝내지 못했다면(phaseACompletedAt 없음) 재시도에서 A 단계를 다시 한다', async () => {
    const h = createIngestHarness({ db });
    h.onList(() => new Response('x', { status: 500 }));
    const first = await run(h, { maxCompanyCalls: 1 });
    expect(first).toMatchObject({ status: 'partial', error: 'phase_a_failed' });
    expect((await state()).phaseACompletedAt).toBeNull();
    h.clock.advance(30 * MIN);
    h.onList(() => statusJson('013'));
    await run(h, { maxCompanyCalls: 1 });
    expect((await state()).phaseACompletedAt).not.toBeNull();
    expect(marketListCalls(h)).toBeGreaterThanOrEqual(2);
  });

  it('A 단계에서 halt 로 멈추면 완료 시각을 기록하지 않는다', async () => {
    const h = createIngestHarness({ db });
    h.onList(() => statusJson('020', '한도 초과'));
    const res = await run(h);
    expect(res).toMatchObject({ status: 'halted', error: 'rate_limited' });
    expect((await state()).phaseACompletedAt).toBeNull();
  });
});

describe('B 단계 커서 (phaseBCursor)', () => {
  it('실행당 호출 한도에 걸리면 partial(call_limit_reached) + 커서, 다음 실행은 커서 뒤부터 이어가 끝나면 커서를 비우고 success', async () => {
    const h = createIngestHarness({ db });
    h.onCompany(() => statusJson('013')); // 해석되지 않는 회사
    const first = await run(h, { maxCompanyCalls: 2 });
    expect(first).toMatchObject({
      status: 'partial',
      error: 'call_limit_reached',
      phaseBCursor: code(2),
      stopReason: null,
    });
    expect((await state()).lastSuccessAt).toBeNull(); // 성공 시각은 아직 없다

    h.clock.advance(30 * MIN);
    const second = await run(h, { maxCompanyCalls: 2 });
    expect(h.companyCalls()).toEqual([code(1), code(2), code(3), code(4)]); // 같은 회사를 반복 시도하지 않음
    // 커서 이후 대상을 모두 시도했으므로 주기 종료: 해석 안 된 회사가 남아도 success
    expect(second).toMatchObject({
      status: 'success',
      error: null,
      phaseBCursor: null,
      remainingUnknown: 4,
    });
    expect((await state()).lastSuccessAt).toBe(h.clock.now().toISOString());
  });

  it('다음 주기에는 처음부터 다시 시도한다', async () => {
    const h = createIngestHarness({ db });
    h.onCompany(() => statusJson('013'));
    await run(h, { maxCompanyCalls: 2 });
    h.clock.advance(30 * MIN);
    await run(h, { maxCompanyCalls: 2 }); // 주기 종료
    h.clock.advance(8 * DAY);
    const before = h.companyCalls().length;
    await run(h, { maxCompanyCalls: 2 });
    expect(h.companyCalls().slice(before)).toEqual([code(1), code(2)]);
  });

  it('호출 한도와 대상 수가 정확히 같으면 남은 대상이 없으므로 success', async () => {
    await truncateAll(db);
    await seedCorps(db, 2);
    const h = createIngestHarness({ db });
    h.onCompany(() => statusJson('013'));
    const res = await run(h, { maxCompanyCalls: 2 });
    expect(res).toMatchObject({ status: 'success', error: null, phaseBCursor: null });
  });

  it('활성 구성원은 커서와 무관하게 매번 먼저 처리하고 커서를 옮기지 않는다', async () => {
    await seedMember(db, { n: 1, largeHoldingAlert: true });
    const h = createIngestHarness({ db });
    h.onCompany(() => statusJson('013'));
    await writeMarketSyncState(
      db,
      {
        status: 'partial',
        startedAt: h.clock.now().toISOString(),
        finishedAt: h.clock.now().toISOString(),
        updatedCount: 0,
        remainingUnknown: 4,
        error: 'call_limit_reached',
        lastSuccessAt: null,
        phaseACompletedAt: h.clock.now().toISOString(),
        phaseBCursor: code(3),
      },
      h.clock.now(),
    );
    h.clock.advance(30 * MIN);
    const res = await run(h, { maxCompanyCalls: 10 });
    expect(h.companyCalls()).toEqual([code(1), code(4)]); // 구성원 1, 커서(3) 뒤의 4. 2,3 은 이번 주기에 이미 시도됨
    expect(res).toMatchObject({ status: 'success', phaseBCursor: null });
  });

  it('구성원 처리는 커서를 옮기지 않고, 한도에 걸리면 비구성원 마지막 시도 코드가 커서가 된다', async () => {
    await seedMember(db, { n: 1, largeHoldingAlert: true });
    const h = createIngestHarness({ db });
    h.onCompany(() => statusJson('013'));
    const res = await run(h, { maxCompanyCalls: 2 });
    expect(h.companyCalls()).toEqual([code(1), code(2)]);
    expect(res).toMatchObject({
      status: 'partial',
      error: 'call_limit_reached',
      phaseBCursor: code(2),
    });
  });

  it('소프트 상한 가드 거부는 호출이 아니므로 커서를 옮기지 않고, 상한이 풀린 재시도는 같은 자리에서 이어간다', async () => {
    const capped = createIngestHarness({ db, overrides: { softCap: 1 } });
    const first = await run(capped, { maxCompanyCalls: 10 }); // A 단계가 1건을 쓰고 B 단계는 거부
    expect(first).toMatchObject({
      status: 'partial',
      error: 'soft_cap',
      stopReason: 'soft_cap',
      phaseBCalls: 0,
      phaseBCursor: null,
    });
    expect(capped.companyCalls()).toEqual([]);

    const open = createIngestHarness({ db, start: '2026-03-03T02:00:00.000Z' });
    open.onCompany((c) =>
      jsonResponse({ status: '000', corp_code: c, corp_cls: 'Y', stock_code: '' }),
    );
    const second = await run(open, { maxCompanyCalls: 10 });
    expect(open.companyCalls()).toEqual([code(1), code(2), code(3), code(4)]);
    expect(marketListCalls(open)).toBe(0); // A 단계는 첫 실행에서 끝났으므로 건너뜀
    expect(second).toMatchObject({ status: 'success', remainingUnknown: 0, phaseBUpdated: 4 });
  });

  it('호출 후 거부(점검 800)는 호출한 회사까지 커서가 간다', async () => {
    const h = createIngestHarness({ db });
    let n = 0;
    h.onCompany(() => (n++ === 0 ? statusJson('013') : statusJson('800', '점검')));
    const res = await run(h);
    expect(res).toMatchObject({ status: 'halted', error: 'maintenance', phaseBCursor: code(2) });
  });
});

describe('listPhaseBTargets', () => {
  it('한도 0 이하면 비어 있다', async () => {
    expect(await listPhaseBTargets(db, 0, null)).toEqual({
      members: [],
      rest: [],
      moreRemaining: false,
    });
  });

  it('구성원이 한도를 모두 쓰면 rest 는 비고 moreRemaining=true', async () => {
    await seedMember(db, { n: 1, largeHoldingAlert: true });
    await seedMember(db, { n: 2 });
    const t = await listPhaseBTargets(db, 2, null);
    expect(t).toEqual({ members: [code(1), code(2)], rest: [], moreRemaining: true });
  });

  it('커서 이후만 반환하고 한도보다 많이 남았을 때만 moreRemaining', async () => {
    expect(await listPhaseBTargets(db, 2, code(1))).toEqual({
      members: [],
      rest: [code(2), code(3)],
      moreRemaining: true,
    });
    expect(await listPhaseBTargets(db, 3, code(1))).toEqual({
      members: [],
      rest: [code(2), code(3), code(4)],
      moreRemaining: false,
    });
    expect(await listPhaseBTargets(db, 5, code(4))).toEqual({
      members: [],
      rest: [],
      moreRemaining: false,
    });
  });

  it('상장사이고 시장 미확인인 회사만 대상이다 (비상장·이미 확인된 회사 제외)', async () => {
    await truncateAll(db);
    await seedCorps(db, 4, (n) => ({
      stockCode: n === 2 ? null : `10000${n}`,
      corpCls: n === 3 ? 'K' : null,
    }));
    const t = await listPhaseBTargets(db, 10, null);
    expect(t.rest).toEqual([code(1), code(4)]);
  });
});

describe('고정 오류 코드', () => {
  it('config_error(010) → halted/config_error', async () => {
    const h = createIngestHarness({ db });
    h.onList(() => statusJson('010', '등록되지 않은 키'));
    const res = await run(h);
    expect(res).toMatchObject({ status: 'halted', error: 'config_error' });
  });

  it('취소(aborted) → failed/aborted', async () => {
    const h = createIngestHarness({ db });
    const res = await run(h, {}, { signal: AbortSignal.abort() });
    expect(res).toMatchObject({ status: 'failed', error: 'aborted' });
  });

  it('예상하지 못한 DB 오류 → internal_error 로 기록하고 예외를 다시 던진다', async () => {
    const h = createIngestHarness({ db });
    h.onList(paged([[listItem(1, { corp_cls: 'Y', rcept_no: '20260301000001' })]]));
    let failures = 1;
    const flaky = new Proxy(db, {
      get(target, prop, receiver) {
        const v = Reflect.get(target, prop, receiver) as unknown;
        if (prop === 'execute') {
          return (...a: unknown[]) =>
            failures-- > 0
              ? Promise.reject(new Error('connection terminated'))
              : (v as (...x: unknown[]) => unknown).apply(target, a);
        }
        return typeof v === 'function' ? (v as (...x: unknown[]) => unknown).bind(target) : v;
      },
    }) as typeof db;
    await expect(
      runMarketSync(
        { db: flaky, client: h.client, clock: h.clock, logger: h.captured.logger },
        { maxCompanyCalls: 5, pageCount: 100 },
      ),
    ).rejects.toThrow('connection terminated');
    expect(await state()).toMatchObject({ status: 'failed', error: 'internal_error' });
  });

  it('기록되는 모든 오류 값은 고정 집합 안에 있다 (여러 시나리오)', async () => {
    const seen = new Set<string>();
    const scenarios: Array<(h: H) => void> = [
      (h) => h.onList(() => statusJson('020')),
      (h) => h.onList(() => new Response('x', { status: 500 })),
      (h) => h.onCompany(() => new Response('x', { status: 500 })),
      (h) => h.onCompany(() => statusJson('800')),
    ];
    for (const setup of scenarios) {
      await truncateAll(db);
      await seedCorps(db, 6);
      const h = createIngestHarness({ db });
      setup(h);
      const res = await run(h, { maxCompanyCalls: 6 });
      if (res.error) seen.add(res.error);
    }
    expect(seen.size).toBeGreaterThan(2);
    for (const e of seen) expect(MARKET_SYNC_ERROR_CODES as readonly string[]).toContain(e);
  });
});

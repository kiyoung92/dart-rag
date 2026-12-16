// P4-2: 중단(halt·소프트 상한·취소)과 자동 재개 — 중단 중에는 HTTP 호출 0, 항목에는 아무것도 기록하지 않고(실패 아님),
// 실행 기록(system_state ownership_run)은 deferred + 사유 + 유지되는 deferredSince 이며, 해제(시계 경과·다음 KST 날) 뒤 스케줄러 스윕이
// 남은 항목만 다시 등록해 끝낸 항목을 다시 요청하지 않는다. 실제 OpenDART 는 호출하지 않는다 (가짜 fetch, 가짜 시계).
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { enqueueJob } from '@/core/jobs/queues';
import { processNextJob } from '@/core/jobs/runner';
import { runOwnershipRefresh, type OwnershipRefreshConfig } from '@/core/ownership/refresh';
import {
  readOwnershipRun,
  readPendingManualOwnership,
  writeOwnershipRun,
} from '@/core/ownership/run-state';
import { SYSTEM_STATE_KEYS, systemState } from '@/db/schema/ops';
import { setDartHalt } from '@/core/opendart/guard';
import { tick, type SchedulerConfig } from '@/worker/scheduler';
import { createHandlers } from '@/worker/handlers';
import { ledgerRows, statusJson } from '../../support/dart-client';
import { createTestDb, truncateAll } from '../../support/db';
import { seedListed } from '../../support/fin-bulk';
import {
  SCHEDULE,
  markMasterAndMarketFresh,
  queuedJobs,
  seedMember,
} from '../../support/ingestion';
import {
  callKey,
  code,
  createOwnHarness,
  d001Item,
  expectedFirstOrder,
  ownMetas,
  ownPeriods,
  ownSourceStates,
  ownershipLedgerCount,
  type OwnHarness,
} from '../../support/ownership';

const { db, close } = createTestDb({ max: 12 });
const MIN = 60_000;
const HOUR = 60 * MIN;
const N = 7;
const CORP = code(N);
const OWN_SCHEDULE: SchedulerConfig = { ...SCHEDULE, ownership: { refreshDays: 7 } };

beforeEach(async () => {
  await truncateAll(db);
  await seedListed(db, 12);
  await seedMember(db, { n: N });
});
afterAll(async () => close());

const run = (h: OwnHarness, cfg: Partial<OwnershipRefreshConfig> = {}) =>
  runOwnershipRefresh(
    { db, client: h.client, clock: h.clock, logger: h.captured.logger },
    { corpCode: CORP, reason: 'scheduled', ...cfg },
  );

const haltNow = (
  h: OwnHarness,
  reason: 'rate_limited' | 'maintenance' | 'config_error',
  ms = HOUR,
) =>
  setDartHalt(db, {
    reason,
    until: new Date(h.clock.now().getTime() + ms),
    dartStatus: reason === 'rate_limited' ? '020' : '800',
    dartMessage: '',
    keyFingerprint: null,
    now: h.clock.now(),
  });

/** 스윕(tick)이 등록한 ownership.refresh 작업 수 */
const ownJobs = () => queuedJobs(db, 'ownership.refresh');

async function runTick(h: OwnHarness, schedule: SchedulerConfig = OWN_SCHEDULE) {
  await tick({ db, clock: h.clock, logger: h.captured.logger, schedule });
}

/**
 * 큐에 등록된 ownership.refresh 작업을 실제 핸들러로 실행한다.
 * tick 이 함께 등록한 정기 폴링(poll.run)은 끝난 것으로 둔다 (대기 중인 폴링이 있으면 지분 작업이 양보한다)
 */
async function runQueuedJob(h: OwnHarness) {
  await db.execute(
    sql`UPDATE jobs SET status = 'succeeded' WHERE queue <> 'ownership.refresh' AND status IN ('queued', 'running')`,
  );
  const handlers = createHandlers({ db, client: h.client });
  return processNextJob(
    {
      db,
      clock: h.clock,
      logger: h.captured.logger,
      workerId: 'w-own',
      handlers: { 'ownership.refresh': handlers['ownership.refresh']! },
    },
    ['ownership.refresh'],
  );
}

describe('halt 중: 호출 0, 항목 기록 없음, 보류 기록', () => {
  it.each(['rate_limited', 'maintenance', 'config_error'] as const)(
    'halt(%s) 가 유효하면 HTTP 호출·원장 기록·항목 상태가 없고 ownership_run 은 deferred/사유다',
    async (reason) => {
      const h = createOwnHarness({ db });
      await haltNow(h, reason);
      const res = await run(h);
      expect(res).toMatchObject({ outcome: 'deferred', stopReason: reason, items: [] });
      expect(h.fetch.calls).toHaveLength(0);
      expect(await ledgerRows(db)).toHaveLength(0);
      expect(await ownSourceStates(db)).toHaveLength(0);
      expect(await ownPeriods(db)).toHaveLength(0);
      expect(await readOwnershipRun(db)).toMatchObject({
        corpCode: CORP,
        outcome: 'deferred',
        stopReason: reason,
        deferredSince: h.clock.now().toISOString(),
      });
    },
  );

  it('보류가 이어지는 동안 deferredSince 는 처음 보류된 시각을 유지하고, 완료되면 비워진다', async () => {
    const h = createOwnHarness({ db });
    await haltNow(h, 'maintenance', 3 * HOUR);
    const t0 = h.clock.now().toISOString();
    await run(h);
    h.clock.advance(HOUR);
    await run(h);
    expect(await readOwnershipRun(db)).toMatchObject({
      outcome: 'deferred',
      deferredSince: t0,
      at: h.clock.now().toISOString(),
    });
    h.clock.advance(3 * HOUR); // halt 만료
    const done = await run(h);
    expect(done.outcome).toBe('completed');
    expect(await readOwnershipRun(db)).toMatchObject({
      outcome: 'completed',
      stopReason: null,
      deferredSince: null,
    });
  });

  it('halt 중에는 수동 갱신도 호출하지 않고 보류한다 (관리자 라우트는 등록만, 작업이 보류로 기록)', async () => {
    const h = createOwnHarness({ db });
    await haltNow(h, 'rate_limited');
    const res = await run(h, { reason: 'manual', requestedAt: h.clock.now() });
    expect(res.outcome).toBe('deferred');
    expect(h.fetch.calls).toHaveLength(0);
  });
});

describe('020 이 일곱 번째 호출에서: 끝낸 항목은 남기고 이후 호출 없음, 해제 뒤 남은 항목만', () => {
  it('020 → deferred/rate_limited, 실패 기록 없음, 끝낸 항목은 ok. 해제(시계 경과) 후 스윕이 남은 항목만 등록하고 같은 URL 을 다시 요청하지 않는다', async () => {
    const h = createOwnHarness({ db });
    // 호출 순서: 0 majorstock, 1 d001, 2 hyslr/2025, 3 hyslr_chg/2025, 4 stock_tot/2025 ← 020
    h.onCall((_q, i) => (i === 4 ? statusJson('020', '한도') : undefined));
    const first = await run(h);
    expect(first).toMatchObject({ outcome: 'deferred', stopReason: 'rate_limited' });
    expect(first.items.map((i) => i.outcome)).toEqual(['ok', 'ok', 'ok', 'ok']);
    expect(h.queries()).toHaveLength(5); // 020 응답 호출 자체는 일어났다 (원장 1행)
    // 항목에는 아무것도 기록하지 않는다 (020 항목 포함 실패 행 없음)
    expect((await ownPeriods(db)).map((p) => `${p.source}/${p.bsnsYear}`).sort()).toEqual([
      'hyslr/2025',
      'hyslr_chg/2025',
    ]);
    expect((await ownSourceStates(db)).map((s) => s.source).sort()).toEqual([
      'd001_list',
      'majorstock',
    ]);
    expect(
      [...(await ownPeriods(db)), ...(await ownSourceStates(db))].every(
        (r) => r.consecutiveFailures === 0,
      ),
    ).toBe(true);
    expect(await readOwnershipRun(db)).toMatchObject({
      outcome: 'deferred',
      stopReason: 'rate_limited',
      deferredSince: h.clock.now().toISOString(),
    });

    // halt 가 걸려 있는 동안 스윕은 아무것도 등록하지 않는다 (P4-2)
    await markMasterAndMarketFresh(db, h.clock.now());
    h.clock.advance(5 * MIN);
    await runTick(h);
    expect(await ownJobs()).toHaveLength(0);
    expect(h.queries()).toHaveLength(5);

    // 다음 KST 날 + 여유(halt 만료) 이후 스윕이 등록하고 남은 항목만 요청한다
    h.clock.set('2026-12-15T15:10:00.000Z'); // 12-16 00:10 KST
    await markMasterAndMarketFresh(db, h.clock.now());
    h.onCall(() => undefined);
    await runTick(h);
    const queued = await ownJobs();
    expect(queued).toHaveLength(1);
    expect(queued[0]!.payload).toEqual({ corpCode: CORP, reason: 'scheduled' });
    expect(await runQueuedJob(h)).toBe('processed');

    // 끝낸 4개 항목은 다시 요청하지 않는다: 020 이었던 호출(stock_tot/2025)부터 남은 13개 항목이 정확히 1번씩
    const keys = h.queries().map(callKey);
    const expected = expectedFirstOrder(1);
    expect(keys.slice(0, 5)).toEqual(expected.slice(0, 5)); // 첫 실행 (020 포함)
    expect(keys.slice(5)).toEqual(expected.slice(4)); // 재개: stock_tot/2025 부터
    expect(keys.slice(5)).toHaveLength(13);
    expect(keys.slice(5).filter((k) => expected.slice(0, 4).includes(k))).toEqual([]);
    expect((await ownPeriods(db)).filter((p) => p.status === 'ok')).toHaveLength(15);
    expect(await readOwnershipRun(db)).toMatchObject({ outcome: 'completed', deferredSince: null });
    expect(await ownJobs()).toHaveLength(0);
  });
});

describe('소프트 상한: 오늘은 멈추고 다음 KST 날 남은 항목만', () => {
  it('상한 3 → 3개 항목 후 deferred/soft_cap, 이후 HTTP·실패 기록 없음. 같은 날 재실행도 0 호출, 다음 날 스윕·작업으로 이어서 끝낸다', async () => {
    const h = createOwnHarness({ db, overrides: { softCap: 3 } });
    // 다른 용도의 호출이 없으니 ownership 호출 3번이 상한을 채운다 (majorstock, d001, hyslr/2025)
    const first = await run(h);
    expect(first).toMatchObject({ outcome: 'deferred', stopReason: 'soft_cap' });
    expect(first.items).toHaveLength(3);
    expect(h.queries()).toHaveLength(3);
    expect(await ledgerRows(db)).toHaveLength(3); // 가드 거부는 원장 기록·HTTP 호출이 없다
    expect(
      [...(await ownPeriods(db)), ...(await ownSourceStates(db))].every(
        (r) => r.status === 'ok' && r.consecutiveFailures === 0,
      ),
    ).toBe(true);
    expect(await readOwnershipRun(db)).toMatchObject({
      outcome: 'deferred',
      stopReason: 'soft_cap',
    });

    // 같은 날 다시 실행해도 호출이 늘지 않는다
    h.clock.advance(60 * MIN);
    expect(await run(h)).toMatchObject({ outcome: 'deferred', stopReason: 'soft_cap' });
    expect(h.queries()).toHaveLength(3);

    // 같은 날 스윕은 등록하지 않는다 (상한 도달)
    await markMasterAndMarketFresh(db, h.clock.now());
    await runTick(h, { ...OWN_SCHEDULE, softCap: 3 });
    expect(await ownJobs()).toHaveLength(0);

    // 다음 KST 날부터 날마다 3개씩 이어서 받는다 (총 17개 항목 → 6일), 같은 URL 은 두 번 요청하지 않는다
    for (let day = 1; day <= 6; day++) {
      h.clock.set(new Date(Date.parse('2026-12-15T15:00:00.000Z') + (day - 1) * 24 * HOUR));
      await markMasterAndMarketFresh(db, h.clock.now());
      await runTick(h, { ...OWN_SCHEDULE, softCap: 3 });
      if ((await ownJobs()).length === 0) break;
      await runQueuedJob(h);
    }
    const keys = h.queries().map(callKey);
    expect(keys).toEqual(expectedFirstOrder(1));
    expect(new Set(keys).size).toBe(keys.length);
    expect((await ownPeriods(db)).filter((p) => p.status === 'ok')).toHaveLength(15);
    expect((await ownSourceStates(db)).every((s) => s.status === 'ok')).toBe(true);
    expect(await readOwnershipRun(db)).toMatchObject({ outcome: 'completed', deferredSince: null });
  });

  it('D001 페이징 도중 상한에 닿으면 받은 페이지의 항목은 저장하되 실패·상태 기록 없이 보류하고, 재개 시 D001 을 처음부터 다시 받는다', async () => {
    const h = createOwnHarness({ db, overrides: { softCap: 2 } });
    h.policy({
      d001: () => [[d001Item(N, 1), d001Item(N, 2)], [d001Item(N, 3)]],
    });
    // 호출: majorstock(1), d001 page1(2), d001 page2 → 상한 거부
    const first = await run(h);
    expect(first).toMatchObject({ outcome: 'deferred', stopReason: 'soft_cap' });
    expect(first.items.map((i) => i.source)).toEqual(['majorstock']);
    expect((await ownMetas(db)).map((m) => m.rceptNo).sort()).toEqual(
      [d001Item(N, 1).rcept_no, d001Item(N, 2).rcept_no].sort(),
    );
    expect((await ownSourceStates(db)).map((s) => s.source)).toEqual(['majorstock']); // d001_list 상태 없음, 실패 아님
    expect(h.queries()).toHaveLength(2);
    // 다음 날: 남은 항목(D001 부터)을 이어서 받는다
    h.clock.set('2026-12-15T15:00:00.000Z');
    const h2 = h; // 같은 하네스 (상한 2 → 오늘 2 호출까지)
    const second = await run(h2);
    expect(second.items[0]).toMatchObject({ source: 'd001_list', kind: 'initial', outcome: 'ok' });
    expect((await ownMetas(db)).map((m) => m.rceptNo)).toHaveLength(3);
  });
});

describe('취소(AbortSignal)', () => {
  it('취소하면 deferred/aborted 로 멈추고 이후 호출이 없으며 항목 실패 기록이 없다', async () => {
    const h = createOwnHarness({ db });
    const ac = new AbortController();
    h.onCall((_q, i) => {
      if (i === 1) ac.abort();
      return undefined;
    });
    const res = await runOwnershipRefresh(
      { db, client: h.client, clock: h.clock, logger: h.captured.logger, signal: ac.signal },
      { corpCode: CORP, reason: 'scheduled' },
    );
    expect(res).toMatchObject({ outcome: 'deferred', stopReason: 'aborted' });
    expect(h.queries().length).toBeLessThanOrEqual(2);
    expect(
      [...(await ownPeriods(db)), ...(await ownSourceStates(db))].every(
        (r) => r.consecutiveFailures === 0,
      ),
    ).toBe(true);
  });
});

describe('스윕은 halt·상한이 풀린 뒤에만 등록한다 (scheduler gate)', () => {
  it('halt 가 유효하면 등록하지 않고, 만료되면 등록한다', async () => {
    const h = createOwnHarness({ db });
    await markMasterAndMarketFresh(db, h.clock.now());
    await haltNow(h, 'maintenance', 60 * MIN);
    await runTick(h);
    expect(await ownJobs()).toHaveLength(0);
    h.clock.advance(61 * MIN);
    await markMasterAndMarketFresh(db, h.clock.now());
    await runTick(h);
    expect(await ownJobs()).toHaveLength(1);
  });

  it('같은 날 소프트 상한에 도달하면 등록하지 않고, 다음 KST 날에 등록한다', async () => {
    const h = createOwnHarness({ db });
    await markMasterAndMarketFresh(db, h.clock.now());
    await db.execute(sql`
      INSERT INTO api_call_ledger (called_at, kst_date, endpoint, purpose, http_status, dart_status, duration_ms)
      SELECT ${h.clock.now()}, '2026-12-15', 'list.json', 'poll', 200, '000', 1 FROM generate_series(1, 3)`);
    const capped: SchedulerConfig = { ...OWN_SCHEDULE, softCap: 3 };
    await runTick(h, capped);
    expect(await ownJobs()).toHaveLength(0);
    h.clock.set('2026-12-15T14:59:00.000Z');
    await runTick(h, capped);
    expect(await ownJobs()).toHaveLength(0);
    h.clock.set('2026-12-15T15:00:00.000Z');
    await markMasterAndMarketFresh(db, h.clock.now());
    await runTick(h, capped);
    expect(await ownJobs()).toHaveLength(1);
  });

  it('ownershipLedgerCount 헬퍼 확인: 보류 중 호출이 없었다면 0 이다', async () => {
    const h = createOwnHarness({ db });
    await haltNow(h, 'maintenance');
    await run(h);
    expect(await ownershipLedgerCount(db)).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// 보류된 수동 갱신 요청의 자동 재개 (리뷰 지적 2, P4-2)
// ---------------------------------------------------------------------------

/** 관리자 라우트와 같은 경로로 수동 작업을 등록한다 (payload {corpCode, reason manual, requestedAt}) */
async function requestManual(h: OwnHarness, corpCode = CORP) {
  const requestedAt = h.clock.now().toISOString();
  const res = await enqueueJob(
    db,
    'ownership.refresh',
    { corpCode, reason: 'manual', requestedAt },
    { now: h.clock.now() },
  );
  expect(res.deduped).toBe(false);
  return requestedAt;
}

const pendingOf = async () => (await readOwnershipRun(db))?.pendingManual;
const manualPayload = (requestedAt: string) => ({ corpCode: CORP, reason: 'manual', requestedAt });

describe('보류된 수동 요청: halt 로 보류 → 해제 뒤 같은 requestedAt 으로 이어서 끝낸다', () => {
  it('수동 실행이 호출 도중 020 으로 보류되면 요청이 기록되고, halt 중에는 호출·등록 0, 해제 뒤 스윕이 같은 requestedAt 의 수동 작업을 등록해 남은 항목만 받고 기록을 지운다', async () => {
    const h = createOwnHarness({ db });
    // 호출 순서: 0 majorstock, 1 d001, 2 hyslr/2025, 3 hyslr_chg/2025, 4 stock_tot/2025 ← 020
    h.onCall((_q, i) => (i === 4 ? statusJson('020', '한도') : undefined));
    const requestedAt = await requestManual(h);
    expect(await ownJobs()).toHaveLength(1);
    expect(await runQueuedJob(h)).toBe('processed');
    expect(h.queries()).toHaveLength(5);
    expect(await readOwnershipRun(db)).toMatchObject({
      corpCode: CORP,
      outcome: 'deferred',
      stopReason: 'rate_limited',
      pendingManual: { [CORP]: requestedAt },
    });
    // 작업 자체는 정상 종료한다 (보류는 실패가 아니다)
    expect(await ownJobs()).toHaveLength(0);
    expect(
      [...(await ownPeriods(db)), ...(await ownSourceStates(db))].every(
        (r) => r.consecutiveFailures === 0,
      ),
    ).toBe(true);

    // halt 가 걸려 있는 동안은 스윕이 등록하지 않고 호출도 늘지 않는다
    await markMasterAndMarketFresh(db, h.clock.now());
    h.clock.advance(5 * MIN);
    await runTick(h);
    expect(await ownJobs()).toHaveLength(0);
    expect(h.queries()).toHaveLength(5);
    expect(await pendingOf()).toEqual({ [CORP]: requestedAt }); // 기록은 그대로

    // 해제(다음 KST 날): 스윕이 같은 requestedAt 의 수동 작업을 등록한다 (scheduled 가 아니다)
    h.clock.set('2026-12-15T15:10:00.000Z');
    await markMasterAndMarketFresh(db, h.clock.now());
    h.onCall(() => undefined);
    await runTick(h);
    const queued = await ownJobs();
    expect(queued).toHaveLength(1);
    expect(queued[0]!.payload).toEqual(manualPayload(requestedAt));
    expect(queued[0]!.dedupe_key).toBe(`ownership.refresh:${CORP}`);

    // 같은 틱을 다시 돌려도 활성 작업이 있으니 중복 등록이 없다
    await runTick(h);
    expect(await ownJobs()).toHaveLength(1);

    expect(await runQueuedJob(h)).toBe('processed');
    // 끝낸 4개 항목은 다시 요청하지 않는다: 020 이었던 stock_tot/2025 부터 남은 13개가 정확히 1번씩
    const keys = h.queries().map(callKey);
    const expected = expectedFirstOrder(1);
    expect(keys.slice(0, 5)).toEqual(expected.slice(0, 5));
    expect(keys.slice(5)).toEqual(expected.slice(4));
    expect(keys.slice(5).filter((k) => expected.slice(0, 4).includes(k))).toEqual([]);
    expect(await readOwnershipRun(db)).toMatchObject({ outcome: 'completed', deferredSince: null });
    expect(await pendingOf()).toBeUndefined(); // 완료하면 기록이 지워진다
    expect(await ownJobs()).toHaveLength(0);

    // 지워진 뒤에는 더 등록하지 않고 호출도 없다
    const calls = h.queries().length;
    h.clock.advance(HOUR);
    await markMasterAndMarketFresh(db, h.clock.now());
    await runTick(h);
    expect(await ownJobs()).toHaveLength(0);
    expect(h.queries()).toHaveLength(calls);
  });

  it('모든 항목이 이미 ok 여도 보류된 수동 요청은 다시 이어진다 (scheduled 계획은 비어 있어도 manual 로 등록)', async () => {
    const h = createOwnHarness({ db });
    await run(h); // 17개 모두 ok
    expect(h.queries()).toHaveLength(17);
    h.clock.advance(HOUR);
    await haltNow(h, 'maintenance', 2 * HOUR);
    const requestedAt = await requestManual(h); // 요청 시각 이후 시도한 항목이 없다 → 전부 대상
    await runQueuedJob(h);
    expect(h.queries()).toHaveLength(17); // halt 중 호출 0
    expect(await pendingOf()).toEqual({ [CORP]: requestedAt });
    // scheduled 계획으로는 이 시점에 할 일이 없다 (모두 방금 성공)
    h.clock.advance(3 * HOUR); // halt 만료
    await markMasterAndMarketFresh(db, h.clock.now());
    await runTick(h);
    const queued = await ownJobs();
    expect(queued).toHaveLength(1);
    expect(queued[0]!.payload).toEqual(manualPayload(requestedAt));
    await runQueuedJob(h);
    expect(h.queries()).toHaveLength(34); // 수동 요청이 17개 전부를 다시 받는다
    expect(await pendingOf()).toBeUndefined();
  });

  it.each(['rate_limited', 'maintenance', 'config_error'] as const)(
    'halt(%s) 로 보류된 수동 요청은 사유와 상관없이 pendingManual 에 기록된다',
    async (reason) => {
      const h = createOwnHarness({ db });
      await haltNow(h, reason);
      const requestedAt = h.clock.now().toISOString();
      await run(h, { reason: 'manual', requestedAt: h.clock.now() });
      expect(await pendingOf()).toEqual({ [CORP]: requestedAt });
      expect(h.fetch.calls).toHaveLength(0);
    },
  );

  it('requestedAt 이 없는 수동 실행은 실행 시작 시각을 기록한다', async () => {
    const h = createOwnHarness({ db });
    await haltNow(h, 'maintenance');
    await run(h, { reason: 'manual' });
    expect(await pendingOf()).toEqual({ [CORP]: h.clock.now().toISOString() });
  });

  it('보류가 이어지는 동안 기록의 requestedAt 은 바뀌지 않고, 보류 중 다시 실행해도 호출은 0 이다', async () => {
    const h = createOwnHarness({ db });
    await haltNow(h, 'maintenance', 3 * HOUR);
    const requestedAt = h.clock.now().toISOString();
    await run(h, { reason: 'manual', requestedAt: h.clock.now() });
    h.clock.advance(HOUR);
    await run(h, { reason: 'manual', requestedAt: new Date(requestedAt) });
    expect(await pendingOf()).toEqual({ [CORP]: requestedAt });
    expect(h.fetch.calls).toHaveLength(0);
  });
});

describe('보류된 수동 요청: 소프트 상한으로 보류 → 다음 KST 날부터 이어서 끝낸다', () => {
  it('상한 3 의 수동 요청은 날마다 3개씩 같은 requestedAt 으로 이어 받고 같은 URL 을 두 번 요청하지 않으며 끝나면 기록이 지워진다', async () => {
    const h = createOwnHarness({ db, overrides: { softCap: 3 } });
    const sched: SchedulerConfig = { ...OWN_SCHEDULE, softCap: 3 };
    const requestedAt = await requestManual(h);
    await runQueuedJob(h);
    expect(h.queries()).toHaveLength(3);
    expect(await readOwnershipRun(db)).toMatchObject({
      outcome: 'deferred',
      stopReason: 'soft_cap',
      pendingManual: { [CORP]: requestedAt },
    });

    // 같은 날: 상한에 도달해 있으니 스윕은 등록하지 않고 호출도 없다
    h.clock.advance(60 * MIN);
    await markMasterAndMarketFresh(db, h.clock.now());
    await runTick(h, sched);
    expect(await ownJobs()).toHaveLength(0);
    expect(h.queries()).toHaveLength(3);

    // 다음 KST 날부터: 매일 등록되는 작업은 항상 같은 requestedAt 의 수동 작업이다
    const seenPayloads: unknown[] = [];
    for (let day = 1; day <= 6; day++) {
      h.clock.set(new Date(Date.parse('2026-12-15T15:00:00.000Z') + (day - 1) * 24 * HOUR));
      await markMasterAndMarketFresh(db, h.clock.now());
      await runTick(h, sched);
      const queued = await ownJobs();
      if (queued.length === 0) break;
      expect(queued).toHaveLength(1);
      seenPayloads.push(queued[0]!.payload);
      await runQueuedJob(h);
    }
    expect(seenPayloads.length).toBeGreaterThanOrEqual(5); // 17개 항목 ÷ 하루 3개, 첫날 3개는 이미 받음 (14 ÷ 3 → 5일)
    expect(seenPayloads).toEqual(seenPayloads.map(() => manualPayload(requestedAt)));
    const keys = h.queries().map(callKey);
    expect(keys).toEqual(expectedFirstOrder(1));
    expect(new Set(keys).size).toBe(keys.length);
    expect(await readOwnershipRun(db)).toMatchObject({ outcome: 'completed', deferredSince: null });
    expect(await pendingOf()).toBeUndefined();
    expect(await ownJobs()).toHaveLength(0);
  });
});

describe('보류된 수동 요청: 기록하지 않는 경우와 지우는 경우', () => {
  it('취소(aborted)로 멈춘 수동 실행은 기록하지 않는다', async () => {
    const h = createOwnHarness({ db });
    const ac = new AbortController();
    h.onCall((_q, i) => {
      if (i === 1) ac.abort();
      return undefined;
    });
    const res = await runOwnershipRefresh(
      { db, client: h.client, clock: h.clock, logger: h.captured.logger, signal: ac.signal },
      { corpCode: CORP, reason: 'manual', requestedAt: h.clock.now() },
    );
    expect(res).toMatchObject({ outcome: 'deferred', stopReason: 'aborted' });
    expect(await pendingOf()).toBeUndefined();
  });

  it('자동(scheduled) 실행이 halt 로 보류돼도 기록하지 않는다', async () => {
    const h = createOwnHarness({ db });
    await haltNow(h, 'rate_limited');
    await run(h);
    expect(await readOwnershipRun(db)).toMatchObject({ outcome: 'deferred' });
    expect(await pendingOf()).toBeUndefined();
  });

  it('자동 실행은 다른 요청의 기록을 지우지도 않는다 (수동 요청이 보류 중일 때 scheduled 가 끝나도 그대로)', async () => {
    const h = createOwnHarness({ db });
    await writeOwnershipRun(
      db,
      {
        corpCode: CORP,
        outcome: 'deferred',
        stopReason: 'maintenance',
        pendingManual: { set: '2026-12-15T02:00:00.000Z' },
      },
      h.clock.now(),
    );
    const res = await run(h); // scheduled, 방해 없음 → completed
    expect(res.outcome).toBe('completed');
    expect(await pendingOf()).toEqual({ [CORP]: '2026-12-15T02:00:00.000Z' });
  });

  it('요청 시각 이후 이미 모두 시도한 수동 실행(noop)도 기록을 지운다', async () => {
    const h = createOwnHarness({ db });
    await run(h); // 모든 항목이 지금 시도됨
    await writeOwnershipRun(
      db,
      {
        corpCode: CORP,
        outcome: 'deferred',
        stopReason: 'soft_cap',
        pendingManual: { set: h.clock.now().toISOString() },
      },
      h.clock.now(),
    );
    const before = h.queries().length;
    const res = await run(h, { reason: 'manual', requestedAt: h.clock.now() }); // 같은 시각 = 이미 한 것
    expect(res).toMatchObject({ outcome: 'noop', items: [] });
    expect(h.queries()).toHaveLength(before);
    expect(await pendingOf()).toBeUndefined();
  });

  it('관심 회사에서 빠진 회사의 수동 실행(noop)도 그 회사 기록을 지우고 다른 회사의 기록은 건드리지 않는다', async () => {
    const h = createOwnHarness({ db });
    const other = code(9);
    await writeOwnershipRun(
      db,
      {
        corpCode: other,
        outcome: 'deferred',
        stopReason: 'maintenance',
        pendingManual: { set: '2026-12-15T01:00:00.000Z' },
      },
      h.clock.now(),
    );
    await writeOwnershipRun(
      db,
      {
        corpCode: CORP,
        outcome: 'deferred',
        stopReason: 'maintenance',
        pendingManual: { set: '2026-12-15T02:00:00.000Z' },
      },
      h.clock.now(),
    );
    // 회사 9 는 관심 회사가 아니다 → 호출 0 noop, 자기 기록만 지운다
    const res = await runOwnershipRefresh(
      { db, client: h.client, clock: h.clock, logger: h.captured.logger },
      { corpCode: other, reason: 'manual', requestedAt: h.clock.now() },
    );
    expect(res.outcome).toBe('noop');
    expect(h.fetch.calls).toHaveLength(0);
    expect(await pendingOf()).toEqual({ [CORP]: '2026-12-15T02:00:00.000Z' });
  });
});

describe('ownership_run 값: pendingManual 형식과 하위 호환', () => {
  it('writeOwnershipRun: set·clear·회사별 독립, 비면 키를 두지 않는다', async () => {
    const now = new Date('2026-12-15T03:00:00.000Z');
    const a = code(1);
    const b = code(2);
    const first = await writeOwnershipRun(
      db,
      {
        corpCode: a,
        outcome: 'deferred',
        stopReason: 'soft_cap',
        pendingManual: { set: '2026-12-15T01:00:00.000Z' },
      },
      now,
    );
    expect(first.pendingManual).toEqual({ [a]: '2026-12-15T01:00:00.000Z' });
    const second = await writeOwnershipRun(
      db,
      {
        corpCode: b,
        outcome: 'deferred',
        stopReason: 'soft_cap',
        pendingManual: { set: '2026-12-15T02:00:00.000Z' },
      },
      now,
    );
    expect(second.pendingManual).toEqual({
      [a]: '2026-12-15T01:00:00.000Z',
      [b]: '2026-12-15T02:00:00.000Z',
    });
    // 지정하지 않으면 그대로
    const third = await writeOwnershipRun(
      db,
      { corpCode: b, outcome: 'yielded', stopReason: null },
      now,
    );
    expect(third.pendingManual).toEqual(second.pendingManual);
    // 다른 회사의 clear 는 자기 것만 지운다
    const fourth = await writeOwnershipRun(
      db,
      { corpCode: a, outcome: 'completed', stopReason: null, pendingManual: 'clear' },
      now,
    );
    expect(fourth.pendingManual).toEqual({ [b]: '2026-12-15T02:00:00.000Z' });
    const fifth = await writeOwnershipRun(
      db,
      { corpCode: b, outcome: 'completed', stopReason: null, pendingManual: 'clear' },
      now,
    );
    expect('pendingManual' in fifth).toBe(false);
    const [row] = await db.select().from(systemState);
    expect(Object.keys(row!.value as object)).not.toContain('pendingManual');
    expect((await readPendingManualOwnership(db)).size).toBe(0);
  });

  it('readPendingManualOwnership: 회사 코드 → Date', async () => {
    const now = new Date('2026-12-15T03:00:00.000Z');
    await writeOwnershipRun(
      db,
      {
        corpCode: CORP,
        outcome: 'deferred',
        stopReason: 'maintenance',
        pendingManual: { set: '2026-12-15T01:00:00.000Z' },
      },
      now,
    );
    const m = await readPendingManualOwnership(db);
    expect([...m.entries()]).toEqual([[CORP, new Date('2026-12-15T01:00:00.000Z')]]);
  });

  it('pendingManual 이 없는 이전 형식의 저장 값도 읽히고, 그 위에 새 값을 쓸 수 있다', async () => {
    const legacy = {
      at: '2026-12-14T03:00:00.000Z',
      corpCode: CORP,
      outcome: 'deferred',
      stopReason: 'rate_limited',
      deferredSince: '2026-12-14T02:00:00.000Z',
    };
    await db.insert(systemState).values({ key: SYSTEM_STATE_KEYS.ownershipRun, value: legacy });
    expect(await readOwnershipRun(db)).toEqual(legacy);
    expect((await readPendingManualOwnership(db)).size).toBe(0);
    const next = await writeOwnershipRun(
      db,
      {
        corpCode: CORP,
        outcome: 'deferred',
        stopReason: 'rate_limited',
        pendingManual: { set: '2026-12-15T01:00:00.000Z' },
      },
      new Date('2026-12-15T03:00:00.000Z'),
    );
    expect(next.deferredSince).toBe('2026-12-14T02:00:00.000Z'); // 보류 시작 시각 유지
    expect(next.pendingManual).toEqual({ [CORP]: '2026-12-15T01:00:00.000Z' });
  });
});

describe('writeOwnershipRun 동시 호출: 회사별 pendingManual 항목이 서로를 지우지 않는다', () => {
  const NOW = new Date('2026-12-15T03:00:00.000Z');
  const at = (i: number) => `2026-12-15T0${i}:00:00.000Z`;
  const setFor = (n: number, requested: string) =>
    writeOwnershipRun(
      db,
      {
        corpCode: code(n),
        outcome: 'deferred',
        stopReason: 'soft_cap',
        pendingManual: { set: requested },
      },
      NOW,
    );

  it('행이 아직 없을 때 서로 다른 회사의 첫 기록이 동시에 들어와도 모두 남는다 (삽입 경합)', async () => {
    expect(await db.select().from(systemState)).toHaveLength(0);
    await Promise.all([1, 2, 3, 4, 5, 6, 7, 8].map((n) => setFor(n, at(n))));
    const pending = Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((n) => [code(n), at(n)]));
    expect((await readOwnershipRun(db))?.pendingManual).toEqual(pending);
    expect(await db.select().from(systemState)).toHaveLength(1);
  });

  it('이미 있는 기록 위에 여러 회사가 동시에 set 해도 기존 항목과 모두 남는다', async () => {
    await setFor(1, at(1));
    await Promise.all([2, 3, 4, 5, 6].map((n) => setFor(n, at(n))));
    expect((await readOwnershipRun(db))?.pendingManual).toEqual(
      Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [code(n), at(n)])),
    );
  });

  it('한 회사의 clear 와 다른 회사의 set 이 겹쳐도 clear 는 자기 항목만 지운다', async () => {
    await setFor(1, at(1));
    await setFor(2, at(2));
    await Promise.all([
      writeOwnershipRun(
        db,
        { corpCode: code(1), outcome: 'completed', stopReason: null, pendingManual: 'clear' },
        NOW,
      ),
      setFor(3, at(3)),
      setFor(4, at(4)),
    ]);
    expect((await readOwnershipRun(db))?.pendingManual).toEqual({
      [code(2)]: at(2),
      [code(3)]: at(3),
      [code(4)]: at(4),
    });
  });

  it('마지막 항목을 clear 하는 쓰기와 다른 회사의 set 이 겹쳐도 새 항목이 남는다', async () => {
    await setFor(1, at(1));
    await Promise.all([
      writeOwnershipRun(
        db,
        { corpCode: code(1), outcome: 'completed', stopReason: null, pendingManual: 'clear' },
        NOW,
      ),
      setFor(2, at(2)),
    ]);
    expect((await readOwnershipRun(db))?.pendingManual).toEqual({ [code(2)]: at(2) });
  });

  it('다른 트랜잭션이 행을 잠그고 있으면 기다렸다가 커밋된 최신 값 위에 쓴다 (읽기-쓰기 원자성)', async () => {
    await setFor(1, at(1));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));
    // 트랜잭션 A: 행을 잠그고, 다른 회사(2) 항목을 추가한 값으로 바꾼 뒤 커밋한다
    const holder = db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT 1 FROM system_state WHERE key = ${SYSTEM_STATE_KEYS.ownershipRun} FOR UPDATE`,
      );
      locked();
      await gate;
      await writeOwnershipRun(
        tx,
        {
          corpCode: code(2),
          outcome: 'deferred',
          stopReason: 'soft_cap',
          pendingManual: { set: at(2) },
        },
        NOW,
      );
    });
    await lockTaken;
    // 쓰기 B 는 잠금 때문에 기다린다. 잠금 전의 값(회사 1 만)을 읽었다면 회사 2 항목이 사라진다
    let bDone = false;
    const writerB = setFor(3, at(3)).then((v) => {
      bDone = true;
      return v;
    });
    await new Promise((r) => setTimeout(r, 300));
    expect(bDone).toBe(false);
    release();
    await holder;
    const value = await writerB;
    expect(value.pendingManual).toEqual({ [code(1)]: at(1), [code(2)]: at(2), [code(3)]: at(3) });
    expect((await readOwnershipRun(db))?.pendingManual).toEqual(value.pendingManual);
  });

  it('이전 값의 형식이 틀리면 새로 시작한다 (잠금 아래에서도 오류 없이)', async () => {
    await db
      .insert(systemState)
      .values({ key: SYSTEM_STATE_KEYS.ownershipRun, value: { broken: true } });
    const value = await setFor(1, at(1));
    expect(value.pendingManual).toEqual({ [code(1)]: at(1) });
  });
});

// P4-M1: 스케줄러(tick) 지분 갱신 등록 게이트 — schedule.ownership 이 있어야만 자동 등록(OWNERSHIP_ENABLED=false 면 없음, 수동 등록·핸들러는 그대로),
// halt·소프트 상한 중에는 등록하지 않고 해제 뒤 등록, 다른 기능(finBulk·finFull)과 큐별 dedupe 가 독립이다.
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { enqueueJob } from '@/core/jobs/queues';
import { queuesForLane } from '@/core/jobs/runner';
import { setDartHalt } from '@/core/opendart/guard';
import { writeOwnershipRun } from '@/core/ownership/run-state';
import { clearRegisteredSecrets } from '@/core/shared/logger';
import { createHandlers } from '@/worker/handlers';
import { tick, type SchedulerConfig } from '@/worker/scheduler';
import { createCapturedLogger } from '../../support/capture-logger';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { FIN_START, seedListed } from '../../support/fin-bulk';
import {
  SCHEDULE,
  code,
  markMasterAndMarketFresh,
  queuedJobs,
  seedMember,
} from '../../support/ingestion';
import { createOwnHarness } from '../../support/ownership';

const { db, close } = createTestDb();
const clock = createFakeClock(FIN_START);
const MIN = 60_000;
const OWN: SchedulerConfig = { ...SCHEDULE, ownership: { refreshDays: 7 } };

beforeEach(async () => {
  clearRegisteredSecrets();
  clock.set(FIN_START);
  await truncateAll(db);
  await markMasterAndMarketFresh(db, clock.now());
  await seedListed(db, 5);
  await seedMember(db, { n: 1 });
});
afterAll(async () => close());

const runTick = (schedule: SchedulerConfig) =>
  tick({ db, clock, logger: createCapturedLogger().logger, schedule });
const ownJobs = () => queuedJobs(db, 'ownership.refresh');

describe('OWNERSHIP_ENABLED (schedule.ownership 유무)', () => {
  it('schedule.ownership 이 있으면 자동 등록한다', async () => {
    await runTick(OWN);
    expect(await ownJobs()).toHaveLength(1);
  });

  it('schedule.ownership 이 없으면(OWNERSHIP_ENABLED=false) 자동 등록하지 않는다', async () => {
    await runTick({ ...SCHEDULE });
    expect(await ownJobs()).toHaveLength(0);
  });

  it('자동 등록을 꺼도 수동 등록(관리자 라우트와 같은 경로)과 핸들러 등록은 그대로다', async () => {
    await runTick({ ...SCHEDULE });
    const manual = await enqueueJob(
      db,
      'ownership.refresh',
      { corpCode: code(1), reason: 'manual' },
      { now: clock.now() },
    );
    expect(manual.deduped).toBe(false);
    expect(await ownJobs()).toHaveLength(1);
    const h = createOwnHarness({ db });
    const handlers = createHandlers({ db, client: h.client });
    expect(handlers['ownership.refresh']).toBeTypeOf('function');
    expect(queuesForLane('dart', handlers)).toContain('ownership.refresh');
  });

  it('다른 기능(finBulk·finFull)과 독립이다: finFull 만 켜도 지분 작업은 등록되지 않고, 함께 켜면 큐별 dedupe 라 서로 막지 않는다', async () => {
    await runTick({ ...SCHEDULE, finFull: { years: 5, refreshDays: 7 } });
    expect(await ownJobs()).toHaveLength(0);
    expect((await queuedJobs(db, 'fin.fetch_full')).length).toBe(1);
    await runTick({
      ...OWN,
      finBulk: { years: 5, refreshDays: 7 },
      finFull: { years: 5, refreshDays: 7 },
    });
    expect(await ownJobs()).toHaveLength(1);
    expect((await queuedJobs(db, 'fin.fetch_full')).length).toBe(1);
  });
});

describe('halt·소프트 상한 게이트 (P4-2)', () => {
  it('halt 가 유효하면 등록하지 않고 해제(만료) 뒤 등록한다', async () => {
    await setDartHalt(db, {
      reason: 'rate_limited',
      until: new Date(clock.now().getTime() + 60 * MIN),
      dartStatus: '020',
      dartMessage: '',
      keyFingerprint: null,
      now: clock.now(),
    });
    await runTick(OWN);
    expect(await ownJobs()).toHaveLength(0);
    clock.advance(61 * MIN);
    await markMasterAndMarketFresh(db, clock.now());
    await runTick(OWN);
    expect(await ownJobs()).toHaveLength(1);
  });

  it('소프트 상한에 도달하면 등록하지 않는다 (다음 KST 날 등록은 resume.test.ts)', async () => {
    await db.execute(sql`
      INSERT INTO api_call_ledger (called_at, kst_date, endpoint, purpose, http_status, dart_status, duration_ms)
      SELECT ${clock.now()}, '2026-12-15', 'list.json', 'poll', 200, '000', 1 FROM generate_series(1, 3)`);
    await runTick({ ...OWN, softCap: 3 });
    expect(await ownJobs()).toHaveLength(0);
  });

  it('등록된 작업은 halt 가 걸려도 사라지지 않는다 (실행 시 보류로 기록, 해제 후 재개)', async () => {
    await runTick(OWN);
    await setDartHalt(db, {
      reason: 'maintenance',
      until: new Date(clock.now().getTime() + 60 * MIN),
      dartStatus: '800',
      dartMessage: '',
      keyFingerprint: null,
      now: clock.now(),
    });
    await runTick(OWN);
    expect(await ownJobs()).toHaveLength(1);
  });
});

describe('보류된 수동 요청은 OWNERSHIP_ENABLED=false 여도 같은 게이트로 이어진다 (P4-2)', () => {
  const REQ = '2026-12-15T02:00:00.000Z';
  const NO_AUTO: SchedulerConfig = { ...SCHEDULE }; // schedule.ownership 없음
  const markPending = () =>
    writeOwnershipRun(
      db,
      {
        corpCode: code(1),
        outcome: 'deferred',
        stopReason: 'maintenance',
        pendingManual: { set: REQ },
      },
      clock.now(),
    );

  it('기록이 있으면 자동 등록이 꺼져 있어도 같은 requestedAt 의 수동 작업을 등록하고, 기록이 없는 회사의 scheduled 작업은 등록하지 않는다', async () => {
    await seedMember(db, { n: 2 });
    await markPending();
    await runTick(NO_AUTO);
    const queued = await ownJobs();
    expect(queued).toHaveLength(1);
    expect(queued[0]!.payload).toEqual({ corpCode: code(1), reason: 'manual', requestedAt: REQ });
    await runTick(NO_AUTO);
    expect(await ownJobs()).toHaveLength(1); // dedupe
  });

  it('기록이 없으면 아무것도 등록하지 않는다 (자동 등록 꺼짐)', async () => {
    await runTick(NO_AUTO);
    expect(await ownJobs()).toHaveLength(0);
  });

  it('halt 가 유효한 동안은 등록하지 않고 해제(만료) 뒤 등록한다', async () => {
    await markPending();
    await setDartHalt(db, {
      reason: 'rate_limited',
      until: new Date(clock.now().getTime() + 60 * MIN),
      dartStatus: '020',
      dartMessage: '',
      keyFingerprint: null,
      now: clock.now(),
    });
    await runTick(NO_AUTO);
    expect(await ownJobs()).toHaveLength(0);
    clock.advance(61 * MIN);
    await markMasterAndMarketFresh(db, clock.now());
    await runTick(NO_AUTO);
    expect(await ownJobs()).toHaveLength(1);
  });

  it('소프트 상한에 도달한 동안은 등록하지 않는다', async () => {
    await markPending();
    await db.execute(sql`
      INSERT INTO api_call_ledger (called_at, kst_date, endpoint, purpose, http_status, dart_status, duration_ms)
      SELECT ${clock.now()}, '2026-12-15', 'list.json', 'poll', 200, '000', 1 FROM generate_series(1, 3)`);
    await runTick({ ...NO_AUTO, softCap: 3 });
    expect(await ownJobs()).toHaveLength(0);
  });

  it('자동 등록이 켜져 있어도 halt·상한 게이트는 같다 (기록이 있는 회사도 halt 중에는 등록하지 않음)', async () => {
    await markPending();
    await setDartHalt(db, {
      reason: 'maintenance',
      until: new Date(clock.now().getTime() + 60 * MIN),
      dartStatus: '800',
      dartMessage: '',
      keyFingerprint: null,
      now: clock.now(),
    });
    await runTick(OWN);
    expect(await ownJobs()).toHaveLength(0);
  });
});

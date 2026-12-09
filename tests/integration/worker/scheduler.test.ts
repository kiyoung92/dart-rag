// 스케줄러 tick (M2): 만료된 DART halt 정리(ADR-022), 시장 구분 일괄 갱신 등록 주기(MK3), 마스터 동기화 후 이어서 등록,
// 소프트 상한 시 백필·시장 갱신 보류(폴링 유지), 백필 재개 쿨다운
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { processNextJob, queuesForLane } from '@/core/jobs/runner';
import { enqueueJob } from '@/core/jobs/queues';
import { writeMarketSyncState } from '@/core/master/market-state';
import { clearRegisteredSecrets } from '@/core/shared/logger';
import { getDartHalt, setDartHalt } from '@/core/opendart/guard';
import { recordDartCall } from '@/core/opendart/ledger';
import { corpMasterSync } from '@/db/schema/master';
import { createHandlers } from '@/worker/handlers';
import {
  BACKFILL_RESUME_COOLDOWN_MS,
  MARKET_SYNC_RETRY_MS,
  backfillResumeCooldownMs,
  enqueueDueMarketSync,
  enqueueDueMasterSync,
  resumeStalledBackfills,
  tick,
} from '@/worker/scheduler';
import { createCapturedLogger } from '../../support/capture-logger';
import { createFakeClock } from '../../support/clock';
import { buildCorpCodeZip } from '../../support/corp-zip';
import { createTestDb, truncateAll } from '../../support/db';
import {
  SCHEDULE,
  code,
  queuedJobs,
  seedCorps,
  seedMember,
  markMasterAndMarketFresh,
} from '../../support/ingestion';

const { db, close } = createTestDb();
const clock = createFakeClock('2026-03-03T01:00:00.000Z');
const NOW = () => clock.now();
const DAY = 86_400_000;
const MIN = 60_000;
let captured = createCapturedLogger();
const deps = (withSchedule = true) => ({
  db,
  clock,
  logger: captured.logger,
  ...(withSchedule ? { schedule: SCHEDULE } : {}),
});

beforeEach(async () => {
  clearRegisteredSecrets();
  clock.set('2026-03-03T01:00:00.000Z');
  captured = createCapturedLogger();
  await truncateAll(db);
});
afterAll(async () => close());

const halt = (over: Partial<Parameters<typeof setDartHalt>[1]>) =>
  setDartHalt(db, {
    reason: 'rate_limited',
    until: new Date(NOW().getTime() - MIN),
    dartStatus: '020',
    dartMessage: 'x',
    keyFingerprint: null,
    now: new Date(NOW().getTime() - 60 * MIN),
    ...over,
  });
const sync = (finishedAt: Date, status: 'success' | 'failed' = 'success') =>
  db.insert(corpMasterSync).values({ startedAt: finishedAt, finishedAt, status });

async function insertBackfillJob(
  memberId: number,
  corpCode: string,
  status: 'succeeded' | 'failed' | 'dead',
  finishedAgoMs: number,
) {
  await db.execute(sql`
    INSERT INTO jobs (queue, payload, status, dedupe_key, run_after, max_attempts, created_at, updated_at, finished_at)
    VALUES ('backfill.company', ${JSON.stringify({ corpCode, memberId })}::jsonb, ${status},
            ${'backfill:' + memberId}, ${NOW()}, 3, ${NOW()}, ${NOW()},
            ${new Date(NOW().getTime() - finishedAgoMs)})
  `);
}

describe('tick: 만료된 DART halt 정리 (ADR-022)', () => {
  it('schedule 없이도(정리 전용 tick) 만료된 rate_limited halt 를 해제하고 로그를 남긴다', async () => {
    await halt({});
    await tick(deps(false));
    expect(await getDartHalt(db)).toBeNull();
    expect(captured.records.some((r) => r.msg === 'scheduler.dart_halt_cleared')).toBe(true);
  });

  it('만료된 maintenance halt 도 해제한다', async () => {
    await halt({ reason: 'maintenance', dartStatus: '800' });
    await tick(deps(false));
    expect(await getDartHalt(db)).toBeNull();
  });

  it('until 이 미래이거나(경계 포함 직전) config_error(until 없음)는 해제하지 않는다', async () => {
    await halt({ until: new Date(NOW().getTime() + 1) });
    await tick(deps(false));
    expect(await getDartHalt(db)).not.toBeNull();
    await halt({ reason: 'config_error', until: null, dartStatus: '010' });
    clock.advance(30 * DAY);
    await tick(deps(false));
    expect(await getDartHalt(db)).toMatchObject({ reason: 'config_error' });
  });

  it('until 과 now 가 같으면(<=) 해제한다', async () => {
    await halt({ until: NOW() });
    await tick(deps(false));
    expect(await getDartHalt(db)).toBeNull();
  });

  it('halt 가 해제된 같은 tick 에서 작업 등록이 재개된다', async () => {
    await seedCorps(db, 1);
    await seedMember(db, { n: 1, largeHoldingAlert: true });
    await markMasterAndMarketFresh(db, NOW());
    await halt({});
    await tick(deps());
    expect((await queuedJobs(db)).map((j) => j.queue)).toEqual(['poll.run']);
  });

  it('halt 가 유효하면 아무 작업도 등록하지 않는다', async () => {
    await seedCorps(db, 1);
    await seedMember(db, { n: 1, largeHoldingAlert: true, backfill: 'pending' });
    await halt({ until: new Date(NOW().getTime() + 3600_000) });
    await tick(deps());
    expect(await queuedJobs(db)).toHaveLength(0);
  });
});

describe('MK3: 시장 구분 갱신 등록 주기', () => {
  beforeEach(async () => {
    await seedCorps(db, 2);
  });

  it('마스터 동기화 성공 기록이 없으면 등록하지 않는다 (갱신할 대상 없음)', async () => {
    expect(await enqueueDueMarketSync(deps(), SCHEDULE, NOW())).toBeNull();
  });

  it('마스터는 있고 시장 갱신 기록이 없으면 등록한다 (reason=scheduled, dedupe 키 고정)', async () => {
    await sync(NOW());
    const id = await enqueueDueMarketSync(deps(), SCHEDULE, NOW());
    expect(id).not.toBeNull();
    expect(await queuedJobs(db, 'master.market_sync')).toMatchObject([
      { payload: { reason: 'scheduled' }, dedupe_key: 'master.market_sync' },
    ]);
  });

  it('마지막 성공이 MARKET_SYNC_INTERVAL_DAYS 이내면 등록하지 않고, 지나면 등록한다', async () => {
    await sync(NOW());
    const mk = (ago: number) =>
      writeMarketSyncState(
        db,
        {
          status: 'success',
          startedAt: new Date(NOW().getTime() - ago).toISOString(),
          finishedAt: new Date(NOW().getTime() - ago).toISOString(),
          updatedCount: 0,
          remainingUnknown: 0,
          error: null,
          lastSuccessAt: new Date(NOW().getTime() - ago).toISOString(),
        },
        NOW(),
      );
    await mk(6 * DAY + 23 * 3600_000);
    expect(await enqueueDueMarketSync(deps(), SCHEDULE, NOW())).toBeNull();
    await mk(7 * DAY + MIN);
    expect(await enqueueDueMarketSync(deps(), SCHEDULE, NOW())).not.toBeNull();
  });

  it('간격 설정(marketSyncIntervalDays)을 따른다', async () => {
    await sync(NOW());
    const ago = new Date(NOW().getTime() - 2 * DAY).toISOString();
    await writeMarketSyncState(
      db,
      {
        status: 'success',
        startedAt: ago,
        finishedAt: ago,
        updatedCount: 0,
        remainingUnknown: 0,
        error: null,
        lastSuccessAt: ago,
      },
      NOW(),
    );
    expect(
      await enqueueDueMarketSync(deps(), { ...SCHEDULE, marketSyncIntervalDays: 3 }, NOW()),
    ).toBeNull();
    expect(
      await enqueueDueMarketSync(deps(), { ...SCHEDULE, marketSyncIntervalDays: 1 }, NOW()),
    ).not.toBeNull();
  });

  it('최근 시도가 미완(partial/halted/failed)이면 30분 재시도 간격 후에 다시 등록한다', async () => {
    await sync(NOW());
    const started = new Date(NOW().getTime() - 10 * MIN).toISOString();
    await writeMarketSyncState(
      db,
      {
        status: 'partial',
        startedAt: started,
        finishedAt: started,
        updatedCount: 5,
        remainingUnknown: 3,
        error: 'soft_cap',
        lastSuccessAt: null,
      },
      NOW(),
    );
    expect(await enqueueDueMarketSync(deps(), SCHEDULE, NOW())).toBeNull();
    clock.advance(MARKET_SYNC_RETRY_MS);
    expect(await enqueueDueMarketSync(deps(), SCHEDULE, NOW())).not.toBeNull();
  });

  it('이미 대기 중이면 중복 등록하지 않는다 (dedupe)', async () => {
    await sync(NOW());
    expect(await enqueueDueMarketSync(deps(), SCHEDULE, NOW())).not.toBeNull();
    expect(await enqueueDueMarketSync(deps(), SCHEDULE, NOW())).toBeNull();
    expect(await queuedJobs(db, 'master.market_sync')).toHaveLength(1);
  });

  it('tick: 소프트 상한에 도달하면 시장 갱신·백필 등록은 보류하고 정기 폴링은 등록한다', async () => {
    await seedMember(db, { n: 1, largeHoldingAlert: true });
    await seedMember(db, { n: 2, backfill: 'pending' });
    await sync(NOW());
    await recordDartCall(db, {
      calledAt: NOW(),
      endpoint: 'list.json',
      purpose: 'poll',
      httpStatus: 200,
      dartStatus: '000',
      durationMs: 1,
      errorClass: null,
    });
    await tick({ ...deps(true), schedule: { ...SCHEDULE, softCap: 1 } });
    expect((await queuedJobs(db)).map((j) => j.queue)).toEqual(['poll.run']);
    // 상한이 풀리면(소프트 상한 크게) 시장 갱신과 백필이 등록된다
    await tick({ ...deps(true), schedule: { ...SCHEDULE, softCap: 10_000 } });
    expect((await queuedJobs(db)).map((j) => j.queue).sort()).toEqual([
      'backfill.company',
      'master.market_sync',
      'poll.run',
    ]);
  });
});

describe('마스터 동기화 → 시장 구분 갱신 연결', () => {
  const client = (rows: Parameters<typeof buildCorpCodeZip>[0]) =>
    ({ downloadCorpCode: async () => buildCorpCodeZip(rows) }) as never;
  const drainOnce = async (c: never) => {
    const handlers = createHandlers({ db, client: c });
    return processNextJob(
      { db, clock, logger: captured.logger, workerId: 'w', handlers },
      queuesForLane('dart', handlers),
    );
  };

  it('master.sync 가 성공하면 master.market_sync(reason=after_master_sync)를 이어서 등록한다', async () => {
    await enqueueJob(db, 'master.sync', { reason: 'manual' }, { now: NOW() });
    expect(
      await drainOnce(client([{ corpCode: code(1), corpName: 'A', stockCode: '000001' }])),
    ).toBe('processed');
    const jobs = await queuedJobs(db, 'master.market_sync');
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.payload).toEqual({ reason: 'after_master_sync' });
  });

  it('이미 market_sync 가 대기 중이면 중복 등록하지 않는다', async () => {
    await enqueueJob(db, 'master.market_sync', { reason: 'manual' }, { now: NOW() });
    await enqueueJob(db, 'master.sync', { reason: 'manual' }, { now: NOW() });
    await drainOnce(client([{ corpCode: code(1), corpName: 'A', stockCode: '000001' }]));
    expect(await queuedJobs(db, 'master.market_sync')).toHaveLength(1);
  });
});

describe('마스터 동기화 등록 주기와 백필 재개', () => {
  it('마스터 동기화: 기록이 없으면 reason=empty 로 등록, 최근 성공이면 등록하지 않는다', async () => {
    expect(await enqueueDueMasterSync(deps(), SCHEDULE, NOW())).not.toBeNull();
    expect((await queuedJobs(db, 'master.sync'))[0]!.payload).toEqual({ reason: 'empty' });
    await truncateAll(db);
    await sync(NOW());
    expect(await enqueueDueMasterSync(deps(), SCHEDULE, NOW())).toBeNull();
  });

  it('백필 재개: 정상 종료한 작업은 15분 쿨다운, 진행 중인 작업이 있거나 done 이면 등록하지 않는다', async () => {
    await seedCorps(db, 3);
    const running = await seedMember(db, { n: 1, largeHoldingAlert: true, backfill: 'running' });
    await seedMember(db, { n: 2, backfill: 'done' });
    await seedMember(db, { n: 3, backfill: 'paused_cap' });
    // 구성원 1: 5분 전에 끝난 정상(succeeded) 작업 → 쿨다운
    await insertBackfillJob(running, code(1), 'succeeded', 5 * MIN);
    expect(await resumeStalledBackfills(deps(), NOW())).toBe(1); // 구성원 3 만
    expect(
      (await queuedJobs(db, 'backfill.company')).map(
        (j) => (j.payload as { corpCode: string }).corpCode,
      ),
    ).toEqual([code(3)]);
    clock.advance(11 * MIN); // 구성원 1 의 마지막 작업이 16분 전
    expect(await resumeStalledBackfills(deps(), NOW())).toBe(1);
    expect(await resumeStalledBackfills(deps(), NOW())).toBe(0); // 중복 없음
  });
});

// B3: 연속 실패(failed/dead)한 백필은 재개 간격을 1시간 → 6시간 → 24시간으로 늘린다
describe('백필 재개 백오프 (B3)', () => {
  const HOUR = 60 * MIN;

  /** 작업 이력(오래된 것부터)을 만든 뒤 지금 재개 대상으로 등록되는지 본다 */
  async function resumes(history: Array<['succeeded' | 'failed' | 'dead', number]>) {
    await truncateAll(db);
    await seedCorps(db, 1);
    const id = await seedMember(db, { n: 1, largeHoldingAlert: true, backfill: 'running' });
    for (const [status, agoMs] of history) await insertBackfillJob(id, code(1), status, agoMs);
    return (await resumeStalledBackfills(deps(), NOW())) === 1;
  }

  it('backfillResumeCooldownMs: 0회 15분, 1회 1시간, 2회 6시간, 3회 이상 24시간', () => {
    expect(BACKFILL_RESUME_COOLDOWN_MS).toBe(15 * MIN);
    expect(backfillResumeCooldownMs(0)).toBe(15 * MIN);
    expect(backfillResumeCooldownMs(-1)).toBe(15 * MIN);
    expect(backfillResumeCooldownMs(1)).toBe(HOUR);
    expect(backfillResumeCooldownMs(2)).toBe(6 * HOUR);
    expect(backfillResumeCooldownMs(3)).toBe(24 * HOUR);
    expect(backfillResumeCooldownMs(50)).toBe(24 * HOUR);
  });

  it('실패 1회: 1시간이 지나야 다시 등록한다 (failed 와 dead 모두)', async () => {
    for (const status of ['failed', 'dead'] as const) {
      expect(await resumes([[status, 30 * MIN]]), `${status} 30분`).toBe(false);
      expect(await resumes([[status, 59 * MIN]]), `${status} 59분`).toBe(false);
      expect(await resumes([[status, HOUR + MIN]]), `${status} 61분`).toBe(true);
    }
  });

  it('연속 실패 2회: 6시간', async () => {
    expect(
      await resumes([
        ['failed', 30 * HOUR],
        ['dead', 5 * HOUR],
      ]),
    ).toBe(false);
    expect(
      await resumes([
        ['failed', 30 * HOUR],
        ['dead', 6 * HOUR + MIN],
      ]),
    ).toBe(true);
  });

  it('연속 실패 3회 이상: 24시간 (더 늘지 않는다)', async () => {
    const three: Array<['failed' | 'dead', number]> = [
      ['dead', 100 * HOUR],
      ['dead', 90 * HOUR],
      ['dead', 23 * HOUR],
    ];
    expect(await resumes(three)).toBe(false);
    expect(
      await resumes([
        ['dead', 100 * HOUR],
        ['dead', 90 * HOUR],
        ['dead', 24 * HOUR + MIN],
      ]),
    ).toBe(true);
    // 4회 연속이어도 24시간
    expect(
      await resumes([
        ['dead', 200 * HOUR],
        ['dead', 100 * HOUR],
        ['dead', 90 * HOUR],
        ['dead', 25 * HOUR],
      ]),
    ).toBe(true);
  });

  it('가장 최근 작업이 성공이면 과거 실패는 세지 않는다 (15분)', async () => {
    expect(
      await resumes([
        ['dead', 50 * HOUR],
        ['dead', 40 * HOUR],
        ['succeeded', 10 * MIN],
      ]),
    ).toBe(false);
    expect(
      await resumes([
        ['dead', 50 * HOUR],
        ['dead', 40 * HOUR],
        ['succeeded', 16 * MIN],
      ]),
    ).toBe(true);
  });

  it('성공 뒤 실패가 이어지면 그 연속 실패만 센다', async () => {
    // 오래전 실패 2회 → 성공 → 최근 실패 1회: 1회로 취급 (1시간)
    expect(
      await resumes([
        ['dead', 90 * HOUR],
        ['dead', 80 * HOUR],
        ['succeeded', 70 * HOUR],
        ['dead', 30 * MIN],
      ]),
    ).toBe(false);
    expect(
      await resumes([
        ['dead', 90 * HOUR],
        ['dead', 80 * HOUR],
        ['succeeded', 70 * HOUR],
        ['dead', 2 * HOUR],
      ]),
    ).toBe(true);
  });

  it('작업 이력이 없으면 바로 등록한다', async () => {
    expect(await resumes([])).toBe(true);
  });

  it('tick 에서도 같은 백오프가 적용된다 (실패 직후에는 backfill.company 를 등록하지 않는다)', async () => {
    await seedCorps(db, 1);
    const id = await seedMember(db, { n: 1, largeHoldingAlert: true, backfill: 'running' });
    await sync(NOW());
    await insertBackfillJob(id, code(1), 'dead', 20 * MIN);
    await tick(deps());
    expect(await queuedJobs(db, 'backfill.company')).toHaveLength(0);
    clock.advance(45 * MIN);
    await tick(deps());
    expect(await queuedJobs(db, 'backfill.company')).toHaveLength(1);
  });
});

// H19d (ADR-034): tick 이 윈도우가 끝난 요청 상한 버킷을 정리하고, 정리가 실패해도 작업 등록은 계속된다
describe('tick: 요청 상한 버킷 정리 (H19d)', () => {
  async function seedBucket(bucket: string, endOffsetMs: number) {
    const end = new Date(NOW().getTime() + endOffsetMs);
    await db.execute(sql`
      INSERT INTO rate_limit_bucket (bucket, window_start, window_end, count)
      VALUES (${bucket}, ${new Date(end.getTime() - 60_000).toISOString()}::timestamptz,
              ${end.toISOString()}::timestamptz, 3)`);
  }
  const buckets = async () =>
    (await db.execute(sql`SELECT bucket FROM rate_limit_bucket ORDER BY bucket`)).rows.map(
      (r) => (r as { bucket: string }).bucket,
    );

  it('만료된 버킷만 삭제하고(경계 window_end == now 포함) scheduler.purged_rate_limits 에 개수를 남긴다', async () => {
    await seedBucket('llm.connection_test:anthropic', -1);
    await seedBucket('llm.connection_test:openai', 0);
    await seedBucket('admin.mutation', 30_000);
    await tick(deps(false));
    expect(await buckets()).toEqual(['admin.mutation']);
    expect(captured.records.find((r) => r.msg === 'scheduler.purged_rate_limits')).toMatchObject({
      count: 2,
    });
  });

  it('정리할 것이 없으면 로그를 남기지 않는다', async () => {
    await seedBucket('admin.mutation', 30_000);
    await tick(deps(false));
    expect(await buckets()).toEqual(['admin.mutation']);
    expect(captured.records.some((r) => r.msg === 'scheduler.purged_rate_limits')).toBe(false);
    expect(captured.records.some((r) => r.msg === 'scheduler.rate_limit_purge_failed')).toBe(false);
  });

  it('정리가 실패해도(테이블 없음) 경고만 남기고 같은 tick 에서 폴링 등록은 계속된다', async () => {
    await seedCorps(db, 1);
    await seedMember(db, { n: 1, largeHoldingAlert: true });
    await markMasterAndMarketFresh(db, NOW());
    await db.execute(sql`ALTER TABLE rate_limit_bucket RENAME TO rate_limit_bucket_off`);
    try {
      await tick(deps());
    } finally {
      await db.execute(sql`ALTER TABLE rate_limit_bucket_off RENAME TO rate_limit_bucket`);
    }
    const failed = captured.records.find((r) => r.msg === 'scheduler.rate_limit_purge_failed');
    expect(failed).toMatchObject({ level: 'warn' });
    expect(captured.records.some((r) => r.msg === 'scheduler.tick_failed')).toBe(false);
    expect((await queuedJobs(db)).map((j) => j.queue)).toEqual(['poll.run']);
  });

  it('인증 정리와 halt 정리 사이의 순서를 해치지 않는다: 같은 tick 에서 halt 도 해제된다', async () => {
    await halt({});
    await seedBucket('admin.mutation', -1);
    await tick(deps(false));
    expect(await getDartHalt(db)).toBeNull();
    expect(await buckets()).toEqual([]);
  });
});

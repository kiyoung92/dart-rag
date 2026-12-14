// P3-M1 (P3-19, P3-3): 스케줄러의 fin.bulk_load 등록 — 마스터·상장사 선행 조건, 첫 적재·재개·갱신 규칙, 소프트 상한·halt 게이트,
// 활성 작업 최대 1건(dedupe, 수동 등록과도 공유), 우선순위 −10, FIN_BULK_ENABLED=false 이면 자동 등록 없음.
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { setDartHalt } from '@/core/opendart/guard';
import { claim } from '@/core/jobs/queue';
import { enqueueJob } from '@/core/jobs/queues';
import { clearRegisteredSecrets } from '@/core/shared/logger';
import { toKstDate } from '@/core/shared/kst';
import { finLoadPeriod } from '@/db/schema/financials';
import { apiCallLedger, jobs } from '@/db/schema/ops';
import { tick, type SchedulerConfig } from '@/worker/scheduler';
import { createCapturedLogger } from '../../support/capture-logger';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { FIN_START, markMasterSynced, seedListed } from '../../support/fin-bulk';
import { SCHEDULE, markMasterAndMarketFresh, queuedJobs } from '../../support/ingestion';

const { db, close } = createTestDb();
const clock = createFakeClock(FIN_START); // 2026-12-15 KST → L = 2025
const MIN = 60_000;
const DAY = 86_400_000;
const FIN_SCHEDULE: SchedulerConfig = { ...SCHEDULE, finBulk: { years: 5, refreshDays: 7 } };

beforeEach(async () => {
  clearRegisteredSecrets();
  clock.set(FIN_START);
  await truncateAll(db);
});
afterAll(async () => close());

async function runTick(schedule: SchedulerConfig = FIN_SCHEDULE) {
  await tick({ db, clock, logger: createCapturedLogger().logger, schedule });
}
const finJobs = () => queuedJobs(db, 'fin.bulk_load');

/** 5개 대상 기간 모두를 완료로 만든다 (last_completed_at 은 지정) */
async function seedPeriods(
  over: Partial<Record<number, Partial<typeof finLoadPeriod.$inferInsert>>> = {},
  completedAt = clock.now(),
) {
  for (const year of [2025, 2024, 2023, 2022, 2021]) {
    await db.insert(finLoadPeriod).values({
      bsnsYear: year,
      reprtCode: '11011',
      status: 'completed',
      passStartedAt: completedAt,
      lastAttemptAt: completedAt,
      lastCompletedAt: completedAt,
      updatedAt: completedAt,
      ...over[year],
    });
  }
}

describe('선행 조건', () => {
  it('마스터 동기화 성공 기록이 없으면 등록하지 않는다 (마스터 동기화가 먼저 등록된다)', async () => {
    await seedListed(db, 5);
    await runTick();
    expect(await finJobs()).toHaveLength(0);
    expect((await queuedJobs(db, 'master.sync')).length).toBe(1);
  });

  it('마스터는 성공했지만 상장사(stock_code)가 하나도 없으면 등록하지 않는다', async () => {
    await markMasterAndMarketFresh(db, clock.now());
    await runTick();
    expect(await finJobs()).toHaveLength(0);
    await seedListed(db, 3);
    await db.execute(sql`UPDATE corp SET stock_code = NULL`);
    await runTick();
    expect(await finJobs()).toHaveLength(0);
  });

  it('마스터와 상장사가 있고 적재 상태가 없으면 첫 적재를 등록한다 (reason scheduled, dart 레인 큐)', async () => {
    await markMasterAndMarketFresh(db, clock.now());
    await seedListed(db, 3);
    await runTick();
    const rows = await finJobs();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      queue: 'fin.bulk_load',
      status: 'queued',
      dedupe_key: 'fin.bulk_load',
      payload: { reason: 'scheduled' },
    });
  });

  it('우선순위는 −10 이라 정기 폴링(10)·원문(5)·백필(0)·보고서(−5)보다 뒤에 처리된다', async () => {
    await markMasterAndMarketFresh(db, clock.now());
    await seedListed(db, 3);
    await runTick();
    const [job] = await db
      .select()
      .from(jobs)
      .where(sql`queue = 'fin.bulk_load'`);
    expect(job!.priority).toBe(-10);
  });
});

describe('FIN_BULK_ENABLED=false (schedule.finBulk 없음)', () => {
  it('자동 등록을 하지 않지만 수동 등록(관리자 버튼과 같은 경로)은 그대로 된다', async () => {
    await markMasterAndMarketFresh(db, clock.now());
    await seedListed(db, 3);
    await runTick({ ...SCHEDULE }); // finBulk 없음
    expect(await finJobs()).toHaveLength(0);
    const manual = await enqueueJob(
      db,
      'fin.bulk_load',
      { reason: 'manual' },
      { now: clock.now() },
    );
    expect(manual.deduped).toBe(false);
    expect(await finJobs()).toHaveLength(1);
  });
});

describe('P3-19: 활성 작업은 최대 1건', () => {
  it('tick 을 여러 번 돌려도 한 건뿐이고, 수동 등록은 dedupe 되어 새 작업을 만들지 않는다', async () => {
    await markMasterAndMarketFresh(db, clock.now());
    await seedListed(db, 3);
    await runTick();
    await runTick();
    clock.advance(MIN);
    await runTick();
    expect(await finJobs()).toHaveLength(1);
    const manual = await enqueueJob(
      db,
      'fin.bulk_load',
      { reason: 'manual' },
      { now: clock.now() },
    );
    expect(manual.deduped).toBe(true);
    expect(manual.id).toBe(Number((await finJobs())[0]!.id)); // 새 작업이 아니라 이미 있는 작업을 가리킨다
    expect(await finJobs()).toHaveLength(1);
    expect(
      (
        await db
          .select()
          .from(jobs)
          .where(sql`queue = 'fin.bulk_load'`)
      ).length,
    ).toBe(1);
  });

  it('수동 등록이 먼저여도 스케줄러는 두 번째 작업을 만들지 않는다', async () => {
    await markMasterAndMarketFresh(db, clock.now());
    await seedListed(db, 3);
    await enqueueJob(db, 'fin.bulk_load', { reason: 'manual' }, { now: clock.now() });
    await runTick();
    const rows = await finJobs();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.payload).toEqual({ reason: 'manual' });
  });

  it('실행 중에도 두 번째 작업을 만들지 않는다', async () => {
    await markMasterAndMarketFresh(db, clock.now());
    await seedListed(db, 3);
    await runTick();
    const [claimed] = await claim(db, {
      queues: ['fin.bulk_load'],
      workerId: 'w',
      now: clock.now(),
      leaseMs: 10 * MIN,
      limit: 1,
    });
    expect(claimed!.status).toBe('running');
    await runTick();
    expect(await finJobs()).toHaveLength(1);
  });

  it('작업이 끝난 뒤에는 (할 일이 남아 있으면) 다시 등록할 수 있다', async () => {
    await markMasterAndMarketFresh(db, clock.now());
    await seedListed(db, 3);
    await runTick();
    await db.execute(sql`UPDATE jobs SET status = 'succeeded' WHERE queue = 'fin.bulk_load'`);
    await runTick(); // 적재 상태가 없어 아직 첫 적재 대상이 남아 있다
    expect(
      (
        await db
          .select()
          .from(jobs)
          .where(sql`queue = 'fin.bulk_load'`)
      ).length,
    ).toBe(2);
    expect(await finJobs()).toHaveLength(1);
  });
});

describe('등록 규칙 (재개·갱신)', () => {
  beforeEach(async () => {
    await markMasterAndMarketFresh(db, clock.now());
    await seedListed(db, 3);
  });

  it('모든 기간이 완료되고 갱신 주기(7일) 안이면 등록하지 않는다', async () => {
    await seedPeriods();
    await runTick();
    expect(await finJobs()).toHaveLength(0);
  });

  it('최근 2개 연도가 완료 후 7일이 지나면 갱신으로 등록한다', async () => {
    await seedPeriods({}, new Date(clock.now().getTime() - 7 * DAY));
    await runTick();
    expect(await finJobs()).toHaveLength(1);
  });

  it('오래된 연도(L−2 이하)만 오래돼도 갱신 대상이 아니라 등록하지 않는다', async () => {
    await seedPeriods();
    for (const y of [2023, 2022, 2021]) {
      await db.execute(
        sql`UPDATE fin_load_period SET last_completed_at = ${new Date(clock.now().getTime() - 30 * DAY)} WHERE bsns_year = ${y}`,
      );
    }
    await runTick();
    expect(await finJobs()).toHaveLength(0);
  });

  it('오래된 연도(L−2)에 실패 배치가 남아 있으면 완료 후 7일이 지난 뒤 실패 재실행으로 등록한다 (CR-F2)', async () => {
    const day = (n: number) => new Date(clock.now().getTime() - n * DAY);
    // 6일 전 완료: 아직 주기 안
    await seedPeriods({ 2023: { batchesFailed: 2, lastCompletedAt: day(6) } });
    await runTick();
    expect(await finJobs()).toHaveLength(0);
    // 7일 전 완료: 주기 경과
    await db.execute(
      sql`UPDATE fin_load_period SET last_completed_at = ${day(7)} WHERE bsns_year = 2023`,
    );
    await runTick();
    const rows = await finJobs();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ queue: 'fin.bulk_load', payload: { reason: 'scheduled' } });
  });

  it('실패 배치가 없는 오래된 연도는 몇 달이 지나도 등록하지 않는다 (batches_failed = 0)', async () => {
    await seedPeriods({
      2023: { batchesFailed: 0, lastCompletedAt: new Date(clock.now().getTime() - 90 * DAY) },
    });
    await runTick();
    expect(await finJobs()).toHaveLength(0);
  });

  it('미완료(paused) 기간은 마지막 시도 후 30분이 지나야 다시 등록한다', async () => {
    await seedPeriods({
      2025: { status: 'paused', stopReason: 'soft_cap', lastAttemptAt: clock.now() },
    });
    await runTick();
    expect(await finJobs()).toHaveLength(0);
    clock.advance(29 * MIN);
    await runTick();
    expect(await finJobs()).toHaveLength(0);
    clock.advance(MIN);
    await runTick();
    expect(await finJobs()).toHaveLength(1);
  });
});

describe('P3-3: 소프트 상한·halt 게이트와 자동 재개', () => {
  beforeEach(async () => {
    await markMasterAndMarketFresh(db, clock.now());
    await seedListed(db, 3);
  });

  async function addLedger(n: number) {
    const now = clock.now();
    await db.insert(apiCallLedger).values(
      Array.from({ length: n }, () => ({
        calledAt: now,
        kstDate: toKstDate(now),
        endpoint: 'list.json',
        purpose: 'poll' as const,
        httpStatus: 200,
        dartStatus: '000',
        durationMs: 1,
      })),
    );
  }

  it('그날 소프트 상한에 도달하면 등록하지 않고, 다음 KST 날짜에 자동으로 등록한다', async () => {
    await addLedger(3);
    const capped: SchedulerConfig = { ...FIN_SCHEDULE, softCap: 3 };
    await runTick(capped);
    expect(await finJobs()).toHaveLength(0);
    clock.set('2026-12-15T14:59:00.000Z'); // 23:59 KST: 아직 같은 날
    await runTick(capped);
    expect(await finJobs()).toHaveLength(0);
    clock.set('2026-12-15T15:00:00.000Z'); // 00:00 KST: 다음 날
    await markMasterAndMarketFresh(db, clock.now());
    await runTick(capped);
    expect(await finJobs()).toHaveLength(1);
  });

  it('halt 가 유효하면 등록하지 않고, 만료되면 자동으로 등록한다', async () => {
    await setDartHalt(db, {
      reason: 'rate_limited',
      until: new Date(clock.now().getTime() + 60 * MIN),
      dartStatus: '020',
      dartMessage: '',
      keyFingerprint: null,
      now: clock.now(),
    });
    await runTick();
    expect(await finJobs()).toHaveLength(0);
    clock.advance(61 * MIN);
    await markMasterAndMarketFresh(db, clock.now());
    await runTick();
    expect(await finJobs()).toHaveLength(1);
  });
});

describe('마스터 보조 헬퍼', () => {
  it('markMasterSynced 만으로도 마스터 성공 조건이 충족된다 (시장 구분 동기화와 무관)', async () => {
    await markMasterSynced(db, clock.now());
    await seedListed(db, 2);
    await runTick();
    expect(await finJobs()).toHaveLength(1);
  });
});

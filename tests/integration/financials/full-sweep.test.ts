// P3-M3 (D7): 스케줄러 스윕 enqueueDueFinFullFetches — 관심 회사(활성, 상장사)만, 회사당 활성 작업 최대 1건(dedupe),
// 첫 조회·주간 갱신(최근 2개 연도)·실패 쿨다운 규칙, 관심 회사에서 뺀 회사 제외, 마스터 선행 조건,
// 소프트 상한·halt 게이트, FIN_FULL_ENABLED=false(schedule.finFull 없음)이면 자동 등록 없음(수동은 그대로).
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { claim } from '@/core/jobs/queue';
import { enqueueJob } from '@/core/jobs/queues';
import { setDartHalt } from '@/core/opendart/guard';
import { clearRegisteredSecrets } from '@/core/shared/logger';
import { toKstDate } from '@/core/shared/kst';
import { apiCallLedger, jobs } from '@/db/schema/ops';
import { enqueueDueFinFullFetches, tick, type SchedulerConfig } from '@/worker/scheduler';
import { createCapturedLogger } from '../../support/capture-logger';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { FIN_START, markMasterSynced, seedListed } from '../../support/fin-bulk';
import { seedSnapshot } from '../../support/fin-full';
import {
  SCHEDULE,
  code,
  markMasterAndMarketFresh,
  queuedJobs,
  seedMember,
} from '../../support/ingestion';

const { db, close } = createTestDb();
const clock = createFakeClock(FIN_START); // 2026-12-15 KST → L = 2025
const MIN = 60_000;
const DAY = 86_400_000;
const CFG = { years: 5, refreshDays: 7 };
const FULL_SCHEDULE: SchedulerConfig = { ...SCHEDULE, finFull: CFG };

beforeEach(async () => {
  clearRegisteredSecrets();
  clock.set(FIN_START);
  await truncateAll(db);
});
afterAll(async () => close());

async function runTick(schedule: SchedulerConfig = FULL_SCHEDULE) {
  await tick({ db, clock, logger: createCapturedLogger().logger, schedule });
}
const fullJobs = () => queuedJobs(db, 'fin.fetch_full');
const corpsOf = async () =>
  (await fullJobs()).map((j) => (j.payload as { corpCode: string }).corpCode).sort();

/** 회사 n 의 대상 10개 항목을 모두 최근 성공(no_data)으로 채운다 (fetchedAt/attemptedAt 은 at) */
async function seedAllFresh(n: number, at = clock.now(), over: { years?: number[] } = {}) {
  for (const year of over.years ?? [2025, 2024, 2023, 2022, 2021]) {
    for (const fs of ['CFS', 'OFS'] as const) {
      await seedSnapshot(
        db,
        {
          corp: code(n),
          year,
          fs,
          status: 'no_data',
          rceptNo: null,
          currency: null,
          fetchedAt: at,
          attemptedAt: at,
        },
        at,
      );
    }
  }
}

describe('선행 조건과 대상 회사', () => {
  it('마스터 동기화 성공 기록이 없으면 등록하지 않는다', async () => {
    await seedListed(db, 3);
    await seedMember(db, { n: 1 });
    expect(
      await enqueueDueFinFullFetches(
        { db, clock, logger: createCapturedLogger().logger },
        CFG,
        clock.now(),
      ),
    ).toBe(0);
    expect(await fullJobs()).toHaveLength(0);
  });

  it('관심 회사가 없으면 등록하지 않는다 (개발 DB 처럼 workspace_member 가 비어 있는 경우)', async () => {
    await markMasterAndMarketFresh(db, clock.now());
    await seedListed(db, 5);
    await runTick();
    expect(await fullJobs()).toHaveLength(0);
  });

  it('활성 관심 회사만 등록한다: 관심 회사가 아닌 회사·제외한 회사(effective_to)·비상장 회사는 대상이 아니다', async () => {
    await markMasterAndMarketFresh(db, clock.now());
    await seedListed(db, 5);
    await db.execute(sql`UPDATE corp SET stock_code = NULL WHERE corp_code = ${code(4)}`);
    await seedMember(db, { n: 1 });
    await seedMember(db, { n: 2 });
    await seedMember(db, { n: 3, to: '2026-06-01T00:00:00Z' }); // 제외한 회사
    await seedMember(db, { n: 4 }); // 비상장
    // 5 는 관심 회사가 아니다
    await runTick();
    expect(await corpsOf()).toEqual([code(1), code(2)]);
  });

  it('등록된 작업: 큐 fin.fetch_full, payload {corpCode, reason scheduled}, dedupe fin.fetch_full:<corp>, 우선순위 −10', async () => {
    await markMasterAndMarketFresh(db, clock.now());
    await seedListed(db, 2);
    await seedMember(db, { n: 1 });
    await runTick();
    const rows = await fullJobs();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      queue: 'fin.fetch_full',
      status: 'queued',
      dedupe_key: `fin.fetch_full:${code(1)}`,
      payload: { corpCode: code(1), reason: 'scheduled' },
    });
    const [job] = await db
      .select()
      .from(jobs)
      .where(sql`queue = 'fin.fetch_full'`);
    expect(job!.priority).toBe(-10);
  });

  it('새로 추가한 관심 회사는 다음 tick 에 등록되고, 제외하면 더는 등록하지 않는다 (저장된 값은 그대로)', async () => {
    await markMasterAndMarketFresh(db, clock.now());
    await seedListed(db, 3);
    await seedMember(db, { n: 1 });
    await runTick();
    expect(await corpsOf()).toEqual([code(1)]);

    clock.advance(30_000);
    const id2 = await seedMember(db, { n: 2 });
    await runTick();
    expect(await corpsOf()).toEqual([code(1), code(2)]);

    // 1 번 작업을 끝내고 회사 2 를 제외한다 → 완료된 회사 1 만 남고 2 는 새 작업이 없다
    await db.execute(sql`UPDATE jobs SET status = 'succeeded'`);
    await db.execute(
      sql`UPDATE workspace_member SET effective_to = ${clock.now()} WHERE id = ${id2}`,
    );
    await seedSnapshot(db, {
      corp: code(2),
      year: 2025,
      status: 'no_data',
      rceptNo: null,
      currency: null,
    });
    clock.advance(MIN);
    await runTick();
    expect(await corpsOf()).toEqual([code(1)]);
    // 제외한 회사의 저장된 스냅숏은 지워지지 않는다
    const kept = await db.execute(
      sql`SELECT count(*)::int AS n FROM fin_full_statement WHERE corp_code = ${code(2)}`,
    );
    expect((kept.rows[0] as { n: number }).n).toBe(1);
  });
});

describe('회사당 활성 작업 최대 1건 (dedupe)', () => {
  beforeEach(async () => {
    await markMasterAndMarketFresh(db, clock.now());
    await seedListed(db, 3);
    await seedMember(db, { n: 1 });
    await seedMember(db, { n: 2 });
  });

  it('tick 을 여러 번 돌려도 회사마다 한 건뿐이다', async () => {
    await runTick();
    await runTick();
    clock.advance(MIN);
    await runTick();
    expect(await corpsOf()).toEqual([code(1), code(2)]);
    expect(
      (
        await db
          .select()
          .from(jobs)
          .where(sql`queue = 'fin.fetch_full'`)
      ).length,
    ).toBe(2);
  });

  it('관리자 수동 등록이 먼저여도 스케줄러는 같은 회사의 두 번째 작업을 만들지 않고, 다른 회사는 등록한다', async () => {
    await enqueueJob(
      db,
      'fin.fetch_full',
      { corpCode: code(1), reason: 'manual' },
      { now: clock.now() },
    );
    await runTick();
    const rows = await fullJobs();
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.dedupe_key === `fin.fetch_full:${code(1)}`)!.payload).toEqual({
      corpCode: code(1),
      reason: 'manual',
    });
  });

  it('실행 중에도 같은 회사의 두 번째 작업을 만들지 않는다', async () => {
    await runTick();
    const [claimed] = await claim(db, {
      queues: ['fin.fetch_full'],
      workerId: 'w',
      now: clock.now(),
      leaseMs: 10 * MIN,
      limit: 1,
    });
    expect(claimed!.status).toBe('running');
    await runTick();
    expect((await fullJobs()).length).toBe(2);
  });

  it('작업이 끝난 뒤 할 일이 남아 있으면 다시 등록한다', async () => {
    await runTick();
    await db.execute(
      sql`UPDATE jobs SET status = 'succeeded', finished_at = ${clock.now()} WHERE queue = 'fin.fetch_full'`,
    );
    await runTick(); // 스냅숏이 아직 없어 첫 조회 대상이 남아 있다
    expect(
      (
        await db
          .select()
          .from(jobs)
          .where(sql`queue = 'fin.fetch_full'`)
      ).length,
    ).toBe(4);
    expect(await fullJobs()).toHaveLength(2);
  });

  it('최근 15분 안에 실패(failed/dead)로 끝난 작업이 있으면 그 회사는 쉬었다가 15분 뒤 다시 등록한다 (DB 오류 반복 방지)', async () => {
    await runTick();
    await db.execute(
      sql`UPDATE jobs SET status = 'dead', finished_at = ${clock.now()} WHERE dedupe_key = ${`fin.fetch_full:${code(1)}`}`,
    );
    clock.advance(14 * MIN);
    await runTick();
    expect(await corpsOf()).toEqual([code(2)]);
    clock.advance(1 * MIN + 1);
    await runTick();
    expect(await corpsOf()).toEqual([code(1), code(2)]);
  });
});

describe('등록 규칙 (첫 조회·갱신·실패 쿨다운)', () => {
  beforeEach(async () => {
    await markMasterAndMarketFresh(db, clock.now());
    await seedListed(db, 3);
    await seedMember(db, { n: 1 });
  });

  it('모든 항목이 최근에 성공했으면 등록하지 않는다', async () => {
    await seedAllFresh(1);
    await runTick();
    expect(await fullJobs()).toHaveLength(0);
  });

  it('일부 항목만 비어 있어도(첫 조회 대상) 등록한다', async () => {
    await seedAllFresh(1);
    await db.execute(sql`DELETE FROM fin_full_statement WHERE bsns_year = 2022 AND fs_div = 'OFS'`);
    await runTick();
    expect(await fullJobs()).toHaveLength(1);
  });

  it('최근 2개 연도(L, L−1)는 마지막 성공 후 7일이 지나면 갱신으로 등록한다 (6일 23시간은 등록하지 않는다)', async () => {
    await seedAllFresh(1, new Date(clock.now().getTime() - 7 * DAY + MIN));
    await runTick();
    expect(await fullJobs()).toHaveLength(0);
    clock.advance(MIN);
    await runTick();
    expect(await fullJobs()).toHaveLength(1);
  });

  it('오래된 연도(L−2 이하)만 오래돼도 등록하지 않는다 (정정은 최근 2개 연도에 들어온다)', async () => {
    await seedAllFresh(1);
    await db.execute(
      sql`UPDATE fin_full_statement SET fetched_at = ${new Date(clock.now().getTime() - 90 * DAY)}, attempted_at = ${new Date(clock.now().getTime() - 90 * DAY)} WHERE bsns_year <= 2023`,
    );
    await runTick();
    expect(await fullJobs()).toHaveLength(0);
  });

  it.each([
    [1, 15 * MIN],
    [2, 60 * MIN],
    [3, 6 * 60 * MIN],
    [4, 24 * 60 * MIN],
  ])(
    '연속 실패 %i회 항목은 마지막 시도 후 쿨다운(%i ms) 전에는 등록하지 않고 지나면 등록한다',
    async (n, ms) => {
      await seedAllFresh(1);
      await db.execute(
        sql`UPDATE fin_full_statement SET consecutive_failures = ${n}, attempted_at = ${new Date(clock.now().getTime() - ms + 1)} WHERE bsns_year = 2023 AND fs_div = 'CFS'`,
      );
      await runTick();
      expect(await fullJobs()).toHaveLength(0);
      clock.advance(2);
      await runTick();
      expect(await fullJobs()).toHaveLength(1);
    },
  );

  it('작업 payload 에 requestedAt 이 없다 (scheduled)', async () => {
    await runTick();
    expect((await fullJobs())[0]!.payload).toEqual({ corpCode: code(1), reason: 'scheduled' });
  });
});

describe('소프트 상한·halt 게이트와 자동 재개', () => {
  beforeEach(async () => {
    await markMasterAndMarketFresh(db, clock.now());
    await seedListed(db, 3);
    await seedMember(db, { n: 1 });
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
    const capped: SchedulerConfig = { ...FULL_SCHEDULE, softCap: 3 };
    await runTick(capped);
    expect(await fullJobs()).toHaveLength(0);
    clock.set('2026-12-15T14:59:00.000Z'); // 23:59 KST: 아직 같은 날
    await runTick(capped);
    expect(await fullJobs()).toHaveLength(0);
    clock.set('2026-12-15T15:00:00.000Z'); // 00:00 KST: 다음 날
    await markMasterAndMarketFresh(db, clock.now());
    await runTick(capped);
    expect(await fullJobs()).toHaveLength(1);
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
    expect(await fullJobs()).toHaveLength(0);
    clock.advance(61 * MIN);
    await markMasterAndMarketFresh(db, clock.now());
    await runTick();
    expect(await fullJobs()).toHaveLength(1);
  });
});

describe('FIN_FULL_ENABLED=false (schedule.finFull 없음)', () => {
  it('자동 등록을 하지 않지만 수동 등록(관리자 버튼과 같은 경로)은 관심 회사가 아니어도 그대로 된다', async () => {
    await markMasterAndMarketFresh(db, clock.now());
    await seedListed(db, 3);
    await seedMember(db, { n: 1 });
    await runTick({ ...SCHEDULE }); // finFull 없음
    expect(await fullJobs()).toHaveLength(0);
    const manual = await enqueueJob(
      db,
      'fin.fetch_full',
      { corpCode: code(3), reason: 'manual' },
      { now: clock.now() },
    );
    expect(manual.deduped).toBe(false);
    expect(await fullJobs()).toHaveLength(1);
  });

  it('주요계정 일괄 적재(finBulk)와 독립이다: finBulk 만 켜도 전체 재무제표 작업은 등록되지 않는다', async () => {
    await markMasterAndMarketFresh(db, clock.now());
    await seedListed(db, 3);
    await seedMember(db, { n: 1 });
    await runTick({ ...SCHEDULE, finBulk: { years: 5, refreshDays: 7 } });
    expect(await fullJobs()).toHaveLength(0);
    expect((await queuedJobs(db, 'fin.bulk_load')).length).toBe(1);
  });

  it('두 기능을 모두 켜면 서로의 dedupe 에 영향을 주지 않는다 (큐별 dedupe)', async () => {
    await markMasterAndMarketFresh(db, clock.now());
    await seedListed(db, 3);
    await seedMember(db, { n: 1 });
    await runTick({ ...SCHEDULE, finBulk: { years: 5, refreshDays: 7 }, finFull: CFG });
    expect((await queuedJobs(db, 'fin.bulk_load')).length).toBe(1);
    expect(await fullJobs()).toHaveLength(1);
  });
});

describe('보조 헬퍼', () => {
  it('markMasterSynced 만으로도 마스터 성공 조건이 충족된다 (시장 구분 동기화와 무관)', async () => {
    await markMasterSynced(db, clock.now());
    await seedListed(db, 2);
    await seedMember(db, { n: 1 });
    await runTick();
    expect(await fullJobs()).toHaveLength(1);
  });

  it('관심 회사 11곳(최대)이어도 한 번의 tick 으로 11건을 등록한다 (회사당 최대 10호출, 첫 조회 합계 ≤ 110)', async () => {
    await markMasterAndMarketFresh(db, clock.now());
    await seedListed(db, 12);
    for (let n = 1; n <= 11; n++) await seedMember(db, { n });
    await runTick();
    expect(await fullJobs()).toHaveLength(11);
  });
});

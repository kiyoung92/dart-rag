// M6-3 / T1 (ADR-049): 즉시 폴링(run-now)과 정기 슬롯의 상호작용
// - 수동 실행은 슬롯 중복 검사를 받지 않고 duePollSlot 집계에도 들어가지 않는다 → 정기 슬롯은 그 뒤에도 실행된다
// - 수동 폴링이 대기/실행 중일 때 슬롯이 도래하면 같은 dedupe 키('poll')라 등록되지 않고, 끝난 뒤 다음 tick 에서 등록된다 (지연, 유실 아님)
// - 정기 폴링이 대기 중일 때 run-now 는 409(already_running)
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { duePollSlot, pollSlotStart } from '@/core/ingestion/schedule';
import { runPoll } from '@/core/ingestion/poll';
import { enqueueJob } from '@/core/jobs/queues';
import { pollRun } from '@/db/schema/filings';
import { jobs } from '@/db/schema/ops';
import { enqueueManualPoll } from '@/server/system';
import { enqueueDuePoll } from '@/worker/scheduler';
import { createTestDb, truncateAll } from '../../support/db';
import { SCHEDULE, createIngestHarness, seedCorps, seedMember } from '../../support/ingestion';

const { db, close } = createTestDb();
const POLL = { lookbackDays: 7, pageCount: 100 };
const T = '2026-03-03T01:02:00.000Z'; // 화 10:02 KST (피크, 슬롯 10:00)
const SLOT = new Date('2026-03-03T01:00:00.000Z');

beforeEach(async () => {
  await truncateAll(db);
  await seedCorps(db, 1);
  await seedMember(db, { n: 1 });
});
afterAll(async () => close());

const pollJobs = () => db.select().from(jobs).where(eq(jobs.queue, 'poll.run')).orderBy(jobs.id);

function deps(h: ReturnType<typeof createIngestHarness>) {
  return { db, clock: h.clock, logger: h.captured.logger };
}

const run = (h: ReturnType<typeof createIngestHarness>, input: Parameters<typeof runPoll>[2]) =>
  runPoll({ db, client: h.client, clock: h.clock, logger: h.captured.logger }, POLL, input);

describe('T1: 수동 실행은 정기 슬롯을 소비하지 않는다', () => {
  it('수동 폴링을 실행해 poll_run(manual)이 생겨도 같은 슬롯의 정기 폴링이 여전히 도래해 있다', async () => {
    const h = createIngestHarness({ db, start: T });
    expect((await run(h, { kind: 'manual' })).status).toBe('success');
    const runs = await db.select().from(pollRun);
    expect(runs.map((r) => r.kind)).toEqual(['manual']);
    expect(runs[0]!.slotStart).toBeNull();
    // duePollSlot 은 정기 실행(kind scheduled)만 센다
    expect(await duePollSlot(db, h.clock.now(), SCHEDULE.poll)).toEqual(SLOT);
    // 스케줄러 tick 이 정기 슬롯을 등록한다
    const id = await enqueueDuePoll(deps(h), SCHEDULE, h.clock.now());
    expect(id).not.toBeNull();
    expect((await pollJobs()).map((j) => j.payload)).toEqual([
      { kind: 'scheduled', slotStart: SLOT.toISOString() },
    ]);
  });

  it('정기 슬롯을 실행한 뒤에는 도래하지 않고, 수동 폴링을 더 해도 달라지지 않는다 (슬롯당 정기 1회)', async () => {
    const h = createIngestHarness({ db, start: T });
    expect((await run(h, { kind: 'scheduled', slotStart: SLOT })).status).toBe('success');
    expect(await duePollSlot(db, h.clock.now(), SCHEDULE.poll)).toBeNull();
    await run(h, { kind: 'manual' });
    expect(await duePollSlot(db, h.clock.now(), SCHEDULE.poll)).toBeNull();
    expect(await db.select().from(pollRun)).toHaveLength(2);
  });

  it('슬롯 계산은 수동 실행 시각과 무관하다 (pollSlotStart 불변)', () => {
    expect(pollSlotStart(new Date(T), SCHEDULE.poll)).toEqual(SLOT);
  });
});

describe('T1: 같은 dedupe 키로 동시에 둘이 쌓이지 않는다', () => {
  it('수동 폴링이 대기 중이면 슬롯이 도래해도 정기 폴링을 등록하지 않는다 (null)', async () => {
    const h = createIngestHarness({ db, start: T });
    const manual = await enqueueManualPoll(db, h.clock.now(), 'admin');
    expect(manual).toEqual({ jobId: expect.any(Number) });
    expect(await enqueueDuePoll(deps(h), SCHEDULE, h.clock.now())).toBeNull();
    expect(await pollJobs()).toHaveLength(1);
  });

  it('수동 폴링이 끝난 뒤 다음 tick 에서 같은 슬롯의 정기 폴링이 등록된다 (슬롯 지연, 유실 없음)', async () => {
    const h = createIngestHarness({ db, start: T });
    await enqueueManualPoll(db, h.clock.now(), 'admin');
    expect(await enqueueDuePoll(deps(h), SCHEDULE, h.clock.now())).toBeNull();
    // 워커가 수동 작업을 마친 상태
    await db.update(jobs).set({ status: 'succeeded', finishedAt: h.clock.now() });
    h.clock.advance(30_000); // 다음 tick (아직 같은 슬롯 10:00~10:10)
    const id = await enqueueDuePoll(deps(h), SCHEDULE, h.clock.now());
    expect(id).not.toBeNull();
    const rows = await pollJobs();
    expect(rows.filter((r) => r.status === 'queued').map((r) => r.payload)).toEqual([
      { kind: 'scheduled', slotStart: SLOT.toISOString() },
    ]);
  });

  it('정기 폴링이 대기 중이면 run-now 는 already_running (작업 추가·감사 없음)', async () => {
    const h = createIngestHarness({ db, start: T });
    await enqueueDuePoll(deps(h), SCHEDULE, h.clock.now());
    expect(await enqueueManualPoll(db, h.clock.now(), 'admin')).toBe('already_running');
    expect(await pollJobs()).toHaveLength(1);
  });

  it('정기 폴링이 실행 중(running)이어도 run-now 는 already_running', async () => {
    const h = createIngestHarness({ db, start: T });
    await enqueueJob(
      db,
      'poll.run',
      { kind: 'scheduled', slotStart: SLOT.toISOString() },
      { now: h.clock.now() },
    );
    await db.update(jobs).set({
      status: 'running',
      lockedBy: 'w',
      lockedUntil: new Date(h.clock.now().getTime() + 60_000),
    });
    expect(await enqueueManualPoll(db, h.clock.now(), 'admin')).toBe('already_running');
  });

  it('수동 폴링 후 정기 폴링이 끝나면 다시 수동 폴링을 등록할 수 있다', async () => {
    const h = createIngestHarness({ db, start: T });
    const first = await enqueueManualPoll(db, h.clock.now(), 'admin');
    await db.update(jobs).set({ status: 'succeeded', finishedAt: h.clock.now() });
    const second = await enqueueManualPoll(db, h.clock.now(), 'admin');
    expect(second).toEqual({ jobId: expect.any(Number) });
    expect(second).not.toEqual(first);
  });
});

// P3-M1 (P3-3): 중단과 자동 재개 — 소프트 상한, 020 halt, 정기 폴링 양보(YIELD_JOB), DB 오류.
// 중단 후 새 HTTP 호출이 없고(가드 거부는 원장 기록 없음), 스케줄러가 해제 뒤에 다시 등록하며,
// 재개는 커서 다음부터 이어서 한다 (끝낸 배치의 corp_code 목록을 다시 요청하지 않는다).
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runFinBulkLoad, type FinBulkConfig } from '@/core/financials/bulk-load';
import { getJob } from '@/core/jobs/queue';
import { enqueueJob } from '@/core/jobs/queues';
import { processNextJob } from '@/core/jobs/runner';
import { getDartHalt } from '@/core/opendart/guard';
import { jobs } from '@/db/schema/ops';
import { createHandlers } from '@/worker/handlers';
import { tick, type SchedulerConfig } from '@/worker/scheduler';
import { ledgerRows, statusJson } from '../../support/dart-client';
import { createTestDb, truncateAll } from '../../support/db';
import {
  createFinHarness,
  finPeriods,
  finRows,
  seedListed,
  type FinHarness,
} from '../../support/fin-bulk';
import { SCHEDULE, code, markMasterAndMarketFresh, queuedJobs } from '../../support/ingestion';

const { db, close } = createTestDb({ max: 12 });
const MIN = 60_000;
const FIN_SCHEDULE: SchedulerConfig = { ...SCHEDULE, finBulk: { years: 1, refreshDays: 7 } };

beforeEach(async () => {
  await truncateAll(db);
});
afterAll(async () => close());

const run = (
  h: FinHarness,
  cfg: Partial<FinBulkConfig> = {},
  extra: { signal?: AbortSignal } = {},
) =>
  runFinBulkLoad(
    { db, client: h.client, clock: h.clock, logger: h.captured.logger, ...extra },
    { years: 1, reason: 'scheduled', ...cfg },
  );

const schedTick = (h: FinHarness, schedule: SchedulerConfig = FIN_SCHEDULE) =>
  tick({ db, clock: h.clock, logger: h.captured.logger, schedule });

/** fin.bulk_load 작업 1개를 작업 실행기로 처리한다 */
async function runJob(h: FinHarness, finBulk = { years: 1, refreshDays: 7 }) {
  const handlers = createHandlers({
    db,
    client: h.client,
    finBulk,
  });
  return processNextJob(
    {
      db,
      clock: h.clock,
      logger: h.captured.logger,
      workerId: 'w-fin',
      handlers: { 'fin.bulk_load': handlers['fin.bulk_load']! },
    },
    ['fin.bulk_load'],
  );
}

const allCodes = (h: FinHarness) => h.queries().flatMap((q) => q.codes);

describe('소프트 상한 (P3-3)', () => {
  it('상한에 닿으면 paused/soft_cap 으로 멈추고 커서를 남기며, 이후 HTTP 호출이 없다. 같은 날 스케줄러는 등록하지 않고 다음 KST 날짜에 등록해 커서부터 이어서 끝낸다', async () => {
    await seedListed(db, 250);
    await markMasterAndMarketFresh(db, new Date('2026-12-15T03:00:00.000Z'));
    const h = createFinHarness({ db, overrides: { softCap: 2 } });

    // 1) 첫 실행: 2번 성공 후 3번째는 가드가 거부한다
    const first = await run(h);
    expect(first).toMatchObject({ outcome: 'stopped', stopReason: 'soft_cap' });
    expect(h.queries()).toHaveLength(2);
    expect(h.queries().map((q) => q.codes[0])).toEqual([code(1), code(101)]);
    expect((await ledgerRows(db)).length).toBe(2); // 가드 거부는 원장 기록·HTTP 호출이 없다
    const [paused] = await finPeriods(db);
    expect(paused).toMatchObject({
      status: 'paused',
      stopReason: 'soft_cap',
      cursorCorpCode: code(200),
      batchesOk: 2,
      corpCount: 200,
    });

    // 2) 같은 날: 스케줄러는 등록하지 않는다 (소프트 상한 게이트), 실행해도 호출이 늘지 않는다
    // (스케줄러의 소프트 상한도 클라이언트와 같은 값 2 로 맞춘다)
    const capped: SchedulerConfig = { ...FIN_SCHEDULE, softCap: 2 };
    h.clock.advance(60 * MIN);
    await schedTick(h, capped);
    expect(await queuedJobs(db, 'fin.bulk_load')).toHaveLength(0);
    const second = await run(h);
    expect(second).toMatchObject({ outcome: 'stopped', stopReason: 'soft_cap' });
    expect(h.queries()).toHaveLength(2); // 호출 수 고정
    expect((await ledgerRows(db)).length).toBe(2);

    // 3) 다음 KST 날짜: 스케줄러가 자동 등록하고 작업이 커서 다음(201)부터 이어서 한다
    h.clock.set('2026-12-15T15:00:00.000Z'); // 12-16 00:00 KST
    await markMasterAndMarketFresh(db, h.clock.now());
    await schedTick(h, capped);
    const queued = await queuedJobs(db, 'fin.bulk_load');
    expect(queued).toHaveLength(1);
    expect(queued[0]!.payload).toEqual({ reason: 'scheduled' });
    expect(await runJob(h)).toBe('processed');
    expect(h.queries().map((q) => q.codes[0])).toEqual([code(1), code(101), code(201)]);
    // 끝낸 배치의 corp_code 를 다시 요청하지 않는다
    expect(new Set(allCodes(h)).size).toBe(allCodes(h).length);
    expect(allCodes(h)).toHaveLength(250);
    const [done] = await finPeriods(db);
    expect(done).toMatchObject({
      status: 'completed',
      stopReason: null,
      cursorCorpCode: null,
      corpCount: 250,
      batchesOk: 3,
    });
    expect(new Set((await finRows(db)).map((r) => r.corpCode)).size).toBe(250);
    const job = (await db.select().from(jobs).where(eq(jobs.queue, 'fin.bulk_load')))[0]!;
    expect(job.status).toBe('succeeded'); // 중단은 오류가 아니다
    expect(job.lastError).toBeNull();
  });

  it('호출이 막힌 시점에 이미 저장한 값은 지우지 않는다', async () => {
    await seedListed(db, 250);
    const h = createFinHarness({ db, overrides: { softCap: 1 } });
    await run(h);
    expect(new Set((await finRows(db)).map((r) => r.corpCode)).size).toBe(100);
  });
});

describe('020 halt (P3-3)', () => {
  it('020 이면 paused/rate_limited 로 멈추고 이후 호출이 없다. halt 중에는 등록하지 않고 만료 뒤 자동 등록되어 이어서 끝낸다', async () => {
    await seedListed(db, 250);
    await markMasterAndMarketFresh(db, new Date('2026-12-15T03:00:00.000Z'));
    const h = createFinHarness({ db });
    h.onCall((_q, i) => (i === 1 ? statusJson('020', '한도') : undefined));

    const first = await run(h);
    expect(first).toMatchObject({ outcome: 'stopped', stopReason: 'rate_limited' });
    expect(h.queries()).toHaveLength(2); // 1번 성공, 2번째가 020
    const [paused] = await finPeriods(db);
    expect(paused).toMatchObject({
      status: 'paused',
      stopReason: 'rate_limited',
      cursorCorpCode: code(100),
      batchesOk: 1,
    });

    // halt 중: 다시 실행해도 HTTP 호출이 없고(가드 거부) 스케줄러도 등록하지 않는다
    const halt = await getDartHalt(db);
    expect(halt?.reason).toBe('rate_limited');
    h.clock.advance(45 * MIN);
    expect(await run(h)).toMatchObject({ stopReason: 'rate_limited' });
    expect(h.queries()).toHaveLength(2);
    await schedTick(h);
    expect(await queuedJobs(db, 'fin.bulk_load')).toHaveLength(0);

    // 만료 후: 자동 등록 → 커서 다음(101)부터
    h.clock.set(new Date(Date.parse(halt!.until!) + MIN));
    await markMasterAndMarketFresh(db, h.clock.now());
    await schedTick(h);
    expect(await queuedJobs(db, 'fin.bulk_load')).toHaveLength(1);
    expect(await runJob(h)).toBe('processed');
    expect(h.queries().map((q) => q.codes[0])).toEqual([code(1), code(101), code(101), code(201)]);
    // 020 로 끝난 배치(101~200)만 한 번 더 요청하고 성공한 1~100 은 다시 요청하지 않는다
    expect(h.queries().filter((q) => q.codes[0] === code(1))).toHaveLength(1);
    const [done] = await finPeriods(db);
    expect(done).toMatchObject({ status: 'completed', corpCount: 250 });
  });

  it('점검(800) 은 paused/maintenance, 인증키 오류(010)는 paused/config_error 로 멈춘다', async () => {
    await seedListed(db, 100);
    for (const [status, reason] of [
      ['800', 'maintenance'],
      ['010', 'config_error'],
    ] as const) {
      await truncateAll(db);
      await seedListed(db, 100);
      const h = createFinHarness({ db });
      h.onCall(() => statusJson(status));
      const res = await run(h);
      expect(res, status).toMatchObject({ outcome: 'stopped', stopReason: reason });
      expect((await finPeriods(db))[0], status).toMatchObject({
        status: 'paused',
        stopReason: reason,
      });
    }
  });

  it('취소(AbortSignal)된 실행은 paused/aborted 로 멈추고 호출하지 않는다', async () => {
    await seedListed(db, 250);
    const h = createFinHarness({ db });
    const ac = new AbortController();
    ac.abort();
    const res = await run(h, {}, { signal: ac.signal });
    expect(res).toMatchObject({ outcome: 'stopped', stopReason: 'aborted' });
    expect(h.queries()).toHaveLength(0);
    expect((await finPeriods(db))[0]).toMatchObject({ status: 'paused', stopReason: 'aborted' });
  });
});

describe('정기 폴링 양보 (YIELD_JOB)', () => {
  it('5배치마다 대기 중인 poll.run 이 있으면 멈추고 같은 작업이 이어서 실행된다 (커서 다음부터, 중복 요청 없음)', async () => {
    await seedListed(db, 600); // 6배치
    const h = createFinHarness({ db });
    await enqueueJob(db, 'fin.bulk_load', { reason: 'manual' }, { now: h.clock.now() });
    await enqueueJob(db, 'poll.run', { kind: 'manual' }, { now: h.clock.now() });

    expect(await runJob(h)).toBe('processed');
    expect(h.queries()).toHaveLength(5);
    const [paused] = await finPeriods(db);
    expect(paused).toMatchObject({
      status: 'paused',
      stopReason: 'yielded',
      cursorCorpCode: code(500),
      batchesOk: 5,
    });
    const finJob = (await db.select().from(jobs).where(eq(jobs.queue, 'fin.bulk_load')))[0]!;
    expect(finJob.status).toBe('queued'); // 같은 작업이 활성으로 남는다 (dedupe 유지)
    expect(finJob.lastError).toBeNull();
    expect((await getJob(db, finJob.id))!.status).toBe('queued');

    // 정기 폴링이 처리된 뒤 같은 작업이 이어서 끝낸다
    await db.execute(sql`UPDATE jobs SET status = 'succeeded' WHERE queue = 'poll.run'`);
    expect(await runJob(h)).toBe('processed');
    expect(h.queries().map((q) => q.codes[0])).toEqual([
      code(1),
      code(101),
      code(201),
      code(301),
      code(401),
      code(501),
    ]);
    expect(new Set(allCodes(h)).size).toBe(600);
    expect((await finPeriods(db))[0]).toMatchObject({ status: 'completed', corpCount: 600 });
    expect((await db.select().from(jobs).where(eq(jobs.queue, 'fin.bulk_load'))).length).toBe(1);
  });

  it('수동 갱신(years 2): L 을 끝낸 뒤 양보해도 L 의 corp_code 목록을 다시 요청하지 않고 L−1 은 커서부터 이어서 한다 (CR-F1)', async () => {
    await seedListed(db, 400); // 연도당 4배치. L 4배치 + L−1 1배치 = 5배치째에서 양보
    const h = createFinHarness({ db });
    const two = { years: 2, refreshDays: 7 };

    // 첫 적재를 끝내 두 기간을 모두 완료로 만든다 (수동 갱신 대상)
    expect((await run(h, { years: 2 })).outcome).toBe('completed');
    expect(h.queries()).toHaveLength(8);
    const base = h.queries().length;

    // 하루 뒤 관리자가 수동 갱신을 요청한다 (requestedAt = 요청 시각)
    h.clock.advance(24 * 60 * MIN);
    await enqueueJob(
      db,
      'fin.bulk_load',
      { reason: 'manual', requestedAt: h.clock.now().toISOString() },
      { now: h.clock.now() },
    );
    await enqueueJob(db, 'poll.run', { kind: 'manual' }, { now: h.clock.now() });
    h.clock.advance(MIN);

    expect(await runJob(h, two)).toBe('processed');
    const first = h.queries().slice(base);
    // L(2025) 4배치를 모두 받고, L−1(2024) 첫 배치 뒤에 양보한다
    expect(first.map((q) => [q.bsnsYear, q.codes[0]])).toEqual([
      [2025, code(1)],
      [2025, code(101)],
      [2025, code(201)],
      [2025, code(301)],
      [2024, code(1)],
    ]);
    const afterYield = await finPeriods(db);
    expect(afterYield.find((x) => x.bsnsYear === 2025)).toMatchObject({
      status: 'completed',
      batchesOk: 4,
    });
    expect(afterYield.find((x) => x.bsnsYear === 2024)).toMatchObject({
      status: 'paused',
      stopReason: 'yielded',
      cursorCorpCode: code(100),
      batchesOk: 1,
    });
    const finJob = (await db.select().from(jobs).where(eq(jobs.queue, 'fin.bulk_load')))[0]!;
    expect(finJob.status).toBe('queued');

    // 정기 폴링이 처리된 뒤 같은 작업이 이어서 한다: L 은 다시 받지 않고 L−1 은 101 부터
    await db.execute(sql`UPDATE jobs SET status = 'succeeded' WHERE queue = 'poll.run'`);
    expect(await runJob(h, two)).toBe('processed');
    const second = h.queries().slice(base + first.length);
    expect(second.map((q) => [q.bsnsYear, q.codes[0]])).toEqual([
      [2024, code(101)],
      [2024, code(201)],
      [2024, code(301)],
    ]);
    // 이번 수동 작업 전체에서 같은 (회계연도, corp_code 목록)을 두 번 요청하지 않는다
    const keys = h
      .queries()
      .slice(base)
      .map((q) => `${q.bsnsYear}|${q.codes.join(',')}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toHaveLength(8);
    const done = await finPeriods(db);
    expect(done.map((x) => [x.bsnsYear, x.status, x.batchesOk, x.corpCount])).toEqual([
      [2024, 'completed', 4, 400],
      [2025, 'completed', 4, 400],
    ]);
    expect((await db.select().from(jobs).where(eq(jobs.queue, 'fin.bulk_load'))).length).toBe(1);
  });

  it('requestedAt 가 없는 이전 형식의 수동 작업도 그대로 실행되고 완료된다 (기존 대기 작업 호환)', async () => {
    await seedListed(db, 250);
    const h = createFinHarness({ db });
    expect((await run(h)).outcome).toBe('completed'); // 첫 적재
    const base = h.queries().length;
    h.clock.advance(60_000);
    await enqueueJob(db, 'fin.bulk_load', { reason: 'manual' }, { now: h.clock.now() });
    expect(await runJob(h)).toBe('processed');
    // requestedAt 이 없으면 기존대로 최근에 완료한 L 도 강제 갱신한다 (3배치)
    expect(h.queries().length - base).toBe(3);
    const job = (await db.select().from(jobs).where(eq(jobs.queue, 'fin.bulk_load')))[0]!;
    expect(job.status).toBe('succeeded');
    expect(job.lastError).toBeNull();
  });

  it('requestedAt 이 올바른 ISO 시각이 아니면 작업 등록이 거부된다', async () => {
    await expect(
      enqueueJob(db, 'fin.bulk_load', { reason: 'manual', requestedAt: 'not-a-date' } as never, {
        now: new Date(),
      }),
    ).rejects.toThrow();
    expect(await db.select().from(jobs).where(eq(jobs.queue, 'fin.bulk_load'))).toHaveLength(0);
  });

  it('대기 중인 poll.run 이 없으면 양보하지 않고 끝까지 간다', async () => {
    await seedListed(db, 600);
    const h = createFinHarness({ db });
    const res = await run(h);
    expect(res.outcome).toBe('completed');
    expect(h.queries()).toHaveLength(6);
  });

  it('shouldYield 주입: 확인 주기(yieldEvery)마다만 묻는다', async () => {
    await seedListed(db, 600);
    const h = createFinHarness({ db });
    const shouldYield = vi.fn(async () => false);
    await runFinBulkLoad(
      { db, client: h.client, clock: h.clock, logger: h.captured.logger, shouldYield },
      { years: 1, reason: 'scheduled', yieldEvery: 2 },
    );
    // 6배치: 2, 4, 6 번째 배치를 끝낸 뒤 다음 배치를 고르기 전에 확인한다 (batchCount>0 && batchCount%2==0) → 3번
    // (1, 3, 5 번째 뒤에는 묻지 않는다)
    expect(shouldYield.mock.calls.length).toBe(3);
  });
});

describe('예상 밖 오류 (DB 등)', () => {
  it('기간을 failed/internal_error 로 기록하고 다시 던진다. 재실행은 커서 다음부터 이어서 한다', async () => {
    await seedListed(db, 250);
    const h = createFinHarness({ db });
    let n = 0;
    const flaky = {
      getMultiAccounts: (
        p: Parameters<FinHarness['client']['getMultiAccounts']>[0],
        c: Parameters<FinHarness['client']['getMultiAccounts']>[1],
      ) => {
        n++;
        if (n === 2) throw new Error('connection terminated');
        return h.client.getMultiAccounts(p, c);
      },
    };
    await expect(
      runFinBulkLoad(
        { db, client: flaky, clock: h.clock, logger: h.captured.logger },
        { years: 1, reason: 'scheduled' },
      ),
    ).rejects.toThrow('connection terminated');
    const [failed] = await finPeriods(db);
    expect(failed).toMatchObject({
      status: 'failed',
      stopReason: 'internal_error',
      cursorCorpCode: code(100), // 끝낸 배치까지만 커서가 옮겨졌다
      batchesOk: 1,
    });

    const res = await run(h); // 정상 클라이언트로 재개
    expect(res.outcome).toBe('completed');
    expect(h.queries().map((q) => q.codes[0])).toEqual([code(1), code(101), code(201)]);
    expect((await finPeriods(db))[0]).toMatchObject({
      status: 'completed',
      stopReason: null,
      corpCount: 250,
    });
  });
});

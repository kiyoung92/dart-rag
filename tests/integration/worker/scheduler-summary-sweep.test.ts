// M5-10, M5-20: 스케줄러 tick 의 요약·원문 정리와 자동 재개
// - 소프트 상한/halt 로 보류된 원문은 KST 날짜가 바뀐 뒤/halt 가 풀린 뒤 사람 손 없이 수집된다
// - 워커가 죽어 리스가 만료된 generating 요약은 한 번의 tick 안에서 failed(lease_expired) 가 되고 제공자를 다시 부르지 않는다
// - 작업 없이 남은 queued 는 다시 등록되고, 원문이 끝내 없는 대기 요약은 no_source, 72시간 넘은 대기는 abandoned
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { claim } from '@/core/jobs/queue';
import { enqueueJob } from '@/core/jobs/queues';
import { markWorkerProcess } from '@/core/llm/runtime';
import { clearDartHalt, setDartHalt } from '@/core/opendart/guard';
import { clearRegisteredSecrets } from '@/core/shared/logger';
import { SUMMARY_ABANDON_MS, sweepSummaries } from '@/core/summaries/sweep';
import { requeueDocuments } from '@/core/documents/sweep';
import { apiCallLedger } from '@/db/schema/ops';
import { tick } from '@/worker/scheduler';
import { createFakeClock } from '../../support/clock';
import { statusXml } from '../../support/dart-client';
import { createTestDb, truncateAll } from '../../support/db';
import { SCHEDULE, markMasterAndMarketFresh, queuedJobs } from '../../support/ingestion';
import {
  HOUR,
  MIN,
  NOT_FOUND_SCHEDULE,
  createPipeline,
  documentOf,
  jobsOf,
  llmCallsOf,
  seedSummaryAlert,
  summaryOf,
} from '../../support/summary-pipeline';
import { generateSpy, genResult, validOutput } from '../../support/summary-fixtures';

const { db, close } = createTestDb();
const START = '2026-03-03T01:00:00.000Z'; // 화요일 10:00 KST
const clock = createFakeClock(START);

beforeAll(() => markWorkerProcess());
beforeEach(async () => {
  clearRegisteredSecrets();
  clock.set(START);
  await truncateAll(db);
});
afterAll(async () => close());

const schedule = (softCap = 10_000) => ({
  ...SCHEDULE,
  softCap,
  documents: { notFoundRetryMin: NOT_FOUND_SCHEDULE },
});

function runTick(
  p: ReturnType<typeof createPipeline>,
  withSchedule: ReturnType<typeof schedule> | false,
) {
  return tick({
    db,
    clock,
    logger: p.captured.logger,
    ...(withSchedule ? { schedule: withSchedule } : {}),
  });
}

async function addLedgerRow(kstDate: string, at: Date) {
  await db.insert(apiCallLedger).values({
    calledAt: at,
    kstDate,
    endpoint: 'list.json',
    purpose: 'poll',
    httpStatus: 200,
    dartStatus: '000',
    durationMs: 1,
    errorClass: null,
  });
}

describe('M5-10: 소프트 상한으로 보류된 원문은 KST 날짜가 바뀐 뒤 자동으로 수집된다', () => {
  it('상한 도달 → deferred_cap(HTTP 0) → 같은 날 tick 은 재등록하지 않고 → 날짜가 바뀐 뒤 첫 tick 이 재등록해 수집·요약까지 끝난다', async () => {
    await markMasterAndMarketFresh(db, clock.now());
    const spy = generateSpy(genResult(validOutput()));
    const p = createPipeline({ db, clock, generate: spy.fn, dartOverrides: { softCap: 1 } });
    await addLedgerRow('2026-03-03', clock.now());
    const { rceptNo } = await seedSummaryAlert(db, clock);

    await p.drain('dart');
    expect(p.documentRequests()).toBe(0);
    expect((await documentOf(db, rceptNo))!.status).toBe('deferred_cap');
    expect((await summaryOf(db, rceptNo))!.status).toBe('waiting_source');

    // 같은 날: 소프트 상한 상태이므로 재등록하지 않는다 (5분 쿨다운이 지나도)
    clock.advance(30 * MIN);
    await runTick(p, schedule(1));
    expect(await queuedJobs(db, 'document.fetch')).toHaveLength(0);
    expect(p.documentRequests()).toBe(0);

    // KST 자정(03-04 00:00 KST = 03-03T15:00Z) 직전에도 마찬가지
    clock.set('2026-03-03T14:59:00.000Z');
    await runTick(p, schedule(1));
    expect(await queuedJobs(db, 'document.fetch')).toHaveLength(0);

    // 날짜가 바뀐 뒤 첫 tick → 재등록
    clock.set('2026-03-03T15:01:00.000Z');
    await runTick(p, schedule(1));
    expect(await queuedJobs(db, 'document.fetch')).toHaveLength(1);
    await p.drain('dart');
    expect(p.documentRequests()).toBe(1);
    expect((await documentOf(db, rceptNo))!.status).toBe('fetched');
    expect((await summaryOf(db, rceptNo))!.status).toBe('queued');
    await p.drain('llm');
    expect((await summaryOf(db, rceptNo))!.status).toBe('ready');
    expect(spy.calls).toHaveLength(1);
  });

  it('재등록되는 작업의 max_attempts 는 014 일정 + 4 (= 9) 이다', async () => {
    await markMasterAndMarketFresh(db, clock.now());
    const p = createPipeline({ db, clock, dartOverrides: { softCap: 1 } });
    await addLedgerRow('2026-03-03', clock.now());
    await seedSummaryAlert(db, clock);
    await p.drain('dart');
    clock.set('2026-03-03T15:01:00.000Z');
    await runTick(p, schedule(1));
    const job = (await jobsOf(db, 'document.fetch')).at(-1)!;
    expect(job).toMatchObject({ status: 'queued', maxAttempts: 9, priority: 5 });
  });

  it('활성 document.fetch 작업이 있거나 마지막 갱신 후 5분이 지나지 않았으면 재등록하지 않는다', async () => {
    const p = createPipeline({ db, clock, dartOverrides: { softCap: 1 } });
    await addLedgerRow('2026-03-03', clock.now());
    const { rceptNo } = await seedSummaryAlert(db, clock);
    await p.drain('dart'); // deferred_cap, updated_at = now
    // 5분 미만
    clock.advance(4 * MIN);
    expect(await requeueDocuments(db, clock.now(), { notFoundRetryMin: NOT_FOUND_SCHEDULE })).toBe(
      0,
    );
    // 5분 초과 + 활성 작업 있음
    clock.advance(2 * MIN);
    await enqueueJob(db, 'document.fetch', { rceptNo }, { now: clock.now() });
    expect(await requeueDocuments(db, clock.now(), { notFoundRetryMin: NOT_FOUND_SCHEDULE })).toBe(
      0,
    );
    expect(await jobsOf(db, 'document.fetch')).toHaveLength(2);
  });

  it('요약이 이미 끝난(no_source 등) 문서는 재등록하지 않는다', async () => {
    const p = createPipeline({ db, clock, dartOverrides: { softCap: 1 } });
    await addLedgerRow('2026-03-03', clock.now());
    const { rceptNo } = await seedSummaryAlert(db, clock);
    await p.drain('dart');
    await db.execute(
      sql`UPDATE filing_summary SET status = 'no_source' WHERE rcept_no = ${rceptNo}`,
    );
    clock.advance(HOUR);
    expect(await requeueDocuments(db, clock.now(), { notFoundRetryMin: NOT_FOUND_SCHEDULE })).toBe(
      0,
    );
  });

  it('DART halt 중에는 tick 이 원문을 재등록하지 않고(HTTP 0), halt 가 풀린 뒤 재개된다', async () => {
    await markMasterAndMarketFresh(db, clock.now());
    const p = createPipeline({ db, clock });
    const { rceptNo } = await seedSummaryAlert(db, clock);
    await setDartHalt(db, {
      reason: 'rate_limited',
      until: new Date(clock.now().getTime() + 6 * HOUR),
      dartStatus: '020',
      dartMessage: 'x',
      keyFingerprint: null,
      now: clock.now(),
    });
    await p.drain('dart');
    expect(p.documentRequests()).toBe(0);
    expect((await documentOf(db, rceptNo))!).toMatchObject({ status: 'pending', error: 'halted' });

    clock.advance(30 * MIN);
    await runTick(p, schedule());
    expect(await queuedJobs(db, 'document.fetch')).toHaveLength(0);
    expect(p.documentRequests()).toBe(0);

    await clearDartHalt(db);
    clock.advance(6 * MIN);
    await runTick(p, schedule());
    expect(await queuedJobs(db, 'document.fetch')).toHaveLength(1);
    await p.drain('dart');
    expect(p.documentRequests()).toBe(1);
    expect((await documentOf(db, rceptNo))!.status).toBe('fetched');
  });

  it('schedule.documents 가 없으면(기본 SCHEDULE) 재등록하지 않는다 (기존 호출부 호환)', async () => {
    await markMasterAndMarketFresh(db, clock.now());
    const p = createPipeline({ db, clock, dartOverrides: { softCap: 1 } });
    await addLedgerRow('2026-03-03', clock.now());
    await seedSummaryAlert(db, clock);
    await p.drain('dart');
    clock.set('2026-03-03T15:01:00.000Z');
    await runTick(p, { ...SCHEDULE, softCap: 1 } as ReturnType<typeof schedule>);
    expect(await queuedJobs(db, 'document.fetch')).toHaveLength(0);
  });
});

describe('M5-20: 리스 상실·작업 없이 남은 요약 정리', () => {
  /** generating 요약 + pending llm_call + 이미 죽은 워커가 쥔 요약 작업 */
  async function seedDeadWorker(p: ReturnType<typeof createPipeline>) {
    const { rceptNo } = await seedSummaryAlert(db, clock);
    await p.drain('dart'); // fetched + summary.generate 등록
    const [job] = await claim(db, {
      queues: ['summary.generate'],
      workerId: 'dead-worker',
      now: clock.now(),
      leaseMs: 5 * MIN,
      limit: 1,
    });
    expect(job).toBeDefined();
    await db.execute(sql`
      INSERT INTO llm_call (called_at, kst_date, purpose, rcept_no, provider, model, status)
      VALUES (${clock.now()}, '2026-03-03', 'filing_summary', ${rceptNo}, 'mock', 'mock', 'pending')
    `);
    await db.execute(sql`
      UPDATE filing_summary SET status = 'generating', provider = 'mock', model_requested = 'mock'
      WHERE rcept_no = ${rceptNo}
    `);
    return { rceptNo, jobId: job!.id };
  }

  it('리스 만료 후 한 번의 tick(리퍼 → 정리)으로 generating → failed(lease_expired), pending llm_call → failed, 제공자 재호출 없음', async () => {
    const spy = generateSpy(genResult(validOutput()));
    const p = createPipeline({ db, clock, generate: spy.fn });
    const { rceptNo, jobId } = await seedDeadWorker(p);

    // 리스(5분) + 유예(30초) 안에서는 건드리지 않는다
    clock.advance(5 * MIN);
    await runTick(p, false);
    expect((await summaryOf(db, rceptNo))!.status).toBe('generating');

    clock.advance(MIN);
    await runTick(p, false);
    const s = (await summaryOf(db, rceptNo))!;
    expect(s).toMatchObject({ status: 'failed', errorClass: 'lease_expired' });
    expect(s.completedAt).not.toBeNull();
    expect((await llmCallsOf(db, rceptNo))[0]).toMatchObject({
      status: 'failed',
      errorClass: 'lease_expired',
    });
    // 요약 작업은 시도 한도(1)에 걸려 dead — 다시 클레임되지 않는다
    expect((await jobsOf(db, 'summary.generate'))[0]).toMatchObject({ id: jobId, status: 'dead' });
    expect(await p.drain('llm')).toBe(0);
    expect(spy.calls).toHaveLength(0);
    expect(await llmCallsOf(db, rceptNo)).toHaveLength(1);
    expect(p.captured.records.some((r) => r.msg === 'scheduler.summaries_swept')).toBe(true);
  });

  it('DART halt 중에도 정리가 실행된다 (원문·LLM 호출과 무관)', async () => {
    await markMasterAndMarketFresh(db, clock.now());
    const p = createPipeline({ db, clock });
    const { rceptNo } = await seedDeadWorker(p);
    await setDartHalt(db, {
      reason: 'config_error',
      until: null,
      dartStatus: '010',
      dartMessage: 'x',
      keyFingerprint: null,
      now: clock.now(),
    });
    clock.advance(6 * MIN);
    await runTick(p, schedule());
    expect((await summaryOf(db, rceptNo))!).toMatchObject({
      status: 'failed',
      errorClass: 'lease_expired',
    });
  });

  it('활성 summary.generate 작업이 있는 generating 은 건드리지 않는다', async () => {
    const p = createPipeline({ db, clock });
    const { rceptNo } = await seedSummaryAlert(db, clock);
    await p.drain('dart');
    await db.execute(
      sql`UPDATE filing_summary SET status = 'generating' WHERE rcept_no = ${rceptNo}`,
    );
    // summary.generate 작업은 queued (활성)
    clock.advance(HOUR);
    const res = await sweepSummaries(db, clock.now());
    expect(res.leaseExpired).toBe(0);
    expect((await summaryOf(db, rceptNo))!.status).toBe('generating');
  });

  it('요약이 queued 이고 원문은 fetched 인데 활성 작업이 없으면 summary.generate 를 다시 등록하고 끝까지 처리된다', async () => {
    const spy = generateSpy(genResult(validOutput()));
    const p = createPipeline({ db, clock, generate: spy.fn });
    const { rceptNo } = await seedSummaryAlert(db, clock);
    await p.drain('dart');
    await db.execute(sql`DELETE FROM jobs WHERE queue = 'summary.generate'`);
    await runTick(p, false);
    expect(await queuedJobs(db, 'summary.generate')).toHaveLength(1);
    // 한 번 더 tick 해도 중복 등록되지 않는다
    await runTick(p, false);
    expect(await queuedJobs(db, 'summary.generate')).toHaveLength(1);
    await p.drain('llm');
    expect((await summaryOf(db, rceptNo))!.status).toBe('ready');
    expect(spy.calls).toHaveLength(1);
  });

  it('원문이 끝내 없는데(not_found/extract_failed) 기다리는 요약은 no_source 로 맞춘다 (문서 오류 코드 유지)', async () => {
    const p = createPipeline({ db, clock });
    const { rceptNo } = await seedSummaryAlert(db, clock);
    await db.execute(
      sql`UPDATE filing_document SET status = 'not_found', error = 'dart_013' WHERE rcept_no = ${rceptNo}`,
    );
    await runTick(p, false);
    expect((await summaryOf(db, rceptNo))!).toMatchObject({
      status: 'no_source',
      errorClass: 'dart_013',
    });
    expect((await summaryOf(db, rceptNo))!.completedAt).not.toBeNull();
  });

  it('72시간을 넘게 기다린 요약은 no_source(abandoned), 문서는 not_found(abandoned) — 71시간은 유지', async () => {
    const { rceptNo } = await seedSummaryAlert(db, clock);
    await db.execute(sql`DELETE FROM jobs WHERE queue = 'document.fetch'`);
    await db.execute(
      sql`UPDATE filing_summary SET status = 'waiting_source' WHERE rcept_no = ${rceptNo}`,
    );
    expect(SUMMARY_ABANDON_MS).toBe(72 * HOUR);
    clock.advance(71 * HOUR);
    await sweepSummaries(db, clock.now());
    expect((await summaryOf(db, rceptNo))!.status).toBe('waiting_source');
    clock.advance(2 * HOUR);
    await sweepSummaries(db, clock.now());
    expect((await summaryOf(db, rceptNo))!).toMatchObject({
      status: 'no_source',
      errorClass: 'abandoned',
    });
    expect((await documentOf(db, rceptNo))!).toMatchObject({
      status: 'not_found',
      error: 'abandoned',
    });
  });

  it('활성 summary.generate 작업이나 실행 중인 document.fetch 가 있으면 72시간이 지나도 포기하지 않는다', async () => {
    const p = createPipeline({ db, clock });
    const { rceptNo } = await seedSummaryAlert(db, clock);
    await db.execute(
      sql`UPDATE filing_summary SET status = 'waiting_source' WHERE rcept_no = ${rceptNo}`,
    );
    await db.execute(
      sql`UPDATE jobs SET status = 'running', locked_by = 'w', locked_until = ${new Date(clock.now().getTime() + 80 * HOUR)} WHERE queue = 'document.fetch'`,
    );
    clock.advance(80 * HOUR);
    await sweepSummaries(db, clock.now());
    expect((await summaryOf(db, rceptNo))!.status).toBe('waiting_source');
    // 대기 중(queued) document.fetch 만 있으면 포기한다 — 그 작업은 곧 not_found 로 종료된다
    expect(p.documentRequests()).toBe(0);
  });

  it('요약이 끝난 행(ready/failed 등)은 정리 대상이 아니다 (멱등)', async () => {
    const p = createPipeline({ db, clock, generate: generateSpy(genResult(validOutput())).fn });
    const { rceptNo } = await seedSummaryAlert(db, clock);
    await p.drain('dart');
    await p.drain('llm');
    clock.advance(200 * HOUR);
    const res = await sweepSummaries(db, clock.now());
    expect(res).toEqual({ leaseExpired: 0, noSource: 0, abandoned: 0, requeued: 0 });
    expect((await summaryOf(db, rceptNo))!.status).toBe('ready');
  });
});

describe('tick 견고성', () => {
  it('요약 정리가 실패해도 tick 은 계속된다: 경고만 남기고 작업 등록은 진행한다', async () => {
    await markMasterAndMarketFresh(db, clock.now());
    const p = createPipeline({ db, clock });
    const original = db.execute.bind(db);
    function sqlText(q: unknown): string {
      if (typeof q === 'string') return q;
      if (q === null || typeof q !== 'object') return '';
      const chunks = (q as { queryChunks?: unknown[] }).queryChunks;
      if (Array.isArray(chunks)) return chunks.map(sqlText).join('');
      const value = (q as { value?: unknown }).value;
      if (Array.isArray(value)) return value.map(String).join('');
      return '';
    }
    vi.spyOn(db, 'execute').mockImplementation(((q: Parameters<typeof db.execute>[0]) => {
      if (sqlText(q).includes("status = 'generating'")) {
        return Promise.reject(new Error('relation "filing_summary" does not exist'));
      }
      return original(q);
    }) as typeof db.execute);
    await expect(runTick(p, schedule())).resolves.toBeUndefined();
    expect(p.captured.records.some((r) => r.msg === 'scheduler.summary_sweep_failed')).toBe(true);
  });

  it('정리할 것이 없으면 조용하다 (정리 로그 없음)', async () => {
    const p = createPipeline({ db, clock });
    await runTick(p, false);
    expect(p.captured.records.some((r) => r.msg === 'scheduler.summaries_swept')).toBe(false);
  });

  it('014 일정 중인 정상 대기 요약(72시간 이내)은 tick 이 건드리지 않는다', async () => {
    const p = createPipeline({ db, clock });
    const { rceptNo } = await seedSummaryAlert(db, clock, { rceptDt: '2026-03-03' });
    p.onDocument(() => statusXml('014'));
    await p.drain('dart');
    clock.advance(2 * HOUR);
    await runTick(p, false);
    expect((await summaryOf(db, rceptNo))!.status).toBe('waiting_source');
    expect((await documentOf(db, rceptNo))!.status).toBe('pending');
  });
});

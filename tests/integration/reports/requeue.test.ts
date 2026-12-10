// P2-M1 M1-8 (S13): requeueDocuments 가 원문을 기다리는 현재 버전 보고서를 우선순위 -5 로 다시 등록한다
// - 대체된(is_current=false) 보고서, 이미 확정된 보고서, 활성 작업이 있는 보고서, 5분 쿨다운 이내는 등록하지 않는다
// - 이벤트 공시(요약 대기) 동작은 그대로 (우선순위 5)
// - 소프트 상한·halt 로 보류된 보고서는 해제 후 사람 손 없이 수집되어 queued 가 된다
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { requeueDocuments } from '@/core/documents/sweep';
import { persistFiling, toFilingRecord } from '@/core/ingestion/persist';
import { clearDartHalt, setDartHalt } from '@/core/opendart/guard';
import { registerReport } from '@/core/reports/discover';
import { clearRegisteredSecrets } from '@/core/shared/logger';
import { apiCallLedger } from '@/db/schema/ops';
import { tick } from '@/worker/scheduler';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { SCHEDULE, markMasterAndMarketFresh } from '../../support/ingestion';
import {
  CORP,
  REPORT_START,
  createReportHarness,
  documentFetchAttempts,
  filingDocumentOf,
  jobsIn,
  reportItem,
  reportOf,
  seedReportCorp,
} from '../../support/reports';
import { NOT_FOUND_SCHEDULE, seedSummaryAlert } from '../../support/summary-pipeline';

const { db, close } = createTestDb();
const clock = createFakeClock(REPORT_START);
const MIN = 60_000;
const HOUR = 60 * MIN;
const cfg = { notFoundRetryMin: NOT_FOUND_SCHEDULE };
const A = '20250310000001';
const B = '20250420000002';

beforeEach(async () => {
  clearRegisteredSecrets();
  clock.set(REPORT_START);
  await truncateAll(db);
  await seedReportCorp(db);
});
afterAll(async () => close());

async function register(rceptNo: string, period = '2024.12') {
  await persistFiling(db, toFilingRecord(reportItem(period, rceptNo))!, {
    now: clock.now(),
    pollRunId: null,
    isBackfill: true,
    origin: 'report_discovery',
  });
  return registerReport(db, {
    rceptNo,
    corpCode: CORP,
    fiscalPeriod: period,
    now: clock.now(),
    documentFetchMaxAttempts: documentFetchAttempts(),
  });
}

/** 등록 시 만든 document.fetch 작업을 없애 "작업이 사라진" 상태를 만든다 */
const dropFetchJobs = () => db.execute(sql`DELETE FROM jobs WHERE queue = 'document.fetch'`);

describe('requeueDocuments: 보고서', () => {
  it('원문 대기(pending) 현재 보고서는 5분 쿨다운 뒤 우선순위 -5, max_attempts 9 로 재등록된다', async () => {
    await register(A);
    await dropFetchJobs();
    clock.advance(4 * MIN);
    expect(await requeueDocuments(db, clock.now(), cfg)).toBe(0); // 쿨다운 이내
    clock.advance(2 * MIN);
    expect(await requeueDocuments(db, clock.now(), cfg)).toBe(1);
    const jobs = await jobsIn(db, 'document.fetch');
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      status: 'queued',
      priority: -5,
      maxAttempts: 9,
      payload: { rceptNo: A },
    });
  });

  it('deferred_cap 문서의 현재 보고서도 재등록된다', async () => {
    await register(A);
    await dropFetchJobs();
    await db.execute(
      sql`UPDATE filing_document SET status = 'deferred_cap', updated_at = ${clock.now()}`,
    );
    clock.advance(6 * MIN);
    expect(await requeueDocuments(db, clock.now(), cfg)).toBe(1);
  });

  it('대체된(is_current=false) 보고서의 대기 문서는 재등록하지 않는다', async () => {
    await register(A);
    await register(B); // A 가 대체된다
    expect((await reportOf(db, A))!.isCurrent).toBe(false);
    await dropFetchJobs();
    clock.advance(HOUR);
    expect(await requeueDocuments(db, clock.now(), cfg)).toBe(1); // B 만
    const jobs = await jobsIn(db, 'document.fetch');
    expect(jobs.map((j) => (j.payload as { rceptNo: string }).rceptNo)).toEqual([B]);
  });

  it.each(['queued', 'failed'] as const)(
    'report.index_status 가 %s 면(원문 대기가 아니면) 재등록하지 않는다',
    async (status) => {
      await register(A);
      await dropFetchJobs();
      await db.execute(sql`UPDATE report SET index_status = ${status}`);
      clock.advance(HOUR);
      expect(await requeueDocuments(db, clock.now(), cfg)).toBe(0);
    },
  );

  it.each(['fetched', 'not_found', 'extract_failed'] as const)(
    '문서가 이미 %s 면 재등록하지 않는다',
    async (status) => {
      await register(A);
      await dropFetchJobs();
      await db.execute(sql`UPDATE filing_document SET status = ${status}`);
      clock.advance(HOUR);
      expect(await requeueDocuments(db, clock.now(), cfg)).toBe(0);
    },
  );

  it('활성 document.fetch 작업이 있으면 재등록하지 않는다 (dedupe)', async () => {
    await register(A); // 등록 시 작업 1건
    clock.advance(HOUR);
    expect(await requeueDocuments(db, clock.now(), cfg)).toBe(0);
    expect(await jobsIn(db, 'document.fetch')).toHaveLength(1);
  });

  it('같은 호출을 반복해도 활성 작업은 1건이다', async () => {
    await register(A);
    await dropFetchJobs();
    clock.advance(HOUR);
    expect(await requeueDocuments(db, clock.now(), cfg)).toBe(1);
    expect(await requeueDocuments(db, clock.now(), cfg)).toBe(0);
    expect(await jobsIn(db, 'document.fetch')).toHaveLength(1);
  });
});

describe('requeueDocuments: 이벤트 공시는 그대로', () => {
  it('요약 대기 이벤트 공시는 우선순위 5 로 재등록되고, 보고서와 함께 있어도 각자의 우선순위를 가진다', async () => {
    const { rceptNo } = await seedSummaryAlert(db, clock);
    await register(A);
    await dropFetchJobs();
    await db.execute(sql`UPDATE filing_document SET updated_at = ${clock.now()}`);
    clock.advance(HOUR);
    expect(await requeueDocuments(db, clock.now(), cfg)).toBe(2);
    const byNo = new Map(
      (await jobsIn(db, 'document.fetch')).map((j) => [
        (j.payload as { rceptNo: string }).rceptNo,
        j,
      ]),
    );
    expect(byNo.get(rceptNo)).toMatchObject({ priority: 5, maxAttempts: 9 });
    expect(byNo.get(A)).toMatchObject({ priority: -5, maxAttempts: 9 });
  });

  it('요약이 끝났고 보고서도 아닌 문서는 재등록하지 않는다 (불필요한 호출 없음)', async () => {
    const { rceptNo } = await seedSummaryAlert(db, clock);
    await dropFetchJobs();
    await db.execute(
      sql`UPDATE filing_summary SET status = 'no_source' WHERE rcept_no = ${rceptNo}`,
    );
    clock.advance(HOUR);
    expect(await requeueDocuments(db, clock.now(), cfg)).toBe(0);
  });
});

describe('S13: 보류된 보고서는 해제 후 자동으로 수집된다 (tick → requeue → fetch)', () => {
  const schedule = (softCap = 10_000) => ({ ...SCHEDULE, softCap, documents: cfg });
  const runTick = async (sched: ReturnType<typeof schedule>) => {
    await markMasterAndMarketFresh(db, clock.now());
    await tick({
      db,
      clock,
      logger: createReportHarness({ db, clock }).captured.logger,
      schedule: sched,
    });
  };

  it('소프트 상한: deferred_cap → 같은 날 tick 은 재등록하지 않고 → 날짜가 바뀐 뒤 수집되어 report=queued', async () => {
    const h = createReportHarness({ db, clock, dartOverrides: { softCap: 1 } });
    await db.insert(apiCallLedger).values({
      calledAt: clock.now(),
      kstDate: '2026-03-03',
      endpoint: 'list.json',
      purpose: 'poll',
      httpStatus: 200,
      dartStatus: '000',
      durationMs: 1,
      errorClass: null,
    });
    await register(A);
    await h.run();
    expect(h.documentRequests()).toBe(0);
    expect((await filingDocumentOf(db, A))!.status).toBe('deferred_cap');
    expect((await reportOf(db, A))!.indexStatus).toBe('waiting_source');

    clock.advance(30 * MIN);
    await runTick(schedule(1));
    expect((await jobsIn(db, 'document.fetch')).filter((j) => j.status === 'queued')).toHaveLength(
      0,
    );

    clock.set('2026-03-03T15:01:00.000Z'); // KST 날짜 변경
    await runTick(schedule(1));
    const queued = (await jobsIn(db, 'document.fetch')).filter((j) => j.status === 'queued');
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ priority: -5 });
    // 새 날짜의 원장은 비어 있다. tick 이 함께 등록한 poll.run(우선순위 10)이 원장을 채워 상한(1)에 걸리지 않도록
    // 상한이 넉넉한 클라이언트로 처리한다 (스케줄러의 softCap 게이트는 위에서 이미 검증했다)
    const h2 = createReportHarness({ db, clock });
    await h2.drain();
    expect(h2.documentRequests()).toBe(1);
    expect((await filingDocumentOf(db, A))!.status).toBe('fetched');
    expect((await reportOf(db, A))!.indexStatus).toBe('queued');
  });

  it('halt: pending(halted) → halt 중 tick 은 재등록하지 않고 → 해제 뒤 수집되어 report=queued', async () => {
    const h = createReportHarness({ db, clock });
    await setDartHalt(db, {
      reason: 'rate_limited',
      until: new Date(clock.now().getTime() + 6 * HOUR),
      dartStatus: '020',
      dartMessage: 'x',
      keyFingerprint: null,
      now: clock.now(),
    });
    await register(A);
    await h.run();
    expect(h.documentRequests()).toBe(0);
    expect((await filingDocumentOf(db, A))!).toMatchObject({ status: 'pending', error: 'halted' });

    clock.advance(30 * MIN);
    await runTick(schedule());
    expect((await jobsIn(db, 'document.fetch')).filter((j) => j.status === 'queued')).toHaveLength(
      0,
    );

    await clearDartHalt(db);
    clock.advance(6 * MIN);
    await runTick(schedule());
    expect((await jobsIn(db, 'document.fetch')).filter((j) => j.status === 'queued')).toHaveLength(
      1,
    );
    await h.drain();
    expect(h.documentRequests()).toBe(1);
    expect((await reportOf(db, A))!.indexStatus).toBe('queued');
  });

  it('schedule.documents 가 없으면 재등록하지 않는다 (기존 호출부 호환)', async () => {
    await register(A);
    await dropFetchJobs();
    clock.advance(HOUR);
    await runTick({ ...SCHEDULE, softCap: 10_000 } as ReturnType<typeof schedule>);
    expect((await jobsIn(db, 'document.fetch')).filter((j) => j.status === 'queued')).toHaveLength(
      0,
    );
  });
});

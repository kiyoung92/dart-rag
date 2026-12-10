// P2-M2 M2-8, M2-9: report.index 등록 지점 — persistExtraction(원문 저장 트랜잭션), 복구 분기, 대체·이벤트 공시 제외, 재추출 무효화.
// 실제 document.fetch 핸들러(가짜 OpenDART)로 원문을 저장하고, 색인은 가짜 임베딩 서버로 실행한다. 실제 외부 호출 없음.
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { enqueueJob, queueDefinitions, reportIndexDedupeKey } from '@/core/jobs/queues';
import { persistFiling, toFilingRecord } from '@/core/ingestion/persist';
import { registerReport } from '@/core/reports/discover';
import { clearRegisteredSecrets } from '@/core/shared/logger';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { makeZip, paragraphsXml, type Bytes } from '../../support/document-zip';
import {
  CORP,
  REPORT_START,
  countOf,
  createReportHarness,
  documentFetchAttempts,
  filingDocumentOf,
  jobsIn,
  reportItem,
  reportOf,
  seedReportCorp,
} from '../../support/reports';
import { chunkStats, chunksOf, createIndexHarness, indexJobs } from '../../support/report-index';
import { documentOf, seedSummaryAlert } from '../../support/summary-pipeline';

const { db, close } = createTestDb();
const clock = createFakeClock(REPORT_START);
const OLD = '20250310000001';
const NEWER = '20250410000002'; // 같은 사업연도의 정정(더 나중 접수)

beforeEach(async () => {
  clearRegisteredSecrets();
  clock.set(REPORT_START);
  await truncateAll(db);
  await seedReportCorp(db);
});
afterAll(async () => close());

const zipOf = (n: number, prefix = '본문'): Bytes =>
  makeZip({ '20250310000001.xml': paragraphsXml(n, prefix) });

async function registerDiscovered(rceptNo: string, period = '2024.12') {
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

const setup = () => createReportHarness({ db, clock });

describe('M2-8: persistExtraction 은 현재 보고서에 report.index 를 정확히 1건 등록한다', () => {
  it('원문 저장과 같은 실행에서: 보고서 queued + report.index 1건(payload·dedupe 키·우선순위·최대 시도)', async () => {
    const h = setup();
    h.onDocument(() => new Response(zipOf(30), { status: 200 }));
    await registerDiscovered(OLD);
    await h.run();
    const r = (await reportOf(db, OLD))!;
    expect(r.indexStatus).toBe('queued');
    const jobs = await jobsIn(db, 'report.index');
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      status: 'queued',
      payload: { reportId: r.id },
      dedupeKey: reportIndexDedupeKey(r.id),
      priority: 0,
      maxAttempts: queueDefinitions['report.index'].maxAttempts,
      attempts: 0,
    });
    // 요약·알림·전송 작업은 만들지 않는다 (P2-3)
    expect(await jobsIn(db, 'summary.generate')).toHaveLength(0);
    expect(await jobsIn(db, 'notify.slack')).toHaveLength(0);
    expect(h.captured.records.find((x) => x.msg === 'document.fetched')).toMatchObject({
      report: true,
      reportIndexEnqueued: true,
    });
  });

  it('작업 행과 원문·보고서 상태는 한 트랜잭션: 원문이 저장되지 않은 실패에서는 색인 작업이 없다', async () => {
    const h = setup();
    h.onDocument(() => new Response('not a zip at all', { status: 200 }));
    await registerDiscovered(OLD);
    await h.run();
    expect((await filingDocumentOf(db, OLD))!.status).toBe('extract_failed');
    expect(await reportOf(db, OLD)).toMatchObject({ indexStatus: 'failed' });
    expect(await jobsIn(db, 'report.index')).toHaveLength(0);
  });

  it('원문이 확정되지 않은 보류(소프트 상한 등)에서는 색인 작업이 없다 (waiting_source 유지)', async () => {
    const h = setup();
    h.onDocument(() => new Response(zipOf(5), { status: 200 }));
    await registerDiscovered(OLD);
    await db.execute(
      sql`UPDATE filing_document SET status = 'deferred_cap' WHERE rcept_no = ${OLD}`,
    );
    // 일일 소프트 상한을 소진한 상태를 만든다
    await db.execute(sql`
      INSERT INTO api_call_ledger (called_at, kst_date, endpoint, purpose, http_status, dart_status, duration_ms)
      SELECT ${clock.now()}, '2026-03-03', 'list.json', 'poll', 200, '000', 1 FROM generate_series(1, 10000)`);
    await h.run();
    expect((await reportOf(db, OLD))!.indexStatus).toBe('waiting_source');
    expect(await jobsIn(db, 'report.index')).toHaveLength(0);
  });

  it('대체된(is_current=false) 보고서의 원문을 저장해도 색인 작업은 만들지 않고, 같은 사업연도의 현재 보고서만 등록한다', async () => {
    const h = setup();
    h.onDocument(() => new Response(zipOf(10), { status: 200 }));
    await registerDiscovered(OLD);
    await registerDiscovered(NEWER); // OLD 를 대체
    expect((await reportOf(db, OLD))!.isCurrent).toBe(false);
    await h.drain();
    const oldR = (await reportOf(db, OLD))!;
    const newR = (await reportOf(db, NEWER))!;
    expect(oldR.indexStatus).toBe('queued'); // 상태는 queued 로 바뀌지만 색인 대상이 아니다
    expect(newR.indexStatus).toBe('queued');
    const jobs = await jobsIn(db, 'report.index');
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.payload).toEqual({ reportId: newR.id });
  });

  it('이벤트 공시(report 행 없음)의 원문 저장은 색인 작업을 만들지 않는다', async () => {
    const h = setup();
    const { rceptNo } = await seedSummaryAlert(db, clock);
    await h.run();
    expect((await documentOf(db, rceptNo))!.status).toBe('fetched');
    expect(await countOf(db, 'report')).toBe(0);
    expect(await jobsIn(db, 'report.index')).toHaveLength(0);
  });

  it('원문 재수집 실행을 반복해도 색인 작업은 1건이다 (멱등)', async () => {
    const h = setup();
    h.onDocument(() => new Response(zipOf(10), { status: 200 }));
    await registerDiscovered(OLD);
    await h.run();
    await enqueueJob(db, 'document.fetch', { rceptNo: OLD }, { now: clock.now() });
    await h.run(); // 복구 분기(이미 fetched)
    expect(h.documentRequests()).toBe(1);
    expect(await jobsIn(db, 'report.index')).toHaveLength(1);
    expect((await reportOf(db, OLD))!.indexStatus).toBe('queued');
  });
});

describe('M2-8: 복구 분기 (원문은 fetched 인데 보고서가 waiting_source)', () => {
  async function stageFetchedWaiting(rceptNo = OLD) {
    await registerDiscovered(rceptNo);
    await db.execute(
      sql`UPDATE filing_document SET status = 'fetched' WHERE rcept_no = ${rceptNo}`,
    );
    await db.execute(sql`DELETE FROM jobs WHERE queue = 'document.fetch'`);
    await enqueueJob(db, 'document.fetch', { rceptNo }, { now: clock.now() });
  }

  it('재수집 없이 queued 로 바꾸고 report.index 를 등록한다', async () => {
    const h = setup();
    await stageFetchedWaiting();
    await h.run();
    expect(h.documentRequests()).toBe(0);
    const r = (await reportOf(db, OLD))!;
    expect(r.indexStatus).toBe('queued');
    const jobs = await jobsIn(db, 'report.index');
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.payload).toEqual({ reportId: r.id });
  });

  it('이미 활성 색인 작업이 있으면 중복 등록하지 않는다 (dedupe)', async () => {
    const h = setup();
    await stageFetchedWaiting();
    const r = (await reportOf(db, OLD))!;
    await enqueueJob(db, 'report.index', { reportId: r.id }, { now: clock.now() });
    await h.run();
    expect(await jobsIn(db, 'report.index')).toHaveLength(1);
    expect((await reportOf(db, OLD))!.indexStatus).toBe('queued');
  });

  it('대체된 보고서는 queued 로만 바꾸고 작업은 등록하지 않는다', async () => {
    const h = setup();
    await stageFetchedWaiting(OLD);
    await registerDiscovered(NEWER); // OLD 대체
    await db.execute(sql`UPDATE filing_document SET status = 'pending' WHERE rcept_no = ${NEWER}`);
    // OLD 의 document.fetch 만 실행되도록 NEWER 의 작업은 지운다
    await db.execute(
      sql`DELETE FROM jobs WHERE queue = 'document.fetch' AND payload->>'rceptNo' = ${NEWER}`,
    );
    await h.run();
    expect((await reportOf(db, OLD))!.indexStatus).toBe('queued');
    expect(await jobsIn(db, 'report.index')).toHaveLength(0);
  });

  it('이미 ready 인 보고서는 되돌리지 않고 작업도 등록하지 않는다', async () => {
    const h = setup();
    await stageFetchedWaiting();
    await db.execute(sql`
      UPDATE report SET index_status = 'ready', chunk_count = 1, embed_model = 'bge-m3', indexed_at = now()
      WHERE rcept_no = ${OLD}`);
    await h.run();
    expect((await reportOf(db, OLD))!.indexStatus).toBe('ready');
    expect(await jobsIn(db, 'report.index')).toHaveLength(0);
  });

  it('failed 보고서는 덮어쓰지 않고 작업도 등록하지 않는다', async () => {
    const h = setup();
    await stageFetchedWaiting();
    await db.execute(
      sql`UPDATE report SET index_status = 'failed', error_code = 'embedding_unavailable' WHERE rcept_no = ${OLD}`,
    );
    await h.run();
    expect(await reportOf(db, OLD)).toMatchObject({
      indexStatus: 'failed',
      errorCode: 'embedding_unavailable',
    });
    expect(await jobsIn(db, 'report.index')).toHaveLength(0);
  });
});

describe('M2-9: 원문 재추출은 기존 색인을 무효화한다', () => {
  /** 원문 저장 → 색인 ready 까지 */
  async function indexFully() {
    const h = setup();
    h.onDocument(() => new Response(zipOf(40, '원본'), { status: 200 }));
    await registerDiscovered(OLD);
    await h.run();
    const r = (await reportOf(db, OLD))!;
    const ih = createIndexHarness({ db, clock, unitChunks: 64 });
    for (;;) if ((await ih.run()) === 'idle') break;
    expect((await reportOf(db, OLD))!.indexStatus).toBe('ready');
    return { h, ih, reportId: r.id };
  }

  /** 재추출 경로 강제: 문서를 pending 으로 되돌리고 document.fetch 를 다시 실행한다 */
  async function reExtract(h: ReturnType<typeof setup>, zip: Bytes) {
    h.onDocument(() => new Response(zip, { status: 200 }));
    await db.execute(sql`UPDATE filing_document SET status = 'pending' WHERE rcept_no = ${OLD}`);
    await enqueueJob(db, 'document.fetch', { rceptNo: OLD }, { now: clock.now() });
    await h.run();
  }

  it('ready 보고서의 원문을 다시 추출하면 청크가 지워지고 색인 메타데이터가 비워지며 queued + 새 색인 작업이 등록된다', async () => {
    const { h, reportId } = await indexFully();
    expect((await chunksOf(db, reportId)).length).toBeGreaterThan(0);
    clock.advance(60_000);

    await reExtract(h, zipOf(60, '새본문'));

    expect(await chunksOf(db, reportId)).toHaveLength(0);
    expect(await reportOf(db, OLD)).toMatchObject({
      indexStatus: 'queued',
      errorCode: null,
      chunkCount: null,
      chunkerVersion: null,
      embedModel: null,
      indexedAt: null,
    });
    const active = (await indexJobs(db)).filter((j) => j.status === 'queued');
    expect(active).toHaveLength(1);
    expect(active[0]!.payload).toEqual({ reportId });
  });

  it('무효화 뒤 색인을 실행하면 새 문단으로 청크를 다시 만들어 ready 가 된다 (옛 청크가 남지 않는다)', async () => {
    const { h, ih, reportId } = await indexFully();
    const oldBodies = (await chunksOf(db, reportId)).map((c) => c.body);
    clock.advance(60_000);
    await reExtract(h, zipOf(60, '새본문'));
    for (;;) if ((await ih.run()) === 'idle') break;
    const chunks = await chunksOf(db, reportId);
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks.every((c) => c.body.includes('새본문'))).toBe(true);
    expect(chunks.some((c) => oldBodies.includes(c.body))).toBe(false);
    expect(await reportOf(db, OLD)).toMatchObject({
      indexStatus: 'ready',
      chunkCount: chunks.length,
    });
    expect(await chunkStats(db, reportId)).toMatchObject({ embedded: chunks.length });
  });

  it('색인 도중(indexing, 활성 작업 있음) 재추출: 청크를 지우고 queued 로 되돌리며 작업은 중복 등록되지 않고 이어서 새 청크로 ready 가 된다', async () => {
    const h = setup();
    h.onDocument(() => new Response(zipOf(1000, '원본'), { status: 200 }));
    await registerDiscovered(OLD);
    await h.run();
    const reportId = (await reportOf(db, OLD))!.id;
    const ih = createIndexHarness({ db, clock, unitChunks: 8 });
    await ih.run(); // 1단위 후 양보 → indexing, 부분 청크
    expect((await reportOf(db, OLD))!.indexStatus).toBe('indexing');
    expect((await chunkStats(db, reportId)).embedded).toBe(8);

    await reExtract(h, zipOf(40, '새본문'));

    expect(await chunksOf(db, reportId)).toHaveLength(0);
    expect((await reportOf(db, OLD))!.indexStatus).toBe('queued');
    expect(
      (await indexJobs(db)).filter((j) => ['queued', 'running'].includes(j.status)),
    ).toHaveLength(1);

    for (;;) if ((await ih.run()) === 'idle') break;
    const chunks = await chunksOf(db, reportId);
    expect(chunks.every((c) => c.body.includes('새본문'))).toBe(true);
    expect((await reportOf(db, OLD))!.indexStatus).toBe('ready');
    expect(await chunkStats(db, reportId)).toMatchObject({
      total: chunks.length,
      embedded: chunks.length,
    });
  });

  it('대체된 보고서의 재추출은 청크를 지우되 색인 작업을 등록하지 않는다', async () => {
    const { h, reportId } = await indexFully();
    await db.execute(
      sql`UPDATE report SET is_current = false, superseded_at = now() WHERE id = ${reportId}`,
    );
    await db.execute(sql`DELETE FROM jobs WHERE queue = 'report.index'`);
    await reExtract(h, zipOf(10, '새본문'));
    expect(await chunksOf(db, reportId)).toHaveLength(0);
    expect(await indexJobs(db)).toHaveLength(0);
  });

  // F3: 청크를 가질 수 있는 모든 상태(queued·failed)에서 메타데이터를 비우고 청크를 지운다 (메타데이터가 삭제된 청크를 가리키지 않는다)
  it('queued 보고서(청크·메타데이터 보유, 예: 모델 변경 스윕 직후)의 재추출: 청크와 메타데이터를 비우고 queued 를 유지하며 색인 작업을 등록한다', async () => {
    const { h, ih, reportId } = await indexFully();
    // 모델 변경 스윕이 ready → queued 로 되돌린 상태: 청크와 메타데이터는 그대로다
    await db.execute(sql`UPDATE report SET index_status = 'queued' WHERE id = ${reportId}`);
    await db.execute(sql`DELETE FROM jobs WHERE queue = 'report.index'`);
    const before = (await reportOf(db, OLD))!;
    expect(before.chunkCount).toBeGreaterThan(0);
    expect(before.embedModel).toBe('bge-m3');
    clock.advance(60_000);

    await reExtract(h, zipOf(60, '새본문'));

    expect(await chunksOf(db, reportId)).toHaveLength(0);
    expect(await reportOf(db, OLD)).toMatchObject({
      indexStatus: 'queued',
      errorCode: null,
      chunkCount: null,
      chunkerVersion: null,
      embedModel: null,
      indexedAt: null,
    });
    const active = (await indexJobs(db)).filter((j) => j.status === 'queued');
    expect(active).toHaveLength(1);
    expect(active[0]!.payload).toEqual({ reportId });
    // 이어서 새 문단으로 ready 가 된다 (검증 실패 없이)
    for (;;) if ((await ih.run()) === 'idle') break;
    const chunks = await chunksOf(db, reportId);
    expect(chunks.every((c) => c.body.includes('새본문'))).toBe(true);
    expect(await reportOf(db, OLD)).toMatchObject({
      indexStatus: 'ready',
      chunkCount: chunks.length,
    });
  });

  it('queued 보고서에 이미 활성 색인 작업이 있으면 재추출이 작업을 중복 등록하지 않는다 (dedupe)', async () => {
    const { h, reportId } = await indexFully();
    await db.execute(sql`UPDATE report SET index_status = 'queued' WHERE id = ${reportId}`);
    await db.execute(sql`DELETE FROM jobs WHERE queue = 'report.index'`);
    await enqueueJob(db, 'report.index', { reportId }, { now: clock.now() });
    await reExtract(h, zipOf(20, '새본문'));
    expect(await chunksOf(db, reportId)).toHaveLength(0);
    expect(
      (await indexJobs(db)).filter((j) => ['queued', 'running'].includes(j.status)),
    ).toHaveLength(1);
  });

  it('failed 보고서(청크·메타데이터 보유)의 재추출: 상태와 오류 코드는 그대로 두고 메타데이터를 비우며 청크를 지운다. 작업은 등록하지 않는다', async () => {
    const { h, reportId } = await indexFully();
    await db.execute(sql`
      UPDATE report SET index_status = 'failed', error_code = 'embedding_unavailable', embed_model = NULL
      WHERE id = ${reportId}`);
    await db.execute(sql`DELETE FROM jobs WHERE queue = 'report.index'`);
    expect((await chunksOf(db, reportId)).length).toBeGreaterThan(0);
    clock.advance(60_000);

    await reExtract(h, zipOf(20, '새본문'));

    expect(await chunksOf(db, reportId)).toHaveLength(0);
    expect(await reportOf(db, OLD)).toMatchObject({
      indexStatus: 'failed',
      errorCode: 'embedding_unavailable',
      chunkCount: null,
      chunkerVersion: null,
      embedModel: null,
      indexedAt: null,
    });
    expect(await indexJobs(db)).toHaveLength(0);
  });

  it('대체된 queued·failed 보고서의 재추출도 메타데이터를 비우고 청크를 지우되 작업을 등록하지 않는다', async () => {
    for (const status of ['queued', 'failed'] as const) {
      await truncateAll(db);
      await seedReportCorp(db);
      const { h, reportId } = await indexFully();
      await db.execute(sql`
        UPDATE report SET index_status = ${status}, is_current = false, superseded_at = now()
        WHERE id = ${reportId}`);
      await db.execute(sql`DELETE FROM jobs WHERE queue = 'report.index'`);
      await reExtract(h, zipOf(10, '새본문'));
      expect(await chunksOf(db, reportId), status).toHaveLength(0);
      expect(await reportOf(db, OLD), status).toMatchObject({
        indexStatus: status,
        chunkCount: null,
        chunkerVersion: null,
        embedModel: null,
      });
      expect(await indexJobs(db), status).toHaveLength(0);
    }
  });

  it('색인이 없는 보고서(첫 추출)의 무효화는 아무것도 하지 않는다 (불필요한 삭제·갱신 없음)', async () => {
    const h = setup();
    h.onDocument(() => new Response(zipOf(10), { status: 200 }));
    await registerDiscovered(OLD);
    const before = (await reportOf(db, OLD))!;
    await h.run();
    const after = (await reportOf(db, OLD))!;
    expect(after.chunkCount).toBeNull();
    expect(after.indexStatus).toBe('queued');
    expect(after.discoveredAt).toEqual(before.discoveredAt);
    expect(await jobsIn(db, 'report.index')).toHaveLength(1);
  });
});

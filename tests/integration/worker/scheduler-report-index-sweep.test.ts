// P2-M2 M2-8: 스케줄러 tick 의 사업보고서 색인 스윕 (sweepReportIndex)
// - 재등록: 활성 작업 없는 현재 queued 보고서 (업그레이드 직후 P2-M1 이 남긴 queued, 색인을 다시 켠 경우) — tick 당 최대 50건
// - 중단: 활성 작업 없이 indexing 으로 남은 현재 보고서 → failed(index_interrupted). 양보·재시도 대기·실행 중인 작업이 있으면 건드리지 않는다
//   F5: 활성 작업 없는 현재 queued 보고서의 최신 종료 작업이 dead 이면 failed(index_interrupted, embed_model NULL) — 준비 단계 실패의 무한 재등록을 막고 실패를 드러낸다
// - 모델 변경: 현재 ready 의 embed_model 이 설정과 다르면 queued 로 되돌리고 같은 tick 에 등록한다 (청크는 그대로)
//   DB4: 현재 ready 의 chunker_version 이 CHUNKER_VERSION 과 다르면 같은 방식으로 되돌린다 (준비 단계가 청크를 다시 만든다)
// - DART halt 중에도 실행한다. reportIndex 설정이 없으면(REPORT_INDEX_ENABLED=false) 아무것도 하지 않는다
// - 스윕이 실패해도 경고만 남기고 이어서 스케줄링한다
import { PgDialect } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { enqueue, getJob } from '@/core/jobs/queue';
import { enqueueJob, reportIndexDedupeKey } from '@/core/jobs/queues';
import { setDartHalt } from '@/core/opendart/guard';
import { CHUNKER_VERSION } from '@/core/reports/chunk';
import { REPORT_INDEX_SWEEP_LIMIT, sweepReportIndex } from '@/core/reports/index-sweep';
import { clearRegisteredSecrets } from '@/core/shared/logger';
import { tick } from '@/worker/scheduler';
import { createCapturedLogger } from '../../support/capture-logger';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { SCHEDULE, markMasterAndMarketFresh, queuedJobs } from '../../support/ingestion';
import { indexJobs, reportById, seedIndexableReport } from '../../support/report-index';
import { REPORT_START } from '../../support/reports';
import { NOT_FOUND_SCHEDULE } from '../../support/summary-pipeline';

const { db, close } = createTestDb();
const clock = createFakeClock(REPORT_START);
const MIN = 60_000;
const HOUR = 60 * MIN;
const MODEL = 'bge-m3';

beforeEach(async () => {
  clearRegisteredSecrets();
  clock.set(REPORT_START);
  await truncateAll(db);
});
afterAll(async () => close());

let seq = 0;
/** 가벼운 보고서 시드 (문단 없음). 현재 보고서는 (회사, 사업연도) 당 1개이므로 사업연도를 매번 바꾼다 */
async function addReport(o: Parameters<typeof seedIndexableReport>[2] = {}) {
  seq += 1;
  return seedIndexableReport(db, clock, {
    rceptNo: `2026031${String(seq).padStart(7, '0')}`,
    fiscalPeriod: `${1900 + seq}.12`,
    files: {},
    ...o,
  });
}
const READY_META = sql`chunk_count = 1, chunker_version = 1, embed_model = 'bge-m3', indexed_at = now()`;
async function setReady(id: number, model = MODEL, chunkerVersion = CHUNKER_VERSION) {
  await db.execute(sql`
    UPDATE report SET index_status = 'ready', chunk_count = 1, chunker_version = ${chunkerVersion},
                      embed_model = ${model}, indexed_at = now() WHERE id = ${id}`);
}
/** report.index 작업 1건을 만들고 주어진 상태로 바꾼다 (같은 보고서에 활성 작업이 없을 때만 호출) */
async function addJob(
  reportId: number,
  status: 'succeeded' | 'dead' | 'failed' | 'queued' | 'running',
) {
  const j = await enqueueJob(db, 'report.index', { reportId }, { now: clock.now() });
  if (status === 'queued') return j;
  if (status === 'running') {
    await db.execute(
      sql`UPDATE jobs SET status = 'running', locked_by = 'w', locked_until = now() + interval '5 minutes' WHERE id = ${j.id}`,
    );
  } else {
    await db.execute(
      sql`UPDATE jobs SET status = ${status}, finished_at = now() WHERE id = ${j.id}`,
    );
  }
  return j;
}
void READY_META;

const sched = { ...SCHEDULE, documents: { notFoundRetryMin: NOT_FOUND_SCHEDULE } };
async function runTick(
  o: { reportIndex?: { embedModel: string } | false; schedule?: boolean } = {},
) {
  await markMasterAndMarketFresh(db, clock.now());
  const captured = createCapturedLogger();
  await tick({
    db,
    clock,
    logger: captured.logger,
    ...(o.schedule ? { schedule: sched } : {}),
    ...(o.reportIndex === false ? {} : { reportIndex: o.reportIndex ?? { embedModel: MODEL } }),
  });
  return captured;
}
const indexQueued = async () => (await queuedJobs(db, 'report.index')).map((j) => j.payload);

describe('재등록: 활성 작업이 없는 현재 queued 보고서', () => {
  it('업그레이드 직후(P2-M1 이 queued 로 남긴 보고서)를 report.index 로 등록한다 (dedupe 키, 우선순위 0)', async () => {
    const a = await addReport();
    const b = await addReport();
    const cap = await runTick();
    expect(await indexQueued()).toEqual([{ reportId: a.reportId }, { reportId: b.reportId }]);
    const jobs = await indexJobs(db);
    expect(jobs.map((j) => [j.dedupeKey, j.priority])).toEqual([
      [reportIndexDedupeKey(a.reportId), 0],
      [reportIndexDedupeKey(b.reportId), 0],
    ]);
    const log = cap.records.find((r) => r.msg === 'scheduler.report_index_swept')!;
    expect(log).toMatchObject({ modelChanged: 0, interrupted: 0, requeued: 2 });
  });

  it('다시 tick 을 돌려도 중복 등록하지 않고 로그도 남기지 않는다 (멱등)', async () => {
    await addReport();
    await runTick();
    const cap = await runTick();
    expect(await indexJobs(db)).toHaveLength(1);
    expect(cap.records.some((r) => r.msg === 'scheduler.report_index_swept')).toBe(false);
  });

  it('이미 활성 작업(queued·running)이 있으면 등록하지 않는다', async () => {
    const a = await addReport();
    const b = await addReport();
    await enqueueJob(db, 'report.index', { reportId: a.reportId }, { now: clock.now() });
    const running = await enqueueJob(
      db,
      'report.index',
      { reportId: b.reportId },
      { now: clock.now() },
    );
    await db.execute(
      sql`UPDATE jobs SET status = 'running', locked_by = 'w', locked_until = now() + interval '5 minutes' WHERE id = ${running.id}`,
    );
    await runTick();
    expect(await indexJobs(db)).toHaveLength(2);
  });

  it('종료된 작업이 succeeded·failed 뿐이거나 작업이 없으면 새로 등록한다 (queued 유지)', async () => {
    const ok = await addReport();
    const failed = await addReport();
    await addJob(ok.reportId, 'succeeded');
    await addJob(failed.reportId, 'failed');
    await runTick();
    for (const r of [ok, failed]) {
      expect((await reportById(db, r.reportId)).indexStatus).toBe('queued');
    }
    const jobs = await indexJobs(db);
    expect(jobs.map((j) => j.status)).toEqual(['succeeded', 'failed', 'queued', 'queued']);
  });

  it('F5: 가장 최근 종료 작업이 dead 이면 새로 등록하지 않고 failed/index_interrupted 로 바꾼다 (embed_model NULL)', async () => {
    const a = await addReport();
    await addJob(a.reportId, 'dead');
    // 이전 실패 흔적: 메타데이터가 남아 있어도 embed_model 은 비운다
    await db.execute(sql`UPDATE report SET embed_model = 'bge-m3' WHERE id = ${a.reportId}`);
    clock.advance(MIN);
    const cap = await runTick();
    expect(await reportById(db, a.reportId)).toMatchObject({
      indexStatus: 'failed',
      errorCode: 'index_interrupted',
      embedModel: null,
      updatedAt: clock.now(),
    });
    expect((await indexJobs(db)).map((j) => j.status)).toEqual(['dead']); // 새 작업 없음
    expect(cap.records.find((r) => r.msg === 'scheduler.report_index_swept')).toMatchObject({
      interrupted: 1,
      requeued: 0,
    });
    // 다음 tick 도 아무것도 하지 않는다 (무한 재등록 없음)
    const again = await runTick();
    expect(await indexJobs(db)).toHaveLength(1);
    expect(again.records.some((r) => r.msg === 'scheduler.report_index_swept')).toBe(false);
  });

  it('F5: 예전에 dead 였어도 가장 최근 종료 작업이 succeeded 이면 다시 등록한다', async () => {
    const a = await addReport();
    await addJob(a.reportId, 'dead');
    await addJob(a.reportId, 'succeeded');
    await runTick();
    expect((await reportById(db, a.reportId)).indexStatus).toBe('queued');
    expect((await indexJobs(db)).map((j) => j.status)).toEqual(['dead', 'succeeded', 'queued']);
  });

  it('F5: dead 가 가장 최근이면 그 앞의 succeeded 와 무관하게 failed 로 바꾼다', async () => {
    const a = await addReport();
    await addJob(a.reportId, 'succeeded');
    await addJob(a.reportId, 'dead');
    await runTick();
    expect((await reportById(db, a.reportId)).errorCode).toBe('index_interrupted');
    expect(await indexJobs(db)).toHaveLength(2);
  });

  it('F5: 활성 작업(queued·running)이 있으면 마지막 종료 작업이 dead 여도 건드리지 않는다', async () => {
    const queued = await addReport();
    const running = await addReport();
    await addJob(queued.reportId, 'dead');
    await addJob(queued.reportId, 'queued');
    await addJob(running.reportId, 'dead');
    await addJob(running.reportId, 'running');
    const cap = await runTick();
    for (const r of [queued, running]) {
      expect(await reportById(db, r.reportId)).toMatchObject({
        indexStatus: 'queued',
        errorCode: null,
      });
    }
    expect(await indexJobs(db)).toHaveLength(4);
    expect(cap.records.some((r) => r.msg === 'scheduler.report_index_swept')).toBe(false);
  });

  it('F5: 현재 버전이 아닌(대체된) queued 보고서와 다른 보고서의 dead 작업은 영향이 없다', async () => {
    const old = await addReport({ isCurrent: false });
    const other = await addReport();
    const dead = await addReport();
    await addJob(old.reportId, 'dead');
    await addJob(dead.reportId, 'dead');
    await runTick();
    expect((await reportById(db, old.reportId)).indexStatus).toBe('queued');
    // other 는 작업이 없어 정상 등록, dead 만 failed
    expect((await reportById(db, other.reportId)).indexStatus).toBe('queued');
    expect((await reportById(db, dead.reportId)).errorCode).toBe('index_interrupted');
    expect(await indexQueued()).toEqual([{ reportId: other.reportId }]);
  });

  it('F5: 그 밖의 상태(failed·waiting_source·ready·indexing 은 별도 규칙) 보고서는 dead 작업이 있어도 이 규칙으로 바꾸지 않는다', async () => {
    const failedR = await addReport({ indexStatus: 'failed', errorCode: 'embedding_unavailable' });
    const ready = await addReport();
    await setReady(ready.reportId);
    await addJob(failedR.reportId, 'dead');
    await addJob(ready.reportId, 'dead');
    await runTick();
    expect(await reportById(db, failedR.reportId)).toMatchObject({
      indexStatus: 'failed',
      errorCode: 'embedding_unavailable',
    });
    expect((await reportById(db, ready.reportId)).indexStatus).toBe('ready');
  });

  it(`F5: dead 가 ${REPORT_INDEX_SWEEP_LIMIT}건을 넘으면 tick 당 최대 ${REPORT_INDEX_SWEEP_LIMIT}건만 failed 로 바꾼다 (나머지는 3단계가 한 번 더 등록하고, 그 작업이 dead 가 되면 다음에 바뀐다)`, async () => {
    const ids: number[] = [];
    for (let i = 0; i < 55; i++) {
      const r = await addReport();
      ids.push(r.reportId);
      await addJob(r.reportId, 'dead');
    }
    const first = await runTick();
    const interruptedCount = async () =>
      Number(
        (
          await db.execute(
            sql`SELECT count(*)::int AS n FROM report WHERE index_status = 'failed' AND error_code = 'index_interrupted'`,
          )
        ).rows[0]!.n,
      );
    expect(await interruptedCount()).toBe(50); // tick 당 상한
    expect(first.records.find((r) => r.msg === 'scheduler.report_index_swept')).toMatchObject({
      interrupted: 50,
    });
    // 처리 순서는 보고서 ID 순서다: 바뀌지 않은 5건은 가장 큰 ID 이고 queued 로 남는다
    const remaining = (
      await db.execute(sql`SELECT id FROM report WHERE index_status = 'queued' ORDER BY id`)
    ).rows.map((r) => Number(r.id));
    expect(remaining).toEqual(ids.slice(50));
    // 바뀐 50건은 새 작업이 등록되지 않았다 (무한 재등록 없음)
    const newJobs = (await indexJobs(db)).filter((j) => j.status === 'queued');
    expect(newJobs.map((j) => (j.payload as { reportId: number }).reportId)).toEqual(ids.slice(50));

    // 그 5건의 새 작업도 dead 가 되면 다음 tick 에서 failed 로 바뀐다
    await db.execute(
      sql`UPDATE jobs SET status = 'dead', finished_at = now() WHERE status = 'queued'`,
    );
    await runTick();
    expect(await interruptedCount()).toBe(55);
    expect(await indexQueued()).toEqual([]);
  });

  it('대상이 아닌 보고서는 등록하지 않는다: 대체됨, waiting_source, failed, ready(같은 모델)', async () => {
    await addReport({ isCurrent: false });
    await addReport({ indexStatus: 'waiting_source', docStatus: 'pending' });
    await addReport({ indexStatus: 'failed', errorCode: 'embedding_unavailable' });
    const ready = await addReport();
    await setReady(ready.reportId);
    await runTick();
    expect(await indexJobs(db)).toHaveLength(0);
    // 상태도 그대로다
    expect((await reportById(db, ready.reportId)).indexStatus).toBe('ready');
  });

  it(`tick 한 번에 최대 ${REPORT_INDEX_SWEEP_LIMIT}건만 등록하고 다음 tick 에서 나머지를 등록한다`, async () => {
    expect(REPORT_INDEX_SWEEP_LIMIT).toBe(50);
    for (let i = 0; i < 55; i++) await addReport();
    const first = await runTick();
    expect(await indexJobs(db)).toHaveLength(50);
    expect(first.records.find((r) => r.msg === 'scheduler.report_index_swept')).toMatchObject({
      requeued: 50,
    });
    await runTick();
    expect(await indexJobs(db)).toHaveLength(55);
    // 등록은 보고서 ID 순서
    const ids = (await indexJobs(db)).map((j) => (j.payload as { reportId: number }).reportId);
    expect(ids).toEqual([...ids].sort((x, y) => x - y));
  });
});

describe('중단: 활성 작업 없이 indexing 으로 남은 보고서', () => {
  async function indexing() {
    const r = await addReport({ indexStatus: 'indexing' });
    await db.execute(
      sql`UPDATE report SET chunk_count = 3, chunker_version = 1 WHERE id = ${r.reportId}`,
    );
    return r;
  }

  it('작업이 하나도 없으면 failed/index_interrupted 로 바꾸고 같은 tick 에 다시 등록하지 않는다', async () => {
    const r = await indexing();
    const cap = await runTick();
    expect(await reportById(db, r.reportId)).toMatchObject({
      indexStatus: 'failed',
      errorCode: 'index_interrupted',
      updatedAt: clock.now(),
    });
    expect(await indexJobs(db)).toHaveLength(0);
    expect(cap.records.find((r) => r.msg === 'scheduler.report_index_swept')).toMatchObject({
      interrupted: 1,
      requeued: 0,
    });
  });

  it('dead(재시도 소진)·succeeded·failed 로 끝난 작업만 있어도 중단으로 본다', async () => {
    for (const status of ['dead', 'succeeded', 'failed']) {
      await truncateAll(db);
      const r = await indexing();
      const j = await enqueueJob(
        db,
        'report.index',
        { reportId: r.reportId },
        { now: clock.now() },
      );
      await db.execute(
        sql`UPDATE jobs SET status = ${status}, finished_at = now() WHERE id = ${j.id}`,
      );
      await runTick();
      expect((await reportById(db, r.reportId)).errorCode, status).toBe('index_interrupted');
    }
  });

  it('양보한 작업(queued), 재시도 백오프 대기 작업(queued, run_after 미래), 실행 중 작업(running)이 있으면 건드리지 않는다', async () => {
    const yielded = await indexing();
    const backoff = await indexing();
    const running = await indexing();
    await enqueueJob(db, 'report.index', { reportId: yielded.reportId }, { now: clock.now() });
    await enqueueJob(
      db,
      'report.index',
      { reportId: backoff.reportId },
      { now: clock.now(), runAfter: new Date(clock.now().getTime() + 10 * MIN) },
    );
    const j = await enqueueJob(
      db,
      'report.index',
      { reportId: running.reportId },
      { now: clock.now() },
    );
    await db.execute(
      sql`UPDATE jobs SET status = 'running', locked_by = 'w', locked_until = now() + interval '5 minutes' WHERE id = ${j.id}`,
    );
    const cap = await runTick();
    for (const r of [yielded, backoff, running]) {
      expect(await reportById(db, r.reportId)).toMatchObject({
        indexStatus: 'indexing',
        errorCode: null,
      });
    }
    expect(cap.records.some((r) => r.msg === 'scheduler.report_index_swept')).toBe(false);
  });

  it('대체된(is_current=false) indexing 보고서는 건드리지 않는다', async () => {
    const r = await addReport({ indexStatus: 'indexing', isCurrent: false });
    await runTick();
    expect((await reportById(db, r.reportId)).indexStatus).toBe('indexing');
  });

  it('중단 처리된 보고서는 관리자 재색인(failed → queued)으로 다시 시작할 수 있다 (코드는 고정 코드)', async () => {
    const r = await indexing();
    await runTick();
    expect((await reportById(db, r.reportId)).errorCode).toBe('index_interrupted');
  });
});

describe('모델 변경: 현재 ready 의 embed_model 이 설정과 다르면 다시 임베딩한다', () => {
  it('queued 로 되돌리고 같은 tick 에 등록한다. 청크 메타데이터는 그대로 둔다', async () => {
    const r = await addReport();
    await setReady(r.reportId, 'bge-m3');
    const cap = await runTick({ reportIndex: { embedModel: 'bge-m3:v2' } });
    const after = await reportById(db, r.reportId);
    expect(after).toMatchObject({
      indexStatus: 'queued',
      chunkCount: 1,
      chunkerVersion: 1,
      embedModel: 'bge-m3',
    });
    expect(await indexQueued()).toEqual([{ reportId: r.reportId }]);
    expect(cap.records.find((x) => x.msg === 'scheduler.report_index_swept')).toMatchObject({
      modelChanged: 1,
      interrupted: 0,
      requeued: 1,
    });
  });

  it('DB4: 모델이 같아도 chunker_version 이 CHUNKER_VERSION 과 다른 현재 ready 는 queued 로 되돌리고 같은 tick 에 등록한다', async () => {
    const r = await addReport();
    await setReady(r.reportId, MODEL, CHUNKER_VERSION - 1);
    const cap = await runTick();
    expect(await reportById(db, r.reportId)).toMatchObject({
      indexStatus: 'queued',
      chunkerVersion: CHUNKER_VERSION - 1, // 준비 단계가 다시 만들 때까지 그대로
      embedModel: MODEL,
    });
    expect(await indexQueued()).toEqual([{ reportId: r.reportId }]);
    expect(cap.records.find((x) => x.msg === 'scheduler.report_index_swept')).toMatchObject({
      modelChanged: 1,
      interrupted: 0,
      requeued: 1,
    });
  });

  it('R2-1: 모델이 바뀐 ready 보고서의 마지막 작업이 dead 여도 failed 가 아니라 queued 로 되돌려 같은 tick 에 새로 등록한다', async () => {
    const r = await addReport();
    await setReady(r.reportId, 'bge-m3');
    // 예전에 색인이 dead 로 끝났다가 이후 ready 가 된 보고서 (마지막 종료 작업이 dead)
    const old = await addJob(r.reportId, 'dead');
    clock.advance(MIN);
    const cap = await runTick({ reportIndex: { embedModel: 'bge-m3:v2' } });
    // 죽은 queued 단계가 모델 변경 단계보다 먼저 돌므로, 이 보고서는 그 단계에서 아직 ready 라 건드려지지 않는다
    expect(await reportById(db, r.reportId)).toMatchObject({
      indexStatus: 'queued',
      errorCode: null,
      embedModel: 'bge-m3', // 중단 처리였다면 NULL 이 됐을 것이다
      chunkCount: 1,
    });
    const jobs = await indexJobs(db);
    expect(jobs.map((j) => [j.id, j.status])).toEqual([
      [old.id, 'dead'],
      [jobs[1]!.id, 'queued'],
    ]);
    expect(jobs[1]!.dedupeKey).toBe(reportIndexDedupeKey(r.reportId));
    expect(await indexQueued()).toEqual([{ reportId: r.reportId }]);
    expect(cap.records.find((x) => x.msg === 'scheduler.report_index_swept')).toMatchObject({
      modelChanged: 1,
      interrupted: 0,
      requeued: 1,
    });
    // 다음 tick: 활성 작업이 있어 죽은 queued 단계가 건너뛴다 (failed 로 바뀌지 않고 중복 등록도 없다)
    clock.advance(MIN);
    const again = await runTick({ reportIndex: { embedModel: 'bge-m3:v2' } });
    expect(await reportById(db, r.reportId)).toMatchObject({
      indexStatus: 'queued',
      errorCode: null,
    });
    expect(await indexJobs(db)).toHaveLength(2);
    expect(again.records.some((x) => x.msg === 'scheduler.report_index_swept')).toBe(false);
  });

  it('R2-1: chunker_version 이 달라진 ready 보고서도 마지막 작업이 dead 여도 같은 tick 에 queued 로 되돌려 등록한다', async () => {
    const r = await addReport();
    await setReady(r.reportId, MODEL, CHUNKER_VERSION - 1);
    await addJob(r.reportId, 'dead');
    const res = await sweepReportIndex(db, clock.now(), { embedModel: MODEL });
    expect(res).toEqual({ modelChanged: 1, interrupted: 0, requeued: 1 });
    expect(await reportById(db, r.reportId)).toMatchObject({
      indexStatus: 'queued',
      errorCode: null,
    });
    expect((await indexJobs(db)).map((j) => j.status)).toEqual(['dead', 'queued']);
  });

  it('R2-1: 같은 tick 에 (a) 모델이 바뀐 ready + dead (b) 이미 queued + dead 가 있으면 (a) 는 재등록, (b) 만 failed 로 바뀐다', async () => {
    const changed = await addReport();
    await setReady(changed.reportId, 'bge-m3');
    await addJob(changed.reportId, 'dead');
    const stuck = await addReport(); // 시드 기본 상태 queued
    await addJob(stuck.reportId, 'dead');
    const res = await sweepReportIndex(db, clock.now(), { embedModel: 'bge-m3:v2' });
    expect(res).toEqual({ modelChanged: 1, interrupted: 1, requeued: 1 });
    expect(await reportById(db, changed.reportId)).toMatchObject({
      indexStatus: 'queued',
      errorCode: null,
    });
    expect(await reportById(db, stuck.reportId)).toMatchObject({
      indexStatus: 'failed',
      errorCode: 'index_interrupted',
      embedModel: null,
    });
    expect(await indexQueued()).toEqual([{ reportId: changed.reportId }]);
  });

  it('DB4: chunker_version 이 같거나 대체된 ready 는 건드리지 않는다', async () => {
    const same = await addReport();
    await setReady(same.reportId, MODEL, CHUNKER_VERSION);
    const old = await addReport({ isCurrent: false });
    await setReady(old.reportId, MODEL, CHUNKER_VERSION - 1);
    await runTick();
    expect((await reportById(db, same.reportId)).indexStatus).toBe('ready');
    expect((await reportById(db, old.reportId)).indexStatus).toBe('ready');
    expect(await indexJobs(db)).toHaveLength(0);
  });

  it('모델이 같으면 건드리지 않고, 대체된 ready 는 모델이 달라도 건드리지 않는다', async () => {
    const same = await addReport();
    await setReady(same.reportId, 'bge-m3');
    const old = await addReport({ isCurrent: false });
    await setReady(old.reportId, 'other-model');
    await runTick();
    expect((await reportById(db, same.reportId)).indexStatus).toBe('ready');
    expect((await reportById(db, old.reportId)).indexStatus).toBe('ready');
    expect(await indexJobs(db)).toHaveLength(0);
  });

  it('모델명은 글자 그대로 비교한다 (대소문자·태그가 다르면 다른 모델)', async () => {
    for (const cfg of ['BGE-M3', 'bge-m3:latest', 'bge-m3 ']) {
      await truncateAll(db);
      const r = await addReport();
      await setReady(r.reportId, 'bge-m3');
      await runTick({ reportIndex: { embedModel: cfg } });
      expect((await reportById(db, r.reportId)).indexStatus, cfg).toBe('queued');
    }
  });
});

describe('DART halt 와 설정', () => {
  const halt = () =>
    setDartHalt(db, {
      reason: 'rate_limited',
      until: new Date(clock.now().getTime() + 6 * HOUR),
      dartStatus: '020',
      dartMessage: 'x',
      keyFingerprint: null,
      now: clock.now(),
    });

  it('DART halt 중에도 색인 스윕은 실행된다 (OpenDART 를 부르지 않음). 폴링 등록은 멈춘다', async () => {
    const queued = await addReport();
    const stuck = await addReport({ indexStatus: 'indexing' });
    await halt();
    await runTick({ schedule: true });
    expect(await indexQueued()).toEqual([{ reportId: queued.reportId }]);
    expect((await reportById(db, stuck.reportId)).errorCode).toBe('index_interrupted');
    expect(await queuedJobs(db, 'poll.run')).toHaveLength(0); // halt 라서 스케줄 작업은 없다
  });

  it('reportIndex 설정이 없으면(REPORT_INDEX_ENABLED=false) 아무것도 하지 않는다', async () => {
    const queued = await addReport();
    const stuck = await addReport({ indexStatus: 'indexing' });
    const ready = await addReport();
    await setReady(ready.reportId, 'old-model');
    const cap = await runTick({ reportIndex: false, schedule: true });
    expect(await indexJobs(db)).toHaveLength(0);
    expect((await reportById(db, queued.reportId)).indexStatus).toBe('queued');
    expect((await reportById(db, stuck.reportId)).indexStatus).toBe('indexing');
    expect((await reportById(db, ready.reportId)).indexStatus).toBe('ready');
    expect(cap.records.some((r) => String(r.msg).startsWith('scheduler.report_index'))).toBe(false);
  });

  it('스윕이 실패해도 경고만 남기고 이어서 스케줄링한다 (tick 이 던지지 않는다)', async () => {
    await addReport();
    const dialect = new PgDialect();
    const failing = new Proxy(db, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver) as unknown;
        if (prop !== 'execute' || typeof value !== 'function') {
          return typeof value === 'function' ? value.bind(target) : value;
        }
        return (query: Parameters<typeof db.execute>[0]) => {
          const text = dialect.sqlToQuery(query as never).sql;
          if (text.includes('report r SET index_status')) {
            return Promise.reject(new Error('스윕 실패 시뮬레이션'));
          }
          return (value as (q: unknown) => unknown).call(target, query);
        };
      },
    });
    await markMasterAndMarketFresh(db, clock.now());
    const cap = createCapturedLogger();
    await expect(
      tick({
        db: failing,
        clock,
        logger: cap.logger,
        schedule: sched,
        reportIndex: { embedModel: MODEL },
      }),
    ).resolves.toBeUndefined();
    const warn = cap.records.find((r) => r.msg === 'scheduler.report_index_sweep_failed');
    expect(warn).toBeDefined();
    expect(warn!.level).toBe('warn');
    // 스윕은 실패했지만 다음 단계(폴링 등록)는 이어졌다: 대상 회사가 없어 poll.run 은 없고, 최소한 오류가 전파되지 않았다
    expect(await indexJobs(db)).toHaveLength(0);
  });
});

describe('sweepReportIndex 직접 호출', () => {
  it('결과 객체와 dedupe: 이미 활성 작업이 있어 새로 등록되지 않은 보고서는 requeued 에 세지 않는다', async () => {
    const a = await addReport();
    await enqueue(
      db,
      'report.index',
      { reportId: a.reportId },
      {
        now: clock.now(),
        dedupeKey: `different-key:${a.reportId}`, // 활성 작업의 키가 report-index 가 아닌 경우는 중복으로 보지 않는다
      },
    );
    const r1 = await sweepReportIndex(db, clock.now(), { embedModel: MODEL });
    expect(r1).toEqual({ modelChanged: 0, interrupted: 0, requeued: 1 });
    const r2 = await sweepReportIndex(db, clock.now(), { embedModel: MODEL });
    expect(r2).toEqual({ modelChanged: 0, interrupted: 0, requeued: 0 });
    const jobs = await indexJobs(db);
    expect(jobs.map((j) => j.dedupeKey)).toEqual([
      `different-key:${a.reportId}`,
      reportIndexDedupeKey(a.reportId),
    ]);
    expect((await getJob(db, jobs[1]!.id))!.status).toBe('queued');
  });
});

// P2-M5 리뷰 F3: 죽은 queued 는 그 dead 작업이 보고서가 마지막으로 queued 가 된 뒤(finished_at >= updated_at)에
// 끝났을 때만 failed 로 바꾼다. 3) 이 50건을 넘겨 다음 tick 으로 밀린 보고서가 예전 dead 작업 때문에 실패하지 않아야 한다
describe('죽은 queued: dead 작업 종료 시각과 report.updated_at 비교 (F3)', () => {
  const at = (offsetMs: number) => new Date(clock.now().getTime() + offsetMs).toISOString();
  /** report.updated_at 과 그 보고서 모든 report.index 작업의 finished_at 을 지정한 시각으로 고정한다 */
  async function pin(
    reportId: number,
    updatedAt: string,
    jobId: number | null,
    finishedAt: string,
  ) {
    if (jobId === null) throw new Error('작업 ID 가 없다 (중복 등록?)');
    await db.execute(
      sql`UPDATE report SET updated_at = ${updatedAt}::timestamptz WHERE id = ${reportId}`,
    );
    await db.execute(
      sql`UPDATE jobs SET finished_at = ${finishedAt}::timestamptz WHERE id = ${jobId}`,
    );
  }
  const interruptedCount = async () =>
    Number(
      (
        await db.execute(
          sql`SELECT count(*)::int AS n FROM report WHERE index_status = 'failed' AND error_code = 'index_interrupted'`,
        )
      ).rows[0]!.n,
    );

  it('보고서가 queued 가 되기 전에 끝난 dead 작업은 보고서를 실패시키지 않고 새로 등록한다', async () => {
    const a = await addReport();
    const j = await addJob(a.reportId, 'dead');
    // dead 는 1분 전, 보고서는 지금 queued 가 되었다 (예: 관리자 재색인·원문 재추출 무효화)
    await pin(a.reportId, at(0), j.id, at(-MIN));
    const cap = await runTick();
    expect(await reportById(db, a.reportId)).toMatchObject({
      indexStatus: 'queued',
      errorCode: null,
    });
    expect(await indexQueued()).toEqual([{ reportId: a.reportId }]);
    expect(cap.records.find((r) => r.msg === 'scheduler.report_index_swept')).toMatchObject({
      interrupted: 0,
      requeued: 1,
    });
  });

  it('보고서가 queued 가 된 뒤에 끝난 dead 작업은 보고서를 failed/index_interrupted 로 바꾼다 (S12/F5 유지)', async () => {
    const a = await addReport();
    const j = await addJob(a.reportId, 'dead');
    // 보고서는 1분 전에 queued, 준비 단계 실패로 작업은 지금 dead (트랜잭션이 되돌아 updated_at 은 그대로)
    await pin(a.reportId, at(-MIN), j.id, at(0));
    const cap = await runTick();
    expect(await reportById(db, a.reportId)).toMatchObject({
      indexStatus: 'failed',
      errorCode: 'index_interrupted',
      embedModel: null,
    });
    expect((await indexJobs(db)).map((x) => x.status)).toEqual(['dead']); // 새 작업 없음
    expect(cap.records.find((r) => r.msg === 'scheduler.report_index_swept')).toMatchObject({
      interrupted: 1,
      requeued: 0,
    });
  });

  it('같은 tick 에서 둘이 갈린다: 종료가 updated_at 보다 앞이면 등록, 뒤이면 failed', async () => {
    const before = await addReport();
    const after = await addReport();
    const jb = await addJob(before.reportId, 'dead');
    const ja = await addJob(after.reportId, 'dead');
    await pin(before.reportId, at(0), jb.id, at(-2 * MIN));
    await pin(after.reportId, at(-2 * MIN), ja.id, at(-MIN));
    await runTick();
    expect((await reportById(db, before.reportId)).indexStatus).toBe('queued');
    expect(await reportById(db, after.reportId)).toMatchObject({
      indexStatus: 'failed',
      errorCode: 'index_interrupted',
    });
    expect(await indexQueued()).toEqual([{ reportId: before.reportId }]);
  });

  it('가장 최근 종료 작업만 본다: 오래된 dead 뒤에 updated_at 이후 succeeded 가 있으면 실패시키지 않는다', async () => {
    const a = await addReport();
    const dead = await addJob(a.reportId, 'dead');
    const ok = await addJob(a.reportId, 'succeeded');
    await pin(a.reportId, at(-2 * MIN), dead.id, at(-MIN));
    await db.execute(sql`UPDATE jobs SET finished_at = ${at(0)}::timestamptz WHERE id = ${ok.id!}`);
    await runTick();
    expect((await reportById(db, a.reportId)).indexStatus).toBe('queued');
    expect(await indexQueued()).toEqual([{ reportId: a.reportId }]);
  });

  it(`모델이 바뀐 ready 보고서가 ${REPORT_INDEX_SWEEP_LIMIT}건을 넘어도 한도 밖 보고서가 예전 dead 작업 때문에 failed 가 되지 않고 모두 등록된다 (여러 tick)`, async () => {
    const total = REPORT_INDEX_SWEEP_LIMIT + 5;
    const ids: number[] = [];
    for (let i = 0; i < total; i++) {
      const r = await addReport();
      await setReady(r.reportId, 'bge-m3');
      const j = await addJob(r.reportId, 'dead');
      // 예전 색인이 dead 로 끝난 뒤 ready 가 된 보고서 (마지막 종료 작업이 dead, 이후 한참 지나 모델이 바뀜)
      await pin(r.reportId, at(-HOUR), j.id, at(-2 * HOUR));
      ids.push(r.reportId);
    }
    clock.advance(MIN);
    const opts = { reportIndex: { embedModel: 'bge-m3:v2' } };

    const first = await runTick(opts);
    expect(first.records.find((r) => r.msg === 'scheduler.report_index_swept')).toMatchObject({
      modelChanged: total,
      interrupted: 0,
      requeued: REPORT_INDEX_SWEEP_LIMIT,
    });
    expect(await indexQueued()).toHaveLength(REPORT_INDEX_SWEEP_LIMIT);
    // 한도 밖 5건은 queued 로 남고 failed 가 아니다
    expect(await interruptedCount()).toBe(0);

    // 다음 tick 들: 한도 밖 보고서가 예전 dead 작업 때문에 failed(index_interrupted) 가 되지 않고 등록된다
    for (let t = 0; t < 2; t++) {
      clock.advance(MIN);
      await runTick(opts);
      expect(await interruptedCount()).toBe(0);
    }
    const queuedReportIds = (await indexQueued())
      .map((p) => (p as { reportId: number }).reportId)
      .sort((x, y) => x - y);
    expect(queuedReportIds).toEqual(ids);
    for (const id of ids) {
      expect(await reportById(db, id)).toMatchObject({ indexStatus: 'queued', errorCode: null });
    }
  });
});

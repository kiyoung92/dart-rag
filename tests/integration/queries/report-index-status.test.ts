// P2-M2 P2-24: 상태 화면의 사업보고서 색인 지표
// - reportChunks: 현재 버전 ready 보고서의 chunk_count 합계 (대체됨·다른 상태는 제외)
// - reportIndexProgress: 현재 버전 indexing 보고서의 임베딩 진행 {embedded, total} (색인 중이 없으면 {0,0})
// - reportIndexFailures: 관리자 전용 (방문자 null), 현재 failed 만, updated_at DESC · id DESC, 최대 50건,
//   retryable = 원문 fetched, corpName 은 회사 마스터 → 없으면 corp_code, errorLabel 은 고정 한국어(모르는 코드는 그대로)
// - 방문자 DTO/JSON 에는 rcept_no·회사·오류 코드가 없다 (ADR-047)
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { reportChunk } from '@/db/schema/reports';
import {
  REPORT_INDEX_ERROR_LABELS,
  REINDEX_SUCCESS_MESSAGE,
  reportIndexErrorLabel,
  type ReportIndexErrorCode,
} from '@/server/contracts';
import {
  REPORT_INDEX_FAILURES_LIMIT,
  getStatus,
  readPipelineStatus,
  readReportIndexFailures,
} from '@/server/queries/status';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { seedIndexableReport } from '../../support/report-index';
import { REPORT_START } from '../../support/reports';
import { installWebDeps, uninstallWebDeps } from '../../support/web';

const { db, close } = createTestDb();
const clock = createFakeClock(REPORT_START);

beforeEach(async () => {
  clock.set(REPORT_START);
  await truncateAll(db);
  await installWebDeps({ db, clock });
});
afterEach(() => uninstallWebDeps());
afterAll(async () => close());

let seq = 0;
async function addReport(o: Parameters<typeof seedIndexableReport>[2] = {}) {
  seq += 1;
  return seedIndexableReport(db, clock, {
    rceptNo: `2026041${String(seq).padStart(7, '0')}`,
    fiscalPeriod: `${1900 + seq}.12`,
    files: {},
    ...o,
  });
}
async function makeReady(id: number, chunkCount: number) {
  await db.execute(sql`
    UPDATE report SET index_status = 'ready', chunk_count = ${chunkCount}, chunker_version = 1,
                      embed_model = 'bge-m3', indexed_at = now() WHERE id = ${id}`);
}
/** 청크 n개 시드 (embedded 개는 임베딩 완료) */
async function addChunks(reportId: number, n: number, embedded: number) {
  const rows = Array.from({ length: n }, (_, i) => ({
    reportId,
    chunkNo: i,
    fileName: 'a.xml',
    startSeq: i,
    endSeq: i,
    headingPath: [] as string[],
    tableContext: null,
    body: `본문 ${i}`,
  }));
  await db.insert(reportChunk).values(rows);
  if (embedded > 0) {
    await db.execute(sql`
      UPDATE report_chunk SET embedding = array_fill(0.1::float4, ARRAY[1024])::vector,
             embedding_model = 'bge-m3', embedded_at = now()
      WHERE report_id = ${reportId} AND chunk_no < ${embedded}`);
  }
}
/** indexing 보고서: embed_model 은 목표 모델이다 (진행률은 이 모델로 임베딩된 청크만 센다, F2) */
async function addIndexing(model: string | null = 'bge-m3') {
  const r = await addReport({ indexStatus: 'indexing' });
  await db.execute(sql`UPDATE report SET embed_model = ${model} WHERE id = ${r.reportId}`);
  return r;
}
const setUpdatedAt = (id: number, iso: string) =>
  db.execute(sql`UPDATE report SET updated_at = ${iso}::timestamptz WHERE id = ${id}`);

describe('readPipelineStatus: reportChunks', () => {
  it('빈 DB 는 0', async () => {
    const p = await readPipelineStatus(db);
    expect(p.reportChunks).toBe(0);
    expect(p.reportIndexProgress).toEqual({ embedded: 0, total: 0 });
  });

  it('현재 버전 ready 보고서의 chunk_count 합계다 (queued·indexing·failed·대체됨은 제외)', async () => {
    const a = await addReport();
    const b = await addReport();
    const old = await addReport({ isCurrent: false });
    const idx = await addReport({ indexStatus: 'indexing' });
    const failed = await addReport({ indexStatus: 'failed', errorCode: 'embedding_unavailable' });
    await makeReady(a.reportId, 120);
    await makeReady(b.reportId, 30);
    await makeReady(old.reportId, 999);
    await db.execute(sql`UPDATE report SET chunk_count = 77 WHERE id = ${idx.reportId}`);
    await db.execute(sql`UPDATE report SET chunk_count = 55 WHERE id = ${failed.reportId}`);
    expect((await readPipelineStatus(db)).reportChunks).toBe(150);
  });

  it('합계는 숫자(number)이며 2^31 을 넘어도 정확하다', async () => {
    const a = await addReport();
    const b = await addReport();
    await makeReady(a.reportId, 2_000_000_000);
    await makeReady(b.reportId, 2_000_000_000);
    const p = await readPipelineStatus(db);
    expect(typeof p.reportChunks).toBe('number');
    expect(p.reportChunks).toBe(4_000_000_000);
  });
});

describe('readPipelineStatus: reportIndexProgress', () => {
  it('현재 indexing 보고서의 청크 중 임베딩 완료 수와 전체 수', async () => {
    const a = await addIndexing();
    const b = await addIndexing();
    await addChunks(a.reportId, 10, 4);
    await addChunks(b.reportId, 6, 6);
    expect((await readPipelineStatus(db)).reportIndexProgress).toEqual({ embedded: 10, total: 16 });
  });

  it('indexing 이 아니거나 대체된 보고서의 청크는 세지 않는다', async () => {
    const q = await addReport({ indexStatus: 'queued' });
    const old = await addReport({ indexStatus: 'indexing', isCurrent: false });
    const ready = await addReport();
    await makeReady(ready.reportId, 3);
    await addChunks(q.reportId, 5, 2);
    await addChunks(old.reportId, 7, 7);
    await addChunks(ready.reportId, 3, 3);
    expect((await readPipelineStatus(db)).reportIndexProgress).toEqual({ embedded: 0, total: 0 });
  });

  // F2: 모델 변경 재임베딩 중에는 옛 모델 벡터를 진행으로 세지 않는다
  it('F2: 목표 모델(report.embed_model)과 다른 모델로 임베딩된 청크는 진행에 세지 않고 전체 수에는 센다', async () => {
    const a = await addIndexing('bge-m3:v2'); // 목표 모델 = v2, 청크는 모두 옛 모델(bge-m3)
    await addChunks(a.reportId, 12, 12);
    expect((await readPipelineStatus(db)).reportIndexProgress).toEqual({ embedded: 0, total: 12 });
    // 일부를 목표 모델로 다시 임베딩하면 그만큼만 센다
    await db.execute(sql`
      UPDATE report_chunk SET embedding_model = 'bge-m3:v2', embedded_at = now()
      WHERE report_id = ${a.reportId} AND chunk_no < 5`);
    expect((await readPipelineStatus(db)).reportIndexProgress).toEqual({ embedded: 5, total: 12 });
  });

  it('F2: 보고서마다 목표 모델이 달라도 각자의 목표 모델 기준으로 합산한다', async () => {
    const a = await addIndexing('bge-m3');
    const b = await addIndexing('bge-m3:v2');
    await addChunks(a.reportId, 4, 3); // 목표 모델과 같음 → 3
    await addChunks(b.reportId, 6, 6); // 목표 모델과 다름 → 0
    expect((await readPipelineStatus(db)).reportIndexProgress).toEqual({ embedded: 3, total: 10 });
  });

  it('F2: embed_model 이 NULL 인 indexing(목표 모델 미기록)은 진행 0 으로 세고 오류를 내지 않는다', async () => {
    const a = await addIndexing(null);
    await addChunks(a.reportId, 5, 5);
    expect((await readPipelineStatus(db)).reportIndexProgress).toEqual({ embedded: 0, total: 5 });
  });

  it('청크를 아직 만들기 전의 indexing 은 {0,0}', async () => {
    await addReport({ indexStatus: 'indexing' });
    expect((await readPipelineStatus(db)).reportIndexProgress).toEqual({ embedded: 0, total: 0 });
  });
});

describe('readReportIndexFailures', () => {
  it('failed 현재 보고서만 돌려준다 (필드 전체)', async () => {
    const f = await addReport({ indexStatus: 'failed', errorCode: 'embedding_model_missing' });
    await addReport({
      indexStatus: 'failed',
      errorCode: 'embedding_unavailable',
      isCurrent: false,
    });
    await addReport({ indexStatus: 'queued' });
    await addReport({ indexStatus: 'waiting_source', docStatus: 'pending' });
    const ready = await addReport();
    await makeReady(ready.reportId, 1);
    const list = await readReportIndexFailures(db);
    expect(list).toEqual([
      {
        reportId: f.reportId,
        rceptNo: f.rceptNo,
        corpName: expect.any(String),
        fiscalPeriod: expect.stringMatching(/^\d{4}\.12$/),
        errorCode: 'embedding_model_missing',
        errorLabel: '임베딩 모델이 설치되지 않음',
        failedAt: clock.now().toISOString(),
        retryable: true,
      },
    ]);
    expect(list[0]!.corpName.length).toBeGreaterThan(0);
  });

  it('최근 실패 순(updated_at DESC), 같으면 id DESC 이다', async () => {
    const a = await addReport({ indexStatus: 'failed', errorCode: 'no_text' });
    const b = await addReport({ indexStatus: 'failed', errorCode: 'no_text' });
    const c = await addReport({ indexStatus: 'failed', errorCode: 'no_text' });
    const d = await addReport({ indexStatus: 'failed', errorCode: 'no_text' });
    await setUpdatedAt(a.reportId, '2026-03-03T05:00:00Z');
    await setUpdatedAt(b.reportId, '2026-03-03T03:00:00Z');
    await setUpdatedAt(c.reportId, '2026-03-03T03:00:00Z');
    await setUpdatedAt(d.reportId, '2026-03-03T01:00:00Z');
    const list = await readReportIndexFailures(db);
    expect(list.map((x) => x.reportId)).toEqual([a.reportId, c.reportId, b.reportId, d.reportId]);
    expect(list[0]!.failedAt).toBe('2026-03-03T05:00:00.000Z');
  });

  it(`최대 ${REPORT_INDEX_FAILURES_LIMIT}건이고 가장 최근 것부터 자른다`, async () => {
    expect(REPORT_INDEX_FAILURES_LIMIT).toBe(50);
    const ids: number[] = [];
    for (let i = 0; i < 53; i++) {
      const r = await addReport({ indexStatus: 'failed', errorCode: 'index_interrupted' });
      ids.push(r.reportId);
    }
    // 앞의 3건을 가장 오래된 것으로 만든다
    for (const id of ids.slice(0, 3)) await setUpdatedAt(id, '2026-03-01T00:00:00Z');
    const list = await readReportIndexFailures(db);
    expect(list).toHaveLength(50);
    for (const id of ids.slice(0, 3)) expect(list.map((x) => x.reportId)).not.toContain(id);
  });

  it('retryable 은 원문이 fetched 일 때만 true 다', async () => {
    const fetched = await addReport({ indexStatus: 'failed', errorCode: 'embedding_unavailable' });
    const missing = await addReport({
      indexStatus: 'failed',
      errorCode: 'dart_013',
      docStatus: 'not_found',
    });
    const extract = await addReport({
      indexStatus: 'failed',
      errorCode: 'zip_corrupt',
      docStatus: 'extract_failed',
    });
    const byId = new Map((await readReportIndexFailures(db)).map((x) => [x.reportId, x]));
    expect(byId.get(fetched.reportId)!.retryable).toBe(true);
    expect(byId.get(missing.reportId)!.retryable).toBe(false);
    expect(byId.get(extract.reportId)!.retryable).toBe(false);
  });

  it('원문 수집 실패 코드는 라벨 없이 코드 그대로 표시한다', async () => {
    await addReport({ indexStatus: 'failed', errorCode: 'dart_013', docStatus: 'not_found' });
    const [f] = await readReportIndexFailures(db);
    expect(f).toMatchObject({ errorCode: 'dart_013', errorLabel: 'dart_013' });
  });

  it('error_code 가 NULL 이면 "unknown" 으로 표시한다 (예외 없이)', async () => {
    const r = await addReport({ indexStatus: 'failed', errorCode: null });
    const [f] = await readReportIndexFailures(db);
    expect(f).toMatchObject({ reportId: r.reportId, errorCode: 'unknown', errorLabel: 'unknown' });
  });

  it('회사 마스터에 없으면 corp_code 를 회사명 자리에 쓴다', async () => {
    const r = await addReport({ indexStatus: 'failed', errorCode: 'no_text' });
    await db.execute(sql`UPDATE report SET corp_code = '99999999' WHERE id = ${r.reportId}`);
    const [f] = await readReportIndexFailures(db);
    expect(f!.corpName).toBe('99999999');
  });
});

describe('getStatus: 색인 실패 목록은 관리자 전용 (ADR-047)', () => {
  it('방문자는 null (빈 배열이 아니다), 관리자는 목록', async () => {
    const r = await addReport({ indexStatus: 'failed', errorCode: 'embedding_unavailable' });
    const visitor = await getStatus({ includeAdminDetails: false }, db);
    const admin = await getStatus({ includeAdminDetails: true }, db);
    expect(visitor.reportIndexFailures).toBeNull();
    expect(admin.reportIndexFailures).toHaveLength(1);
    expect(admin.reportIndexFailures![0]).toMatchObject({
      reportId: r.reportId,
      rceptNo: r.rceptNo,
      errorCode: 'embedding_unavailable',
    });
  });

  it('실패가 없으면 관리자는 빈 배열, 방문자는 null', async () => {
    expect((await getStatus({ includeAdminDetails: true }, db)).reportIndexFailures).toEqual([]);
    expect((await getStatus({ includeAdminDetails: false }, db)).reportIndexFailures).toBeNull();
  });

  it('방문자 DTO(JSON 전체)에 접수번호·오류 코드·회사명이 없고, 건수·청크 수·진행은 있다', async () => {
    const failed = await addReport({ indexStatus: 'failed', errorCode: 'embedding_model_missing' });
    const ready = await addReport();
    await makeReady(ready.reportId, 42);
    const idx = await addIndexing();
    await addChunks(idx.reportId, 4, 1);
    const visitor = await getStatus({ includeAdminDetails: false }, db);
    const json = JSON.stringify(visitor);
    expect(json).not.toContain(failed.rceptNo);
    expect(json).not.toContain(ready.rceptNo);
    expect(json).not.toContain(idx.rceptNo);
    expect(json).not.toContain('embedding_model_missing');
    expect(visitor.pipeline.reports).toMatchObject({ failed: 1, ready: 1, indexing: 1 });
    expect(visitor.pipeline.reportChunks).toBe(42);
    expect(visitor.pipeline.reportIndexProgress).toEqual({ embedded: 1, total: 4 });
  });

  it('방문자·관리자의 pipeline 은 같다 (색인 지표 포함)', async () => {
    const a = await addReport();
    await makeReady(a.reportId, 9);
    const idx = await addIndexing();
    await addChunks(idx.reportId, 3, 2);
    expect((await readPipelineStatus(db)).reportIndexProgress).toEqual({ embedded: 2, total: 3 });
    const visitor = await getStatus({ includeAdminDetails: false }, db);
    const admin = await getStatus({ includeAdminDetails: true }, db);
    expect(visitor.pipeline).toEqual(admin.pipeline);
  });
});

describe('계약 문구: reportIndexErrorLabel·REINDEX_SUCCESS_MESSAGE', () => {
  it('고정 오류 코드 5개 모두 한국어 라벨이 있고, 코드 값 자체가 라벨은 아니다', () => {
    const codes: ReportIndexErrorCode[] = [
      'embedding_unavailable',
      'embedding_model_missing',
      'embedding_invalid_response',
      'no_text',
      'index_interrupted',
    ];
    expect(Object.keys(REPORT_INDEX_ERROR_LABELS).sort()).toEqual([...codes].sort());
    for (const c of codes) {
      const label = reportIndexErrorLabel(c);
      expect(label).toMatch(/[가-힣]/);
      expect(label).not.toBe(c);
    }
  });

  it('모르는 코드·프로토타입 키는 코드 그대로 돌려준다', () => {
    for (const c of [
      'dart_013',
      'zip_corrupt',
      'unknown',
      '',
      'toString',
      '__proto__',
      'constructor',
    ]) {
      expect(reportIndexErrorLabel(c)).toBe(c);
    }
  });

  it('재색인 성공 안내 문구', () => {
    expect(REINDEX_SUCCESS_MESSAGE).toBe('재색인 작업을 등록했습니다. 워커가 곧 실행합니다.');
  });
});

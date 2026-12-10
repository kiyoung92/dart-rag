// M6-5 / M6-25 (Q6): 상태 화면의 "문서·요약" 집계와 보관 중인 원문 ZIP 총량
// P2-M1 (M1-10): 사업보고서 색인 상태별 건수(현재 버전만, 모든 키 0 채움)와 대체된 이전 버전 수, 방문자·관리자 동일, 식별자 비노출
// - 상태별 건수는 시드와 같다 (모든 상태 키가 0 으로 채워짐)
// - ZIP 바이트·개수는 zip_bytes 가 NULL 이 아닌 행만 센다 (zip_size 합계, TOAST 값을 읽지 않음)
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { filingDocument, type FilingDocumentStatus } from '@/db/schema/documents';
import { filingSummary, type SummaryStatusValue } from '@/db/schema/summaries';
import { report, type ReportIndexStatus } from '@/db/schema/reports';
import {
  DOCUMENT_STATUS_KEYS,
  REPORT_INDEX_STATUS_KEYS,
  REPORT_INDEX_STATUS_LABELS,
  SUMMARY_STATUS_KEYS,
} from '@/server/contracts';
import { getStatus, readPipelineStatus } from '@/server/queries/status';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { seedAlert } from '../../support/slack';
import { installWebDeps, uninstallWebDeps } from '../../support/web';

const { db, close } = createTestDb();
const clock = createFakeClock('2026-12-10T01:00:00.000Z');

beforeEach(async () => {
  clock.set('2026-12-10T01:00:00.000Z');
  await truncateAll(db);
  await installWebDeps({ db, clock });
});
afterEach(() => uninstallWebDeps());
afterAll(async () => close());

async function addDoc(
  status: FilingDocumentStatus,
  zip: { bytes: Buffer | null; size?: number | null } = { bytes: null },
) {
  const { rceptNo } = await seedAlert(db, clock);
  await db.insert(filingDocument).values({
    rceptNo,
    status,
    ...(zip.bytes ? { zipBytes: zip.bytes, zipSize: zip.size ?? zip.bytes.length } : {}),
  });
  return rceptNo;
}

async function addSummary(status: SummaryStatusValue) {
  const { rceptNo } = await seedAlert(db, clock);
  await db.insert(filingSummary).values({ rceptNo, status, createdAt: clock.now() });
  return rceptNo;
}

describe('readPipelineStatus (M6-5)', () => {
  it('빈 DB: 모든 상태 키가 0 이고 ZIP 은 0바이트·0개', async () => {
    const p = await readPipelineStatus(db);
    expect(Object.keys(p.documents).sort()).toEqual([...DOCUMENT_STATUS_KEYS].sort());
    expect(Object.keys(p.summaries).sort()).toEqual([...SUMMARY_STATUS_KEYS].sort());
    for (const k of DOCUMENT_STATUS_KEYS) expect(p.documents[k], k).toBe(0);
    for (const k of SUMMARY_STATUS_KEYS) expect(p.summaries[k], k).toBe(0);
    expect(p.zipStoredBytes).toBe(0);
    expect(p.zipStoredCount).toBe(0);
  });

  it('문서 상태별 건수가 시드와 같다 (다섯 상태 모두, 다른 상태는 0)', async () => {
    const plan: Array<[FilingDocumentStatus, number]> = [
      ['pending', 3],
      ['fetched', 2],
      ['not_found', 4],
      ['extract_failed', 1],
      ['deferred_cap', 5],
    ];
    for (const [status, n] of plan) for (let i = 0; i < n; i++) await addDoc(status);
    const p = await readPipelineStatus(db);
    expect(p.documents).toEqual({
      pending: 3,
      fetched: 2,
      not_found: 4,
      extract_failed: 1,
      deferred_cap: 5,
    });
  });

  it('요약 상태별 건수가 시드와 같다 (아홉 상태 모두)', async () => {
    const plan: Array<[SummaryStatusValue, number]> = [
      ['queued', 1],
      ['waiting_source', 2],
      ['generating', 3],
      ['ready', 4],
      ['no_source', 5],
      ['validation_failed', 6],
      ['cap_exceeded', 7],
      ['failed', 8],
      ['disabled', 9],
    ];
    for (const [status, n] of plan) for (let i = 0; i < n; i++) await addSummary(status);
    const p = await readPipelineStatus(db);
    expect(p.summaries).toEqual({
      queued: 1,
      waiting_source: 2,
      generating: 3,
      ready: 4,
      no_source: 5,
      validation_failed: 6,
      cap_exceeded: 7,
      failed: 8,
      disabled: 9,
    });
  });

  it('M6-25: ZIP 총량은 zip_bytes 가 있는 행의 zip_size 합계이고 NULL 행(비워진 ZIP)은 제외된다', async () => {
    await addDoc('fetched', { bytes: Buffer.alloc(1000, 1) });
    await addDoc('fetched', { bytes: Buffer.alloc(2500, 2) });
    await addDoc('pending', { bytes: Buffer.alloc(40, 3) });
    // zip_size 만 남고 zip_bytes 가 비워진 행(보관 정리 후)은 합계에 들어가지 않는다
    const cleared = await addDoc('fetched', { bytes: Buffer.alloc(10, 4) });
    await db.execute(sql`UPDATE filing_document SET zip_bytes = NULL WHERE rcept_no = ${cleared}`);
    await addDoc('not_found'); // ZIP 자체가 없는 행
    const p = await readPipelineStatus(db);
    expect(p.zipStoredBytes).toBe(1000 + 2500 + 40);
    expect(p.zipStoredCount).toBe(3);
  });

  it('M6-25: 합계가 2^31 을 넘어도 숫자로 정확히 합산된다 (zip_size 는 int, 합계는 bigint → number)', async () => {
    for (let i = 0; i < 3; i++) {
      await addDoc('fetched', { bytes: Buffer.alloc(8, 1), size: 1_500_000_000 });
    }
    const p = await readPipelineStatus(db);
    expect(p.zipStoredBytes).toBe(4_500_000_000);
    expect(p.zipStoredCount).toBe(3);
  });
});

let reportSeq = 0;
/** 보고서 행(원문 행 포함). 같은 (회사, 사업연도)의 현재 버전은 1개이므로 현재 버전마다 서로 다른 사업연도를 쓴다 */
async function addReport(
  status: ReportIndexStatus,
  o: { isCurrent?: boolean; zip?: Buffer; period?: string; chunkCount?: number } = {},
) {
  reportSeq += 1;
  const { rceptNo } = await seedAlert(db, clock, { reportNm: '사업보고서 (2024.12)' });
  await db.insert(filingDocument).values({
    rceptNo,
    status: status === 'queued' ? 'fetched' : 'pending',
    ...(o.zip ? { zipBytes: o.zip, zipSize: o.zip.length } : {}),
  });
  const year = 1900 + reportSeq; // 현재 버전은 (corp, period) 당 1개
  await db.insert(report).values({
    rceptNo,
    corpCode: '00000001',
    fiscalPeriod: o.period ?? `${year}.12`,
    isCurrent: o.isCurrent ?? true,
    indexStatus: status,
    errorCode: status === 'failed' ? 'dart_013' : null,
    discoveredAt: clock.now(),
    updatedAt: clock.now(),
    supersededAt: o.isCurrent === false ? clock.now() : null,
    // ready 는 색인 메타데이터가 있어야 한다 (0008 의 report_ready_chk)
    ...(status === 'ready'
      ? { chunkCount: o.chunkCount ?? 1, embedModel: 'bge-m3', indexedAt: clock.now() }
      : {}),
  });
  return rceptNo;
}

describe('readPipelineStatus: 사업보고서 색인 (P2-M1, M1-10)', () => {
  it('빈 DB: 5개 키가 모두 0 이고 대체된 이전 버전도 0', async () => {
    const p = await readPipelineStatus(db);
    expect(Object.keys(p.reports).sort()).toEqual([...REPORT_INDEX_STATUS_KEYS].sort());
    expect(REPORT_INDEX_STATUS_KEYS).toEqual([
      'waiting_source',
      'queued',
      'indexing',
      'ready',
      'failed',
    ]);
    for (const k of REPORT_INDEX_STATUS_KEYS) expect(p.reports[k], k).toBe(0);
    expect(p.reportsSuperseded).toBe(0);
  });

  it('라벨은 닫힌 집합의 모든 키에 한국어로 있다', () => {
    expect(REPORT_INDEX_STATUS_LABELS).toEqual({
      waiting_source: '원문 대기',
      queued: '색인 대기',
      indexing: '색인 중',
      ready: '질의 가능',
      failed: '실패',
    });
  });

  it('현재 버전만 상태별로 세고 이전(대체된) 버전은 reportsSuperseded 로만 센다', async () => {
    const plan: Array<[ReportIndexStatus, number]> = [
      ['waiting_source', 3],
      ['queued', 2],
      ['failed', 1],
    ];
    for (const [status, n] of plan) for (let i = 0; i < n; i++) await addReport(status);
    // 이전 버전: 상태와 무관하게 대체된 건수에만 들어간다
    await addReport('waiting_source', { isCurrent: false, period: '1900.12' });
    await addReport('queued', { isCurrent: false, period: '1900.12' });
    await addReport('failed', { isCurrent: false, period: '1900.12' });
    const p = await readPipelineStatus(db);
    expect(p.reports).toEqual({
      waiting_source: 3,
      queued: 2,
      indexing: 0,
      ready: 0,
      failed: 1,
    });
    expect(p.reportsSuperseded).toBe(3);
  });

  it('indexing·ready 도 센다', async () => {
    await addReport('indexing');
    await addReport('ready');
    await addReport('ready');
    const p = await readPipelineStatus(db);
    expect(p.reports).toMatchObject({ indexing: 1, ready: 2 });
  });

  it('보고서 원문도 "원문 수집" 건수와 ZIP 총량에 포함된다 (실제 수집·디스크 사용량)', async () => {
    await addReport('queued', { zip: Buffer.alloc(700, 1) });
    await addDoc('fetched', { bytes: Buffer.alloc(300, 2) });
    const p = await readPipelineStatus(db);
    expect(p.documents.fetched).toBe(2);
    expect(p.zipStoredBytes).toBe(1000);
    expect(p.zipStoredCount).toBe(2);
  });

  it('집계에는 건수뿐이다: 접수번호·회사 코드·오류 코드가 DTO 에 없다', async () => {
    const no = await addReport('failed');
    const p = await readPipelineStatus(db);
    const json = JSON.stringify(p);
    expect(json).not.toContain(no);
    expect(json).not.toContain('00000001');
    expect(json).not.toContain('dart_013');
    expect(Object.values(p.reports).every((n) => Number.isInteger(n))).toBe(true);
  });

  it('방문자·관리자가 같은 보고서 집계를 받는다', async () => {
    await addReport('waiting_source');
    await addReport('failed');
    await addReport('queued', { isCurrent: false, period: '1900.12' });
    const visitor = await getStatus({ includeAdminDetails: false }, db);
    const admin = await getStatus({ includeAdminDetails: true }, db);
    expect(visitor.pipeline.reports).toEqual(admin.pipeline.reports);
    expect(visitor.pipeline.reportsSuperseded).toBe(1);
    expect(admin.pipeline.reportsSuperseded).toBe(1);
    expect(visitor.pipeline.reports.waiting_source).toBe(1);
    expect(visitor.pipeline.reports.failed).toBe(1);
  });
});

describe('getStatus().pipeline (방문자도 보는 공개 집계)', () => {
  it('방문자·관리자 모두 같은 집계를 받는다', async () => {
    await addDoc('fetched', { bytes: Buffer.alloc(100, 1) });
    await addSummary('ready');
    const visitor = await getStatus({ includeAdminDetails: false }, db);
    const admin = await getStatus({ includeAdminDetails: true }, db);
    expect(visitor.pipeline).toEqual(admin.pipeline);
    expect(visitor.pipeline.documents.fetched).toBe(1);
    expect(visitor.pipeline.summaries.ready).toBe(1);
    expect(visitor.pipeline.zipStoredBytes).toBe(100);
  });
});

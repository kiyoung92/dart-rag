// M6-5 / M6-25 (Q6): 상태 화면의 "문서·요약" 집계와 보관 중인 원문 ZIP 총량
// - 상태별 건수는 시드와 같다 (모든 상태 키가 0 으로 채워짐)
// - ZIP 바이트·개수는 zip_bytes 가 NULL 이 아닌 행만 센다 (zip_size 합계, TOAST 값을 읽지 않음)
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { filingDocument, type FilingDocumentStatus } from '@/db/schema/documents';
import { filingSummary, type SummaryStatusValue } from '@/db/schema/summaries';
import { DOCUMENT_STATUS_KEYS, SUMMARY_STATUS_KEYS } from '@/server/contracts';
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

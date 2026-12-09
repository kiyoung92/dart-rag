// M6-20 (DB 2): persistExtraction 은 문서 행을 FOR UPDATE 로 잠그고 상태를 다시 확인한다.
// - 같은 공시를 동시에 수집해도 파일·문단 행 집합은 하나로 일관되고 PK 오류가 새어 나오지 않는다 (summary.generate 도 1건)
// - 다운로드 중에 sweep 이 포기(not_found/abandoned)한 문서는 늦게 끝난 수집이 덮어쓰지 않는다
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runDocumentFetch, type DocumentFetchContext } from '@/core/documents/fetch';
import { markWorkerProcess } from '@/core/llm/runtime';
import { clearRegisteredSecrets } from '@/core/shared/logger';
import { SUMMARY_ABANDON_MS, sweepSummaries } from '@/core/summaries/sweep';
import { filingDocument } from '@/db/schema/documents';
import { createCapturedLogger } from '../../support/capture-logger';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { validZip } from '../../support/document-zip';
import {
  DOCUMENT_CFG,
  documentOf,
  filesOf,
  jobsOf,
  paragraphsOf,
  seedSummaryAlert,
  summaryOf,
} from '../../support/summary-pipeline';
import { createGate } from '../../support/summary-fixtures';

const { db, close } = createTestDb({ max: 10 });
const START = '2026-03-03T01:00:00.000Z';
const clock = createFakeClock(START);

beforeAll(() => markWorkerProcess());
beforeEach(async () => {
  clearRegisteredSecrets();
  clock.set(START);
  await truncateAll(db);
});
afterAll(async () => close());

function gatedContext(gate: ReturnType<typeof createGate>, started: { n: number }) {
  const captured = createCapturedLogger();
  const ctx: DocumentFetchContext = {
    db,
    clock,
    logger: captured.logger,
    job: { attempts: 1, maxAttempts: 9 },
    client: {
      downloadDocument: async () => {
        started.n += 1;
        await gate.promise;
        return validZip();
      },
    },
  };
  return { ctx, captured };
}

describe('M6-20: 같은 공시 동시 수집', () => {
  it('두 수집이 동시에 끝나도 오류 없이 하나만 저장하고 나머지는 persist_skipped 로 물러난다', async () => {
    const { rceptNo } = await seedSummaryAlert(db, clock);
    const gate = createGate();
    const started = { n: 0 };
    const a = gatedContext(gate, started);
    const b = gatedContext(gate, started);
    const pa = runDocumentFetch(a.ctx, rceptNo, DOCUMENT_CFG);
    const pb = runDocumentFetch(b.ctx, rceptNo, DOCUMENT_CFG);
    // 둘 다 상태(pending)를 읽고 다운로드에 진입한 뒤 동시에 풀어 준다
    while (started.n < 2) await new Promise((r) => setTimeout(r, 5));
    gate.release();
    await expect(Promise.all([pa, pb])).resolves.toEqual([undefined, undefined]);

    const all = [...a.captured.records, ...b.captured.records];
    expect(all.filter((r) => r.msg === 'document.fetched')).toHaveLength(1);
    const skipped = all.filter((r) => r.msg === 'document.persist_skipped');
    expect(skipped).toHaveLength(1);
    expect(skipped[0]).toMatchObject({ rceptNo, status: 'fetched' });

    // 파일·문단 행 집합은 정확히 한 번 저장된 결과와 같다 (중복·누락 없음)
    const doc = (await documentOf(db, rceptNo))!;
    expect(doc.status).toBe('fetched');
    const files = await filesOf(db, rceptNo);
    expect(files).toHaveLength(1);
    const paras = await paragraphsOf(db, rceptNo);
    expect(paras.length).toBeGreaterThanOrEqual(6);
    expect(paras.map((p) => p.seq)).toEqual(paras.map((_p, i) => i));
    expect(new Set(paras.map((p) => p.paraId)).size).toBe(paras.length);
    expect((await summaryOf(db, rceptNo))!.status).toBe('queued');
    expect(await jobsOf(db, 'summary.generate')).toHaveLength(1);
  });
});

describe('M6-20: 다운로드 중에 sweep 이 포기한 문서', () => {
  it('늦게 끝난 수집은 not_found(abandoned) 를 덮어쓰지 않는다 (파일·문단 없음, 요약은 no_source 유지)', async () => {
    const createdAt = new Date(clock.now().getTime() - SUMMARY_ABANDON_MS - 3_600_000);
    const { rceptNo } = await seedSummaryAlert(db, clock, { createdAt });
    const gate = createGate();
    const started = { n: 0 };
    const f = gatedContext(gate, started);
    const run = runDocumentFetch(f.ctx, rceptNo, DOCUMENT_CFG);
    while (started.n < 1) await new Promise((r) => setTimeout(r, 5));

    // 다운로드 대기 중에 정리가 72시간 넘은 요약을 포기한다 (document.fetch 작업 행이 없는 직접 호출이라 대상이 된다)
    const swept = await sweepSummaries(db, clock.now());
    expect(swept.abandoned).toBe(1);
    expect((await documentOf(db, rceptNo))!).toMatchObject({
      status: 'not_found',
      error: 'abandoned',
    });
    expect((await summaryOf(db, rceptNo))!).toMatchObject({
      status: 'no_source',
      errorClass: 'abandoned',
    });

    gate.release();
    await run;
    expect(f.captured.records.some((r) => r.msg === 'document.fetched')).toBe(false);
    expect(f.captured.records.find((r) => r.msg === 'document.persist_skipped')).toMatchObject({
      rceptNo,
      status: 'not_found',
    });

    const doc = (await documentOf(db, rceptNo))!;
    expect(doc.status).toBe('not_found');
    expect(doc.error).toBe('abandoned');
    expect(await filesOf(db, rceptNo)).toHaveLength(0);
    expect(await paragraphsOf(db, rceptNo)).toHaveLength(0);
    expect((await summaryOf(db, rceptNo))!.status).toBe('no_source');
    expect(await jobsOf(db, 'summary.generate')).toHaveLength(0);
    // zip 바이트도 저장되지 않는다 (저장 트랜잭션 전체가 건너뛰어졌다)
    const row = (
      await db.select().from(filingDocument).where(eq(filingDocument.rceptNo, rceptNo))
    )[0]!;
    expect(row.zipBytes).toBeNull();
  });
});

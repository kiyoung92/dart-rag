// M6 이월(DB LOW 1): 요약 정리 3단계(sweepSummaries)와 실제 원문 저장(runDocumentFetch → persistExtraction)이
// 같은 공시들을 두고 겹쳐 돌아도 교착(40P01)이 나지 않고, 공시마다 정확히 한 결과로 끝난다.
// - 두 트랜잭션 모두 filing_document → filing_summary 순으로 잠근다 (정리는 rcept_no 순 FOR UPDATE). 이 테스트는 그 순서의 회귀 보증이다.
// - 매 라운드: 포기 시한이 지난 공시 K 건 + K 건의 실제 수집(다운로드 게이트)을 섞인 순서·짧은 지연으로 풀고 정리를 두 번 겹쳐 돌린다.
// - 결과는 (a) 수집이 이김: fetched + 파일·문단 + 요약 queued + summary.generate 1건, 또는
//   (b) 정리가 이김: not_found(abandoned) + 파일·문단 없음 + 요약 no_source + persist_skipped 로그. 섞인 상태는 없다.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runDocumentFetch, type DocumentFetchContext } from '@/core/documents/fetch';
import { markWorkerProcess } from '@/core/llm/runtime';
import { clearRegisteredSecrets } from '@/core/shared/logger';
import { SUMMARY_ABANDON_MS, sweepSummaries } from '@/core/summaries/sweep';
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
const ROUNDS = 25;
const K = 6;

beforeAll(() => markWorkerProcess());
beforeEach(async () => {
  clearRegisteredSecrets();
  clock.set(START);
  await truncateAll(db);
});
afterAll(async () => close());

/** 재현 가능한 의사 난수 (라운드별 해제 순서·지연). 타이밍 자체는 실행마다 다르다 */
function prng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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

function describeRejection(r: PromiseRejectedResult): string {
  const e = r.reason as { code?: string; message?: string; cause?: { code?: string } };
  return `code=${e?.code ?? e?.cause?.code ?? '?'} ${String(e?.message ?? r.reason).slice(0, 300)}`;
}

describe('M6 이월: 정리 3단계 × 실제 원문 저장 교착 스모크', () => {
  it(`${ROUNDS}회 × ${K}건: 40P01 없이 모두 끝나고 공시마다 한 결과로 일관된다`, async () => {
    const rand = prng(0x5eed);
    const tally = { fetched: 0, abandoned: 0 };

    for (let round = 0; round < ROUNDS; round++) {
      await truncateAll(db);
      clearRegisteredSecrets();
      clock.set(START);
      const createdAt = new Date(clock.now().getTime() - SUMMARY_ABANDON_MS - 3_600_000);
      const rcepts: string[] = [];
      for (let i = 0; i < K; i++)
        rcepts.push((await seedSummaryAlert(db, clock, { createdAt })).rceptNo);

      const started = { n: 0 };
      const gates = rcepts.map(() => createGate());
      const fetchers = rcepts.map((_r, i) => gatedContext(gates[i]!, started));
      const runs = rcepts.map((r, i) => runDocumentFetch(fetchers[i]!.ctx, r, DOCUMENT_CFG));
      // 모든 수집이 상태(pending)를 읽고 다운로드에 들어간 뒤에 시작한다
      while (started.n < K) await sleep(2);

      const order = [...gates.keys()].sort(() => rand() - 0.5);
      const sweeps: Array<Promise<unknown>> = [];
      for (const [n, idx] of order.entries()) {
        // 정리를 풀기 전·중간에 한 번씩 겹쳐 돌려 잠금 끼어들기 순서를 바꾼다
        if (n === 0 || n === Math.floor(K / 2)) sweeps.push(sweepSummaries(db, clock.now()));
        gates[idx]!.release();
        await sleep(Math.floor(rand() * 6));
      }

      const settled = await Promise.allSettled([...runs, ...sweeps]);
      const rejected = settled.filter((s): s is PromiseRejectedResult => s.status === 'rejected');
      expect(
        rejected.map(describeRejection),
        `라운드 ${round}: 거부된 작업 (40P01 은 교착)`,
      ).toEqual([]);

      for (const [i, rceptNo] of rcepts.entries()) {
        const where = `라운드 ${round} ${rceptNo}`;
        const doc = (await documentOf(db, rceptNo))!;
        const summary = (await summaryOf(db, rceptNo))!;
        const files = await filesOf(db, rceptNo);
        const paras = await paragraphsOf(db, rceptNo);
        const genJobs = (await jobsOf(db, 'summary.generate')).filter((j) =>
          String(j.dedupeKey).endsWith(rceptNo),
        );
        if (doc.status === 'fetched') {
          tally.fetched += 1;
          expect(summary.status, `${where} 요약`).toBe('queued');
          expect(files, `${where} 파일`).toHaveLength(1);
          expect(paras.length, `${where} 문단`).toBeGreaterThanOrEqual(6);
          expect(genJobs, `${where} summary.generate`).toHaveLength(1);
        } else {
          tally.abandoned += 1;
          expect(doc, `${where} 문서`).toMatchObject({ status: 'not_found', error: 'abandoned' });
          expect(summary, `${where} 요약`).toMatchObject({
            status: 'no_source',
            errorClass: 'abandoned',
          });
          expect(files, `${where} 파일`).toHaveLength(0);
          expect(paras, `${where} 문단`).toHaveLength(0);
          expect(genJobs, `${where} summary.generate`).toHaveLength(0);
          const skipped = fetchers[i]!.captured.records.filter(
            (r) => r.msg === 'document.persist_skipped',
          );
          expect(skipped, `${where} persist_skipped 로그`).toHaveLength(1);
        }
      }
    }
    // 전 라운드의 모든 공시가 둘 중 한 결과로 끝났다 (어느 쪽이 이겼는지는 타이밍에 따라 다르다)
    expect(tally.fetched + tally.abandoned).toBe(ROUNDS * K);
    console.info(`sweep×persist 결과 분포: fetched=${tally.fetched} abandoned=${tally.abandoned}`);
  });
});

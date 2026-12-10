// P2-M2 M2-4~M2-6, M2-9: report.index 작업 — 청크 만들기, 단위(unit)별 임베딩과 양보, ready 보장, 재실행 멱등, 이어서 실행,
// 고정 실패 코드, 대체(supersession)·재추출 무효화, 취소(리스 상실), 로그·last_error 위생.
// 실제 Ollama 호출은 없다: 임베딩은 FakeFetch(실제 embedOllama 경유) 또는 주입한 embed 함수로만 일어난다.
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { EmbedFn } from '@/core/llm/embed-ollama';
import { getJob } from '@/core/jobs/queue';
import { clearRegisteredSecrets } from '@/core/shared/logger';
import { CHUNKER_VERSION, buildEmbedText, chunkReport } from '@/core/reports/chunk';
import {
  REPORT_INDEX_ABORTED_MESSAGE,
  REPORT_INDEX_RETRY_MESSAGE,
  REPORT_INDEX_UNIT_CHUNKS,
  REPORT_INDEX_VERIFY_MESSAGE,
  runReportIndexUnit,
} from '@/core/reports/index-job';
import { RetryJobError, YIELD_JOB } from '@/core/jobs/runner';
import { createFakeClock } from '../../support/clock';
import { createCapturedLogger } from '../../support/capture-logger';
import { createTestDb, truncateAll } from '../../support/db';
import {
  OLLAMA_BASE,
  connRefused,
  createEmbedFake,
  embedBody,
  fakeVector,
} from '../../support/embed-fixtures';
import { jsonResponse, textResponse } from '../../support/fake-fetch';
import { hangingFetch } from '../../support/llm-fixtures';
import {
  DEFAULT_DOC,
  chunkStats,
  chunksOf,
  createIndexHarness,
  embeddedAtSnapshot,
  indexJobs,
  reportById,
  seedIndexableReport,
} from '../../support/report-index';
import { extractedChunkInput } from '../../support/report-doc';
import { REPORT_START } from '../../support/reports';

const { db, close } = createTestDb();
const clock = createFakeClock(REPORT_START);
const MIN = 60_000;

beforeEach(async () => {
  clearRegisteredSecrets();
  clock.set(REPORT_START);
  await truncateAll(db);
});
afterAll(async () => close());

/** 시드 문서에서 기대하는 청크 (순수 청커로 독립 계산) */
const expectedChunks = (files = DEFAULT_DOC) => chunkReport(extractedChunkInput(files));
const N = expectedChunks().length;

/** 큰 문서: 기본 단위(64)를 넘는다 */
const BIG_DOC = {
  '20260310000001.xml': {
    parts: 3,
    sectionsPerPart: 3,
    parasPerSection: 8,
    paraChars: 600,
    tableRows: 3,
  },
};

const onlyJob = async () => {
  const rows = await indexJobs(db);
  expect(rows).toHaveLength(1);
  return rows[0]!;
};

/** 모든 단위가 끝날 때까지 실행한다 (실패·재시도 없는 경로) */
async function runToEnd(h: ReturnType<typeof createIndexHarness>) {
  let runs = 0;
  for (;;) {
    if ((await h.run()) === 'idle') return runs;
    runs += 1;
    if (runs > 100) throw new Error('끝나지 않습니다');
  }
}

describe('시드 전제', () => {
  it('합성 문서는 단위 8 로 여러 번 나눠지는 크기이고, 큰 문서는 기본 단위(64)를 넘는다', () => {
    expect(N).toBeGreaterThan(16);
    expect(Math.ceil(N / 8)).toBeGreaterThan(2);
    expect(expectedChunks(BIG_DOC).length).toBeGreaterThan(REPORT_INDEX_UNIT_CHUNKS);
    expect(REPORT_INDEX_UNIT_CHUNKS).toBe(64);
  });
});

describe('M2-4: queued → indexing → ready (단위별 양보)', () => {
  it('단위 8 로 실행하면 여러 번 양보한 뒤 ready: 모든 청크가 1024차원 임베딩과 현재 모델을 갖고 chunk_count 가 행 수와 같다', async () => {
    const { reportId } = await seedIndexableReport(db, clock);
    const h = createIndexHarness({ db, clock, unitChunks: 8 });
    await h.enqueue(reportId);
    const statuses: string[] = [];
    let runs = 0;
    while ((await h.run()) !== 'idle') {
      runs += 1;
      const r = await reportById(db, reportId);
      statuses.push(r.indexStatus);
      // ready 는 모든 청크에 현재 모델 임베딩이 있을 때만이다 (P2-7)
      if (r.indexStatus === 'ready') {
        const s = await chunkStats(db, reportId);
        expect(s.embedded).toBe(s.total);
      }
    }
    const units = Math.ceil(N / 8);
    expect(runs).toBe(units);
    // 마지막 실행 전까지는 indexing, 마지막에 ready
    expect(statuses.slice(0, -1).every((s) => s === 'indexing')).toBe(true);
    expect(statuses.at(-1)).toBe('ready');

    const r = await reportById(db, reportId);
    expect(r).toMatchObject({
      indexStatus: 'ready',
      errorCode: null,
      chunkCount: N,
      chunkerVersion: CHUNKER_VERSION,
      embedModel: 'bge-m3',
    });
    expect(r.indexedAt).toEqual(clock.now());
    const s = await chunkStats(db, reportId);
    expect(s).toMatchObject({ total: N, embedded: N, models: ['bge-m3'], dims: [1024] });
    expect(r.chunkCount).toBe(s.total);

    // 양보 기록: 작업 1건, 실행 횟수만큼 attempts, 양보마다 max_attempts + 1
    const job = await onlyJob();
    expect(job).toMatchObject({
      status: 'succeeded',
      attempts: units,
      maxAttempts: 3 + (units - 1),
      priority: 0,
    });
    expect(h.captured.records.filter((x) => x.msg === 'job.yielded')).toHaveLength(units - 1);
    expect(h.captured.records.filter((x) => x.msg === 'job.succeeded')).toHaveLength(1);
    expect(h.captured.records.filter((x) => x.msg === 'report.index.ready')).toHaveLength(1);
  });

  it('HTTP 호출 수는 단위마다 ceil(n/16) 의 합이고 각 호출의 입력은 16개 이하이며 입력은 청크 순서의 임베딩 문장이다', async () => {
    const { reportId } = await seedIndexableReport(db, clock);
    const h = createIndexHarness({ db, clock, unitChunks: 8 });
    await h.enqueue(reportId);
    await runToEnd(h);
    const units = Math.ceil(N / 8);
    // 단위 8 < 배치 16 이므로 단위마다 1회
    expect(h.embedFake.embedCalls()).toHaveLength(units);
    const chunks = await chunksOf(db, reportId);
    const texts = chunks.map((c) =>
      buildEmbedText({ headingPath: c.headingPath, tableContext: c.tableContext, body: c.body }),
    );
    expect(h.embedFake.sentInputs()).toEqual(texts); // 중복·누락 없이 chunk_no 순서
    for (const c of h.embedFake.embedCalls()) {
      const n = (JSON.parse(c.body!) as { input: string[] }).input.length;
      expect(n).toBeGreaterThanOrEqual(1);
      expect(n).toBeLessThanOrEqual(16);
    }
    // 청크는 순수 청커의 결과와 같다 (문단 → 청크 변환이 DB 경유로도 같다)
    const exp = expectedChunks();
    expect(
      chunks.map((c) => [c.chunkNo, c.fileName, c.startSeq, c.endSeq, c.headingPath, c.body]),
    ).toEqual(exp.map((c) => [c.chunkNo, c.fileName, c.startSeq, c.endSeq, c.headingPath, c.body]));
    expect(chunks.map((c) => c.tableContext)).toEqual(exp.map((c) => c.tableContext));
  });

  it('저장된 벡터가 그 청크의 임베딩 문장에서 온 값이다 (순서 뒤바뀜 없음)', async () => {
    const { reportId } = await seedIndexableReport(db, clock);
    const h = createIndexHarness({ db, clock, unitChunks: 8 });
    await h.enqueue(reportId);
    await runToEnd(h);
    const res = await db.execute(sql`
      SELECT chunk_no, heading_path, table_context, body, embedding::text AS e
      FROM report_chunk WHERE report_id = ${reportId} ORDER BY chunk_no
    `);
    const rows = res.rows as Array<{
      chunk_no: number;
      heading_path: string[];
      table_context: string | null;
      body: string;
      e: string;
    }>;
    expect(rows).toHaveLength(N);
    for (const r of rows) {
      const stored = (JSON.parse(r.e) as number[]).slice(0, 8);
      const want = fakeVector(
        buildEmbedText({
          headingPath: r.heading_path,
          tableContext: r.table_context,
          body: r.body,
        }),
      ).slice(0, 8);
      stored.forEach((v, i) => expect(v).toBeCloseTo(want[i]!, 5));
    }
  });

  it('기본 단위(64)를 쓰는 큰 보고서: 64 + 나머지로 두 번 실행하고 호출 수는 단위별 ceil(n/16) 의 합이다', async () => {
    const { reportId } = await seedIndexableReport(db, clock, { files: BIG_DOC });
    const total = expectedChunks(BIG_DOC).length;
    const h = createIndexHarness({ db, clock });
    await h.enqueue(reportId);
    const runs = await runToEnd(h);
    expect(runs).toBe(Math.ceil(total / 64));
    expect(h.embedFake.embedCalls()).toHaveLength(
      Math.ceil(64 / 16) + Math.ceil((total - 64) / 16),
    );
    expect(h.embedFake.sentInputs()).toHaveLength(total);
    expect(new Set(h.embedFake.sentInputs()).size).toBe(total);
    expect(await reportById(db, reportId)).toMatchObject({
      indexStatus: 'ready',
      chunkCount: total,
    });
    // 단위 로그: 1번째 단위는 64개 임베딩, 남은 수가 맞다
    const unitLogs = h.captured.records.filter((x) => x.msg === 'report.index.unit');
    expect(unitLogs.map((l) => [l.embedded, l.remaining, l.batches])).toEqual([
      [64, total - 64, 4],
      [total - 64, 0, Math.ceil((total - 64) / 16)],
    ]);
  });

  it('남은 청크가 정확히 단위 크기이면 빈 실행 없이 마지막 단위에서 바로 ready 가 된다', async () => {
    const { reportId } = await seedIndexableReport(db, clock);
    const h = createIndexHarness({ db, clock, unitChunks: N });
    await h.enqueue(reportId);
    expect(await runToEnd(h)).toBe(1);
    expect((await reportById(db, reportId)).indexStatus).toBe('ready');
    expect((await onlyJob()).maxAttempts).toBe(3); // 양보 없음
  });

  it('청크는 첫 실행(준비)에서 한 번만 만들고 이후 단위에서 다시 만들지 않는다 (본문 표식 유지)', async () => {
    const { reportId } = await seedIndexableReport(db, clock);
    const h = createIndexHarness({ db, clock, unitChunks: 8 });
    await h.enqueue(reportId);
    expect(await h.run()).toBe('processed'); // 1단위
    await db.execute(
      sql`UPDATE report_chunk SET body = '표식 ' || body WHERE report_id = ${reportId} AND chunk_no = ${N - 1}`,
    );
    await runToEnd(h);
    const last = (await chunksOf(db, reportId)).at(-1)!;
    expect(last.body.startsWith('표식 ')).toBe(true);
    expect(await chunkStats(db, reportId)).toMatchObject({ total: N, embedded: N });
  });

  it('제목 병합: 첫 청크의 경로는 대분류 + 절 두 단계이고 제목만 있는 청크가 없다', async () => {
    const { reportId } = await seedIndexableReport(db, clock);
    const h = createIndexHarness({ db, clock });
    await h.enqueue(reportId);
    await runToEnd(h);
    const chunks = await chunksOf(db, reportId);
    expect(chunks[0]!.headingPath).toHaveLength(2);
    for (const c of chunks) {
      expect(
        c.body.split('\n').some((l) => /합성 본문|항목 \d/.test(l)),
        `청크 ${c.chunkNo}`,
      ).toBe(true);
    }
  });
});

describe('M2-4: 재실행 멱등 (P2-5)', () => {
  it('ready 인 보고서에 report.index 를 다시 등록해 실행하면 HTTP 0건·행 수·embedded_at·벡터 모두 그대로다', async () => {
    const { reportId } = await seedIndexableReport(db, clock);
    const h = createIndexHarness({ db, clock, unitChunks: 8 });
    await h.enqueue(reportId);
    await runToEnd(h);
    const before = await embeddedAtSnapshot(db, reportId);
    const callsBefore = h.embedFake.embedCalls().length;
    const reportBefore = await reportById(db, reportId);

    clock.advance(5 * MIN);
    const second = await h.enqueue(reportId);
    expect(second.deduped).toBe(false); // 이전 작업은 끝났으므로 새로 등록된다
    expect(await h.run()).toBe('processed');
    expect(await h.run()).toBe('idle');

    expect(h.embedFake.embedCalls()).toHaveLength(callsBefore); // 0건
    expect(await chunkStats(db, reportId)).toMatchObject({ total: N, embedded: N });
    expect(await embeddedAtSnapshot(db, reportId)).toEqual(before);
    expect(await reportById(db, reportId)).toEqual(reportBefore); // updated_at·indexed_at 도 그대로
    expect(
      h.captured.records.some((x) => x.msg === 'report.index.skipped' && x.status === 'ready'),
    ).toBe(true);
  });

  it('queued 로 되돌린 뒤에도(관리자 재색인 형태) 이미 임베딩된 청크는 다시 보내지 않고 청크를 다시 만들지 않으며 ready 로 끝난다', async () => {
    const { reportId } = await seedIndexableReport(db, clock);
    const h = createIndexHarness({ db, clock, unitChunks: 8 });
    await h.enqueue(reportId);
    await runToEnd(h);
    const before = await embeddedAtSnapshot(db, reportId);
    await db.execute(
      sql`UPDATE report_chunk SET body = '표식 ' || body WHERE report_id = ${reportId} AND chunk_no = 0`,
    );
    await db.execute(sql`UPDATE report SET index_status = 'queued' WHERE id = ${reportId}`);
    const callsBefore = h.embedFake.embedCalls().length;
    clock.advance(MIN);
    await h.enqueue(reportId);
    await runToEnd(h);
    expect(h.embedFake.embedCalls()).toHaveLength(callsBefore);
    expect((await embeddedAtSnapshot(db, reportId)).slice(1)).toEqual(before.slice(1));
    expect((await chunksOf(db, reportId))[0]!.body.startsWith('표식 ')).toBe(true); // 재청크 없음
    expect((await reportById(db, reportId)).indexStatus).toBe('ready');
    expect((await reportById(db, reportId)).indexedAt).toEqual(clock.now()); // ready 시각은 갱신된다
  });
});

describe('M2-4: 모델 변경은 제자리 재임베딩', () => {
  it('다른 모델로 다시 색인하면 새 행 없이 임베딩만 바꾸고 embed_model 이 새 모델이 된다', async () => {
    const { reportId } = await seedIndexableReport(db, clock);
    const h1 = createIndexHarness({ db, clock, unitChunks: 32 });
    await h1.enqueue(reportId);
    await runToEnd(h1);
    // 표식: 청크가 다시 만들어지면 사라진다
    await db.execute(
      sql`UPDATE report_chunk SET body = '표식 ' || body WHERE report_id = ${reportId} AND chunk_no = 3`,
    );
    const bodiesBefore = (await chunksOf(db, reportId)).map((c) => c.body);
    const embeddedBefore = await embeddedAtSnapshot(db, reportId);

    // 스윕이 하는 것과 같은 전이: ready → queued
    await db.execute(sql`UPDATE report SET index_status = 'queued' WHERE id = ${reportId}`);
    clock.advance(10 * MIN);
    const h2 = createIndexHarness({ db, clock, unitChunks: 32, embedModel: 'bge-m3:v2' });
    await h2.enqueue(reportId);
    await runToEnd(h2);

    expect(h2.embedFake.sentInputs()).toHaveLength(N); // 모든 청크를 새 모델로
    const s = await chunkStats(db, reportId);
    expect(s).toMatchObject({ total: N, embedded: N, models: ['bge-m3:v2'], dims: [1024] });
    expect((await chunksOf(db, reportId)).map((c) => c.body)).toEqual(bodiesBefore); // 행·본문 그대로
    expect(await embeddedAtSnapshot(db, reportId)).not.toEqual(embeddedBefore);
    expect(await reportById(db, reportId)).toMatchObject({
      indexStatus: 'ready',
      embedModel: 'bge-m3:v2',
      chunkCount: N,
    });
  });
});

describe('M2-5: 이어서 실행 (재시도 가능한 실패)', () => {
  it('2번째 단위의 호출이 실패해도 재시도에서 이미 임베딩된 청크를 다시 보내지 않고 ready 로 끝난다', async () => {
    const { reportId } = await seedIndexableReport(db, clock);
    const okInputs: string[] = [];
    const fake = createEmbedFake((n, inputs) => {
      if (n === 1) return textResponse('upstream-secret-body', { status: 503 }); // 2번째 호출(2번째 단위)
      okInputs.push(...inputs);
      return undefined;
    });
    const h = createIndexHarness({ db, clock, unitChunks: 8, embedFake: fake });
    await h.enqueue(reportId);

    await h.run(); // 단위 1: 성공 → 양보
    expect((await reportById(db, reportId)).indexStatus).toBe('indexing');
    expect((await chunkStats(db, reportId)).embedded).toBe(8);

    await h.run(); // 단위 2: 503 → 큐 재시도
    let job = await onlyJob();
    expect(job).toMatchObject({ status: 'queued', attempts: 2 });
    expect(job.lastError).toContain(`${REPORT_INDEX_RETRY_MESSAGE} (provider_error)`);
    expect(job.lastError).not.toContain('upstream-secret-body');
    expect(job.lastError).not.toContain('ollama.test');
    expect((await reportById(db, reportId)).indexStatus).toBe('indexing'); // failed 로 바꾸지 않는다
    expect((await chunkStats(db, reportId)).embedded).toBe(8); // 실패한 단위는 아무것도 쓰지 않았다

    // 백오프 전에는 가져가지 않는다
    expect(await h.run()).toBe('idle');
    clock.advance(11 * MIN);
    await runToEnd(h);

    const r = await reportById(db, reportId);
    expect(r.indexStatus).toBe('ready');
    // 성공한 호출의 입력에는 같은 청크가 두 번 없다 (이미 임베딩된 청크를 다시 보내지 않았다)
    expect(okInputs).toHaveLength(N);
    expect(new Set(okInputs).size).toBe(N);
    job = await onlyJob();
    expect(job.status).toBe('succeeded');
  });

  it('워커가 죽어 indexing 으로 남은(일부 임베딩된) 보고서는 임베딩 안 된 청크부터 이어서 처리한다', async () => {
    const { reportId } = await seedIndexableReport(db, clock);
    const h = createIndexHarness({ db, clock, unitChunks: 8 });
    await h.enqueue(reportId);
    await h.run(); // 단위 1 (8개 임베딩) 후 양보
    // 이후 작업이 리퍼에 의해 되살려진 상황과 같다: 상태·청크는 그대로 이어진다
    const callsBefore = h.embedFake.embedCalls().length;
    const sentBefore = h.embedFake.sentInputs().length;
    await runToEnd(h);
    expect(h.embedFake.sentInputs().length - sentBefore).toBe(N - 8);
    expect(h.embedFake.embedCalls().length).toBeGreaterThan(callsBefore);
    expect((await reportById(db, reportId)).indexStatus).toBe('ready');
  });
});

describe('M2-5: 취소(리스 상실·종료)는 그 단위에서 아무것도 쓰지 않는다', () => {
  const ctxOf = (signal: AbortSignal, attempts = 1) => {
    const captured = createCapturedLogger();
    return {
      captured,
      ctx: {
        db,
        clock,
        logger: captured.logger,
        signal,
        job: { attempts, maxAttempts: 3 },
      },
    };
  };
  const cfgOf = (embed: EmbedFn, unitChunks = 32) => ({
    fetch: createEmbedFake().fetch,
    ollamaBaseUrl: OLLAMA_BASE,
    embedModel: 'bge-m3',
    unitChunks,
    embed,
  });

  it('시작 전 이미 중단된 신호: 고정 메시지로 실패하고 임베딩 호출 없이 청크만 준비된 상태(indexing)로 남는다', async () => {
    const { reportId } = await seedIndexableReport(db, clock);
    const ac = new AbortController();
    ac.abort();
    let called = 0;
    const { ctx } = ctxOf(ac.signal);
    await expect(
      runReportIndexUnit(
        ctx,
        cfgOf(async () => {
          called += 1;
          return { vectors: [], promptEvalCount: null };
        }),
        { reportId },
      ),
    ).rejects.toThrow(REPORT_INDEX_ABORTED_MESSAGE);
    expect(called).toBe(0);
    expect((await chunkStats(db, reportId)).embedded).toBe(0);
    expect((await reportById(db, reportId)).indexStatus).toBe('indexing');
  });

  it('배치 사이에 중단되면 이미 받은 벡터도 쓰지 않는다 (단위 전체가 쓰이지 않음)', async () => {
    const { reportId } = await seedIndexableReport(db, clock);
    const ac = new AbortController();
    const { ctx } = ctxOf(ac.signal);
    let calls = 0;
    const embed: EmbedFn = async (_d, inputs) => {
      calls += 1;
      ac.abort(new Error('lease lost')); // 첫 배치를 받은 직후 리스 상실
      return { vectors: inputs.map((t) => fakeVector(t)), promptEvalCount: null };
    };
    await expect(runReportIndexUnit(ctx, cfgOf(embed, 32), { reportId })).rejects.toThrow(
      REPORT_INDEX_ABORTED_MESSAGE,
    );
    expect(calls).toBe(1); // 두 번째 배치는 시작하지 않는다
    expect((await chunkStats(db, reportId)).embedded).toBe(0);
    expect((await reportById(db, reportId)).indexStatus).toBe('indexing');
  });

  it('마지막 배치 직후 중단되어도 쓰지 않는다', async () => {
    const { reportId } = await seedIndexableReport(db, clock);
    const ac = new AbortController();
    const { ctx } = ctxOf(ac.signal);
    const embed: EmbedFn = async (_d, inputs) => {
      ac.abort(new Error('shutdown'));
      return { vectors: inputs.map((t) => fakeVector(t)), promptEvalCount: null };
    };
    await expect(runReportIndexUnit(ctx, cfgOf(embed, 16), { reportId })).rejects.toThrow(
      REPORT_INDEX_ABORTED_MESSAGE,
    );
    expect((await chunkStats(db, reportId)).embedded).toBe(0);
  });

  it('요청 도중 중단(AbortError)은 failed 로 기록하지 않고 고정 메시지로 던진다 (재시도는 러너·리퍼가 한다)', async () => {
    const { reportId } = await seedIndexableReport(db, clock);
    const ac = new AbortController();
    const { ctx } = ctxOf(ac.signal);
    const cfg = {
      fetch: hangingFetch,
      ollamaBaseUrl: OLLAMA_BASE,
      embedModel: 'bge-m3',
      unitChunks: 8,
    };
    const p = runReportIndexUnit(ctx, cfg, { reportId });
    // 준비(DB) 이후 요청이 걸리면 중단한다
    setTimeout(() => ac.abort(new Error('lease lost')), 150);
    await expect(p).rejects.toThrow(REPORT_INDEX_ABORTED_MESSAGE);
    const r = await reportById(db, reportId);
    expect(r.indexStatus).toBe('indexing');
    expect(r.errorCode).toBeNull();
  });

  it('unitChunks 가 1 미만이거나 정수가 아니면 RangeError', async () => {
    const { reportId } = await seedIndexableReport(db, clock);
    const { ctx } = ctxOf(new AbortController().signal);
    for (const bad of [0, -1, 1.5, Number.NaN]) {
      await expect(
        runReportIndexUnit(
          ctx,
          cfgOf(async () => ({ vectors: [], promptEvalCount: null }), bad),
          {
            reportId,
          },
        ),
      ).rejects.toThrow(RangeError);
    }
  });
});

describe('M2-6: 실패 코드 (보고서는 어떤 경우에도 ready 가 되지 않는다)', () => {
  it('Ollama 404 → failed/embedding_model_missing, 호출 1회, 재시도 없이 작업은 끝난다', async () => {
    const { reportId } = await seedIndexableReport(db, clock);
    const fake = createEmbedFake(() => jsonResponse({ error: 'model not found' }, { status: 404 }));
    const h = createIndexHarness({ db, clock, embedFake: fake });
    await h.enqueue(reportId);
    expect(await runToEnd(h)).toBe(1);
    expect(fake.embedCalls()).toHaveLength(1);
    const r = await reportById(db, reportId);
    expect(r).toMatchObject({
      indexStatus: 'failed',
      errorCode: 'embedding_model_missing',
      embedModel: null,
      indexedAt: null,
    });
    expect((await chunkStats(db, reportId)).embedded).toBe(0);
    expect(await onlyJob()).toMatchObject({ status: 'succeeded', attempts: 1, lastError: null });
  });

  it.each([
    ['연결 거부(ECONNREFUSED)', () => connRefused()],
    ['HTTP 500', () => textResponse('boom', { status: 500 })],
    ['HTTP 503', () => textResponse('busy', { status: 503 })],
    ['HTTP 429', () => textResponse('slow down', { status: 429 })],
    [
      '시간 초과(TimeoutError)',
      () => Object.assign(new Error('The operation timed out.'), { name: 'TimeoutError' }),
    ],
  ])(
    '%s 가 매 시도 반복되면 maxAttempts(3) 번째에 failed/embedding_unavailable, 그 사이에는 indexing 이다',
    async (_name, make) => {
      const { reportId } = await seedIndexableReport(db, clock);
      const fake = createEmbedFake(() => make());
      const h = createIndexHarness({ db, clock, embedFake: fake });
      await h.enqueue(reportId);

      for (const attempt of [1, 2]) {
        expect(await h.run()).toBe('processed');
        const r = await reportById(db, reportId);
        expect(r.indexStatus, `${attempt}번째 시도 뒤`).toBe('indexing');
        expect(r.errorCode).toBeNull();
        const job = await onlyJob();
        expect(job).toMatchObject({ status: 'queued', attempts: attempt });
        expect(job.lastError).toContain(REPORT_INDEX_RETRY_MESSAGE);
        clock.advance(11 * MIN);
      }
      expect(await h.run()).toBe('processed'); // 3번째(마지막) 시도
      const r = await reportById(db, reportId);
      expect(r).toMatchObject({ indexStatus: 'failed', errorCode: 'embedding_unavailable' });
      expect(await h.run()).toBe('idle');
      expect(fake.embedCalls()).toHaveLength(3);
      expect(await onlyJob()).toMatchObject({ status: 'succeeded', attempts: 3 });
      expect((await chunkStats(db, reportId)).embedded).toBe(0);
    },
  );

  it('그 밖의 4xx(400) 는 재시도 없이 즉시 failed/embedding_unavailable', async () => {
    const { reportId } = await seedIndexableReport(db, clock);
    const fake = createEmbedFake(() => textResponse('bad', { status: 400 }));
    const h = createIndexHarness({ db, clock, embedFake: fake });
    await h.enqueue(reportId);
    await runToEnd(h);
    expect(fake.embedCalls()).toHaveLength(1);
    expect(await reportById(db, reportId)).toMatchObject({
      indexStatus: 'failed',
      errorCode: 'embedding_unavailable',
    });
  });

  it.each([
    [
      '차원 768',
      () => jsonResponse({ embeddings: Array.from({ length: 16 }, () => fakeVector('x', 768)) }),
    ],
    ['벡터 수 불일치', () => jsonResponse({ embeddings: [fakeVector('x')] })],
    ['JSON 아님', () => textResponse('<html>proxy</html>')],
    ['embeddings 없음', () => jsonResponse({ error: 'x' })],
  ])('응답 형식 오류(%s) → 즉시 failed/embedding_invalid_response, 1회 호출', async (_n, make) => {
    const { reportId } = await seedIndexableReport(db, clock);
    const fake = createEmbedFake(() => make());
    const h = createIndexHarness({ db, clock, embedFake: fake });
    await h.enqueue(reportId);
    await runToEnd(h);
    expect(fake.embedCalls()).toHaveLength(1);
    expect(await reportById(db, reportId)).toMatchObject({
      indexStatus: 'failed',
      errorCode: 'embedding_invalid_response',
    });
    expect((await chunkStats(db, reportId)).embedded).toBe(0);
  });

  it('문단이 하나도 없으면 failed/no_text, 임베딩 호출 0회, 청크·chunk_count 없음 (0청크 ready 방지)', async () => {
    const { reportId } = await seedIndexableReport(db, clock, { files: {} });
    const h = createIndexHarness({ db, clock });
    await h.enqueue(reportId);
    await runToEnd(h);
    expect(h.embedFake.calls).toHaveLength(0);
    const r = await reportById(db, reportId);
    expect(r).toMatchObject({
      indexStatus: 'failed',
      errorCode: 'no_text',
      chunkCount: null,
      chunkerVersion: null,
      embedModel: null,
    });
    expect((await chunksOf(db, reportId)).length).toBe(0);
    expect(await onlyJob()).toMatchObject({ status: 'succeeded' });
  });

  it('no_text 후 재색인(문단이 생긴 뒤)은 청크를 새로 만들어 ready 가 된다 (chunk_count 0 으로 건너뛰지 않는다)', async () => {
    const { reportId, rceptNo } = await seedIndexableReport(db, clock, { files: {} });
    const h = createIndexHarness({ db, clock, unitChunks: 64 });
    await h.enqueue(reportId);
    await runToEnd(h);
    expect((await reportById(db, reportId)).errorCode).toBe('no_text');
    // 문단을 채우고 관리자 재색인과 같은 전이 (failed → queued)
    await db.execute(sql`
      INSERT INTO document_file (rcept_no, file_name, seq, encoding, text_sha256, char_count)
      VALUES (${rceptNo}, 'a.xml', 0, 'utf-8', ${'a'.repeat(64)}, 10)`);
    await db.execute(sql`
      INSERT INTO document_paragraph (rcept_no, file_name, para_id, seq, kind, text, char_start, char_end)
      VALUES (${rceptNo}, 'a.xml', 'p00000', 0, 'para', '새로 생긴 본문 문단입니다.', 0, 10)`);
    await db.execute(
      sql`UPDATE report SET index_status = 'queued', error_code = NULL WHERE id = ${reportId}`,
    );
    clock.advance(MIN);
    await h.enqueue(reportId);
    await runToEnd(h);
    expect(await reportById(db, reportId)).toMatchObject({ indexStatus: 'ready', chunkCount: 1 });
  });

  it('다른 상태의 보고서(failed·waiting_source)에 작업이 있어도 아무것도 하지 않는다', async () => {
    for (const status of ['failed', 'waiting_source'] as const) {
      await truncateAll(db);
      const { reportId } = await seedIndexableReport(db, clock, { indexStatus: status });
      const h = createIndexHarness({ db, clock });
      await h.enqueue(reportId);
      await runToEnd(h);
      expect(h.embedFake.calls).toHaveLength(0);
      expect((await reportById(db, reportId)).indexStatus).toBe(status);
      expect((await chunksOf(db, reportId)).length).toBe(0);
      expect(await onlyJob()).toMatchObject({ status: 'succeeded' });
    }
  });

  it('없는 보고서 ID 는 경고만 남기고 정상 종료한다', async () => {
    const h = createIndexHarness({ db, clock });
    await h.enqueue(999_999);
    expect(await runToEnd(h)).toBe(1);
    expect(h.captured.records.some((x) => x.msg === 'report.index.missing')).toBe(true);
    expect(await onlyJob()).toMatchObject({ status: 'succeeded' });
  });

  it('청커 버전이 다른 queued 보고서는 청크를 지우고 다시 만든다 (임베딩도 처음부터)', async () => {
    const { reportId } = await seedIndexableReport(db, clock);
    await db.execute(sql`
      INSERT INTO report_chunk (report_id, chunk_no, file_name, start_seq, end_seq, body, embedding, embedding_model, embedded_at)
      VALUES (${reportId}, 0, 'old.xml', 0, 0, '옛 청커의 청크',
              ${`[${fakeVector('old').join(',')}]`}::vector, 'bge-m3', now())`);
    await db.execute(
      sql`UPDATE report SET chunk_count = 1, chunker_version = ${CHUNKER_VERSION + 1} WHERE id = ${reportId}`,
    );
    const h = createIndexHarness({ db, clock });
    await h.enqueue(reportId);
    await runToEnd(h);
    const chunks = await chunksOf(db, reportId);
    expect(chunks).toHaveLength(N);
    expect(chunks.some((c) => c.body === '옛 청커의 청크')).toBe(false);
    expect(await reportById(db, reportId)).toMatchObject({
      indexStatus: 'ready',
      chunkerVersion: CHUNKER_VERSION,
      chunkCount: N,
    });
  });

  it('마무리 검증이 실패하면(청크가 사라진 경우) ready 로 두지 않고 청크를 다시 만들도록 되돌려 재시도한다', async () => {
    const { reportId } = await seedIndexableReport(db, clock);
    let deleted = false;
    const embed: EmbedFn = async (_d, inputs) => {
      if (!deleted) {
        deleted = true;
        // 임베딩 중에 다른 곳에서 청크 1개가 사라진 상황
        await db.execute(
          sql`DELETE FROM report_chunk WHERE report_id = ${reportId} AND chunk_no = 0`,
        );
      }
      return { vectors: inputs.map((t) => fakeVector(t)), promptEvalCount: null };
    };
    const h = createIndexHarness({ db, clock, unitChunks: N, embed });
    await h.enqueue(reportId);
    await h.run();
    let r = await reportById(db, reportId);
    expect(r.indexStatus).toBe('queued'); // ready 가 아니다
    expect(r).toMatchObject({
      chunkCount: null,
      chunkerVersion: null,
      embedModel: null,
      indexedAt: null,
    });
    const job = await onlyJob();
    expect(job.status).toBe('queued');
    expect(job.lastError).toContain(REPORT_INDEX_VERIFY_MESSAGE);
    // 재시도: 청크를 다시 만들어 ready
    clock.advance(11 * MIN);
    await runToEnd(h);
    r = await reportById(db, reportId);
    expect(r).toMatchObject({ indexStatus: 'ready', chunkCount: N });
    expect(await chunkStats(db, reportId)).toMatchObject({ total: N, embedded: N });
  });
});

describe('F1: 재시도 백오프는 양보 횟수와 무관하게 실패 순번으로 계산한다 (PD-14: 1분 → 2분)', () => {
  const retryCtx = (attempts: number, maxAttempts: number) => {
    const captured = createCapturedLogger();
    return {
      captured,
      ctx: {
        db,
        clock,
        logger: captured.logger,
        signal: undefined,
        job: { attempts, maxAttempts },
      },
    };
  };
  const failingCfg = (status = 503) => ({
    fetch: createEmbedFake(() => textResponse('boom', { status })).fetch,
    ollamaBaseUrl: OLLAMA_BASE,
    embedModel: 'bge-m3',
  });
  const caught = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e) {
      return e;
    }
    throw new Error('던지지 않았습니다');
  };

  it.each([
    // [attempts, maxAttempts, 기대 지연(ms), 실패 순번]: 등록 때 maxAttempts 3, 양보 n 번이면 둘 다 n 씩 커진다
    [1, 3, 1 * MIN, 1],
    [2, 3, 2 * MIN, 2],
    [10, 12, 1 * MIN, 1], // 양보 9번 뒤 첫 실패
    [11, 12, 2 * MIN, 2], // 양보 9번 뒤 둘째 실패
    [20, 22, 1 * MIN, 1],
    [21, 22, 2 * MIN, 2],
  ])(
    '재시도 가능한 실패 (attempts %i / maxAttempts %i) → RetryJobError, 지연 %i ms, 로그에 실패 순번',
    async (attempts, maxAttempts, delayMs, failureNo) => {
      const { reportId } = await seedIndexableReport(db, clock);
      const { ctx, captured } = retryCtx(attempts, maxAttempts);
      const err = await caught(runReportIndexUnit(ctx, failingCfg(), { reportId }));
      expect(err).toBeInstanceOf(RetryJobError);
      expect((err as RetryJobError).delayMs).toBe(delayMs);
      expect((err as RetryJobError).message).toContain(REPORT_INDEX_RETRY_MESSAGE);
      expect((err as RetryJobError).message).not.toContain('boom');
      const log = captured.records.find((r) => r.msg === 'report.index.embed_retry')!;
      expect(log).toMatchObject({ reportId, failureNo, retryInMs: delayMs, attempt: attempts });
      // 재시도 대기 중에는 failed 로 바꾸지 않는다
      expect((await reportById(db, reportId)).indexStatus).toBe('indexing');
    },
  );

  it.each([
    [3, 3],
    [12, 12], // 양보 9번 뒤 마지막 시도
  ])(
    '마지막 시도 (attempts %i / maxAttempts %i) 는 던지지 않고 failed/embedding_unavailable 로 끝낸다 (실패 예산 3회 그대로)',
    async (attempts, maxAttempts) => {
      const { reportId } = await seedIndexableReport(db, clock);
      const { ctx } = retryCtx(attempts, maxAttempts);
      await runReportIndexUnit(ctx, failingCfg(), { reportId });
      expect(await reportById(db, reportId)).toMatchObject({
        indexStatus: 'failed',
        errorCode: 'embedding_unavailable',
        embedModel: null,
      });
    },
  );

  it('실제 러너: 단위 4번 양보한 뒤의 첫 실패도 run_after 는 지금 + 1분이고, 다음 실패는 + 2분, 실패 3회에서 failed 로 끝난다', async () => {
    const { reportId } = await seedIndexableReport(db, clock);
    let failing = false;
    const fake = createEmbedFake(() =>
      failing ? textResponse('busy', { status: 503 }) : undefined,
    );
    const h = createIndexHarness({ db, clock, unitChunks: 4, embedFake: fake });
    await h.enqueue(reportId);
    for (let i = 0; i < 4; i++) expect(await h.run()).toBe('processed'); // 단위 4개 → 양보 4번
    let job = await onlyJob();
    expect(job).toMatchObject({ status: 'queued', attempts: 4, maxAttempts: 7 });

    failing = true;
    let t = clock.now().getTime();
    await h.run(); // 실패 1: 양보 4번이 attempts 를 키웠어도 1분
    job = await onlyJob();
    expect(job.status).toBe('queued');
    expect(job.runAfter.getTime()).toBe(t + 1 * MIN);

    expect(await h.run()).toBe('idle'); // 백오프 전에는 가져가지 않는다
    clock.advance(1 * MIN);
    t = clock.now().getTime();
    await h.run(); // 실패 2: 2분
    job = await onlyJob();
    expect(job.status).toBe('queued');
    expect(job.runAfter.getTime()).toBe(t + 2 * MIN);

    clock.advance(2 * MIN);
    await h.run(); // 실패 3: 마지막 시도
    expect(await reportById(db, reportId)).toMatchObject({
      indexStatus: 'failed',
      errorCode: 'embedding_unavailable',
    });
    expect(await onlyJob()).toMatchObject({ status: 'succeeded' });
  });
});

describe('F2: report.embed_model 은 indexing 동안 목표 모델, failed 에서는 NULL', () => {
  it('첫 단위 뒤(indexing)에 embed_model 이 설정한 목표 모델이고 청크의 임베딩 모델과 같다', async () => {
    const { reportId } = await seedIndexableReport(db, clock);
    const h = createIndexHarness({ db, clock, unitChunks: 8, embedModel: 'bge-m3:target' });
    await h.enqueue(reportId);
    await h.run();
    const r = await reportById(db, reportId);
    expect(r).toMatchObject({ indexStatus: 'indexing', embedModel: 'bge-m3:target' });
    expect((await chunkStats(db, reportId)).models).toEqual(['bge-m3:target']);
  });

  it('모델 변경 재임베딩: 시작하면 ready 때의 옛 모델이 아니라 새 목표 모델로 바뀐다. 끝나면 ready + 새 모델', async () => {
    const { reportId } = await seedIndexableReport(db, clock);
    const first = createIndexHarness({ db, clock, embedModel: 'bge-m3' });
    await first.enqueue(reportId);
    await runToEnd(first);
    expect((await reportById(db, reportId)).embedModel).toBe('bge-m3');
    await db.execute(sql`UPDATE report SET index_status = 'queued' WHERE id = ${reportId}`);
    const second = createIndexHarness({ db, clock, unitChunks: 8, embedModel: 'bge-m3:v2' });
    await second.enqueue(reportId);
    await second.run();
    expect(await reportById(db, reportId)).toMatchObject({
      indexStatus: 'indexing',
      embedModel: 'bge-m3:v2',
    });
    await runToEnd(second);
    expect(await reportById(db, reportId)).toMatchObject({
      indexStatus: 'ready',
      embedModel: 'bge-m3:v2',
    });
  });

  it('재시도 가능한 실패가 소진되면(failed/embedding_unavailable) embed_model 은 NULL 이다', async () => {
    const { reportId } = await seedIndexableReport(db, clock);
    const fake = createEmbedFake(() => textResponse('boom', { status: 503 }));
    const h = createIndexHarness({ db, clock, embedFake: fake });
    await h.enqueue(reportId);
    await h.run();
    // 재시도 대기 중(indexing)에는 목표 모델을 가진다
    expect(await reportById(db, reportId)).toMatchObject({
      indexStatus: 'indexing',
      embedModel: 'bge-m3',
    });
    clock.advance(11 * MIN);
    await h.run();
    clock.advance(11 * MIN);
    await h.run();
    expect(await reportById(db, reportId)).toMatchObject({
      indexStatus: 'failed',
      errorCode: 'embedding_unavailable',
      embedModel: null,
    });
  });

  it('잘못된 응답(failed/embedding_invalid_response) 도 embed_model 은 NULL 이다', async () => {
    const { reportId } = await seedIndexableReport(db, clock);
    const fake = createEmbedFake(() => jsonResponse({ embeddings: [] }));
    const h = createIndexHarness({ db, clock, embedFake: fake });
    await h.enqueue(reportId);
    await h.run();
    expect(await reportById(db, reportId)).toMatchObject({
      indexStatus: 'failed',
      errorCode: 'embedding_invalid_response',
      embedModel: null,
    });
  });
});

describe('F3: 메타데이터가 실제 청크 수와 어긋나면 준비 단계가 청크를 다시 만든다', () => {
  it('queued 인데 chunk_count 보다 청크 행이 적으면 검증 실패(시도 소모) 없이 청크를 다시 만들어 ready 가 된다', async () => {
    const { reportId } = await seedIndexableReport(db, clock);
    const h = createIndexHarness({ db, clock, unitChunks: 8 });
    await h.enqueue(reportId);
    await h.run(); // 청크 N개 생성 + 8개 임베딩 + 양보
    expect((await reportById(db, reportId)).chunkCount).toBe(N);
    // 외부에서 청크 일부가 사라지고 보고서는 queued 로 남은 상황 (메타데이터는 N 그대로)
    await db.execute(
      sql`DELETE FROM report_chunk WHERE report_id = ${reportId} AND chunk_no >= 10`,
    );
    await db.execute(sql`UPDATE report SET index_status = 'queued' WHERE id = ${reportId}`);
    h.captured.records.length = 0;
    await runToEnd(h);
    expect(await reportById(db, reportId)).toMatchObject({
      indexStatus: 'ready',
      chunkCount: N,
      errorCode: null,
    });
    expect(await chunkStats(db, reportId)).toMatchObject({ total: N, embedded: N });
    expect(h.captured.records.some((r) => r.msg === 'report.index.chunked')).toBe(true);
    expect(h.captured.records.some((r) => r.msg === 'report.index.verify_failed')).toBe(false);
    // 실패 시도는 한 번도 쓰지 않았다 (양보로 늘어난 attempts 외에 last_error 없음)
    expect((await onlyJob()).lastError).toBeNull();
  });

  it('청크 행이 chunk_count 보다 많아도(초과) 다시 만든다', async () => {
    const { reportId } = await seedIndexableReport(db, clock);
    const h = createIndexHarness({ db, clock, unitChunks: 8 });
    await h.enqueue(reportId);
    await h.run();
    await db.execute(
      sql`UPDATE report SET chunk_count = ${N - 5}, index_status = 'queued' WHERE id = ${reportId}`,
    );
    await runToEnd(h);
    expect(await reportById(db, reportId)).toMatchObject({ indexStatus: 'ready', chunkCount: N });
    expect(await chunkStats(db, reportId)).toMatchObject({ total: N, embedded: N });
  });

  it('메타데이터와 청크 수가 같으면 청크를 다시 만들지 않는다 (임베딩 이어서 실행)', async () => {
    const { reportId } = await seedIndexableReport(db, clock);
    const h = createIndexHarness({ db, clock, unitChunks: 8 });
    await h.enqueue(reportId);
    await h.run();
    h.captured.records.length = 0;
    await runToEnd(h);
    expect(h.captured.records.some((r) => r.msg === 'report.index.chunked')).toBe(false);
  });
});

describe('M2-9: 대체(supersession)와 재추출 무효화', () => {
  it('단위 사이에 대체되면 다음 실행이 부분 청크를 지우고 queued 로 되돌려 끝낸다 (더 이상 호출하지 않는다)', async () => {
    const { reportId } = await seedIndexableReport(db, clock);
    const h = createIndexHarness({ db, clock, unitChunks: 8 });
    await h.enqueue(reportId);
    await h.run(); // 단위 1
    expect((await chunkStats(db, reportId)).embedded).toBe(8);
    const callsBefore = h.embedFake.embedCalls().length;

    await db.execute(
      sql`UPDATE report SET is_current = false, superseded_at = now() WHERE id = ${reportId}`,
    );
    expect(await h.run()).toBe('processed');
    expect(await h.run()).toBe('idle');

    expect(h.embedFake.embedCalls()).toHaveLength(callsBefore);
    expect((await chunksOf(db, reportId)).length).toBe(0);
    expect(await reportById(db, reportId)).toMatchObject({
      indexStatus: 'queued',
      chunkCount: null,
      chunkerVersion: null,
      embedModel: null,
      indexedAt: null,
      isCurrent: false,
    });
    expect(await onlyJob()).toMatchObject({ status: 'succeeded' });
  });

  it('임베딩 도중(쓰기 직전)에 대체되면 벡터를 쓰지 않고 청크를 지우며 queued 로 되돌린다', async () => {
    const { reportId } = await seedIndexableReport(db, clock);
    const embed: EmbedFn = async (_d, inputs) => {
      await db.execute(sql`UPDATE report SET is_current = false WHERE id = ${reportId}`);
      return { vectors: inputs.map((t) => fakeVector(t)), promptEvalCount: null };
    };
    const h = createIndexHarness({ db, clock, unitChunks: 8, embed });
    await h.enqueue(reportId);
    await runToEnd(h);
    expect((await chunksOf(db, reportId)).length).toBe(0);
    expect(await reportById(db, reportId)).toMatchObject({
      indexStatus: 'queued',
      chunkCount: null,
      embedModel: null,
    });
    expect(h.captured.records.some((x) => x.msg === 'report.index.superseded')).toBe(true);
    expect(await onlyJob()).toMatchObject({ status: 'succeeded' });
  });

  it('임베딩 도중 마지막 단위에서 대체되어도 ready 가 되지 않는다', async () => {
    const { reportId } = await seedIndexableReport(db, clock);
    const embed: EmbedFn = async (_d, inputs) => {
      await db.execute(sql`UPDATE report SET is_current = false WHERE id = ${reportId}`);
      return { vectors: inputs.map((t) => fakeVector(t)), promptEvalCount: null };
    };
    const h = createIndexHarness({ db, clock, unitChunks: N, embed }); // 한 번에 전부
    await h.enqueue(reportId);
    await runToEnd(h);
    expect((await reportById(db, reportId)).indexStatus).not.toBe('ready');
    expect((await chunksOf(db, reportId)).length).toBe(0);
  });

  it('대체된 ready 보고서는 청크와 ready 를 그대로 둔다 (이력 보존)', async () => {
    const { reportId } = await seedIndexableReport(db, clock);
    const h = createIndexHarness({ db, clock, unitChunks: N });
    await h.enqueue(reportId);
    await runToEnd(h);
    await db.execute(sql`UPDATE report SET is_current = false WHERE id = ${reportId}`);
    const before = await embeddedAtSnapshot(db, reportId);
    clock.advance(MIN);
    await h.enqueue(reportId);
    await runToEnd(h);
    expect(await embeddedAtSnapshot(db, reportId)).toEqual(before);
    expect(await reportById(db, reportId)).toMatchObject({ indexStatus: 'ready', chunkCount: N });
    expect(h.embedFake.embedCalls()).toHaveLength(Math.ceil(N / 16)); // 처음 색인 때의 호출뿐
  });

  it('처음부터 대체된 queued 보고서는 청크를 만들지 않고 호출도 없다', async () => {
    const { reportId } = await seedIndexableReport(db, clock, { isCurrent: false });
    const h = createIndexHarness({ db, clock });
    await h.enqueue(reportId);
    await runToEnd(h);
    expect(h.embedFake.calls).toHaveLength(0);
    expect((await chunksOf(db, reportId)).length).toBe(0);
    expect((await reportById(db, reportId)).indexStatus).toBe('queued');
  });

  it('임베딩 도중 원문 재추출 무효화(queued·청크 삭제)가 일어나면 쓰지 않고 양보하며 다음 실행이 청크를 다시 만들어 ready 가 된다', async () => {
    const { reportId } = await seedIndexableReport(db, clock);
    let invalidated = false;
    const embed: EmbedFn = async (_d, inputs) => {
      if (!invalidated) {
        invalidated = true;
        // invalidateReportIndex 와 같은 효과
        await db.execute(sql`DELETE FROM report_chunk WHERE report_id = ${reportId}`);
        await db.execute(sql`
          UPDATE report SET index_status = 'queued', chunk_count = NULL, chunker_version = NULL,
                            embed_model = NULL, indexed_at = NULL WHERE id = ${reportId}`);
      }
      return { vectors: inputs.map((t) => fakeVector(t)), promptEvalCount: null };
    };
    const h = createIndexHarness({ db, clock, unitChunks: 8, embed });
    await h.enqueue(reportId);
    await h.run();
    // 쓰지 않고 양보: 청크 없음, queued, 작업은 활성(queued)
    expect((await chunkStats(db, reportId)).embedded).toBe(0);
    expect((await reportById(db, reportId)).indexStatus).toBe('queued');
    expect((await onlyJob()).status).toBe('queued');
    expect(h.captured.records.some((x) => x.msg === 'job.yielded')).toBe(true);
    await runToEnd(h);
    expect(await reportById(db, reportId)).toMatchObject({ indexStatus: 'ready', chunkCount: N });
    expect(await chunkStats(db, reportId)).toMatchObject({ total: N, embedded: N });
  });
});

describe('M2-6: 로그와 jobs.last_error 위생', () => {
  const SENSITIVE = [
    '합성 본문',
    OLLAMA_BASE,
    'ollama.test',
    'http://',
    'ECONNREFUSED',
    '127.0.0.1',
  ];

  it.each([
    ['연결 거부', () => connRefused(), 3],
    ['HTTP 500 본문', () => textResponse('upstream 합성 본문 secret', { status: 500 }), 3],
    ['404', () => jsonResponse({ error: '합성 본문 not found' }, { status: 404 }), 1],
    ['잘못된 응답', () => textResponse('합성 본문 <html>'), 1],
  ])('%s: 로그와 last_error 에 청크 본문·URL·원문 오류 문구가 없다', async (_n, make, attempts) => {
    const { reportId } = await seedIndexableReport(db, clock);
    const fake = createEmbedFake(() => make());
    const h = createIndexHarness({ db, clock, embedFake: fake });
    await h.enqueue(reportId);
    for (let i = 0; i < attempts; i++) {
      await h.run();
      clock.advance(11 * MIN);
    }
    const text = h.captured.text();
    for (const s of SENSITIVE) expect(text, `로그에 ${s}`).not.toContain(s);
    const jobs = await indexJobs(db);
    for (const j of jobs) {
      for (const s of SENSITIVE) expect(j.lastError ?? '', `last_error 에 ${s}`).not.toContain(s);
    }
    // 실패 요약 로그에는 ID·코드·HTTP 상태만 있다 (본문·URL 필드 없음)
    const failed = h.captured.records.find((x) => x.msg === 'report.index.failed');
    if (failed) {
      const extra = Object.keys(failed).filter(
        (k) =>
          ![
            'level',
            'msg',
            'time',
            'reportId',
            'code',
            'httpStatus',
            'jobId',
            'queue',
            'attempt',
          ].includes(k),
      );
      expect(extra).toEqual([]);
    }
  });

  it('정상 색인 로그에도 청크 본문·URL 이 없다 (ID·건수·시간만)', async () => {
    const { reportId } = await seedIndexableReport(db, clock);
    const h = createIndexHarness({ db, clock, unitChunks: 8 });
    await h.enqueue(reportId);
    await runToEnd(h);
    const text = h.captured.text();
    for (const s of ['합성 본문', OLLAMA_BASE, 'ollama.test']) expect(text).not.toContain(s);
    const unit = h.captured.records.find((x) => x.msg === 'report.index.unit')!;
    expect(unit).toMatchObject({ reportId, embedded: 8 });
    expect(typeof unit.ms).toBe('number');
  });
});

describe('작업 행 불변식', () => {
  it('양보한 작업은 활성(queued)이라 같은 dedupe 키로 다시 등록하면 dedupe 된다', async () => {
    const { reportId } = await seedIndexableReport(db, clock);
    const h = createIndexHarness({ db, clock, unitChunks: 8 });
    const first = await h.enqueue(reportId);
    await h.run(); // 양보
    const job = (await getJob(db, first.id!))!;
    expect(job.status).toBe('queued');
    expect(job.lockedBy).toBeNull();
    const again = await h.enqueue(reportId);
    expect(again.deduped).toBe(true);
    expect(await indexJobs(db)).toHaveLength(1);
  });

  it('YIELD_JOB 표식은 동결된 { yield: true } 이다', () => {
    expect(YIELD_JOB).toEqual({ yield: true });
    expect(Object.isFrozen(YIELD_JOB)).toBe(true);
  });
});

// embedBody 는 정상 응답 본문 생성에만 쓰이므로 사용 여부를 보장한다
void embedBody;

// M3 (LS2, LS3): llm.models_refresh 작업 로직 — 가짜 fetch 로 Ollama /api/tags·/api/show 를 재현한다.
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { LLM_JOB_ABORTED_MESSAGE, runModelsRefreshJob } from '@/core/llm/jobs';
import { readOllamaModelsState, writeOllamaModelsState } from '@/core/llm-settings/repository';
import { clearRegisteredSecrets } from '@/core/shared/logger';
import type { LlmOllamaModelsStateValue } from '@/db/schema/llm';
import { SYSTEM_STATE_KEYS, systemState } from '@/db/schema/ops';
import { llmCall } from '@/db/schema/summaries';
import { eq } from 'drizzle-orm';
import { createCapturedLogger } from '../../support/capture-logger';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { jsonResponse, textResponse } from '../../support/fake-fetch';
import {
  OLLAMA_BASE,
  hangingFetch,
  makeLlmDeps,
  ollamaShowBody,
  ollamaTagsBody,
  ollamaTagsBodyLegacy,
} from '../../support/llm-fixtures';

const { db, close } = createTestDb();
const clock = createFakeClock('2026-12-02T01:00:00.000Z');
let captured = createCapturedLogger();

beforeEach(async () => {
  clearRegisteredSecrets();
  clock.set('2026-12-02T01:00:00.000Z');
  captured = createCapturedLogger();
  await truncateAll(db);
});
afterAll(async () => close());

const run = (deps: ReturnType<typeof makeLlmDeps>['deps'], jobId = 11) =>
  runModelsRefreshJob({ db, llm: deps, clock, logger: captured.logger, jobId });

const TAGS = { match: '/api/tags' as const };

describe('성공', () => {
  it('텍스트 생성 모델만 저장하고 bge-m3 는 제외 목록에 둔다 (jobId·시각 기록)', async () => {
    const { deps, fake } = makeLlmDeps({
      routes: [{ ...TAGS, respond: jsonResponse(ollamaTagsBody()) }],
    });
    const value = await run(deps, 42);
    expect(value).toMatchObject({
      status: 'success',
      jobId: 42,
      error: null,
      refreshedAt: '2026-12-02T01:00:00.000Z',
      lastSuccessAt: '2026-12-02T01:00:00.000Z',
    });
    expect(value.models.map((m) => m.name)).toEqual([
      'exaone3.5:7.8b',
      'llama3.1:8b',
      'qwen2.5:7b',
      'qwen3:8b',
    ]);
    expect(value.excluded).toEqual([{ name: 'bge-m3:latest', reason: 'no_completion' }]);
    expect(await readOllamaModelsState(db)).toEqual(value);
    // 요청은 /api/tags 한 번뿐이며 주소는 env OLLAMA_BASE_URL 에서 온다
    expect(fake.calls.map((c) => `${c.method} ${c.url}`)).toEqual([`GET ${OLLAMA_BASE}/api/tags`]);
  });

  it('이벤트 로그: 개수와 제외 개수, 소요 시간', async () => {
    const { deps } = makeLlmDeps({
      routes: [{ ...TAGS, respond: jsonResponse(ollamaTagsBody()) }],
    });
    await run(deps);
    expect(captured.records.find((r) => r.msg === 'llm.models_refreshed')).toMatchObject({
      count: 4,
      excludedCount: 1,
      durationMs: 0,
    });
  });

  it('OLLAMA_BASE_URL 은 주입된 주소만 사용한다 (다른 호스트로 요청하지 않는다)', async () => {
    const { deps, fake } = makeLlmDeps({
      ollamaBaseUrl: 'http://10.0.0.5:11434/',
      routes: [{ ...TAGS, respond: jsonResponse(ollamaTagsBody()) }],
    });
    await run(deps);
    expect(fake.calls.map((c) => c.url)).toEqual(['http://10.0.0.5:11434/api/tags']);
  });

  it('capabilities 가 없는 구버전은 /api/show 로 모델별 확인한다', async () => {
    const { deps, fake } = makeLlmDeps({
      routes: [
        { ...TAGS, respond: jsonResponse(ollamaTagsBodyLegacy()) },
        {
          match: (c) => c.url.endsWith('/api/show') && (c.body ?? '').includes('bge-m3'),
          respond: jsonResponse(ollamaShowBody(['embedding'])),
        },
        { match: '/api/show', respond: jsonResponse(ollamaShowBody(['completion', 'tools'])) },
      ],
    });
    const value = await run(deps);
    expect(value.status).toBe('success');
    expect(value.models).toHaveLength(4);
    expect(value.excluded).toEqual([{ name: 'bge-m3:latest', reason: 'no_completion' }]);
    expect(fake.calls.filter((c) => c.url.endsWith('/api/show'))).toHaveLength(5);
  });

  it('모델이 하나도 없으면 빈 목록으로 성공 기록한다 (이전 목록은 새 결과로 교체)', async () => {
    const { deps: first } = makeLlmDeps({
      routes: [{ ...TAGS, respond: jsonResponse(ollamaTagsBody()) }],
    });
    await run(first, 1);
    const { deps: second } = makeLlmDeps({
      routes: [{ ...TAGS, respond: jsonResponse({ models: [] }) }],
    });
    const value = await run(second, 2);
    expect(value).toMatchObject({ status: 'success', jobId: 2, models: [], excluded: [] });
  });

  it('llm_call 원장에는 기록하지 않는다 (LS7: 일일 한도·오늘 LLM 호출과 무관)', async () => {
    const { deps } = makeLlmDeps({
      routes: [{ ...TAGS, respond: jsonResponse(ollamaTagsBody()) }],
    });
    await run(deps);
    expect(await db.select().from(llmCall)).toHaveLength(0);
  });
});

describe('실패는 이전 목록을 유지하고 고정 오류 코드를 기록한다 (LS3, LS8)', () => {
  const seedPrevious = async () => {
    const { deps } = makeLlmDeps({
      routes: [{ ...TAGS, respond: jsonResponse(ollamaTagsBody()) }],
    });
    const first = await run(deps, 1);
    clock.advance(3_600_000);
    return first;
  };

  it.each([
    ['연결 거부(TypeError fetch failed)', 'network_error'],
    ['HTTP 500', 'provider_error'],
    ['HTTP 404', 'model_not_found'],
    ['JSON 아님', 'invalid_response'],
    ['형식 불일치', 'invalid_response'],
    ['2 MiB 초과(Content-Length)', 'invalid_response'],
  ] as const)('%s → %s: 이전 목록과 lastSuccessAt 을 유지한다', async (scenario, code) => {
    const previous = await seedPrevious();
    const respond: Record<string, () => Response | Promise<Response>> = {
      '연결 거부(TypeError fetch failed)': () => {
        throw new TypeError('fetch failed', {
          cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
        });
      },
      'HTTP 500': () => new Response('secret-body', { status: 500 }),
      'HTTP 404': () => new Response('x', { status: 404 }),
      'JSON 아님': () => textResponse('<html>nope</html>'),
      '형식 불일치': () => jsonResponse({ unexpected: true }),
      '2 MiB 초과(Content-Length)': () =>
        new Response('{"models":[]}', { headers: { 'content-length': String(3 * 1024 * 1024) } }),
    };
    const { deps } = makeLlmDeps({ routes: [{ ...TAGS, respond: respond[scenario]! }] });
    const value = await run(deps, 2);
    expect(value).toMatchObject({
      status: 'failed',
      jobId: 2,
      error: code,
      lastSuccessAt: previous.lastSuccessAt,
      refreshedAt: '2026-12-02T02:00:00.000Z',
    });
    expect(value.models).toEqual(previous.models);
    expect(value.excluded).toEqual(previous.excluded);
    expect(await readOllamaModelsState(db)).toEqual(value);
    expect(captured.records.find((r) => r.msg === 'llm.models_refresh_failed')).toMatchObject({
      errorCode: code,
    });
  });

  it('리다이렉트는 따라가지 않는다 (redirect: error 로 요청하고 차단 오류는 network_error)', async () => {
    const inits: Array<RequestInit | undefined> = [];
    const { deps } = makeLlmDeps();
    deps.fetch = async (_input, init) => {
      inits.push(init);
      throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') });
    };
    const value = await run(deps);
    expect(inits).toHaveLength(1);
    expect(inits[0]?.redirect).toBe('error');
    expect(value).toMatchObject({ status: 'failed', error: 'network_error' });
  });

  it('응답이 없으면 시간 제한 후 timeout 으로 기록한다', async () => {
    const { deps } = makeLlmDeps({ fetchImpl: hangingFetch, timeouts: { ollamaListMs: 30 } });
    const value = await run(deps);
    expect(value).toMatchObject({ status: 'failed', error: 'timeout' });
  });

  it('스트리밍 응답이 2 MiB 를 넘으면 invalid_response', async () => {
    const chunk = new Uint8Array(512 * 1024).fill(0x20);
    const { deps } = makeLlmDeps({
      routes: [
        {
          ...TAGS,
          respond: () =>
            new Response(
              new ReadableStream<Uint8Array>({
                pull(c) {
                  c.enqueue(chunk);
                },
              }),
            ),
        },
      ],
    });
    expect((await run(deps)).error).toBe('invalid_response');
  });

  it('모든 모델의 기능 정보를 알 수 없으면 capabilities_unavailable (이전 목록 유지)', async () => {
    const previous = await seedPrevious();
    const { deps } = makeLlmDeps({
      routes: [
        { ...TAGS, respond: jsonResponse(ollamaTagsBodyLegacy()) },
        { match: '/api/show', respond: () => new Response('x', { status: 500 }) },
      ],
    });
    const value = await run(deps, 3);
    expect(value).toMatchObject({ status: 'failed', error: 'capabilities_unavailable' });
    expect(value.models).toEqual(previous.models);
  });

  it('처음부터 실패하면 빈 목록과 lastSuccessAt=null 로 실패를 기록한다', async () => {
    const { deps } = makeLlmDeps({
      routes: [{ ...TAGS, respond: () => new Response('x', { status: 503 }) }],
    });
    const value = await run(deps);
    expect(value).toMatchObject({
      status: 'failed',
      error: 'provider_error',
      models: [],
      excluded: [],
      lastSuccessAt: null,
    });
  });

  it('성공 → 실패 → 성공: 마지막 성공 시각이 새 성공으로 갱신된다', async () => {
    await seedPrevious();
    const { deps: bad } = makeLlmDeps({
      routes: [{ ...TAGS, respond: () => new Response('x', { status: 500 }) }],
    });
    await run(bad, 2);
    clock.advance(3_600_000);
    const { deps: good } = makeLlmDeps({
      routes: [{ ...TAGS, respond: jsonResponse(ollamaTagsBody()) }],
    });
    const value = await run(good, 3);
    expect(value).toMatchObject({
      status: 'success',
      error: null,
      lastSuccessAt: '2026-12-02T03:00:00.000Z',
    });
  });

  it('제공자 오류 본문은 저장하지 않는다 (상태·로그 모두)', async () => {
    const { deps } = makeLlmDeps({
      routes: [
        { ...TAGS, respond: () => new Response('VENDOR-BODY-SHOULD-NOT-PERSIST', { status: 500 }) },
      ],
    });
    await run(deps);
    const stored = (await db.execute(sql`SELECT value::text AS v FROM system_state`)).rows
      .map((r) => (r as { v: string }).v)
      .join('');
    expect(stored).not.toContain('VENDOR-BODY');
    expect(captured.text()).not.toContain('VENDOR-BODY');
  });

  it('손상된 이전 상태가 있어도 새로고침은 성공한다 (이전 값 무시)', async () => {
    await writeOllamaModelsState(db, { garbage: true } as never, clock.now());
    const { deps } = makeLlmDeps({
      routes: [{ ...TAGS, respond: jsonResponse(ollamaTagsBody()) }],
    });
    expect((await run(deps)).status).toBe('success');
  });
});

describe('중단(abort)된 실행은 상태를 덮어쓰지 않는다 (B1)', () => {
  const seedPrevious = async () => {
    const { deps } = makeLlmDeps({
      routes: [{ ...TAGS, respond: jsonResponse(ollamaTagsBody()) }],
    });
    const first = await run(deps, 1);
    clock.advance(3_600_000);
    return first;
  };

  it('신호가 중단되면 작업은 예외로 끝나고 이전 목록·성공 시각·jobId 가 그대로다', async () => {
    const previous = await seedPrevious();
    const controller = new AbortController();
    const { deps } = makeLlmDeps({
      fetchImpl: (input, init) => {
        queueMicrotask(() => controller.abort());
        return hangingFetch(input, init);
      },
      timeouts: { ollamaListMs: 5_000 },
    });
    await expect(
      runModelsRefreshJob({
        db,
        llm: deps,
        clock,
        logger: captured.logger,
        jobId: 99,
        signal: controller.signal,
      }),
    ).rejects.toThrow(new Error(LLM_JOB_ABORTED_MESSAGE));
    expect(controller.signal.aborted).toBe(true);
    expect(await readOllamaModelsState(db)).toEqual(previous);
    expect(captured.records.find((r) => r.msg === 'llm.models_refresh_failed')).toBeUndefined();
  });

  it('이전 상태가 없을 때 중단되면 상태 행을 만들지 않는다', async () => {
    const controller = new AbortController();
    const { deps } = makeLlmDeps({
      fetchImpl: (input, init) => {
        queueMicrotask(() => controller.abort());
        return hangingFetch(input, init);
      },
      timeouts: { ollamaListMs: 5_000 },
    });
    await expect(
      runModelsRefreshJob({
        db,
        llm: deps,
        clock,
        logger: captured.logger,
        jobId: 1,
        signal: controller.signal,
      }),
    ).rejects.toThrow(new Error(LLM_JOB_ABORTED_MESSAGE));
    expect(await readOllamaModelsState(db)).toBeNull();
  });

  it('중단 시 던지는 오류는 고정 문구이며 원래 오류 메시지를 담지 않는다 (R3)', async () => {
    const controller = new AbortController();
    const { deps } = makeLlmDeps({
      fetchImpl: async () => {
        controller.abort();
        throw new Error('vendor detail: secret-internal-host.example:11434 refused');
      },
      timeouts: { ollamaListMs: 5_000 },
    });
    const err = await runModelsRefreshJob({
      db,
      llm: deps,
      clock,
      logger: captured.logger,
      jobId: 3,
      signal: controller.signal,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe(LLM_JOB_ABORTED_MESSAGE);
    expect((err as Error).message).not.toContain('vendor detail');
    expect((err as Error).cause).toBeUndefined();
  });

  it('신호가 중단되지 않은 실패는 기존처럼 failed 상태로 기록한다 (양성 대조)', async () => {
    const controller = new AbortController();
    const { deps } = makeLlmDeps({ fetchImpl: hangingFetch, timeouts: { ollamaListMs: 30 } });
    const value = await runModelsRefreshJob({
      db,
      llm: deps,
      clock,
      logger: captured.logger,
      jobId: 5,
      signal: controller.signal,
    });
    expect(value).toMatchObject({ status: 'failed', error: 'timeout', jobId: 5 });
  });
});

describe('모델 목록 상태 쓰기: 단조 증가 jobId 가드 (R4, writeOllamaModelsState)', () => {
  const state = (
    jobId: number,
    status: 'success' | 'failed' = 'success',
  ): LlmOllamaModelsStateValue => ({
    status,
    jobId,
    refreshedAt: '2026-12-02T01:00:00.000Z',
    lastSuccessAt: status === 'success' ? '2026-12-02T01:00:00.000Z' : null,
    error: status === 'failed' ? 'timeout' : null,
    models: [{ name: `m${jobId}:latest`, parameterSize: null, family: null, sizeBytes: null }],
    excluded: [],
  });
  const rawRow = async () =>
    (
      await db
        .select()
        .from(systemState)
        .where(eq(systemState.key, SYSTEM_STATE_KEYS.llmOllamaModels))
    )[0];
  const later = new Date('2026-12-02T02:00:00.000Z');

  it('저장된 값이 없으면 저장하고 true 를 돌려준다', async () => {
    expect(await writeOllamaModelsState(db, state(5), clock.now())).toBe(true);
    expect(await readOllamaModelsState(db)).toEqual(state(5));
  });

  it('더 낮은 jobId 는 저장하지 않고 false 를 돌려주며 값·갱신 시각이 그대로다', async () => {
    await writeOllamaModelsState(db, state(10), clock.now());
    const before = await rawRow();
    expect(await writeOllamaModelsState(db, state(9, 'failed'), later)).toBe(false);
    const after = await rawRow();
    expect(after).toEqual(before);
    expect(await readOllamaModelsState(db)).toEqual(state(10));
  });

  it('같은 jobId 는 저장한다 (재실행·같은 작업의 재기록)', async () => {
    await writeOllamaModelsState(db, state(10), clock.now());
    const next = { ...state(10), refreshedAt: '2026-12-02T02:00:00.000Z' };
    expect(await writeOllamaModelsState(db, next, later)).toBe(true);
    expect(await readOllamaModelsState(db)).toEqual(next);
  });

  it('더 높은 jobId 는 저장한다', async () => {
    await writeOllamaModelsState(db, state(10), clock.now());
    expect(await writeOllamaModelsState(db, state(11, 'failed'), later)).toBe(true);
    expect(await readOllamaModelsState(db)).toEqual(state(11, 'failed'));
  });

  it('자릿수가 달라도 숫자로 비교한다 (9 < 10, 문자열 비교가 아님)', async () => {
    await writeOllamaModelsState(db, state(9), clock.now());
    expect(await writeOllamaModelsState(db, state(10), later)).toBe(true);
    expect(await writeOllamaModelsState(db, state(9), later)).toBe(false);
    expect((await readOllamaModelsState(db))!.jobId).toBe(10);
  });

  it('저장된 값에 jobId 가 없으면(구 형식·손상) 덮어쓴다', async () => {
    await writeOllamaModelsState(db, { garbage: true } as never, clock.now());
    expect(await readOllamaModelsState(db)).toBeNull();
    expect(await writeOllamaModelsState(db, state(1), later)).toBe(true);
    expect(await readOllamaModelsState(db)).toEqual(state(1));
  });

  it('저장된 jobId 가 숫자가 아니면(문자열) 덮어쓴다', async () => {
    await writeOllamaModelsState(db, { ...state(500), jobId: '500' } as never, clock.now());
    expect(await writeOllamaModelsState(db, state(1), later)).toBe(true);
    expect(await readOllamaModelsState(db)).toEqual(state(1));
  });

  it('새 값의 jobId 가 숫자가 아니면 저장된 숫자 jobId 를 덮어쓰지 않는다', async () => {
    await writeOllamaModelsState(db, state(10), clock.now());
    expect(await writeOllamaModelsState(db, { garbage: true } as never, later)).toBe(false);
    expect(await readOllamaModelsState(db)).toEqual(state(10));
  });

  it('작업 로직: 이미 더 나중 작업이 저장돼 있으면 이번 결과를 버리고 stale 로그를 남긴다', async () => {
    await writeOllamaModelsState(db, state(50), clock.now());
    const { deps } = makeLlmDeps({
      routes: [{ ...TAGS, respond: jsonResponse(ollamaTagsBody()) }],
    });
    const value = await run(deps, 40);
    // 반환값은 이번 실행의 결과지만 저장소에는 반영되지 않는다
    expect(value).toMatchObject({ status: 'success', jobId: 40 });
    expect(await readOllamaModelsState(db)).toEqual(state(50));
    const stale = captured.records.find((r) => r.msg === 'llm.models_refresh_stale');
    expect(stale).toMatchObject({ jobId: 40 });
  });

  it('작업 로직: 최신 작업이면 stale 로그가 없다 (양성 대조)', async () => {
    await writeOllamaModelsState(db, state(5), clock.now());
    const { deps } = makeLlmDeps({
      routes: [{ ...TAGS, respond: jsonResponse(ollamaTagsBody()) }],
    });
    await run(deps, 6);
    expect((await readOllamaModelsState(db))!.jobId).toBe(6);
    expect(captured.records.find((r) => r.msg === 'llm.models_refresh_stale')).toBeUndefined();
  });
});

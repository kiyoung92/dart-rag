// M3 (LS3, LS7): 워커 핸들러 등록과 side 레인 실행 — llm 의존성이 있을 때만 두 작업을 등록하고,
// 예상 가능한 실패는 작업을 성공으로 끝내며 고정 코드로 기록한다.
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getJob } from '@/core/jobs/queue';
import { LLM_JOB_ABORTED_MESSAGE } from '@/core/llm/jobs';
import { markWorkerProcess } from '@/core/llm/runtime';
import { enqueueJob } from '@/core/jobs/queues';
import { processNextJob, queuesForLane, type HandlerRegistry } from '@/core/jobs/runner';
import {
  readOllamaModelsState,
  readProviderConfig,
  setProviderApiKey,
} from '@/core/llm-settings/repository';
import { apiKeyLast4, encryptApiKey, parseEncryptionKey } from '@/core/llm-settings/secret-box';
import type { OpenDartClient } from '@/core/opendart/client';
import { clearRegisteredSecrets } from '@/core/shared/logger';
import { jobs } from '@/db/schema/ops';
import { llmCall } from '@/db/schema/summaries';
import { createHandlers } from '@/worker/handlers';
import { createCapturedLogger } from '../../support/capture-logger';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { jsonResponse } from '../../support/fake-fetch';
import {
  ANTHROPIC_MESSAGES_URL,
  PLAIN_API_KEY,
  TEST_ENCRYPTION_KEY,
  anthropicErrorBody,
  anthropicOkBody,
  jsonStatus,
  makeLlmDeps,
  ollamaTagsBody,
} from '../../support/llm-fixtures';

const { db, close } = createTestDb();
const clock = createFakeClock('2026-12-02T01:00:00.000Z');
let captured = createCapturedLogger();
// LLM 핸들러는 OpenDART 클라이언트를 쓰지 않는다
const client = {} as unknown as OpenDartClient;

// 복호화·키 해석은 워커 프로세스에서만 허용된다 (runtime.ts). 이 파일은 워커 핸들러를 검증하므로 워커로 표시한다.
// 표식이 없을 때의 거동은 '런타임 경계' 테스트가 모듈을 새로 불러와 검증한다.
beforeAll(() => markWorkerProcess());

beforeEach(async () => {
  clearRegisteredSecrets();
  clock.set('2026-12-02T01:00:00.000Z');
  captured = createCapturedLogger();
  await truncateAll(db);
});
afterAll(async () => close());

const runnerDeps = (handlers: HandlerRegistry) => ({
  db,
  clock,
  logger: captured.logger,
  workerId: 'w-llm',
  handlers,
});

describe('핸들러 등록', () => {
  it('llm 의존성이 없으면 기존 4개 핸들러와 항상 등록되는 notify.slack 만 있고 side 레인에 LLM 큐는 없다 (기존 호출부 호환)', () => {
    const handlers = createHandlers({ db, client });
    expect(Object.keys(handlers).sort()).toEqual([
      'backfill.company',
      'fin.bulk_load',
      'fin.fetch_full',
      'master.market_sync',
      'master.sync',
      'notify.slack',
      'ownership.refresh',
      'poll.run',
    ]);
    // M4: notify.slack 은 Slack 설정과 무관하게 항상 side 레인에 등록된다
    expect(queuesForLane('side', handlers)).toEqual(['notify.slack']);
  });

  it('llm 의존성이 있으면 두 LLM 작업이 side 레인에 등록되고 dart 레인은 그대로다', () => {
    const { deps } = makeLlmDeps();
    const handlers = createHandlers({ db, client, llm: deps });
    expect(queuesForLane('side', handlers).sort()).toEqual([
      'llm.connection_test',
      'llm.models_refresh',
      'notify.slack',
    ]);
    expect(queuesForLane('dart', handlers).sort()).toEqual([
      'backfill.company',
      'fin.bulk_load',
      'fin.fetch_full',
      'master.market_sync',
      'master.sync',
      'ownership.refresh',
      'poll.run',
    ]);
  });

  // M6 (코드 F2): 요약 설정이 있는데 llm 이 없으면 훅만 연결되고 핸들러가 없는 조용한 오설정이 된다
  it('M6-18: summary 설정이 있는데 llm 의존성이 없으면 createHandlers 가 던진다 (기동 시 실패)', () => {
    const summary = {
      envProvider: 'mock',
      dailyCap: 50,
      maxInputChars: 30_000,
      maxOutputTokens: 2000,
      timeoutMs: 300_000,
      ollamaNumCtx: 32_768,
      anthropicEffort: 'medium',
      anthropicServerFallbacks: false,
    } as const;
    expect(() => createHandlers({ db, client, summary })).toThrow(
      'createHandlers: summary 설정에는 llm 의존성이 필요합니다',
    );
  });

  it('M6-18: summary 와 llm 이 모두 있으면 summary.generate 가 llm 레인에 등록된다', () => {
    const { deps } = makeLlmDeps();
    const handlers = createHandlers({
      db,
      client,
      llm: deps,
      summary: {
        envProvider: 'mock',
        dailyCap: 50,
        maxInputChars: 30_000,
        maxOutputTokens: 2000,
        timeoutMs: 300_000,
        ollamaNumCtx: 32_768,
        anthropicEffort: 'medium',
        anthropicServerFallbacks: false,
      },
    });
    expect(Object.keys(handlers)).toContain('summary.generate');
    expect(queuesForLane('llm', handlers)).toContain('summary.generate');
  });

  it('M6-18: summary 없이 llm 만 있으면 summary.generate 는 등록되지 않는다 (예외 없음)', () => {
    const { deps } = makeLlmDeps();
    const handlers = createHandlers({ db, client, llm: deps });
    expect(Object.keys(handlers)).not.toContain('summary.generate');
  });
});

describe('P2-M3: qa.answer 핸들러 등록', () => {
  const qa = {
    envProvider: 'mock',
    dailyCap: 50,
    maxInputChars: 30_000,
    maxOutputTokens: 2000,
    timeoutMs: 300_000,
    ollamaNumCtx: 32_768,
    anthropicEffort: 'medium',
    anthropicServerFallbacks: false,
    embedModel: 'bge-m3',
  } as const;

  it('qa 설정이 있는데 llm 의존성이 없으면 createHandlers 가 던진다 (기동 시 실패, 조용한 오설정 방지)', () => {
    expect(() => createHandlers({ db, client, qa })).toThrow(
      'createHandlers: qa 설정에는 llm 의존성이 필요합니다',
    );
  });

  it('qa 와 llm 이 모두 있으면 qa.answer 가 llm 레인에 등록되고 다른 레인은 그대로다', () => {
    const { deps } = makeLlmDeps();
    const handlers = createHandlers({ db, client, llm: deps, qa });
    expect(Object.keys(handlers)).toContain('qa.answer');
    expect(queuesForLane('llm', handlers)).toEqual(['qa.answer']);
    expect(queuesForLane('side', handlers).sort()).toEqual([
      'llm.connection_test',
      'llm.models_refresh',
      'notify.slack',
    ]);
    expect(queuesForLane('dart', handlers).sort()).toEqual([
      'backfill.company',
      'fin.bulk_load',
      'fin.fetch_full',
      'master.market_sync',
      'master.sync',
      'ownership.refresh',
      'poll.run',
    ]);
  });

  it('summary·qa 가 함께 있으면 llm 레인에 두 큐가 모두 등록된다', () => {
    const { deps } = makeLlmDeps();
    const { embedModel: _embedModel, ...summary } = qa;
    const handlers = createHandlers({ db, client, llm: deps, summary, qa });
    expect(queuesForLane('llm', handlers).sort()).toEqual(['qa.answer', 'summary.generate']);
  });

  it('qa 없이 llm 만 있으면 qa.answer 는 등록되지 않는다 (예외 없음)', () => {
    const { deps } = makeLlmDeps();
    const handlers = createHandlers({ db, client, llm: deps });
    expect(Object.keys(handlers)).not.toContain('qa.answer');
  });
});

describe('llm.models_refresh 작업 실행', () => {
  it('성공: 작업이 succeeded 로 끝나고 목록이 jobId 와 함께 저장된다', async () => {
    const { deps, fake } = makeLlmDeps({
      routes: [{ match: '/api/tags', respond: jsonResponse(ollamaTagsBody()) }],
    });
    const handlers = createHandlers({ db, client, llm: deps });
    const { id } = await enqueueJob(
      db,
      'llm.models_refresh',
      { reason: 'manual' },
      { now: clock.now() },
    );
    expect(await processNextJob(runnerDeps(handlers), queuesForLane('side', handlers))).toBe(
      'processed',
    );

    const job = await getJob(db, id!);
    expect(job).toMatchObject({ status: 'succeeded', lastError: null });
    const state = await readOllamaModelsState(db);
    expect(state).toMatchObject({ status: 'success', jobId: id });
    expect(state!.models).toHaveLength(4);
    expect(state!.excluded.map((e) => e.name)).toEqual(['bge-m3:latest']);
    expect(fake.calls).toHaveLength(1);
  });

  it('Ollama 가 내려가 있어도 작업은 succeeded 이고 실패 코드가 상태에 남는다 (재시도 없음)', async () => {
    const { deps } = makeLlmDeps({
      fetchImpl: async () => {
        throw new TypeError('fetch failed', {
          cause: Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }),
        });
      },
    });
    const handlers = createHandlers({ db, client, llm: deps });
    const { id } = await enqueueJob(
      db,
      'llm.models_refresh',
      { reason: 'manual' },
      { now: clock.now() },
    );
    await processNextJob(runnerDeps(handlers), queuesForLane('side', handlers));
    expect(await getJob(db, id!)).toMatchObject({ status: 'succeeded', attempts: 1 });
    expect(await readOllamaModelsState(db)).toMatchObject({
      status: 'failed',
      jobId: id,
      error: 'network_error',
    });
  });
});

describe('llm.connection_test 작업 실행', () => {
  it('성공 결과가 작업 ID 와 함께 제공자 행에 기록되고 llm_call 은 비어 있다', async () => {
    const key = parseEncryptionKey(TEST_ENCRYPTION_KEY);
    await setProviderApiKey(
      db,
      'anthropic',
      encryptApiKey(PLAIN_API_KEY, 'anthropic', key),
      apiKeyLast4(PLAIN_API_KEY),
      clock.now(),
    );
    const { deps, fake } = makeLlmDeps({
      routes: [
        {
          match: ANTHROPIC_MESSAGES_URL,
          respond: () => jsonResponse(anthropicOkBody('claude-opus-5-5')),
        },
      ],
    });
    const handlers = createHandlers({ db, client, llm: deps });
    const { id } = await enqueueJob(
      db,
      'llm.connection_test',
      { provider: 'anthropic' },
      { now: clock.now() },
    );
    await processNextJob(runnerDeps(handlers), queuesForLane('side', handlers));

    expect(await getJob(db, id!)).toMatchObject({ status: 'succeeded', lastError: null });
    expect(fake.calls).toHaveLength(1);
    expect(await readProviderConfig(db, 'anthropic')).toMatchObject({
      lastTestJobId: id,
      lastTestOk: true,
      lastTestKeySource: 'db',
    });
    expect(await db.select().from(llmCall)).toHaveLength(0);
  });

  it('제공자가 401(키 반사)로 거절해도 작업은 succeeded 이고 jobs.last_error·로그·상태에 키가 없다 (LS8)', async () => {
    const key = parseEncryptionKey(TEST_ENCRYPTION_KEY);
    await setProviderApiKey(
      db,
      'anthropic',
      encryptApiKey(PLAIN_API_KEY, 'anthropic', key),
      apiKeyLast4(PLAIN_API_KEY),
      clock.now(),
    );
    const { deps } = makeLlmDeps({
      routes: [
        {
          match: ANTHROPIC_MESSAGES_URL,
          respond: () =>
            jsonStatus(401, anthropicErrorBody('authentication_error', `bad key ${PLAIN_API_KEY}`)),
        },
      ],
    });
    const handlers = createHandlers({ db, client, llm: deps });
    const { id } = await enqueueJob(
      db,
      'llm.connection_test',
      { provider: 'anthropic' },
      { now: clock.now() },
    );
    await processNextJob(runnerDeps(handlers), queuesForLane('side', handlers));

    const [job] = await db.select().from(jobs).where(eq(jobs.id, id!));
    expect(job).toMatchObject({ status: 'succeeded', lastError: null });
    expect(JSON.stringify(job)).not.toContain(PLAIN_API_KEY);
    expect(captured.text()).not.toContain(PLAIN_API_KEY);
    expect(await readProviderConfig(db, 'anthropic')).toMatchObject({
      lastTestOk: false,
      lastTestErrorCode: 'auth_failed',
      lastTestHttpStatus: 401,
    });
  });

  it('설정 누락(missing_key)은 외부 호출 없이 succeeded 로 끝난다', async () => {
    const { deps, fake } = makeLlmDeps();
    const handlers = createHandlers({ db, client, llm: deps });
    const { id } = await enqueueJob(
      db,
      'llm.connection_test',
      { provider: 'anthropic' },
      { now: clock.now() },
    );
    await processNextJob(runnerDeps(handlers), queuesForLane('side', handlers));
    expect(await getJob(db, id!)).toMatchObject({ status: 'succeeded' });
    expect(fake.calls).toHaveLength(0);
    expect(await readProviderConfig(db, 'anthropic')).toMatchObject({
      lastTestErrorCode: 'missing_key',
    });
  });

  it('두 큐는 별도 레인(side)이라 dart 레인 큐만 보는 실행에는 걸리지 않는다', async () => {
    const { deps, fake } = makeLlmDeps();
    const handlers = createHandlers({ db, client, llm: deps });
    await enqueueJob(db, 'llm.connection_test', { provider: 'openai' }, { now: clock.now() });
    expect(await processNextJob(runnerDeps(handlers), queuesForLane('dart', handlers))).toBe(
      'idle',
    );
    expect(fake.calls).toHaveLength(0);
  });
});

describe('중단된 작업의 last_error 는 고정 문구다 (R3)', () => {
  it('connection_test: 작업 중 중단되면 jobs.last_error 에 벤더 메시지·키가 남지 않는다', async () => {
    const key = parseEncryptionKey(TEST_ENCRYPTION_KEY);
    await setProviderApiKey(
      db,
      'anthropic',
      encryptApiKey(PLAIN_API_KEY, 'anthropic', key),
      apiKeyLast4(PLAIN_API_KEY),
      clock.now(),
    );
    const shutdown = new AbortController();
    const vendorMessage = `upstream echoed ${PLAIN_API_KEY}`;
    const { deps } = makeLlmDeps({
      fetchImpl: async () => {
        // 워커 종료 신호가 오고, 호출은 키가 반사된 오류로 끝난다
        shutdown.abort();
        throw new Error(vendorMessage);
      },
      timeouts: { cloudMs: 5_000 },
    });
    const handlers = createHandlers({ db, client, llm: deps });
    const { id } = await enqueueJob(
      db,
      'llm.connection_test',
      { provider: 'anthropic' },
      { now: clock.now() },
    );
    await processNextJob(runnerDeps(handlers), queuesForLane('side', handlers), shutdown.signal);

    const [job] = await db.select().from(jobs).where(eq(jobs.id, id!));
    expect(job!.status).not.toBe('succeeded');
    expect(job!.lastError).toContain(LLM_JOB_ABORTED_MESSAGE);
    expect(JSON.stringify(job)).not.toContain(PLAIN_API_KEY);
    expect(JSON.stringify(job)).not.toContain('upstream echoed');
    expect(captured.text()).not.toContain(PLAIN_API_KEY);
    // 결과 행에는 아무것도 기록되지 않는다
    expect(await readProviderConfig(db, 'anthropic')).toMatchObject({ lastTestJobId: null });
  });
});

describe('런타임 경계: 워커 표식이 없는 프로세스의 핸들러는 키를 해석하지 않는다 (LS5)', () => {
  it('표식이 없는 새 모듈의 connection_test 핸들러는 DecryptNotAllowedError 로 실패하고 외부 호출이 없다', async () => {
    const key = parseEncryptionKey(TEST_ENCRYPTION_KEY);
    await setProviderApiKey(
      db,
      'anthropic',
      encryptApiKey(PLAIN_API_KEY, 'anthropic', key),
      apiKeyLast4(PLAIN_API_KEY),
      clock.now(),
    );
    vi.resetModules();
    const runtime = await import('@/core/llm/runtime');
    const freshHandlers = await import('@/worker/handlers');
    expect(runtime.isWorkerProcess()).toBe(false);
    const { deps, fake } = makeLlmDeps({
      routes: [
        {
          match: ANTHROPIC_MESSAGES_URL,
          respond: () => jsonResponse(anthropicOkBody('claude-opus-5-5')),
        },
      ],
    });
    const handlers = freshHandlers.createHandlers({ db, client, llm: deps });
    const { id } = await enqueueJob(
      db,
      'llm.connection_test',
      { provider: 'anthropic' },
      { now: clock.now() },
    );
    await processNextJob(runnerDeps(handlers), queuesForLane('side', handlers));

    const [job] = await db.select().from(jobs).where(eq(jobs.id, id!));
    expect(job!.status).not.toBe('succeeded');
    expect(job!.lastError).toContain('decrypt_not_allowed_outside_worker');
    expect(fake.calls).toHaveLength(0);
    expect(JSON.stringify(job)).not.toContain(PLAIN_API_KEY);
    expect(await readProviderConfig(db, 'anthropic')).toMatchObject({ lastTestJobId: null });
  });
});

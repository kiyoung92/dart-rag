// M3 (LS7, LS8, LS9, LS11): llm.connection_test 작업 로직 — Anthropic/OpenAI 는 실제 SDK + 가짜 fetch, Ollama 는 가짜 fetch.
// 실제 외부 호출은 없다. 모든 키는 합성 값이다.
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { LLM_JOB_ABORTED_MESSAGE, runConnectionTestJob } from '@/core/llm/jobs';
import { markWorkerProcess } from '@/core/llm/runtime';
import {
  ensureProviderRow,
  readProviderConfig,
  setProviderApiKey,
  setProviderModel,
  writeTestResult,
} from '@/core/llm-settings/repository';
import { apiKeyLast4, encryptApiKey, parseEncryptionKey } from '@/core/llm-settings/secret-box';
import { MASK, clearRegisteredSecrets, registerSecret } from '@/core/shared/logger';
import { jobs } from '@/db/schema/ops';
import { llmCall } from '@/db/schema/summaries';
import type { LlmProviderId } from '@/lib/llm-settings';
import { createCapturedLogger } from '../../support/capture-logger';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { jsonResponse } from '../../support/fake-fetch';
import {
  ANTHROPIC_MESSAGES_URL,
  ANTHROPIC_TEST_KEY,
  OLLAMA_BASE,
  OPENAI_RESPONSES_URL,
  OPENAI_TEST_KEY,
  OTHER_ENCRYPTION_KEY,
  PLAIN_API_KEY,
  TEST_ENCRYPTION_KEY,
  anthropicErrorBody,
  anthropicOkBody,
  hangingFetch,
  jsonStatus,
  makeLlmDeps,
  ollamaChatBody,
  openaiErrorBody,
  openaiOkBody,
} from '../../support/llm-fixtures';

const { db, close } = createTestDb();
const clock = createFakeClock('2026-12-02T01:00:00.000Z');
let captured = createCapturedLogger();

// 복호화·키 해석은 워커 프로세스에서만 허용된다 (runtime.ts). 이 파일은 워커 동작을 검증하므로 워커로 표시한다.
// 표식이 없을 때의 거동은 '런타임 경계' 테스트가 모듈을 새로 불러와 검증한다.
beforeAll(() => markWorkerProcess());

beforeEach(async () => {
  clearRegisteredSecrets();
  clock.set('2026-12-02T01:00:00.000Z');
  captured = createCapturedLogger();
  await truncateAll(db);
});
afterAll(async () => close());

type Deps = ReturnType<typeof makeLlmDeps>['deps'];
const run = (deps: Deps, provider: LlmProviderId, jobId = 77) =>
  runConnectionTestJob({ db, llm: deps, clock, logger: captured.logger, jobId }, provider);

async function seedKey(
  provider: 'anthropic' | 'openai',
  plain = PLAIN_API_KEY,
  encKey = TEST_ENCRYPTION_KEY,
) {
  const key = parseEncryptionKey(encKey);
  const sealed = encryptApiKey(plain, provider, key);
  await setProviderApiKey(db, provider, sealed, apiKeyLast4(plain), clock.now());
}
const row = async (p: LlmProviderId) => (await readProviderConfig(db, p))!;

/** 저장된 모든 곳(LLM 테이블·jobs·system_state)과 로그에서 값이 보이지 않는지 */
async function expectNoLeak(...secrets: string[]) {
  const parts: string[] = [captured.text()];
  for (const t of ['llm_settings', 'llm_provider_config', 'jobs', 'system_state']) {
    const r = await db.execute(sql.raw(`SELECT row_to_json(x)::text AS j FROM ${t} x`));
    parts.push(...(r.rows as Array<{ j: string }>).map((x) => x.j));
  }
  const all = parts.join('\n');
  for (const s of secrets) expect(all).not.toContain(s);
}

const anthropicRoute = (
  respond: Parameters<typeof makeLlmDeps>[0] extends infer _ ? never : never,
) => respond;
void anthropicRoute;

describe('Anthropic (SDK + 가짜 fetch)', () => {
  const okRoute = (model = 'claude-opus-5-5') => ({
    match: ANTHROPIC_MESSAGES_URL,
    respond: () => jsonResponse(anthropicOkBody(model)),
  });

  it('성공: 최소 요청 1회(max_tokens 1, thinking·prefill 없음)를 api.anthropic.com 으로 보내고 결과를 저장한다', async () => {
    await seedKey('anthropic');
    const { deps, fake } = makeLlmDeps({ routes: [okRoute('claude-opus-5-5-20261101')] });
    const out = await run(deps, 'anthropic');

    expect(fake.calls).toHaveLength(1);
    const call = fake.calls[0]!;
    expect(call.method).toBe('POST');
    expect(call.url).toBe(ANTHROPIC_MESSAGES_URL);
    expect(call.headers.authorization).toBe(`Bearer ${PLAIN_API_KEY}`);
    const body = JSON.parse(call.body!) as Record<string, unknown>;
    expect(body).toEqual({
      model: 'claude-opus-5-5',
      max_tokens: 1,
      messages: [{ role: 'user', content: 'ping' }],
    });
    expect(body).not.toHaveProperty('thinking');
    expect((body.messages as Array<{ role: string }>).map((m) => m.role)).toEqual(['user']);

    expect(out.stored).toBe(true);
    expect(out.result).toMatchObject({
      jobId: 77,
      ok: true,
      errorCode: null,
      httpStatus: 200,
      model: 'claude-opus-5-5-20261101',
      keySource: 'db',
    });
    const r = await row('anthropic');
    expect(r).toMatchObject({
      lastTestJobId: 77,
      lastTestOk: true,
      lastTestErrorCode: null,
      lastTestHttpStatus: 200,
      lastTestModel: 'claude-opus-5-5-20261101',
      lastTestKeySource: 'db',
    });
    expect(r.lastTestAt?.toISOString()).toBe('2026-12-02T01:00:00.000Z');
    await expectNoLeak(PLAIN_API_KEY);
  });

  it('DB 에 저장한 모델이 env 모델보다 우선한다', async () => {
    await seedKey('anthropic');
    await setProviderModel(db, 'anthropic', 'claude-sonnet-x', clock.now());
    const { deps, fake } = makeLlmDeps({
      routes: [okRoute('claude-sonnet-x')],
      env: { anthropicModel: 'claude-from-env' },
    });
    await run(deps, 'anthropic');
    expect(JSON.parse(fake.calls[0]!.body!).model).toBe('claude-sonnet-x');
  });

  it('DB 에 키가 없으면 env 키를 쓰고 keySource=env 로 기록한다', async () => {
    const { deps, fake } = makeLlmDeps({
      routes: [okRoute()],
      env: { anthropicKey: ANTHROPIC_TEST_KEY },
    });
    const out = await run(deps, 'anthropic');
    expect(fake.calls[0]!.headers.authorization).toBe(`Bearer ${ANTHROPIC_TEST_KEY}`);
    expect(out.result).toMatchObject({ ok: true, keySource: 'env' });
    expect((await row('anthropic')).lastTestKeySource).toBe('env');
  });

  it('DB 키와 env 키가 모두 있으면 DB 키가 우선한다 (LS9)', async () => {
    await seedKey('anthropic');
    const { deps, fake } = makeLlmDeps({
      routes: [okRoute()],
      env: { anthropicKey: ANTHROPIC_TEST_KEY },
    });
    const out = await run(deps, 'anthropic');
    expect(fake.calls[0]!.headers.authorization).toBe(`Bearer ${PLAIN_API_KEY}`);
    expect(out.result.keySource).toBe('db');
  });

  it('지연 시간(latencyMs)은 호출 전후 시계 차이로 기록한다', async () => {
    await seedKey('anthropic');
    const { deps } = makeLlmDeps({
      routes: [
        {
          match: ANTHROPIC_MESSAGES_URL,
          respond: () => {
            clock.advance(1200);
            return jsonResponse(anthropicOkBody('claude-opus-5-5'));
          },
        },
      ],
    });
    const out = await run(deps, 'anthropic');
    expect(out.result.latencyMs).toBe(1200);
    expect((await row('anthropic')).lastTestLatencyMs).toBe(1200);
  });

  it.each([
    [401, 'authentication_error', 'auth_failed'],
    [403, 'permission_error', 'permission_denied'],
    [404, 'not_found_error', 'model_not_found'],
    [429, 'rate_limit_error', 'rate_limited'],
    [400, 'invalid_request_error', 'bad_request'],
    [500, 'api_error', 'provider_error'],
    [529, 'overloaded_error', 'provider_error'],
  ] as const)(
    'HTTP %i → %s 이고 SDK 재시도 없이 정확히 1회만 호출한다',
    async (status, type, code) => {
      await seedKey('anthropic');
      const { deps, fake } = makeLlmDeps({
        routes: [
          {
            match: ANTHROPIC_MESSAGES_URL,
            respond: () => jsonStatus(status, anthropicErrorBody(type, 'vendor says no')),
          },
        ],
      });
      const out = await run(deps, 'anthropic');
      expect(fake.calls).toHaveLength(1);
      expect(out.result).toMatchObject({ ok: false, errorCode: code, httpStatus: status });
      expect(out.stored).toBe(true);
      const r = await row('anthropic');
      expect(r).toMatchObject({
        lastTestOk: false,
        lastTestErrorCode: code,
        lastTestHttpStatus: status,
      });
      expect(captured.records.find((x) => x.msg === 'llm.vendor_error')).toMatchObject({
        provider: 'anthropic',
        errorCode: code,
        httpStatus: status,
      });
    },
  );

  it('401 본문이 키를 그대로 되돌려 보내도 DB·로그·작업 어디에도 키가 남지 않는다 (LS8)', async () => {
    await seedKey('anthropic');
    const { deps } = makeLlmDeps({
      routes: [
        {
          match: ANTHROPIC_MESSAGES_URL,
          respond: () =>
            jsonStatus(
              401,
              anthropicErrorBody('authentication_error', `invalid x-api-key: ${PLAIN_API_KEY}`),
            ),
        },
      ],
    });
    const out = await run(deps, 'anthropic');
    expect(out.result.errorCode).toBe('auth_failed');
    // 접두어가 없는 키라 패턴이 아닌 "복호화 시 등록한 비밀값" 마스킹으로 가려진다
    await expectNoLeak(PLAIN_API_KEY);
    expect(captured.text()).toContain(MASK);
    const stored = JSON.stringify(await row('anthropic'));
    expect(stored).not.toContain('invalid x-api-key');
    expect(stored).not.toContain('vendor says');
  });

  it('env 키가 반사되어도 (등록된 비밀값·벤더 패턴 마스킹) 남지 않는다', async () => {
    registerSecret(ANTHROPIC_TEST_KEY); // 워커는 env 파싱 시 등록한다
    const { deps } = makeLlmDeps({
      routes: [
        {
          match: ANTHROPIC_MESSAGES_URL,
          respond: () =>
            jsonStatus(
              401,
              anthropicErrorBody('authentication_error', `bad ${ANTHROPIC_TEST_KEY}`),
            ),
        },
      ],
      env: { anthropicKey: ANTHROPIC_TEST_KEY },
    });
    await run(deps, 'anthropic');
    await expectNoLeak(ANTHROPIC_TEST_KEY);
  });

  it('응답이 오지 않으면 시간 제한 후 timeout 으로 기록한다 (재시도 없음)', async () => {
    await seedKey('anthropic');
    let calls = 0;
    const { deps } = makeLlmDeps({
      fetchImpl: (input, init) => {
        calls += 1;
        return hangingFetch(input, init);
      },
      timeouts: { cloudMs: 40 },
    });
    const out = await run(deps, 'anthropic');
    expect(calls).toBe(1);
    expect(out.result).toMatchObject({ ok: false, errorCode: 'timeout', httpStatus: null });
  });

  it('연결 실패(fetch TypeError)는 network_error', async () => {
    await seedKey('anthropic');
    const { deps } = makeLlmDeps({
      fetchImpl: async () => {
        throw new TypeError('fetch failed', {
          cause: Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }),
        });
      },
    });
    const out = await run(deps, 'anthropic');
    expect(out.result).toMatchObject({ ok: false, errorCode: 'network_error' });
  });

  it('키도 없으면 missing_key — 네트워크 호출 0회, 모델은 기본값으로 표시된다', async () => {
    const { deps, fake } = makeLlmDeps();
    const out = await run(deps, 'anthropic');
    expect(fake.calls).toHaveLength(0);
    expect(out.result).toMatchObject({
      ok: false,
      errorCode: 'missing_key',
      httpStatus: null,
      latencyMs: null,
      model: 'claude-opus-5-5',
      keySource: null,
    });
    expect(out.stored).toBe(true);
    expect((await row('anthropic')).lastTestErrorCode).toBe('missing_key');
  });

  it('이벤트 로그 llm.connection_test_finished 에는 결과 요약만 있다', async () => {
    await seedKey('anthropic');
    const { deps } = makeLlmDeps({ routes: [okRoute()] });
    await run(deps, 'anthropic');
    const ev = captured.records.find((r) => r.msg === 'llm.connection_test_finished')!;
    expect(ev).toMatchObject({
      provider: 'anthropic',
      ok: true,
      errorCode: null,
      httpStatus: 200,
      model: 'claude-opus-5-5',
      keySource: 'db',
    });
    expect(Object.keys(ev).sort()).toEqual(
      [
        'errorCode',
        'httpStatus',
        'keySource',
        'latencyMs',
        'level',
        'model',
        'msg',
        'ok',
        'provider',
        'time',
      ].sort(),
    );
  });
});

describe('OpenAI (SDK + 가짜 fetch)', () => {
  const okRoute = (status: 'completed' | 'incomplete' = 'completed') => ({
    match: OPENAI_RESPONSES_URL,
    respond: () => jsonResponse(openaiOkBody('gpt-5.1-2026-11-01', status)),
  });

  it('성공: responses.create 최소 요청(max_output_tokens 16)을 api.openai.com 으로 보낸다', async () => {
    await seedKey('openai');
    await setProviderModel(db, 'openai', 'gpt-5.1', clock.now());
    const { deps, fake } = makeLlmDeps({ routes: [okRoute()] });
    const out = await run(deps, 'openai');
    expect(fake.calls).toHaveLength(1);
    const call = fake.calls[0]!;
    expect(call.url).toBe(OPENAI_RESPONSES_URL);
    expect(call.headers.authorization).toBe(`Bearer ${PLAIN_API_KEY}`);
    expect(JSON.parse(call.body!)).toEqual({
      model: 'gpt-5.1',
      input: 'ping',
      max_output_tokens: 16,
    });
    expect(out.result).toMatchObject({
      ok: true,
      httpStatus: 200,
      model: 'gpt-5.1-2026-11-01',
      keySource: 'db',
    });
    await expectNoLeak(PLAIN_API_KEY);
  });

  it('status=incomplete 라도 2xx 면 성공이다', async () => {
    await seedKey('openai');
    const { deps } = makeLlmDeps({
      routes: [okRoute('incomplete')],
      env: { openaiModel: 'gpt-5.1' },
    });
    expect((await run(deps, 'openai')).result.ok).toBe(true);
  });

  it('env 모델·env 키로도 동작한다 (keySource=env)', async () => {
    const { deps, fake } = makeLlmDeps({
      routes: [okRoute()],
      env: { openaiModel: 'gpt-env', openaiKey: OPENAI_TEST_KEY },
    });
    const out = await run(deps, 'openai');
    expect(JSON.parse(fake.calls[0]!.body!).model).toBe('gpt-env');
    expect(fake.calls[0]!.headers.authorization).toBe(`Bearer ${OPENAI_TEST_KEY}`);
    expect(out.result.keySource).toBe('env');
  });

  it.each([
    [401, 'invalid_api_key', 'auth_failed'],
    [403, 'forbidden', 'permission_denied'],
    [404, 'model_not_found', 'model_not_found'],
    [429, 'rate_limit_exceeded', 'rate_limited'],
    [400, 'invalid_request', 'bad_request'],
    [503, 'server_error', 'provider_error'],
  ] as const)('HTTP %i → %s 이고 1회만 호출한다', async (status, apiCode, code) => {
    await seedKey('openai');
    const { deps, fake } = makeLlmDeps({
      routes: [
        {
          match: OPENAI_RESPONSES_URL,
          respond: () => jsonStatus(status, openaiErrorBody(apiCode, 'vendor says no')),
        },
      ],
      env: { openaiModel: 'gpt-5.1' },
    });
    const out = await run(deps, 'openai');
    expect(fake.calls).toHaveLength(1);
    expect(out.result).toMatchObject({ ok: false, errorCode: code, httpStatus: status });
  });

  it('429 insufficient_quota (결제/할당량) 도 rate_limited 로 분류한다', async () => {
    await seedKey('openai');
    const { deps } = makeLlmDeps({
      routes: [
        {
          match: OPENAI_RESPONSES_URL,
          respond: () => jsonStatus(429, openaiErrorBody('insufficient_quota', 'quota')),
        },
      ],
      env: { openaiModel: 'gpt-5.1' },
    });
    expect((await run(deps, 'openai')).result.errorCode).toBe('rate_limited');
  });

  it('401 본문에 키가 반사되어도 어디에도 남지 않는다 (LS8)', async () => {
    await seedKey('openai');
    const { deps } = makeLlmDeps({
      routes: [
        {
          match: OPENAI_RESPONSES_URL,
          respond: () =>
            jsonStatus(
              401,
              openaiErrorBody('invalid_api_key', `Incorrect API key provided: ${PLAIN_API_KEY}.`),
            ),
        },
      ],
      env: { openaiModel: 'gpt-5.1' },
    });
    await run(deps, 'openai');
    await expectNoLeak(PLAIN_API_KEY);
  });

  it('시간 초과는 timeout', async () => {
    await seedKey('openai');
    const { deps } = makeLlmDeps({
      fetchImpl: hangingFetch,
      timeouts: { cloudMs: 40 },
      env: { openaiModel: 'gpt-5.1' },
    });
    expect((await run(deps, 'openai')).result.errorCode).toBe('timeout');
  });

  it('모델이 없으면 missing_model — 네트워크 호출 0회 (키가 있어도)', async () => {
    await seedKey('openai');
    const { deps, fake } = makeLlmDeps();
    const out = await run(deps, 'openai');
    expect(fake.calls).toHaveLength(0);
    expect(out.result).toMatchObject({ ok: false, errorCode: 'missing_model', model: null });
  });

  it('모델은 있고 키가 없으면 missing_key — 호출 0회', async () => {
    const { deps, fake } = makeLlmDeps({ env: { openaiModel: 'gpt-5.1' } });
    const out = await run(deps, 'openai');
    expect(fake.calls).toHaveLength(0);
    expect(out.result).toMatchObject({ errorCode: 'missing_key', model: 'gpt-5.1' });
  });
});

describe('Ollama (가짜 fetch)', () => {
  const chat = (model = 'qwen3:8b') => ({
    match: '/api/chat' as const,
    respond: () => jsonResponse(ollamaChatBody(model)),
  });

  it('성공: env 주소로 /api/chat 최소 요청을 보내고 키 출처는 null', async () => {
    await setProviderModel(db, 'ollama', 'qwen3:8b', clock.now());
    const { deps, fake } = makeLlmDeps({ routes: [chat()] });
    const out = await run(deps, 'ollama');
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]!.url).toBe(`${OLLAMA_BASE}/api/chat`);
    expect(JSON.parse(fake.calls[0]!.body!)).toEqual({
      model: 'qwen3:8b',
      messages: [{ role: 'user', content: 'ping' }],
      stream: false,
      options: { num_predict: 1 },
    });
    expect(out.result).toMatchObject({
      ok: true,
      httpStatus: 200,
      model: 'qwen3:8b',
      keySource: null,
    });
    expect((await row('ollama')).lastTestKeySource).toBeNull();
  });

  it('요청은 redirect: error 이고 외부 키 헤더를 붙이지 않는다', async () => {
    const inits: Array<RequestInit | undefined> = [];
    const { deps } = makeLlmDeps({ env: { ollamaModel: 'qwen3:8b' } });
    deps.fetch = async (_i, init) => {
      inits.push(init);
      return jsonResponse(ollamaChatBody('qwen3:8b'));
    };
    await run(deps, 'ollama');
    expect(inits[0]?.redirect).toBe('error');
    const headers = new Headers(inits[0]?.headers);
    expect(headers.get('authorization')).toBeNull();
    expect(headers.get('x-api-key')).toBeNull();
  });

  it('env 모델(OLLAMA_MODEL)만 있어도 동작하고 DB 모델이 있으면 DB 가 우선한다', async () => {
    const env = makeLlmDeps({ routes: [chat('from-env')], env: { ollamaModel: 'from-env' } });
    await run(env.deps, 'ollama');
    expect(JSON.parse(env.fake.calls[0]!.body!).model).toBe('from-env');

    await setProviderModel(db, 'ollama', 'from-db', clock.now());
    const db2 = makeLlmDeps({ routes: [chat('from-db')], env: { ollamaModel: 'from-env' } });
    await run(db2.deps, 'ollama');
    expect(JSON.parse(db2.fake.calls[0]!.body!).model).toBe('from-db');
  });

  it('HTTP 404 는 model_not_found, 500 은 provider_error (본문은 저장하지 않는다)', async () => {
    const { deps: d404 } = makeLlmDeps({
      routes: [
        { match: '/api/chat', respond: () => new Response('model "x" not found', { status: 404 }) },
      ],
      env: { ollamaModel: 'x:1b' },
    });
    expect(await run(d404, 'ollama')).toMatchObject({
      result: { ok: false, errorCode: 'model_not_found', httpStatus: 404 },
    });
    const { deps: d500 } = makeLlmDeps({
      routes: [{ match: '/api/chat', respond: () => new Response('VENDOR-BODY', { status: 500 }) }],
      env: { ollamaModel: 'x:1b' },
    });
    expect((await run(d500, 'ollama')).result.errorCode).toBe('provider_error');
    expect(JSON.stringify(await row('ollama'))).not.toContain('VENDOR-BODY');
  });

  it('연결 거부는 network_error, 응답 없음은 timeout (60초 기본값을 주입값으로 줄여 검증)', async () => {
    const refused = makeLlmDeps({
      fetchImpl: async () => {
        throw new TypeError('fetch failed', {
          cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
        });
      },
      env: { ollamaModel: 'qwen3:8b' },
    });
    expect((await run(refused.deps, 'ollama')).result.errorCode).toBe('network_error');

    const slow = makeLlmDeps({
      fetchImpl: hangingFetch,
      timeouts: { ollamaChatMs: 40 },
      env: { ollamaModel: 'qwen3:8b' },
    });
    expect((await run(slow.deps, 'ollama')).result.errorCode).toBe('timeout');
  });

  it('모델이 없으면 missing_model — 호출 0회 (키는 필요 없다)', async () => {
    const { deps, fake } = makeLlmDeps();
    const out = await run(deps, 'ollama');
    expect(fake.calls).toHaveLength(0);
    expect(out.result).toMatchObject({ errorCode: 'missing_model', model: null, keySource: null });
  });

  it('응답 형식이 맞지 않으면 invalid_response', async () => {
    const { deps } = makeLlmDeps({
      routes: [{ match: '/api/chat', respond: () => new Response('<html>', { status: 200 }) }],
      env: { ollamaModel: 'qwen3:8b' },
    });
    expect((await run(deps, 'ollama')).result.errorCode).toBe('invalid_response');
  });
});

describe('암호화 키 문제 (LS6, LS9) — 환경 키로 몰래 넘어가지 않고 네트워크도 호출하지 않는다', () => {
  it('저장된 키가 있는데 워커에 APP_ENCRYPTION_KEY 가 없으면 encryption_key_missing', async () => {
    await seedKey('anthropic');
    const { deps, fake } = makeLlmDeps({
      encryptionKeyRaw: undefined,
      env: { anthropicKey: ANTHROPIC_TEST_KEY },
    });
    const out = await run(deps, 'anthropic');
    expect(fake.calls).toHaveLength(0);
    expect(out.result).toMatchObject({
      ok: false,
      errorCode: 'encryption_key_missing',
      keySource: 'db',
    });
  });

  it('다른 암호화 키로 저장된 키(키 ID 불일치)는 key_decrypt_failed — env 키가 있어도 쓰지 않는다', async () => {
    await seedKey('anthropic', PLAIN_API_KEY, OTHER_ENCRYPTION_KEY);
    const { deps, fake } = makeLlmDeps({ env: { anthropicKey: ANTHROPIC_TEST_KEY } });
    const out = await run(deps, 'anthropic');
    expect(fake.calls).toHaveLength(0);
    expect(out.result).toMatchObject({
      ok: false,
      errorCode: 'key_decrypt_failed',
      httpStatus: null,
      keySource: 'db',
    });
    expect((await row('anthropic')).lastTestErrorCode).toBe('key_decrypt_failed');
    await expectNoLeak(PLAIN_API_KEY);
  });

  it('다른 제공자 행으로 옮긴 암호문(AAD 불일치)은 key_decrypt_failed', async () => {
    await seedKey('anthropic');
    await ensureProviderRow(db, 'openai', clock.now());
    await db.execute(sql`
      UPDATE llm_provider_config o SET
        api_key_ciphertext = a.api_key_ciphertext, api_key_iv = a.api_key_iv, api_key_tag = a.api_key_tag,
        api_key_version = a.api_key_version, api_key_key_id = a.api_key_key_id,
        api_key_last4 = a.api_key_last4, api_key_updated_at = a.api_key_updated_at
      FROM llm_provider_config a WHERE o.provider = 'openai' AND a.provider = 'anthropic'`);
    const { deps, fake } = makeLlmDeps({ env: { openaiModel: 'gpt-5.1' } });
    const out = await run(deps, 'openai');
    expect(fake.calls).toHaveLength(0);
    expect(out.result.errorCode).toBe('key_decrypt_failed');
  });

  it('변조된 암호문도 key_decrypt_failed', async () => {
    await seedKey('openai');
    await db.execute(
      sql`UPDATE llm_provider_config SET api_key_tag = decode(repeat('00', 16), 'hex') WHERE provider = 'openai'`,
    );
    const { deps, fake } = makeLlmDeps({ env: { openaiModel: 'gpt-5.1' } });
    expect((await run(deps, 'openai')).result.errorCode).toBe('key_decrypt_failed');
    expect(fake.calls).toHaveLength(0);
  });

  it('형식이 틀린 APP_ENCRYPTION_KEY(워커 env 검증을 우회한 경우)도 키 값 노출 없이 실패로 기록한다', async () => {
    await seedKey('anthropic');
    const { deps, fake } = makeLlmDeps({ encryptionKeyRaw: 'not-a-valid-key-but-secret-looking' });
    const out = await run(deps, 'anthropic');
    expect(fake.calls).toHaveLength(0);
    expect(out.result.ok).toBe(false);
    await expectNoLeak('not-a-valid-key-but-secret-looking');
  });
});

describe('저장·원장·낙관적 revision 가드 (LS7, LS11)', () => {
  it('llm_call 과 jobs 에는 아무것도 기록하지 않는다 (일일 한도와 무관)', async () => {
    await seedKey('anthropic');
    const { deps } = makeLlmDeps({
      routes: [
        {
          match: ANTHROPIC_MESSAGES_URL,
          respond: () => jsonResponse(anthropicOkBody('claude-opus-5-5')),
        },
      ],
    });
    await run(deps, 'anthropic');
    await run(makeLlmDeps().deps, 'openai'); // missing_model 경로
    expect(await db.select().from(llmCall)).toHaveLength(0);
    expect(await db.select().from(jobs)).toHaveLength(0);
  });

  it('행이 없어도 제공자 행을 만들어 결과를 기록한다 (revision 0)', async () => {
    const { deps } = makeLlmDeps();
    const out = await run(deps, 'openai');
    expect(out.stored).toBe(true);
    expect(await row('openai')).toMatchObject({
      revision: 0,
      lastTestJobId: 77,
      lastTestOk: false,
    });
  });

  it('테스트 도중 관리자가 모델을 바꾸면 revision 이 달라져 결과를 버린다 (stale)', async () => {
    await seedKey('anthropic');
    await setProviderModel(db, 'anthropic', 'claude-a', clock.now());
    const before = (await row('anthropic')).revision;
    const { deps } = makeLlmDeps({
      routes: [
        {
          match: ANTHROPIC_MESSAGES_URL,
          respond: async () => {
            // 네트워크 호출 중에 관리자가 모델을 변경한다
            await setProviderModel(db, 'anthropic', 'claude-b', clock.now());
            return jsonResponse(anthropicOkBody('claude-a'));
          },
        },
      ],
    });
    const out = await run(deps, 'anthropic');
    expect(out.stored).toBe(false);
    expect(out.result.ok).toBe(true);
    const r = await row('anthropic');
    expect(r.revision).toBe(before + 1);
    expect(r.model).toBe('claude-b');
    expect(r.lastTestJobId).toBeNull();
    expect(r.lastTestOk).toBeNull();
    expect(r.lastTestAt).toBeNull();
    expect(captured.records.find((x) => x.msg === 'llm.connection_test_stale')).toMatchObject({
      provider: 'anthropic',
    });
  });

  it('테스트 도중 키를 바꾸거나 삭제해도 같다', async () => {
    await seedKey('openai');
    const { deps } = makeLlmDeps({
      routes: [
        {
          match: OPENAI_RESPONSES_URL,
          respond: async () => {
            await seedKey('openai', `${PLAIN_API_KEY}-new`);
            return jsonResponse(openaiOkBody('gpt-5.1'));
          },
        },
      ],
      env: { openaiModel: 'gpt-5.1' },
    });
    const out = await run(deps, 'openai');
    expect(out.stored).toBe(false);
    expect((await row('openai')).lastTestAt).toBeNull();
  });

  it('실패 결과도 stale 이면 버린다', async () => {
    await setProviderModel(db, 'ollama', 'a:1b', clock.now());
    const { deps } = makeLlmDeps({
      routes: [
        {
          match: '/api/chat',
          respond: async () => {
            await setProviderModel(db, 'ollama', 'b:1b', clock.now());
            return new Response('x', { status: 500 });
          },
        },
      ],
    });
    const out = await run(deps, 'ollama');
    expect(out.stored).toBe(false);
    expect((await row('ollama')).lastTestErrorCode).toBeNull();
  });

  it('missing_key 결과도 revision 가드를 따른다 (설정이 그대로면 저장)', async () => {
    await ensureProviderRow(db, 'anthropic', clock.now());
    const out = await run(makeLlmDeps().deps, 'anthropic');
    expect(out.stored).toBe(true);
  });

  it('같은 revision 에서 다시 테스트하면 이전 결과를 새 결과로 교체한다', async () => {
    await seedKey('anthropic');
    const ok = makeLlmDeps({
      routes: [
        {
          match: ANTHROPIC_MESSAGES_URL,
          respond: () => jsonResponse(anthropicOkBody('claude-opus-5-5')),
        },
      ],
    });
    await run(ok.deps, 'anthropic', 1);
    clock.advance(60_000);
    const bad = makeLlmDeps({
      routes: [
        {
          match: ANTHROPIC_MESSAGES_URL,
          respond: () => jsonStatus(429, anthropicErrorBody('rate_limit_error', 'x')),
        },
      ],
    });
    await run(bad.deps, 'anthropic', 2);
    expect(await row('anthropic')).toMatchObject({
      lastTestJobId: 2,
      lastTestOk: false,
      lastTestErrorCode: 'rate_limited',
      lastTestHttpStatus: 429,
    });
  });

  it('한 제공자의 테스트는 다른 제공자 행을 건드리지 않는다', async () => {
    await seedKey('anthropic');
    await setProviderModel(db, 'openai', 'gpt-5.1', clock.now());
    const before = await row('openai');
    const { deps } = makeLlmDeps({
      routes: [
        {
          match: ANTHROPIC_MESSAGES_URL,
          respond: () => jsonResponse(anthropicOkBody('claude-opus-5-5')),
        },
      ],
    });
    await run(deps, 'anthropic');
    const after = await row('openai');
    expect(after).toEqual(before);
  });
});

describe('중단(abort)된 실행은 아무것도 기록하지 않는다 (B1)', () => {
  /** 호출 도중 워커가 종료되는 상황: 신호를 abort 하고 fetch 는 AbortError 로 끝난다 */
  const abortingFetch = (controller: AbortController): typeof fetch => {
    return (input, init) => {
      queueMicrotask(() => controller.abort());
      return hangingFetch(input, init);
    };
  };

  it('연결 테스트: 신호가 중단되면 작업은 예외로 끝나고 이전 테스트 결과가 그대로다', async () => {
    await seedKey('anthropic');
    const okDeps = makeLlmDeps({
      routes: [
        {
          match: ANTHROPIC_MESSAGES_URL,
          respond: () => jsonResponse(anthropicOkBody('claude-opus-5-5')),
        },
      ],
    });
    await run(okDeps.deps, 'anthropic', 5);
    const before = await row('anthropic');
    expect(before.lastTestJobId).toBe(5);
    const finishedLogsBefore = captured.records.filter(
      (r) => r.msg === 'llm.connection_test_finished',
    ).length;

    const controller = new AbortController();
    const { deps } = makeLlmDeps({
      fetchImpl: abortingFetch(controller),
      timeouts: { cloudMs: 5_000 },
    });
    clock.advance(60_000);
    await expect(
      runConnectionTestJob(
        { db, llm: deps, clock, logger: captured.logger, jobId: 6, signal: controller.signal },
        'anthropic',
      ),
    ).rejects.toThrow(new Error(LLM_JOB_ABORTED_MESSAGE));
    expect(controller.signal.aborted).toBe(true);
    expect(await row('anthropic')).toEqual(before);
    // 중단된 6번 실행은 완료 로그도 남기지 않는다
    expect(captured.records.filter((r) => r.msg === 'llm.connection_test_finished')).toHaveLength(
      finishedLogsBefore,
    );
  });

  it('연결 테스트: 처음 실행이 중단되면 결과 행에 아무 값도 쓰지 않는다 (실패 코드 포함)', async () => {
    await seedKey('openai');
    const controller = new AbortController();
    const { deps } = makeLlmDeps({
      fetchImpl: abortingFetch(controller),
      timeouts: { cloudMs: 5_000 },
      env: { openaiModel: 'gpt-5.1' },
    });
    await expect(
      runConnectionTestJob(
        { db, llm: deps, clock, logger: captured.logger, jobId: 9, signal: controller.signal },
        'openai',
      ),
    ).rejects.toThrow(new Error(LLM_JOB_ABORTED_MESSAGE));
    const r = await row('openai');
    expect(r.lastTestJobId).toBeNull();
    expect(r.lastTestOk).toBeNull();
    expect(r.lastTestErrorCode).toBeNull();
    expect(r.lastTestAt).toBeNull();
    expect(captured.records.find((x) => x.msg === 'llm.connection_test_finished')).toBeUndefined();
  });

  it('중단 시 던지는 오류는 고정 문구이며 벤더 오류 메시지·키 원문을 담지 않는다 (R3)', async () => {
    await seedKey('anthropic');
    const controller = new AbortController();
    // 호출이 중단된 뒤 키가 반사된 벤더 오류 메시지로 끝나는 상황
    const vendorMessage = `upstream said: bad key ${PLAIN_API_KEY}`;
    const { deps } = makeLlmDeps({
      fetchImpl: async () => {
        controller.abort();
        throw new Error(vendorMessage);
      },
      timeouts: { cloudMs: 5_000 },
    });
    const err = await runConnectionTestJob(
      { db, llm: deps, clock, logger: captured.logger, jobId: 12, signal: controller.signal },
      'anthropic',
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe(LLM_JOB_ABORTED_MESSAGE);
    expect(LLM_JOB_ABORTED_MESSAGE).toBe('aborted: worker shutdown or lease lost');
    expect((err as Error).cause).toBeUndefined();
    expect(String((err as Error).stack)).not.toContain(PLAIN_API_KEY);
    expect(captured.text()).not.toContain(PLAIN_API_KEY);
  });

  it('신호가 중단되지 않은 시간 초과는 기존처럼 timeout 으로 기록한다 (양성 대조)', async () => {
    await seedKey('anthropic');
    const controller = new AbortController();
    const { deps } = makeLlmDeps({ fetchImpl: hangingFetch, timeouts: { cloudMs: 40 } });
    const out = await runConnectionTestJob(
      { db, llm: deps, clock, logger: captured.logger, jobId: 3, signal: controller.signal },
      'anthropic',
    );
    expect(out.result).toMatchObject({ ok: false, errorCode: 'timeout' });
    expect((await row('anthropic')).lastTestErrorCode).toBe('timeout');
  });
});

describe('오래된 작업 결과는 더 최근 결과를 덮어쓰지 않는다 (B1, writeTestResult)', () => {
  const result = (jobId: number, ok: boolean) => ({
    jobId,
    ok,
    errorCode: ok ? null : ('timeout' as const),
    httpStatus: ok ? 200 : null,
    latencyMs: 10,
    model: 'claude-opus-5-5',
    keySource: 'db' as const,
    testedAt: new Date('2026-12-02T01:00:00.000Z'),
  });

  it('저장된 job id 보다 작은 job 의 결과는 false 를 돌려주고 행이 그대로다', async () => {
    await ensureProviderRow(db, 'anthropic', clock.now());
    const rev = (await row('anthropic')).revision;
    expect(await writeTestResult(db, 'anthropic', rev, result(10, true))).toBe(true);
    const before = await row('anthropic');

    expect(await writeTestResult(db, 'anthropic', rev, result(9, false))).toBe(false);
    expect(await row('anthropic')).toEqual(before);
    expect(before).toMatchObject({ lastTestJobId: 10, lastTestOk: true });
  });

  it('같은 job id(재실행)와 더 큰 job id 는 덮어쓴다', async () => {
    await ensureProviderRow(db, 'anthropic', clock.now());
    const rev = (await row('anthropic')).revision;
    expect(await writeTestResult(db, 'anthropic', rev, result(10, true))).toBe(true);
    expect(await writeTestResult(db, 'anthropic', rev, result(10, false))).toBe(true);
    expect(await row('anthropic')).toMatchObject({ lastTestJobId: 10, lastTestOk: false });
    expect(await writeTestResult(db, 'anthropic', rev, result(11, true))).toBe(true);
    expect(await row('anthropic')).toMatchObject({ lastTestJobId: 11, lastTestOk: true });
  });

  it('결과가 한 번도 없으면(last_test_job_id NULL) 어떤 job 이든 저장한다', async () => {
    await ensureProviderRow(db, 'anthropic', clock.now());
    const rev = (await row('anthropic')).revision;
    expect(await writeTestResult(db, 'anthropic', rev, result(1, true))).toBe(true);
  });

  it('관리자가 설정을 바꿔 결과가 지워진 뒤에는 오래된 job id 라도 같은 revision 이면 저장된다', async () => {
    await ensureProviderRow(db, 'anthropic', clock.now());
    await writeTestResult(db, 'anthropic', 0, result(10, true));
    await setProviderModel(db, 'anthropic', 'claude-b', clock.now());
    const after = await row('anthropic');
    expect(after.lastTestJobId).toBeNull();
    expect(await writeTestResult(db, 'anthropic', after.revision, result(2, true))).toBe(true);
  });

  it('runConnectionTestJob: 더 큰 job 결과가 이미 있으면 stored=false 로 끝나고 stale 로그를 남긴다', async () => {
    await seedKey('anthropic');
    const ok = makeLlmDeps({
      routes: [
        {
          match: ANTHROPIC_MESSAGES_URL,
          respond: () => jsonResponse(anthropicOkBody('claude-opus-5-5')),
        },
      ],
    });
    await run(ok.deps, 'anthropic', 20);
    const before = await row('anthropic');
    const out = await run(ok.deps, 'anthropic', 19);
    expect(out.stored).toBe(false);
    expect(await row('anthropic')).toEqual(before);
    expect(captured.records.find((x) => x.msg === 'llm.connection_test_stale')).toMatchObject({
      provider: 'anthropic',
    });
  });
});

describe('응답이 알려 준 모델 이름 검증 (B5)', () => {
  const anthropicWith = (reported: string) =>
    makeLlmDeps({
      routes: [
        {
          match: ANTHROPIC_MESSAGES_URL,
          respond: () => jsonResponse(anthropicOkBody(reported)),
        },
      ],
    });

  it.each([
    ['129자 이상(클라우드 형식 초과)', 'a'.repeat(129)],
    ['공백·제어문자 포함', 'claude x\n<script>'],
    ['형식에 맞지 않는 시작 문자', '-claude'],
    ['빈 문자열', ''],
  ])('Anthropic: %s 이면 설정된 모델 이름을 저장한다', async (_n, reported) => {
    await seedKey('anthropic');
    const { deps } = anthropicWith(reported);
    const out = await run(deps, 'anthropic');
    expect(out.result).toMatchObject({ ok: true, model: 'claude-opus-5-5' });
    expect((await row('anthropic')).lastTestModel).toBe('claude-opus-5-5');
  });

  it('Anthropic: 형식에 맞는 응답 모델은 그대로 저장한다 (양성 대조)', async () => {
    await seedKey('anthropic');
    const { deps } = anthropicWith('claude-opus-5-5-20261101');
    await run(deps, 'anthropic');
    expect((await row('anthropic')).lastTestModel).toBe('claude-opus-5-5-20261101');
  });

  it('OpenAI: 형식에 맞지 않는 응답 모델이면 설정된 모델을 저장한다', async () => {
    await seedKey('openai');
    const { deps } = makeLlmDeps({
      routes: [
        {
          match: OPENAI_RESPONSES_URL,
          respond: () => jsonResponse(openaiOkBody('gpt 5 \u0000 weird')),
        },
      ],
      env: { openaiModel: 'gpt-5.1' },
    });
    const out = await run(deps, 'openai');
    expect(out.result).toMatchObject({ ok: true, model: 'gpt-5.1' });
    expect((await row('openai')).lastTestModel).toBe('gpt-5.1');
  });

  it('Ollama: 201자 응답 모델은 버리고 설정된 모델을 저장한다, 200자는 허용한다', async () => {
    await setProviderModel(db, 'ollama', 'qwen3:8b', clock.now());
    const tooLong = `a${'b'.repeat(200)}`;
    expect(tooLong).toHaveLength(201);
    const bad = makeLlmDeps({
      routes: [{ match: '/api/chat', respond: () => jsonResponse(ollamaChatBody(tooLong)) }],
    });
    await run(bad.deps, 'ollama', 1);
    expect((await row('ollama')).lastTestModel).toBe('qwen3:8b');

    const edge = `a${'b'.repeat(199)}`;
    expect(edge).toHaveLength(200);
    const good = makeLlmDeps({
      routes: [{ match: '/api/chat', respond: () => jsonResponse(ollamaChatBody(edge)) }],
    });
    await run(good.deps, 'ollama', 2);
    expect((await row('ollama')).lastTestModel).toBe(edge);
  });

  it('Ollama: 형식이 맞지 않는 응답 모델이면 설정된 모델을 저장한다', async () => {
    await setProviderModel(db, 'ollama', 'qwen3:8b', clock.now());
    const { deps } = makeLlmDeps({
      routes: [
        { match: '/api/chat', respond: () => jsonResponse(ollamaChatBody('bad model\nname')) },
      ],
    });
    await run(deps, 'ollama');
    expect((await row('ollama')).lastTestModel).toBe('qwen3:8b');
  });
});

describe('런타임 경계: 워커 표식이 없으면 작업이 키 해석 전에 거부된다 (LS5)', () => {
  it('표식이 없는 새 모듈에서는 DecryptNotAllowedError 로 끝나고 외부 호출·결과 기록이 없다', async () => {
    await seedKey('anthropic');
    vi.resetModules();
    const runtime = await import('@/core/llm/runtime');
    const jobsMod = await import('@/core/llm/jobs');
    expect(runtime.isWorkerProcess()).toBe(false);
    const { deps, fake } = makeLlmDeps({
      routes: [
        {
          match: ANTHROPIC_MESSAGES_URL,
          respond: () => jsonResponse(anthropicOkBody('claude-opus-5-5')),
        },
      ],
    });
    await expect(
      jobsMod.runConnectionTestJob(
        { db, llm: deps, clock, logger: captured.logger, jobId: 1 },
        'anthropic',
      ),
    ).rejects.toBeInstanceOf(runtime.DecryptNotAllowedError);
    expect(fake.calls).toHaveLength(0);
    const r = await row('anthropic');
    expect(r.lastTestJobId).toBeNull();
    expect(r.lastTestOk).toBeNull();
    expect(captured.text()).not.toContain(PLAIN_API_KEY);
  });
});

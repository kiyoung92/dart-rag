// M5-13/M5-19/M5-30: 제공자 어댑터 요청 형태 — 가짜 fetch 로 실제 SDK/HTTP 요청 본문을 검사한다 (외부 호출 없음).
// 스키마 포함, 도구 정의 없음, think:false / num_ctx / store:false, 오류 분류, 키·본문이 오류·로그에 남지 않음.
import { describe, expect, it } from 'vitest';
import { classifyLlmError } from '@/core/llm/errors';
import { dispatchStructuredGenerate } from '@/core/llm/generate';
import { generateAnthropic } from '@/core/llm/generate-anthropic';
import { generateMock } from '@/core/llm/generate-mock';
import { generateOllama } from '@/core/llm/generate-ollama';
import { generateOpenAI } from '@/core/llm/generate-openai';
import type { StructuredGenerateInput } from '@/core/llm/types';
import { QA_JSON_SCHEMA, QA_SCHEMA_NAME, QA_SYSTEM_PROMPT } from '@/core/qa/prompt';
import { SUMMARY_JSON_SCHEMA, SYSTEM_PROMPT } from '@/core/summaries/prompt';
import { createCapturedLogger } from '../../support/capture-logger';
import { createFakeFetch, jsonResponse, type RecordedCall } from '../../support/fake-fetch';
import {
  ANTHROPIC_MESSAGES_URL,
  ANTHROPIC_TEST_KEY,
  OLLAMA_BASE,
  OPENAI_RESPONSES_URL,
  OPENAI_TEST_KEY,
  anthropicErrorBody,
  hangingFetch,
  jsonStatus,
} from '../../support/llm-fixtures';

const USER =
  '<document>\n[p00000] 보통주식 1,000,000주를 발행합니다.\n[p00001] 발행가액 | 5,000원\n</document>';
const BULLETS = JSON.stringify({ bullets: [{ text: '요약', quotes: ['발행가액 | 5,000원'] }] });

function input(over: Partial<StructuredGenerateInput> = {}): StructuredGenerateInput {
  return {
    provider: 'ollama',
    model: 'qwen3:8b',
    apiKey: null,
    system: SYSTEM_PROMPT,
    user: USER,
    schema: SUMMARY_JSON_SCHEMA,
    maxOutputTokens: 2000,
    timeoutMs: 5000,
    fetch: createFakeFetch([]).fetch,
    ollamaBaseUrl: OLLAMA_BASE,
    ollamaNumCtx: 32768,
    anthropicEffort: 'medium',
    anthropicServerFallbacks: false,
    ...over,
  };
}

const body = (c: RecordedCall) => JSON.parse(c.body ?? 'null') as Record<string, unknown>;
const noTools = (b: Record<string, unknown>) => {
  expect(b).not.toHaveProperty('tools');
  expect(b).not.toHaveProperty('functions');
  expect(b).not.toHaveProperty('tool_choice');
  expect(b).not.toHaveProperty('function_call');
};

describe('Ollama (generateOllama)', () => {
  const ok = (extra: Record<string, unknown> = {}) =>
    jsonResponse({
      model: 'qwen3:8b',
      message: { role: 'assistant', content: BULLETS },
      done: true,
      done_reason: 'stop',
      prompt_eval_count: 6406,
      eval_count: 714,
      ...extra,
    });

  it('요청: /api/chat, stream:false, think:false, format=스키마, num_ctx/num_predict/temperature:0, 시스템+사용자 메시지, 도구 없음', async () => {
    const fake = createFakeFetch([{ match: '/api/chat', respond: () => ok() }]);
    const r = await generateOllama(input({ fetch: fake.fetch }));
    expect(fake.calls).toHaveLength(1);
    const call = fake.calls[0]!;
    expect(call.url).toBe(`${OLLAMA_BASE}/api/chat`);
    expect(call.method).toBe('POST');
    const b = body(call);
    expect(b).toMatchObject({
      model: 'qwen3:8b',
      stream: false,
      think: false,
      format: SUMMARY_JSON_SCHEMA,
      options: { num_ctx: 32768, num_predict: 2000, temperature: 0 },
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: USER },
      ],
    });
    noTools(b);
    expect(r).toEqual({
      text: BULLETS,
      modelUsed: 'qwen3:8b',
      inputTokens: 6406,
      outputTokens: 714,
      stopReason: 'stop',
    });
  });

  it('문서 텍스트는 사용자 메시지의 <document> 구분자 안에만 있고 시스템 메시지에는 없다 (M5-19)', async () => {
    const fake = createFakeFetch([{ match: '/api/chat', respond: () => ok() }]);
    await generateOllama(input({ fetch: fake.fetch }));
    const msgs = body(fake.calls[0]!).messages as Array<{ role: string; content: string }>;
    expect(msgs[0]!.content).not.toContain('발행가액');
    expect(msgs[1]!.content.startsWith('<document>')).toBe(true);
    expect(msgs[1]!.content.endsWith('</document>')).toBe(true);
  });

  it('prompt_eval_count 가 num_ctx − num_predict 이상이면 경고 로그 (본문 없음)', async () => {
    const captured = createCapturedLogger();
    const fake = createFakeFetch([
      { match: '/api/chat', respond: () => ok({ prompt_eval_count: 31000 }) },
    ]);
    await generateOllama(input({ fetch: fake.fetch, logger: captured.logger }));
    const rec = captured.records.find((r) => r.msg === 'llm.context_near_limit');
    expect(rec).toBeDefined();
    expect(captured.text()).not.toContain('발행가액');
  });

  it('여유가 있으면 경고하지 않는다', async () => {
    const captured = createCapturedLogger();
    const fake = createFakeFetch([{ match: '/api/chat', respond: () => ok() }]);
    await generateOllama(input({ fetch: fake.fetch, logger: captured.logger }));
    expect(captured.records.find((r) => r.msg === 'llm.context_near_limit')).toBeUndefined();
  });

  it('비 2xx 는 상태 코드로 분류한다 (404 model_not_found, 500 provider_error)', async () => {
    for (const [status, code] of [
      [404, 'model_not_found'],
      [500, 'provider_error'],
      [400, 'bad_request'],
    ] as const) {
      const fake = createFakeFetch([
        { match: '/api/chat', respond: () => new Response('내부 본문 노출 금지', { status }) },
      ]);
      const err = await generateOllama(input({ fetch: fake.fetch })).catch((e: unknown) => e);
      expect(classifyLlmError(err)).toEqual({ code, httpStatus: status });
      expect((err as Error).message).not.toContain('내부 본문');
    }
  });

  it('JSON 이 아닌 응답은 invalid_response', async () => {
    const fake = createFakeFetch([{ match: '/api/chat', respond: () => new Response('not json') }]);
    const err = await generateOllama(input({ fetch: fake.fetch })).catch((e: unknown) => e);
    expect(classifyLlmError(err).code).toBe('invalid_response');
  });

  it('응답이 오지 않으면 시간 제한으로 timeout 분류 (M5-13)', async () => {
    const err = await generateOllama(input({ fetch: hangingFetch, timeoutMs: 30 })).catch(
      (e: unknown) => e,
    );
    expect(classifyLlmError(err).code).toBe('timeout');
  });

  it('작업 취소 신호가 오면 즉시 중단한다', async () => {
    const ctl = new AbortController();
    const p = generateOllama(input({ fetch: hangingFetch, signal: ctl.signal, timeoutMs: 60_000 }));
    ctl.abort();
    await expect(p).rejects.toBeDefined();
  });

  it('연결 거부는 network_error', async () => {
    const fake = createFakeFetch([
      {
        match: '/api/chat',
        respond: [
          Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }),
        ],
      },
    ]);
    const err = await generateOllama(input({ fetch: fake.fetch })).catch((e: unknown) => e);
    expect(classifyLlmError(err).code).toBe('network_error');
  });
});

describe('Anthropic (generateAnthropic)', () => {
  const okMsg = (over: Record<string, unknown> = {}) =>
    jsonStatus(200, {
      id: 'msg_test',
      type: 'message',
      role: 'assistant',
      model: 'claude-opus-5-5',
      content: [{ type: 'text', text: BULLETS }],
      stop_reason: 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: 800, output_tokens: 120 },
      ...over,
    });
  const base = () =>
    input({ provider: 'anthropic', model: 'claude-opus-5-5', apiKey: ANTHROPIC_TEST_KEY });

  it('요청(GA 비스트리밍): output_config{effort, format json_schema}, 시스템·사용자, max_tokens, 도구·thinking·prefill 없음', async () => {
    const fake = createFakeFetch([{ match: ANTHROPIC_MESSAGES_URL, respond: () => okMsg() }]);
    const r = await generateAnthropic({ ...base(), fetch: fake.fetch });
    expect(fake.calls).toHaveLength(1);
    const call = fake.calls[0]!;
    expect(call.url).toBe(ANTHROPIC_MESSAGES_URL);
    const b = body(call);
    expect(b).toMatchObject({
      model: 'claude-opus-5-5',
      max_tokens: 2000,
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content: USER }],
      output_config: {
        effort: 'medium',
        format: { type: 'json_schema', schema: SUMMARY_JSON_SCHEMA },
      },
    });
    expect(b.stream).not.toBe(true);
    expect(b).not.toHaveProperty('thinking');
    expect(b).not.toHaveProperty('fallbacks');
    noTools(b);
    // 마지막 메시지는 사용자 (assistant prefill 없음)
    const msgs = b.messages as Array<{ role: string }>;
    expect(msgs.at(-1)!.role).toBe('user');
    expect(call.headers['anthropic-beta']).toBeUndefined();
    expect(r).toEqual({
      text: BULLETS,
      modelUsed: 'claude-opus-5-5',
      inputTokens: 800,
      outputTokens: 120,
      stopReason: 'end_turn',
    });
  });

  it('effort 설정이 요청에 반영된다', async () => {
    const fake = createFakeFetch([{ match: ANTHROPIC_MESSAGES_URL, respond: () => okMsg() }]);
    await generateAnthropic({ ...base(), fetch: fake.fetch, anthropicEffort: 'high' });
    expect(body(fake.calls[0]!).output_config).toMatchObject({ effort: 'high' });
  });

  it('ANTHROPIC_SERVER_FALLBACKS=true 일 때만 beta 서버 측 폴백 요청을 보낸다', async () => {
    const fake = createFakeFetch([{ match: ANTHROPIC_MESSAGES_URL, respond: () => okMsg() }]);
    await generateAnthropic({ ...base(), fetch: fake.fetch, anthropicServerFallbacks: true });
    const call = fake.calls[0]!;
    expect(call.headers['anthropic-beta']).toContain('server-side-fallback-2026-07-01');
    const b = body(call);
    expect(b).toMatchObject({ fallbacks: 'default' });
    noTools(b);
  });

  it('refusal 중단 사유와 텍스트 블록 이어 붙이기', async () => {
    const fake = createFakeFetch([
      {
        match: ANTHROPIC_MESSAGES_URL,
        respond: () =>
          okMsg({
            content: [
              { type: 'text', text: '{"bullets"' },
              { type: 'text', text: ':[]}' },
            ],
            stop_reason: 'refusal',
          }),
      },
    ]);
    const r = await generateAnthropic({ ...base(), fetch: fake.fetch });
    expect(r.text).toBe('{"bullets":[]}');
    expect(r.stopReason).toBe('refusal');
  });

  it('재시도하지 않는다: 500 이어도 요청은 1회 (ADR-009)', async () => {
    const fake = createFakeFetch([
      {
        match: ANTHROPIC_MESSAGES_URL,
        respond: () => jsonStatus(500, anthropicErrorBody('api_error', '서버 오류 내부 본문')),
      },
    ]);
    const err = await generateAnthropic({ ...base(), fetch: fake.fetch }).catch((e: unknown) => e);
    expect(fake.calls).toHaveLength(1);
    expect(classifyLlmError(err)).toEqual({ code: 'provider_error', httpStatus: 500 });
  });

  it.each([
    [401, 'auth_failed'],
    [403, 'permission_denied'],
    [404, 'model_not_found'],
    [429, 'rate_limited'],
    [400, 'bad_request'],
  ] as const)('HTTP %i 는 %s 로 분류한다', async (status, code) => {
    const fake = createFakeFetch([
      {
        match: ANTHROPIC_MESSAGES_URL,
        respond: () => jsonStatus(status, anthropicErrorBody('x', '본문')),
      },
    ]);
    const err = await generateAnthropic({ ...base(), fetch: fake.fetch }).catch((e: unknown) => e);
    expect(classifyLlmError(err).code).toBe(code);
  });

  it('M5-30: 벤더 오류 본문이 API 키를 되풀이해도 분류 결과(고정 코드)에는 키가 없다', async () => {
    const fake = createFakeFetch([
      {
        match: ANTHROPIC_MESSAGES_URL,
        respond: () =>
          jsonStatus(
            401,
            anthropicErrorBody('authentication_error', `invalid x-api-key ${ANTHROPIC_TEST_KEY}`),
          ),
      },
    ]);
    const err = await generateAnthropic({ ...base(), fetch: fake.fetch }).catch((e: unknown) => e);
    const classified = classifyLlmError(err);
    expect(JSON.stringify(classified)).not.toContain(ANTHROPIC_TEST_KEY);
    expect(classified.code).toBe('auth_failed');
  });

  it('응답이 오지 않으면 timeout', async () => {
    const err = await generateAnthropic({ ...base(), fetch: hangingFetch, timeoutMs: 30 }).catch(
      (e: unknown) => e,
    );
    expect(classifyLlmError(err).code).toBe('timeout');
  });
});

describe('OpenAI (generateOpenAI)', () => {
  const okResp = (over: Record<string, unknown> = {}) =>
    jsonStatus(200, {
      id: 'resp_test',
      object: 'response',
      created_at: 1_780_000_000,
      status: 'completed',
      model: 'gpt-5.5',
      output: [
        {
          type: 'message',
          id: 'msg_1',
          status: 'completed',
          role: 'assistant',
          content: [{ type: 'output_text', text: BULLETS, annotations: [] }],
        },
      ],
      parallel_tool_calls: true,
      tool_choice: 'auto',
      tools: [],
      usage: { input_tokens: 700, output_tokens: 90, total_tokens: 790 },
      ...over,
    });
  const base = () => input({ provider: 'openai', model: 'gpt-5.5', apiKey: OPENAI_TEST_KEY });

  it('요청(Responses API): instructions/input, max_output_tokens, store:false, text.format json_schema strict, 도구 없음', async () => {
    const fake = createFakeFetch([{ match: OPENAI_RESPONSES_URL, respond: () => okResp() }]);
    const r = await generateOpenAI({ ...base(), fetch: fake.fetch });
    expect(fake.calls).toHaveLength(1);
    const b = body(fake.calls[0]!);
    expect(b).toMatchObject({
      model: 'gpt-5.5',
      instructions: SYSTEM_PROMPT,
      input: USER,
      max_output_tokens: 2000,
      store: false,
      text: {
        format: {
          type: 'json_schema',
          name: 'filing_summary',
          strict: true,
          schema: SUMMARY_JSON_SCHEMA,
        },
      },
    });
    noTools(b);
    expect(r).toEqual({
      text: BULLETS,
      modelUsed: 'gpt-5.5',
      inputTokens: 700,
      outputTokens: 90,
      stopReason: 'completed',
    });
  });

  it('refusal 내용이 있으면 stopReason=refusal', async () => {
    const fake = createFakeFetch([
      {
        match: OPENAI_RESPONSES_URL,
        respond: () =>
          okResp({
            output: [
              {
                type: 'message',
                id: 'msg_1',
                status: 'completed',
                role: 'assistant',
                content: [{ type: 'refusal', refusal: '거부합니다' }],
              },
            ],
          }),
      },
    ]);
    const r = await generateOpenAI({ ...base(), fetch: fake.fetch });
    expect(r.stopReason).toBe('refusal');
  });

  it('incomplete 는 incomplete:<사유>', async () => {
    const fake = createFakeFetch([
      {
        match: OPENAI_RESPONSES_URL,
        respond: () =>
          okResp({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }),
      },
    ]);
    const r = await generateOpenAI({ ...base(), fetch: fake.fetch });
    expect(r.stopReason).toBe('incomplete:max_output_tokens');
  });

  it('재시도하지 않는다: 500 이어도 요청 1회, 키·벤더 본문은 분류 결과에 없다 (M5-30)', async () => {
    const fake = createFakeFetch([
      {
        match: OPENAI_RESPONSES_URL,
        respond: () =>
          jsonStatus(500, {
            error: {
              message: `server error ${OPENAI_TEST_KEY}`,
              type: 'server_error',
              param: null,
              code: null,
            },
          }),
      },
    ]);
    const err = await generateOpenAI({ ...base(), fetch: fake.fetch }).catch((e: unknown) => e);
    expect(fake.calls).toHaveLength(1);
    const classified = classifyLlmError(err);
    expect(classified).toEqual({ code: 'provider_error', httpStatus: 500 });
    expect(JSON.stringify(classified)).not.toContain(OPENAI_TEST_KEY);
  });

  it('응답이 오지 않으면 timeout', async () => {
    const err = await generateOpenAI({ ...base(), fetch: hangingFetch, timeoutMs: 30 }).catch(
      (e: unknown) => e,
    );
    expect(classifyLlmError(err).code).toBe('timeout');
  });
});

describe('모의 생성 (generateMock) / 디스패처', () => {
  it('"[라벨] 텍스트" 줄에서 5자 이상인 줄을 앞에서 최대 2개 골라 결정적으로 인용한다', async () => {
    const user =
      '<document>\n[p00000] 짧음\n[p00001] 보통주식 1,000,000주를 발행합니다.\n[p00002] 발행가액 | 5,000원\n[p00003] 세번째 줄 입니다\n</document>';
    const r = await generateMock(input({ provider: 'mock', model: 'mock', user }));
    const parsed = JSON.parse(r.text) as { bullets: Array<{ text: string; quotes: string[] }> };
    expect(parsed.bullets).toEqual([
      { text: '모의 요약 1', quotes: ['보통주식 1,000,000주를 발행합니다.'] },
      { text: '모의 요약 2', quotes: ['발행가액 | 5,000원'] },
    ]);
    expect(r.modelUsed).toBe('mock');
    // 같은 입력 → 같은 출력
    const again = await generateMock(input({ provider: 'mock', model: 'mock', user }));
    expect(again.text).toBe(r.text);
  });

  it('외부 호출이 없다 (fetch 를 부르지 않는다)', async () => {
    const fake = createFakeFetch([]);
    await generateMock(input({ provider: 'mock', fetch: fake.fetch }));
    expect(fake.calls).toHaveLength(0);
  });

  it('디스패처는 제공자별 어댑터로 보낸다 (mock 은 fetch 없이 동작)', async () => {
    const fake = createFakeFetch([]);
    const r = await dispatchStructuredGenerate(input({ provider: 'mock', fetch: fake.fetch }));
    expect(r.modelUsed).toBe('mock');
    expect(fake.calls).toHaveLength(0);
  });
});

// P2-M3-4: Q&A 스키마(QA_JSON_SCHEMA)로 부를 때의 요청 형태 — 스키마 그대로 전달, 도구 없음, OpenAI 스키마 이름 report_qa
describe('Q&A 스키마 요청 형태 (P2-M3)', () => {
  const QA_USER =
    '<question>\n반도체 매출은?\n</question>\n<document>\n# 발췌 1 — II. 사업의 내용\n[f1.p00001] 반도체 부문 매출은 증가했습니다.\n</document>';
  const QA_BODY = JSON.stringify({
    answerable: true,
    statements: [{ text: '매출이 증가했다', quotes: ['반도체 부문 매출은 증가했습니다'] }],
  });
  const qaInput = (over: Partial<StructuredGenerateInput> = {}) =>
    input({ system: QA_SYSTEM_PROMPT, user: QA_USER, schema: QA_JSON_SCHEMA, ...over });

  it('Ollama: format=QA 스키마, 시스템·사용자 메시지, 도구 없음, 질문이 시스템 메시지에 섞이지 않는다', async () => {
    const fake = createFakeFetch([
      {
        match: '/api/chat',
        respond: () =>
          jsonResponse({
            model: 'qwen3:8b',
            message: { role: 'assistant', content: QA_BODY },
            done: true,
            done_reason: 'stop',
          }),
      },
    ]);
    const r = await generateOllama(qaInput({ fetch: fake.fetch }));
    const b = body(fake.calls[0]!);
    expect(b).toMatchObject({
      stream: false,
      think: false,
      format: QA_JSON_SCHEMA,
      messages: [
        { role: 'system', content: QA_SYSTEM_PROMPT },
        { role: 'user', content: QA_USER },
      ],
    });
    noTools(b);
    const msgs = b.messages as Array<{ role: string; content: string }>;
    expect(msgs[0]!.content).not.toContain('반도체 매출은?');
    expect(r.text).toBe(QA_BODY);
  });

  it('Anthropic: output_config.format 에 QA 스키마, 도구 없음', async () => {
    const fake = createFakeFetch([
      {
        match: ANTHROPIC_MESSAGES_URL,
        respond: () =>
          jsonStatus(200, {
            id: 'msg_test',
            type: 'message',
            role: 'assistant',
            model: 'claude-opus-5-5',
            content: [{ type: 'text', text: QA_BODY }],
            stop_reason: 'end_turn',
            stop_sequence: null,
            usage: { input_tokens: 800, output_tokens: 120 },
          }),
      },
    ]);
    await generateAnthropic(
      qaInput({
        provider: 'anthropic',
        model: 'claude-opus-5-5',
        apiKey: ANTHROPIC_TEST_KEY,
        fetch: fake.fetch,
      }),
    );
    expect(fake.calls).toHaveLength(1);
    const b = body(fake.calls[0]!);
    expect(b).toMatchObject({
      system: QA_SYSTEM_PROMPT,
      messages: [{ role: 'user', content: QA_USER }],
      output_config: { format: { type: 'json_schema', schema: QA_JSON_SCHEMA } },
    });
    noTools(b);
  });

  const openaiOk = () =>
    jsonStatus(200, {
      id: 'resp_test',
      object: 'response',
      created_at: 1_780_000_000,
      status: 'completed',
      model: 'gpt-5.5',
      output: [
        {
          type: 'message',
          id: 'msg_1',
          status: 'completed',
          role: 'assistant',
          content: [{ type: 'output_text', text: QA_BODY, annotations: [] }],
        },
      ],
      parallel_tool_calls: true,
      tool_choice: 'auto',
      tools: [],
      usage: { input_tokens: 700, output_tokens: 90, total_tokens: 790 },
    });

  it("OpenAI: schemaName 'report_qa' 가 text.format.name 으로 가고 QA 스키마·strict·store:false, 도구 없음", async () => {
    const fake = createFakeFetch([{ match: OPENAI_RESPONSES_URL, respond: () => openaiOk() }]);
    await generateOpenAI(
      qaInput({
        provider: 'openai',
        model: 'gpt-5.5',
        apiKey: OPENAI_TEST_KEY,
        schemaName: QA_SCHEMA_NAME,
        fetch: fake.fetch,
      }),
    );
    const b = body(fake.calls[0]!);
    expect(QA_SCHEMA_NAME).toBe('report_qa');
    expect(b).toMatchObject({
      instructions: QA_SYSTEM_PROMPT,
      input: QA_USER,
      store: false,
      text: {
        format: { type: 'json_schema', name: 'report_qa', strict: true, schema: QA_JSON_SCHEMA },
      },
    });
    noTools(b);
  });

  it("OpenAI: schemaName 을 주지 않으면 기본 이름은 여전히 'filing_summary' 다 (요약 호환)", async () => {
    const fake = createFakeFetch([{ match: OPENAI_RESPONSES_URL, respond: () => openaiOk() }]);
    await generateOpenAI(
      qaInput({
        provider: 'openai',
        model: 'gpt-5.5',
        apiKey: OPENAI_TEST_KEY,
        fetch: fake.fetch,
      }),
    );
    expect(body(fake.calls[0]!)).toMatchObject({ text: { format: { name: 'filing_summary' } } });
  });

  it('모의 생성: Q&A 스키마면 { answerable: true, statements } 모양으로 "[라벨] 텍스트" 줄을 최대 2개 인용한다', async () => {
    const user =
      '<question>\n질문\n</question>\n<document>\n# 발췌 1\n[f1.p00000] 짧음\n[f1.p00001] 보통주식 1,000,000주를 발행합니다.\n[f1.p00002] 발행가액 | 5,000원\n[f1.p00003] 세번째 줄 입니다\n</document>';
    const r = await generateMock(qaInput({ provider: 'mock', model: 'mock', user }));
    expect(JSON.parse(r.text)).toEqual({
      answerable: true,
      statements: [
        { text: '모의 답변 1', quotes: ['보통주식 1,000,000주를 발행합니다.'] },
        { text: '모의 답변 2', quotes: ['발행가액 | 5,000원'] },
      ],
    });
    expect(r.modelUsed).toBe('mock');
    // 머리 줄('# 발췌')은 인용 후보가 아니다
    expect(r.text).not.toContain('발췌 1');
  });

  it('모의 생성: 고를 줄이 없으면 { answerable: false, statements: [] }', async () => {
    const r = await generateMock(
      qaInput({ provider: 'mock', model: 'mock', user: '<question>\n질문\n</question>' }),
    );
    expect(JSON.parse(r.text)).toEqual({ answerable: false, statements: [] });
  });

  it('모의 생성: 요약 스키마 출력은 그대로 { bullets } 다 (Q&A 변경이 요약을 바꾸지 않는다)', async () => {
    const user = '<document>\n[p00001] 보통주식 1,000,000주를 발행합니다.\n</document>';
    const r = await generateMock(input({ provider: 'mock', model: 'mock', user }));
    expect(Object.keys(JSON.parse(r.text) as object)).toEqual(['bullets']);
  });

  it('모의 생성: 외부 호출이 없다 (Q&A 스키마에서도 fetch 를 부르지 않는다)', async () => {
    const fake = createFakeFetch([]);
    await dispatchStructuredGenerate(
      qaInput({ provider: 'mock', model: 'mock', fetch: fake.fetch }),
    );
    expect(fake.calls).toHaveLength(0);
  });
});

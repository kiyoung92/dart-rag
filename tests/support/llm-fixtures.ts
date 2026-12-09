// M3 LLM 설정 테스트 픽스처: Ollama /api/tags·/api/show 본문, Anthropic/OpenAI 성공·오류 본문, 워커 LLM 의존성 빌더.
// 모든 키·암호화 키는 합성 값이다 (실제 값 없음). 실제 외부 호출은 하지 않는다.
import type { LlmWorkerDeps } from '@/core/llm/types';
import { createFakeFetch, jsonResponse, type FakeFetch, type FakeRoute } from './fake-fetch';

/** 합성 APP_ENCRYPTION_KEY (base64 32바이트) */
export const TEST_ENCRYPTION_KEY = Buffer.alloc(32, 0x11).toString('base64');
/** 다른 암호화 키 (키 교체/불일치 시나리오) */
export const OTHER_ENCRYPTION_KEY = Buffer.alloc(32, 0x22).toString('base64');
/** hex 형식 (64자) */
export const TEST_ENCRYPTION_KEY_HEX = Buffer.alloc(32, 0x33).toString('hex');

/**
 * 합성 API 키. 벤더 접두어(sk-)가 없어 패턴 마스킹에 걸리지 않는다
 * → 로그에 나타나지 않는 것은 등록된 비밀값(registerSecret) 마스킹 덕분임을 검증할 수 있다.
 */
export const PLAIN_API_KEY = 'example-plain-key-0000001234567890';
/** 접두어가 있는 합성 키 (벤더 형식) */
export const ANTHROPIC_TEST_KEY = 'sk-ant-example-key-0000000000000000000000';
export const OPENAI_TEST_KEY = 'sk-proj-example-key-000000000000000000000';

export const OLLAMA_BASE = 'http://ollama.test:11434';

interface TagModel {
  name: string;
  family: string;
  parameter_size: string;
  size: number;
  capabilities?: string[];
}

/** Ollama 0.x /api/tags 의 모델 항목 모양 (capabilities 포함) */
function tagEntry(m: TagModel, withCapabilities: boolean) {
  return {
    name: m.name,
    model: m.name,
    modified_at: '2026-11-20T10:00:00.000+09:00',
    size: m.size,
    digest: 'a'.repeat(64),
    details: {
      parent_model: '',
      format: 'gguf',
      family: m.family,
      families: [m.family],
      parameter_size: m.parameter_size,
      quantization_level: 'Q4_K_M',
    },
    ...(withCapabilities ? { capabilities: m.capabilities } : {}),
  };
}

export const OLLAMA_MODELS: TagModel[] = [
  {
    name: 'qwen3:8b',
    family: 'qwen3',
    parameter_size: '8.2B',
    size: 5_225_388_164,
    capabilities: ['completion', 'tools', 'thinking'],
  },
  {
    name: 'llama3.1:8b',
    family: 'llama',
    parameter_size: '8.0B',
    size: 4_920_753_328,
    capabilities: ['completion', 'tools'],
  },
  {
    name: 'exaone3.5:7.8b',
    family: 'exaone',
    parameter_size: '7.8B',
    size: 4_800_000_000,
    capabilities: ['completion'],
  },
  {
    name: 'qwen2.5:7b',
    family: 'qwen2',
    parameter_size: '7.6B',
    size: 4_683_087_332,
    capabilities: ['completion', 'tools'],
  },
  {
    name: 'bge-m3:latest',
    family: 'bert',
    parameter_size: '566.70M',
    size: 1_157_000_000,
    capabilities: ['embedding'],
  },
];

/** capabilities 가 있는 /api/tags 본문 */
export function ollamaTagsBody(models: TagModel[] = OLLAMA_MODELS) {
  return { models: models.map((m) => tagEntry(m, true)) };
}

/** capabilities 가 없는 구버전 /api/tags 본문 */
export function ollamaTagsBodyLegacy(models: TagModel[] = OLLAMA_MODELS) {
  return { models: models.map((m) => tagEntry(m, false)) };
}

/** /api/show 본문 (모델 파일 등은 생략하고 capabilities 만) */
export function ollamaShowBody(capabilities: string[] | undefined) {
  return {
    license: 'x',
    modelfile: '# Modelfile',
    details: { family: 'x' },
    ...(capabilities ? { capabilities } : {}),
  };
}

/** /api/chat 성공 본문 */
export function ollamaChatBody(model: string) {
  return {
    model,
    created_at: '2026-12-02T00:00:00Z',
    message: { role: 'assistant', content: 'p' },
    done: true,
    done_reason: 'length',
  };
}

/** Anthropic messages.create 성공 본문 */
export function anthropicOkBody(model: string) {
  return {
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    model,
    content: [{ type: 'text', text: 'p' }],
    stop_reason: 'max_tokens',
    stop_sequence: null,
    usage: { input_tokens: 8, output_tokens: 1 },
  };
}

/** Anthropic 오류 본문 */
export function anthropicErrorBody(type: string, message: string) {
  return { type: 'error', error: { type, message } };
}

/** OpenAI responses.create 성공 본문 (status 는 completed 또는 incomplete) */
export function openaiOkBody(model: string, status: 'completed' | 'incomplete' = 'completed') {
  return {
    id: 'resp_test',
    object: 'response',
    created_at: 1_780_000_000,
    status,
    model,
    output: [],
    parallel_tool_calls: true,
    tool_choice: 'auto',
    tools: [],
    usage: { input_tokens: 8, output_tokens: 16, total_tokens: 24 },
  };
}

/** OpenAI 오류 본문 */
export function openaiErrorBody(code: string, message: string) {
  return { error: { message, type: 'invalid_request_error', param: null, code } };
}

export const ANTHROPIC_MESSAGES_URL = 'https://api.anthropic.com/v1/messages';
export const OPENAI_RESPONSES_URL = 'https://api.openai.com/v1/responses';

/** 응답 상태와 JSON 본문 (SDK 가 오류를 해석할 수 있게 content-type 포함) */
export function jsonStatus(status: number, body: unknown, headers: Record<string, string> = {}) {
  return jsonResponse(body, {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

/** 가짜 fetch + 워커 LLM 의존성 빌더 */
export function makeLlmDeps(
  opts: {
    routes?: FakeRoute[];
    encryptionKeyRaw?: string | undefined;
    ollamaBaseUrl?: string;
    env?: Partial<LlmWorkerDeps['env']>;
    timeouts?: LlmWorkerDeps['timeouts'];
    /** 가짜 fetch 대신 사용할 함수 (타임아웃 시나리오 등) */
    fetchImpl?: typeof fetch;
  } = {},
): { deps: LlmWorkerDeps; fake: FakeFetch } {
  const fake = createFakeFetch(opts.routes ?? []);
  const deps: LlmWorkerDeps = {
    fetch: opts.fetchImpl ?? fake.fetch,
    ollamaBaseUrl: opts.ollamaBaseUrl ?? OLLAMA_BASE,
    encryptionKeyRaw: 'encryptionKeyRaw' in opts ? opts.encryptionKeyRaw : TEST_ENCRYPTION_KEY,
    env: {
      provider: 'none',
      anthropicModel: 'claude-opus-5-5',
      ...opts.env,
    },
    ...(opts.timeouts ? { timeouts: opts.timeouts } : {}),
  };
  return { deps, fake };
}

/** 취소 신호가 오면 AbortError 로 끝나는, 응답이 오지 않는 fetch */
export const hangingFetch: typeof fetch = (_input, init) =>
  new Promise((_resolve, reject) => {
    const signal = init?.signal;
    if (!signal) return;
    const abort = () => reject(new DOMException('The operation was aborted.', 'AbortError'));
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });

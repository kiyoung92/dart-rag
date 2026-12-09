// 워커 LLM 의존성 (env 에서 만든다). 테스트는 가짜 fetch 와 값을 직접 주입한다.

import type { EnvLlmProvider } from '../llm-settings/repository';

export interface LlmWorkerTimeouts {
  /** Ollama 모델 목록(/api/tags, /api/show) 요청 시간 제한 (기본 10초) */
  ollamaListMs?: number;
  /** Ollama 연결 테스트(/api/chat) 시간 제한 (기본 60초, 모델 콜드 로드 고려) */
  ollamaChatMs?: number;
  /** Anthropic/OpenAI 연결 테스트 시간 제한 (기본 30초) */
  cloudMs?: number;
}

export interface LlmWorkerDeps {
  fetch: typeof globalThis.fetch;
  /** env OLLAMA_BASE_URL (화면·API 로는 바꿀 수 없다) */
  ollamaBaseUrl: string;
  /** env APP_ENCRYPTION_KEY 원문 (없으면 저장된 키를 쓸 수 없다) */
  encryptionKeyRaw: string | undefined;
  /** env 의 LLM 설정 (DB 설정이 없을 때의 대체값) */
  env: {
    provider: EnvLlmProvider;
    anthropicModel: string;
    anthropicKey?: string;
    openaiModel?: string;
    openaiKey?: string;
    ollamaModel?: string;
  };
  timeouts?: LlmWorkerTimeouts;
}

export const DEFAULT_LLM_TIMEOUTS: Required<LlmWorkerTimeouts> = {
  ollamaListMs: 10_000,
  ollamaChatMs: 60_000,
  cloudMs: 30_000,
};

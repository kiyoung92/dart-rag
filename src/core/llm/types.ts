// 워커 LLM 의존성 (env 에서 만든다). 테스트는 가짜 fetch 와 값을 직접 주입한다.

import type { EnvLlmProvider } from '../llm-settings/repository';
import type { Logger } from '../shared/logger';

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

// ---------------------------------------------------------------------------
// 구조화 출력 생성 (M5 요약, P2-M3 Q&A). 도구·함수 정의는 어떤 요청에도 넣지 않는다 (M5-19)
// ---------------------------------------------------------------------------

/** 요약 생성에 쓰는 제공자 (mock 은 테스트·개발 전용) */
export type GenerateProvider = 'ollama' | 'anthropic' | 'openai' | 'mock';

export interface StructuredGenerateInput {
  provider: GenerateProvider;
  model: string;
  /** Ollama·mock 은 null */
  apiKey: string | null;
  system: string;
  user: string;
  /** 구조화 출력 JSON 스키마 */
  schema: Record<string, unknown>;
  /** 스키마 이름 (OpenAI text.format.name). 생략 시 'filing_summary' (P2-M3 Q&A 는 'report_qa') */
  schemaName?: string;
  maxOutputTokens: number;
  timeoutMs: number;
  /** 작업 취소 신호 (리스 상실·종료) */
  signal?: AbortSignal;
  fetch: typeof globalThis.fetch;
  ollamaBaseUrl: string;
  ollamaNumCtx: number;
  anthropicEffort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  anthropicServerFallbacks: boolean;
  /** 경고 로그용 (본문·키는 남기지 않는다) */
  logger?: Logger;
}

export interface StructuredGenerateResult {
  /** 제공자가 돌려준 원시 텍스트 (JSON 이어야 하지만 검증은 호출부가 한다) */
  text: string;
  modelUsed: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  /** 제공자 중단 사유 (refusal / max_tokens / stop 등) */
  stopReason: string | null;
}

/** 생성 함수 (테스트는 가짜를 주입한다). 실패는 예외로 던진다 (classifyLlmError 로 분류) */
export type StructuredGenerateFn = (
  input: StructuredGenerateInput,
) => Promise<StructuredGenerateResult>;

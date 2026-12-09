// LLM 설정(M3, ADR-027)의 제공자 목록·라벨·입력 형식·오류 코드 (브라우저·서버 공용, isomorphic).
// - DB 스키마(src/db/schema/llm.ts), Route Handler, 워커(src/core/llm), UI 가 함께 사용한다.
// - 서버 모듈(src/core, src/db 등)을 import 하지 않는다.
// - 외부 서비스 비밀 변수 이름을 이 파일에 적지 않는다 (웹 코드 정적 검사 대상).

/** 설정 화면에서 다루는 실제 제공자 */
export const LLM_PROVIDER_IDS = ['ollama', 'anthropic', 'openai'] as const;
export type LlmProviderId = (typeof LLM_PROVIDER_IDS)[number];

/** 활성 제공자로 저장할 수 있는 값 ('none' = 명시적 비활성). 'mock' 은 저장할 수 없다 */
export const LLM_ACTIVE_PROVIDERS = ['none', ...LLM_PROVIDER_IDS] as const;
export type LlmActiveProvider = (typeof LLM_ACTIVE_PROVIDERS)[number];

/** API 키를 저장하는 제공자 (Ollama 는 키가 없다) */
export const API_KEY_PROVIDERS = ['anthropic', 'openai'] as const;
export type ApiKeyProviderId = (typeof API_KEY_PROVIDERS)[number];

/** 화면 라벨. mock 은 env 로만 켤 수 있는 테스트 전용 값이다 */
export const LLM_PROVIDER_LABELS: Record<LlmActiveProvider | 'mock', string> = {
  none: '사용 안 함',
  ollama: 'Ollama (로컬)',
  anthropic: 'Claude (Anthropic)',
  openai: 'OpenAI',
  mock: 'mock (테스트 전용)',
};

/** env 에 모델이 없을 때 Anthropic 의 기본 모델 (env 스키마 기본값과 같다) */
export const ANTHROPIC_DEFAULT_MODEL = 'claude-opus-5-5';

/** Ollama 모델 이름 (예: qwen3:8b, exaone3.5:7.8b, hf.co/u/r:Q4_K_M) */
export const OLLAMA_MODEL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._\-/:]{0,199}$/;

/** 클라우드 모델 이름 (예: claude-opus-5-5, gpt-5.1, ft:gpt-4o-mini:org:x:id) */
export const CLOUD_MODEL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/** API 키: 공백 없는 출력 가능 ASCII 20–512자 (앞뒤 공백 제거 후 검사, 접두어는 강제하지 않음) */
export const API_KEY_RE = /^[\x21-\x7E]{20,512}$/;

/** 저장된 API 키 표시용 끝 4자리 길이 */
export const API_KEY_LAST4_LENGTH = 4;

export function isLlmProviderId(value: unknown): value is LlmProviderId {
  return typeof value === 'string' && (LLM_PROVIDER_IDS as readonly string[]).includes(value);
}

export function isLlmActiveProvider(value: unknown): value is LlmActiveProvider {
  return typeof value === 'string' && (LLM_ACTIVE_PROVIDERS as readonly string[]).includes(value);
}

export function isApiKeyProvider(value: unknown): value is ApiKeyProviderId {
  return typeof value === 'string' && (API_KEY_PROVIDERS as readonly string[]).includes(value);
}

/** 제공자별 모델 이름 형식 검사 */
export function isValidModelName(provider: LlmProviderId, model: string): boolean {
  return provider === 'ollama' ? OLLAMA_MODEL_NAME_RE.test(model) : CLOUD_MODEL_NAME_RE.test(model);
}

/**
 * 연결 테스트·모델 목록 새로고침 결과의 고정 오류 코드.
 * 제공자 응답 본문은 저장하지 않고 이 집합의 코드만 기록한다 (DB CHECK 없이 TS 로 강제, ADR-025 방식).
 */
export const LLM_ERROR_CODES = [
  'missing_model',
  'missing_key',
  'encryption_key_missing',
  'key_decrypt_failed',
  'auth_failed',
  'permission_denied',
  'model_not_found',
  'rate_limited',
  'bad_request',
  'timeout',
  'network_error',
  'provider_error',
  'invalid_response',
  'capabilities_unavailable',
  'internal_error',
] as const;

export type LlmErrorCode = (typeof LLM_ERROR_CODES)[number];

export const LLM_ERROR_LABELS: Record<LlmErrorCode, string> = {
  missing_model: '모델이 설정되지 않았습니다',
  missing_key: 'API 키가 설정되지 않았습니다',
  encryption_key_missing: '서버에 APP_ENCRYPTION_KEY 가 없어 저장된 키를 쓸 수 없습니다',
  key_decrypt_failed: '저장된 API 키를 복호화할 수 없습니다 (다시 등록하세요)',
  auth_failed: 'API 키 인증 실패',
  permission_denied: '권한이 없습니다 (키 권한 또는 모델 접근 권한 확인)',
  model_not_found: '모델을 찾을 수 없습니다',
  rate_limited: '호출 한도 초과 또는 결제/할당량 문제',
  bad_request: '요청이 거부되었습니다 (모델·파라미터 확인)',
  timeout: '응답 시간 초과',
  network_error: '연결 실패 (주소·네트워크 확인)',
  provider_error: '제공자 서버 오류 (잠시 후 다시 시도)',
  invalid_response: '응답 형식을 해석할 수 없습니다',
  capabilities_unavailable: '모델 기능 정보를 확인할 수 없습니다 (Ollama 를 업데이트하세요)',
  internal_error: '내부 오류',
};

export function isLlmErrorCode(value: unknown): value is LlmErrorCode {
  return typeof value === 'string' && (LLM_ERROR_CODES as readonly string[]).includes(value);
}

/** 모델 목록에서 제외된 이유 */
export const OLLAMA_EXCLUDED_REASONS = ['no_completion', 'unknown_capabilities'] as const;
export type OllamaExcludedReason = (typeof OLLAMA_EXCLUDED_REASONS)[number];

export const OLLAMA_EXCLUDED_REASON_LABELS: Record<OllamaExcludedReason, string> = {
  no_completion: '텍스트 생성 미지원 (임베딩 등)',
  unknown_capabilities: '기능 정보 없음',
};

/** 저장·표시하는 모델 목록 최대 길이 */
export const OLLAMA_MODELS_MAX = 200;

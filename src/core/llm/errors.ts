// LLM 연결 테스트·모델 목록 오류 분류 (워커 전용).
// 제공자 응답 본문은 저장하지 않고 고정 코드(LLM_ERROR_CODES)와 HTTP 상태만 남긴다.
// 원본 메시지는 마스킹 로거로 300자까지만 경고 로그에 남긴다 (llm.vendor_error).

import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import type { LlmErrorCode } from '../../lib/llm-settings';
import type { Logger } from '../shared/logger';
import { maskString } from '../shared/logger';

export interface ClassifiedLlmError {
  code: LlmErrorCode;
  httpStatus: number | null;
}

/** Ollama HTTP 오류 (2xx 가 아닌 응답) */
export class OllamaHttpError extends Error {
  constructor(readonly status: number) {
    super(`Ollama HTTP ${status}`);
    this.name = 'OllamaHttpError';
  }
}

/** 응답을 해석할 수 없음 (크기 초과, JSON 아님, 형식 불일치) */
export class LlmInvalidResponseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LlmInvalidResponseError';
  }
}

/** 고정 코드로 끝나는 실패 (예: 모든 모델의 기능 정보 없음) */
export class LlmCodedError extends Error {
  constructor(
    readonly code: LlmErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'LlmCodedError';
  }
}

/** HTTP 상태 → 고정 코드 */
export function codeForHttpStatus(status: number): LlmErrorCode {
  if (status === 401) return 'auth_failed';
  if (status === 403) return 'permission_denied';
  if (status === 404) return 'model_not_found';
  if (status === 402 || status === 429) return 'rate_limited';
  if (status === 408) return 'timeout';
  if (status >= 500) return 'provider_error';
  if (status >= 400) return 'bad_request';
  return 'invalid_response';
}

const NETWORK_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
]);

/** fetch 의 TimeoutError/AbortError 여부 */
function isAbortLike(err: unknown): boolean {
  return (
    err instanceof Error &&
    (err.name === 'TimeoutError' || err.name === 'AbortError' || err.name === 'APIUserAbortError')
  );
}

/** fetch 의 네트워크 오류(연결 거부·DNS 실패·리다이렉트 차단 등) 여부 */
function isNetworkError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as { code?: unknown }).code;
  if (typeof code === 'string' && NETWORK_ERROR_CODES.has(code)) return true;
  const cause = (err as { cause?: unknown }).cause;
  if (cause instanceof Error) {
    const causeCode = (cause as { code?: unknown }).code;
    if (typeof causeCode === 'string' && NETWORK_ERROR_CODES.has(causeCode)) return true;
  }
  // undici 의 fetch 실패는 TypeError('fetch failed') 로 온다 (redirect: 'error' 차단 포함)
  return err instanceof TypeError;
}

/** SDK·fetch·Ollama 오류를 고정 코드로 분류한다 */
export function classifyLlmError(err: unknown): ClassifiedLlmError {
  if (err instanceof LlmCodedError) return { code: err.code, httpStatus: null };
  if (err instanceof LlmInvalidResponseError) return { code: 'invalid_response', httpStatus: null };
  if (err instanceof OllamaHttpError) {
    return { code: codeForHttpStatus(err.status), httpStatus: err.status };
  }

  // SDK 오류 (시간 초과는 연결 오류의 하위 클래스이므로 먼저 검사)
  if (
    err instanceof Anthropic.APIConnectionTimeoutError ||
    err instanceof OpenAI.APIConnectionTimeoutError ||
    err instanceof Anthropic.APIUserAbortError ||
    err instanceof OpenAI.APIUserAbortError
  ) {
    return { code: 'timeout', httpStatus: null };
  }
  if (err instanceof Anthropic.APIConnectionError || err instanceof OpenAI.APIConnectionError) {
    return { code: 'network_error', httpStatus: null };
  }
  if (err instanceof Anthropic.APIError || err instanceof OpenAI.APIError) {
    const status = typeof err.status === 'number' ? err.status : null;
    if (status === null) return { code: 'internal_error', httpStatus: null };
    return { code: codeForHttpStatus(status), httpStatus: status };
  }

  if (isAbortLike(err)) return { code: 'timeout', httpStatus: null };
  if (err instanceof SyntaxError) return { code: 'invalid_response', httpStatus: null };
  if (isNetworkError(err)) return { code: 'network_error', httpStatus: null };
  return { code: 'internal_error', httpStatus: null };
}

/** 제공자 오류 메시지를 마스킹·300자 제한해 경고 로그로 남긴다 (저장하지 않는다) */
export function logVendorError(
  logger: Logger,
  provider: string,
  classified: ClassifiedLlmError,
  err: unknown,
): void {
  const raw = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  logger.warn('llm.vendor_error', {
    provider,
    errorCode: classified.code,
    httpStatus: classified.httpStatus,
    message: maskString(raw).slice(0, 300),
  });
}

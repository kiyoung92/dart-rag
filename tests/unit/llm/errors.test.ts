// M3 (LS8): SDK·fetch·Ollama 오류 → 고정 코드 분류, 제공자 오류 본문 비저장(로그는 마스킹·300자)
import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { afterEach, describe, expect, it } from 'vitest';
import {
  LlmCodedError,
  LlmInvalidResponseError,
  OllamaHttpError,
  classifyLlmError,
  codeForHttpStatus,
  logVendorError,
} from '@/core/llm/errors';
import { LLM_ERROR_CODES } from '@/lib/llm-settings';
import { MASK, clearRegisteredSecrets, registerSecret } from '@/core/shared/logger';
import { createCapturedLogger } from '../../support/capture-logger';

afterEach(() => clearRegisteredSecrets());

describe('codeForHttpStatus', () => {
  it.each([
    [401, 'auth_failed'],
    [403, 'permission_denied'],
    [404, 'model_not_found'],
    [402, 'rate_limited'],
    [429, 'rate_limited'],
    [408, 'timeout'],
    [400, 'bad_request'],
    [413, 'bad_request'],
    [422, 'bad_request'],
    [500, 'provider_error'],
    [502, 'provider_error'],
    [503, 'provider_error'],
    [529, 'provider_error'],
    [302, 'invalid_response'],
  ] as const)('HTTP %i → %s', (status, code) => {
    expect(codeForHttpStatus(status)).toBe(code);
  });

  it('모든 반환값은 정의된 고정 코드다', () => {
    for (let s = 100; s < 600; s++) {
      expect(LLM_ERROR_CODES).toContain(codeForHttpStatus(s));
    }
  });
});

describe('classifyLlmError', () => {
  it.each([
    [401, 'auth_failed'],
    [403, 'permission_denied'],
    [404, 'model_not_found'],
    [429, 'rate_limited'],
    [400, 'bad_request'],
    [500, 'provider_error'],
    [529, 'provider_error'],
  ] as const)('Anthropic SDK HTTP %i → %s', (status, code) => {
    const err = Anthropic.APIError.generate(
      status,
      { error: { message: 'x' } },
      'x',
      new Headers(),
    );
    expect(classifyLlmError(err)).toEqual({ code, httpStatus: status });
  });

  it.each([
    [401, 'auth_failed'],
    [403, 'permission_denied'],
    [404, 'model_not_found'],
    [429, 'rate_limited'],
    [400, 'bad_request'],
    [503, 'provider_error'],
  ] as const)('OpenAI SDK HTTP %i → %s', (status, code) => {
    const err = OpenAI.APIError.generate(status, { error: { message: 'x' } }, 'x', new Headers());
    expect(classifyLlmError(err)).toEqual({ code, httpStatus: status });
  });

  it('SDK 시간 초과는 timeout (연결 오류보다 먼저 판정)', () => {
    expect(classifyLlmError(new Anthropic.APIConnectionTimeoutError())).toEqual({
      code: 'timeout',
      httpStatus: null,
    });
    expect(classifyLlmError(new OpenAI.APIConnectionTimeoutError())).toEqual({
      code: 'timeout',
      httpStatus: null,
    });
  });

  it('SDK 사용자 취소는 timeout 으로 취급한다', () => {
    expect(classifyLlmError(new Anthropic.APIUserAbortError()).code).toBe('timeout');
    expect(classifyLlmError(new OpenAI.APIUserAbortError()).code).toBe('timeout');
  });

  it('SDK 연결 오류는 network_error', () => {
    expect(classifyLlmError(new Anthropic.APIConnectionError({ cause: new Error('x') })).code).toBe(
      'network_error',
    );
    expect(classifyLlmError(new OpenAI.APIConnectionError({ cause: new Error('x') })).code).toBe(
      'network_error',
    );
  });

  it('상태 코드가 없는 SDK 오류는 internal_error', () => {
    // generate(undefined, ...) 는 SDK 가 연결 오류로 바꾸므로 APIError 를 직접 만든다
    const err = new Anthropic.APIError(undefined, undefined, 'no status', undefined);
    expect(classifyLlmError(err)).toEqual({ code: 'internal_error', httpStatus: null });
  });

  it('fetch 의 TimeoutError/AbortError 는 timeout', () => {
    const t = new Error('t');
    t.name = 'TimeoutError';
    const a = new DOMException('aborted', 'AbortError');
    expect(classifyLlmError(t).code).toBe('timeout');
    expect(classifyLlmError(a).code).toBe('timeout');
  });

  it('연결 거부·DNS 실패(원인 코드)와 fetch TypeError 는 network_error', () => {
    const refused = Object.assign(new TypeError('fetch failed'), {
      cause: Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }),
    });
    expect(classifyLlmError(refused)).toEqual({ code: 'network_error', httpStatus: null });
    const dns = Object.assign(new Error('getaddrinfo'), { code: 'ENOTFOUND' });
    expect(classifyLlmError(dns).code).toBe('network_error');
    expect(classifyLlmError(new TypeError('fetch failed')).code).toBe('network_error');
  });

  it('Ollama HTTP 오류는 상태 코드를 매핑하고 404 는 model_not_found', () => {
    expect(classifyLlmError(new OllamaHttpError(404))).toEqual({
      code: 'model_not_found',
      httpStatus: 404,
    });
    expect(classifyLlmError(new OllamaHttpError(500))).toEqual({
      code: 'provider_error',
      httpStatus: 500,
    });
  });

  it('해석 불가 응답은 invalid_response', () => {
    expect(classifyLlmError(new LlmInvalidResponseError('x')).code).toBe('invalid_response');
    expect(classifyLlmError(new SyntaxError('Unexpected token')).code).toBe('invalid_response');
  });

  it('고정 코드 오류는 그 코드를 그대로 쓴다', () => {
    expect(classifyLlmError(new LlmCodedError('capabilities_unavailable', 'x')).code).toBe(
      'capabilities_unavailable',
    );
  });

  it('알 수 없는 값은 internal_error 로 모은다', () => {
    expect(classifyLlmError(new Error('weird')).code).toBe('internal_error');
    expect(classifyLlmError('string error').code).toBe('internal_error');
    expect(classifyLlmError(undefined).code).toBe('internal_error');
  });

  it('분류 결과에는 원본 메시지·본문이 들어 있지 않다 (code, httpStatus 두 필드뿐)', () => {
    const err = Anthropic.APIError.generate(
      401,
      { error: { message: 'invalid x-api-key: SECRET-BODY-TEXT' } },
      'SECRET-BODY-TEXT',
      new Headers(),
    );
    const out = classifyLlmError(err);
    expect(Object.keys(out).sort()).toEqual(['code', 'httpStatus']);
    expect(JSON.stringify(out)).not.toContain('SECRET-BODY-TEXT');
  });
});

describe('logVendorError', () => {
  const secret = 'echoed-secret-key-VALUE-0123456789';

  it('등록된 비밀값을 가리고 warn 레벨 llm.vendor_error 로 남긴다', () => {
    registerSecret(secret);
    const cap = createCapturedLogger();
    logVendorError(
      cap.logger,
      'anthropic',
      { code: 'auth_failed', httpStatus: 401 },
      new Error(`invalid key ${secret}`),
    );
    expect(cap.records).toHaveLength(1);
    const rec = cap.records[0]!;
    expect(rec).toMatchObject({
      level: 'warn',
      msg: 'llm.vendor_error',
      provider: 'anthropic',
      errorCode: 'auth_failed',
      httpStatus: 401,
    });
    expect(cap.text()).not.toContain(secret);
    expect(String(rec.message)).toContain(MASK);
  });

  it('메시지는 300자로 제한한다', () => {
    const cap = createCapturedLogger();
    logVendorError(
      cap.logger,
      'openai',
      { code: 'provider_error', httpStatus: 500 },
      new Error('x'.repeat(1000)),
    );
    expect(String(cap.records[0]!.message).length).toBeLessThanOrEqual(300);
  });

  it('300자 경계에 걸친 비밀값도 일부가 남지 않는다 (마스킹 후 자른다)', () => {
    registerSecret(secret);
    const cap = createCapturedLogger();
    // "Error: " 접두(7자) 뒤 280자 채움 → 비밀값이 300자 경계(인덱스 287~321)에 걸친다
    logVendorError(
      cap.logger,
      'openai',
      { code: 'auth_failed', httpStatus: 401 },
      new Error(`${'x'.repeat(280)}${secret}${'y'.repeat(50)}`),
    );
    const text = cap.text();
    expect(text).not.toContain(secret);
    expect(text).not.toContain(secret.slice(0, 12));
  });

  it('Error 가 아닌 값도 문자열로 남긴다', () => {
    const cap = createCapturedLogger();
    logVendorError(cap.logger, 'ollama', { code: 'internal_error', httpStatus: null }, 'plain');
    expect(cap.records[0]!.message).toBe('plain');
  });
});

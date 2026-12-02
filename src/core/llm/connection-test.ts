// 제공자별 최소 연결 테스트 호출 (워커 전용).
// - 생성 요청 1회로 키·모델 접근·결제 상태·실제 요청 경로를 함께 확인한다 (출력 1~16토큰).
// - SDK 는 baseURL 을 명시해 ANTHROPIC_BASE_URL / OPENAI_BASE_URL 환경 변수의 영향을 받지 않게 하고,
//   재시도 없이(maxRetries: 0) 시간 제한을 둔다. fetch 는 주입한다 (테스트 결정성).
// - Anthropic 은 thinking·prefill 을 보내지 않는다 (ADR-004 제약).

import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import type { LlmProviderId } from '../../lib/llm-settings';
import { pingOllamaChat } from './ollama';

export const ANTHROPIC_BASE_URL = 'https://api.anthropic.com';
export const OPENAI_BASE_URL = 'https://api.openai.com/v1';

export interface ConnectionCallInput {
  provider: LlmProviderId;
  model: string;
  /** Ollama 는 null */
  apiKey: string | null;
  fetch: typeof globalThis.fetch;
  ollamaBaseUrl: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface ConnectionCallResult {
  httpStatus: number;
  /** 응답에 담긴 실제 모델 (없으면 null) */
  modelUsed: string | null;
}

async function callAnthropic(input: ConnectionCallInput): Promise<ConnectionCallResult> {
  const client = new Anthropic({
    apiKey: input.apiKey ?? '',
    fetch: input.fetch,
    baseURL: ANTHROPIC_BASE_URL,
    maxRetries: 0,
    timeout: input.timeoutMs,
  });
  const { data, response } = await client.messages
    .create(
      {
        model: input.model,
        max_tokens: 1,
        messages: [{ role: 'user', content: 'ping' }],
      },
      { signal: input.signal },
    )
    .withResponse();
  return { httpStatus: response.status, modelUsed: data.model ?? null };
}

async function callOpenAI(input: ConnectionCallInput): Promise<ConnectionCallResult> {
  const client = new OpenAI({
    apiKey: input.apiKey ?? '',
    fetch: input.fetch,
    baseURL: OPENAI_BASE_URL,
    organization: null,
    project: null,
    maxRetries: 0,
    timeout: input.timeoutMs,
  });
  // max_output_tokens 의 API 최솟값은 16. status 가 incomplete 여도 2xx 면 성공으로 본다
  const { data, response } = await client.responses
    .create({ model: input.model, input: 'ping', max_output_tokens: 16 }, { signal: input.signal })
    .withResponse();
  return { httpStatus: response.status, modelUsed: data.model ?? null };
}

/** 제공자에 맞는 최소 호출 1회. 실패는 예외로 던진다 (classifyLlmError 로 분류) */
export async function runConnectionCall(input: ConnectionCallInput): Promise<ConnectionCallResult> {
  switch (input.provider) {
    case 'anthropic':
      return callAnthropic(input);
    case 'openai':
      return callOpenAI(input);
    case 'ollama':
      return pingOllamaChat(
        {
          fetch: input.fetch,
          baseUrl: input.ollamaBaseUrl,
          timeoutMs: input.timeoutMs,
          signal: input.signal,
        },
        input.model,
      );
  }
}

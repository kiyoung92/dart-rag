// Anthropic 구조화 출력 생성 (워커 전용, M5 요약).
// - 기본: GA Messages API, 비스트리밍. output_config = { effort, format: json_schema }.
//   thinking·budget_tokens·assistant prefill 은 보내지 않는다 (ADR-004 제약). 도구 정의 없음.
// - ANTHROPIC_SERVER_FALLBACKS=true 일 때만 beta 서버 측 폴백(server-side-fallback-2026-07-01, fallbacks: 'default')을
//   같은 형태로 보낸다 (실호출 검증 전이라 기본은 끔).
// - baseURL 을 명시해 ANTHROPIC_BASE_URL 환경 변수의 영향을 받지 않게 하고, 재시도 없이(maxRetries: 0) 시간 제한을 둔다.

import Anthropic from '@anthropic-ai/sdk';
import { ANTHROPIC_BASE_URL } from './connection-test';
import type { StructuredGenerateInput, StructuredGenerateResult } from './types';

interface MessageLike {
  model?: string | null;
  stop_reason?: string | null;
  content: ReadonlyArray<{ type: string; text?: string }>;
  usage?: { input_tokens?: number | null; output_tokens?: number | null } | null;
}

function toResult(msg: MessageLike): StructuredGenerateResult {
  const text = msg.content
    .flatMap((c) => (c.type === 'text' && typeof c.text === 'string' ? [c.text] : []))
    .join('');
  return {
    text,
    modelUsed: msg.model ?? null,
    inputTokens: msg.usage?.input_tokens ?? null,
    outputTokens: msg.usage?.output_tokens ?? null,
    stopReason: msg.stop_reason ?? null,
  };
}

export async function generateAnthropic(
  input: StructuredGenerateInput,
): Promise<StructuredGenerateResult> {
  const client = new Anthropic({
    apiKey: input.apiKey ?? '',
    fetch: input.fetch,
    baseURL: ANTHROPIC_BASE_URL,
    maxRetries: 0,
    timeout: input.timeoutMs,
  });
  const params = {
    model: input.model,
    max_tokens: input.maxOutputTokens,
    system: input.system,
    messages: [{ role: 'user' as const, content: input.user }],
    output_config: {
      effort: input.anthropicEffort,
      format: { type: 'json_schema' as const, schema: input.schema },
    },
  };
  if (input.anthropicServerFallbacks) {
    const msg = await client.beta.messages.create(
      {
        ...params,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        stream: false,
      },
      { signal: input.signal },
    );
    return toResult(msg);
  }
  const msg = await client.messages.create({ ...params, stream: false }, { signal: input.signal });
  return toResult(msg);
}

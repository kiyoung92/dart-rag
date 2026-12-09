// Ollama 구조화 출력 생성 (워커 전용, M5 요약).
// - POST {OLLAMA_BASE_URL}/api/chat, stream: false, think: false (qwen3 계열의 사고 토큰 방지, 스파이크 S5),
//   format = JSON 스키마, options = { num_ctx, num_predict, temperature: 0 }. 도구 정의 없음.
// - redirect: 'error', 시간 제한 + 작업 취소 신호, 응답 크기 상한(OLLAMA_CHAT_MAX_BYTES).
// - 2xx 가 아니면 OllamaHttpError (상태 코드만, 본문은 읽지 않는다).
// - prompt_eval_count 가 num_ctx − num_predict 이상이면 입력이 잘렸을 수 있어 경고 로그를 남긴다.

import { z } from 'zod';
import { LlmInvalidResponseError, OllamaHttpError } from './errors';
import { OLLAMA_CHAT_MAX_BYTES, ollamaUrl, readCappedText } from './ollama';
import type { StructuredGenerateInput, StructuredGenerateResult } from './types';

const chatResponseSchema = z.object({
  model: z.string().nullish(),
  message: z.object({ content: z.string().nullish() }).nullish(),
  done_reason: z.string().nullish(),
  prompt_eval_count: z.number().nullish(),
  eval_count: z.number().nullish(),
});

const intOrNull = (v: number | null | undefined) =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;

export async function generateOllama(
  input: StructuredGenerateInput,
): Promise<StructuredGenerateResult> {
  const timeout = AbortSignal.timeout(input.timeoutMs);
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
  const res = await input.fetch(ollamaUrl(input.ollamaBaseUrl, '/api/chat'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: input.model,
      stream: false,
      think: false,
      format: input.schema,
      options: {
        num_ctx: input.ollamaNumCtx,
        num_predict: input.maxOutputTokens,
        temperature: 0,
      },
      messages: [
        { role: 'system', content: input.system },
        { role: 'user', content: input.user },
      ],
    }),
    redirect: 'error',
    signal,
  });
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new OllamaHttpError(res.status);
  }
  const raw = await readCappedText(res, OLLAMA_CHAT_MAX_BYTES);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new LlmInvalidResponseError('JSON 응답이 아닙니다.');
  }
  const parsed = chatResponseSchema.safeParse(body);
  if (!parsed.success) throw new LlmInvalidResponseError('/api/chat 응답 형식이 다릅니다.');
  const data = parsed.data;
  const inputTokens = intOrNull(data.prompt_eval_count);
  if (inputTokens !== null && inputTokens >= input.ollamaNumCtx - input.maxOutputTokens) {
    input.logger?.warn('llm.context_near_limit', {
      provider: 'ollama',
      promptTokens: inputTokens,
      numCtx: input.ollamaNumCtx,
    });
  }
  return {
    text: data.message?.content ?? '',
    modelUsed: data.model ?? null,
    inputTokens,
    outputTokens: intOrNull(data.eval_count),
    stopReason: data.done_reason ?? null,
  };
}

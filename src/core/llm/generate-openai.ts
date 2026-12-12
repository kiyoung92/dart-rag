// OpenAI 구조화 출력 생성 (워커 전용, M5 요약·P2-M3 Q&A).
// - 스키마 이름은 input.schemaName (생략 시 'filing_summary').
// - Responses API, text.format = json_schema(strict). store: false (요청·응답을 OpenAI 에 보관하지 않음). 도구 정의 없음.
// - baseURL·organization·project 를 명시해 환경 변수의 영향을 받지 않게 하고, 재시도 없이(maxRetries: 0) 시간 제한을 둔다.
// - 중단 사유: 응답에 refusal 이 있으면 'refusal', incomplete 면 'incomplete:<사유>', 그 밖에는 status.

import OpenAI from 'openai';
import { OPENAI_BASE_URL } from './connection-test';
import type { StructuredGenerateInput, StructuredGenerateResult } from './types';

export async function generateOpenAI(
  input: StructuredGenerateInput,
): Promise<StructuredGenerateResult> {
  const client = new OpenAI({
    apiKey: input.apiKey ?? '',
    fetch: input.fetch,
    baseURL: OPENAI_BASE_URL,
    organization: null,
    project: null,
    maxRetries: 0,
    timeout: input.timeoutMs,
  });
  const r = await client.responses.create(
    {
      model: input.model,
      instructions: input.system,
      input: input.user,
      max_output_tokens: input.maxOutputTokens,
      store: false,
      text: {
        format: {
          type: 'json_schema',
          name: input.schemaName ?? 'filing_summary',
          strict: true,
          schema: input.schema,
        },
      },
    },
    { signal: input.signal },
  );
  const refused = (r.output ?? []).some(
    (item) => item.type === 'message' && item.content.some((c) => c.type === 'refusal'),
  );
  let stopReason: string | null = r.status ?? null;
  if (refused) stopReason = 'refusal';
  else if (r.status === 'incomplete') {
    const reason = r.incomplete_details?.reason;
    stopReason = reason ? `incomplete:${reason}` : 'incomplete';
  }
  return {
    text: r.output_text ?? '',
    modelUsed: r.model ?? null,
    inputTokens: r.usage?.input_tokens ?? null,
    outputTokens: r.usage?.output_tokens ?? null,
    stopReason,
  };
}

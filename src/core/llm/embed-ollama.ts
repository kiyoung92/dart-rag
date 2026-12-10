// Ollama 임베딩 클라이언트 (워커 전용, P2-M2, D11).
// - POST {OLLAMA_BASE_URL}/api/embed { model, input: 1..16개, truncate: true, keep_alive: '5m' }
// - 요청은 ollama.ts 의 ollamaRequestJson 을 그대로 쓴다 (redirect: 'error', 작업 신호 + 시간 제한, 응답 크기 상한).
// - 응답 검증: 벡터 수 = 입력 수, 차원 = EMBED_DIMENSIONS(1024), 모든 값이 유한수이고 절댓값이 EMBED_MAX_ABS_VALUE 이하
//   (pgvector 는 float4 로 저장하므로 범위를 넘는 값은 쓰기에서 DB 오류가 된다). 어긋나면 LlmInvalidResponseError.
//   bge-m3 는 정규화된 벡터를 주므로 노름은 검사하지 않는다 (P2-M3 은 코사인 거리를 쓴다).
// - 텍스트 생성 제공자 설정과 무관하고 llm_call 원장에 기록하지 않는다 (로컬·무료 호출, PD-19).
// - 로그·오류 메시지에 입력 문장과 URL 을 넣지 않는다 (호출자가 ID·건수·시간만 남긴다).
// - 배치 크기·시간 제한·keep_alive 는 P2-M0 실측값이라 env 가 아닌 상수다 (ADR-054).

import { z } from 'zod';
import { EMBED_DIMENSIONS } from '../../db/schema/reports';
import { LlmInvalidResponseError } from './errors';
import { OLLAMA_EMBED_MAX_BYTES, ollamaRequestJson } from './ollama';
import { assertWorkerProcess } from './runtime';

/** 요청 1회의 최대 입력 수 (실측: 16개 배치 p50 1.6초, 최대 4.1초) */
export const EMBED_BATCH_SIZE = 16;
/** 요청 1회 시간 제한 (콜드 로드 약 7초와 느린 장비 여유 포함) */
export const EMBED_TIMEOUT_MS = 60_000;
/** 모델 상주 시간. 연속 단위 사이에는 상주하고 작업이 끝나면 5분 뒤 내려간다 (-1 고정 금지, GPU 고려) */
export const EMBED_KEEP_ALIVE = '5m';
/** 벡터 값 절댓값 상한 (float4 최댓값 약 3.4028e38 보다 약간 작게) */
export const EMBED_MAX_ABS_VALUE = 3.4e38;

export interface EmbedOllamaDeps {
  fetch: typeof globalThis.fetch;
  baseUrl: string;
  model: string;
  /** 작업 취소 신호 (리스 상실·종료) */
  signal?: AbortSignal;
}

export interface EmbedResult {
  vectors: number[][];
  /** 응답의 prompt_eval_count (토큰 수, 없으면 null) */
  promptEvalCount: number | null;
}

/** 임베딩 함수 (테스트에서 주입 가능) */
export type EmbedFn = (deps: EmbedOllamaDeps, inputs: string[]) => Promise<EmbedResult>;

const embedResponseSchema = z.object({
  embeddings: z.array(z.array(z.number())),
  prompt_eval_count: z.number().optional(),
});

/** 입력 1..16개를 임베딩한다. 워커 프로세스가 아니면 DecryptNotAllowedError (심층 방어) */
export const embedOllama: EmbedFn = async (deps, inputs) => {
  assertWorkerProcess();
  if (inputs.length < 1 || inputs.length > EMBED_BATCH_SIZE) {
    throw new RangeError(`임베딩 입력은 1~${EMBED_BATCH_SIZE}개여야 합니다.`);
  }
  // truncate:true 는 안전망이다. 청커가 입력을 한도 안(CHUNK_MAX_CHARS, 입력 1개당 2,048 토큰 미만)으로 보장하므로
  // 잘림은 앞으로 모델·Ollama 설정이 바뀔 때만 막는다
  const { body } = await ollamaRequestJson(
    { fetch: deps.fetch, baseUrl: deps.baseUrl, timeoutMs: EMBED_TIMEOUT_MS, signal: deps.signal },
    '/api/embed',
    {
      method: 'POST',
      body: { model: deps.model, input: inputs, truncate: true, keep_alive: EMBED_KEEP_ALIVE },
    },
    OLLAMA_EMBED_MAX_BYTES,
  );
  const parsed = embedResponseSchema.safeParse(body);
  if (!parsed.success) throw new LlmInvalidResponseError('/api/embed 응답 형식이 다릅니다.');
  const { embeddings } = parsed.data;
  if (embeddings.length !== inputs.length) {
    throw new LlmInvalidResponseError('/api/embed 응답의 벡터 수가 입력 수와 다릅니다.');
  }
  for (const v of embeddings) {
    if (v.length !== EMBED_DIMENSIONS) {
      throw new LlmInvalidResponseError('/api/embed 응답의 벡터 차원이 다릅니다.');
    }
    if (!v.every((x) => Number.isFinite(x))) {
      throw new LlmInvalidResponseError('/api/embed 응답에 유한하지 않은 값이 있습니다.');
    }
    if (!v.every((x) => Math.abs(x) <= EMBED_MAX_ABS_VALUE)) {
      throw new LlmInvalidResponseError('/api/embed 응답에 float4 범위를 넘는 값이 있습니다.');
    }
  }
  const count = parsed.data.prompt_eval_count;
  return {
    vectors: embeddings,
    promptEvalCount: typeof count === 'number' && Number.isFinite(count) ? count : null,
  };
};

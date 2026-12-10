// Ollama HTTP 호출 (워커 전용): 모델 목록(/api/tags, 필요 시 /api/show)과 연결 테스트(/api/chat).
// 임베딩(/api/embed, P2-M2)은 embed-ollama.ts 가 이 모듈의 ollamaRequestJson 을 그대로 쓴다.
// - 주소는 env OLLAMA_BASE_URL 로만 정한다 (화면·API 로 바꿀 수 없음 → SSRF 표면 없음).
// - 모든 요청은 redirect: 'error' (리다이렉트를 따라가지 않는다)와 시간 제한, 응답 크기 상한을 둔다.
// - 텍스트 생성 모델만 고른다: capabilities 에 'completion' 이 있어야 포함 (임베딩 전용 모델 제외).

import { z } from 'zod';
import type { LlmOllamaExcludedEntry, LlmOllamaModelEntry } from '../../db/schema/llm';
import { OLLAMA_MODELS_MAX, OLLAMA_MODEL_NAME_RE } from '../../lib/llm-settings';
import { LlmCodedError, LlmInvalidResponseError, OllamaHttpError } from './errors';

/** /api/tags 응답 상한 */
export const OLLAMA_TAGS_MAX_BYTES = 2 * 1024 * 1024;
/** /api/show 응답 상한 (모델 파일·템플릿이 포함되어 크다) */
export const OLLAMA_SHOW_MAX_BYTES = 5 * 1024 * 1024;
/** /api/chat 응답 상한 */
export const OLLAMA_CHAT_MAX_BYTES = 1024 * 1024;
/** /api/embed 응답 상한 (16개 × 1024차원 JSON ≈ 330–420KB, P2-M2) */
export const OLLAMA_EMBED_MAX_BYTES = 2 * 1024 * 1024;
/** capabilities 가 없는 구버전 Ollama 에서 /api/show 로 확인할 최대 모델 수 */
export const OLLAMA_SHOW_FALLBACK_MAX = 50;

export interface OllamaRequestOptions {
  fetch: typeof globalThis.fetch;
  baseUrl: string;
  timeoutMs: number;
  /** 작업 취소 신호 (리스 상실·종료) */
  signal?: AbortSignal;
}

/** 기본 URL 뒤에 API 경로를 붙인다 (기본 URL 의 하위 경로 유지) */
export function ollamaUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, '')}${path}`;
}

function requestSignal(opts: OllamaRequestOptions): AbortSignal {
  const timeout = AbortSignal.timeout(opts.timeoutMs);
  return opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
}

/** 응답 본문을 상한까지만 읽는다. 넘으면 LlmInvalidResponseError */
export async function readCappedText(res: Response, maxBytes: number): Promise<string> {
  const declared = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => undefined);
    throw new LlmInvalidResponseError('응답이 너무 큽니다.');
  }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new LlmInvalidResponseError('응답이 너무 큽니다.');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * JSON 요청 1회 (redirect: 'error', 작업 신호 + 시간 제한, 응답 크기 상한).
 * 2xx 가 아니면 OllamaHttpError(status), JSON 이 아니면 LlmInvalidResponseError. 오류 메시지에 URL 을 넣지 않는다
 */
export async function ollamaRequestJson(
  opts: OllamaRequestOptions,
  path: string,
  init: { method: 'GET' | 'POST'; body?: unknown },
  maxBytes: number,
): Promise<{ status: number; body: unknown }> {
  const res = await opts.fetch(ollamaUrl(opts.baseUrl, path), {
    method: init.method,
    headers: init.body === undefined ? undefined : { 'content-type': 'application/json' },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    redirect: 'error',
    signal: requestSignal(opts),
  });
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new OllamaHttpError(res.status);
  }
  const text = await readCappedText(res, maxBytes);
  try {
    return { status: res.status, body: JSON.parse(text) as unknown };
  } catch {
    throw new LlmInvalidResponseError('JSON 응답이 아닙니다.');
  }
}

const tagsSchema = z.object({
  models: z.array(
    z.object({
      name: z.string().optional(),
      model: z.string().optional(),
      size: z.number().optional(),
      details: z
        .object({
          family: z.string().nullish(),
          parameter_size: z.string().nullish(),
        })
        .nullish(),
      capabilities: z.array(z.string()).nullish(),
    }),
  ),
});

const showSchema = z.object({
  capabilities: z.array(z.string()).nullish(),
});

/** 기능 정보가 붙은 모델 후보 (capabilities 가 null 이면 알 수 없음) */
export interface OllamaModelCandidate {
  name: string;
  parameterSize: string | null;
  family: string | null;
  sizeBytes: number | null;
  capabilities: string[] | null;
}

export interface OllamaModelPartition {
  models: LlmOllamaModelEntry[];
  excluded: LlmOllamaExcludedEntry[];
}

/** 텍스트 생성 가능 모델과 제외 모델로 나눈다 (순수 함수). 이름 형식이 틀린 항목은 버린다 */
export function partitionByCapabilities(
  candidates: readonly OllamaModelCandidate[],
): OllamaModelPartition {
  const models: LlmOllamaModelEntry[] = [];
  const excluded: LlmOllamaExcludedEntry[] = [];
  const seen = new Set<string>();
  for (const c of candidates) {
    if (!OLLAMA_MODEL_NAME_RE.test(c.name) || seen.has(c.name)) continue;
    seen.add(c.name);
    if (c.capabilities === null) {
      if (excluded.length < OLLAMA_MODELS_MAX) {
        excluded.push({ name: c.name, reason: 'unknown_capabilities' });
      }
    } else if (c.capabilities.includes('completion')) {
      if (models.length < OLLAMA_MODELS_MAX) {
        models.push({
          name: c.name,
          parameterSize: c.parameterSize,
          family: c.family,
          sizeBytes: c.sizeBytes,
        });
      }
    } else if (excluded.length < OLLAMA_MODELS_MAX) {
      excluded.push({ name: c.name, reason: 'no_completion' });
    }
  }
  models.sort((a, b) => a.name.localeCompare(b.name));
  excluded.sort((a, b) => a.name.localeCompare(b.name));
  return { models, excluded };
}

const shortOrNull = (v: string | null | undefined) =>
  typeof v === 'string' && v.length > 0 && v.length <= 100 ? v : null;

/**
 * Ollama 모델 목록을 읽고 텍스트 생성 가능 여부로 나눈다.
 * capabilities 가 없는 모델(구버전 Ollama)만 /api/show 로 최대 50개까지 순차 확인한다.
 * 모든 모델의 기능 정보를 알 수 없으면 LlmCodedError('capabilities_unavailable').
 */
export async function fetchOllamaModels(opts: OllamaRequestOptions): Promise<OllamaModelPartition> {
  const { body } = await ollamaRequestJson(
    opts,
    '/api/tags',
    { method: 'GET' },
    OLLAMA_TAGS_MAX_BYTES,
  );
  const parsed = tagsSchema.safeParse(body);
  if (!parsed.success) throw new LlmInvalidResponseError('/api/tags 응답 형식이 다릅니다.');

  const candidates: OllamaModelCandidate[] = [];
  for (const m of parsed.data.models) {
    const name = m.name ?? m.model;
    if (!name || !OLLAMA_MODEL_NAME_RE.test(name)) continue;
    candidates.push({
      name,
      parameterSize: shortOrNull(m.details?.parameter_size),
      family: shortOrNull(m.details?.family),
      sizeBytes:
        typeof m.size === 'number' && Number.isSafeInteger(m.size) && m.size >= 0 ? m.size : null,
      capabilities: m.capabilities ?? null,
    });
    if (candidates.length >= OLLAMA_MODELS_MAX) break;
  }

  // 구버전 Ollama: /api/tags 에 capabilities 가 없으면 /api/show 로 확인
  let showCalls = 0;
  for (const c of candidates) {
    if (c.capabilities !== null) continue;
    if (showCalls >= OLLAMA_SHOW_FALLBACK_MAX) break;
    showCalls += 1;
    try {
      const res = await ollamaRequestJson(
        opts,
        '/api/show',
        { method: 'POST', body: { model: c.name } },
        OLLAMA_SHOW_MAX_BYTES,
      );
      const show = showSchema.safeParse(res.body);
      if (show.success && show.data.capabilities) c.capabilities = show.data.capabilities;
    } catch (err) {
      // 작업 취소는 그대로 전파하고, 개별 모델 실패는 "기능 정보 없음"으로 남긴다
      if (opts.signal?.aborted) throw err;
    }
  }

  if (candidates.length > 0 && candidates.every((c) => c.capabilities === null)) {
    throw new LlmCodedError(
      'capabilities_unavailable',
      '모델 기능 정보를 확인할 수 없습니다 (Ollama 업데이트 필요).',
    );
  }
  return partitionByCapabilities(candidates);
}

const chatSchema = z.object({
  model: z.string().optional(),
});

/**
 * 연결 테스트: 1토큰 생성 요청 1회. 2xx 가 아니면 OllamaHttpError (404 = 모델 없음).
 * 반환: 응답에 담긴 모델 이름 (없으면 null)
 */
export async function pingOllamaChat(
  opts: OllamaRequestOptions,
  model: string,
): Promise<{ httpStatus: number; modelUsed: string | null }> {
  const res = await ollamaRequestJson(
    opts,
    '/api/chat',
    {
      method: 'POST',
      body: {
        model,
        messages: [{ role: 'user', content: 'ping' }],
        stream: false,
        options: { num_predict: 1 },
      },
    },
    OLLAMA_CHAT_MAX_BYTES,
  );
  const parsed = chatSchema.safeParse(res.body);
  if (!parsed.success) throw new LlmInvalidResponseError('/api/chat 응답 형식이 다릅니다.');
  return { httpStatus: res.status, modelUsed: parsed.data.model ?? null };
}

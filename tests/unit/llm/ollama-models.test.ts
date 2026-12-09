// M3 (LS2, LS3): Ollama 모델 목록 — 기능(capabilities) 분류, /api/show 대체, 크기·리다이렉트·시간 제한
import { describe, expect, it } from 'vitest';
import { LlmCodedError, LlmInvalidResponseError, OllamaHttpError } from '@/core/llm/errors';
import {
  OLLAMA_SHOW_FALLBACK_MAX,
  fetchOllamaModels,
  ollamaUrl,
  partitionByCapabilities,
  pingOllamaChat,
  readCappedText,
  type OllamaModelCandidate,
} from '@/core/llm/ollama';
import { createFakeFetch, jsonResponse, textResponse } from '../../support/fake-fetch';
import {
  OLLAMA_BASE,
  hangingFetch,
  ollamaChatBody,
  ollamaShowBody,
  ollamaTagsBody,
  ollamaTagsBodyLegacy,
} from '../../support/llm-fixtures';

const cand = (name: string, capabilities: string[] | null): OllamaModelCandidate => ({
  name,
  parameterSize: '8B',
  family: 'f',
  sizeBytes: 1,
  capabilities,
});

describe('partitionByCapabilities (LS2)', () => {
  it('completion 이 있는 모델만 포함하고 임베딩 전용은 no_completion 으로 제외한다', () => {
    const out = partitionByCapabilities([
      cand('qwen3:8b', ['completion', 'tools']),
      cand('bge-m3:latest', ['embedding']),
      cand('mystery:1b', null),
      cand('llama3.1:8b', ['completion']),
    ]);
    expect(out.models.map((m) => m.name)).toEqual(['llama3.1:8b', 'qwen3:8b']);
    expect(out.excluded).toEqual([
      { name: 'bge-m3:latest', reason: 'no_completion' },
      { name: 'mystery:1b', reason: 'unknown_capabilities' },
    ]);
  });

  it('빈 capabilities 배열은 알려진 "기능 없음" 이므로 no_completion 이다 (unknown 이 아님)', () => {
    const out = partitionByCapabilities([cand('x:1b', [])]);
    expect(out.models).toEqual([]);
    expect(out.excluded).toEqual([{ name: 'x:1b', reason: 'no_completion' }]);
  });

  it('이름 형식이 틀린 항목과 중복 이름은 버린다', () => {
    const out = partitionByCapabilities([
      cand('ok:1b', ['completion']),
      cand('ok:1b', ['completion']),
      cand('bad name', ['completion']),
      cand('-lead', ['completion']),
      cand('', ['completion']),
    ]);
    expect(out.models.map((m) => m.name)).toEqual(['ok:1b']);
    expect(out.excluded).toEqual([]);
  });

  it('모델·제외 목록은 각각 200개로 제한한다', () => {
    const many = Array.from({ length: 260 }, (_, i) => cand(`m${i}:1b`, ['completion']));
    const none = Array.from({ length: 260 }, (_, i) => cand(`e${i}:1b`, ['embedding']));
    const out = partitionByCapabilities([...many, ...none]);
    expect(out.models).toHaveLength(200);
    expect(out.excluded).toHaveLength(200);
  });

  it('메타데이터(parameterSize, family, sizeBytes)를 보존한다', () => {
    const out = partitionByCapabilities([cand('a:1b', ['completion'])]);
    expect(out.models[0]).toEqual({ name: 'a:1b', parameterSize: '8B', family: 'f', sizeBytes: 1 });
  });
});

describe('fetchOllamaModels (LS3)', () => {
  const opts = (f: typeof fetch, extra: object = {}) => ({
    fetch: f,
    baseUrl: OLLAMA_BASE,
    timeoutMs: 1000,
    ...extra,
  });

  it('capabilities 가 있으면 /api/tags 한 번만 호출하고 실제 모델 구성을 분류한다', async () => {
    const f = createFakeFetch([{ match: '/api/tags', respond: jsonResponse(ollamaTagsBody()) }]);
    const out = await fetchOllamaModels(opts(f.fetch));
    expect(out.models.map((m) => m.name)).toEqual([
      'exaone3.5:7.8b',
      'llama3.1:8b',
      'qwen2.5:7b',
      'qwen3:8b',
    ]);
    expect(out.excluded).toEqual([{ name: 'bge-m3:latest', reason: 'no_completion' }]);
    expect(out.models.find((m) => m.name === 'qwen3:8b')).toMatchObject({
      parameterSize: '8.2B',
      family: 'qwen3',
    });
    expect(f.calls).toHaveLength(1);
  });

  it('요청은 GET {base}/api/tags 이고 redirect: error 로 보낸다 (리다이렉트 비추종)', async () => {
    let init: RequestInit | undefined;
    const spy: typeof fetch = async (input, i) => {
      init = i;
      expect(String(input)).toBe(`${OLLAMA_BASE}/api/tags`);
      return jsonResponse(ollamaTagsBody());
    };
    await fetchOllamaModels(opts(spy, { baseUrl: `${OLLAMA_BASE}///` }));
    expect(init?.redirect).toBe('error');
    expect(init?.method).toBe('GET');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('ollamaUrl 은 기본 주소 끝의 슬래시와 하위 경로를 정리한다', () => {
    expect(ollamaUrl('http://h:1/', '/api/tags')).toBe('http://h:1/api/tags');
    expect(ollamaUrl('http://h:1/base//', '/api/tags')).toBe('http://h:1/base/api/tags');
  });

  it('capabilities 가 없는 구버전은 /api/show 로 모델별 확인한다', async () => {
    const f = createFakeFetch([
      { match: '/api/tags', respond: jsonResponse(ollamaTagsBodyLegacy()) },
      {
        match: (c) => c.url.endsWith('/api/show') && (c.body ?? '').includes('bge-m3'),
        respond: jsonResponse(ollamaShowBody(['embedding'])),
      },
      { match: '/api/show', respond: jsonResponse(ollamaShowBody(['completion'])) },
    ]);
    const out = await fetchOllamaModels(opts(f.fetch));
    expect(out.models).toHaveLength(4);
    expect(out.excluded).toEqual([{ name: 'bge-m3:latest', reason: 'no_completion' }]);
    const shows = f.calls.filter((c) => c.url.endsWith('/api/show'));
    expect(shows).toHaveLength(5);
    expect(shows.every((c) => c.method === 'POST')).toBe(true);
    expect(JSON.parse(shows[0]!.body!)).toEqual({ model: 'qwen3:8b' });
  });

  it('/api/show 가 일부 실패하면 그 모델만 unknown_capabilities 로 제외한다', async () => {
    const f = createFakeFetch([
      { match: '/api/tags', respond: jsonResponse(ollamaTagsBodyLegacy()) },
      {
        match: (c) => c.url.endsWith('/api/show') && (c.body ?? '').includes('llama3.1'),
        respond: () => new Response('boom', { status: 500 }),
      },
      { match: '/api/show', respond: jsonResponse(ollamaShowBody(['completion'])) },
    ]);
    const out = await fetchOllamaModels(opts(f.fetch));
    expect(out.excluded).toContainEqual({ name: 'llama3.1:8b', reason: 'unknown_capabilities' });
    expect(out.models.map((m) => m.name)).toContain('qwen3:8b');
  });

  it('모든 모델의 기능 정보를 알 수 없으면 capabilities_unavailable', async () => {
    const f = createFakeFetch([
      { match: '/api/tags', respond: jsonResponse(ollamaTagsBodyLegacy()) },
      { match: '/api/show', respond: jsonResponse(ollamaShowBody(undefined)) },
    ]);
    const err = await fetchOllamaModels(opts(f.fetch)).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(LlmCodedError);
    expect((err as LlmCodedError).code).toBe('capabilities_unavailable');
  });

  it('/api/show 대체 조회는 최대 50개까지만 한다', async () => {
    const models = Array.from({ length: 80 }, (_, i) => ({
      name: `m${i}:1b`,
      family: 'f',
      parameter_size: '1B',
      size: 1,
    }));
    const f = createFakeFetch([
      { match: '/api/tags', respond: jsonResponse(ollamaTagsBodyLegacy(models)) },
      { match: '/api/show', respond: jsonResponse(ollamaShowBody(['completion'])) },
    ]);
    const out = await fetchOllamaModels(opts(f.fetch));
    expect(f.calls.filter((c) => c.url.endsWith('/api/show'))).toHaveLength(
      OLLAMA_SHOW_FALLBACK_MAX,
    );
    expect(out.models).toHaveLength(OLLAMA_SHOW_FALLBACK_MAX);
    expect(out.excluded).toHaveLength(80 - OLLAMA_SHOW_FALLBACK_MAX);
    expect(out.excluded.every((e) => e.reason === 'unknown_capabilities')).toBe(true);
  });

  it('모델이 0개면 빈 목록 성공이다', async () => {
    const f = createFakeFetch([{ match: '/api/tags', respond: jsonResponse({ models: [] }) }]);
    expect(await fetchOllamaModels(opts(f.fetch))).toEqual({ models: [], excluded: [] });
  });

  it('HTTP 오류는 OllamaHttpError', async () => {
    const f = createFakeFetch([
      { match: '/api/tags', respond: () => new Response('x', { status: 503 }) },
    ]);
    const err = await fetchOllamaModels(opts(f.fetch)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OllamaHttpError);
    expect((err as OllamaHttpError).status).toBe(503);
  });

  it('JSON 이 아니거나 형식이 다르면 invalid_response 계열 오류', async () => {
    for (const body of [textResponse('<html>'), jsonResponse({ nope: [] }), jsonResponse([])]) {
      const f = createFakeFetch([{ match: '/api/tags', respond: body }]);
      const err = await fetchOllamaModels(opts(f.fetch)).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(LlmInvalidResponseError);
    }
  });

  it('Content-Length 가 2 MiB 를 넘으면 본문을 읽지 않고 거부한다', async () => {
    // fake-fetch 의 Response.clone() 은 본문을 tee 하므로 cancel() 이 끝나지 않는다 → 응답 생성 함수를 쓴다
    const big = () =>
      new Response('{"models":[]}', {
        status: 200,
        headers: { 'content-length': String(3 * 1024 * 1024) },
      });
    const f = createFakeFetch([{ match: '/api/tags', respond: big }]);
    const err = await fetchOllamaModels(opts(f.fetch)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmInvalidResponseError);
  });

  it('Content-Length 없이 스트리밍되어도 2 MiB 를 넘으면 거부한다', async () => {
    const chunk = new Uint8Array(512 * 1024).fill(0x20);
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(chunk);
      },
    });
    const f = createFakeFetch([{ match: '/api/tags', respond: () => new Response(body) }]);
    const err = await fetchOllamaModels(opts(f.fetch)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmInvalidResponseError);
  });

  it('리다이렉트 차단(fetch TypeError)은 그대로 전파된다', async () => {
    const f: typeof fetch = async () => {
      throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') });
    };
    await expect(fetchOllamaModels(opts(f))).rejects.toBeInstanceOf(TypeError);
  });

  it('시간 제한이 지나면 중단된다 (응답 없음)', async () => {
    const err = await fetchOllamaModels(opts(hangingFetch, { timeoutMs: 30 })).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(Error);
    expect(['AbortError', 'TimeoutError']).toContain((err as Error).name);
  });

  it('이름 형식이 틀린 모델은 목록 단계에서 버린다', async () => {
    const body = ollamaTagsBody();
    body.models.push({ ...body.models[0]!, name: 'evil name;rm', model: 'evil name;rm' });
    const f = createFakeFetch([{ match: '/api/tags', respond: jsonResponse(body) }]);
    const out = await fetchOllamaModels(opts(f.fetch));
    expect([...out.models, ...out.excluded].map((m) => m.name)).not.toContain('evil name;rm');
  });
});

describe('readCappedText', () => {
  it('상한 이하면 본문을 돌려준다', async () => {
    expect(await readCappedText(new Response('hello'), 10)).toBe('hello');
  });
  it('상한을 넘으면 거부한다', async () => {
    await expect(readCappedText(new Response('hello world'), 5)).rejects.toBeInstanceOf(
      LlmInvalidResponseError,
    );
  });
});

describe('pingOllamaChat', () => {
  it('stream:false, num_predict:1 의 최소 요청을 보내고 응답 모델을 돌려준다', async () => {
    const f = createFakeFetch([
      { match: '/api/chat', respond: jsonResponse(ollamaChatBody('qwen3:8b')) },
    ]);
    const out = await pingOllamaChat(
      { fetch: f.fetch, baseUrl: OLLAMA_BASE, timeoutMs: 1000 },
      'qwen3:8b',
    );
    expect(out).toEqual({ httpStatus: 200, modelUsed: 'qwen3:8b' });
    expect(f.calls).toHaveLength(1);
    expect(JSON.parse(f.calls[0]!.body!)).toEqual({
      model: 'qwen3:8b',
      messages: [{ role: 'user', content: 'ping' }],
      stream: false,
      options: { num_predict: 1 },
    });
  });

  it('404 는 OllamaHttpError(404)', async () => {
    const f = createFakeFetch([
      { match: '/api/chat', respond: () => new Response('{}', { status: 404 }) },
    ]);
    const err = await pingOllamaChat(
      { fetch: f.fetch, baseUrl: OLLAMA_BASE, timeoutMs: 1000 },
      'nope:1b',
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OllamaHttpError);
    expect((err as OllamaHttpError).status).toBe(404);
  });
});

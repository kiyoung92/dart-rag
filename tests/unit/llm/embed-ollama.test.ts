// P2-M2 M2-3: Ollama 임베딩 클라이언트 — 요청 형식, 응답 검증, 오류 분류, 워커 전용 가드. 실제 Ollama 호출 없음 (FakeFetch)
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EMBED_BATCH_SIZE,
  EMBED_KEEP_ALIVE,
  EMBED_MAX_ABS_VALUE,
  EMBED_TIMEOUT_MS,
  embedOllama,
} from '@/core/llm/embed-ollama';
import { LlmInvalidResponseError, OllamaHttpError, classifyLlmError } from '@/core/llm/errors';
import { OLLAMA_EMBED_MAX_BYTES } from '@/core/llm/ollama';
import { markWorkerProcess } from '@/core/llm/runtime';
import { EMBED_DIMENSIONS } from '@/db/schema/reports';
import {
  OLLAMA_BASE,
  connRefused,
  createEmbedFake,
  embedBody,
  fakeVector,
} from '../../support/embed-fixtures';
import { createFakeFetch, jsonResponse, textResponse } from '../../support/fake-fetch';
import { hangingFetch } from '../../support/llm-fixtures';

beforeAll(() => markWorkerProcess());

const inputs = (n: number) => Array.from({ length: n }, (_, i) => `입력 문장 ${i} 번입니다`);
const deps = (f: typeof fetch, over: Record<string, unknown> = {}) => ({
  fetch: f,
  baseUrl: OLLAMA_BASE,
  model: 'bge-m3',
  ...over,
});
const settle = async (p: Promise<unknown>) =>
  p.then(
    (v) => ({ ok: true as const, v }),
    (e: unknown) => ({ ok: false as const, e }),
  );

describe('상수', () => {
  it('배치 16, 시간 제한 60초, keep_alive 5m, 응답 상한 2 MiB, 차원 1024', () => {
    expect(EMBED_BATCH_SIZE).toBe(16);
    expect(EMBED_TIMEOUT_MS).toBe(60_000);
    expect(EMBED_KEEP_ALIVE).toBe('5m');
    expect(OLLAMA_EMBED_MAX_BYTES).toBe(2 * 1024 * 1024);
    expect(EMBED_DIMENSIONS).toBe(1024);
  });
});

describe('요청 형식', () => {
  it('POST {OLLAMA_BASE_URL}/api/embed 에 {model, input, truncate:true, keep_alive:"5m"} 을 JSON 으로 보낸다', async () => {
    const fake = createEmbedFake();
    const ins = inputs(3);
    await embedOllama(deps(fake.fetch, { model: 'bge-m3:latest' }), ins);
    expect(fake.calls).toHaveLength(1);
    const c = fake.calls[0]!;
    expect(c.url).toBe(`${OLLAMA_BASE}/api/embed`);
    expect(c.method).toBe('POST');
    expect(c.headers['content-type']).toBe('application/json');
    expect(JSON.parse(c.body!)).toEqual({
      model: 'bge-m3:latest',
      input: ins,
      truncate: true,
      keep_alive: '5m',
    });
  });

  it('기본 URL 의 끝 슬래시와 하위 경로를 처리한다', async () => {
    const fake = createEmbedFake();
    await embedOllama(deps(fake.fetch, { baseUrl: `${OLLAMA_BASE}/` }), inputs(1));
    await embedOllama(deps(fake.fetch, { baseUrl: `${OLLAMA_BASE}/proxy/ollama` }), inputs(1));
    expect(fake.calls.map((c) => c.url)).toEqual([
      `${OLLAMA_BASE}/api/embed`,
      `${OLLAMA_BASE}/proxy/ollama/api/embed`,
    ]);
  });

  it("redirect: 'error' 와 중단 신호(시간 제한)를 fetch 에 전달한다", async () => {
    const seen: RequestInit[] = [];
    const spy: typeof fetch = async (_url, init) => {
      seen.push(init ?? {});
      return jsonResponse(embedBody(inputs(1)));
    };
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
    try {
      await embedOllama(deps(spy), inputs(1));
      expect(seen[0]!.redirect).toBe('error');
      expect(seen[0]!.signal).toBeInstanceOf(AbortSignal);
      expect(seen[0]!.signal!.aborted).toBe(false);
      expect(timeoutSpy).toHaveBeenCalledWith(60_000);
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  it('입력 1개와 16개는 허용된다', async () => {
    const fake = createEmbedFake();
    expect((await embedOllama(deps(fake.fetch), inputs(1))).vectors).toHaveLength(1);
    expect((await embedOllama(deps(fake.fetch), inputs(16))).vectors).toHaveLength(16);
  });

  it.each([0, 17, 64])('입력 %i개는 RangeError 이고 요청을 보내지 않는다', async (n) => {
    const fake = createEmbedFake();
    const r = await settle(embedOllama(deps(fake.fetch), inputs(n)));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.e).toBeInstanceOf(RangeError);
      expect((r.e as Error).message).toContain('1~16');
    }
    expect(fake.calls).toHaveLength(0);
  });
});

describe('응답 해석', () => {
  it('입력 순서대로 벡터(1024차원)와 prompt_eval_count 를 돌려준다', async () => {
    const fake = createEmbedFake();
    const ins = inputs(4);
    const out = await embedOllama(deps(fake.fetch), ins);
    expect(out.vectors).toEqual(ins.map((t) => fakeVector(t)));
    expect(out.vectors.every((v) => v.length === 1024)).toBe(true);
    expect(out.promptEvalCount).toBe(embedBody(ins).prompt_eval_count);
  });

  it('prompt_eval_count 가 없으면 null 이다', async () => {
    const fake = createEmbedFake((_n, ins) => {
      const { prompt_eval_count: _drop, ...rest } = embedBody(ins);
      return jsonResponse(rest);
    });
    expect((await embedOllama(deps(fake.fetch), inputs(2))).promptEvalCount).toBeNull();
  });
});

describe('응답 검증 → LlmInvalidResponseError', () => {
  const bad = async (respond: () => Response, n = 2) => {
    const fake = createEmbedFake(respond);
    const r = await settle(embedOllama(deps(fake.fetch), inputs(n)));
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error('실패해야 합니다');
    return r.e as Error;
  };

  it('벡터 수가 입력 수와 다르면 거부한다 (적게·많게)', async () => {
    const few = await bad(() => jsonResponse({ embeddings: [fakeVector('a')] }));
    expect(few).toBeInstanceOf(LlmInvalidResponseError);
    const many = await bad(() =>
      jsonResponse({ embeddings: [fakeVector('a'), fakeVector('b'), fakeVector('c')] }),
    );
    expect(many).toBeInstanceOf(LlmInvalidResponseError);
    const none = await bad(() => jsonResponse({ embeddings: [] }));
    expect(none).toBeInstanceOf(LlmInvalidResponseError);
  });

  it.each([768, 1023, 1025, 0])('차원이 %i 이면 거부한다 (1024 만 허용)', async (dims) => {
    const err = await bad(() =>
      jsonResponse({ embeddings: [fakeVector('a', dims), fakeVector('b', 1024)] }),
    );
    expect(err).toBeInstanceOf(LlmInvalidResponseError);
  });

  it('한 벡터라도 차원이 틀리면 전체를 거부한다 (뒤쪽 벡터)', async () => {
    const err = await bad(() =>
      jsonResponse({ embeddings: [fakeVector('a'), fakeVector('b', 1000)] }),
    );
    expect(err).toBeInstanceOf(LlmInvalidResponseError);
  });

  it('유한하지 않은 값(null, 문자열, 무한대)이 있으면 거부한다', async () => {
    const withValue = (v: unknown) => {
      const vec = fakeVector('a');
      vec[10] = v as number;
      return jsonResponse({ embeddings: [vec, fakeVector('b')] });
    };
    expect(await bad(() => withValue(null))).toBeInstanceOf(LlmInvalidResponseError);
    expect(await bad(() => withValue('0.5'))).toBeInstanceOf(LlmInvalidResponseError);
    // JSON 에 NaN 은 없다. 1e999 는 파싱하면 Infinity 다
    const inf = await bad(() => {
      const vec = fakeVector('a').map(String);
      vec[3] = '1e999';
      const second = fakeVector('b').join(',');
      return textResponse(`{"embeddings":[[${vec.join(',')}],[${second}]]}`, {
        headers: { 'content-type': 'application/json' },
      });
    });
    expect(inf).toBeInstanceOf(LlmInvalidResponseError);
  });

  // F4: 유한하지만 float4 범위를 넘는 값은 pgvector 쓰기에서 DB 오류가 되므로 응답 검증에서 거부한다
  it('float4 범위를 넘는 값(1e39, -1e39, 1e300)이 있으면 거부하고 embedding_invalid_response 로 분류된다', async () => {
    for (const v of [1e39, -1e39, 1e300, -1e300, 3.4028236e38]) {
      const err = await bad(() => {
        const vec = fakeVector('a');
        vec[500] = v;
        // 두 번째 벡터에 있어도 전체를 거부한다
        return jsonResponse({ embeddings: [fakeVector('b'), vec] });
      });
      expect(err, String(v)).toBeInstanceOf(LlmInvalidResponseError);
      expect(classifyLlmError(err).code, String(v)).toBe('invalid_response');
      // 고정 메시지: 값이나 입력이 들어가지 않는다
      expect(err.message).not.toContain(String(v));
    }
  });

  it('상한(3.4e38) 과 -3.4e38 은 그대로 받는다. 일반 값과 0 도 받는다', async () => {
    expect(EMBED_MAX_ABS_VALUE).toBe(3.4e38);
    const vec = fakeVector('a');
    vec[0] = EMBED_MAX_ABS_VALUE;
    vec[1] = -EMBED_MAX_ABS_VALUE;
    vec[2] = 0;
    vec[3] = 1e-30;
    const fake = createEmbedFake(() => jsonResponse({ embeddings: [vec] }));
    const out = await embedOllama(deps(fake.fetch), inputs(1));
    expect(out.vectors[0]!.slice(0, 4)).toEqual([
      EMBED_MAX_ABS_VALUE,
      -EMBED_MAX_ABS_VALUE,
      0,
      1e-30,
    ]);
  });

  it('embeddings 가 없거나 배열이 아니거나 형태가 다르면 거부한다', async () => {
    expect(await bad(() => jsonResponse({}))).toBeInstanceOf(LlmInvalidResponseError);
    expect(await bad(() => jsonResponse({ embeddings: 'x' }))).toBeInstanceOf(
      LlmInvalidResponseError,
    );
    expect(await bad(() => jsonResponse({ embeddings: [1, 2] }))).toBeInstanceOf(
      LlmInvalidResponseError,
    );
    expect(await bad(() => jsonResponse([]))).toBeInstanceOf(LlmInvalidResponseError);
    expect(await bad(() => jsonResponse(null))).toBeInstanceOf(LlmInvalidResponseError);
    expect(
      await bad(() => jsonResponse({ ...embedBody(inputs(2)), prompt_eval_count: 'many' })),
    ).toBeInstanceOf(LlmInvalidResponseError);
  });

  it('JSON 이 아닌 본문은 거부한다', async () => {
    expect(await bad(() => textResponse('<html>gateway</html>'))).toBeInstanceOf(
      LlmInvalidResponseError,
    );
    expect(await bad(() => textResponse(''))).toBeInstanceOf(LlmInvalidResponseError);
  });

  it('응답이 2 MiB 를 넘으면 거부한다 (content-length 선언과 스트림 실측 둘 다)', async () => {
    const declared = await bad(() =>
      textResponse('x', { headers: { 'content-length': String(OLLAMA_EMBED_MAX_BYTES + 1) } }),
    );
    expect(declared).toBeInstanceOf(LlmInvalidResponseError);
    const streamed = await bad(() => textResponse(`[${'1,'.repeat(OLLAMA_EMBED_MAX_BYTES)}1]`));
    expect(streamed).toBeInstanceOf(LlmInvalidResponseError);
  });

  it('고정 오류 메시지에는 입력 문장과 URL 이 들어가지 않는다', async () => {
    const secretish = ['민감한 본문 문장 123', '또 다른 본문 456'];
    const fake = createEmbedFake(() => jsonResponse({ embeddings: [] }));
    const r = await settle(embedOllama(deps(fake.fetch), secretish));
    expect(r.ok).toBe(false);
    const msg = String((r as { e: Error }).e.message);
    for (const s of secretish) expect(msg).not.toContain(s);
    expect(msg).not.toContain('http');
    expect(msg).not.toContain('ollama.test');
  });
});

describe('HTTP·네트워크 오류 (분류는 호출자가 한다)', () => {
  const run = async (respond: () => Response | Error) => {
    const fake = createEmbedFake(respond);
    return settle(embedOllama(deps(fake.fetch), inputs(2)));
  };

  it('404 는 OllamaHttpError(404) → 분류 model_not_found (임베딩 모델 미설치)', async () => {
    const r = await run(() => jsonResponse({ error: 'model "bge-m3" not found' }, { status: 404 }));
    expect(r.ok).toBe(false);
    const e = (r as { e: unknown }).e;
    expect(e).toBeInstanceOf(OllamaHttpError);
    expect((e as OllamaHttpError).status).toBe(404);
    expect(classifyLlmError(e)).toEqual({ code: 'model_not_found', httpStatus: 404 });
    // 오류 메시지에 제공자 본문이 들어가지 않는다
    expect((e as Error).message).toBe('Ollama HTTP 404');
  });

  it.each([
    [500, 'provider_error'],
    [503, 'provider_error'],
    [429, 'rate_limited'],
    [400, 'bad_request'],
    [401, 'auth_failed'],
  ] as const)('HTTP %i → OllamaHttpError → %s', async (status, code) => {
    const r = await run(() => textResponse('upstream body', { status }));
    const e = (r as { e: unknown }).e;
    expect(e).toBeInstanceOf(OllamaHttpError);
    expect(classifyLlmError(e).code).toBe(code);
    expect((e as Error).message).not.toContain('upstream');
  });

  it('연결 거부는 그대로 던지고 network_error 로 분류된다', async () => {
    const r = await run(() => connRefused());
    expect(r.ok).toBe(false);
    expect(classifyLlmError((r as { e: unknown }).e)).toEqual({
      code: 'network_error',
      httpStatus: null,
    });
  });

  it('작업 신호가 중단되면 진행 중 요청이 AbortError 로 끝나고 timeout 으로 분류된다', async () => {
    const ac = new AbortController();
    const p = settle(embedOllama({ ...deps(hangingFetch), signal: ac.signal }, inputs(1)));
    ac.abort(new Error('lease lost'));
    const r = await p;
    expect(r.ok).toBe(false);
    expect(classifyLlmError((r as { e: unknown }).e).code).toBe('timeout');
  });

  it('이미 중단된 신호로 시작해도 즉시 거부된다', async () => {
    const ac = new AbortController();
    ac.abort();
    const r = await settle(embedOllama({ ...deps(hangingFetch), signal: ac.signal }, inputs(1)));
    expect(r.ok).toBe(false);
  });

  it('등록되지 않은 URL 이면 FakeFetch 가 막는다 (실제 네트워크로 나가지 않는다)', async () => {
    const fake = createFakeFetch([]);
    const r = await settle(embedOllama(deps(fake.fetch), inputs(1)));
    expect(r.ok).toBe(false);
    expect(fake.calls).toHaveLength(1);
  });
});

describe('워커 프로세스 전용 (심층 방어)', () => {
  beforeEach(() => vi.resetModules());

  it('워커 표식이 없으면 요청을 보내지 않고 DecryptNotAllowedError 로 거부한다', async () => {
    const fresh = await import('@/core/llm/embed-ollama');
    const fake = createEmbedFake();
    const r = await settle(fresh.embedOllama(deps(fake.fetch), inputs(1)));
    expect(r.ok).toBe(false);
    expect((r as { e: Error }).e.name).toBe('DecryptNotAllowedError');
    expect((r as { e: Error }).e.message).toBe('decrypt_not_allowed_outside_worker');
    expect(fake.calls).toHaveLength(0);
  });

  it('표식이 있으면 같은 모듈 인스턴스에서 동작한다', async () => {
    const runtime = await import('@/core/llm/runtime');
    const fresh = await import('@/core/llm/embed-ollama');
    runtime.markWorkerProcess();
    const fake = createEmbedFake();
    expect((await fresh.embedOllama(deps(fake.fetch), inputs(1))).vectors).toHaveLength(1);
  });
});

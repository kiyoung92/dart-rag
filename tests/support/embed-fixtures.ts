// P2-M2 임베딩 테스트 픽스처: 결정적 1024차원 벡터, /api/embed 응답·가짜 라우트. 실제 Ollama 호출은 없다.
import { EMBED_DIMENSIONS } from '@/db/schema/reports';
import { createFakeFetch, jsonResponse, type FakeFetch, type RecordedCall } from './fake-fetch';
import { OLLAMA_BASE } from './llm-fixtures';

export { OLLAMA_BASE };

/** 입력 문장에서 결정적으로 만든 단위 길이에 가까운 1024차원 벡터 */
export function fakeVector(seedText: string, dims = EMBED_DIMENSIONS): number[] {
  let h = 2166136261;
  for (let i = 0; i < seedText.length; i++) h = Math.imul(h ^ seedText.charCodeAt(i), 16777619);
  const out: number[] = [];
  let x = h >>> 0;
  for (let i = 0; i < dims; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    out.push(Number(((x / 4294967296) * 2 - 1).toFixed(6)));
  }
  return out;
}

/** /api/embed 정상 응답 본문 */
export function embedBody(inputs: string[], over: { dims?: number } = {}) {
  return {
    model: 'bge-m3',
    embeddings: inputs.map((t) => fakeVector(t, over.dims)),
    total_duration: 1,
    load_duration: 1,
    prompt_eval_count: inputs.reduce((n, t) => n + Math.ceil(t.length / 2), 0),
  };
}

/** 요청 본문에서 input 배열을 꺼낸다 */
export function embedInputsOf(call: RecordedCall): string[] {
  return (JSON.parse(call.body ?? '{}') as { input: string[] }).input;
}

export const isEmbedCall = (c: RecordedCall) => c.url.endsWith('/api/embed');

export interface EmbedFake extends FakeFetch {
  /** /api/embed 호출만 */
  embedCalls(): RecordedCall[];
  /** 지금까지 보낸 모든 입력 문장 (호출 순서) */
  sentInputs(): string[];
}

/**
 * /api/embed 가짜 서버. respond 가 없으면 입력마다 결정적 벡터를 돌려준다.
 * respond 는 (호출 번호 0부터, 입력, 호출) → Response | Error | undefined(기본 응답)
 */
export function createEmbedFake(
  respond?: (n: number, inputs: string[], call: RecordedCall) => Response | Error | undefined,
): EmbedFake {
  let n = 0;
  const fake = createFakeFetch([
    {
      match: isEmbedCall,
      respond: (call) => {
        const inputs = embedInputsOf(call);
        const idx = n++;
        const custom = respond?.(idx, inputs, call);
        if (custom instanceof Error) throw custom;
        return custom ?? jsonResponse(embedBody(inputs));
      },
    },
  ]);
  return Object.assign(fake, {
    embedCalls: () => fake.calls.filter(isEmbedCall),
    sentInputs: () => fake.calls.filter(isEmbedCall).flatMap(embedInputsOf),
  });
}

/** ECONNREFUSED 처럼 보이는 네트워크 오류 (undici 의 fetch 실패 형태) */
export function connRefused(): TypeError {
  return Object.assign(new TypeError('fetch failed'), {
    cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:11434'), {
      code: 'ECONNREFUSED',
    }),
  });
}

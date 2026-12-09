// M5 요약 테스트 픽스처: 제공자 응답 본문(유효·조작 인용·부분 유효·비 JSON·0개·거부), 주입용 generate 스파이.
// 모든 값은 합성이다 (실제 키·본문 없음).
import type {
  StructuredGenerateFn,
  StructuredGenerateInput,
  StructuredGenerateResult,
} from '@/core/llm/types';

/** 스키마 모양의 JSON 본문 */
export const bulletsJson = (bullets: Array<{ text: string; quotes: string[] }>) =>
  JSON.stringify({ bullets });

/** 결과 객체 (기본: 정상 종료, 토큰 수 포함) */
export const genResult = (
  text: string,
  over: Partial<StructuredGenerateResult> = {},
): StructuredGenerateResult => ({
  text,
  modelUsed: 'mock',
  inputTokens: 123,
  outputTokens: 45,
  stopReason: 'stop',
  ...over,
});

/** 합성 원문 (document-zip.ts 의 DART_XML 과 같은 내용) 에서 인용할 수 있는 구절 */
export const QUOTE_OK_1 = '보통주식 1,000,000주를 발행합니다.';
export const QUOTE_OK_2 = '발행가액 | 5,000원';
export const QUOTE_FABRICATED = '존재하지 않는 조작된 인용 구절입니다';

export const validOutput = () =>
  bulletsJson([
    { text: '보통주 100만주를 유상증자한다', quotes: [QUOTE_OK_1] },
    { text: '발행가액은 주당 5,000원이다', quotes: [QUOTE_OK_2] },
  ]);

export const partialOutput = () =>
  bulletsJson([
    { text: '유효한 항목', quotes: [QUOTE_OK_1, QUOTE_FABRICATED] },
    { text: '조작된 항목', quotes: [QUOTE_FABRICATED] },
  ]);

export const fabricatedOutput = () =>
  bulletsJson([{ text: '조작된 항목', quotes: [QUOTE_FABRICATED] }]);

export const NOT_JSON_OUTPUT = '죄송하지만 요약할 수 없습니다.';
export const EMPTY_BULLETS_OUTPUT = bulletsJson([]);

export interface GenerateSpy {
  fn: StructuredGenerateFn;
  /** 받은 입력 */
  calls: StructuredGenerateInput[];
}

/** 호출을 기록하고 정해진 결과를 돌려주는 generate (함수면 입력마다 결정) */
export function generateSpy(
  respond:
    | StructuredGenerateResult
    | Error
    | ((
        input: StructuredGenerateInput,
        n: number,
      ) => Promise<StructuredGenerateResult> | StructuredGenerateResult),
  onCall?: (input: StructuredGenerateInput) => Promise<void> | void,
): GenerateSpy {
  const calls: StructuredGenerateInput[] = [];
  const fn: StructuredGenerateFn = async (input) => {
    calls.push(input);
    await onCall?.(input);
    if (respond instanceof Error) throw respond;
    if (typeof respond === 'function') return respond(input, calls.length);
    return respond;
  };
  return { fn, calls };
}

/** 응답이 오지 않는 generate (취소 신호가 오면 AbortError) */
export function neverResolvingGenerate(): GenerateSpy {
  const calls: StructuredGenerateInput[] = [];
  const fn: StructuredGenerateFn = (input) => {
    calls.push(input);
    return new Promise<StructuredGenerateResult>((_resolve, reject) => {
      const abort = () => reject(new DOMException('The operation was aborted.', 'AbortError'));
      if (input.signal?.aborted) abort();
      else input.signal?.addEventListener('abort', abort, { once: true });
    });
  };
  return { fn, calls };
}

/** 외부 해제 가능한 게이트 (동시 실행 검증용) */
export function createGate() {
  let release!: () => void;
  const promise = new Promise<void>((r) => {
    release = r;
  });
  return { promise, release };
}

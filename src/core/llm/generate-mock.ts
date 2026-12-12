// 결정적 모의 생성 (테스트·개발 전용, LLM_PROVIDER=mock). 외부 호출 없음.
// 사용자 입력의 "[라벨] 텍스트" 줄에서 5자 이상인 줄을 앞에서부터 최대 2개 골라 각 줄의 앞 80자를 인용으로 쓴다.
// - 요약 스키마: 글머리표 "모의 요약 n" → { bullets: [{ text, quotes }] }
// - Q&A 스키마(P2-M3, schema.properties 에 statements 가 있음): 문장 "모의 답변 n" →
//   { answerable: true, statements: [{ text, quotes }] }. 고를 줄이 없으면 { answerable: false, statements: [] }

import type { StructuredGenerateInput, StructuredGenerateResult } from './types';

const LINE_RE = /^\[[^\]]{1,20}\] (.+)$/;

/** 입력의 "[라벨] 텍스트" 줄에서 인용 후보를 최대 2개 고른다 */
function pickQuotes(user: string): string[] {
  const quotes: string[] = [];
  for (const line of user.split('\n')) {
    const m = LINE_RE.exec(line);
    const body = m?.[1]?.trim();
    if (!body || body.length < 5) continue;
    let quote = body.slice(0, 80).trim();
    // 서로게이트 쌍이 잘리지 않도록
    const last = quote.charCodeAt(quote.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) quote = quote.slice(0, -1);
    if (quote.length < 5) continue;
    quotes.push(quote);
    if (quotes.length >= 2) break;
  }
  return quotes;
}

/** Q&A 스키마인지 (최상위 properties 에 statements 가 있다) */
function isQaSchema(schema: Record<string, unknown>): boolean {
  const props = schema.properties;
  return typeof props === 'object' && props !== null && Object.hasOwn(props, 'statements');
}

export async function generateMock(
  input: StructuredGenerateInput,
): Promise<StructuredGenerateResult> {
  if (input.signal?.aborted) throw new DOMException('aborted', 'AbortError');
  const quotes = pickQuotes(input.user);
  let text: string;
  if (isQaSchema(input.schema)) {
    text = JSON.stringify({
      answerable: quotes.length > 0,
      statements: quotes.map((q, i) => ({ text: `모의 답변 ${i + 1}`, quotes: [q] })),
    });
  } else {
    text = JSON.stringify({
      bullets: quotes.map((q, i) => ({ text: `모의 요약 ${i + 1}`, quotes: [q] })),
    });
  }
  return {
    text,
    modelUsed: 'mock',
    inputTokens: input.user.length,
    outputTokens: text.length,
    stopReason: 'stop',
  };
}

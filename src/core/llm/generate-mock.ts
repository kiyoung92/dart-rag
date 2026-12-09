// 결정적 모의 생성 (테스트·개발 전용, LLM_PROVIDER=mock). 외부 호출 없음.
// 사용자 입력의 "[라벨] 텍스트" 줄에서 5자 이상인 줄을 앞에서부터 최대 2개 골라,
// 각 줄의 앞 80자를 인용으로 쓰는 글머리표 "모의 요약 n" 을 만든다.

import type { StructuredGenerateInput, StructuredGenerateResult } from './types';

const LINE_RE = /^\[[^\]]{1,20}\] (.+)$/;

export async function generateMock(
  input: StructuredGenerateInput,
): Promise<StructuredGenerateResult> {
  if (input.signal?.aborted) throw new DOMException('aborted', 'AbortError');
  const bullets: Array<{ text: string; quotes: string[] }> = [];
  for (const line of input.user.split('\n')) {
    const m = LINE_RE.exec(line);
    const body = m?.[1]?.trim();
    if (!body || body.length < 5) continue;
    let quote = body.slice(0, 80).trim();
    // 서로게이트 쌍이 잘리지 않도록
    const last = quote.charCodeAt(quote.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) quote = quote.slice(0, -1);
    if (quote.length < 5) continue;
    bullets.push({ text: `모의 요약 ${bullets.length + 1}`, quotes: [quote] });
    if (bullets.length >= 2) break;
  }
  const text = JSON.stringify({ bullets });
  return {
    text,
    modelUsed: 'mock',
    inputTokens: input.user.length,
    outputTokens: text.length,
    stopReason: 'stop',
  };
}

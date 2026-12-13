// 질문 키워드 추출 (워커 전용, 순수 함수 — P2-M0 스파이크 keywords() 이식).
// 문장부호 제거 → 공백 분리 → 흔한 조사·의문 어미 떼기 → 2자 이상 → 불용어 제외 → 중복 제거 →
// 앞에서부터 최대 QA_MAX_KEYWORDS 개, 각 최대 KEYWORD_MAX_CHARS 자.
// 키워드는 키워드 검색 다리(retrieve.ts, 부분 문자열 IDF 점수)의 입력이다.
// P2-M5 평가 결과 반영 (ADR-076): QA_MAX_KEYWORDS 는 그대로 두고 키워드 다리 SQL 만 K5 로 바꿨다.

/** 키워드 최대 수 */
export const QA_MAX_KEYWORDS = 8;
/** 키워드 1개 최대 글자 수 */
export const KEYWORD_MAX_CHARS = 50;

const STOPWORDS = new Set([
  '무엇',
  '무엇인가',
  '무엇인가요',
  '얼마',
  '얼마인가요',
  '어떻게',
  '어디',
  '어느',
  '있나요',
  '되나요',
  '인가요',
  '몇',
  '알려줘',
  '알려주세요',
  '각각',
  '현재',
]);

const PUNCT_RE = /[?？.,·"'()]/g;
const PARTICLE_RE =
  /(은|는|이|가|을|를|의|에|에서|과|와|로|으로|및|인가요|인가|이며|이고|입니까|였나요|했나요)$/u;

export function extractKeywords(question: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of question.replace(PUNCT_RE, ' ').split(/\s+/)) {
    const w = raw.replace(PARTICLE_RE, '');
    if (w.length < 2 || STOPWORDS.has(w)) continue;
    const k = w.slice(0, KEYWORD_MAX_CHARS);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(k);
    if (out.length >= QA_MAX_KEYWORDS) break;
  }
  return out;
}

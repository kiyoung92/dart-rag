// 사업보고서 Q&A 이력 URL 쿼리 파싱/직렬화 (브라우저·서버 공용, isomorphic). alerts-query.ts 와 같은 방식이다.
//
// URL 파라미터
//   page  1부터 (1..QA_MAX_PAGE)
//
// 파싱은 관대하다: 형식이 틀린 값·알 수 없는 파라미터는 버리고 기본값을 쓴다 (오류를 던지지 않음).
// 서버 모듈을 import 하지 않는다.

import type { SearchParamsInput } from './feed-query';

/** Q&A 이력 쿼리 형태 */
export interface QaQueryShape {
  page: number;
}

/** 페이지 번호 상한 (과도한 OFFSET 방지) */
export const QA_MAX_PAGE = 10_000;

export const DEFAULT_QA_QUERY: Readonly<QaQueryShape> = Object.freeze({ page: 1 });

function getFirst(input: SearchParamsInput, key: string): string | null {
  if (!input) return null;
  if (input instanceof URLSearchParams) {
    const v = input.get(key);
    return v === null ? null : v.trim();
  }
  const v = input[key];
  if (v === undefined) return null;
  const first = Array.isArray(v) ? v[0] : v;
  return first === undefined ? null : first.trim();
}

/** URL 쿼리 → QaQuery. 잘못된 값은 무시하고 범위를 벗어난 페이지는 1..QA_MAX_PAGE 로 맞춘다 */
export function parseQaQuery(input: SearchParamsInput): QaQueryShape {
  const pageRaw = getFirst(input, 'page');
  let page = 1;
  if (pageRaw !== null && /^\d{1,6}$/.test(pageRaw)) {
    page = Math.min(Math.max(1, Number(pageRaw)), QA_MAX_PAGE);
  }
  return { page };
}

/**
 * QaQuery → URL 쿼리 문자열 ('?' 제외). 기본값(1페이지)은 생략한다.
 * 예: serializeQaQuery({ page: 2 }) → 'page=2'
 */
export function serializeQaQuery(q: Partial<QaQueryShape>): string {
  const params = new URLSearchParams();
  if (q.page !== undefined && Number.isInteger(q.page) && q.page > 1) {
    params.set('page', String(Math.min(q.page, QA_MAX_PAGE)));
  }
  return params.toString();
}

/** Q&A 이력 경로 + 쿼리. 1페이지는 '/qa', 그 밖에는 '/qa?page=N' */
export function qaHref(q: Partial<QaQueryShape>): string {
  const qs = serializeQaQuery(q);
  return qs ? `/qa?${qs}` : '/qa';
}

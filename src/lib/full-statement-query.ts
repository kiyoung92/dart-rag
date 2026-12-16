// 전체 재무제표 비교(/compare/statements) URL 쿼리 파싱/직렬화 (브라우저·서버 공용, isomorphic, P3-M3 U7).
//
// URL 파라미터
//   a, b, unit, basis  /compare 와 같다 (parseCompareQuery: 형식 오류·같은 회사는 problems 로 돌려준다)
//   year               4자리 사업연도. 2000~2100 정수가 아니면 조용히 무시한다(null → 기본 연도).
//                      창(최근 5개 연도) 밖의 연도는 뷰 모델(buildFullStatementView)이 기본 연도로 바꾼다
//   sj                 bs(재무상태표, 기본) | pl(손익계산서, 포괄손익 포함) | cf(현금흐름표). 알 수 없는 값은 기본값
//
// 파싱은 오류를 던지지 않는다 (ADR-096 방식, 리디렉트 없음). 서버 모듈을 import 하지 않는다.

import {
  isCompareBasis,
  isCompareUnit,
  isCorpCode,
  parseCompareQuery,
  DEFAULT_COMPARE_BASIS,
  DEFAULT_COMPARE_UNIT,
  type CompareQueryProblem,
  type CompareQueryShape,
  type CompareSelectionTarget,
} from './compare-query';
import type { SearchParamsInput } from './feed-query';
import { isFullSjGroup, type FullSjGroup } from './fin-full';

export const FULL_STATEMENTS_PATH = '/compare/statements';
export const DEFAULT_FULL_SJ: FullSjGroup = 'bs';
/** year 파라미터로 받는 범위 (DB CHECK 와 같다) */
export const FULL_YEAR_MIN = 2000;
export const FULL_YEAR_MAX = 2100;

export interface FullStatementQueryShape extends CompareQueryShape {
  /** 요청한 사업연도. 없거나 형식이 틀리면 null (기본 연도) */
  year: number | null;
  sj: FullSjGroup;
}

export function isFullYear(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= FULL_YEAR_MIN &&
    value <= FULL_YEAR_MAX
  );
}

function firstValue(input: SearchParamsInput, key: string): string | null {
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

/** URL 쿼리 → 쿼리 + 입력 문제 (a/b 문제는 /compare 와 같다). 오류를 던지지 않는다 */
export function parseFullStatementQuery(input: SearchParamsInput): {
  query: FullStatementQueryShape;
  problems: CompareQueryProblem[];
} {
  const { query, problems } = parseCompareQuery(input);
  const yearRaw = firstValue(input, 'year');
  const year = yearRaw !== null && /^[0-9]{4}$/.test(yearRaw) ? Number(yearRaw) : null;
  const sjRaw = firstValue(input, 'sj');
  return {
    query: {
      ...query,
      year: isFullYear(year) ? year : null,
      sj: isFullSjGroup(sjRaw) ? sjRaw : DEFAULT_FULL_SJ,
    },
    problems,
  };
}

/**
 * 쿼리 → URL 쿼리 문자열 ('?' 제외). 순서는 a, b, year, sj, unit, basis 로 고정하고 기본값·잘못된 값은 생략한다.
 * year 는 null 이면 생략한다 (기본 연도)
 */
export function serializeFullStatementQuery(q: Partial<FullStatementQueryShape>): string {
  const params = new URLSearchParams();
  if (isCorpCode(q.a)) params.set('a', q.a);
  if (isCorpCode(q.b) && q.b !== q.a) params.set('b', q.b);
  if (isFullYear(q.year)) params.set('year', String(q.year));
  if (isFullSjGroup(q.sj) && q.sj !== DEFAULT_FULL_SJ) params.set('sj', q.sj);
  if (isCompareUnit(q.unit) && q.unit !== DEFAULT_COMPARE_UNIT) params.set('unit', q.unit);
  if (isCompareBasis(q.basis) && q.basis !== DEFAULT_COMPARE_BASIS) params.set('basis', q.basis);
  return params.toString();
}

/** 전체 재무제표 경로 + 쿼리 (예: '/compare/statements?a=00126380&b=00164779&sj=pl') */
export function fullStatementsHref(q: Partial<FullStatementQueryShape>): string {
  const qs = serializeFullStatementQuery(q);
  return qs ? `${FULL_STATEMENTS_PATH}?${qs}` : FULL_STATEMENTS_PATH;
}

/**
 * /compare/statements 화면의 회사 선택기 대상 (#108). a/b 를 뺀 year·sj·unit·basis 를 정규형으로 보존한다.
 * compareSelectionHref(fullStatementsSelectionTarget(q), { a, b }) 는 fullStatementsHref({ ...q, a, b }) 와 같다
 * (두 직렬화 모두 a, b 를 먼저 쓴다). metric 은 이 화면의 파라미터가 아니므로 넣지 않는다
 */
export function fullStatementsSelectionTarget(
  q: Pick<FullStatementQueryShape, 'year' | 'sj' | 'unit' | 'basis'>,
): CompareSelectionTarget {
  return {
    path: FULL_STATEMENTS_PATH,
    preserved: serializeFullStatementQuery({
      year: q.year,
      sj: q.sj,
      unit: q.unit,
      basis: q.basis,
    }),
  };
}

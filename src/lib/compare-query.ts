// 재무 비교(/compare) URL 쿼리 파싱/직렬화 (브라우저·서버 공용, isomorphic, P3-M2 D12/S3/S10).
//
// URL 파라미터
//   a, b   8자리 corp_code (회사 A, 회사 B)
//   unit   eok(억원, 기본) | mil(백만원) | won(원)
//   basis  auto(연결 우선, 기본) | cfs(연결만) | ofs(별도만)
//   metric 추세 차트 지표 (P3-M4 D8). 금액 12 + 비율 6 = 18개, 기본 revenue(매출액). 증감률은 고를 수 없다
//
// 파싱은 오류를 던지지 않는다. 피드와 달리 a/b 의 형식 오류·같은 회사는 problems 로 돌려주어
// 화면이 연 URL 그대로 인라인 안내를 표시하게 한다 (정규 URL 로 리디렉트하지 않음).
// unit/basis/metric 의 알 수 없는 값은 조용히 기본값을 쓴다 (ADR-096).
// 회사 선택기용 대상(CompareSelectionTarget)은 /compare 와 /compare/statements 가 함께 쓴다 (#108).
// 서버 모듈·zod 를 import 하지 않는다 (클라이언트 선택기가 이 모듈만 import 한다).

import type { SearchParamsInput } from './feed-query';

export const COMPARE_UNITS = ['eok', 'mil', 'won'] as const;
export type CompareUnit = (typeof COMPARE_UNITS)[number];

export const COMPARE_BASES = ['auto', 'cfs', 'ofs'] as const;
export type CompareBasis = (typeof COMPARE_BASES)[number];

/**
 * 추세 차트로 고를 수 있는 지표 (P3-M4 D8, 사용자 결정 6): 금액 12 + 비율 6.
 * compare-metrics.ts 의 CompareRowKey 부분집합이어야 한다 (이 모듈은 compare-metrics 를 import 하지 않으므로
 * 문자열 리터럴로 따로 둔다. 부분집합 여부는 타입 테스트가 확인한다). 순서는 표의 행 순서와 같다
 */
export const COMPARE_CHART_METRICS = [
  'revenue',
  'operating_income',
  'net_income',
  'total_assets',
  'current_assets',
  'non_current_assets',
  'total_liabilities',
  'current_liabilities',
  'non_current_liabilities',
  'total_equity',
  'capital_stock',
  'retained_earnings',
  'operating_margin',
  'net_margin',
  'debt_ratio',
  'current_ratio',
  'equity_ratio',
  'roe',
] as const;
export type CompareChartMetric = (typeof COMPARE_CHART_METRICS)[number];

export type CompareSlot = 'a' | 'b';

export interface CompareQueryShape {
  a: string | null;
  b: string | null;
  unit: CompareUnit;
  basis: CompareBasis;
  /** 추세 차트 지표 (기본 revenue) */
  metric: CompareChartMetric;
}

/**
 * 입력 문제. invalid_format·same_company 는 파서가, unknown_company·no_data 는
 * 읽기 결과를 본 뒤 buildCompareView 가 추가한다.
 * raw 는 최대 COMPARE_RAW_MAX 자로 자른 원래 입력이며 텍스트 노드로만 렌더링해야 한다.
 */
export type CompareQueryProblem =
  | { code: 'invalid_format'; field: CompareSlot; raw: string }
  | { code: 'same_company' }
  | { code: 'unknown_company'; field: CompareSlot; corpCode: string }
  | { code: 'no_data'; field: CompareSlot; corpCode: string; corpName: string };

export const DEFAULT_COMPARE_UNIT: CompareUnit = 'eok';
export const DEFAULT_COMPARE_BASIS: CompareBasis = 'auto';
export const DEFAULT_COMPARE_METRIC: CompareChartMetric = 'revenue';

/** CSV 내려받기 경로 (P3-M4 D10, GET 전용 공개 라우트) */
export const COMPARE_EXPORT_PATH = '/api/compare/export';

/** 문제 메시지에 되돌려 보여 줄 원래 입력의 최대 길이 */
export const COMPARE_RAW_MAX = 20;

export const DEFAULT_COMPARE_QUERY: Readonly<CompareQueryShape> = Object.freeze({
  a: null,
  b: null,
  unit: DEFAULT_COMPARE_UNIT,
  basis: DEFAULT_COMPARE_BASIS,
  metric: DEFAULT_COMPARE_METRIC,
});

const CORP_CODE_RE = /^[0-9]{8}$/;

export function isCorpCode(value: unknown): value is string {
  return typeof value === 'string' && CORP_CODE_RE.test(value);
}

export function isCompareUnit(value: unknown): value is CompareUnit {
  return typeof value === 'string' && (COMPARE_UNITS as readonly string[]).includes(value);
}

export function isCompareBasis(value: unknown): value is CompareBasis {
  return typeof value === 'string' && (COMPARE_BASES as readonly string[]).includes(value);
}

export function isCompareChartMetric(value: unknown): value is CompareChartMetric {
  return typeof value === 'string' && (COMPARE_CHART_METRICS as readonly string[]).includes(value);
}

/** 첫 번째 값 (앞뒤 공백 제거). 없으면 null */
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

/** URL 쿼리 → CompareQuery + 입력 문제. 오류를 던지지 않는다 */
export function parseCompareQuery(input: SearchParamsInput): {
  query: CompareQueryShape;
  problems: CompareQueryProblem[];
} {
  const problems: CompareQueryProblem[] = [];

  const readSlot = (field: CompareSlot): string | null => {
    const raw = getFirst(input, field);
    // 빈 값(a=)은 선택하지 않은 것으로 본다
    if (raw === null || raw === '') return null;
    if (CORP_CODE_RE.test(raw)) return raw;
    problems.push({ code: 'invalid_format', field, raw: raw.slice(0, COMPARE_RAW_MAX) });
    return null;
  };

  const a = readSlot('a');
  let b = readSlot('b');
  // 같은 회사를 두 번 고르면 A 만 남긴다
  if (a !== null && b !== null && a === b) {
    b = null;
    problems.push({ code: 'same_company' });
  }

  const unitRaw = getFirst(input, 'unit');
  const basisRaw = getFirst(input, 'basis');
  const metricRaw = getFirst(input, 'metric');
  return {
    query: {
      a,
      b,
      unit: isCompareUnit(unitRaw) ? unitRaw : DEFAULT_COMPARE_UNIT,
      basis: isCompareBasis(basisRaw) ? basisRaw : DEFAULT_COMPARE_BASIS,
      metric: isCompareChartMetric(metricRaw) ? metricRaw : DEFAULT_COMPARE_METRIC,
    },
    problems,
  };
}

/**
 * CompareQuery → URL 쿼리 문자열 ('?' 제외). 순서는 a, b, unit, basis, metric 으로 고정하고 기본값·잘못된 값은 생략한다.
 * 예: serializeCompareQuery({ a: '00126380', unit: 'mil' }) → 'a=00126380&unit=mil'
 */
export function serializeCompareQuery(q: Partial<CompareQueryShape>): string {
  const params = new URLSearchParams();
  if (isCorpCode(q.a)) params.set('a', q.a);
  // 같은 회사는 직렬화하지 않는다 (앱이 만드는 URL 은 항상 정규형)
  if (isCorpCode(q.b) && q.b !== q.a) params.set('b', q.b);
  if (isCompareUnit(q.unit) && q.unit !== DEFAULT_COMPARE_UNIT) params.set('unit', q.unit);
  if (isCompareBasis(q.basis) && q.basis !== DEFAULT_COMPARE_BASIS) params.set('basis', q.basis);
  if (isCompareChartMetric(q.metric) && q.metric !== DEFAULT_COMPARE_METRIC) {
    params.set('metric', q.metric);
  }
  return params.toString();
}

/** 비교 경로 + 쿼리 (예: '/compare?a=00126380&b=00164779'). 쿼리가 없으면 '/compare' */
export function compareHref(q: Partial<CompareQueryShape>, basePath = '/compare'): string {
  const qs = serializeCompareQuery(q);
  return qs ? `${basePath}?${qs}` : basePath;
}

/**
 * CSV 내려받기 링크 (P3-M4 D10). CSV 는 항상 정확한 금액을 담으므로 unit 과 차트 지표(metric)는 넘기지 않는다.
 * 예: compareExportHref({ a: '00126380', b: '00164779', basis: 'cfs' })
 *     → '/api/compare/export?a=00126380&b=00164779&basis=cfs'
 */
export function compareExportHref(q: Partial<CompareQueryShape>): string {
  return compareHref({ a: q.a, b: q.b, basis: q.basis }, COMPARE_EXPORT_PATH);
}

/** 회사 선택기가 이동할 수 있는 화면 (리터럴 합집합이라 다른 경로로 보낼 수 없다) */
export type CompareSelectionPath = '/compare' | '/compare/statements';

/**
 * 회사 선택기(클라이언트)가 이동할 화면과 보존할 쿼리 (#108).
 * preserved 는 a/b 를 뺀 나머지 쿼리로, 서버가 정규형으로 직렬화한 문자열이다 ('?' 제외, 없으면 '').
 * 문자열만 담으므로 RSC 경계를 넘길 수 있고, 클라이언트가 화면별 직렬화 모듈(zod 를 쓰는 fin-full 등)을 import 하지 않아도 된다.
 */
export interface CompareSelectionTarget {
  path: CompareSelectionPath;
  preserved: string;
}

/** /compare 화면의 선택기 대상 (단위·기준·차트 지표 유지) */
export function compareSelectionTarget(
  q: Pick<CompareQueryShape, 'unit' | 'basis' | 'metric'>,
): CompareSelectionTarget {
  return {
    path: '/compare',
    preserved: serializeCompareQuery({ unit: q.unit, basis: q.basis, metric: q.metric }),
  };
}

/**
 * 선택기 대상 + 새 a/b → 정규 URL.
 * /compare 와 /compare/statements 의 직렬화는 모두 a, b 를 먼저 쓰므로 compareHref·fullStatementsHref 와 같은 URL 이 된다.
 * 예: compareSelectionHref({ path: '/compare', preserved: 'unit=mil' }, { a: '00126380', b: null })
 *     → '/compare?a=00126380&unit=mil'
 */
export function compareSelectionHref(
  t: CompareSelectionTarget,
  sel: { a: string | null; b: string | null },
): string {
  const qs = [serializeCompareQuery({ a: sel.a, b: sel.b }), t.preserved]
    .filter((s) => s !== '')
    .join('&');
  return qs ? `${t.path}?${qs}` : t.path;
}

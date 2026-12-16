// 재무 비교 엔진 (브라우저·서버 공용, isomorphic, 순수 함수, P3-M2).
// - 입력: 읽기 모델(getCompare)이 돌려준 원시 사실(금액은 원 단위 정확 정수 문자열)과 URL 쿼리
// - 출력: 화면에 그대로 그릴 수 있는 표 뷰 모델(문자열만). bigint 는 RSC 경계를 넘지 않는다
// - 모든 금액·비율 계산은 BigInt 로만 한다 (Number 변환 금지)
//
// 결정 사항 (사용자 승인 U1–U6)
//   U1 당기순이익 = net_income (net_income_secondary 는 쓰지 않음)
//   U2 영업이익 = operating_income_loss(원문 '영업이익(손실)') 값이 있으면 그것, 없으면 operating_income. 앞쪽을 쓰면 각주
//   U3 고정 21행: 금액 12 + 증감률 3 + 비율 6
//   U4 반올림·표시 규칙은 compare-format.ts. 증감률 % 는 전기·당기 모두 양수일 때만
//   U5 auto: 회사·연도 열마다 연결 우선(없으면 별도), 열마다 기준 배지, 기준이 섞이면 경고, 기준이 바뀐 해의 증감률은 '—'
//      cfs/ofs: 모든 열을 그 기준으로 (없으면 '—')
//   U6 최신 연도에 '차이 (A − B)' 열 (통화가 원화가 아니거나 기준이 다르거나 한쪽이 없으면 '—')
//
// 서버 모듈을 import 하지 않는다 (src/core/financials 도 import 금지 — 계정 키는 여기서 따로 둔다).

import {
  formatAmountBig,
  formatPercentPointTenths,
  formatPercentTenths,
  formatPeriodEnd,
  parseAmount,
  percentTenths,
  roundDivHalfAwayFromZero,
  unitLabel,
} from './compare-format';
import {
  compareHref,
  type CompareBasis,
  type CompareQueryProblem,
  type CompareQueryShape,
  type CompareSlot,
  type CompareUnit,
} from './compare-query';

// ---------------------------------------------------------------------------
// 읽기 모델 DTO (src/server/contracts.ts 가 다시 내보낸다)
// ---------------------------------------------------------------------------

export type CompareFsDiv = 'CFS' | 'OFS';

export interface CompareCompanyDTO {
  corpCode: string;
  corpName: string;
  stockCode: string | null;
  /** 시장 구분 (contracts.ts CorpCls 와 같은 값) */
  corpCls: 'Y' | 'K' | 'N' | 'E' | null;
  /** 사업보고서(11011) 주요계정 행이 하나라도 있으면 true */
  hasData: boolean;
}

/** 회사·사업연도·기준별 공시 정보 (rcept_no 는 회사·연도당 1개) */
export interface ComparePeriodDTO {
  corpCode: string;
  bsnsYear: number;
  fsDiv: CompareFsDiv;
  /** ISO 4217 통화 코드 (예: 'KRW', 'USD') */
  currency: string;
  /** 'YYYY-MM-DD' 기준일·기간 종료일. 해석하지 못했으면 null */
  periodEnd: string | null;
  rceptNo: string;
  /** 저장된 공시면 '/filings/{rceptNo}', 아니면 DART 원문 뷰어 URL */
  sourceHref: string;
  sourceKind: 'filing' | 'dart';
}

export interface CompareValueDTO {
  corpCode: string;
  bsnsYear: number;
  fsDiv: CompareFsDiv;
  accountKey: string;
  /** 원문 계정명 */
  accountNm: string;
  /** 원 단위 정확 정수 문자열. 값이 없으면 null */
  amount: string | null;
}

export interface CompareQuickPickDTO {
  corpCode: string;
  corpName: string;
}

export interface CompareDataDTO {
  /** fin_load_period 의 사업보고서 연도 (최신 순, 최대 5) */
  years: number[];
  /** years 중 아직 완료되지 않은 연도가 있으면 true */
  loading: boolean;
  /** 쿼리의 유효한 a/b 중 corp 에 있는 회사 */
  companies: CompareCompanyDTO[];
  /** years 와 그 전년(증감률용)의 공시 정보 */
  periods: ComparePeriodDTO[];
  values: CompareValueDTO[];
  /** 재무 데이터가 있는 현재 관심 회사 (빠른 선택) */
  quickPicks: CompareQuickPickDTO[];
}

// ---------------------------------------------------------------------------
// 계정 키·행 정의
// ---------------------------------------------------------------------------

/** 읽기 모델이 읽는 계정 키 13개 (src/core/financials/accounts.ts FIN_ACCOUNT_KEYS 의 부분집합이어야 한다) */
export const COMPARE_ACCOUNT_KEYS = [
  'revenue',
  'operating_income',
  'operating_income_loss',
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
] as const;
export type CompareAccountKey = (typeof COMPARE_ACCOUNT_KEYS)[number];

/** 금액 행 지표 (영업이익은 두 원문 계정 중 하나로 해석된다) */
export type CompareAmountMetric =
  | 'revenue'
  | 'operating_income'
  | 'net_income'
  | 'total_assets'
  | 'current_assets'
  | 'non_current_assets'
  | 'total_liabilities'
  | 'current_liabilities'
  | 'non_current_liabilities'
  | 'total_equity'
  | 'capital_stock'
  | 'retained_earnings';

export type CompareYoyKey = 'revenue_yoy' | 'operating_income_yoy' | 'net_income_yoy';
export type CompareRatioKey =
  'operating_margin' | 'net_margin' | 'debt_ratio' | 'current_ratio' | 'equity_ratio' | 'roe';
export type CompareRowKey = CompareAmountMetric | CompareYoyKey | CompareRatioKey;

export type CompareRowGroup = 'income' | 'balance' | 'growth' | 'ratio';
export type CompareRowKind = 'amount' | 'yoy' | 'ratio';

export const COMPARE_ROW_GROUP_LABELS: Record<CompareRowGroup, string> = {
  income: '손익계산서',
  balance: '재무상태표',
  growth: '증감률 (전년 대비)',
  ratio: '재무비율',
};

export interface CompareRowDef {
  key: CompareRowKey;
  group: CompareRowGroup;
  kind: CompareRowKind;
  label: string;
  /** 증감률·비율 행의 산식 (금액 행은 null) */
  formula: string | null;
}

const YOY_RULE = '전기·당기 모두 양수일 때만 % 로 표시';

/** 고정 21행 (U3) */
export const COMPARE_ROWS: readonly CompareRowDef[] = Object.freeze([
  { key: 'revenue', group: 'income', kind: 'amount', label: '매출액', formula: null },
  { key: 'operating_income', group: 'income', kind: 'amount', label: '영업이익', formula: null },
  { key: 'net_income', group: 'income', kind: 'amount', label: '당기순이익', formula: null },
  { key: 'total_assets', group: 'balance', kind: 'amount', label: '자산총계', formula: null },
  { key: 'current_assets', group: 'balance', kind: 'amount', label: '유동자산', formula: null },
  {
    key: 'non_current_assets',
    group: 'balance',
    kind: 'amount',
    label: '비유동자산',
    formula: null,
  },
  {
    key: 'total_liabilities',
    group: 'balance',
    kind: 'amount',
    label: '부채총계',
    formula: null,
  },
  {
    key: 'current_liabilities',
    group: 'balance',
    kind: 'amount',
    label: '유동부채',
    formula: null,
  },
  {
    key: 'non_current_liabilities',
    group: 'balance',
    kind: 'amount',
    label: '비유동부채',
    formula: null,
  },
  { key: 'total_equity', group: 'balance', kind: 'amount', label: '자본총계', formula: null },
  { key: 'capital_stock', group: 'balance', kind: 'amount', label: '자본금', formula: null },
  {
    key: 'retained_earnings',
    group: 'balance',
    kind: 'amount',
    label: '이익잉여금',
    formula: null,
  },
  {
    key: 'revenue_yoy',
    group: 'growth',
    kind: 'yoy',
    label: '매출액 증감률',
    formula: `(당기 매출액 − 전기 매출액) ÷ 전기 매출액 × 100 (${YOY_RULE})`,
  },
  {
    key: 'operating_income_yoy',
    group: 'growth',
    kind: 'yoy',
    label: '영업이익 증감률',
    formula: `(당기 영업이익 − 전기 영업이익) ÷ 전기 영업이익 × 100 (${YOY_RULE}, 부호가 바뀌면 흑자전환·적자전환, 모두 음수면 적자지속)`,
  },
  {
    key: 'net_income_yoy',
    group: 'growth',
    kind: 'yoy',
    label: '당기순이익 증감률',
    formula: `(당기 당기순이익 − 전기 당기순이익) ÷ 전기 당기순이익 × 100 (${YOY_RULE}, 부호가 바뀌면 흑자전환·적자전환, 모두 음수면 적자지속)`,
  },
  {
    key: 'operating_margin',
    group: 'ratio',
    kind: 'ratio',
    label: '영업이익률',
    formula: '영업이익 ÷ 매출액 × 100',
  },
  {
    key: 'net_margin',
    group: 'ratio',
    kind: 'ratio',
    label: '순이익률',
    formula: '당기순이익 ÷ 매출액 × 100',
  },
  {
    key: 'debt_ratio',
    group: 'ratio',
    kind: 'ratio',
    label: '부채비율',
    formula: '부채총계 ÷ 자본총계 × 100',
  },
  {
    key: 'current_ratio',
    group: 'ratio',
    kind: 'ratio',
    label: '유동비율',
    formula: '유동자산 ÷ 유동부채 × 100',
  },
  {
    key: 'equity_ratio',
    group: 'ratio',
    kind: 'ratio',
    label: '자기자본비율',
    formula: '자본총계 ÷ 자산총계 × 100',
  },
  {
    key: 'roe',
    group: 'ratio',
    kind: 'ratio',
    label: 'ROE (기말 자본)',
    formula: '당기순이익 ÷ 기말 자본총계 × 100',
  },
] satisfies CompareRowDef[]);

/** '지표 산식' 목록 (UI 에 산식 표시, D2) */
export const COMPARE_FORMULAS: ReadonlyArray<{ label: string; formula: string }> =
  COMPARE_ROWS.filter((r): r is CompareRowDef & { formula: string } => r.formula !== null).map(
    (r) => ({ label: r.label, formula: r.formula }),
  );

// ---------------------------------------------------------------------------
// 표시 라벨
// ---------------------------------------------------------------------------

export const COMPARE_UNIT_LABELS: Record<CompareUnit, string> = {
  eok: '억원',
  mil: '백만원',
  won: '원',
};

export const COMPARE_BASIS_LABELS: Record<CompareBasis, string> = {
  auto: '자동 (연결 우선)',
  cfs: '연결만',
  ofs: '별도만',
};

export const COMPARE_FS_DIV_LABELS: Record<CompareFsDiv, string> = {
  CFS: '연결',
  OFS: '별도',
};

export const COMPARE_SLOT_LABELS: Record<CompareSlot, string> = {
  a: '회사 A',
  b: '회사 B',
};

export const COMPARE_DIFF_LABEL = '차이 (A − B)';

/** 값이 없거나 계산하지 않은 사유 */
export type CompareReason =
  | 'missing'
  | 'zero_denominator'
  | 'negative_denominator'
  | 'capital_impairment'
  | 'currency_changed'
  | 'basis_changed'
  | 'currency_mismatch'
  | 'basis_mismatch'
  | 'not_comparable'
  | 'not_applicable';

/** short: 셀에 보이는 짧은 사유 (missing 은 null — '—' 만 표시), full: 스크린리더용 전체 문구 */
export const COMPARE_REASON_LABELS: Record<CompareReason, { short: string | null; full: string }> =
  {
    missing: { short: null, full: '데이터 없음' },
    zero_denominator: { short: '분모 0', full: '분모가 0이라 계산할 수 없음' },
    negative_denominator: { short: '분모 음수', full: '분모가 음수라 계산하지 않음' },
    capital_impairment: { short: '자본잠식', full: '자본잠식(자본총계 0 이하)으로 계산하지 않음' },
    currency_changed: { short: '통화 변경', full: '전년과 보고 통화가 달라 비교하지 않음' },
    basis_changed: {
      short: '기준 변경',
      full: '전년과 재무제표 기준(연결/별도)이 달라 비교하지 않음',
    },
    currency_mismatch: { short: '통화 다름', full: '원화가 아닌 통화가 있어 차이를 계산하지 않음' },
    basis_mismatch: {
      short: '기준 다름',
      full: '두 회사의 재무제표 기준이 달라 차이를 계산하지 않음',
    },
    not_comparable: { short: '비교 불가', full: '비교 불가 (0 또는 음수)' },
    not_applicable: { short: '해당 없음', full: '해당 없음' },
  };

export type CompareTransition = '흑자전환' | '적자전환' | '적자지속';

// ---------------------------------------------------------------------------
// 뷰 모델
// ---------------------------------------------------------------------------

/**
 * 값 셀의 정확값 종류 (P3-M4, CSV·차트 공용)
 *   amount         보고 통화의 정수 금액 (KRW 면 원). exact 는 '-?\d+' (예: '-123456789')
 *   percent        1/10 % 로 반올림한 화면 값. exact 는 '-?\d+\.\d' (예: '12.3', '-4.0')
 *   percent_point  1/10 %p 로 반올림한 화면 값 (비율 차이 열). exact 형식은 percent 와 같다
 */
export type CompareMeasure = 'amount' | 'percent' | 'percent_point';

/** 표 셀. 모든 필드는 문자열·불리언 (bigint 없음) */
export type CompareCell =
  | {
      kind: 'value';
      /** 표시 문자열 (예: '3,336,059.4', '-4.0%', '+12.3%') */
      text: string;
      negative: boolean;
      /**
       * 정확값 문자열 (P3-M4). 그룹 구분·단위·'+' 부호 없음. measure 참고.
       * 금액이면 formatAmountBig(BigInt(exact), unit) === text (차이 열은 signed=true)
       */
      exact: string;
      measure: CompareMeasure;
    }
  | {
      kind: 'transition';
      /** 흑자전환·적자전환·적자지속 */
      text: CompareTransition;
      negative: boolean;
    }
  | {
      kind: 'empty';
      /** 항상 '—' (aria-hidden 으로 그리고 srLabel 을 sr-only 로 붙인다) */
      text: '—';
      reason: CompareReason;
      /** 보이는 짧은 사유 (missing 은 null) */
      reasonShort: string | null;
      /** 스크린리더용 전체 문구 */
      srLabel: string;
    };

export interface CompareSourceLink {
  href: string;
  kind: 'filing' | 'dart';
  /** DART 원문이면 true (새 창, rel="noopener noreferrer") */
  external: boolean;
  rceptNo: string;
  /** 링크 텍스트 */
  text: '보기';
  /** 접근 가능한 이름 (예: '삼성전자 2025 사업보고서 출처') */
  ariaLabel: string;
}

export interface CompareCompanyColumn {
  kind: 'company';
  /** React key (예: '2025-00126380') */
  key: string;
  year: number;
  slot: CompareSlot;
  corpCode: string;
  corpName: string;
  /** 이 열에 쓴 기준. 이 연도에 데이터가 없으면 null */
  fsDiv: CompareFsDiv | null;
  /** '연결' | '별도' | null */
  basisLabel: string | null;
  /** 보고 통화. 데이터가 없으면 null */
  currency: string | null;
  /** 원화가 아니면 통화 코드 배지 (예: 'USD'), 원화면 null */
  currencyBadge: string | null;
  /** 이 열 금액의 단위 이름 (예: '억원', '억 USD') */
  unitLabel: string;
  /** 'YYYY.MM.DD 결산'. 결산일을 모르면 null */
  periodEndLabel: string | null;
  /** 결산일이 12월 31일이 아니면 true (헤더에서 강조) */
  nonDecember: boolean;
  /** 출처 공시 링크. 데이터가 없으면 null ('—') */
  source: CompareSourceLink | null;
}

export interface CompareDiffColumn {
  kind: 'diff';
  key: string;
  year: number;
  /** '차이 (A − B)' */
  label: string;
}

export type CompareColumn = CompareCompanyColumn | CompareDiffColumn;

export interface CompareYearGroup {
  year: number;
  /** 이 연도 아래 열 수 (colSpan) */
  span: number;
}

export interface CompareRowView {
  key: CompareRowKey;
  group: CompareRowGroup;
  groupLabel: string;
  kind: CompareRowKind;
  label: string;
  formula: string | null;
  /** columns 와 같은 순서·길이 */
  cells: CompareCell[];
}

export type CompareNoticeLevel = 'info' | 'warning' | 'error';

export type CompareNoticeCode =
  | 'invalid_format'
  | 'same_company'
  | 'unknown_company'
  | 'no_data'
  | 'no_years'
  | 'loading'
  | 'intro'
  | 'select_second'
  | 'basis_mixed'
  | 'basis_missing'
  | 'non_krw';

export interface CompareNotice {
  code: CompareNoticeCode;
  level: CompareNoticeLevel;
  /** 해당 슬롯이 있는 문제 (선택기 옆 인라인 표시용) */
  field: CompareSlot | null;
  message: string;
}

export interface CompareSlotView {
  corpCode: string;
  corpName: string;
}

export interface CompareQuickPickView {
  corpCode: string;
  corpName: string;
  /** 이미 선택된 회사면 null ('선택됨' 텍스트) */
  href: string | null;
  selected: boolean;
}

export interface CompareTableView {
  query: CompareQueryShape;
  unitLabel: string;
  basisLabel: string;
  /** 파서 문제 + 읽기 후 문제 (unknown_company, no_data) */
  problems: CompareQueryProblem[];
  /** 선택기에 보일 현재 선택 (corp 에 있는 회사만, 데이터 유무와 무관) */
  slots: { a: CompareSlotView | null; b: CompareSlotView | null };
  /** A·B 바꾸기 (둘 다 있을 때), 슬롯 지우기 링크 */
  links: { swap: string | null; clearA: string | null; clearB: string | null };
  quickPicks: CompareQuickPickView[];
  notices: CompareNotice[];
  /** 표를 그릴지 (연도가 있고 데이터가 있는 회사가 1곳 이상) */
  showTable: boolean;
  /** 표 캡션 */
  caption: string;
  years: number[];
  yearGroups: CompareYearGroup[];
  columns: CompareColumn[];
  rows: CompareRowView[];
  /** 표 아래 각주 ('※ ...') */
  footnotes: string[];
  formulas: ReadonlyArray<{ label: string; formula: string }>;
}

// ---------------------------------------------------------------------------
// 내부 계산
// ---------------------------------------------------------------------------

type Result =
  | { t: 'amount'; v: bigint }
  | { t: 'ratio'; num: bigint; den: bigint } // den > 0
  | { t: 'pct'; tenths: bigint }
  | { t: 'transition'; label: CompareTransition; negative: boolean }
  | { t: 'none'; reason: CompareReason };

const NONE = (reason: CompareReason): Result => ({ t: 'none', reason });

interface PeriodFacts {
  period: ComparePeriodDTO;
  values: Map<string, CompareValueDTO>;
}

const factKey = (corpCode: string, year: number, fsDiv: CompareFsDiv) =>
  `${corpCode}|${year}|${fsDiv}`;

/** 읽기 결과를 (회사, 연도, 기준) 별로 묶는다 */
function indexFacts(data: CompareDataDTO): Map<string, PeriodFacts> {
  const map = new Map<string, PeriodFacts>();
  for (const p of data.periods) {
    map.set(factKey(p.corpCode, p.bsnsYear, p.fsDiv), { period: p, values: new Map() });
  }
  for (const v of data.values) {
    const f = map.get(factKey(v.corpCode, v.bsnsYear, v.fsDiv));
    if (f) f.values.set(v.accountKey, v);
  }
  return map;
}

/** 회사·연도의 열 기준 (U5). 데이터가 없으면 null */
function resolveFsDiv(
  facts: Map<string, PeriodFacts>,
  corpCode: string,
  year: number,
  basis: CompareBasis,
): CompareFsDiv | null {
  const has = (fs: CompareFsDiv) => facts.has(factKey(corpCode, year, fs));
  if (basis === 'cfs') return has('CFS') ? 'CFS' : null;
  if (basis === 'ofs') return has('OFS') ? 'OFS' : null;
  if (has('CFS')) return 'CFS';
  if (has('OFS')) return 'OFS';
  return null;
}

interface ColumnFacts {
  corpCode: string;
  year: number;
  fsDiv: CompareFsDiv | null;
  facts: PeriodFacts | null;
}

function columnFacts(
  facts: Map<string, PeriodFacts>,
  corpCode: string,
  year: number,
  basis: CompareBasis,
): ColumnFacts {
  const fsDiv = resolveFsDiv(facts, corpCode, year, basis);
  return {
    corpCode,
    year,
    fsDiv,
    facts: fsDiv === null ? null : (facts.get(factKey(corpCode, year, fsDiv)) ?? null),
  };
}

/** 영업이익 원문 계정 선택 (U2): '영업이익(손실)' 값이 있으면 그것, 없으면 '영업이익' */
function operatingIncomeSource(f: PeriodFacts): CompareValueDTO | null {
  const loss = f.values.get('operating_income_loss');
  const plain = f.values.get('operating_income');
  if (loss && parseAmount(loss.amount) !== null) return loss;
  if (plain && parseAmount(plain.amount) !== null) return plain;
  return plain ?? loss ?? null;
}

function metricValue(c: ColumnFacts, metric: CompareAmountMetric): bigint | null {
  if (!c.facts) return null;
  const row =
    metric === 'operating_income' ? operatingIncomeSource(c.facts) : c.facts.values.get(metric);
  return row ? parseAmount(row.amount) : null;
}

/** 비율 결과. 분모 0 은 항상 '분모 0', 음수 분모의 사유는 지표마다 다르다 (자본이 분모면 자본잠식) */
function ratio(num: bigint | null, den: bigint | null, negativeDenReason: CompareReason): Result {
  if (den === null || num === null) return NONE('missing');
  if (den === 0n) return NONE('zero_denominator');
  if (den < 0n) return NONE(negativeDenReason);
  return { t: 'ratio', num, den };
}

function ratioResult(c: ColumnFacts, key: CompareRatioKey): Result {
  const v = (m: CompareAmountMetric) => metricValue(c, m);
  switch (key) {
    case 'operating_margin':
      return ratio(v('operating_income'), v('revenue'), 'negative_denominator');
    case 'net_margin':
      return ratio(v('net_income'), v('revenue'), 'negative_denominator');
    case 'debt_ratio':
      return ratio(v('total_liabilities'), v('total_equity'), 'capital_impairment');
    case 'current_ratio':
      return ratio(v('current_assets'), v('current_liabilities'), 'negative_denominator');
    case 'equity_ratio':
      return ratio(v('total_equity'), v('total_assets'), 'negative_denominator');
    case 'roe':
      return ratio(v('net_income'), v('total_equity'), 'capital_impairment');
  }
}

const YOY_METRIC: Record<CompareYoyKey, CompareAmountMetric> = {
  revenue_yoy: 'revenue',
  operating_income_yoy: 'operating_income',
  net_income_yoy: 'net_income',
};

/** 증감률 (P3-9, U4). 매출액은 전환 라벨 없이 '비교 불가' */
function yoyResult(cur: ColumnFacts, prev: ColumnFacts, key: CompareYoyKey): Result {
  const metric = YOY_METRIC[key];
  const c = metricValue(cur, metric);
  const p = metricValue(prev, metric);
  if (c === null || p === null) return NONE('missing');
  if (cur.facts!.period.currency !== prev.facts!.period.currency) return NONE('currency_changed');
  if (cur.fsDiv !== prev.fsDiv) return NONE('basis_changed');
  if (p > 0n && c > 0n) return { t: 'pct', tenths: percentTenths(c - p, p) };
  if (metric !== 'revenue') {
    if (p > 0n && c < 0n) return { t: 'transition', label: '적자전환', negative: true };
    if (p < 0n && c > 0n) return { t: 'transition', label: '흑자전환', negative: false };
    if (p < 0n && c < 0n) return { t: 'transition', label: '적자지속', negative: true };
  }
  return NONE('not_comparable');
}

function rowResult(def: CompareRowDef, cur: ColumnFacts, prev: ColumnFacts): Result {
  switch (def.kind) {
    case 'amount': {
      const v = metricValue(cur, def.key as CompareAmountMetric);
      return v === null ? NONE('missing') : { t: 'amount', v };
    }
    case 'yoy':
      return yoyResult(cur, prev, def.key as CompareYoyKey);
    case 'ratio':
      return ratioResult(cur, def.key as CompareRatioKey);
  }
}

function emptyCell(reason: CompareReason): CompareCell {
  const l = COMPARE_REASON_LABELS[reason];
  return { kind: 'empty', text: '—', reason, reasonShort: l.short, srLabel: l.full };
}

/** 1/10 단위 정수 → 그룹 구분·'+' 없는 소수 문자열 (예: 123n → '12.3', -40n → '-4.0', -4n → '-0.4') */
function plainTenths(tenths: bigint): string {
  const abs = tenths < 0n ? -tenths : tenths;
  return `${tenths < 0n ? '-' : ''}${abs / 10n}.${abs % 10n}`;
}

function toCell(r: Result, unit: CompareUnit): CompareCell {
  switch (r.t) {
    case 'amount': {
      const text = formatAmountBig(r.v, unit);
      return {
        kind: 'value',
        text,
        negative: text.startsWith('-'),
        exact: r.v.toString(),
        measure: 'amount',
      };
    }
    case 'ratio': {
      const tenths = percentTenths(r.num, r.den);
      const text = formatPercentTenths(tenths);
      return {
        kind: 'value',
        text,
        negative: text.startsWith('-'),
        exact: plainTenths(tenths),
        measure: 'percent',
      };
    }
    case 'pct': {
      const text = formatPercentTenths(r.tenths, true);
      return {
        kind: 'value',
        text,
        negative: text.startsWith('-'),
        exact: plainTenths(r.tenths),
        measure: 'percent',
      };
    }
    case 'transition':
      return { kind: 'transition', text: r.label, negative: r.negative };
    case 'none':
      return emptyCell(r.reason);
  }
}

/** 차이 열 셀 (U6). 정확한 값으로 계산한 뒤 한 번만 반올림한다 */
function diffCell(
  def: CompareRowDef,
  a: Result,
  b: Result,
  unit: CompareUnit,
  blocked: CompareReason | null,
): CompareCell {
  if (def.kind === 'yoy') return emptyCell('not_applicable');
  if (blocked) return emptyCell(blocked);
  if (def.kind === 'amount') {
    if (a.t !== 'amount' || b.t !== 'amount') return emptyCell('missing');
    const diff = a.v - b.v;
    const text = formatAmountBig(diff, unit, true);
    return {
      kind: 'value',
      text,
      negative: text.startsWith('-'),
      exact: diff.toString(),
      measure: 'amount',
    };
  }
  if (a.t !== 'ratio' || b.t !== 'ratio') {
    const missing =
      (a.t === 'none' && a.reason === 'missing') || (b.t === 'none' && b.reason === 'missing');
    return emptyCell(missing ? 'missing' : 'not_comparable');
  }
  // a.num/a.den − b.num/b.den (%p, 1/10 단위)
  const tenths = roundDivHalfAwayFromZero((a.num * b.den - b.num * a.den) * 1000n, a.den * b.den);
  const text = formatPercentPointTenths(tenths);
  return {
    kind: 'value',
    text,
    negative: text.startsWith('-'),
    exact: plainTenths(tenths),
    measure: 'percent_point',
  };
}

function joinYears(years: number[]): string {
  return [...years].sort((x, y) => y - x).join('·');
}

// ---------------------------------------------------------------------------
// 공개 함수
// ---------------------------------------------------------------------------

/**
 * 읽기 결과 + 쿼리 + 파서 문제 → 표 뷰 모델 (순수 함수).
 * 회사 열 순서는 A, B 이며 연도는 최신 순 (연도 우선 배치). 두 회사가 있으면 최신 연도에 차이 열을 둔다.
 */
export function buildCompareTable(
  data: CompareDataDTO,
  query: CompareQueryShape,
  parseProblems: readonly CompareQueryProblem[],
): CompareTableView {
  const { unit, basis } = query;
  const problems: CompareQueryProblem[] = [...parseProblems];
  const notices: CompareNotice[] = [];
  const companyByCode = new Map(data.companies.map((c) => [c.corpCode, c]));

  // 슬롯별 회사 확인 (unknown_company, no_data)
  const slots: CompareTableView['slots'] = { a: null, b: null };
  const shown: Array<{ slot: CompareSlot; company: CompareCompanyDTO }> = [];
  for (const slot of ['a', 'b'] as const) {
    const code = query[slot];
    if (code === null) continue;
    const company = companyByCode.get(code);
    if (!company) {
      problems.push({ code: 'unknown_company', field: slot, corpCode: code });
      continue;
    }
    slots[slot] = { corpCode: company.corpCode, corpName: company.corpName };
    if (!company.hasData) {
      problems.push({
        code: 'no_data',
        field: slot,
        corpCode: company.corpCode,
        corpName: company.corpName,
      });
      continue;
    }
    shown.push({ slot, company });
  }

  for (const p of problems) {
    switch (p.code) {
      case 'invalid_format':
        notices.push({
          code: 'invalid_format',
          level: 'error',
          field: p.field,
          message: `${COMPARE_SLOT_LABELS[p.field]}: 회사 코드 형식이 올바르지 않습니다 (8자리 숫자). 입력값: ${p.raw}`,
        });
        break;
      case 'same_company':
        notices.push({
          code: 'same_company',
          level: 'error',
          field: 'b',
          message: '같은 회사를 두 번 선택할 수 없습니다.',
        });
        break;
      case 'unknown_company':
        notices.push({
          code: 'unknown_company',
          level: 'error',
          field: p.field,
          message: `${COMPARE_SLOT_LABELS[p.field]}: 회사 코드 ${p.corpCode} 에 해당하는 회사가 없습니다.`,
        });
        break;
      case 'no_data':
        notices.push({
          code: 'no_data',
          level: 'warning',
          field: p.field,
          message: `${COMPARE_SLOT_LABELS[p.field]}: ${p.corpName} 의 사업보고서 재무 데이터가 없습니다.`,
        });
        break;
    }
  }

  const years = [...data.years].sort((x, y) => y - x);
  if (years.length === 0) {
    notices.push({
      code: 'no_years',
      level: 'info',
      field: null,
      message: '재무 데이터를 아직 불러오지 않았습니다.',
    });
  } else if (data.loading) {
    notices.push({
      code: 'loading',
      level: 'info',
      field: null,
      message: '일부 연도의 재무 데이터를 불러오는 중입니다.',
    });
  }

  if (query.a === null && query.b === null && problems.length === 0) {
    notices.push({
      code: 'intro',
      level: 'info',
      field: null,
      message:
        '비교할 회사 두 곳을 선택하세요. 사업보고서 주요 계정과 재무비율을 연도별로 나란히 보여 줍니다.',
    });
  } else if (shown.length === 1 && (query.a === null || query.b === null)) {
    // 다른 슬롯이 비어 있을 때만 (문제가 있는 슬롯은 그 문제 안내가 대신한다)
    const otherSlot: CompareSlot = shown[0]!.slot === 'a' ? 'b' : 'a';
    const otherHasProblem = problems.some((p) => 'field' in p && p.field === otherSlot);
    if (!otherHasProblem) {
      notices.push({
        code: 'select_second',
        level: 'info',
        field: otherSlot,
        message: '비교할 두 번째 회사를 선택하세요.',
      });
    }
  }

  const facts = indexFacts(data);
  const showTable = years.length > 0 && shown.length > 0;
  const withDiff = showTable && shown.length === 2;

  // 열 구성
  const columns: CompareColumn[] = [];
  const yearGroups: CompareYearGroup[] = [];
  const colFacts: Array<{ cur: ColumnFacts; prev: ColumnFacts } | null> = [];
  if (showTable) {
    years.forEach((year, yi) => {
      let span = 0;
      for (const { slot, company } of shown) {
        const cur = columnFacts(facts, company.corpCode, year, basis);
        const prev = columnFacts(facts, company.corpCode, year - 1, basis);
        const p = cur.facts?.period ?? null;
        const periodEnd = p ? formatPeriodEnd(p.periodEnd) : null;
        columns.push({
          kind: 'company',
          key: `${year}-${company.corpCode}`,
          year,
          slot,
          corpCode: company.corpCode,
          corpName: company.corpName,
          fsDiv: cur.fsDiv,
          basisLabel: cur.fsDiv ? COMPARE_FS_DIV_LABELS[cur.fsDiv] : null,
          currency: p?.currency ?? null,
          currencyBadge: p && p.currency !== 'KRW' ? p.currency : null,
          unitLabel: unitLabel(unit, p?.currency ?? 'KRW'),
          periodEndLabel: periodEnd ? `${periodEnd} 결산` : null,
          nonDecember: periodEnd !== null && !periodEnd.endsWith('.12.31'),
          source: p
            ? {
                href: p.sourceHref,
                kind: p.sourceKind,
                external: p.sourceKind === 'dart',
                rceptNo: p.rceptNo,
                text: '보기',
                ariaLabel: `${company.corpName} ${year} 사업보고서 출처`,
              }
            : null,
        });
        colFacts.push({ cur, prev });
        span += 1;
      }
      if (withDiff && yi === 0) {
        columns.push({ kind: 'diff', key: `${year}-diff`, year, label: COMPARE_DIFF_LABEL });
        colFacts.push(null);
        span += 1;
      }
      yearGroups.push({ year, span });
    });
  }

  // 차이 열 차단 사유 (U6): 한쪽 열이 없으면 행별 missing, 원화가 아니면 통화, 기준이 다르면 기준
  let diffBlocked: CompareReason | null = null;
  if (withDiff) {
    const [ca, cb] = [colFacts[0]!.cur, colFacts[1]!.cur];
    if (ca.facts && cb.facts) {
      if (ca.facts.period.currency !== 'KRW' || cb.facts.period.currency !== 'KRW') {
        diffBlocked = 'currency_mismatch';
      } else if (ca.fsDiv !== cb.fsDiv) {
        diffBlocked = 'basis_mismatch';
      }
    } else {
      diffBlocked = 'missing';
    }
  }

  // 행 구성
  const rows: CompareRowView[] = showTable
    ? COMPARE_ROWS.map((def) => {
        const results: Array<Result | null> = colFacts.map((cf) =>
          cf ? rowResult(def, cf.cur, cf.prev) : null,
        );
        // 차이 열(null 자리): 최신 연도의 A·B 열은 항상 0, 1 번째다
        const cells = results.map((r) =>
          r !== null ? toCell(r, unit) : diffCell(def, results[0]!, results[1]!, unit, diffBlocked),
        );
        return {
          key: def.key,
          group: def.group,
          groupLabel: COMPARE_ROW_GROUP_LABELS[def.group],
          kind: def.kind,
          label: def.label,
          formula: def.formula,
          cells,
        };
      })
    : [];

  // 기준·통화 안내와 각주
  const footnotes: string[] = [];
  const companyCols = columns.filter((c): c is CompareCompanyColumn => c.kind === 'company');
  if (showTable) {
    const divs = new Set(companyCols.map((c) => c.fsDiv).filter((d) => d !== null));
    if (basis === 'auto' && divs.size > 1) {
      notices.push({
        code: 'basis_mixed',
        level: 'warning',
        field: null,
        message:
          '재무제표 기준이 다른 열이 있습니다 (연결/별도). 열마다 표시된 기준을 확인하세요. 기준이 바뀐 해의 증감률과 기준이 다른 회사 간 차이는 계산하지 않습니다.',
      });
    }
    if (basis !== 'auto') {
      const missingByCorp = new Map<string, number[]>();
      for (const c of companyCols) {
        if (c.fsDiv !== null) continue;
        const list = missingByCorp.get(c.corpName) ?? [];
        list.push(c.year);
        missingByCorp.set(c.corpName, list);
      }
      if (missingByCorp.size > 0) {
        const parts = [...missingByCorp].map(([name, ys]) => `${name} ${joinYears(ys)}`);
        notices.push({
          code: 'basis_missing',
          level: 'info',
          field: null,
          message: `${COMPARE_FS_DIV_LABELS[basis === 'cfs' ? 'CFS' : 'OFS']} 재무제표가 없는 열: ${parts.join(', ')}`,
        });
      }
    }
    if (companyCols.some((c) => c.currencyBadge !== null)) {
      // H19 (ADR-101): 차이 열은 가장 최근 연도의 A·B 열 통화로만 막힌다. 안내도 그 규칙대로 쓴다
      const base = '원화가 아닌 통화로 보고한 열이 있습니다 (환산 없음).';
      let message = base;
      if (diffBlocked === 'currency_mismatch') {
        message = `${base} 가장 최근 연도의 두 회사 중 원화가 아닌 열이 있어 ${COMPARE_DIFF_LABEL} 열은 계산하지 않습니다.`;
      } else if (withDiff) {
        message = `${base} ${COMPARE_DIFF_LABEL} 열은 가장 최근 연도의 두 회사가 모두 원화일 때만 계산합니다.`;
      }
      notices.push({ code: 'non_krw', level: 'info', field: null, message });
    }

    // 영업이익 원문 계정 각주 (U2)
    const lossYears = new Map<string, number[]>();
    columns.forEach((c, i) => {
      const f = colFacts[i]?.cur.facts;
      if (c.kind !== 'company' || !f) return;
      if (operatingIncomeSource(f)?.accountKey === 'operating_income_loss') {
        const list = lossYears.get(c.corpName) ?? [];
        list.push(c.year);
        lossYears.set(c.corpName, list);
      }
    });
    for (const [name, ys] of lossYears) {
      footnotes.push(`※ ${name} ${joinYears(ys)}: 원문 계정 '영업이익(손실)' 사용`);
    }

    // 같은 사업연도인데 결산일이 다르면 각주
    if (shown.length === 2) {
      for (const year of years) {
        const pair = companyCols.filter((c) => c.year === year);
        const [x, y] = [pair[0], pair[1]];
        if (x?.periodEndLabel && y?.periodEndLabel && x.periodEndLabel !== y.periodEndLabel) {
          footnotes.push(
            `※ ${year}: 결산일이 다릅니다 (${x.corpName} ${x.periodEndLabel}, ${y.corpName} ${y.periodEndLabel}).`,
          );
        }
      }
    }
  }

  // 빠른 선택 칩
  const quickPicks: CompareQuickPickView[] = data.quickPicks.map((qp) => {
    const selected = qp.corpCode === query.a || qp.corpCode === query.b;
    const target = query.a === null ? { ...query, a: qp.corpCode } : { ...query, b: qp.corpCode };
    return {
      corpCode: qp.corpCode,
      corpName: qp.corpName,
      selected,
      href: selected ? null : compareHref(target),
    };
  });

  const names = shown.map((s) => s.company.corpName);
  const caption =
    names.length === 0
      ? '재무 비교'
      : `${names.join(' 대 ')} 재무 비교 (단위: ${COMPARE_UNIT_LABELS[unit]}, 기준: ${COMPARE_BASIS_LABELS[basis]})`;

  return {
    query,
    unitLabel: COMPARE_UNIT_LABELS[unit],
    basisLabel: COMPARE_BASIS_LABELS[basis],
    problems,
    slots,
    links: {
      swap:
        query.a !== null && query.b !== null
          ? compareHref({ ...query, a: query.b, b: query.a })
          : null,
      clearA: query.a !== null ? compareHref({ ...query, a: null }) : null,
      clearB: query.b !== null ? compareHref({ ...query, b: null }) : null,
    },
    quickPicks,
    notices,
    showTable,
    caption,
    years,
    yearGroups,
    columns,
    rows,
    footnotes,
    formulas: COMPARE_FORMULAS,
  };
}

/**
 * 슬롯에 묶인 안내 → 회사 선택기 옆 인라인 문제 (/compare, /compare/statements 공용, #108).
 * 안내(info)·경고(warning)는 그 수준 그대로 두고 오류로 올리지 않는다 (예: select_second 는 '두 번째 회사를 선택하세요' 안내).
 * 해당 슬롯의 첫 안내만 쓴다. 없으면 message·level 이 모두 null
 */
export function selectorSlotProblem(
  notices: ReadonlyArray<{
    field: CompareSlot | null;
    level: 'info' | 'warning' | 'error';
    message: string;
  }>,
  slot: CompareSlot,
): { message: string | null; level: 'info' | 'warning' | 'error' | null } {
  const n = notices.find((x) => x.field === slot);
  if (!n) return { message: null, level: null };
  const level: 'info' | 'warning' | 'error' =
    n.level === 'info' || n.level === 'warning' ? n.level : 'error';
  return { message: n.message, level };
}

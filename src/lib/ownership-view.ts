// 지분 현황 뷰 모델 (브라우저·서버 공용, isomorphic, 순수 함수, P4-M2).
// - 입력: 읽기 모델(src/server/queries/ownership.ts)의 DTO. 주식 수·지분율은 정확 문자열(bigint::text, numeric::text)
// - 출력: 화면에 그대로 그릴 수 있는 뷰 모델(문자열·불리언·null 만). bigint 는 RSC 경계를 넘지 않는다
// - 값은 보고된 그대로 보인다: 합계를 계산하지 않고(ADR-121), 기말 값을 추정하지 않으며(ADR-122),
//   최대주주 현황(DS002)과 대량보유 보고(DS004)의 지분율을 섞지 않는다 (P4-15)
//
// 결정 사항 (P4-M2 계획, 사용자 승인)
//   최대주주 그룹 지분율: 가장 최근 ok 인 사업보고서(11011) 최대주주 현황의 보고된 합계(계) 행 기말 지분율.
//     보통주 합계 행이 하나면 그 행, 아니면 합계 행이 하나뿐일 때 그 행(주식 종류를 함께 표시).
//     합계 행이 없거나 여러 개면 '—' 와 사유. 행을 더해 만들지 않는다 (pickGroupTotal)
//   최근 1년 5% 보고: 정정으로 대체되지 않은 대량보유 보고 중 접수일이 오늘(KST) 포함 최근 365일 안인 건수.
//     대량보유 출처가 ok·no_data 이면 0 도 '0건', 불러오지 않았거나 실패뿐이면 '—' (데이터 없음)
//   보유자 묶음(D4-B): 저장된 repror_key 로만 묶는다 (비어 있으면 holderNameKey 로 다시 계산). 타임라인은 원래 이름
//   타임라인: 대량보유 보고(수치) + D001 목록(수치 없음, 대량보유에 없는 접수번호만)을 접수일·접수번호 내림차순으로
//     합치고 300건에서 자른다
//
// 서버 모듈을 import 하지 않는다.

import { formatKstDateTime } from './kst-format';
import {
  holderNameKey,
  type OwnCorpSource,
  type OwnPeriodSource,
  type OwnStatus,
} from './ownership';
import {
  formatOwnDate,
  formatRate,
  formatRateDelta,
  formatShares,
  formatSignedShares,
  isNegativeRate,
  isNegativeShares,
} from './ownership-format';

// ─── 상수 ────────────────────────────────────────────────────────────────

/** 타임라인 최대 행 수 (읽기 모델은 각 출처에서 한 행 더 읽어 잘림을 안다) */
export const OWNERSHIP_TIMELINE_LIMIT = 300;
/** 목록 화면의 이전 관심 회사 최대 수 */
export const OWNERSHIP_FORMER_LIMIT = 50;
/** 최근 5% 보고 건수 기간 (일, 오늘 포함) */
export const OWNERSHIP_RECENT_DAYS = 365;

/** 지분율 기준 라벨 (P4-15). 두 지분율은 서로 비교·합산하지 않는다 */
export const RATE_LABEL_MAJOR =
  '최대주주 및 특수관계인 합계 지분율 (사업보고서 기말 기준, 출처: 최대주주 현황)';
export const RATE_LABEL_LARGE =
  '보유 비율 (주식등의 대량보유 보고 기준, 보고 시점, 특별관계자 포함)';
/** 주주별 표의 지분율 기준 라벨: 각 주주의 기초·기말 지분율을 보고된 그대로 보인다 */
export const RATE_LABEL_HOLDERS =
  '주주별 기초·기말 지분율 (사업보고서 기준, 출처: 최대주주 현황, 보고된 값 그대로)';
/** 최대주주 변동 내역 표의 지분율 기준 라벨: 변동 시점의 지분율이다 */
export const RATE_LABEL_CHANGE = '변동 시점 지분율 (사업보고서 기준, 출처: 최대주주 변동현황)';
export const RATE_BASIS_NOTE =
  '지분율은 출처마다 기준 시점과 산정 기준이 달라 서로 비교하거나 합산하지 않습니다.';

/** 빈 칸 기본 스크린리더 문구 */
export const OWNERSHIP_EMPTY_SR = '데이터 없음';
/** 수치가 없는 공시 목록 행의 빈 칸 문구 */
export const OWNERSHIP_NO_FIGURE_SR = '수치 미제공';
/** 링크 텍스트 */
export const OWNERSHIP_SOURCE_LINK_TEXT = '공시 보기';

/** 화면 문구 (공개) */
export const OWNERSHIP_COPY = {
  overviewTitle: '지분 현황',
  overviewDescription: '관심 회사별 최대주주 그룹 지분율과 최근 5% 대량보유 보고를 보여 줍니다.',
  overviewTableCaption: '관심 회사 지분 현황',
  overviewTableRegionLabel: '관심 회사 지분 현황 표 (가로 스크롤)',
  formerTableCaption: '이전 관심 회사',
  formerTableRegionLabel: '이전 관심 회사 지분 현황 표 (가로 스크롤)',
  overviewEmpty:
    '관심 회사가 없습니다. 관리자가 설정에서 관심 회사를 추가하면 지분 현황이 표시됩니다.',
  colCompany: '회사',
  colGroupRate: '최대주주 그룹 지분율',
  colGroupRateSub: '사업보고서 기말·보통주',
  colBaseDate: '기준일',
  colRecentCount: '최근 1년 5% 보고',
  colLatestMajorDate: '최근 5% 보고일',
  colStatus: '상태',
  pendingBadge: '갱신 중',
  noDataRow: '지분 데이터를 아직 불러오지 않았습니다.',
  noDataAdminHint: '상세 화면에서 지금 갱신할 수 있습니다.',
  recentPeriodLabel: '최근 1년',

  detailTitle: '회사별 지분 현황',
  backLink: '← 지분 현황으로',
  invalidCorpCode: '회사 코드는 8자리 숫자여야 합니다.',
  unknownCorp: '회사를 찾을 수 없습니다.',
  notWatchedNoData:
    '관심 회사가 아니어서 지분 데이터가 없습니다. 지분 데이터는 관심 회사만 수집합니다.',
  lastUpdatedPrefix: '마지막 갱신',
  pendingLabel: '지분 데이터를 갱신하는 중입니다.',
  formerNote: '이전 관심 회사라 더 이상 자동으로 갱신하지 않습니다.',
  detailNoData: '지분 데이터를 아직 불러오지 않았습니다.',

  majorTitle: '최대주주 현황',
  majorSummaryCaption: '사업연도별 최대주주 및 특수관계인 합계',
  majorNotLoaded: '최대주주 현황 자료를 아직 불러오지 않았습니다.',
  majorNoData: 'DART에 최대주주 현황 자료가 없습니다.',
  majorFailed: '최대주주 현황 자료를 불러오지 못했습니다.',
  totalRowSr: '(합계 행)',
  changeTitle: '최대주주 변동 내역',
  changeNotLoaded: '최대주주 변동 자료를 아직 불러오지 않았습니다.',
  changeNoData: 'DART에 최대주주 변동 자료가 없습니다.',
  changeFailed: '최대주주 변동 자료를 불러오지 못했습니다.',

  largeTitle: '5% 대량보유 보고',
  largeIntro: '최근 약 2년의 보고는 수치를, 그 이전 보고는 공시 목록만 보여 줍니다.',
  largeGroupsCaption: '보유자별 최신 보고',
  largeTimelineCaption: '보고 타임라인 (최신순)',
  largeNoData: '최근 약 2년 동안 대량보유 보고가 없습니다.',
  largeNotLoaded: '대량보유 보고 자료를 아직 불러오지 않았습니다.',
  largeFailed: '대량보유 보고 자료를 불러오지 못했습니다.',
  metaOldLabel: '2년 이전 보고 (수치 미제공)',
  metaNoFigureLabel: '수치 자료 없음',
  timelineTruncated: `가장 최근 ${OWNERSHIP_TIMELINE_LIMIT}건만 표시합니다`,
  groupsPartial: `보유자별 최신 보고는 가장 최근 ${OWNERSHIP_TIMELINE_LIMIT}건의 보고로 만들었습니다`,

  shareTitle: '주식 수 이력',
  shareCaption: '사업연도별 주식의 총수',
  shareEmpty: '주식 수 자료가 없습니다.',
  shareFailed: '주식 수 자료를 불러오지 못했습니다.',
} as const;

/** 최대주주 그룹 지분율 추세 차트 문구 (P4-17, 공개) */
export const OWNERSHIP_TREND_COPY = {
  title: '최대주주 그룹 지분율 추세 (%)',
  figcaption:
    '사업보고서 기말 기준, 출처: 최대주주 현황. 정확한 값은 위 사업연도별 합계 표에 있습니다. 수집하지 않은 사업연도는 점이 없습니다.',
  noPoints: '그릴 수 있는 합계 지분율이 없습니다. 사유는 위 표를 참고하세요.',
  /** 값이 없는 연도의 설명 문구 (desc) */
  gapText: '데이터 없음',
} as const;

/** 추세 점의 빈 칸 사유: 합계 행이 있지만 기말 지분율이 비었거나 형식이 틀림 */
export const TREND_GAP_NO_VALUE = '데이터 없음';

/** 추세 점의 빈 칸 사유: 한 계열 규칙(P4-15/P4-17)으로 그리지 않는 보통주 아닌 합계 행 */
export function trendGapNotCommon(stockKindLabel: string): string {
  return `보통주 합계 행 아님 (${stockKindLabel})`;
}

/** '정정으로 대체된 보고 N건은 표시하지 않습니다' */
export function supersededNote(count: number): string {
  return `정정으로 대체된 보고 ${count}건은 표시하지 않습니다`;
}

// ─── 공통 형식 ───────────────────────────────────────────────────────────

/** 표 칸: 값 또는 '—' (스크린리더 문구 포함) */
export type OwnershipCell =
  | { kind: 'value'; text: string; negative?: boolean }
  | { kind: 'empty'; text: '—'; srLabel: string };

export function valueCell(text: string, negative = false): OwnershipCell {
  return negative ? { kind: 'value', text, negative: true } : { kind: 'value', text };
}

export function emptyCell(srLabel: string = OWNERSHIP_EMPTY_SR): OwnershipCell {
  return { kind: 'empty', text: '—', srLabel };
}

/** 문자열(이미 표시 형식) 또는 null → 칸. 빈 문자열도 빈 칸 */
function textCell(text: string | null | undefined, srLabel?: string): OwnershipCell {
  return text === null || text === undefined || text.trim() === ''
    ? emptyCell(srLabel)
    : valueCell(text);
}

function sharesCell(v: string | null): OwnershipCell {
  return textCell(formatShares(v));
}

function signedSharesCell(v: string | null): OwnershipCell {
  const t = formatSignedShares(v);
  return t === null ? emptyCell() : valueCell(t, isNegativeShares(v));
}

function rateCell(v: string | null): OwnershipCell {
  const t = formatRate(v);
  return t === null ? emptyCell() : valueCell(t, isNegativeRate(v));
}

function rateDeltaCell(v: string | null): OwnershipCell {
  const t = formatRateDelta(v);
  return t === null ? emptyCell() : valueCell(t, isNegativeRate(v));
}

function dateCell(v: string | null): OwnershipCell {
  return textCell(formatOwnDate(v));
}

/** 읽기 모델이 정한 출처 공시 (저장된 공시면 내부, 아니면 DART 원문 뷰어) */
export interface OwnershipSourceRefDTO {
  rceptNo: string;
  href: string;
  kind: 'filing' | 'dart';
}

/** 화면 출처 링크. 접근 가능한 이름은 '공시 보기' + sr ': {ariaLabel}' (외부면 '(새 창)' 추가) */
export interface OwnershipSourceLink {
  href: string;
  kind: 'filing' | 'dart';
  /** DART 원문이면 true (새 창, rel="noopener noreferrer") */
  external: boolean;
  rceptNo: string;
  text: typeof OWNERSHIP_SOURCE_LINK_TEXT;
  /** 예: '2025.03.04 대량보유 상황보고' */
  ariaLabel: string;
}

function sourceLink(
  ref: OwnershipSourceRefDTO | null,
  ariaLabel: string,
): OwnershipSourceLink | null {
  if (ref === null) return null;
  return {
    href: ref.href,
    kind: ref.kind,
    external: ref.kind === 'dart',
    rceptNo: ref.rceptNo,
    text: OWNERSHIP_SOURCE_LINK_TEXT,
    ariaLabel,
  };
}

const PERIOD_SOURCE_NAMES: Record<OwnPeriodSource, string> = {
  hyslr: '최대주주 현황',
  hyslr_chg: '최대주주 변동현황',
  stock_tot: '주식의 총수',
};

function periodAriaLabel(source: OwnPeriodSource, bsnsYear: number, stlmDt: string | null): string {
  const date = formatOwnDate(stlmDt);
  const report = `${bsnsYear} 사업보고서 (${PERIOD_SOURCE_NAMES[source]})`;
  return date ? `${date} ${report}` : report;
}

/** 대량보유 보고의 보고서 이름 (링크 접근 가능한 이름용) */
const MAJOR_REPORT_NAME = '대량보유 상황보고';

// ─── 상태 ────────────────────────────────────────────────────────────────

/** 구획 상태: 행 없음 / 모두 no_data / ok 없이 실패 있음 / ok 하나 이상 */
export type OwnershipSectionState = 'not_loaded' | 'no_data' | 'failed' | 'ok';

export function ownershipSectionState(statuses: readonly OwnStatus[]): OwnershipSectionState {
  if (statuses.length === 0) return 'not_loaded';
  if (statuses.includes('ok')) return 'ok';
  if (statuses.includes('failed')) return 'failed';
  return 'no_data';
}

// ─── 최대주주 그룹 지분율 ───────────────────────────────────────────────

/** 주식 종류 비교 키: NFKC → 공백 제거 ('의결권 있는 보통주' → '의결권있는보통주') */
function stockKindCore(stockKnd: string | null | undefined): string | null {
  if (stockKnd === null || stockKnd === undefined) return null;
  return stockKnd.normalize('NFKC').replace(/\s+/g, '');
}

/** 보통주로 보는 라벨 (NFKC·공백 제거 후, ADR-124) */
const COMMON_STOCK_KINDS: ReadonlySet<string> = new Set(['보통주', '보통주식', '의결권있는보통주']);
/** 우선주로 보는 라벨 (NFKC·공백 제거 후, ADR-124) */
const PREFERRED_STOCK_KINDS: ReadonlySet<string> = new Set([
  '우선주',
  '우선주식',
  '의결권없는우선주',
]);

/** 보통주 여부: NFKC → 공백 제거 → '보통주'·'보통주식'·'의결권있는보통주' */
export function isCommonStockKind(stockKnd: string | null | undefined): boolean {
  const k = stockKindCore(stockKnd);
  return k !== null && COMMON_STOCK_KINDS.has(k);
}

/** 우선주 여부: NFKC → 공백 제거 → '우선주'·'우선주식'·'의결권없는우선주' */
export function isPreferredStockKind(stockKnd: string | null | undefined): boolean {
  const k = stockKindCore(stockKnd);
  return k !== null && PREFERRED_STOCK_KINDS.has(k);
}

/** 합계 행 후보 (is_total 인 행만 넘긴다) */
export interface OwnershipTotalCandidate {
  stockKnd: string | null;
  bsisRate: string | null;
  trmendRate: string | null;
}

export type GroupTotalNoPickReason = 'no_total' | 'ambiguous';

export const GROUP_TOTAL_REASON_LABELS: Record<GroupTotalNoPickReason, string> = {
  no_total: '합계 행 없음',
  ambiguous: '합계 행이 여러 개',
};

/** 주식 종류가 비어 있을 때의 라벨 */
export const STOCK_KIND_MISSING_LABEL = '주식 종류 미기재';

export type GroupTotalPick<T extends OwnershipTotalCandidate> =
  | {
      picked: true;
      row: T;
      /** 기말 지분율 (보고된 문자열, null 가능) */
      rate: string | null;
      /** 보고된 주식 종류 (없으면 '주식 종류 미기재') */
      stockKindLabel: string;
      isCommonStock: boolean;
    }
  | { picked: false; rate: null; reason: GroupTotalNoPickReason; reasonLabel: string };

/**
 * 보고된 합계 행 하나를 고른다. 행을 더해 합계를 만들지 않는다 (ADR-121).
 * 1) 보통주 합계 행이 정확히 하나 → 그 행  2) 합계 행이 정확히 하나 → 그 행
 * 3) 합계 행 없음 → no_total, 그 밖 → ambiguous
 */
export function pickGroupTotal<T extends OwnershipTotalCandidate>(
  totalRows: readonly T[],
): GroupTotalPick<T> {
  const common = totalRows.filter((r) => isCommonStockKind(r.stockKnd));
  const row = common.length === 1 ? common[0] : totalRows.length === 1 ? totalRows[0] : undefined;
  if (row === undefined) {
    const reason: GroupTotalNoPickReason = totalRows.length === 0 ? 'no_total' : 'ambiguous';
    return { picked: false, rate: null, reason, reasonLabel: GROUP_TOTAL_REASON_LABELS[reason] };
  }
  const knd = row.stockKnd?.trim() ?? '';
  return {
    picked: true,
    row,
    rate: row.trmendRate,
    stockKindLabel: knd === '' ? STOCK_KIND_MISSING_LABEL : knd,
    isCommonStock: isCommonStockKind(row.stockKnd),
  };
}

// ─── DTO (읽기 모델 출력) ────────────────────────────────────────────────

export interface OwnershipLatestHyslrDTO {
  bsnsYear: number;
  /** 결산 기준일 'YYYY-MM-DD' */
  stlmDt: string | null;
  link: OwnershipSourceRefDTO | null;
  /** 그 보고서의 합계(is_total) 행 */
  totals: OwnershipTotalCandidate[];
}

export interface OwnershipOverviewCompanyDTO {
  corpCode: string;
  corpName: string;
  stockCode: string | null;
  /** 지금 관심 회사인지 (false 면 이전 관심 회사) */
  isWatched: boolean;
  /** 대기·실행 중인 ownership.refresh 작업이 있는지 */
  pending: boolean;
  /** own_source_state 또는 own_period_report 행이 하나라도 있는지 */
  hasAnyData: boolean;
  /** 대량보유(majorstock) 출처 상태. 행이 없으면 null */
  majorstockStatus: OwnStatus | null;
  /** 가장 최근 ok 인 최대주주 현황(사업보고서). 없으면 null */
  latestHyslr: OwnershipLatestHyslrDTO | null;
  /** 정정으로 대체되지 않은 대량보유 보고 중 최근 365일(KST, 오늘 포함) 건수 */
  recentMajorCount: number;
  /** 정정으로 대체되지 않은 대량보유 보고의 가장 최근 접수일 'YYYY-MM-DD' */
  latestMajorDt: string | null;
}

export interface OwnershipOverviewDTO {
  /** 오늘 (KST 'YYYY-MM-DD') */
  asOfDate: string;
  /** 최근 건수 경계: rcept_dt > recentCutoff (= 오늘 − 365일) */
  recentCutoff: string;
  /** 관심 목록 순서 (effective_from, id) */
  active: OwnershipOverviewCompanyDTO[];
  /** 데이터가 있는 이전 관심 회사 (해제 시각 내림차순, 최대 OWNERSHIP_FORMER_LIMIT) */
  former: OwnershipOverviewCompanyDTO[];
}

export interface OwnershipCorpSourceStateDTO {
  source: OwnCorpSource;
  status: OwnStatus;
  fetchedAt: string | null;
}

export interface OwnershipPeriodReportDTO {
  source: OwnPeriodSource;
  bsnsYear: number;
  status: OwnStatus;
  rceptNo: string | null;
  stlmDt: string | null;
  fetchedAt: string | null;
  link: OwnershipSourceRefDTO | null;
}

export interface OwnershipHolderRowDTO {
  bsnsYear: number;
  seq: number;
  nm: string;
  nmKey: string;
  relate: string | null;
  stockKnd: string | null;
  isTotal: boolean;
  bsisCount: string | null;
  bsisRate: string | null;
  trmendCount: string | null;
  trmendRate: string | null;
  rm: string | null;
}

export interface OwnershipChangeRowDTO {
  bsnsYear: number;
  seq: number;
  changeOn: string | null;
  holderName: string | null;
  count: string | null;
  rate: string | null;
  cause: string | null;
  rm: string | null;
}

export interface OwnershipShareTotalRowDTO {
  bsnsYear: number;
  seq: number;
  se: string;
  isuStockTotqy: string | null;
  nowToIsuStockTotqy: string | null;
  nowToDcrsStockTotqy: string | null;
  redc: string | null;
  profitIncnr: string | null;
  rdmstkRepy: string | null;
  etc: string | null;
  istcTotqy: string | null;
  tesstkCo: string | null;
  distbStockCo: string | null;
}

export interface OwnershipMajorRowDTO {
  rceptNo: string;
  rceptDt: string;
  reportTp: string | null;
  repror: string;
  reprorKey: string;
  stkqy: string | null;
  stkqyIrds: string | null;
  stkrt: string | null;
  stkrtIrds: string | null;
  reportResn: string | null;
  link: OwnershipSourceRefDTO;
}

export interface OwnershipMetaRowDTO {
  rceptNo: string;
  rceptDt: string;
  reportNm: string;
  flrNm: string | null;
  isAmendment: boolean;
  link: OwnershipSourceRefDTO;
}

export interface OwnershipMajorStatsDTO {
  /** 정정으로 대체되어 숨긴 대량보유 보고 수 */
  supersededCount: number;
  /** 대량보유 보고(대체 포함 전체)의 가장 이른 접수일. 없으면 null */
  windowStart: string | null;
  /** 최근 365일 건수 (목록 화면과 같은 규칙) */
  recentCount: number;
}

export interface OwnershipCorpDTO {
  corpCode: string;
  corpName: string;
  stockCode: string | null;
  isWatched: boolean;
  /** 관심 목록 이력(해제 포함)이 하나라도 있는지 */
  wasWatched: boolean;
}

export type OwnershipDetailDTO =
  | { kind: 'invalid' }
  | { kind: 'unknown'; corpCode: string }
  | {
      kind: 'found';
      asOfDate: string;
      recentCutoff: string;
      corp: OwnershipCorpDTO;
      pending: boolean;
      sourceStates: OwnershipCorpSourceStateDTO[];
      /** 사업보고서(11011) 머리. source, bsns_year 내림차순 */
      periodReports: OwnershipPeriodReportDTO[];
      /** ok 인 hyslr 연도의 행. bsns_year 내림차순, seq */
      holders: OwnershipHolderRowDTO[];
      /** ok 인 hyslr_chg 연도의 행 */
      changes: OwnershipChangeRowDTO[];
      /** ok 인 stock_tot 연도의 행 */
      shareTotals: OwnershipShareTotalRowDTO[];
      /** 정정으로 대체되지 않은 대량보유 보고 (최신순, 최대 OWNERSHIP_TIMELINE_LIMIT + 1) */
      majors: OwnershipMajorRowDTO[];
      majorStats: OwnershipMajorStatsDTO;
      /** 대량보유 보고에 없는 D001 목록 행 (최신순, 최대 OWNERSHIP_TIMELINE_LIMIT + 1) */
      metas: OwnershipMetaRowDTO[];
    };

// ─── 목록 화면 뷰 ────────────────────────────────────────────────────────

export interface OwnershipViewOptions {
  isAdmin: boolean;
}

export interface OwnershipOverviewRowView {
  key: string;
  corpCode: string;
  corpName: string;
  stockCode: string | null;
  /** '/ownership/{corpCode}' */
  href: string;
  /** 이전 관심 회사 (FormerBadge) */
  isFormer: boolean;
  pending: boolean;
  /** '갱신 중' 또는 null */
  statusLabel: string | null;
  /** false 면 이름 칸 + colSpan 안내 한 칸만 그린다 */
  hasData: boolean;
  /** hasData=false 일 때 안내 */
  emptyMessage: string | null;
  /** 관리자이고 관심 회사일 때만 */
  adminHint: string | null;
  groupRate: OwnershipCell;
  /** 보통주가 아닌(또는 미기재) 합계 행을 썼을 때 주식 종류 라벨 */
  groupRateNote: string | null;
  baseDate: OwnershipCell;
  recentMajorCount: OwnershipCell;
  latestMajorDate: OwnershipCell;
}

export interface OwnershipOverviewView {
  active: OwnershipOverviewRowView[];
  former: OwnershipOverviewRowView[];
  /** 관심 회사와 이전 관심 회사가 모두 없으면 안내 문구 */
  emptyNotice: string | null;
  anyPending: boolean;
  rateBasisNote: string;
}

function groupRateCells(latest: OwnershipLatestHyslrDTO | null): {
  groupRate: OwnershipCell;
  groupRateNote: string | null;
  baseDate: OwnershipCell;
} {
  if (latest === null) {
    return { groupRate: emptyCell(), groupRateNote: null, baseDate: emptyCell() };
  }
  const baseText = formatOwnDate(latest.stlmDt) ?? `${latest.bsnsYear} 사업연도`;
  const pick = pickGroupTotal(latest.totals);
  if (!pick.picked) {
    return {
      groupRate: emptyCell(pick.reasonLabel),
      groupRateNote: null,
      baseDate: valueCell(baseText),
    };
  }
  return {
    groupRate: rateCell(pick.rate),
    groupRateNote: pick.isCommonStock ? null : pick.stockKindLabel,
    baseDate: valueCell(baseText),
  };
}

/** 최근 건수 칸: 대량보유 출처가 ok·no_data 일 때만 숫자 (0 포함) */
function recentCountCell(status: OwnStatus | null, count: number): OwnershipCell {
  return status === 'ok' || status === 'no_data' ? valueCell(`${count}건`) : emptyCell();
}

function overviewRow(
  c: OwnershipOverviewCompanyDTO,
  options: OwnershipViewOptions,
): OwnershipOverviewRowView {
  const rate = groupRateCells(c.latestHyslr);
  return {
    key: c.corpCode,
    corpCode: c.corpCode,
    corpName: c.corpName,
    stockCode: c.stockCode,
    href: `/ownership/${c.corpCode}`,
    isFormer: !c.isWatched,
    pending: c.pending,
    statusLabel: c.pending ? OWNERSHIP_COPY.pendingBadge : null,
    hasData: c.hasAnyData,
    emptyMessage: c.hasAnyData ? null : OWNERSHIP_COPY.noDataRow,
    adminHint:
      !c.hasAnyData && options.isAdmin && c.isWatched ? OWNERSHIP_COPY.noDataAdminHint : null,
    groupRate: rate.groupRate,
    groupRateNote: rate.groupRateNote,
    baseDate: rate.baseDate,
    recentMajorCount: recentCountCell(c.majorstockStatus, c.recentMajorCount),
    latestMajorDate: dateCell(c.latestMajorDt),
  };
}

export function buildOwnershipOverviewView(
  dto: OwnershipOverviewDTO,
  options: OwnershipViewOptions,
): OwnershipOverviewView {
  const active = dto.active.map((c) => overviewRow(c, options));
  const former = dto.former.map((c) => overviewRow(c, options));
  return {
    active,
    former,
    emptyNotice: active.length === 0 && former.length === 0 ? OWNERSHIP_COPY.overviewEmpty : null,
    anyPending: active.some((r) => r.pending) || former.some((r) => r.pending),
    rateBasisNote: RATE_BASIS_NOTE,
  };
}

// ─── 보유자 묶음 (D4-B) ─────────────────────────────────────────────────

/** 접수일·접수번호 내림차순 비교 (ADR-016) */
function compareReceiptDesc(
  a: { rceptDt: string; rceptNo: string },
  b: { rceptDt: string; rceptNo: string },
): number {
  if (a.rceptDt !== b.rceptDt) return a.rceptDt < b.rceptDt ? 1 : -1;
  if (a.rceptNo !== b.rceptNo) return a.rceptNo < b.rceptNo ? 1 : -1;
  return 0;
}

export interface OwnershipHolderGroup<T> {
  key: string;
  /** 서로 다른 원래 이름 (최근 보고 순) */
  names: string[];
  latest: T;
  count: number;
}

/**
 * 대량보유 보고를 보고자 D4 키로 묶는다. 저장된 repror_key 만 쓰고(비어 있으면 holderNameKey 로 다시 계산),
 * 다른 기준으로 합치지 않는다. 묶음 순서는 최근 보고 순
 */
export function groupHolders<
  T extends { repror: string; reprorKey: string; rceptDt: string; rceptNo: string },
>(rows: readonly T[]): OwnershipHolderGroup<T>[] {
  const sorted = [...rows].sort(compareReceiptDesc);
  const groups = new Map<string, OwnershipHolderGroup<T>>();
  for (const r of sorted) {
    const key = r.reprorKey.trim() !== '' ? r.reprorKey : holderNameKey(r.repror);
    const g = groups.get(key);
    if (g === undefined) {
      groups.set(key, { key, names: [r.repror], latest: r, count: 1 });
    } else {
      g.count += 1;
      if (!g.names.includes(r.repror)) g.names.push(r.repror);
    }
  }
  return [...groups.values()];
}

// ─── 상세 화면 뷰 ────────────────────────────────────────────────────────

export interface OwnershipHeaderView {
  corpCode: string;
  corpName: string;
  stockCode: string | null;
  isFormer: boolean;
  /** '마지막 갱신 YYYY-MM-DD HH:mm' (KST). 성공 기록이 없으면 null */
  lastUpdatedLabel: string | null;
  pending: boolean;
  pendingLabel: string | null;
  /** 관리자이고 관심 회사일 때만 true */
  showRefreshButton: boolean;
  formerNote: string | null;
  /** 지분 데이터가 전혀 없을 때 안내 */
  noDataNotice: string | null;
}

export interface OwnershipMajorSummaryRowView {
  key: string;
  bsnsYear: string;
  baseDate: OwnershipCell;
  bsisRate: OwnershipCell;
  trmendRate: OwnershipCell;
  stockKind: OwnershipCell;
  source: OwnershipSourceLink | null;
}

export interface OwnershipHolderRowView {
  key: string;
  name: string;
  isTotal: boolean;
  /** 합계 행이면 '(합계 행)' */
  totalSrLabel: string | null;
  relate: OwnershipCell;
  stockKind: OwnershipCell;
  bsisCount: OwnershipCell;
  bsisRate: OwnershipCell;
  trmendCount: OwnershipCell;
  trmendRate: OwnershipCell;
  rm: OwnershipCell;
}

export interface OwnershipHolderReportView {
  key: string;
  bsnsYear: string;
  /** '{Y} 사업보고서 기준 최대주주 및 특수관계인' */
  caption: string;
  baseDate: OwnershipCell;
  source: OwnershipSourceLink | null;
  rows: OwnershipHolderRowView[];
}

export interface OwnershipChangeRowView {
  key: string;
  changeOn: OwnershipCell;
  holderName: OwnershipCell;
  count: OwnershipCell;
  rate: OwnershipCell;
  cause: OwnershipCell;
  rm: OwnershipCell;
}

export interface OwnershipChangeGroupView {
  key: string;
  bsnsYear: string;
  /** '{Y} 사업보고서' */
  label: string;
  baseDate: OwnershipCell;
  source: OwnershipSourceLink | null;
  rows: OwnershipChangeRowView[];
}

export interface OwnershipChangeSectionView {
  title: string;
  state: OwnershipSectionState;
  emptyMessage: string | null;
  groups: OwnershipChangeGroupView[];
}

export interface OwnershipMajorSectionView {
  title: string;
  state: OwnershipSectionState;
  /** state 가 ok 가 아니면 안내 */
  emptyMessage: string | null;
  rateLabel: string;
  summaryCaption: string;
  summary: OwnershipMajorSummaryRowView[];
  /** 추세 차트 점 (사업연도 오름차순). summary 와 같은 pickGroupTotal 결과로 만든다 (P4-17) */
  trend: OwnershipTrendPoint[];
  reports: OwnershipHolderReportView[];
  changes: OwnershipChangeSectionView;
}

/**
 * 추세 차트의 점 하나 = ok 인 최대주주 현황(사업보고서) 하나 (P4-17).
 * gapReason 이 null 이면 그리는 점이고 rate 는 정확 소수 문자열(numeric::text, 보고된 자릿수 그대로)이다.
 * gapReason 이 있으면 빈 칸(선이 끊김)이고 rate 는 null 이다.
 * rateText 는 언제나 사업연도별 합계 표의 기말 지분율 칸 문자열과 같다 (그 칸이 '—' 이면 null)
 */
export interface OwnershipTrendPoint {
  bsnsYear: number;
  /** 결산 기준일 'YYYY-MM-DD' */
  stlmDt: string | null;
  /** 그리는 값 (정확 소수 문자열). 빈 칸이면 null */
  rate: string | null;
  /** formatRate(합계 행 기말 지분율). 합계 행을 고르지 못했거나 값이 없으면 null */
  rateText: string | null;
  /** 고른 합계 행의 주식 종류 라벨. 고르지 못했으면 null */
  stockKindLabel: string | null;
  isCommonStock: boolean;
  /** '합계 행 없음' | '합계 행이 여러 개' | '데이터 없음' | '보통주 합계 행 아님 ({kind})', 그리는 점이면 null */
  gapReason: string | null;
}

export interface OwnershipHolderGroupView {
  key: string;
  /** 원래 이름들을 ' · ' 로 이은 문자열 */
  names: string;
  /** 이름이 둘 이상이면 '표기 n개' */
  namesSrLabel: string | null;
  latestDate: OwnershipCell;
  shares: OwnershipCell;
  rate: OwnershipCell;
  /** '{n}건' */
  reportCount: string;
  source: OwnershipSourceLink | null;
}

export interface OwnershipTimelineRowView {
  key: string;
  /** figure: 대량보유 보고(수치), meta: D001 목록(수치 없음) */
  kind: 'figure' | 'meta';
  rceptNo: string;
  date: OwnershipCell;
  reporter: OwnershipCell;
  /** 일반/약식, 메타데이터 행은 보고서명 */
  reportKind: OwnershipCell;
  shares: OwnershipCell;
  sharesDelta: OwnershipCell;
  rate: OwnershipCell;
  rateDelta: OwnershipCell;
  reason: OwnershipCell;
  /** 메타데이터 행 라벨 ('2년 이전 보고 (수치 미제공)' 또는 '수치 자료 없음') */
  rowLabel: string | null;
  source: OwnershipSourceLink | null;
}

export interface OwnershipLargeSectionView {
  title: string;
  intro: string;
  /** majorstock·d001_list 출처를 합친 상태 */
  state: OwnershipSectionState;
  /** 대량보유(majorstock) 출처만의 상태 */
  majorstockState: OwnershipSectionState;
  /** 타임라인이 비었을 때 안내 */
  emptyMessage: string | null;
  rateLabel: string;
  /** '최근 1년' 건수 (목록 화면과 같은 규칙) */
  recentCount: OwnershipCell;
  groupsCaption: string;
  groups: OwnershipHolderGroupView[];
  timelineCaption: string;
  timeline: OwnershipTimelineRowView[];
  /** 잘림·정정 대체·출처 상태 안내 */
  notes: string[];
}

export interface OwnershipShareRowView {
  key: string;
  se: string;
  isuStockTotqy: OwnershipCell;
  nowToIsuStockTotqy: OwnershipCell;
  nowToDcrsStockTotqy: OwnershipCell;
  istcTotqy: OwnershipCell;
  tesstkCo: OwnershipCell;
  distbStockCo: OwnershipCell;
}

export interface OwnershipShareGroupView {
  key: string;
  bsnsYear: string;
  /** '{Y} 사업연도' */
  label: string;
  baseDate: OwnershipCell;
  source: OwnershipSourceLink | null;
  rows: OwnershipShareRowView[];
}

export interface OwnershipShareSectionView {
  title: string;
  caption: string;
  state: OwnershipSectionState;
  emptyMessage: string | null;
  groups: OwnershipShareGroupView[];
}

export type OwnershipDetailView =
  | { kind: 'invalid'; message: string }
  | { kind: 'unknown'; message: string }
  | { kind: 'not_watched_no_data'; corpCode: string; corpName: string; message: string }
  | {
      kind: 'ok';
      header: OwnershipHeaderView;
      major: OwnershipMajorSectionView;
      large: OwnershipLargeSectionView;
      shares: OwnershipShareSectionView;
      rateBasisNote: string;
    };

/** 회사가 있는 상세 DTO */
export type OwnershipFoundDTO = Extract<OwnershipDetailDTO, { kind: 'found' }>;
type FoundDTO = OwnershipFoundDTO;

function maxIso(values: readonly (string | null)[]): string | null {
  let out: string | null = null;
  for (const v of values) {
    if (v === null) continue;
    const t = new Date(v).getTime();
    if (Number.isNaN(t)) continue;
    if (out === null || t > new Date(out).getTime()) out = v;
  }
  return out;
}

/** 출처의 ok 인 사업보고서 머리 (사업연도 내림차순). 화면과 CSV 가 같은 규칙을 쓴다 */
export function okPeriodReports(
  dto: FoundDTO,
  source: OwnPeriodSource,
): OwnershipPeriodReportDTO[] {
  return dto.periodReports
    .filter((p) => p.source === source && p.status === 'ok')
    .sort((a, b) => b.bsnsYear - a.bsnsYear);
}

function periodState(dto: FoundDTO, source: OwnPeriodSource): OwnershipSectionState {
  return ownershipSectionState(
    dto.periodReports.filter((p) => p.source === source).map((p) => p.status),
  );
}

function corpState(dto: FoundDTO, sources: readonly OwnCorpSource[]): OwnershipSectionState {
  return ownershipSectionState(
    dto.sourceStates.filter((s) => sources.includes(s.source)).map((s) => s.status),
  );
}

function periodLink(p: OwnershipPeriodReportDTO): OwnershipSourceLink | null {
  return sourceLink(p.link, periodAriaLabel(p.source, p.bsnsYear, p.stlmDt));
}

function buildHeader(dto: FoundDTO, options: OwnershipViewOptions): OwnershipHeaderView {
  const { corp } = dto;
  const hasAnyData = dto.sourceStates.length > 0 || dto.periodReports.length > 0;
  const last = maxIso([
    ...dto.sourceStates.map((s) => s.fetchedAt),
    ...dto.periodReports.map((p) => p.fetchedAt),
  ]);
  const lastText = last === null ? '' : formatKstDateTime(last);
  const isFormer = !corp.isWatched && corp.wasWatched;
  return {
    corpCode: corp.corpCode,
    corpName: corp.corpName,
    stockCode: corp.stockCode,
    isFormer,
    lastUpdatedLabel: lastText === '' ? null : `${OWNERSHIP_COPY.lastUpdatedPrefix} ${lastText}`,
    pending: dto.pending,
    pendingLabel: dto.pending ? OWNERSHIP_COPY.pendingLabel : null,
    showRefreshButton: options.isAdmin && corp.isWatched,
    formerNote: isFormer ? OWNERSHIP_COPY.formerNote : null,
    noDataNotice: hasAnyData ? null : OWNERSHIP_COPY.detailNoData,
  };
}

function sectionMessage(
  state: OwnershipSectionState,
  messages: { notLoaded: string; noData: string; failed: string },
): string | null {
  switch (state) {
    case 'ok':
      return null;
    case 'not_loaded':
      return messages.notLoaded;
    case 'no_data':
      return messages.noData;
    case 'failed':
      return messages.failed;
  }
}

/**
 * 추세 차트 점 (P4-17). 합계 표와 같은 pickGroupTotal 결과를 받아 사업연도 오름차순으로 만든다.
 * 한 계열 규칙: 고른 합계 행이 보통주이거나, 고른 합계 행이 모두 같은 주식 종류일 때만 그린다.
 * 그 밖의 행은 빈 칸(사유 포함)이다. 보고된 기말 값만 쓰고 기초 값으로 점을 만들지 않는다 (ADR-124)
 */
function buildTrendPoints(
  picks: ReadonlyArray<{
    report: OwnershipPeriodReportDTO;
    pick: GroupTotalPick<OwnershipTotalCandidate>;
  }>,
): OwnershipTrendPoint[] {
  const kinds = new Set<string>();
  for (const { pick } of picks) if (pick.picked) kinds.add(pick.stockKindLabel);
  const sameKind = kinds.size === 1;
  return [...picks]
    .sort((a, b) => a.report.bsnsYear - b.report.bsnsYear)
    .map(({ report, pick }) => {
      const base = { bsnsYear: report.bsnsYear, stlmDt: report.stlmDt };
      if (!pick.picked) {
        return {
          ...base,
          rate: null,
          rateText: null,
          stockKindLabel: null,
          isCommonStock: false,
          gapReason: pick.reasonLabel,
        };
      }
      const rateText = formatRate(pick.rate);
      const common = {
        ...base,
        rateText,
        stockKindLabel: pick.stockKindLabel,
        isCommonStock: pick.isCommonStock,
      };
      if (rateText === null) return { ...common, rate: null, gapReason: TREND_GAP_NO_VALUE };
      if (!pick.isCommonStock && !sameKind) {
        return { ...common, rate: null, gapReason: trendGapNotCommon(pick.stockKindLabel) };
      }
      return { ...common, rate: pick.rate, gapReason: null };
    });
}

/** 추세 점의 설명 문구 (차트 desc 한 항목): '2025 52.00%' 또는 '2023 데이터 없음 (합계 행이 여러 개)' */
export function ownershipTrendPointText(p: OwnershipTrendPoint): string {
  if (p.gapReason === null && p.rateText !== null) return `${p.bsnsYear} ${p.rateText}`;
  const reason = p.gapReason ?? TREND_GAP_NO_VALUE;
  return reason === OWNERSHIP_TREND_COPY.gapText
    ? `${p.bsnsYear} ${OWNERSHIP_TREND_COPY.gapText}`
    : `${p.bsnsYear} ${OWNERSHIP_TREND_COPY.gapText} (${reason})`;
}

function buildMajorSection(dto: FoundDTO): OwnershipMajorSectionView {
  const state = periodState(dto, 'hyslr');
  const reportsOk = okPeriodReports(dto, 'hyslr');
  const summary: OwnershipMajorSummaryRowView[] = [];
  const reports: OwnershipHolderReportView[] = [];
  const picks: Array<{
    report: OwnershipPeriodReportDTO;
    pick: GroupTotalPick<OwnershipTotalCandidate>;
  }> = [];
  for (const p of reportsOk) {
    const rows = dto.holders.filter((h) => h.bsnsYear === p.bsnsYear);
    const pick = pickGroupTotal(
      rows
        .filter((h) => h.isTotal)
        .map((h) => ({ stockKnd: h.stockKnd, bsisRate: h.bsisRate, trmendRate: h.trmendRate })),
    );
    picks.push({ report: p, pick });
    const link = periodLink(p);
    const year = String(p.bsnsYear);
    summary.push({
      key: `hyslr-${year}`,
      bsnsYear: year,
      baseDate: dateCell(p.stlmDt),
      bsisRate: pick.picked ? rateCell(pick.row.bsisRate) : emptyCell(pick.reasonLabel),
      trmendRate: pick.picked ? rateCell(pick.row.trmendRate) : emptyCell(pick.reasonLabel),
      stockKind: pick.picked ? valueCell(pick.stockKindLabel) : emptyCell(pick.reasonLabel),
      source: link,
    });
    reports.push({
      key: `holders-${year}`,
      bsnsYear: year,
      caption: `${year} 사업보고서 기준 최대주주 및 특수관계인`,
      baseDate: dateCell(p.stlmDt),
      source: link,
      rows: rows.map((h) => ({
        key: `${year}-${h.seq}`,
        name: h.nm,
        isTotal: h.isTotal,
        totalSrLabel: h.isTotal ? OWNERSHIP_COPY.totalRowSr : null,
        relate: textCell(h.relate),
        stockKind: textCell(h.stockKnd),
        bsisCount: sharesCell(h.bsisCount),
        bsisRate: rateCell(h.bsisRate),
        trmendCount: sharesCell(h.trmendCount),
        trmendRate: rateCell(h.trmendRate),
        rm: textCell(h.rm),
      })),
    });
  }

  const changeState = periodState(dto, 'hyslr_chg');
  const changeGroups: OwnershipChangeGroupView[] = okPeriodReports(dto, 'hyslr_chg').map((p) => {
    const year = String(p.bsnsYear);
    return {
      key: `changes-${year}`,
      bsnsYear: year,
      label: `${year} 사업보고서`,
      baseDate: dateCell(p.stlmDt),
      source: periodLink(p),
      rows: dto.changes
        .filter((c) => c.bsnsYear === p.bsnsYear)
        .map((c) => ({
          key: `${year}-${c.seq}`,
          changeOn: dateCell(c.changeOn),
          holderName: textCell(c.holderName),
          count: sharesCell(c.count),
          rate: rateCell(c.rate),
          cause: textCell(c.cause),
          rm: textCell(c.rm),
        })),
    };
  });

  return {
    title: OWNERSHIP_COPY.majorTitle,
    state,
    emptyMessage: sectionMessage(state, {
      notLoaded: OWNERSHIP_COPY.majorNotLoaded,
      noData: OWNERSHIP_COPY.majorNoData,
      failed: OWNERSHIP_COPY.majorFailed,
    }),
    rateLabel: RATE_LABEL_MAJOR,
    summaryCaption: OWNERSHIP_COPY.majorSummaryCaption,
    summary,
    trend: buildTrendPoints(picks),
    reports,
    changes: {
      title: OWNERSHIP_COPY.changeTitle,
      state: changeState,
      emptyMessage: sectionMessage(changeState, {
        notLoaded: OWNERSHIP_COPY.changeNotLoaded,
        noData: OWNERSHIP_COPY.changeNoData,
        failed: OWNERSHIP_COPY.changeFailed,
      }),
      groups: changeGroups,
    },
  };
}

function majorLink(m: OwnershipMajorRowDTO): OwnershipSourceLink | null {
  const date = formatOwnDate(m.rceptDt) ?? m.rceptDt;
  return sourceLink(m.link, `${date} ${MAJOR_REPORT_NAME}`);
}

function figureRow(m: OwnershipMajorRowDTO): OwnershipTimelineRowView {
  return {
    key: `major-${m.rceptNo}`,
    kind: 'figure',
    rceptNo: m.rceptNo,
    date: dateCell(m.rceptDt),
    reporter: textCell(m.repror),
    reportKind: textCell(m.reportTp),
    shares: sharesCell(m.stkqy),
    sharesDelta: signedSharesCell(m.stkqyIrds),
    rate: rateCell(m.stkrt),
    rateDelta: rateDeltaCell(m.stkrtIrds),
    reason: textCell(m.reportResn),
    rowLabel: null,
    source: majorLink(m),
  };
}

/**
 * 목록(D001) 행의 라벨: 대량보유 보고 창(가장 이른 접수일)보다 이전이면 '2년 이전 보고 (수치 미제공)',
 * 아니면 '수치 자료 없음'. 화면과 CSV 가 같은 규칙을 쓴다
 */
export function ownershipMetaRowLabel(m: OwnershipMetaRowDTO, windowStart: string | null): string {
  const old = windowStart !== null && m.rceptDt < windowStart;
  return old ? OWNERSHIP_COPY.metaOldLabel : OWNERSHIP_COPY.metaNoFigureLabel;
}

/** 5% 대량보유 타임라인 항목: 수치 행(major) 또는 목록 행(meta) */
export type OwnershipTimelineEntry =
  | { rceptDt: string; rceptNo: string; major: OwnershipMajorRowDTO }
  | { rceptDt: string; rceptNo: string; meta: OwnershipMetaRowDTO };

/**
 * 타임라인 항목: 수치 행과 목록 행을 접수일·접수번호 내림차순으로 합치고 OWNERSHIP_TIMELINE_LIMIT 건에서 자른다.
 * truncated 는 자르기 전 항목이 한도를 넘었는지. 화면과 CSV 가 같은 규칙을 쓴다
 */
export function ownershipTimelineEntries(dto: FoundDTO): {
  entries: OwnershipTimelineEntry[];
  truncated: boolean;
} {
  const all: OwnershipTimelineEntry[] = [
    ...dto.majors.map((m) => ({ rceptDt: m.rceptDt, rceptNo: m.rceptNo, major: m })),
    ...dto.metas.map((m) => ({ rceptDt: m.rceptDt, rceptNo: m.rceptNo, meta: m })),
  ].sort(compareReceiptDesc);
  return {
    entries: all.slice(0, OWNERSHIP_TIMELINE_LIMIT),
    truncated: all.length > OWNERSHIP_TIMELINE_LIMIT,
  };
}

function metaRow(m: OwnershipMetaRowDTO, windowStart: string | null): OwnershipTimelineRowView {
  const date = formatOwnDate(m.rceptDt) ?? m.rceptDt;
  return {
    key: `meta-${m.rceptNo}`,
    kind: 'meta',
    rceptNo: m.rceptNo,
    date: dateCell(m.rceptDt),
    reporter: textCell(m.flrNm),
    reportKind: textCell(m.reportNm),
    shares: emptyCell(OWNERSHIP_NO_FIGURE_SR),
    sharesDelta: emptyCell(OWNERSHIP_NO_FIGURE_SR),
    rate: emptyCell(OWNERSHIP_NO_FIGURE_SR),
    rateDelta: emptyCell(OWNERSHIP_NO_FIGURE_SR),
    reason: emptyCell(OWNERSHIP_NO_FIGURE_SR),
    rowLabel: ownershipMetaRowLabel(m, windowStart),
    source: sourceLink(m.link, `${date} ${m.reportNm}`),
  };
}

function buildLargeSection(dto: FoundDTO): OwnershipLargeSectionView {
  const majorstockState = corpState(dto, ['majorstock']);
  const state = corpState(dto, ['majorstock', 'd001_list']);
  const limit = OWNERSHIP_TIMELINE_LIMIT;

  // 수치 행과 목록 행을 접수일·접수번호 내림차순으로 합치고 자른다
  const { entries, truncated } = ownershipTimelineEntries(dto);
  const windowStart = dto.majorStats.windowStart;
  const timeline = entries.map((e) =>
    'major' in e ? figureRow(e.major) : metaRow(e.meta, windowStart),
  );

  // 보유자 묶음은 읽은 수치 행(최대 limit 건)으로 만든다
  const groupSource = dto.majors.slice(0, limit);
  const groups: OwnershipHolderGroupView[] = groupHolders(groupSource).map((g) => ({
    key: `group-${g.key}`,
    names: g.names.join(' · '),
    namesSrLabel: g.names.length > 1 ? `표기 ${g.names.length}개` : null,
    latestDate: dateCell(g.latest.rceptDt),
    shares: sharesCell(g.latest.stkqy),
    rate: rateCell(g.latest.stkrt),
    reportCount: `${g.count}건`,
    source: majorLink(g.latest),
  }));

  const notes: string[] = [];
  if (timeline.length > 0 && majorstockState !== 'ok') {
    const m = sectionMessage(majorstockState, {
      notLoaded: OWNERSHIP_COPY.largeNotLoaded,
      noData: OWNERSHIP_COPY.largeNoData,
      failed: OWNERSHIP_COPY.largeFailed,
    });
    if (m !== null) notes.push(m);
  }
  if (truncated) notes.push(OWNERSHIP_COPY.timelineTruncated);
  if (dto.majors.length > limit) notes.push(OWNERSHIP_COPY.groupsPartial);
  if (dto.majorStats.supersededCount > 0) {
    notes.push(supersededNote(dto.majorStats.supersededCount));
  }

  let emptyMessage: string | null = null;
  if (timeline.length === 0) {
    emptyMessage =
      majorstockState === 'ok'
        ? OWNERSHIP_COPY.largeNoData
        : sectionMessage(majorstockState, {
            notLoaded: OWNERSHIP_COPY.largeNotLoaded,
            noData: OWNERSHIP_COPY.largeNoData,
            failed: OWNERSHIP_COPY.largeFailed,
          });
  }

  const majorStatus = dto.sourceStates.find((s) => s.source === 'majorstock')?.status ?? null;
  return {
    title: OWNERSHIP_COPY.largeTitle,
    intro: OWNERSHIP_COPY.largeIntro,
    state,
    majorstockState,
    emptyMessage,
    rateLabel: RATE_LABEL_LARGE,
    recentCount: recentCountCell(majorStatus, dto.majorStats.recentCount),
    groupsCaption: OWNERSHIP_COPY.largeGroupsCaption,
    groups,
    timelineCaption: OWNERSHIP_COPY.largeTimelineCaption,
    timeline,
    notes,
  };
}

function buildShareSection(dto: FoundDTO): OwnershipShareSectionView {
  const state = periodState(dto, 'stock_tot');
  const groups: OwnershipShareGroupView[] = okPeriodReports(dto, 'stock_tot').map((p) => {
    const year = String(p.bsnsYear);
    return {
      key: `shares-${year}`,
      bsnsYear: year,
      label: `${year} 사업연도`,
      baseDate: dateCell(p.stlmDt),
      source: periodLink(p),
      rows: dto.shareTotals
        .filter((s) => s.bsnsYear === p.bsnsYear)
        .map((s) => ({
          key: `${year}-${s.seq}`,
          se: s.se,
          isuStockTotqy: sharesCell(s.isuStockTotqy),
          nowToIsuStockTotqy: sharesCell(s.nowToIsuStockTotqy),
          nowToDcrsStockTotqy: sharesCell(s.nowToDcrsStockTotqy),
          istcTotqy: sharesCell(s.istcTotqy),
          tesstkCo: sharesCell(s.tesstkCo),
          distbStockCo: sharesCell(s.distbStockCo),
        })),
    };
  });
  return {
    title: OWNERSHIP_COPY.shareTitle,
    caption: OWNERSHIP_COPY.shareCaption,
    state,
    emptyMessage:
      state === 'ok'
        ? null
        : state === 'failed'
          ? OWNERSHIP_COPY.shareFailed
          : OWNERSHIP_COPY.shareEmpty,
    groups,
  };
}

export function buildOwnershipDetailView(
  dto: OwnershipDetailDTO,
  options: OwnershipViewOptions,
): OwnershipDetailView {
  if (dto.kind === 'invalid') return { kind: 'invalid', message: OWNERSHIP_COPY.invalidCorpCode };
  if (dto.kind === 'unknown') return { kind: 'unknown', message: OWNERSHIP_COPY.unknownCorp };
  const hasAnyData = dto.sourceStates.length > 0 || dto.periodReports.length > 0;
  if (!dto.corp.isWatched && !hasAnyData) {
    return {
      kind: 'not_watched_no_data',
      corpCode: dto.corp.corpCode,
      corpName: dto.corp.corpName,
      message: OWNERSHIP_COPY.notWatchedNoData,
    };
  }
  return {
    kind: 'ok',
    header: buildHeader(dto, options),
    major: buildMajorSection(dto),
    large: buildLargeSection(dto),
    shares: buildShareSection(dto),
    rateBasisNote: RATE_BASIS_NOTE,
  };
}

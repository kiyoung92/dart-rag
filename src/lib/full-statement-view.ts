// 전체 재무제표 비교 뷰 모델 (브라우저·서버 공용, isomorphic, 순수 함수, P3-M3).
// - 입력: 읽기 모델(getFullStatements)의 스냅숏 메타데이터·저장 행(금액은 원 단위 정확 정수 문자열)과 URL 쿼리
// - 출력: 화면에 그대로 그릴 수 있는 뷰 모델(문자열·불리언·null 만). bigint 는 RSC 경계를 넘지 않는다
// - 금액 계산·표시는 BigInt 로만 한다 (compare-format.ts, Number 변환 금지)
//
// 결정 사항 (사용자 승인 U7–U11, P3-16)
//   탭: bs = 재무상태표(BS), pl = 손익계산서(IS) 다음 포괄손익계산서(CIS) 를 합친 것, cf = 현금흐름표(CF). 자본변동표는 표시하지 않는다
//   기준(연도 1개): auto = 연결(CFS) 스냅숏이 ok 면 연결, 아니면 별도(OFS). cfs/ofs = 그 기준만 (없으면 상태 안내)
//   정렬 규칙:
//     1. 회사·탭마다 저장 순서(응답 순서)대로 행을 본다. 'ifrs-full_' 또는 'dart_' 로 시작하는 계정 ID 가 표준이다.
//        탭 안에서 표준 ID 의 첫 행이 그 회사의 정렬 기준(앵커)이다. 같은 ID 의 두 번째 이후 행(예: IS·CIS 의
//        ifrs-full_ProfitLoss)과 비표준 행은 정렬하지 않은 행으로 회사별로 따로 보여 준다 (값을 숨기지 않는다).
//     2. 정렬 본문: A 의 앵커를 A 순서대로 놓고 같은 ID 의 B 행을 옆에 붙인다 (없으면 '—' 데이터 없음).
//        B 에만 있는 앵커는 B 순서에서 바로 앞의 (이미 놓인) B 앵커 다음 자리에 넣는다. 앞에 없으면 맨 위에 넣는다.
//        결정적이며 두 회사의 상대 순서를 모두 지킨다.
//     3. 정렬하지 않은 본문: "{A} — 표준 계정 코드 없음"(A 순서, B 칸은 '—' 비교 대상 아님), 그다음 B 의 본문.
//     4. 행 이름은 A 의 계정명 (A 에 없으면 B). 정렬된 행에서 B 의 계정명이 다르면 둘째 줄 "({B 회사명}: {B 계정명})".
//   차이 열·비율 없음 (U11). 회사마다 자기 통화로 표시하고 두 회사의 통화가 다르면 안내한다.
//   기본 연도: 창(최근 연도부터) 중 선택한 회사 하나라도 그 기준의 ok 스냅숏이 있는 가장 최근 연도, 없으면 창의 최신 연도.
//   회사 선택·바꾸기·지우기 (#108, D1-a): 단위·기준·탭은 항상 유지한다. 연도는 URL 이 명시한 연도가 창 안에 있을 때만
//     유지하고, 아니면 넣지 않아 새 회사 조합의 기본 연도를 다시 고른다. 탭·연도 링크는 표시 연도를 URL 에 쓰므로
//     한 번 누른 뒤에는 연도가 유지된다.
//
// 서버 모듈을 import 하지 않는다.

import { formatAmountBig, formatPeriodEnd, parseAmount, unitLabel } from './compare-format';
import {
  COMPARE_BASIS_LABELS,
  COMPARE_FS_DIV_LABELS,
  COMPARE_SLOT_LABELS,
  COMPARE_UNIT_LABELS,
  type CompareFsDiv,
  type CompareSlotView,
  type CompareSourceLink,
} from './compare-metrics';
import {
  compareHref,
  type CompareBasis,
  type CompareQueryProblem,
  type CompareSelectionTarget,
  type CompareSlot,
  type CompareUnit,
} from './compare-query';
import {
  FULL_SJ_GROUP_DIVS,
  FULL_SJ_GROUP_LABELS,
  FULL_SJ_GROUPS,
  finFullErrorLabel,
  isStandardAccountId,
  type FinFullStatus,
  type FinFullStoredRow,
  type FullSjGroup,
} from './fin-full';
import {
  fullStatementsHref,
  fullStatementsSelectionTarget,
  type FullStatementQueryShape,
} from './full-statement-query';
import { formatKstDateTime } from './kst-format';

// ---------------------------------------------------------------------------
// 읽기 모델 DTO (src/server/contracts.ts 가 다시 내보낸다)
// ---------------------------------------------------------------------------

export interface FullStatementCompanyDTO {
  corpCode: string;
  corpName: string;
  stockCode: string | null;
  /** 현재 관심 회사인지 (자동 조회 대상) */
  isWatched: boolean;
  /** 이 회사의 fin.fetch_full 작업이 대기·실행 중인지 (공개) */
  pending: boolean;
}

/** 회사·사업연도·기준별 스냅숏 메타데이터 (행 제외) */
export interface FullStatementSnapshotDTO {
  corpCode: string;
  bsnsYear: number;
  fsDiv: CompareFsDiv;
  status: FinFullStatus;
  rceptNo: string | null;
  currency: string | null;
  /** 마지막 성공 시각 (ISO). 없으면 null */
  fetchedAt: string | null;
  rowCount: number;
  /**
   * 저장하지 않은 금액·행 수 (fin_full_statement.rejected_count, 공개). 소수 금액(외화 주당이익 등)은 정수로 저장할 수
   * 없어 null('—')로 두고 여기에 센다 (H7, P3-M4)
   */
  rejectedCount: number;
  /** 'YYYY-MM-DD' 결산일 (주요계정 fin_key_account 기준). 모르면 null */
  periodEnd: string | null;
  /** 저장된 공시면 '/filings/{rceptNo}', 아니면 DART 원문 뷰어 URL. rcept_no 가 없으면 null */
  sourceHref: string | null;
  sourceKind: 'filing' | 'dart' | null;
  /** 관리자 전용 (방문자는 항상 null, ADR-047) */
  errorClass: string | null;
  dartStatus: string | null;
  consecutiveFailures: number | null;
}

/** 선택한 연도의 저장 행 (기준별) */
export interface FullStatementRowsDTO {
  corpCode: string;
  bsnsYear: number;
  fsDiv: CompareFsDiv;
  rows: FinFullStoredRow[];
  /** 형식이 틀려 버린 저장 행 수 */
  invalidRows: number;
}

export interface FullStatementDataDTO {
  /** 표시 창의 사업연도 (최신 순) */
  years: number[];
  /** 행을 읽은 사업연도 (resolveFullStatementYear 결과). 창이 비어 있으면 null */
  year: number | null;
  /** 관리자 전용 진단(오류 분류)이 들어 있는지 */
  adminDetails: boolean;
  /** 쿼리의 유효한 a/b 중 corp 에 있는 회사 */
  companies: FullStatementCompanyDTO[];
  /** companies × years × {CFS, OFS} 중 저장된 스냅숏 */
  snapshots: FullStatementSnapshotDTO[];
  /** year 의 저장 행 (회사 × 기준, ok 스냅숏만) */
  statements: FullStatementRowsDTO[];
}

// ---------------------------------------------------------------------------
// 뷰 모델
// ---------------------------------------------------------------------------

export type FullStatementColumnState = 'ok' | 'none' | 'no_data' | 'failed' | 'other_basis_only';

export type FullStatementCell =
  | {
      kind: 'value';
      /** 표시 문자열 (예: '3,336,059.4') */
      text: string;
      negative: boolean;
    }
  | {
      kind: 'empty';
      /** 항상 '—' (aria-hidden 으로 그리고 srLabel 을 sr-only 로 붙인다) */
      text: '—';
      /** '데이터 없음' | '비교 대상 아님' */
      srLabel: string;
    };

export interface FullStatementColumnView {
  /** React key (예: 'a-00126380') */
  key: string;
  slot: CompareSlot;
  corpCode: string;
  corpName: string;
  /** 예: '2025년 사업연도' */
  yearLabel: string;
  state: FullStatementColumnState;
  /** 조회 작업이 대기·실행 중인지 */
  pending: boolean;
  /** 대기 중이면 '전체 재무제표를 불러오는 중입니다', 아니면 null */
  pendingLabel: string | null;
  /** ok 가 아니면 상태 안내, ok 면 null */
  stateMessage: string | null;
  /** 보조 안내 (관심 회사 '관심 회사는 자동으로 불러옵니다', 아니면 '관심 회사로 추가하면 자동으로 불러옵니다'). 없으면 null */
  hint: string | null;
  /** 관리자 전용 오류 라벨 (방문자는 항상 null) */
  adminErrorLabel: string | null;
  /** 이 열에 쓴 기준 (ok 일 때만) */
  fsDiv: CompareFsDiv | null;
  /** '연결' | '별도' | null */
  basisLabel: string | null;
  currency: string | null;
  /** 원화가 아니면 통화 코드 배지 (예: 'USD') */
  currencyBadge: string | null;
  /** 이 열 금액의 단위 이름 (예: '억원', '억 USD') */
  unitLabel: string;
  /** '결산일 YYYY.MM.DD' 또는 '결산일 정보 없음' (ok 일 때만, 아니면 null) */
  periodEndLabel: string | null;
  /** 결산일이 12월 31일이 아니면 true */
  nonDecember: boolean;
  /** '마지막 조회 YYYY-MM-DD HH:mm (KST)' 형식의 라벨. 조회한 적이 없으면 null */
  fetchedAtLabel: string | null;
  /** 출처 공시 링크 (ok 일 때만) */
  source: CompareSourceLink | null;
  isWatched: boolean;
}

export interface FullStatementRowView {
  key: string;
  /** 계정명 (A 우선) */
  label: string;
  /** 정렬된 행에서 B 의 계정명이 다르면 '({B 회사명}: {B 계정명})', 아니면 null */
  secondaryLabel: string | null;
  /** 원문 계정 ID (화면 표시용 아님, 테스트·디버그용) */
  accountId: string;
  /** columns 와 같은 순서·길이 */
  cells: FullStatementCell[];
}

export interface FullStatementBodyView {
  key: string;
  kind: 'aligned' | 'unaligned';
  /** 본문 머리행 (<th scope="rowgroup">). 정렬 본문은 null */
  label: string | null;
  /** 정렬하지 않은 본문의 회사 슬롯 */
  slot: CompareSlot | null;
  rows: FullStatementRowView[];
}

export type FullStatementNoticeCode =
  | 'invalid_format'
  | 'same_company'
  | 'unknown_company'
  | 'intro'
  | 'select_second'
  | 'currency_mismatch'
  | 'basis_mixed'
  | 'non_krw'
  | 'fraction_rejected'
  | 'invalid_rows';

export interface FullStatementNotice {
  code: FullStatementNoticeCode;
  level: 'info' | 'warning' | 'error';
  field: CompareSlot | null;
  message: string;
}

export interface FullStatementYearLink {
  year: number;
  label: string;
  href: string;
  current: boolean;
}

export interface FullStatementTabLink {
  sj: FullSjGroup;
  label: string;
  href: string;
  current: boolean;
}

export interface FullStatementView {
  /** 연도가 확정된 쿼리 (year = 표시 연도) */
  query: FullStatementQueryShape;
  year: number | null;
  /** 관리자 전용 진단이 들어 있는지 */
  adminDetails: boolean;
  unitLabel: string;
  basisLabel: string;
  /** 파서 문제 + 읽기 후 문제 (unknown_company) */
  problems: CompareQueryProblem[];
  notices: FullStatementNotice[];
  /** 현재 선택 (corp 에 있는 회사만) */
  slots: { a: CompareSlotView | null; b: CompareSlotView | null };
  /** 회사 선택기 대상 (#108). 회사를 바꿔도 sj·unit·basis 와 URL 이 명시한 창 안 연도를 유지한다 */
  selection: CompareSelectionTarget;
  /** 'A·B 바꾸기'(두 회사 모두 있을 때만)·슬롯별 '지우기' 링크 (선택기와 같은 상태 유지 규칙) */
  links: { swap: string | null; clearA: string | null; clearB: string | null };
  years: FullStatementYearLink[];
  tabs: FullStatementTabLink[];
  /** 선택한 회사 열 (A, B 순서) */
  columns: FullStatementColumnView[];
  /** 표를 그릴지 (ok 열이 1개 이상) */
  showTable: boolean;
  /** 표 캡션 (예: '삼성전자 대 LG화학 2025년 재무상태표 (단위: 억원)') */
  caption: string;
  bodies: FullStatementBodyView[];
  /** 대기 중인 회사가 있으면 true (화면이 주기적으로 새로 고친다) */
  pending: boolean;
  /** /compare 로 돌아가는 링크 (같은 a, b, unit, basis) */
  compareHref: string;
  /** '출처: 금융감독원 DART' */
  sourceNote: string;
}

export const FULL_STATEMENT_SOURCE_NOTE = '출처: 금융감독원 DART';
export const FULL_STATEMENT_PENDING_LABEL = '전체 재무제표를 불러오는 중입니다';
export const FULL_STATEMENT_STATE_MESSAGES: Record<
  Exclude<FullStatementColumnState, 'ok' | 'other_basis_only'>,
  string
> = {
  none: '전체 재무제표를 아직 불러오지 않았습니다',
  no_data: 'DART에 이 연도의 전체 재무제표가 없습니다',
  failed: '불러오지 못했습니다',
};
/** 아직 불러오지 않은 열의 보조 안내: 관심 회사면 자동 조회, 아니면 관심 회사 추가 권유 */
export const FULL_STATEMENT_WATCH_HINT = '관심 회사는 자동으로 불러옵니다';
export const FULL_STATEMENT_UNWATCHED_HINT = '관심 회사로 추가하면 자동으로 불러옵니다';
export const FULL_STATEMENT_CURRENCY_MISMATCH_MESSAGE =
  '통화가 달라 값을 그대로 비교할 수 없습니다';
/**
 * 원화가 아닌 열의 rejected_count 가 0 보다 클 때 (H7). 뒤에 ' (통화).' 를 붙인다.
 * rejected_count 는 해석하지 못한 금액(소수·범위 초과)과 버린 행을 함께 세므로 두 경우를 모두 말한다
 */
export const FULL_STATEMENT_FRACTION_REJECTED_MESSAGE =
  "저장하지 않은 금액·행이 있습니다(예: 소수 단위 주당이익). 해당 값은 표에 없거나 '—'로 표시됩니다";

const MISSING_CELL: FullStatementCell = { kind: 'empty', text: '—', srLabel: '데이터 없음' };
const NOT_COMPARED_CELL: FullStatementCell = {
  kind: 'empty',
  text: '—',
  srLabel: '비교 대상 아님',
};

// ---------------------------------------------------------------------------
// 기준·연도
// ---------------------------------------------------------------------------

const snapKey = (corpCode: string, year: number, fsDiv: CompareFsDiv) =>
  `${corpCode}|${year}|${fsDiv}`;

function indexSnapshots(
  snapshots: readonly FullStatementSnapshotDTO[],
): Map<string, FullStatementSnapshotDTO> {
  const map = new Map<string, FullStatementSnapshotDTO>();
  for (const s of snapshots) map.set(snapKey(s.corpCode, s.bsnsYear, s.fsDiv), s);
  return map;
}

const isOk = (s: FullStatementSnapshotDTO | undefined): s is FullStatementSnapshotDTO =>
  s !== undefined && s.status === 'ok' && s.rowCount > 0;

/** 회사·연도의 표시 기준. ok 스냅숏이 없으면 null */
export function resolveFullFsDiv(
  snapshots: ReadonlyMap<string, FullStatementSnapshotDTO>,
  corpCode: string,
  year: number,
  basis: CompareBasis,
): CompareFsDiv | null {
  const ok = (fs: CompareFsDiv) => isOk(snapshots.get(snapKey(corpCode, year, fs)));
  if (basis === 'cfs') return ok('CFS') ? 'CFS' : null;
  if (basis === 'ofs') return ok('OFS') ? 'OFS' : null;
  if (ok('CFS')) return 'CFS';
  if (ok('OFS')) return 'OFS';
  return null;
}

/**
 * 표시 연도. 요청 연도가 창 안이면 그 연도, 아니면 창에서 선택한 회사 하나라도 그 기준의 ok 스냅숏이 있는
 * 가장 최근 연도, 그것도 없으면 창의 최신 연도. 창이 비어 있으면 null (읽기 모델도 이 함수를 쓴다)
 */
export function resolveFullStatementYear(
  years: readonly number[],
  snapshots: readonly FullStatementSnapshotDTO[],
  corpCodes: readonly string[],
  requested: number | null,
  basis: CompareBasis,
): number | null {
  const sorted = [...years].sort((x, y) => y - x);
  if (requested !== null && sorted.includes(requested)) return requested;
  const index = indexSnapshots(snapshots);
  for (const year of sorted) {
    if (corpCodes.some((c) => resolveFullFsDiv(index, c, year, basis) !== null)) return year;
  }
  return sorted[0] ?? null;
}

/** ok 가 아닌 열의 상태 */
function columnState(
  snapshots: ReadonlyMap<string, FullStatementSnapshotDTO>,
  corpCode: string,
  year: number,
  basis: CompareBasis,
): { state: Exclude<FullStatementColumnState, 'ok'>; failed: FullStatementSnapshotDTO | null } {
  const cfs = snapshots.get(snapKey(corpCode, year, 'CFS'));
  const ofs = snapshots.get(snapKey(corpCode, year, 'OFS'));
  if (basis !== 'auto') {
    const own = basis === 'cfs' ? cfs : ofs;
    const other = basis === 'cfs' ? ofs : cfs;
    if (own?.status === 'failed') return { state: 'failed', failed: own };
    if (isOk(other)) return { state: 'other_basis_only', failed: null };
    if (own === undefined) return { state: 'none', failed: null };
    return { state: 'no_data', failed: null };
  }
  const failed = [cfs, ofs].find((s) => s?.status === 'failed') ?? null;
  if (failed) return { state: 'failed', failed };
  if (cfs === undefined || ofs === undefined) return { state: 'none', failed: null };
  return { state: 'no_data', failed: null };
}

// ---------------------------------------------------------------------------
// 정렬
// ---------------------------------------------------------------------------

interface CompanyRows {
  /** 표준 ID → 첫 행 */
  anchors: Map<string, FinFullStoredRow>;
  /** 앵커 순서 */
  anchorOrder: string[];
  /** 정렬하지 않은 행 (비표준 + 표준 ID 의 두 번째 이후), 저장 순서 */
  unaligned: FinFullStoredRow[];
}

function splitRows(rows: readonly FinFullStoredRow[], sj: FullSjGroup): CompanyRows {
  const anchors = new Map<string, FinFullStoredRow>();
  const anchorOrder: string[] = [];
  const unaligned: FinFullStoredRow[] = [];
  for (const div of FULL_SJ_GROUP_DIVS[sj]) {
    for (const row of rows) {
      if (row.sj !== div) continue;
      if (isStandardAccountId(row.id) && !anchors.has(row.id)) {
        anchors.set(row.id, row);
        anchorOrder.push(row.id);
      } else {
        unaligned.push(row);
      }
    }
  }
  return { anchors, anchorOrder, unaligned };
}

/** A 앵커 순서에 B 에만 있는 앵커를 끼워 넣는다 (규칙 2) */
export function mergeAnchorOrder(aOrder: readonly string[], bOrder: readonly string[]): string[] {
  const merged = [...aOrder];
  const position = new Map<string, number>();
  const reindex = () => {
    position.clear();
    merged.forEach((id, i) => position.set(id, i));
  };
  reindex();
  let last = -1;
  for (const id of bOrder) {
    const at = position.get(id);
    if (at !== undefined) {
      last = at;
      continue;
    }
    merged.splice(last + 1, 0, id);
    last += 1;
    reindex();
  }
  return merged;
}

function valueCell(row: FinFullStoredRow | undefined, unit: CompareUnit): FullStatementCell {
  if (!row) return MISSING_CELL;
  const v = parseAmount(row.amt);
  if (v === null) return MISSING_CELL;
  const formatted = formatAmountBig(v, unit);
  // 스냅숏 통화와 다른 행은 통화 코드를 붙인다 (환산 없음)
  const text = row.cur ? `${formatted} ${row.cur}` : formatted;
  return { kind: 'value', text, negative: formatted.startsWith('-') };
}

// ---------------------------------------------------------------------------
// 공개 함수
// ---------------------------------------------------------------------------

/**
 * 읽기 결과 + 쿼리 + 파서 문제 → 뷰 모델 (순수 함수). 회사 열 순서는 A, B.
 */
export function buildFullStatementView(
  data: FullStatementDataDTO,
  query: FullStatementQueryShape,
  parseProblems: readonly CompareQueryProblem[],
): FullStatementView {
  const { unit, basis, sj } = query;
  const problems: CompareQueryProblem[] = [...parseProblems];
  const notices: FullStatementNotice[] = [];
  const companyByCode = new Map(data.companies.map((c) => [c.corpCode, c]));
  const snapshots = indexSnapshots(data.snapshots);
  const statementsByKey = new Map(
    data.statements.map((s) => [snapKey(s.corpCode, s.bsnsYear, s.fsDiv), s]),
  );

  const slots: FullStatementView['slots'] = { a: null, b: null };
  const shown: Array<{ slot: CompareSlot; company: FullStatementCompanyDTO }> = [];
  for (const slot of ['a', 'b'] as const) {
    const code = query[slot];
    if (code === null) continue;
    const company = companyByCode.get(code);
    if (!company) {
      problems.push({ code: 'unknown_company', field: slot, corpCode: code });
      continue;
    }
    slots[slot] = { corpCode: company.corpCode, corpName: company.corpName };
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
        // /compare 전용 문제 (이 화면에서는 만들지 않는다)
        break;
    }
  }

  if (query.a === null && query.b === null && problems.length === 0) {
    notices.push({
      code: 'intro',
      level: 'info',
      field: null,
      message:
        '비교할 회사 두 곳을 선택하세요. 사업보고서 전체 재무제표를 표준 계정 기준으로 나란히 보여 줍니다.',
    });
  } else if (shown.length === 1 && (query.a === null || query.b === null)) {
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

  const years = [...data.years].sort((x, y) => y - x);
  const year =
    data.year !== null && years.includes(data.year)
      ? data.year
      : resolveFullStatementYear(
          years,
          data.snapshots,
          shown.map((s) => s.company.corpCode),
          query.year,
          basis,
        );
  const resolvedQuery: FullStatementQueryShape = { ...query, year };
  // 회사를 바꿀 때 유지할 연도: URL 이 명시했고 창 안에 있는 연도만 (D1-a). 창 밖·형식 오류 연도는 이미 무시된다
  const requestedYear = query.year !== null && years.includes(query.year) ? query.year : null;
  const selectionQuery: FullStatementQueryShape = { ...query, year: requestedYear };

  // 열
  const columns: FullStatementColumnView[] = [];
  const columnRows: Array<CompanyRows | null> = [];
  let invalidRows = 0;
  /** 소수 금액을 저장하지 않은(rejected_count > 0) 원화가 아닌 표시 열의 통화 (H7) */
  const rejectedCurrencies = new Set<string>();
  for (const { slot, company } of shown) {
    const fsDiv = year === null ? null : resolveFullFsDiv(snapshots, company.corpCode, year, basis);
    const snap =
      fsDiv !== null && year !== null
        ? snapshots.get(snapKey(company.corpCode, year, fsDiv))
        : undefined;
    const stored =
      fsDiv !== null && year !== null
        ? statementsByKey.get(snapKey(company.corpCode, year, fsDiv))
        : undefined;
    let state: FullStatementColumnState = 'ok';
    let failedSnap: FullStatementSnapshotDTO | null = null;
    if (year === null || fsDiv === null || !snap || !stored) {
      const s =
        year === null
          ? { state: 'none' as const, failed: null }
          : columnState(snapshots, company.corpCode, year, basis);
      state = s.state;
      failedSnap = s.failed;
    }
    if (stored) invalidRows += stored.invalidRows;

    // 관리자 오류 라벨: 실패 상태의 스냅숏, 또는 ok 지만 최근 갱신이 실패한 스냅숏
    const errSnap = failedSnap ?? (snap && snap.errorClass ? snap : null);
    const adminErrorLabel = errSnap
      ? finFullErrorLabel(errSnap.errorClass, errSnap.dartStatus)
      : null;

    let stateMessage: string | null = null;
    let hint: string | null = null;
    if (state === 'other_basis_only') {
      const own = basis === 'cfs' ? 'CFS' : 'OFS';
      const other = own === 'CFS' ? 'OFS' : 'CFS';
      stateMessage = `${COMPARE_FS_DIV_LABELS[own]} 재무제표가 없습니다 (${COMPARE_FS_DIV_LABELS[other]} 재무제표만 있습니다).`;
    } else if (state !== 'ok') {
      stateMessage = company.pending
        ? FULL_STATEMENT_PENDING_LABEL
        : FULL_STATEMENT_STATE_MESSAGES[state];
      // 자동 불러오기 스윕은 종목코드가 있는 관심 회사만 등록한다 (full-persist.ts listFullSweepCorps).
      // 종목코드가 없는 회사(비상장·상장폐지 등)에는 관심 회사 안내를 보이지 않는다
      if (state === 'none' && !company.pending && company.stockCode !== null) {
        hint = company.isWatched ? FULL_STATEMENT_WATCH_HINT : FULL_STATEMENT_UNWATCHED_HINT;
      }
    }

    const okSnap = state === 'ok' ? snap! : null;
    if (okSnap && okSnap.currency && okSnap.currency !== 'KRW' && okSnap.rejectedCount > 0) {
      rejectedCurrencies.add(okSnap.currency);
    }
    const periodEnd = okSnap ? formatPeriodEnd(okSnap.periodEnd) : null;
    const currency = okSnap?.currency ?? null;
    // 마지막 조회 시각: 표시 기준(없으면 아무 기준) 스냅숏의 성공 시각
    const fetchedSource =
      okSnap ??
      (year === null
        ? undefined
        : [
            snapshots.get(snapKey(company.corpCode, year, 'CFS')),
            snapshots.get(snapKey(company.corpCode, year, 'OFS')),
          ]
            .filter((s): s is FullStatementSnapshotDTO => s !== undefined && s.fetchedAt !== null)
            .sort((x, y) => (x.fetchedAt! < y.fetchedAt! ? 1 : -1))[0]);
    columns.push({
      key: `${slot}-${company.corpCode}`,
      slot,
      corpCode: company.corpCode,
      corpName: company.corpName,
      yearLabel: year === null ? '' : `${year}년 사업연도`,
      state,
      pending: company.pending,
      pendingLabel: company.pending ? FULL_STATEMENT_PENDING_LABEL : null,
      stateMessage,
      hint,
      adminErrorLabel: data.adminDetails ? adminErrorLabel : null,
      fsDiv: okSnap ? fsDiv : null,
      basisLabel: okSnap && fsDiv ? COMPARE_FS_DIV_LABELS[fsDiv] : null,
      currency,
      currencyBadge: currency && currency !== 'KRW' ? currency : null,
      unitLabel: unitLabel(unit, currency ?? 'KRW'),
      periodEndLabel: okSnap ? (periodEnd ? `결산일 ${periodEnd}` : '결산일 정보 없음') : null,
      nonDecember: periodEnd !== null && !periodEnd.endsWith('.12.31'),
      fetchedAtLabel: fetchedSource?.fetchedAt
        ? `마지막 조회 ${formatKstDateTime(fetchedSource.fetchedAt)}`
        : null,
      source:
        okSnap && okSnap.rceptNo && okSnap.sourceHref && okSnap.sourceKind
          ? {
              href: okSnap.sourceHref,
              kind: okSnap.sourceKind,
              external: okSnap.sourceKind === 'dart',
              rceptNo: okSnap.rceptNo,
              text: '보기',
              ariaLabel: `${company.corpName} ${year} 사업보고서 출처`,
            }
          : null,
      isWatched: company.isWatched,
    });
    columnRows.push(state === 'ok' && stored ? splitRows(stored.rows, sj) : null);
  }

  const okColumns = columns.filter((c) => c.state === 'ok');
  const showTable = okColumns.length > 0;

  // 본문
  const bodies: FullStatementBodyView[] = [];
  if (showTable) {
    const orders = columnRows.map((c) => c?.anchorOrder ?? []);
    const merged = orders.reduce<string[]>(
      (acc, order, i) => (i === 0 ? [...order] : mergeAnchorOrder(acc, order)),
      [],
    );
    const alignedRows: FullStatementRowView[] = merged.map((id) => {
      const rowsByCol = columnRows.map((c) => c?.anchors.get(id));
      const firstIdx = rowsByCol.findIndex((r) => r !== undefined);
      const primary = rowsByCol[firstIdx]!;
      let secondaryLabel: string | null = null;
      if (
        columns.length === 2 &&
        rowsByCol[0] &&
        rowsByCol[1] &&
        rowsByCol[0].nm !== rowsByCol[1].nm
      ) {
        secondaryLabel = `(${columns[1]!.corpName}: ${rowsByCol[1].nm})`;
      }
      return {
        key: `aligned:${id}`,
        label: primary.nm,
        secondaryLabel,
        accountId: id,
        cells: rowsByCol.map((r) => valueCell(r, unit)),
      };
    });
    bodies.push({ key: 'aligned', kind: 'aligned', label: null, slot: null, rows: alignedRows });

    columnRows.forEach((c, ci) => {
      if (!c || c.unaligned.length === 0) return;
      const col = columns[ci]!;
      bodies.push({
        key: `unaligned-${col.slot}`,
        kind: 'unaligned',
        label: `${col.corpName} — 표준 계정 코드 없음`,
        slot: col.slot,
        rows: c.unaligned.map((row, ri) => ({
          key: `unaligned-${col.slot}-${ri}`,
          label: row.nm,
          secondaryLabel: null,
          accountId: row.id,
          cells: columns.map((_, i) => (i === ci ? valueCell(row, unit) : NOT_COMPARED_CELL)),
        })),
      });
    });

    // 안내
    const currencies = new Set(okColumns.map((c) => c.currency ?? 'KRW'));
    if (okColumns.length === 2 && currencies.size > 1) {
      notices.push({
        code: 'currency_mismatch',
        level: 'warning',
        field: null,
        message: `${FULL_STATEMENT_CURRENCY_MISMATCH_MESSAGE} (환산 없음, 열마다 표시된 통화를 확인하세요).`,
      });
    } else if (okColumns.some((c) => c.currencyBadge !== null)) {
      notices.push({
        code: 'non_krw',
        level: 'info',
        field: null,
        message: '원화가 아닌 통화로 보고한 회사가 있습니다 (환산 없음).',
      });
    }
    if (rejectedCurrencies.size > 0) {
      // H7 (사용자 결정 10): 스키마는 바꾸지 않고 빠진 값·'—' 의 이유만 알린다
      notices.push({
        code: 'fraction_rejected',
        level: 'info',
        field: null,
        message: `${FULL_STATEMENT_FRACTION_REJECTED_MESSAGE} (${[...rejectedCurrencies].sort().join(', ')}).`,
      });
    }
    const divs = new Set(okColumns.map((c) => c.fsDiv));
    if (okColumns.length === 2 && divs.size > 1) {
      notices.push({
        code: 'basis_mixed',
        level: 'warning',
        field: null,
        message: '두 회사의 재무제표 기준이 다릅니다 (연결/별도). 열마다 표시된 기준을 확인하세요.',
      });
    }
    if (invalidRows > 0) {
      notices.push({
        code: 'invalid_rows',
        level: 'info',
        field: null,
        message: `형식이 올바르지 않은 저장 행 ${invalidRows}개를 표시하지 않았습니다.`,
      });
    }
  }

  const names = shown.map((s) => s.company.corpName);
  const caption =
    names.length === 0 || year === null
      ? '전체 재무제표 비교'
      : `${names.join(' 대 ')} ${year}년 ${FULL_SJ_GROUP_LABELS[sj]} (단위: ${COMPARE_UNIT_LABELS[unit]}, 기준: ${COMPARE_BASIS_LABELS[basis]})`;

  return {
    query: resolvedQuery,
    year,
    adminDetails: data.adminDetails,
    unitLabel: COMPARE_UNIT_LABELS[unit],
    basisLabel: COMPARE_BASIS_LABELS[basis],
    problems,
    notices,
    slots,
    selection: fullStatementsSelectionTarget(selectionQuery),
    links: {
      swap:
        query.a !== null && query.b !== null
          ? fullStatementsHref({ ...selectionQuery, a: query.b, b: query.a })
          : null,
      clearA: query.a !== null ? fullStatementsHref({ ...selectionQuery, a: null }) : null,
      clearB: query.b !== null ? fullStatementsHref({ ...selectionQuery, b: null }) : null,
    },
    years: years.map((y) => ({
      year: y,
      label: `${y}년`,
      href: fullStatementsHref({ ...resolvedQuery, year: y }),
      current: y === year,
    })),
    tabs: FULL_SJ_GROUPS.map((g) => ({
      sj: g,
      label: FULL_SJ_GROUP_LABELS[g],
      href: fullStatementsHref({ ...resolvedQuery, sj: g }),
      current: g === sj,
    })),
    columns,
    showTable,
    caption,
    bodies,
    pending: shown.some((s) => s.company.pending),
    compareHref: compareHref({ a: query.a, b: query.b, unit, basis }),
    sourceNote: FULL_STATEMENT_SOURCE_NOTE,
  };
}

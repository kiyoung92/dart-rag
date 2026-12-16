// 지분 응답 행 정규화 (P4-4·P4-5). 순수 함수 — 응답 1건의 행 배열을 저장할 행으로 바꾸고 버린 수를 센다.
// 공통 규칙
// - 요청한 회사와 corp_code 가 다른 행, rcept_no 가 14자리 숫자가 아닌 행은 버린다 (rejected 로 센다).
//   corp_code 필드가 없는 행은 요청한 회사의 행으로 본다
// - majorstock: rcept_dt 가 올바른 날짜가 아닌 행, 같은 rcept_no 가 두 번째로 나온 행도 버린다
// - majorstock·D001: 요청한 회사의 행을 읽지 못해 버렸으면(접수번호가 틀림, 또는 접수번호는 맞지만 접수일·보고서명이 틀림)
//   hadUnreadableOwnRow 를 세운다. 응답에 있는 행을 present 에 넣지 못했으니 빠짐을 증명할 수 없어 대체됨 표시를 건너뛴다 (P4-6).
//   같은 rcept_no 의 중복 행은 첫 행이 남으므로 세우지 않는다
// - hyslr: 성명(nm)이 빈 행도 버린다
// - 숫자·날짜 값을 해석하지 못하면 그 값만 null 로 두고 rejected 로 센다 (행은 남긴다). 0 으로 바꾸지 않는다
// - rejectedCount = 버린 행 수 + 해석하지 못한 값 수
// - raw 는 원래 행 객체에서 문자열 값만 남기고(숫자·불리언은 문자열로, null·객체·배열은 뺀다) 키와 값의
//   저장 불가 문자를 정리한 것이다. 정리 후 키가 겹치면 원래부터 깨끗한 키가 이긴다
// - 기간 단위 출처의 내용 해시(contentSha256)는 정규화 행의 정규 JSON(고정 키 순서, 숫자는 문자열, rcept_no·raw 포함)의
//   sha256 이다. 같은 응답이면 같은 해시라 다시 저장하지 않는다 (P4-4)
// 로그·오류에 행 내용(이름 등)을 담지 않는다.

import { createHash } from 'node:crypto';
import { holderNameKey } from '../../lib/ownership';
import { normalizeReportName } from '../classify/normalize';
import { sanitizeStoredText } from '../summaries/generate';
import {
  normalizeOwnershipLabel,
  parseOwnershipDate,
  parseRate,
  parseShareCount,
  sanitizeOwnershipText,
} from './parse';

const RCEPT_NO_RE = /^[0-9]{14}$/;
/** 합계 행 성명 (공백 제거 후 비교) */
const TOTAL_NAMES: ReadonlySet<string> = new Set(['계', '합계', '소계']);

type RawRow = Record<string, unknown>;

/** 원래 행 → 문자열 값만 담은 정리된 객체 (규칙은 파일 머리 주석) */
export function sanitizeRawRow(row: RawRow): Record<string, string> {
  const out = new Map<string, string>();
  const dirty: Array<readonly [string, string]> = [];
  for (const [k, v] of Object.entries(row)) {
    let value: string;
    if (typeof v === 'string') value = sanitizeStoredText(v);
    else if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint') {
      value = String(v);
    } else continue;
    const clean = sanitizeStoredText(k);
    if (clean === k) out.set(k, value);
    else dirty.push([clean, value]);
  }
  for (const [k, v] of dirty) if (!out.has(k)) out.set(k, v);
  // Object.fromEntries 는 '__proto__' 키도 일반 속성으로 만든다 (프로토타입을 바꾸지 않는다)
  return Object.fromEntries(out);
}

/** 문자열 필드 (앞뒤 공백 제거). 없거나 문자열이 아니면 null */
function str(row: RawRow, key: string): string | null {
  const v = row[key];
  return typeof v === 'string' ? v.trim() : null;
}

/** 공통 행 검사: 요청 회사와 같은지, 접수번호가 올바른지. 통과하면 접수번호 */
function commonRceptNo(row: RawRow, corpCode: string): string | null {
  const corp = row.corp_code;
  if (corp !== undefined && corp !== null) {
    if (typeof corp !== 'string' || corp.trim() !== corpCode) return null;
  }
  const rceptNo = str(row, 'rcept_no');
  return rceptNo !== null && RCEPT_NO_RE.test(rceptNo) ? rceptNo : null;
}

/** 해석 결과를 모으며 거부 수를 센다 */
class FieldCounter {
  rejected = 0;
  share(raw: unknown): bigint | null {
    const r = parseShareCount(raw);
    if (r.rejected) this.rejected++;
    return r.value;
  }
  rate(raw: unknown): string | null {
    const r = parseRate(raw);
    if (r.rejected) this.rejected++;
    return r.value;
  }
  date(raw: unknown): string | null {
    const r = parseOwnershipDate(raw);
    if (r.rejected) this.rejected++;
    return r.value;
  }
}

// ---------------------------------------------------------------------------
// majorstock (대량보유 상황보고)
// ---------------------------------------------------------------------------

export interface MajorHoldingRowInput {
  rceptNo: string;
  rceptDt: string;
  reportTp: string | null;
  repror: string;
  reprorKey: string;
  stkqy: bigint | null;
  stkqyIrds: bigint | null;
  stkrt: string | null;
  stkrtIrds: string | null;
  ctrStkqy: bigint | null;
  ctrStkrt: string | null;
  reportResn: string | null;
  rejectedFields: number;
  raw: Record<string, string>;
}

export interface MajorStockRowsResult {
  rows: MajorHoldingRowInput[];
  /** 버린 행 + 해석하지 못한 값 */
  rejectedCount: number;
  /** 버린 행 수 */
  droppedRows: number;
  /** 같은 회사의 행인데 접수번호가 없거나 틀려 버린 행이 있었는지 */
  hadInvalidRceptNo: boolean;
  /** 같은 회사의 행을 읽지 못해 버렸는지 (접수번호·접수일 오류. 있으면 대체됨 표시를 건너뛴다) */
  hadUnreadableOwnRow: boolean;
  /** 남은 행 중 가장 이른 접수일 ('YYYY-MM-DD'). 남은 행이 없으면 null */
  minRceptDt: string | null;
}

export function normalizeMajorStockRows(
  rows: readonly RawRow[],
  ctx: { corpCode: string },
): MajorStockRowsResult {
  const out: MajorHoldingRowInput[] = [];
  const seen = new Set<string>();
  let dropped = 0;
  let fieldRejected = 0;
  let hadInvalidRceptNo = false;
  let hadUnreadableOwnRow = false;
  let minRceptDt: string | null = null;
  for (const row of rows) {
    const corp = row.corp_code;
    const corpOk =
      corp === undefined ||
      corp === null ||
      (typeof corp === 'string' && corp.trim() === ctx.corpCode);
    const rceptNo = commonRceptNo(row, ctx.corpCode);
    if (rceptNo === null) {
      dropped++;
      // 다른 회사의 행이 아닌데 접수번호가 틀렸다면 응답 일부를 읽지 못한 것이다
      if (corpOk) {
        hadInvalidRceptNo = true;
        hadUnreadableOwnRow = true;
      }
      continue;
    }
    if (seen.has(rceptNo)) {
      dropped++;
      continue;
    }
    const dt = parseOwnershipDate(row.rcept_dt);
    if (dt.value === null) {
      // 접수번호는 맞지만 접수일을 읽지 못했다: 이 접수번호가 응답에 있는데 present 에 넣지 못한다
      dropped++;
      hadUnreadableOwnRow = true;
      continue;
    }
    seen.add(rceptNo);
    const c = new FieldCounter();
    const repror = sanitizeOwnershipText(row.repror) ?? '';
    const item: MajorHoldingRowInput = {
      rceptNo,
      rceptDt: dt.value,
      reportTp: normalizeOwnershipLabel(row.report_tp),
      repror,
      reprorKey: holderNameKey(repror),
      stkqy: c.share(row.stkqy),
      stkqyIrds: c.share(row.stkqy_irds),
      stkrt: c.rate(row.stkrt),
      stkrtIrds: c.rate(row.stkrt_irds),
      ctrStkqy: c.share(row.ctr_stkqy),
      ctrStkrt: c.rate(row.ctr_stkrt),
      reportResn: sanitizeOwnershipText(row.report_resn),
      rejectedFields: c.rejected,
      raw: sanitizeRawRow(row),
    };
    fieldRejected += c.rejected;
    if (minRceptDt === null || item.rceptDt < minRceptDt) minRceptDt = item.rceptDt;
    out.push(item);
  }
  return {
    rows: out,
    rejectedCount: dropped + fieldRejected,
    droppedRows: dropped,
    hadInvalidRceptNo,
    hadUnreadableOwnRow,
    minRceptDt,
  };
}

// ---------------------------------------------------------------------------
// list.json D001 (이전 5% 보고 메타데이터)
// ---------------------------------------------------------------------------

export interface FilingMetaRowInput {
  rceptNo: string;
  rceptDt: string;
  reportNm: string;
  baseReportNm: string;
  isAmendment: boolean;
  flrNm: string | null;
}

export interface FilingMetaRowsResult {
  rows: FilingMetaRowInput[];
  rejectedCount: number;
  /** 같은 회사의 행인데 접수번호가 틀려 버린 행이 있었는지 */
  hadInvalidRceptNo: boolean;
  /** 같은 회사의 행을 읽지 못해 버렸는지 (접수번호·접수일·보고서명 오류. 있으면 대체됨 표시를 건너뛴다) */
  hadUnreadableOwnRow: boolean;
}

/** D001 목록 항목 정규화. 발행 회사(corpCode)와 다른 항목·접수번호/접수일/보고서명이 틀린 항목은 버린다 */
export function normalizeFilingMetaRows(
  items: readonly RawRow[],
  ctx: { corpCode: string },
): FilingMetaRowsResult {
  const out = new Map<string, FilingMetaRowInput>();
  let rejected = 0;
  let hadInvalidRceptNo = false;
  let hadUnreadableOwnRow = false;
  for (const item of items) {
    const corp = str(item, 'corp_code');
    if (corp !== ctx.corpCode) {
      rejected++;
      continue;
    }
    const rceptNo = str(item, 'rcept_no');
    if (rceptNo === null || !RCEPT_NO_RE.test(rceptNo)) {
      rejected++;
      hadInvalidRceptNo = true;
      hadUnreadableOwnRow = true;
      continue;
    }
    if (out.has(rceptNo)) {
      rejected++;
      continue;
    }
    const dt = parseOwnershipDate(item.rcept_dt);
    const reportNm = sanitizeOwnershipText(item.report_nm);
    if (dt.value === null || reportNm === null) {
      // 접수번호는 맞지만 접수일·보고서명을 읽지 못했다: 이 접수번호가 목록에 있는데 present 에 넣지 못한다
      rejected++;
      hadUnreadableOwnRow = true;
      continue;
    }
    const normalized = normalizeReportName(reportNm);
    out.set(rceptNo, {
      rceptNo,
      rceptDt: dt.value,
      reportNm,
      baseReportNm: sanitizeOwnershipText(normalized.base) ?? reportNm,
      isAmendment: normalized.isAmendment,
      flrNm: sanitizeOwnershipText(item.flr_nm),
    });
  }
  return {
    rows: [...out.values()],
    rejectedCount: rejected,
    hadInvalidRceptNo,
    hadUnreadableOwnRow,
  };
}

// ---------------------------------------------------------------------------
// DS002 (최대주주 현황·변동현황·주식의 총수)
// ---------------------------------------------------------------------------

export interface HolderRowInput {
  seq: number;
  rceptNo: string;
  nm: string;
  nmKey: string;
  relate: string | null;
  stockKnd: string | null;
  isTotal: boolean;
  bsisPosesnStockCo: bigint | null;
  bsisPosesnStockQotaRt: string | null;
  trmendPosesnStockCo: bigint | null;
  trmendPosesnStockQotaRt: string | null;
  rm: string | null;
  raw: Record<string, string>;
}

export interface HolderChangeRowInput {
  seq: number;
  rceptNo: string;
  changeOn: string | null;
  mxmmShrholdrNm: string | null;
  posesnStockCo: bigint | null;
  qotaRt: string | null;
  changeCause: string | null;
  rm: string | null;
  raw: Record<string, string>;
}

export interface ShareTotalRowInput {
  seq: number;
  rceptNo: string;
  se: string;
  isuStockTotqy: bigint | null;
  nowToIsuStockTotqy: bigint | null;
  nowToDcrsStockTotqy: bigint | null;
  redc: bigint | null;
  profitIncnr: bigint | null;
  rdmstkRepy: bigint | null;
  etc: bigint | null;
  istcTotqy: bigint | null;
  tesstkCo: bigint | null;
  distbStockCo: bigint | null;
  raw: Record<string, string>;
}

export type PeriodRowsResult =
  | { source: 'hyslr'; rows: HolderRowInput[]; header: PeriodHeader }
  | { source: 'hyslr_chg'; rows: HolderChangeRowInput[]; header: PeriodHeader }
  | { source: 'stock_tot'; rows: ShareTotalRowInput[]; header: PeriodHeader };

export interface PeriodHeader {
  /** 남은 행의 최신 접수번호. 남은 행이 없으면 null */
  rceptNo: string | null;
  /** 결산 기준일 (최신 접수번호 행의 첫 올바른 stlm_dt) */
  stlmDt: string | null;
  rowCount: number;
  /** 버린 행 + 해석하지 못한 값 */
  rejectedCount: number;
  /** 정규화 행의 sha256 (남은 행이 없으면 null) */
  contentSha256: string | null;
}

/** 정규 JSON (객체 키 정렬, bigint 는 문자열) */
function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'bigint') return JSON.stringify(value.toString());
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') return JSON.stringify(String(value));
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return 'null';
}

/** 내용 해시 (규칙은 파일 머리 주석). 머리의 stlm_dt 도 함께 넣는다 */
export function ownershipContentSha256(rows: readonly object[], stlmDt: string | null): string {
  return createHash('sha256').update(canonicalJson({ stlmDt, rows }), 'utf8').digest('hex');
}

function headerOf(
  rows: ReadonlyArray<{ rceptNo: string }>,
  stlmByRcept: Map<string, string>,
  rejectedCount: number,
): PeriodHeader {
  let rceptNo: string | null = null;
  for (const r of rows) if (rceptNo === null || r.rceptNo > rceptNo) rceptNo = r.rceptNo;
  const stlmDt = rceptNo === null ? null : (stlmByRcept.get(rceptNo) ?? null);
  return {
    rceptNo,
    stlmDt,
    rowCount: rows.length,
    rejectedCount,
    contentSha256: rows.length === 0 ? null : ownershipContentSha256(rows, stlmDt),
  };
}

/** stlm_dt 를 접수번호별로 모은다 (첫 올바른 값). 해석하지 못한 값은 거부 수에 더하지 않는다 (행 열이 아니다) */
function collectStlm(stlmByRcept: Map<string, string>, rceptNo: string, row: RawRow): void {
  if (stlmByRcept.has(rceptNo)) return;
  const v = parseOwnershipDate(row.stlm_dt).value;
  if (v !== null) stlmByRcept.set(rceptNo, v);
}

export function normalizeHolderRows(
  rows: readonly RawRow[],
  ctx: { corpCode: string },
): Extract<PeriodRowsResult, { source: 'hyslr' }> {
  const out: HolderRowInput[] = [];
  const stlm = new Map<string, string>();
  let rejected = 0;
  for (const row of rows) {
    const rceptNo = commonRceptNo(row, ctx.corpCode);
    const nm = sanitizeOwnershipText(row.nm);
    if (rceptNo === null || nm === null) {
      rejected++;
      continue;
    }
    const c = new FieldCounter();
    out.push({
      seq: out.length,
      rceptNo,
      nm,
      nmKey: holderNameKey(nm),
      relate: normalizeOwnershipLabel(row.relate),
      stockKnd: normalizeOwnershipLabel(row.stock_knd),
      isTotal: TOTAL_NAMES.has(nm.replace(/\s+/g, '')),
      bsisPosesnStockCo: c.share(row.bsis_posesn_stock_co),
      bsisPosesnStockQotaRt: c.rate(row.bsis_posesn_stock_qota_rt),
      trmendPosesnStockCo: c.share(row.trmend_posesn_stock_co),
      trmendPosesnStockQotaRt: c.rate(row.trmend_posesn_stock_qota_rt),
      rm: sanitizeOwnershipText(row.rm),
      raw: sanitizeRawRow(row),
    });
    rejected += c.rejected;
    collectStlm(stlm, rceptNo, row);
  }
  return { source: 'hyslr', rows: out, header: headerOf(out, stlm, rejected) };
}

export function normalizeHolderChangeRows(
  rows: readonly RawRow[],
  ctx: { corpCode: string },
): Extract<PeriodRowsResult, { source: 'hyslr_chg' }> {
  const out: HolderChangeRowInput[] = [];
  const stlm = new Map<string, string>();
  let rejected = 0;
  for (const row of rows) {
    const rceptNo = commonRceptNo(row, ctx.corpCode);
    if (rceptNo === null) {
      rejected++;
      continue;
    }
    const c = new FieldCounter();
    out.push({
      seq: out.length,
      rceptNo,
      changeOn: c.date(row.change_on),
      mxmmShrholdrNm: sanitizeOwnershipText(row.mxmm_shrholdr_nm),
      posesnStockCo: c.share(row.posesn_stock_co),
      qotaRt: c.rate(row.qota_rt),
      changeCause: sanitizeOwnershipText(row.change_cause),
      rm: sanitizeOwnershipText(row.rm),
      raw: sanitizeRawRow(row),
    });
    rejected += c.rejected;
    collectStlm(stlm, rceptNo, row);
  }
  return { source: 'hyslr_chg', rows: out, header: headerOf(out, stlm, rejected) };
}

export function normalizeShareTotalRows(
  rows: readonly RawRow[],
  ctx: { corpCode: string },
): Extract<PeriodRowsResult, { source: 'stock_tot' }> {
  const out: ShareTotalRowInput[] = [];
  const stlm = new Map<string, string>();
  let rejected = 0;
  for (const row of rows) {
    const rceptNo = commonRceptNo(row, ctx.corpCode);
    if (rceptNo === null) {
      rejected++;
      continue;
    }
    const c = new FieldCounter();
    out.push({
      seq: out.length,
      rceptNo,
      se: normalizeOwnershipLabel(row.se) ?? '',
      isuStockTotqy: c.share(row.isu_stock_totqy),
      nowToIsuStockTotqy: c.share(row.now_to_isu_stock_totqy),
      nowToDcrsStockTotqy: c.share(row.now_to_dcrs_stock_totqy),
      redc: c.share(row.redc),
      profitIncnr: c.share(row.profit_incnr),
      rdmstkRepy: c.share(row.rdmstk_repy),
      etc: c.share(row.etc),
      istcTotqy: c.share(row.istc_totqy),
      tesstkCo: c.share(row.tesstk_co),
      distbStockCo: c.share(row.distb_stock_co),
      raw: sanitizeRawRow(row),
    });
    rejected += c.rejected;
    collectStlm(stlm, rceptNo, row);
  }
  return { source: 'stock_tot', rows: out, header: headerOf(out, stlm, rejected) };
}

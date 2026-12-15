// 전체 재무제표 응답 행 → 저장 행 정규화 (P3-M3). 순수 함수.
// - 응답 순서를 그대로 둔다 (배열 순서가 표시 순서다).
// - 저장 행은 src/lib/fin-full.ts 의 FinFullStoredRow: { sj, id, nm, detail, ord, amt, cur? }.
//   amt 는 원 단위 정확 정수 "문자열" 또는 null 이다 (JSON 숫자 금지, 2^53 초과 정밀도 손실 방지).
// - 버리는 행(rejectedCount 로 센다): 요청한 회사가 아닌 행, sj_div 가 5개 구분 밖인 행, 계정명이 빈 행,
//   길이 상한(id 300·nm 200·detail 500)을 넘는 행.
// - 금액: '' 와 '-' 는 null (거부 아님). 형식 오류·int64 범위 밖은 null 로 두고 rejectedCount 에 더한다. 0 으로 바꾸지 않는다.
// - 스냅숏 rcept_no 는 형식이 맞는 첫 행의 값이다 (응답 1건은 rcept_no 1개 — 섞여 있으면 개수만 센다).
//   통화는 형식이 맞는 첫 행의 값이고, 그와 다른 통화의 행만 cur 를 가진다.
// - mainRowCount·nonstandardCount 는 재무상태표·손익·포괄손익·현금흐름표 행 기준이다 (ADR-090 비표준 비율 측정).

import {
  FIN_FULL_DETAIL_MAX,
  FIN_FULL_ID_MAX,
  FIN_FULL_NM_MAX,
  FIN_FULL_SJ_DIVS,
  isMainStatement,
  isStandardAccountId,
  type FinFullSjDiv,
  type FinFullStoredRow,
} from '../../lib/fin-full';
import type { DartFullStatementRow } from '../opendart/types';
import { parseDartAmount } from './parse';

const RCEPT_NO_RE = /^[0-9]{14}$/;
const CURRENCY_RE = /^[A-Z]{3}$/;
const ORD_RE = /^[0-9]{1,5}$/;

export interface FullRowsResult {
  rows: FinFullStoredRow[];
  /** 스냅숏 접수번호 (형식이 맞는 행이 없으면 null) */
  rceptNo: string | null;
  /** 스냅숏 통화 (형식이 맞는 행이 없으면 null) */
  currency: string | null;
  mainRowCount: number;
  nonstandardCount: number;
  /** 버린 행 + 해석하지 못한 금액 */
  rejectedCount: number;
  /** 스냅숏 rcept_no 와 다른 접수번호를 가진 행 수 (로그용) */
  mixedRceptRows: number;
}

const asText = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** 응답 행 → 저장 행 (규칙은 파일 머리 주석) */
export function normalizeFullStatementRows(
  input: readonly DartFullStatementRow[],
  expected: { corpCode: string },
): FullRowsResult {
  const rows: FinFullStoredRow[] = [];
  let rceptNo: string | null = null;
  let currency: string | null = null;
  let mainRowCount = 0;
  let nonstandardCount = 0;
  let rejectedCount = 0;
  let mixedRceptRows = 0;

  for (const r of input) {
    const corpCode = asText(r.corp_code);
    const sj = asText(r.sj_div);
    const id = asText(r.account_id);
    const nm = asText(r.account_nm);
    const detail = asText(r.account_detail);
    if (
      corpCode !== expected.corpCode ||
      !(FIN_FULL_SJ_DIVS as readonly string[]).includes(sj) ||
      nm === '' ||
      nm.length > FIN_FULL_NM_MAX ||
      id.length > FIN_FULL_ID_MAX ||
      detail.length > FIN_FULL_DETAIL_MAX
    ) {
      rejectedCount++;
      continue;
    }

    const rcept = asText(r.rcept_no);
    if (RCEPT_NO_RE.test(rcept)) {
      if (rceptNo === null) rceptNo = rcept;
      else if (rcept !== rceptNo) mixedRceptRows++;
    }

    const cur = asText(r.currency);
    let rowCur: string | undefined;
    if (CURRENCY_RE.test(cur)) {
      if (currency === null) currency = cur;
      else if (cur !== currency) rowCur = cur;
    }

    const amount = parseDartAmount(typeof r.thstrm_amount === 'string' ? r.thstrm_amount : '');
    if (amount.rejected) rejectedCount++;

    const ordText = asText(r.ord);
    const row: FinFullStoredRow = {
      sj: sj as FinFullSjDiv,
      id,
      nm,
      detail,
      ord: ORD_RE.test(ordText) ? Number(ordText) : null,
      amt: amount.value === null ? null : amount.value.toString(),
    };
    if (rowCur !== undefined) row.cur = rowCur;
    rows.push(row);

    if (isMainStatement(sj)) {
      mainRowCount++;
      if (!isStandardAccountId(id)) nonstandardCount++;
    }
  }

  return {
    rows,
    rceptNo,
    currency,
    mainRowCount,
    nonstandardCount,
    rejectedCount,
    mixedRceptRows,
  };
}

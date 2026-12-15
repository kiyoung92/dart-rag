// 재무 주요계정 일괄 적재 (P3-M1, 0011): fin_key_account(값), fin_load_period(기간별 적재 상태).
// - 값은 회사·회계연도·보고서·기준(CFS/OFS)·계정 키당 1행이다. 같은 키는 최신 rcept_no 응답으로 덮어쓴다 (ADR-089).
// - 금액은 원 단위 정확 정수(bigint)다. 부동소수점을 쓰지 않으며 '-' 는 null 이다 (P3-5).
// - corp 에 FK 를 두지 않는다 (filing.corp_code 와 같은 방식, ADR-019).
// - 보조 인덱스는 두지 않는다. 읽기 모델(P3-M2)이 측정 후 추가한다.
// 전체 재무제표 (P3-M3, 0012): fin_full_statement(회사·연도·보고서·기준당 스냅숏 1행, 정규화 행은 jsonb),
// fin_raw_statement(파싱된 응답 원본, rcept_no 별 버전). 원본은 어떤 화면·API 에도 노출하지 않는다.
// 주의: drizzle-kit 이 이 파일을 직접 로드하므로 '@/...' 별칭 대신 상대 경로만 사용한다.

import { sql } from 'drizzle-orm';
import {
  bigint,
  char,
  check,
  date,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';
import type { FinLoadStatus, FinStopReason } from '../../lib/fin-bulk';
import type { FinFullStatus } from '../../lib/fin-full';

export type { FinFullStatus, FinLoadStatus, FinStopReason };

const tz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** 적재 대상 보고서 코드 (11011 사업보고서, 11012 반기, 11013 1분기, 11014 3분기) */
export const FIN_REPRT_CODES = ['11011', '11012', '11013', '11014'] as const;
export type FinReprtCode = (typeof FIN_REPRT_CODES)[number];

/** 재무제표 기준 (연결/별도) */
export const FIN_FS_DIVS = ['CFS', 'OFS'] as const;
export type FinFsDiv = (typeof FIN_FS_DIVS)[number];

/** 주요계정 값. 계정 키는 TS 고정 집합(src/core/financials/accounts.ts), DB 는 형식만 검사한다 */
export const finKeyAccount = pgTable(
  'fin_key_account',
  {
    corpCode: char('corp_code', { length: 8 }).notNull(),
    bsnsYear: smallint('bsns_year').notNull(),
    reprtCode: char('reprt_code', { length: 5 }).$type<FinReprtCode>().notNull(),
    fsDiv: char('fs_div', { length: 3 }).$type<FinFsDiv>().notNull(),
    /** 계정 키 (TS 고정 집합) */
    accountKey: text('account_key').notNull(),
    /** 원문 재무제표 구분 (BS/IS) */
    sjDiv: text('sj_div').notNull(),
    /** 원문 계정명 (출처) */
    accountNm: text('account_nm').notNull(),
    ord: smallint('ord').notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    /** 값의 출처 접수번호 (정정이 있으면 최신) */
    rceptNo: char('rcept_no', { length: 14 }).notNull(),
    /** 원문 기간 문자열 ('YYYY.MM.DD 현재' 또는 'YYYY.MM.DD ~ YYYY.MM.DD') */
    thstrmDt: text('thstrm_dt').notNull(),
    /** 손익(IS) 기간의 시작일. 재무상태표(BS)는 null */
    periodStart: date('period_start', { mode: 'string' }),
    /** 기준일·기간 종료일. 해석하지 못하면 null (원문은 thstrm_dt) */
    periodEnd: date('period_end', { mode: 'string' }),
    /** 당기 금액 (원 단위 정확 정수). '-'·해석 불가·범위 밖은 null */
    thstrmAmount: bigint('thstrm_amount', { mode: 'bigint' }),
    updatedAt: tz('updated_at').notNull(),
  },
  (t) => [
    primaryKey({
      name: 'fin_key_account_pk',
      columns: [t.corpCode, t.bsnsYear, t.reprtCode, t.fsDiv, t.accountKey],
    }),
    check('fin_key_account_corp_code_chk', sql`${t.corpCode} ~ '^[0-9]{8}$'`),
    check('fin_key_account_bsns_year_chk', sql`${t.bsnsYear} BETWEEN 2000 AND 2100`),
    check(
      'fin_key_account_reprt_code_chk',
      sql`${t.reprtCode} IN ('11011', '11012', '11013', '11014')`,
    ),
    check('fin_key_account_fs_div_chk', sql`${t.fsDiv} IN ('CFS', 'OFS')`),
    check('fin_key_account_key_chk', sql`${t.accountKey} ~ '^[a-z][a-z0-9_]{0,63}$'`),
    check('fin_key_account_sj_div_chk', sql`${t.sjDiv} IN ('BS', 'IS', 'CIS', 'CF', 'SCE')`),
    check('fin_key_account_ord_chk', sql`${t.ord} >= 0`),
    check('fin_key_account_currency_chk', sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check('fin_key_account_rcept_no_chk', sql`${t.rceptNo} ~ '^[0-9]{14}$'`),
    check(
      'fin_key_account_period_chk',
      sql`${t.periodStart} IS NULL OR ${t.periodEnd} IS NULL OR ${t.periodStart} <= ${t.periodEnd}`,
    ),
  ],
);

/** 배치 실패 1건 (관리자 전용 진단). 메시지·응답 본문은 담지 않는다 */
export interface FinBatchFailure {
  /** 배치의 첫 corp_code */
  first: string;
  /** 배치의 마지막 corp_code */
  last: string;
  /** 배치 회사 수 */
  size: number;
  /** 짧은 오류 분류명 (예: invalid_response, dart_021, http_5xx) */
  errorClass: string;
  /** OpenDART status 코드 (없으면 null) */
  dartStatus: string | null;
  /** 실패 시각 (ISO) */
  at: string;
}

/** 기간(bsns_year × reprt_code)별 적재 상태·커서·공개 집계와 관리자 전용 배치 실패 목록 */
export const finLoadPeriod = pgTable(
  'fin_load_period',
  {
    bsnsYear: smallint('bsns_year').notNull(),
    reprtCode: char('reprt_code', { length: 5 }).$type<FinReprtCode>().notNull(),
    status: text('status').$type<FinLoadStatus>().notNull(),
    /** src/lib/fin-bulk.ts 의 고정 코드 (TS 검증, DB CHECK 없음: ADR-010 방식) */
    stopReason: text('stop_reason').$type<FinStopReason>(),
    passStartedAt: tz('pass_started_at').notNull(),
    lastAttemptAt: tz('last_attempt_at').notNull(),
    /** 마지막으로 패스를 끝까지 마친 시각 */
    lastCompletedAt: tz('last_completed_at'),
    /** 이번 패스에서 마지막으로 끝낸 배치의 마지막 corp_code (null = 처음부터) */
    cursorCorpCode: char('cursor_corp_code', { length: 8 }),
    /** 데이터 있는 회사 수 (패스 종료·중단 시 재계산) */
    corpCount: integer('corp_count').notNull().default(0),
    batchesOk: integer('batches_ok').notNull().default(0),
    batchesNoData: integer('batches_no_data').notNull().default(0),
    batchesFailed: integer('batches_failed').notNull().default(0),
    /** 관리자 전용, 이번 패스의 최근 실패 50건 (FinBatchFailure[]) */
    failures: jsonb('failures')
      .$type<unknown>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    updatedAt: tz('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ name: 'fin_load_period_pk', columns: [t.bsnsYear, t.reprtCode] }),
    check('fin_load_period_bsns_year_chk', sql`${t.bsnsYear} BETWEEN 2000 AND 2100`),
    check(
      'fin_load_period_reprt_code_chk',
      sql`${t.reprtCode} IN ('11011', '11012', '11013', '11014')`,
    ),
    check(
      'fin_load_period_status_chk',
      sql`${t.status} IN ('running', 'paused', 'completed', 'failed')`,
    ),
    check(
      'fin_load_period_cursor_chk',
      sql`${t.cursorCorpCode} IS NULL OR ${t.cursorCorpCode} ~ '^[0-9]{8}$'`,
    ),
    check(
      'fin_load_period_counts_chk',
      sql`${t.corpCount} >= 0 AND ${t.batchesOk} >= 0 AND ${t.batchesNoData} >= 0 AND ${t.batchesFailed} >= 0`,
    ),
    check('fin_load_period_failures_chk', sql`jsonb_typeof(${t.failures}) = 'array'`),
  ],
);

const CORP_CODE_RE = /^[0-9]{8}$/;
const ERROR_CLASS_RE = /^[a-z0-9_]{1,40}$/;
const DART_STATUS_RE = /^[0-9]{3}$/;

/** jsonb failures 를 FinBatchFailure[] 로 해석한다 (형식이 틀린 항목은 버린다) */
export function parseFinFailures(value: unknown): FinBatchFailure[] {
  if (!Array.isArray(value)) return [];
  const out: FinBatchFailure[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) continue;
    const v = item as Record<string, unknown>;
    if (typeof v.first !== 'string' || !CORP_CODE_RE.test(v.first)) continue;
    if (typeof v.last !== 'string' || !CORP_CODE_RE.test(v.last)) continue;
    if (typeof v.size !== 'number' || !Number.isInteger(v.size) || v.size < 1) continue;
    if (typeof v.errorClass !== 'string' || !ERROR_CLASS_RE.test(v.errorClass)) continue;
    const dartStatus =
      typeof v.dartStatus === 'string' && DART_STATUS_RE.test(v.dartStatus) ? v.dartStatus : null;
    if (typeof v.at !== 'string' || Number.isNaN(Date.parse(v.at))) continue;
    out.push({
      first: v.first,
      last: v.last,
      size: v.size,
      errorClass: v.errorClass,
      dartStatus,
      at: new Date(v.at).toISOString(),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 전체 재무제표 (P3-M3, 0012)
// ---------------------------------------------------------------------------

/**
 * 전체 재무제표 스냅숏. (회사, 사업연도, 보고서, 기준)당 1행이며 상태와 정규화 행(jsonb 배열)을 함께 둔다.
 * - rows 원소는 src/lib/fin-full.ts 의 FinFullStoredRow (금액은 정확 정수 문자열, 응답 순서 그대로)
 * - status: ok(행 있음) | no_data(013 또는 행 없음) | failed(한 번도 성공하지 못한 채 실패)
 *   이미 ok/no_data 인 항목이 실패하면 status·rows 는 그대로 두고 실패 수·오류 분류만 갱신한다
 * - last_error_class·last_dart_status·consecutive_failures 는 관리자 전용 진단이다 (ADR-047)
 */
export const finFullStatement = pgTable(
  'fin_full_statement',
  {
    corpCode: char('corp_code', { length: 8 }).notNull(),
    bsnsYear: smallint('bsns_year').notNull(),
    reprtCode: char('reprt_code', { length: 5 }).$type<FinReprtCode>().notNull(),
    fsDiv: char('fs_div', { length: 3 }).$type<FinFsDiv>().notNull(),
    status: text('status').$type<FinFullStatus>().notNull(),
    /** 행의 출처 접수번호 (정정이 있으면 최신). ok 이면 필수 */
    rceptNo: char('rcept_no', { length: 14 }),
    /** 보고 통화 (첫 행 기준) */
    currency: char('currency', { length: 3 }),
    /** 정규화 행 (FinFullStoredRow[]) */
    rows: jsonb('rows')
      .$type<unknown>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    rowCount: smallint('row_count').notNull().default(0),
    /** 재무상태표·손익·포괄손익·현금흐름표 행 수 (비표준 비율의 분모, ADR-090) */
    mainRowCount: smallint('main_row_count').notNull().default(0),
    /** 주요 재무제표 중 표준 계정 ID 가 아닌 행 수 */
    nonstandardCount: smallint('nonstandard_count').notNull().default(0),
    /** 형식 오류·길이 초과로 버린 행 + 해석하지 못한 금액 수 */
    rejectedCount: smallint('rejected_count').notNull().default(0),
    /** 마지막 성공(ok/no_data) 시각 */
    fetchedAt: tz('fetched_at'),
    /** 마지막 시도 시각 (성공·실패 모두) */
    attemptedAt: tz('attempted_at').notNull(),
    /** 연속 실패 수 (성공하면 0). 스케줄러 재시도 간격 계산에 쓴다 */
    consecutiveFailures: smallint('consecutive_failures').notNull().default(0),
    /** 관리자 전용: 마지막 실패의 짧은 오류 분류 (메시지·본문 없음) */
    lastErrorClass: text('last_error_class'),
    /** 관리자 전용: 마지막 실패의 OpenDART status 코드 */
    lastDartStatus: text('last_dart_status'),
    updatedAt: tz('updated_at').notNull(),
  },
  (t) => [
    primaryKey({
      name: 'fin_full_statement_pk',
      columns: [t.corpCode, t.bsnsYear, t.reprtCode, t.fsDiv],
    }),
    check('fin_full_statement_corp_code_chk', sql`${t.corpCode} ~ '^[0-9]{8}$'`),
    check('fin_full_statement_bsns_year_chk', sql`${t.bsnsYear} BETWEEN 2000 AND 2100`),
    check(
      'fin_full_statement_reprt_code_chk',
      sql`${t.reprtCode} IN ('11011', '11012', '11013', '11014')`,
    ),
    check('fin_full_statement_fs_div_chk', sql`${t.fsDiv} IN ('CFS', 'OFS')`),
    check('fin_full_statement_status_chk', sql`${t.status} IN ('ok', 'no_data', 'failed')`),
    check(
      'fin_full_statement_rcept_no_chk',
      sql`${t.rceptNo} IS NULL OR ${t.rceptNo} ~ '^[0-9]{14}$'`,
    ),
    check('fin_full_statement_ok_rcept_chk', sql`${t.status} <> 'ok' OR ${t.rceptNo} IS NOT NULL`),
    check(
      'fin_full_statement_currency_chk',
      sql`${t.currency} IS NULL OR ${t.currency} ~ '^[A-Z]{3}$'`,
    ),
    check('fin_full_statement_rows_chk', sql`jsonb_typeof(${t.rows}) = 'array'`),
    check(
      'fin_full_statement_counts_chk',
      sql`${t.rowCount} >= 0 AND ${t.mainRowCount} >= 0 AND ${t.nonstandardCount} >= 0 AND ${t.rejectedCount} >= 0 AND ${t.consecutiveFailures} >= 0`,
    ),
  ],
);

/**
 * 전체 재무제표 응답 원본 (파싱된 JSON 객체 그대로). rcept_no 별 1행 — 정정 공시는 새 버전 행을 더한다.
 * 같은 접수번호를 다시 받으면 본문이 달라졌을 때만 body 를 바꾸고 last_seen_at 을 옮긴다. 무기한 보관한다 (U2).
 * 어떤 화면·API 도 이 테이블을 읽지 않는다 (ADR-047)
 */
export const finRawStatement = pgTable(
  'fin_raw_statement',
  {
    corpCode: char('corp_code', { length: 8 }).notNull(),
    bsnsYear: smallint('bsns_year').notNull(),
    reprtCode: char('reprt_code', { length: 5 }).$type<FinReprtCode>().notNull(),
    fsDiv: char('fs_div', { length: 3 }).$type<FinFsDiv>().notNull(),
    rceptNo: char('rcept_no', { length: 14 }).notNull(),
    /** 파싱된 응답 객체 ({ status, message, list: [...] }) */
    body: jsonb('body').$type<unknown>().notNull(),
    /** JSON.stringify(body) 의 UTF-8 바이트 수 */
    bodyBytes: integer('body_bytes').notNull(),
    firstSeenAt: tz('first_seen_at').notNull(),
    lastSeenAt: tz('last_seen_at').notNull(),
  },
  (t) => [
    primaryKey({
      name: 'fin_raw_statement_pk',
      columns: [t.corpCode, t.bsnsYear, t.reprtCode, t.fsDiv, t.rceptNo],
    }),
    check('fin_raw_statement_corp_code_chk', sql`${t.corpCode} ~ '^[0-9]{8}$'`),
    check('fin_raw_statement_bsns_year_chk', sql`${t.bsnsYear} BETWEEN 2000 AND 2100`),
    check(
      'fin_raw_statement_reprt_code_chk',
      sql`${t.reprtCode} IN ('11011', '11012', '11013', '11014')`,
    ),
    check('fin_raw_statement_fs_div_chk', sql`${t.fsDiv} IN ('CFS', 'OFS')`),
    check('fin_raw_statement_rcept_no_chk', sql`${t.rceptNo} ~ '^[0-9]{14}$'`),
    check('fin_raw_statement_body_chk', sql`jsonb_typeof(${t.body}) = 'object'`),
    check('fin_raw_statement_body_bytes_chk', sql`${t.bodyBytes} >= 0`),
  ],
);

export type FinKeyAccountRow = typeof finKeyAccount.$inferSelect;
export type FinFullStatementRow = typeof finFullStatement.$inferSelect;
export type FinRawStatementRow = typeof finRawStatement.$inferSelect;
export type FinLoadPeriodRow = typeof finLoadPeriod.$inferSelect;

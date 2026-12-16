// 지분·주주 데이터 (P4-M1, 0013). 관심 회사의 OpenDART 지분 공시를 받아 쌓는다.
// - own_source_state: 회사 단위 출처(majorstock·d001_list)의 적재 상태
// - own_major_holding: 대량보유 상황보고(majorstock) 행. 응답에서 빠져도 지우지 않고 쌓는다 (ADR-116).
//   정정으로 대체된 원본은 superseded_at 으로만 표시한다 (되돌릴 수 있고 지우지 않는다)
// - own_filing_meta: 이전 5% 보고(list.json D001) 메타데이터만 (수치 없음)
// - own_period_report: 기간 단위 출처(hyslr·hyslr_chg·stock_tot) 응답 1건당 머리 1행 (상태·출처 접수번호·내용 해시)
// - own_holder / own_holder_change / own_share_total: 기간 단위 출처의 행. 머리 내용이 바뀔 때만 통째로 바꾼다
// 규칙
// - 지분 수는 정확 정수(bigint), 지분율은 정확 소수(numeric, 자릿수 제한 없음 → 보고된 소수 자릿수 유지).
//   drizzle 은 numeric 을 문자열로 돌려준다. 부동소수점을 쓰지 않는다 ('-'·빈 값·해석 불가는 null, 0 으로 바꾸지 않는다)
// - corp 에 FK 를 두지 않는다 (0011·0012 와 같은 방식). 보조 인덱스도 없다: 모든 읽기는 PK 또는 corp_code 로 시작하는 PK 앞부분
// - raw 는 원래 행 객체 (문자열 값만, 저장 불가 문자 정리). 감사·각주 표시·재해석용이며 jsonb 객체여야 한다
// - last_error_class·last_dart_status·consecutive_failures 는 관리자 전용 진단이다 (ADR-047)
// 주의: drizzle-kit 이 이 파일을 직접 로드하므로 '@/...' 별칭 대신 상대 경로만 사용한다.

import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  char,
  check,
  date,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';
import type { OwnCorpSource, OwnPeriodSource, OwnStatus } from '../../lib/ownership';

export type { OwnCorpSource, OwnPeriodSource, OwnStatus };

const tz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const big = (name: string) => bigint(name, { mode: 'bigint' });
/** 정확 소수 (문자열). 자릿수 제한 없음 */
const dec = (name: string) => numeric(name);

/** 회사 단위 출처(majorstock·d001_list)의 적재 상태. (회사, 출처)당 1행 */
export const ownSourceState = pgTable(
  'own_source_state',
  {
    corpCode: char('corp_code', { length: 8 }).notNull(),
    source: text('source').$type<OwnCorpSource>().notNull(),
    /** ok | no_data(013 또는 빈 목록) | failed(한 번도 성공하지 못한 채 실패) */
    status: text('status').$type<OwnStatus>().notNull(),
    /** 마지막 성공 응답에서 저장한 행 수 */
    rowCount: integer('row_count').notNull().default(0),
    /** 마지막 성공 응답에서 버린 행 + 해석하지 못한 값 수 */
    rejectedCount: integer('rejected_count').notNull().default(0),
    /** 마지막 성공(ok/no_data) 시각 */
    fetchedAt: tz('fetched_at'),
    /** 마지막 시도 시각 (성공·실패 모두) */
    attemptedAt: tz('attempted_at').notNull(),
    consecutiveFailures: smallint('consecutive_failures').notNull().default(0),
    /** 관리자 전용: 마지막 실패의 짧은 오류 분류 */
    lastErrorClass: text('last_error_class'),
    /** 관리자 전용: 마지막 실패의 OpenDART status 코드 */
    lastDartStatus: text('last_dart_status'),
    /** 내용(status·개수)이 바뀔 때만 움직인다 */
    updatedAt: tz('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ name: 'own_source_state_pk', columns: [t.corpCode, t.source] }),
    check('own_source_state_corp_code_chk', sql`${t.corpCode} ~ '^[0-9]{8}$'`),
    check('own_source_state_source_chk', sql`${t.source} IN ('majorstock', 'd001_list')`),
    check('own_source_state_status_chk', sql`${t.status} IN ('ok', 'no_data', 'failed')`),
    check(
      'own_source_state_counts_chk',
      sql`${t.rowCount} >= 0 AND ${t.rejectedCount} >= 0 AND ${t.consecutiveFailures} >= 0`,
    ),
    check(
      'own_source_state_error_class_chk',
      sql`${t.lastErrorClass} IS NULL OR ${t.lastErrorClass} ~ '^[a-z0-9_]{1,40}$'`,
    ),
    check(
      'own_source_state_dart_status_chk',
      sql`${t.lastDartStatus} IS NULL OR ${t.lastDartStatus} ~ '^[0-9]{3}$'`,
    ),
  ],
);

/** 대량보유 상황보고(majorstock.json) 행. (회사, 접수번호)당 1행, 지우지 않는다 */
export const ownMajorHolding = pgTable(
  'own_major_holding',
  {
    corpCode: char('corp_code', { length: 8 }).notNull(),
    rceptNo: char('rcept_no', { length: 14 }).notNull(),
    rceptDt: date('rcept_dt', { mode: 'string' }).notNull(),
    /** 보고 구분 (일반/약식, 공백 정규화) */
    reportTp: text('report_tp'),
    /** 대표 보고자 (원문 그대로, 저장 불가 문자만 정리) */
    repror: text('repror').notNull(),
    /** 대표 보고자 D4 키 (holderNameKey) */
    reprorKey: text('repror_key').notNull(),
    /** 보유 주식 수 */
    stkqy: big('stkqy'),
    /** 보유 주식 증감 (부호 있음) */
    stkqyIrds: big('stkqy_irds'),
    /** 보유 비율 (%) */
    stkrt: dec('stkrt'),
    /** 보유 비율 증감 (%p, 부호 있음) */
    stkrtIrds: dec('stkrt_irds'),
    /** 주요 계약 주식 수 */
    ctrStkqy: big('ctr_stkqy'),
    /** 주요 계약 비율 (%) */
    ctrStkrt: dec('ctr_stkrt'),
    /** 보고 사유 (최대 2000자) */
    reportResn: text('report_resn'),
    /** 해석하지 못해 null 로 둔 값 수 */
    rejectedFields: smallint('rejected_fields').notNull().default(0),
    /** 원래 행 객체 (문자열 값만) */
    raw: jsonb('raw').$type<Record<string, string>>().notNull(),
    /** 응답이 덮는 기간 안에서 응답에서 빠진 행 (정정으로 대체되었거나 철회). 다시 나타나면 null 로 되돌린다 */
    supersededAt: tz('superseded_at'),
    firstSeenAt: tz('first_seen_at').notNull(),
    /** 내용이 바뀔 때만 움직인다 */
    updatedAt: tz('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ name: 'own_major_holding_pk', columns: [t.corpCode, t.rceptNo] }),
    check('own_major_holding_corp_code_chk', sql`${t.corpCode} ~ '^[0-9]{8}$'`),
    check('own_major_holding_rcept_no_chk', sql`${t.rceptNo} ~ '^[0-9]{14}$'`),
    check(
      'own_major_holding_report_resn_chk',
      sql`${t.reportResn} IS NULL OR char_length(${t.reportResn}) <= 2000`,
    ),
    check('own_major_holding_rejected_chk', sql`${t.rejectedFields} >= 0`),
    check('own_major_holding_raw_chk', sql`jsonb_typeof(${t.raw}) = 'object'`),
  ],
);

/** 이전 5% 보고(list.json D001, 최종보고서만) 메타데이터. (회사, 접수번호)당 1행, 지우지 않는다 */
export const ownFilingMeta = pgTable(
  'own_filing_meta',
  {
    corpCode: char('corp_code', { length: 8 }).notNull(),
    rceptNo: char('rcept_no', { length: 14 }).notNull(),
    rceptDt: date('rcept_dt', { mode: 'string' }).notNull(),
    /** 목록의 보고서명 (원문, 저장 불가 문자만 정리) */
    reportNm: text('report_nm').notNull(),
    /** 접두([기재정정] 등)를 뺀 기본 이름 (normalizeReportName) */
    baseReportNm: text('base_report_nm').notNull(),
    isAmendment: boolean('is_amendment').notNull(),
    /** 제출인 */
    flrNm: text('flr_nm'),
    /** 전체 목록을 받았는데 빠진 행 (정정으로 대체됨). 다시 나타나면 null */
    supersededAt: tz('superseded_at'),
    firstSeenAt: tz('first_seen_at').notNull(),
    updatedAt: tz('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ name: 'own_filing_meta_pk', columns: [t.corpCode, t.rceptNo] }),
    check('own_filing_meta_corp_code_chk', sql`${t.corpCode} ~ '^[0-9]{8}$'`),
    check('own_filing_meta_rcept_no_chk', sql`${t.rceptNo} ~ '^[0-9]{14}$'`),
  ],
);

/** 기간 단위 출처 응답의 머리. (회사, 출처, 사업연도, 보고서)당 1행 */
export const ownPeriodReport = pgTable(
  'own_period_report',
  {
    corpCode: char('corp_code', { length: 8 }).notNull(),
    source: text('source').$type<OwnPeriodSource>().notNull(),
    bsnsYear: smallint('bsns_year').notNull(),
    reprtCode: char('reprt_code', { length: 5 }).notNull(),
    status: text('status').$type<OwnStatus>().notNull(),
    /** 응답 행의 최신 접수번호 (ok 이면 필수) */
    rceptNo: char('rcept_no', { length: 14 }),
    /** 결산 기준일 */
    stlmDt: date('stlm_dt', { mode: 'string' }),
    rowCount: smallint('row_count').notNull().default(0),
    rejectedCount: smallint('rejected_count').notNull().default(0),
    /** 정규화 행의 sha256 (ok 이면 필수). 같으면 행 테이블을 건드리지 않는다 */
    contentSha256: char('content_sha256', { length: 64 }),
    fetchedAt: tz('fetched_at'),
    attemptedAt: tz('attempted_at').notNull(),
    consecutiveFailures: smallint('consecutive_failures').notNull().default(0),
    lastErrorClass: text('last_error_class'),
    lastDartStatus: text('last_dart_status'),
    updatedAt: tz('updated_at').notNull(),
  },
  (t) => [
    primaryKey({
      name: 'own_period_report_pk',
      columns: [t.corpCode, t.source, t.bsnsYear, t.reprtCode],
    }),
    check('own_period_report_corp_code_chk', sql`${t.corpCode} ~ '^[0-9]{8}$'`),
    check('own_period_report_source_chk', sql`${t.source} IN ('hyslr', 'hyslr_chg', 'stock_tot')`),
    check('own_period_report_bsns_year_chk', sql`${t.bsnsYear} BETWEEN 2000 AND 2100`),
    check(
      'own_period_report_reprt_code_chk',
      sql`${t.reprtCode} IN ('11011', '11012', '11013', '11014')`,
    ),
    check('own_period_report_status_chk', sql`${t.status} IN ('ok', 'no_data', 'failed')`),
    check(
      'own_period_report_rcept_no_chk',
      sql`${t.rceptNo} IS NULL OR ${t.rceptNo} ~ '^[0-9]{14}$'`,
    ),
    check(
      'own_period_report_sha_chk',
      sql`${t.contentSha256} IS NULL OR ${t.contentSha256} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      'own_period_report_ok_chk',
      sql`${t.status} <> 'ok' OR (${t.rceptNo} IS NOT NULL AND ${t.contentSha256} IS NOT NULL)`,
    ),
    check(
      'own_period_report_counts_chk',
      sql`${t.rowCount} >= 0 AND ${t.rejectedCount} >= 0 AND ${t.consecutiveFailures} >= 0`,
    ),
    check(
      'own_period_report_error_class_chk',
      sql`${t.lastErrorClass} IS NULL OR ${t.lastErrorClass} ~ '^[a-z0-9_]{1,40}$'`,
    ),
    check(
      'own_period_report_dart_status_chk',
      sql`${t.lastDartStatus} IS NULL OR ${t.lastDartStatus} ~ '^[0-9]{3}$'`,
    ),
  ],
);

/** 최대주주 현황(hyslrSttus.json) 행. seq 는 응답 순서 (0부터) */
export const ownHolder = pgTable(
  'own_holder',
  {
    corpCode: char('corp_code', { length: 8 }).notNull(),
    bsnsYear: smallint('bsns_year').notNull(),
    reprtCode: char('reprt_code', { length: 5 }).notNull(),
    seq: smallint('seq').notNull(),
    rceptNo: char('rcept_no', { length: 14 }).notNull(),
    /** 성명 (원문) */
    nm: text('nm').notNull(),
    /** 성명 D4 키 (holderNameKey) */
    nmKey: text('nm_key').notNull(),
    /** 관계 (공백·줄바꿈 정규화) */
    relate: text('relate'),
    /** 주식 종류 (공백·줄바꿈 정규화) */
    stockKnd: text('stock_knd'),
    /** 계·합계·소계 행 */
    isTotal: boolean('is_total').notNull(),
    bsisPosesnStockCo: big('bsis_posesn_stock_co'),
    bsisPosesnStockQotaRt: dec('bsis_posesn_stock_qota_rt'),
    trmendPosesnStockCo: big('trmend_posesn_stock_co'),
    trmendPosesnStockQotaRt: dec('trmend_posesn_stock_qota_rt'),
    rm: text('rm'),
    raw: jsonb('raw').$type<Record<string, string>>().notNull(),
  },
  (t) => [
    primaryKey({
      name: 'own_holder_pk',
      columns: [t.corpCode, t.bsnsYear, t.reprtCode, t.seq],
    }),
    check('own_holder_corp_code_chk', sql`${t.corpCode} ~ '^[0-9]{8}$'`),
    check('own_holder_bsns_year_chk', sql`${t.bsnsYear} BETWEEN 2000 AND 2100`),
    check('own_holder_reprt_code_chk', sql`${t.reprtCode} IN ('11011', '11012', '11013', '11014')`),
    check('own_holder_seq_chk', sql`${t.seq} >= 0`),
    check('own_holder_rcept_no_chk', sql`${t.rceptNo} ~ '^[0-9]{14}$'`),
    check('own_holder_raw_chk', sql`jsonb_typeof(${t.raw}) = 'object'`),
  ],
);

/** 최대주주 변동현황(hyslrChgSttus.json) 행. 자연 키가 없어 머리 단위로 통째로 바꾼다 */
export const ownHolderChange = pgTable(
  'own_holder_change',
  {
    corpCode: char('corp_code', { length: 8 }).notNull(),
    bsnsYear: smallint('bsns_year').notNull(),
    reprtCode: char('reprt_code', { length: 5 }).notNull(),
    seq: smallint('seq').notNull(),
    rceptNo: char('rcept_no', { length: 14 }).notNull(),
    /** 변동일 */
    changeOn: date('change_on', { mode: 'string' }),
    /** 최대주주명 */
    mxmmShrholdrNm: text('mxmm_shrholdr_nm'),
    posesnStockCo: big('posesn_stock_co'),
    qotaRt: dec('qota_rt'),
    /** 변동 원인 */
    changeCause: text('change_cause'),
    rm: text('rm'),
    raw: jsonb('raw').$type<Record<string, string>>().notNull(),
  },
  (t) => [
    primaryKey({
      name: 'own_holder_change_pk',
      columns: [t.corpCode, t.bsnsYear, t.reprtCode, t.seq],
    }),
    check('own_holder_change_corp_code_chk', sql`${t.corpCode} ~ '^[0-9]{8}$'`),
    check('own_holder_change_bsns_year_chk', sql`${t.bsnsYear} BETWEEN 2000 AND 2100`),
    check(
      'own_holder_change_reprt_code_chk',
      sql`${t.reprtCode} IN ('11011', '11012', '11013', '11014')`,
    ),
    check('own_holder_change_seq_chk', sql`${t.seq} >= 0`),
    check('own_holder_change_rcept_no_chk', sql`${t.rceptNo} ~ '^[0-9]{14}$'`),
    check('own_holder_change_raw_chk', sql`jsonb_typeof(${t.raw}) = 'object'`),
  ],
);

/** 주식의 총수(stockTotqySttus.json) 행 (구분 se: 보통주/우선주/합계 등) */
export const ownShareTotal = pgTable(
  'own_share_total',
  {
    corpCode: char('corp_code', { length: 8 }).notNull(),
    bsnsYear: smallint('bsns_year').notNull(),
    reprtCode: char('reprt_code', { length: 5 }).notNull(),
    seq: smallint('seq').notNull(),
    rceptNo: char('rcept_no', { length: 14 }).notNull(),
    /** 구분 (공백 정규화) */
    se: text('se').notNull(),
    /** 발행할 주식의 총수 */
    isuStockTotqy: big('isu_stock_totqy'),
    /** 현재까지 발행한 주식의 총수 */
    nowToIsuStockTotqy: big('now_to_isu_stock_totqy'),
    /** 현재까지 감소한 주식의 총수 */
    nowToDcrsStockTotqy: big('now_to_dcrs_stock_totqy'),
    /** 감자 */
    redc: big('redc'),
    /** 이익소각 */
    profitIncnr: big('profit_incnr'),
    /** 상환주식의 상환 */
    rdmstkRepy: big('rdmstk_repy'),
    /** 기타 */
    etc: big('etc'),
    /** 발행주식의 총수 */
    istcTotqy: big('istc_totqy'),
    /** 자기주식수 */
    tesstkCo: big('tesstk_co'),
    /** 유통주식수 */
    distbStockCo: big('distb_stock_co'),
    raw: jsonb('raw').$type<Record<string, string>>().notNull(),
  },
  (t) => [
    primaryKey({
      name: 'own_share_total_pk',
      columns: [t.corpCode, t.bsnsYear, t.reprtCode, t.seq],
    }),
    check('own_share_total_corp_code_chk', sql`${t.corpCode} ~ '^[0-9]{8}$'`),
    check('own_share_total_bsns_year_chk', sql`${t.bsnsYear} BETWEEN 2000 AND 2100`),
    check(
      'own_share_total_reprt_code_chk',
      sql`${t.reprtCode} IN ('11011', '11012', '11013', '11014')`,
    ),
    check('own_share_total_seq_chk', sql`${t.seq} >= 0`),
    check('own_share_total_rcept_no_chk', sql`${t.rceptNo} ~ '^[0-9]{14}$'`),
    check('own_share_total_raw_chk', sql`jsonb_typeof(${t.raw}) = 'object'`),
  ],
);

export type OwnSourceStateRow = typeof ownSourceState.$inferSelect;
export type OwnMajorHoldingRow = typeof ownMajorHolding.$inferSelect;
export type OwnFilingMetaRow = typeof ownFilingMeta.$inferSelect;
export type OwnPeriodReportRow = typeof ownPeriodReport.$inferSelect;
export type OwnHolderRow = typeof ownHolder.$inferSelect;
export type OwnHolderChangeRow = typeof ownHolderChange.$inferSelect;
export type OwnShareTotalRow = typeof ownShareTotal.$inferSelect;

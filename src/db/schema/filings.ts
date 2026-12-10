// 공시(filing)와 폴링 실행 상태 테이블.
// 주의: drizzle-kit 이 이 파일을 직접 로드하므로 '@/...' 별칭 대신 상대 경로만 사용한다.

import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  char,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';
import type { CorpCls } from './master';
import { corp } from './master';

const tz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const POLL_RUN_KINDS = ['scheduled', 'manual', 'backfill'] as const;
export type PollRunKind = (typeof POLL_RUN_KINDS)[number];

export const POLL_RUN_STATUSES = [
  'running',
  'success',
  'partial',
  'halted',
  'maintenance',
  'failed',
] as const;
export type PollRunStatus = (typeof POLL_RUN_STATUSES)[number];

/**
 * 공시 행의 출처 (P2-M1, 0007).
 * - list: Phase 1 수집(폴링·백필)이 목록에서 본 공시. /feed 에 보인다.
 * - report_discovery: 사업보고서 탐색(report.discover)만 넣은 숨은 공시. /feed 에 보이지 않으며,
 *   이후 폴링·백필이 같은 rcept_no 를 보면 list 로 승격된다(src/core/ingestion/persist.ts).
 */
export const FILING_ORIGINS = ['list', 'report_discovery'] as const;
export type FilingOrigin = (typeof FILING_ORIGINS)[number];

/** 폴링 실행 1회 (정기/수동/백필) */
export const pollRun = pgTable(
  'poll_run',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    kind: text('kind').$type<PollRunKind>().notNull(),
    /** 정기 폴링의 스케줄 슬롯 시작 시각 */
    slotStart: tz('slot_start'),
    startedAt: tz('started_at').notNull(),
    finishedAt: tz('finished_at'),
    status: text('status').$type<PollRunStatus>().notNull().default('running'),
  },
  (t) => [
    check('poll_run_kind_chk', sql`${t.kind} in ('scheduled', 'manual', 'backfill')`),
    check(
      'poll_run_status_chk',
      sql`${t.status} in ('running', 'success', 'partial', 'halted', 'maintenance', 'failed')`,
    ),
    index('poll_run_started_idx').on(t.startedAt.desc()),
  ],
);

/**
 * 공시 1건. rcept_dt 는 API 응답 값을 그대로 쓰며 rcept_no 에서 유도하지 않는다(ADR-016).
 * report_nm 은 원문(패딩 포함) 그대로, 분류는 base_report_nm 으로 한다(ADR-014).
 */
export const filing = pgTable(
  'filing',
  {
    rceptNo: char('rcept_no', { length: 14 }).primaryKey(),
    corpCode: char('corp_code', { length: 8 }).notNull(),
    corpName: text('corp_name').notNull(),
    /** corp.stock_code 와 같은 형식: 영숫자 6자(대문자), 비상장사는 null (공백 값은 수집 시 null 로 정규화) */
    stockCode: char('stock_code', { length: 6 }),
    corpCls: char('corp_cls', { length: 1 }).$type<CorpCls>(),
    /** API 원문 report_nm */
    reportNm: text('report_nm').notNull(),
    /** 패딩 뒤 자유 텍스트 접미 (예: '(배당기준일 변경 안내)') */
    reportNmDetail: text('report_nm_detail'),
    /** 대괄호 접두를 제거하고 공백을 정규화한 기본 이름 (분류 기준) */
    baseReportNm: text('base_report_nm').notNull(),
    /** 대괄호 접두 목록 (예: {기재정정}) */
    prefixes: text('prefixes')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    isAmendment: boolean('is_amendment').notNull().default(false),
    /** 정정 공시의 추정 원본 (휴리스틱) */
    originalRceptNo: char('original_rcept_no', { length: 14 }),
    category: text('category').notNull(),
    classifierVersion: integer('classifier_version').notNull(),
    flrNm: text('flr_nm'),
    rceptDt: date('rcept_dt', { mode: 'string' }).notNull(),
    rm: text('rm'),
    isBackfill: boolean('is_backfill').notNull().default(false),
    firstSeenAt: tz('first_seen_at').notNull(),
    firstSeenPollRunId: bigint('first_seen_poll_run_id', { mode: 'number' }).references(
      () => pollRun.id,
      { onDelete: 'set null' },
    ),
    /** list.json 항목 원본 */
    raw: jsonb('raw').$type<Record<string, unknown>>().notNull(),
    /** 행의 출처. 피드에는 origin = 'list' 만 보인다 (P2-M1, FILING_ORIGINS) */
    origin: text('origin').$type<FilingOrigin>().notNull().default('list'),
  },
  (t) => [
    check('filing_rcept_no_chk', sql`${t.rceptNo} ~ '^[0-9]{14}$'`),
    check('filing_corp_code_chk', sql`${t.corpCode} ~ '^[0-9]{8}$'`),
    check('filing_stock_code_chk', sql`${t.stockCode} is null or ${t.stockCode} ~ '^[0-9A-Z]{6}$'`),
    check('filing_corp_cls_chk', sql`${t.corpCls} is null or ${t.corpCls} in ('Y', 'K', 'N', 'E')`),
    check(
      'filing_original_rcept_no_chk',
      sql`${t.originalRceptNo} is null or ${t.originalRceptNo} ~ '^[0-9]{14}$'`,
    ),
    check('filing_origin_chk', sql`${t.origin} in ('list', 'report_discovery')`),
    index('filing_feed_idx').on(t.rceptDt.desc(), t.rceptNo.desc()),
    index('filing_corp_feed_idx').on(t.corpCode, t.rceptDt.desc(), t.rceptNo.desc()),
    index('filing_corp_base_nm_idx').on(t.corpCode, t.baseReportNm, t.rceptNo),
    index('filing_category_idx').on(t.category),
    // poll_run 삭제 시 ON DELETE SET NULL 이 filing 을 전체 스캔하지 않도록
    index('filing_first_seen_poll_run_idx').on(t.firstSeenPollRunId),
  ],
);

/** 폴링 실행 내 회사별 결과 */
export const pollCompanyRun = pgTable(
  'poll_company_run',
  {
    pollRunId: bigint('poll_run_id', { mode: 'number' })
      .notNull()
      .references(() => pollRun.id, { onDelete: 'cascade' }),
    corpCode: char('corp_code', { length: 8 }).notNull(),
    status: text('status').notNull(),
    pages: integer('pages').notNull().default(0),
    itemsSeen: integer('items_seen').notNull().default(0),
    itemsNew: integer('items_new').notNull().default(0),
    attempts: integer('attempts').notNull().default(0),
    errorClass: text('error_class'),
    dartStatus: text('dart_status'),
    startedAt: tz('started_at'),
    finishedAt: tz('finished_at'),
  },
  (t) => [
    primaryKey({ columns: [t.pollRunId, t.corpCode] }),
    index('poll_company_run_corp_idx').on(t.corpCode),
  ],
);

/** 회사별 최근 폴링 상태 (상태 화면 표시용) */
export const companyPollState = pgTable('company_poll_state', {
  corpCode: char('corp_code', { length: 8 })
    .primaryKey()
    .references(() => corp.corpCode),
  lastSuccessAt: tz('last_success_at'),
  lastAttemptAt: tz('last_attempt_at'),
  lastErrorClass: text('last_error_class'),
  lastDartStatus: text('last_dart_status'),
  consecutiveFailures: integer('consecutive_failures').notNull().default(0),
});

export type FilingRow = typeof filing.$inferSelect;
export type PollRunRow = typeof pollRun.$inferSelect;
export type CompanyPollStateRow = typeof companyPollState.$inferSelect;

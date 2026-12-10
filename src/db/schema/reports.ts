// 사업보고서 색인 대상(report)과 회사별 탐색 상태(report_discovery_state) (P2-M1, 0007).
// 청크·임베딩 테이블은 청크 구조를 정하는 P2-M2 에서 추가한다.
// 주의: drizzle-kit 이 이 파일을 직접 로드하므로 '@/...' 별칭 대신 상대 경로만 사용한다.

import { sql } from 'drizzle-orm';
import {
  bigserial,
  boolean,
  char,
  check,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { filingDocument } from './documents';
import { corp } from './master';

const tz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/**
 * 보고서 색인 상태 (닫힌 집합, P2-7).
 * P2-M1 은 waiting_source·queued·failed 만 쓴다. indexing·ready 는 P2-M2 용으로 미리 CHECK 에 둔다.
 * 원문 수집의 세부 상태(pending/deferred_cap)는 filing_document.status 에 남는다.
 */
export const REPORT_INDEX_STATUSES = [
  'waiting_source',
  'queued',
  'indexing',
  'ready',
  'failed',
] as const;
export type ReportIndexStatus = (typeof REPORT_INDEX_STATUSES)[number];

/** 사업보고서 1개 버전 (원본·정정마다 1행). 회사·사업연도마다 현재 버전(is_current)은 최대 1개다 (P2-2). */
export const report = pgTable(
  'report',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    /** 원문 행이 반드시 있도록 filing_document 를 참조한다 (CASCADE 없음, 다른 원문 FK 와 같다) */
    rceptNo: char('rcept_no', { length: 14 })
      .notNull()
      .unique('report_rcept_no_uq')
      .references(() => filingDocument.rceptNo),
    corpCode: char('corp_code', { length: 8 }).notNull(),
    /** 사업연도 말 (예: '2025.12') */
    fiscalPeriod: char('fiscal_period', { length: 7 }).notNull(),
    isCurrent: boolean('is_current').notNull().default(true),
    indexStatus: text('index_status')
      .$type<ReportIndexStatus>()
      .notNull()
      .default('waiting_source'),
    /** 고정 오류 코드만 (DocumentErrorCode, 추출·압축 해제 코드). DB CHECK 없음 (filing_document.error 와 같은 규칙) */
    errorCode: text('error_code'),
    discoveredAt: tz('discovered_at').notNull(),
    updatedAt: tz('updated_at').notNull(),
    supersededAt: tz('superseded_at'),
  },
  (t) => [
    check('report_corp_code_chk', sql`${t.corpCode} ~ '^[0-9]{8}$'`),
    check('report_fiscal_period_chk', sql`${t.fiscalPeriod} ~ '^[0-9]{4}\\.(0[1-9]|1[0-2])$'`),
    check(
      'report_index_status_chk',
      sql`${t.indexStatus} in ('waiting_source', 'queued', 'indexing', 'ready', 'failed')`,
    ),
    // 회사·사업연도마다 현재 버전 1개 (P2-2)
    uniqueIndex('report_current_uq')
      .on(t.corpCode, t.fiscalPeriod)
      .where(sql`${t.isCurrent}`),
  ],
);

/** 회사별 사업보고서 탐색 기록 (스케줄러 스윕의 트리거·재시도 간격 판단용) */
export const reportDiscoveryState = pgTable(
  'report_discovery_state',
  {
    corpCode: char('corp_code', { length: 8 })
      .primaryKey()
      .references(() => corp.corpCode),
    lastAttemptAt: tz('last_attempt_at'),
    lastSuccessAt: tz('last_success_at'),
    lastErrorClass: text('last_error_class'),
    consecutiveFailures: integer('consecutive_failures').notNull().default(0),
  },
  (t) => [
    check('report_discovery_state_consecutive_failures_chk', sql`${t.consecutiveFailures} >= 0`),
  ],
);

export type ReportRow = typeof report.$inferSelect;
export type ReportDiscoveryStateRow = typeof reportDiscoveryState.$inferSelect;

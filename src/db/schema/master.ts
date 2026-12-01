// 회사 마스터(corpCode.xml) 테이블.
// 주의: drizzle-kit 이 이 파일을 직접 로드하므로 '@/...' 별칭 대신 상대 경로만 사용한다.

import { sql } from 'drizzle-orm';
import {
  bigserial,
  char,
  check,
  date,
  index,
  integer,
  pgTable,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

const tz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** 시장 구분 (list.json 의 corp_cls): Y=유가증권, K=코스닥, N=코넥스, E=기타 */
export const CORP_CLS_VALUES = ['Y', 'K', 'N', 'E'] as const;
export type CorpCls = (typeof CORP_CLS_VALUES)[number];

/**
 * 회사 마스터. corpCode.xml 에는 시장 구분이 없으므로 corp_cls 는 list.json 응답에서
 * 나중에 채운다(ADR-013). stock_code 는 영숫자 6자(대문자), 비상장사는 null.
 */
export const corp = pgTable(
  'corp',
  {
    corpCode: char('corp_code', { length: 8 }).primaryKey(),
    corpName: text('corp_name').notNull(),
    corpNameEng: text('corp_name_eng'),
    stockCode: char('stock_code', { length: 6 }),
    corpCls: char('corp_cls', { length: 1 }).$type<CorpCls>(),
    /** corpCode.xml 의 modify_date (KST 날짜) */
    modifyDate: date('modify_date', { mode: 'string' }),
    firstSeenAt: tz('first_seen_at').notNull().defaultNow(),
    /** 동기화로 행이 삽입되거나 내용이 바뀐 마지막 시각 (내용이 같으면 갱신하지 않는다 — AC2) */
    lastSeenAt: tz('last_seen_at').notNull().defaultNow(),
  },
  (t) => [
    check('corp_corp_code_chk', sql`${t.corpCode} ~ '^[0-9]{8}$'`),
    check('corp_stock_code_chk', sql`${t.stockCode} is null or ${t.stockCode} ~ '^[0-9A-Z]{6}$'`),
    check('corp_corp_cls_chk', sql`${t.corpCls} is null or ${t.corpCls} in ('Y', 'K', 'N', 'E')`),
    index('corp_stock_code_idx').on(t.stockCode),
    // 회사명 부분 일치(ILIKE '%q%') 검색용 트라이그램 인덱스 (pg_trgm, 0000 마이그레이션)
    index('corp_name_trgm_idx').using('gin', t.corpName.op('gin_trgm_ops')),
  ],
);

export const CORP_MASTER_SYNC_STATUSES = ['running', 'success', 'skipped', 'failed'] as const;
export type CorpMasterSyncStatus = (typeof CORP_MASTER_SYNC_STATUSES)[number];

/** 마스터 동기화 실행 이력. 직전 성공과 sha256 이 같으면 skipped 로 기록하고 아무것도 바꾸지 않는다. */
export const corpMasterSync = pgTable(
  'corp_master_sync',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    startedAt: tz('started_at').notNull(),
    finishedAt: tz('finished_at'),
    status: text('status').$type<CorpMasterSyncStatus>().notNull(),
    /** 내려받은 ZIP 바이트의 sha256 (hex) */
    sourceSha256: char('source_sha256', { length: 64 }),
    rowsTotal: integer('rows_total'),
    inserted: integer('inserted'),
    updated: integer('updated'),
    errorCode: text('error_code'),
  },
  (t) => [
    check(
      'corp_master_sync_status_chk',
      sql`${t.status} in ('running', 'success', 'skipped', 'failed')`,
    ),
    index('corp_master_sync_status_started_idx').on(t.status, t.startedAt.desc()),
  ],
);

export type CorpRow = typeof corp.$inferSelect;
export type CorpMasterSyncRow = typeof corpMasterSync.$inferSelect;

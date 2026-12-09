// 공시 원문(document.xml ZIP)과 추출 문단.
// 주의: drizzle-kit 이 이 파일을 직접 로드하므로 '@/...' 별칭 대신 상대 경로만 사용한다.

import { sql } from 'drizzle-orm';
import {
  char,
  check,
  customType,
  foreignKey,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';
import { filing } from './filings';

const tz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** Postgres bytea ↔ Buffer */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'bytea',
});

export const FILING_DOCUMENT_STATUSES = [
  'pending',
  'fetched',
  'not_found',
  'extract_failed',
  'deferred_cap',
] as const;
export type FilingDocumentStatus = (typeof FILING_DOCUMENT_STATUSES)[number];

export const filingDocument = pgTable(
  'filing_document',
  {
    rceptNo: char('rcept_no', { length: 14 })
      .primaryKey()
      .references(() => filing.rceptNo),
    status: text('status').$type<FilingDocumentStatus>().notNull().default('pending'),
    zipSha256: char('zip_sha256', { length: 64 }),
    zipBytes: bytea('zip_bytes'),
    zipSize: integer('zip_size'),
    fetchedAt: tz('fetched_at'),
    /** 014(원문 없음) 누적 횟수 — 신규 공시 백오프 재시도용 (ADR-015) */
    notFoundAttempts: integer('not_found_attempts').notNull().default(0),
    extractorVersion: integer('extractor_version'),
    error: text('error'),
    createdAt: tz('created_at').notNull().defaultNow(),
    updatedAt: tz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check(
      'filing_document_status_chk',
      sql`${t.status} in ('pending', 'fetched', 'not_found', 'extract_failed', 'deferred_cap')`,
    ),
    check('filing_document_not_found_attempts_chk', sql`${t.notFoundAttempts} >= 0`),
  ],
);

/** ZIP 안의 파일 1개 (사업보고서는 2개 이상) */
export const documentFile = pgTable(
  'document_file',
  {
    rceptNo: char('rcept_no', { length: 14 })
      .notNull()
      .references(() => filingDocument.rceptNo, { onDelete: 'cascade' }),
    fileName: text('file_name').notNull(),
    seq: integer('seq').notNull(),
    encoding: text('encoding').notNull(),
    textSha256: char('text_sha256', { length: 64 }).notNull(),
    charCount: integer('char_count').notNull(),
  },
  (t) => [primaryKey({ columns: [t.rceptNo, t.fileName] })],
);

export const PARAGRAPH_KINDS = ['heading', 'para', 'table_row'] as const;
export type ParagraphKind = (typeof PARAGRAPH_KINDS)[number];

/** 추출 문단. 같은 바이트 + EXTRACTOR_VERSION 이면 para_id 가 결정적이다. */
export const documentParagraph = pgTable(
  'document_paragraph',
  {
    rceptNo: char('rcept_no', { length: 14 }).notNull(),
    fileName: text('file_name').notNull(),
    /** 예: p00042 */
    paraId: text('para_id').notNull(),
    seq: integer('seq').notNull(),
    kind: text('kind').$type<ParagraphKind>().notNull(),
    /** 공백 정규화된 문단 텍스트 */
    text: text('text').notNull(),
    /** 파일 정규화 텍스트 기준 오프셋 */
    charStart: integer('char_start').notNull(),
    charEnd: integer('char_end').notNull(),
    sectionPath: text('section_path')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
  },
  (t) => [
    primaryKey({ columns: [t.rceptNo, t.fileName, t.paraId] }),
    foreignKey({
      columns: [t.rceptNo, t.fileName],
      foreignColumns: [documentFile.rceptNo, documentFile.fileName],
      name: 'document_paragraph_file_fk',
    }).onDelete('cascade'),
    check('document_paragraph_kind_chk', sql`${t.kind} in ('heading', 'para', 'table_row')`),
    check(
      'document_paragraph_range_chk',
      sql`${t.charStart} >= 0 and ${t.charEnd} >= ${t.charStart}`,
    ),
  ],
);

export type FilingDocumentRow = typeof filingDocument.$inferSelect;
export type DocumentParagraphRow = typeof documentParagraph.$inferSelect;

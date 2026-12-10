// 사업보고서 색인 대상(report)과 회사별 탐색 상태(report_discovery_state) (P2-M1, 0007),
// 청크·임베딩(report_chunk)과 report 의 색인 메타데이터 열 (P2-M2, 0008).
// - 청크 1행에 임베딩 1개를 같은 행에 둔다 (청크당 임베딩 정확히 1개, P2-5). 임베딩 입력 문장은
//   heading_path·table_context·body 로 결정적으로 다시 만들므로 따로 저장하지 않는다 (src/core/reports/chunk.ts).
// - 벡터 근사 인덱스(HNSW·IVFFlat)는 두지 않는다. 질의는 보고서 1건 범위의 정확 검색이다 (ADR-054).
// 주의: drizzle-kit 이 이 파일을 직접 로드하므로 '@/...' 별칭 대신 상대 경로만 사용한다.

import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  char,
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  vector,
} from 'drizzle-orm/pg-core';
import { filingDocument } from './documents';
import { corp } from './master';

const tz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/**
 * 보고서 색인 상태 (닫힌 집합, P2-7).
 * waiting_source(원문 대기) → queued(색인 대기) → indexing(색인 중) → ready(질의 가능) / failed.
 * ready 는 모든 청크에 현재 모델의 임베딩이 있을 때만 쓴다 (report_ready_chk 가 메타데이터를 강제).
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

/** 임베딩 차원 (bge-m3, ADR-054). report_chunk.embedding 의 vector(1024) 와 같아야 한다 */
export const EMBED_DIMENSIONS = 1024;

/**
 * 색인 실패 고정 코드 (report.error_code, P2-M2). DB CHECK 없음 (P2-M1 원문 오류 코드와 같은 규칙).
 * 원문 수집 실패 코드(dart_013, zip_corrupt 등)는 그대로 쓰인다. 수동 롤백 SQL(docs/DATA_MODEL.md)이 이 목록을 쓴다
 */
export const REPORT_INDEX_ERROR_CODES = [
  'embedding_unavailable',
  'embedding_model_missing',
  'embedding_invalid_response',
  'no_text',
  'index_interrupted',
] as const;
export type ReportIndexErrorCode = (typeof REPORT_INDEX_ERROR_CODES)[number];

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
    /**
     * 고정 오류 코드만 (DocumentErrorCode, 추출·압축 해제 코드, 색인 코드 REPORT_INDEX_ERROR_CODES).
     * DB CHECK 없음 (filing_document.error 와 같은 규칙)
     */
    errorCode: text('error_code'),
    discoveredAt: tz('discovered_at').notNull(),
    updatedAt: tz('updated_at').notNull(),
    supersededAt: tz('superseded_at'),
    /** 만든 청크 수 (P2-M2). 청크를 만들기 전·무효화 후에는 null */
    chunkCount: integer('chunk_count'),
    /** 청크를 만든 청커 버전 (CHUNKER_VERSION). 다르면 청크를 다시 만든다 */
    chunkerVersion: smallint('chunker_version'),
    /** ready 색인의 임베딩 모델 (OLLAMA_EMBED_MODEL 과 글자 그대로 비교) */
    embedModel: text('embed_model'),
    /** ready 가 된 시각 */
    indexedAt: tz('indexed_at'),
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
    check('report_chunk_count_chk', sql`${t.chunkCount} IS NULL OR ${t.chunkCount} >= 0`),
    // ready 는 색인 메타데이터가 모두 있을 때만 (P2-7 의 DB 방어선)
    check(
      'report_ready_chk',
      sql`${t.indexStatus} <> 'ready' OR (${t.chunkCount} IS NOT NULL AND ${t.embedModel} IS NOT NULL AND ${t.indexedAt} IS NOT NULL)`,
    ),
  ],
);

/**
 * 사업보고서 청크 (P2-M2). 청크는 파일 1개 안의 연속된 문단 seq 범위다 (P2-4).
 * 인용 원문은 document_paragraph 를 PK 범위(para_id)로 다시 읽는다. 보고서가 지워지면 함께 지워진다.
 * 임베딩 세 열(embedding·embedding_model·embedded_at)은 모두 null 이거나 모두 값이 있다
 */
export const reportChunk = pgTable(
  'report_chunk',
  {
    reportId: bigint('report_id', { mode: 'number' })
      .notNull()
      .references(() => report.id, { onDelete: 'cascade' }),
    /** 0부터, 파일 순서(document_file.seq)를 따라 보고서 전체에서 이어지는 번호 */
    chunkNo: integer('chunk_no').notNull(),
    fileName: text('file_name').notNull(),
    /** 포함 문단 seq 범위 (양끝 포함, 같은 파일) */
    startSeq: integer('start_seq').notNull(),
    endSeq: integer('end_seq').notNull(),
    /** 제목 경로 (항목당 최대 60자) */
    headingPath: text('heading_path')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    /** 표로 시작하는 청크의 바로 앞 문단 (최대 80자). 그 밖에는 null */
    tableContext: text('table_context'),
    /** 문단 본문을 줄바꿈으로 이은 값 (인용·키워드 검색 대상) */
    body: text('body').notNull(),
    embedding: vector('embedding', { dimensions: EMBED_DIMENSIONS }),
    embeddingModel: text('embedding_model'),
    embeddedAt: tz('embedded_at'),
  },
  (t) => [
    // 보고서 범위 정확 검색용 B-tree (ADR-054)
    primaryKey({ columns: [t.reportId, t.chunkNo] }),
    // P2-M3 하이브리드 검색의 키워드 경로
    index('report_chunk_body_trgm_idx').using('gin', t.body.op('gin_trgm_ops')),
    check('report_chunk_no_chk', sql`${t.chunkNo} >= 0`),
    check('report_chunk_seq_chk', sql`${t.startSeq} >= 0 AND ${t.endSeq} >= ${t.startSeq}`),
    check('report_chunk_body_chk', sql`length(${t.body}) > 0`),
    check(
      'report_chunk_embedding_chk',
      sql`(${t.embedding} IS NULL) = (${t.embeddingModel} IS NULL) AND (${t.embedding} IS NULL) = (${t.embeddedAt} IS NULL)`,
    ),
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
export type ReportChunkRow = typeof reportChunk.$inferSelect;
export type ReportDiscoveryStateRow = typeof reportDiscoveryState.$inferSelect;

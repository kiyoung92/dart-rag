// LLM 요약, 불릿, 인용, LLM 호출 원장.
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
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { filing } from './filings';

const tz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const SUMMARY_STATUSES = [
  'queued',
  'waiting_source',
  'generating',
  'ready',
  'no_source',
  'validation_failed',
  'cap_exceeded',
  'failed',
  'disabled',
] as const;
export type SummaryStatusValue = (typeof SUMMARY_STATUSES)[number];

/** 공시당 요약 1건 (rcept_no 유니크) */
export const filingSummary = pgTable(
  'filing_summary',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    rceptNo: char('rcept_no', { length: 14 })
      .notNull()
      .references(() => filing.rceptNo),
    status: text('status').$type<SummaryStatusValue>().notNull().default('queued'),
    provider: text('provider'),
    modelRequested: text('model_requested'),
    modelUsed: text('model_used'),
    promptVersion: text('prompt_version'),
    sourceTextSha256: char('source_text_sha256', { length: 64 }),
    inputChars: integer('input_chars'),
    truncated: boolean('truncated').notNull().default(false),
    outputRaw: jsonb('output_raw'),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    stopReason: text('stop_reason'),
    errorClass: text('error_class'),
    createdAt: tz('created_at').notNull(),
    completedAt: tz('completed_at'),
  },
  (t) => [
    uniqueIndex('filing_summary_rcept_no_uq').on(t.rceptNo),
    check(
      'filing_summary_status_chk',
      sql`${t.status} in ('queued', 'waiting_source', 'generating', 'ready', 'no_source', 'validation_failed', 'cap_exceeded', 'failed', 'disabled')`,
    ),
  ],
);

export const summaryBullet = pgTable(
  'summary_bullet',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    summaryId: bigint('summary_id', { mode: 'number' })
      .notNull()
      .references(() => filingSummary.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    text: text('text').notNull(),
  },
  (t) => [uniqueIndex('summary_bullet_summary_seq_uq').on(t.summaryId, t.seq)],
);

export const CITATION_OWNER_TYPES = ['summary_bullet', 'qa_answer'] as const;
export type CitationOwnerType = (typeof CITATION_OWNER_TYPES)[number];

/**
 * 제네릭 인용. char_start/end 는 문단 기준 상대 오프셋.
 * summary_bullet(요약 글머리표)과 qa_answer(Q&A 답변 문장, P2-M3)가 쓴다. 소유자 FK 가 없으므로
 * 소유자를 지우거나 다시 저장할 때 호출부가 인용을 먼저 지운다
 */
export const citation = pgTable(
  'citation',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    ownerType: text('owner_type').$type<CitationOwnerType>().notNull(),
    ownerId: bigint('owner_id', { mode: 'number' }).notNull(),
    rceptNo: char('rcept_no', { length: 14 }).notNull(),
    fileName: text('file_name').notNull(),
    paraId: text('para_id').notNull(),
    charStart: integer('char_start').notNull(),
    charEnd: integer('char_end').notNull(),
    quote: text('quote').notNull(),
  },
  (t) => [
    check('citation_owner_type_chk', sql`${t.ownerType} in ('summary_bullet', 'qa_answer')`),
    check('citation_range_chk', sql`${t.charStart} >= 0 and ${t.charEnd} >= ${t.charStart}`),
    index('citation_owner_idx').on(t.ownerType, t.ownerId),
  ],
);

/**
 * LLM 호출 상태. 제공자 요청 직전에 pending 으로 삽입하고(AC22: 삽입이 곧 호출 예약),
 * 응답을 받으면 succeeded, 전송·타임아웃·제공자 오류면 failed 로 갱신한다.
 * (출력 검증 실패는 호출 자체는 성공이므로 succeeded — 요약 상태는 filing_summary 가 담는다)
 */
export const LLM_CALL_STATUSES = ['pending', 'succeeded', 'failed'] as const;
export type LlmCallStatus = (typeof LLM_CALL_STATUSES)[number];

/**
 * LLM 호출 용도. Phase 2 가 용도를 추가하므로 DB CHECK 로 목록을 닫지 않는다.
 * filing_summary 는 rcept_no 가 반드시 있어야 한다 (llm_call_filing_summary_rcept_chk).
 * qa_answer(P2-M3)는 질문 1건당 1행이며 qa_question.llm_call_id 가 이 행을 가리킨다. rcept_no 는 보고서의 rcept_no.
 * 일일 상한은 용도별로 따로 센다 (filing_summary 는 LLM_DAILY_CAP, qa_answer 는 QA_DAILY_CAP)
 */
export type LlmCallPurpose = 'filing_summary' | 'qa_answer';

/** LLM 호출 원장. filing_summary 용도는 rcept_no 당 1건으로 DB 에서 강제 (AC22) */
export const llmCall = pgTable(
  'llm_call',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    calledAt: tz('called_at').notNull(),
    kstDate: date('kst_date', { mode: 'string' }).notNull(),
    purpose: text('purpose').$type<LlmCallPurpose>().notNull(),
    rceptNo: char('rcept_no', { length: 14 }),
    provider: text('provider').notNull(),
    model: text('model'),
    status: text('status').$type<LlmCallStatus>().notNull(),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    errorClass: text('error_class'),
  },
  (t) => [
    // rcept_no 가 NULL 이면 부분 유니크 인덱스가 중복을 막지 못하므로 요약 호출은 rcept_no 를 필수로 한다
    check(
      'llm_call_filing_summary_rcept_chk',
      sql`${t.purpose} <> 'filing_summary' or ${t.rceptNo} is not null`,
    ),
    check('llm_call_status_chk', sql`${t.status} in ('pending', 'succeeded', 'failed')`),
    uniqueIndex('llm_call_filing_summary_uq')
      .on(t.rceptNo)
      .where(sql`${t.purpose} = 'filing_summary'`),
    index('llm_call_kst_date_purpose_idx').on(t.kstDate, t.purpose),
  ],
);

export type FilingSummaryRow = typeof filingSummary.$inferSelect;
export type LlmCallRow = typeof llmCall.$inferSelect;

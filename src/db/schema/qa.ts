// 사업보고서 Q&A 질문(qa_question)과 답변 문장(qa_answer) (P2-M3, 0009).
// - 질문 1건 = qa_question 1행. 답변은 문장마다 qa_answer 1행이고 인용은 제네릭 citation 테이블에
//   owner_type 'qa_answer', owner_id = qa_answer.id 로 저장한다 (citation 에는 소유자 FK 가 없으므로
//   저장·삭제 때 인용을 명시적으로 지운다).
// - 대기 중(queued·generating) 질문은 전체에서 최대 1건이다 (D9, P2-11). 상수 식 부분 유니크 인덱스
//   qa_question_pending_uq 가 DB 에서 강제한다.
// - LLM 호출은 llm_call(purpose 'qa_answer') 1행이고 qa_question.llm_call_id 로 연결한다 (질문당 최대 1회).
//   질문을 지워도 원장 행은 남는다 (일일 상한 집계 유지).
// - 잠금 순서: 생성 실패 트랜잭션·스윕은 llm_call → qa_question, 저장·삭제는 qa_question(FOR UPDATE) → qa_answer → citation.
// - 이 파일의 상수는 웹(라우트·읽기 모델)도 쓴다. 화면 라벨은 src/server/contracts.ts 에 같은 목록으로 둔다.
// 주의: drizzle-kit 이 이 파일을 직접 로드하므로 '@/...' 별칭 대신 상대 경로만 사용한다.

import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  check,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { report } from './reports';
import { llmCall } from './summaries';

const tz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/**
 * 질문 상태 (닫힌 집합). queued → generating → ready | no_evidence | validation_failed | cap_exceeded | failed.
 * queued 에서 바로 failed(lease_expired, 스윕)로도 간다. 일부 문장을 버린 답변은 ready + 버린 수 > 0 이다
 */
export const QA_QUESTION_STATUSES = [
  'queued',
  'generating',
  'ready',
  'no_evidence',
  'validation_failed',
  'cap_exceeded',
  'failed',
] as const;
export type QaQuestionStatusValue = (typeof QA_QUESTION_STATUSES)[number];

/** 대기 중(질문 슬롯을 차지하는) 상태 */
export const QA_PENDING_STATUSES = ['queued', 'generating'] as const;

/**
 * failed 의 실행 코드 (error_class). 제공자 설정·호출 코드(LLM_ERROR_CODES)도 failed 에 쓰인다.
 * DB CHECK 없음 (요약 error_class 와 같은 규칙)
 */
export const QA_RUN_ERROR_CODES = [
  'llm_disabled',
  'report_not_ready',
  'context_budget_too_small',
  'embedding_unavailable',
  'embedding_model_missing',
  'embedding_invalid_response',
  'aborted',
  'lease_expired',
] as const;
export type QaRunErrorCode = (typeof QA_RUN_ERROR_CODES)[number];

/** validation_failed 의 코드 */
export const QA_VALIDATION_FAILURE_CODES = [
  'invalid_json',
  'schema_mismatch',
  'statement_count',
  'statement_length',
  'citation_count',
  'refusal',
] as const;
export type QaValidationFailureCode = (typeof QA_VALIDATION_FAILURE_CODES)[number];

/** no_evidence 의 코드 */
export const QA_NO_EVIDENCE_CODES = ['model_no_evidence', 'no_valid_citations'] as const;
export type QaNoEvidenceCode = (typeof QA_NO_EVIDENCE_CODES)[number];

/** 정규화(normalizeText)한 질문의 최대 글자 수 (qa_question_text_chk 와 같아야 한다) */
export const QUESTION_MAX_CHARS = 500;
/** 답변 문장 최대 수 (qa_answer_seq_chk 와 같아야 한다) */
export const MAX_STATEMENTS = 5;
/** 답변 문장 최대 글자 수 (qa_answer_text_chk 와 같아야 한다) */
export const MAX_STATEMENT_CHARS = 300;

/** Q&A 질문 1건 */
export const qaQuestion = pgTable(
  'qa_question',
  {
    /** 이력은 id DESC (PK 로 정렬, 별도 인덱스 없음) */
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    /** 질문 대상 보고서 (CASCADE 없음 — 보고서는 지우지 않는다) */
    reportId: bigint('report_id', { mode: 'number' })
      .notNull()
      .references(() => report.id),
    /** 정규화한 질문 (1~500자) */
    question: text('question').notNull(),
    status: text('status').$type<QaQuestionStatusValue>().notNull().default('queued'),
    /** 고정 코드만 (QA_RUN_ERROR_CODES, QA_VALIDATION_FAILURE_CODES, QA_NO_EVIDENCE_CODES, LLM_ERROR_CODES) */
    errorClass: text('error_class'),
    provider: text('provider'),
    modelRequested: text('model_requested'),
    modelUsed: text('model_used'),
    promptVersion: text('prompt_version'),
    /** 질문 임베딩에 쓴 모델 (진단용) */
    embedModel: text('embed_model'),
    /** 질문당 LLM 호출 1건 (유니크) */
    llmCallId: bigint('llm_call_id', { mode: 'number' }).references(() => llmCall.id),
    contextChunks: integer('context_chunks'),
    inputChars: integer('input_chars'),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    stopReason: text('stop_reason'),
    droppedStatements: integer('dropped_statements').notNull().default(0),
    droppedCitations: integer('dropped_citations').notNull().default(0),
    /**
     * 관리자 진단용 봉투 { v: 1, text(최대 65,536자), validation, retrieval }. 웹 읽기 모델은 절대 선택하지 않는다
     */
    outputRaw: jsonb('output_raw'),
    createdAt: tz('created_at').notNull(),
    startedAt: tz('started_at'),
    completedAt: tz('completed_at'),
  },
  (t) => [
    check('qa_question_text_chk', sql`char_length(${t.question}) BETWEEN 1 AND 500`),
    check(
      'qa_question_status_chk',
      sql`${t.status} in ('queued', 'generating', 'ready', 'no_evidence', 'validation_failed', 'cap_exceeded', 'failed')`,
    ),
    check(
      'qa_question_dropped_chk',
      sql`${t.droppedStatements} >= 0 AND ${t.droppedCitations} >= 0`,
    ),
    // 대기 중이면 완료 시각이 없고, 끝났으면 반드시 있다
    check(
      'qa_question_terminal_chk',
      sql`(${t.status} in ('queued', 'generating')) = (${t.completedAt} IS NULL)`,
    ),
    // 제공자 응답이 있어야 나오는 결과는 호출 행이 반드시 있다
    check(
      'qa_question_call_chk',
      sql`${t.status} NOT IN ('ready', 'no_evidence', 'validation_failed') OR ${t.llmCallId} IS NOT NULL`,
    ),
    // 대기 중 질문은 전체에서 최대 1건 (D9, P2-11). 상수 식이라 대기 행끼리 항상 충돌한다
    uniqueIndex('qa_question_pending_uq')
      .on(sql`(true)`)
      .where(sql`${t.status} in ('queued', 'generating')`),
    uniqueIndex('qa_question_llm_call_uq').on(t.llmCallId),
  ],
);

/** 답변 문장 1개 (질문당 1~5개, ready 일 때만 있다). 인용은 citation(owner_type 'qa_answer') */
export const qaAnswer = pgTable(
  'qa_answer',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    questionId: bigint('question_id', { mode: 'number' })
      .notNull()
      .references(() => qaQuestion.id, { onDelete: 'cascade' }),
    /** 1부터 */
    seq: integer('seq').notNull(),
    text: text('text').notNull(),
    /** 문장의 숫자가 검증된 인용에 모두 있지 않으면 true (D7, 경고 표시만 하고 문장은 버리지 않는다) */
    numberWarning: boolean('number_warning').notNull().default(false),
  },
  (t) => [
    uniqueIndex('qa_answer_question_seq_uq').on(t.questionId, t.seq),
    check('qa_answer_seq_chk', sql`${t.seq} BETWEEN 1 AND 5`),
    check('qa_answer_text_chk', sql`char_length(${t.text}) BETWEEN 1 AND 300`),
  ],
);

export type QaQuestionRow = typeof qaQuestion.$inferSelect;
export type QaAnswerRow = typeof qaAnswer.$inferSelect;

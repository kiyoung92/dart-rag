// 관리자 사업보고서 Q&A 쓰기 작업 (웹 프로세스의 DB 쓰기, 관리자 Route Handler 전용 — P2-M3, PD-31).
// - 질문 등록: 보고서 확인(현재 버전·ready) → 실제 제공자 확인(none 이면 거부) → 대기 중 질문 확인(전체 1건, D9)
//   → qa_question(queued) + qa.answer 작업 + 감사 기록 'qa.ask' 를 한 트랜잭션으로. 거부는 아무것도 쓰지 않는다.
//   동시 요청 경합은 부분 유니크 인덱스 qa_question_pending_uq 위반(23505)을 already_pending 으로 바꿔 막는다 (P2-11).
// - 질문 삭제: generating 이 아니면 질문·답변 문장(CASCADE)·인용(소유자 FK 없음 → 명시 삭제)을 지우고 감사 기록
//   'qa.question_delete' 를 남긴다. llm_call 원장 행은 남긴다 (일일 상한 집계). queued 질문을 지우면 그 작업은
//   클레임할 행이 없어 외부 호출 없이 끝난다.
// - 감사 기록·로그에 질문 원문을 넣지 않는다 (ID·rcept_no·상태만).
// - 웹은 임베딩·LLM 을 호출하지 않는다 (작업 등록만, 실행은 워커). src/core/qa 는 import 할 수 없다.
// UI 코드는 이 모듈을 import 할 수 없다 (ESLint UI 경계).

import 'server-only';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { recordAdminAudit } from '@/core/audit/admin-audit';
import { enqueueJob } from '@/core/jobs/queues';
import { readEffectiveProvider, type EnvLlmProvider } from '@/core/llm-settings/repository';
import type { Db } from '@/db/client';
import { QUESTION_MAX_CHARS } from '@/db/schema/qa';
import { normalizeText } from '@/lib/normalize-text';

/** 질문 ID 경로 파라미터 (1 이상 정수, 최대 16자리이며 Number.MAX_SAFE_INTEGER 이하) */
export const questionIdParamSchema = z
  .string()
  .regex(/^[1-9][0-9]{0,15}$/, '질문 ID 는 1 이상의 정수입니다.')
  .transform((v) => Number(v))
  .refine((n) => Number.isSafeInteger(n), '질문 ID 가 너무 큽니다.');

/** 질문 원문 상한 (정규화 전, 요청 본문 16 KB 와 별개의 형식 상한) */
export const QUESTION_RAW_MAX_CHARS = 5000;

/** POST /api/admin/qa/questions 본문 */
export const createQaQuestionBodySchema = z
  .object({
    reportId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    question: z.string().max(QUESTION_RAW_MAX_CHARS),
  })
  .strict();

/**
 * 질문 정규화와 길이 검사. 공백 정리(normalizeText) 후 1~QUESTION_MAX_CHARS 자(UTF-16 단위)면 정규화한 문자열,
 * 아니면 null. JS 길이 ≤ 500 이면 PG char_length(코드 포인트) ≤ 500 이므로 DB CHECK 도 통과한다
 */
export function normalizeQuestion(raw: string): string | null {
  const q = normalizeText(raw);
  if (q.length < 1 || q.length > QUESTION_MAX_CHARS) return null;
  return q;
}

export type CreateQaQuestionResult =
  | { kind: 'enqueued'; questionId: number; jobId: number }
  | { kind: 'not_found' }
  | { kind: 'report_not_ready' }
  | { kind: 'llm_disabled' }
  | { kind: 'already_pending' };

/** 롤백용 내부 표식 (dedupe 경합 시 트랜잭션을 되돌린다 — 새 질문 id 라 실제로는 일어나지 않는다) */
class QaEnqueueDedupedError extends Error {
  constructor() {
    super('qa.answer deduped');
    this.name = 'QaEnqueueDedupedError';
  }
}

/** qa_question_pending_uq 위반(23505)인지 (pg 오류 또는 drizzle 래핑 오류의 cause) */
function isPendingUniqueViolation(err: unknown): boolean {
  const candidates = [err, (err as { cause?: unknown } | null)?.cause];
  return candidates.some((e) => {
    const x = e as { code?: unknown; constraint?: unknown } | null | undefined;
    return x?.code === '23505' && x?.constraint === 'qa_question_pending_uq';
  });
}

/**
 * 질문 등록 (질문은 normalizeQuestion 을 통과한 값이어야 한다).
 * 판정 순서: 보고서 없음 → not_found, 현재 버전·ready 아님 → report_not_ready, 실제 제공자 none → llm_disabled,
 * 대기 중 질문 있음 → already_pending, 그 밖 → queued + 작업 + 감사 기록
 */
export async function createQaQuestion(
  db: Db,
  now: Date,
  actor: string,
  input: { reportId: number; question: string },
  envProvider: EnvLlmProvider,
): Promise<CreateQaQuestionResult> {
  try {
    return await db.transaction(async (tx) => {
      // 보고서 행을 FOR SHARE 로 잠가 확인과 등록 사이에 대체·재색인 상태가 바뀌지 않게 한다
      const res = await tx.execute(sql`
        SELECT id, rcept_no, is_current, index_status
        FROM report WHERE id = ${input.reportId}
        FOR SHARE
      `);
      const row = res.rows[0] as
        { rcept_no: string; is_current: boolean; index_status: string } | undefined;
      if (!row) return { kind: 'not_found' } as const;
      if (!row.is_current || row.index_status !== 'ready') {
        return { kind: 'report_not_ready' } as const;
      }

      const effective = await readEffectiveProvider(tx, envProvider);
      if (effective.provider === 'none') return { kind: 'llm_disabled' } as const;

      const pending = await tx.execute(sql`
        SELECT id FROM qa_question WHERE status IN ('queued', 'generating') LIMIT 1
      `);
      if (pending.rows.length > 0) return { kind: 'already_pending' } as const;

      const inserted = await tx.execute(sql`
        INSERT INTO qa_question (report_id, question, status, created_at)
        VALUES (${input.reportId}, ${input.question}, 'queued', ${now})
        RETURNING id
      `);
      const questionId = Number((inserted.rows[0] as { id: number | string }).id);
      const enq = await enqueueJob(tx, 'qa.answer', { questionId }, { now });
      if (enq.deduped || enq.id === null) throw new QaEnqueueDedupedError();
      await recordAdminAudit(tx, {
        occurredAt: now,
        actor,
        action: 'qa.ask',
        target: row.rcept_no,
        detail: { questionId, reportId: input.reportId, jobId: enq.id },
      });
      return { kind: 'enqueued', questionId, jobId: enq.id } as const;
    });
  } catch (err) {
    // 동시 등록 경합: 먼저 커밋한 요청만 남고 이 트랜잭션은 롤백된다 (질문·작업·감사 기록 없음)
    if (isPendingUniqueViolation(err)) return { kind: 'already_pending' };
    throw err;
  }
}

export type DeleteQaQuestionResult =
  { kind: 'deleted' } | { kind: 'not_found' } | { kind: 'question_pending' };

/**
 * 질문 삭제. 질문 행을 FOR UPDATE 로 잠가 워커의 클레임·저장과 직렬화한다 (잠금 순서 qa_question → qa_answer → citation).
 * generating 이면 question_pending. 그 밖의 상태(queued 포함)는 삭제한다
 */
export async function deleteQaQuestion(
  db: Db,
  now: Date,
  actor: string,
  questionId: number,
): Promise<DeleteQaQuestionResult> {
  return db.transaction(async (tx) => {
    const res = await tx.execute(sql`
      SELECT q.id, q.status, q.report_id, r.rcept_no
      FROM qa_question q
      JOIN report r ON r.id = q.report_id
      WHERE q.id = ${questionId}
      FOR UPDATE OF q
    `);
    const row = res.rows[0] as
      { status: string; report_id: number | string; rcept_no: string } | undefined;
    if (!row) return { kind: 'not_found' } as const;
    if (row.status === 'generating') return { kind: 'question_pending' } as const;

    // 인용은 소유자 FK 가 없으므로 먼저 지운다. 답변 문장은 질문 삭제로 CASCADE
    await tx.execute(sql`
      DELETE FROM citation
      WHERE owner_type = 'qa_answer'
        AND owner_id IN (SELECT id FROM qa_answer WHERE question_id = ${questionId})
    `);
    await tx.execute(sql`DELETE FROM qa_question WHERE id = ${questionId}`);
    await recordAdminAudit(tx, {
      occurredAt: now,
      actor,
      action: 'qa.question_delete',
      target: row.rcept_no,
      detail: { questionId, reportId: Number(row.report_id), status: row.status },
    });
    return { kind: 'deleted' } as const;
  });
}

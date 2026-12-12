// Q&A 질문 상태 정리 (스케줄러 tick 마다, DART halt 와 무관하게 실행 — P2-M3, PD-30). DB 만 쓴다.
// A) generating 인데 활성 qa.answer 작업이 없다 (워커가 죽어 리스 만료 → 리퍼가 dead 로 만듦, P2-18)
//    → 질문 failed(lease_expired), 연결된 llm_call 이 아직 pending 이면 failed(lease_expired). 한 트랜잭션.
//    제공자 요청은 다시 보내지 않는다
// B) queued 인데 활성 qa.answer 작업이 없다 (클레임 전에 작업이 죽음) → failed(lease_expired).
//    llm_call 없음, 다시 등록하지 않는다 (숨은 재시도 없음)
// 각 단계는 한 번에 최대 100행. 잠금 순서는 생성 실패 트랜잭션과 같은 llm_call → qa_question (교착 방지).
// 알려진 좁은 예외 창 (A): 후보 SELECT 는 잠그지 않으므로, 그 뒤 UPDATE 전에 예약 트랜잭션(answer.ts 7)이
//   새 llm_call_id 를 연결·커밋하면 UPDATE 가 qa_question 을 먼저 잠그고 그 새 llm_call 은 나중에(UPDATE llm_call) 잠근다
//   (qa_question → llm_call). 교착은 작업이 이미 리퍼에 의해 비활성인데 워커가 살아 있고, 같은 몇 ms 안에 워커의
//   실패 트랜잭션(llm_call → qa_question)이 겹칠 때만 생긴다. 그래도 PostgreSQL 이 한쪽을 중단시키고 어느 결과든
//   질문은 failed, 호출은 pending 이 아닌 상태로 일관되며 다음 tick 이 남은 정리를 맡는다. 결과가 같으므로
//   추가 잠금(순서 보장용 재-SELECT … FOR UPDATE)은 두지 않는다 (DB 리뷰 P2-M3 #2, 동작 변경 없음).
// llm_call 은 generating 질문에 연결하는 트랜잭션에서만 만들어지고 generating 질문은 지울 수 없으므로
// 질문 없이 남는 pending 호출은 생기지 않는다.

import { sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client';

/** 단계별 최대 처리 행 수 */
export const QA_SWEEP_LIMIT = 100;

export interface QaSweepResult {
  /** A) generating → failed(lease_expired) */
  leaseExpired: number;
  /** B) queued → failed(lease_expired) */
  queuedExpired: number;
}

const inList = (values: readonly (string | number)[]) =>
  sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  );

const ACTIVE_QA_JOB = (idCol: ReturnType<typeof sql.raw>) => sql`
  EXISTS (
    SELECT 1 FROM jobs j
    WHERE j.dedupe_key = 'qa-answer:' || ${idCol} AND j.status IN ('queued', 'running')
  )
`;

export async function sweepQaQuestions(db: DbOrTx, now: Date): Promise<QaSweepResult> {
  // A) 작업 없이 남은 generating — 질문과 llm_call 을 한 트랜잭션으로
  const leaseExpired = await db.transaction(async (tx) => {
    const cand = await tx.execute(sql`
      SELECT q2.id, q2.llm_call_id FROM qa_question q2
      WHERE q2.status = 'generating'
        AND NOT ${ACTIVE_QA_JOB(sql.raw('q2.id'))}
      ORDER BY q2.id
      LIMIT ${QA_SWEEP_LIMIT}
    `);
    const rows = cand.rows as Array<{ id: number | string; llm_call_id: number | string | null }>;
    if (rows.length === 0) return 0;
    const callIds = rows.filter((r) => r.llm_call_id !== null).map((r) => String(r.llm_call_id));
    if (callIds.length > 0) {
      await tx.execute(sql`
        SELECT id FROM llm_call
        WHERE id IN (${inList(callIds)}) AND status = 'pending'
        ORDER BY id
        FOR UPDATE
      `);
    }
    const expired = await tx.execute(sql`
      UPDATE qa_question q
      SET status = 'failed', error_class = 'lease_expired', completed_at = ${now}
      WHERE q.id IN (${inList(rows.map((r) => String(r.id)))})
        AND q.status = 'generating'
        AND NOT ${ACTIVE_QA_JOB(sql.raw('q.id'))}
      RETURNING q.id, q.llm_call_id
    `);
    const done = expired.rows as Array<{
      id: number | string;
      llm_call_id: number | string | null;
    }>;
    const doneCalls = done.filter((r) => r.llm_call_id !== null).map((r) => String(r.llm_call_id));
    if (doneCalls.length > 0) {
      await tx.execute(sql`
        UPDATE llm_call SET status = 'failed', error_class = 'lease_expired'
        WHERE id IN (${inList(doneCalls)}) AND status = 'pending'
      `);
    }
    return done.length;
  });

  // B) 작업 없이 남은 queued (조건부 한 문장)
  const queued = await db.execute(sql`
    UPDATE qa_question q
    SET status = 'failed', error_class = 'lease_expired', completed_at = ${now}
    WHERE q.id IN (
      SELECT q2.id FROM qa_question q2
      WHERE q2.status = 'queued' AND NOT ${ACTIVE_QA_JOB(sql.raw('q2.id'))}
      ORDER BY q2.id
      LIMIT ${QA_SWEEP_LIMIT}
    )
      AND q.status = 'queued'
      AND NOT ${ACTIVE_QA_JOB(sql.raw('q.id'))}
    RETURNING q.id
  `);

  return { leaseExpired, queuedExpired: queued.rows.length };
}

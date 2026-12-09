// 요약 상태 정리 (스케줄러 tick 마다, DART halt 와 무관하게 실행 — M5-20).
// 1) generating 인데 활성 summary.generate 작업이 없다 (워커가 죽어 리스 만료 → 리퍼가 dead 로 만듦)
//    → 요약 failed(lease_expired), 아직 pending 인 llm_call 도 failed(lease_expired). 제공자 요청은 다시 보내지 않는다
// 2) queued / waiting_source 인데 원문이 not_found / extract_failed → no_source (문서 오류 코드)
// 3) queued / waiting_source 로 72시간이 지났다 (014 일정 약 33시간 + halt·소프트 상한 대기의 상한)
//    → 요약 no_source(abandoned), 원문이 pending / deferred_cap 이면 not_found(abandoned).
//    활성 summary.generate 작업이 있거나 document.fetch 가 실행 중이면 건너뛴다
// 4) queued 이고 원문이 fetched 인데 활성 summary.generate 작업이 없다 → 다시 등록
// 각 단계는 한 번에 최대 100행.
// M6 (DB 1): 1) 과 3) 은 두 테이블을 함께 바꾸므로 각각 한 트랜잭션에서, 기존 트랜잭션과 같은 잠금 순서로 실행한다.
//   후보 선택(잠금 없음) → 짝 테이블 행 FOR UPDATE (rcept_no 순) → 요약 갱신(조건 재확인) → 짝 테이블 갱신

import { sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client';
import { enqueueJob } from '../jobs/queues';

/** "요약 생성 중" 으로 남을 수 있는 최대 시간 */
export const SUMMARY_ABANDON_MS = 72 * 60 * 60 * 1000;
/** 단계별 최대 처리 행 수 */
export const SUMMARY_SWEEP_LIMIT = 100;

export interface SummarySweepResult {
  leaseExpired: number;
  noSource: number;
  abandoned: number;
  requeued: number;
}

const inList = (values: readonly string[]) =>
  sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  );

const ACTIVE_SUMMARY_JOB = (rceptCol: ReturnType<typeof sql.raw>) => sql`
  EXISTS (
    SELECT 1 FROM jobs j
    WHERE j.dedupe_key = 'summary:' || ${rceptCol} AND j.status IN ('queued', 'running')
  )
`;

export async function sweepSummaries(db: DbOrTx, now: Date): Promise<SummarySweepResult> {
  // 1) 작업 없이 남은 generating — 요약 failed 와 llm_call failed 를 한 트랜잭션으로 (M6 DB 1).
  //    잠금 순서는 생성 실패 트랜잭션과 같은 llm_call → filing_summary (교착 방지)
  const expiredRcepts = await db.transaction(async (tx) => {
    const cand = await tx.execute(sql`
      SELECT s2.id, s2.rcept_no FROM filing_summary s2
      WHERE s2.status = 'generating'
        AND NOT ${ACTIVE_SUMMARY_JOB(sql.raw('s2.rcept_no'))}
      ORDER BY s2.id
      LIMIT ${SUMMARY_SWEEP_LIMIT}
    `);
    const rows = cand.rows as Array<{ id: number | string; rcept_no: string }>;
    if (rows.length === 0) return [] as string[];
    const ids = rows.map((r) => String(r.id));
    await tx.execute(sql`
      SELECT id FROM llm_call
      WHERE purpose = 'filing_summary' AND status = 'pending'
        AND rcept_no IN (${inList(rows.map((r) => r.rcept_no))})
      ORDER BY rcept_no, id
      FOR UPDATE
    `);
    const expired = await tx.execute(sql`
      UPDATE filing_summary s
      SET status = 'failed', error_class = 'lease_expired', completed_at = ${now}
      WHERE s.id IN (${inList(ids)})
        AND s.status = 'generating'
        AND NOT ${ACTIVE_SUMMARY_JOB(sql.raw('s.rcept_no'))}
      RETURNING s.rcept_no
    `);
    const done = (expired.rows as Array<{ rcept_no: string }>).map((r) => r.rcept_no);
    if (done.length > 0) {
      await tx.execute(sql`
        UPDATE llm_call SET status = 'failed', error_class = 'lease_expired'
        WHERE purpose = 'filing_summary' AND status = 'pending'
          AND rcept_no IN (${inList(done)})
      `);
    }
    return done;
  });

  // 2) 원문이 끝내 없는데 기다리는 요약
  const noSource = await db.execute(sql`
    UPDATE filing_summary s
    SET status = 'no_source', error_class = coalesce(d.error, 'fetch_failed'), completed_at = ${now}
    FROM filing_document d
    WHERE d.rcept_no = s.rcept_no
      AND s.id IN (
        SELECT s2.id FROM filing_summary s2
        JOIN filing_document d2 ON d2.rcept_no = s2.rcept_no
        WHERE s2.status IN ('queued', 'waiting_source')
          AND d2.status IN ('not_found', 'extract_failed')
        ORDER BY s2.id
        LIMIT ${SUMMARY_SWEEP_LIMIT}
      )
      AND s.status IN ('queued', 'waiting_source')
    RETURNING s.id
  `);

  // 3) 너무 오래 기다린 요약 — 요약 no_source 와 원문 not_found 를 한 트랜잭션으로 (M6 DB 1).
  //    잠금 순서는 원문 수집 트랜잭션과 같은 filing_document → filing_summary (교착 방지)
  const cutoff = new Date(now.getTime() - SUMMARY_ABANDON_MS);
  const abandonedPredicate = (alias: 's' | 's2') => sql`
    ${sql.raw(alias)}.status IN ('queued', 'waiting_source')
    AND ${sql.raw(alias)}.created_at < ${cutoff}
    AND NOT EXISTS (
      SELECT 1 FROM jobs j
      WHERE (j.dedupe_key = 'summary:' || ${sql.raw(alias)}.rcept_no AND j.status IN ('queued', 'running'))
         OR (j.dedupe_key = 'document:' || ${sql.raw(alias)}.rcept_no AND j.status = 'running')
    )
  `;
  const abandonedRcepts = await db.transaction(async (tx) => {
    const cand = await tx.execute(sql`
      SELECT s2.id, s2.rcept_no FROM filing_summary s2
      WHERE ${abandonedPredicate('s2')}
      ORDER BY s2.id
      LIMIT ${SUMMARY_SWEEP_LIMIT}
    `);
    const rows = cand.rows as Array<{ id: number | string; rcept_no: string }>;
    if (rows.length === 0) return [] as string[];
    await tx.execute(sql`
      SELECT rcept_no FROM filing_document
      WHERE rcept_no IN (${inList(rows.map((r) => r.rcept_no))})
      ORDER BY rcept_no
      FOR UPDATE
    `);
    const abandoned = await tx.execute(sql`
      UPDATE filing_summary s
      SET status = 'no_source', error_class = 'abandoned', completed_at = ${now}
      WHERE s.id IN (${inList(rows.map((r) => String(r.id)))})
        AND ${abandonedPredicate('s')}
      RETURNING s.rcept_no
    `);
    const done = (abandoned.rows as Array<{ rcept_no: string }>).map((r) => r.rcept_no);
    if (done.length > 0) {
      await tx.execute(sql`
        UPDATE filing_document
        SET status = 'not_found', error = 'abandoned', updated_at = ${now}
        WHERE status IN ('pending', 'deferred_cap')
          AND rcept_no IN (${inList(done)})
      `);
    }
    return done;
  });

  // 4) 원문은 있는데 요약 작업이 없는 queued
  const orphan = await db.execute(sql`
    SELECT s.rcept_no
    FROM filing_summary s
    JOIN filing_document d ON d.rcept_no = s.rcept_no
    WHERE s.status = 'queued' AND d.status = 'fetched'
      AND NOT EXISTS (
        SELECT 1 FROM jobs j
        WHERE j.dedupe_key = 'summary:' || s.rcept_no AND j.status IN ('queued', 'running')
      )
    ORDER BY s.id
    LIMIT ${SUMMARY_SWEEP_LIMIT}
  `);
  let requeued = 0;
  for (const row of orphan.rows as Array<{ rcept_no: string }>) {
    const job = await enqueueJob(db, 'summary.generate', { rceptNo: row.rcept_no.trim() }, { now });
    if (!job.deduped) requeued += 1;
  }

  return {
    leaseExpired: expiredRcepts.length,
    noSource: noSource.rows.length,
    abandoned: abandonedRcepts.length,
    requeued,
  };
}

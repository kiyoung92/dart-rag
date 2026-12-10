// 원문 수집 재등록 (스케줄러, halt 가 없고 DART 소프트 상한 미만일 때만 호출된다).
// 원문이 pending / deferred_cap 이고, 요약이 아직 원문을 기다리며(queued / waiting_source),
// 활성 document.fetch 작업이 없고, 마지막 갱신 후 5분이 지난 공시의 document.fetch 를 다시 등록한다.
// 소프트 상한은 KST 날짜 단위이므로 날짜가 바뀐 뒤 첫 tick 에서 재개되고, halt 는 해제 뒤 재개된다 (M5-10).
// 014 재시도 횟수(not_found_attempts)는 문서 행에 있으므로 새 작업도 같은 일정을 이어 간다.
// P2-M1: 요약 대신 현재 버전 사업보고서(report.is_current)가 원문을 기다리는(waiting_source) 문서도 재등록한다
// (우선순위 REPORT_JOB_PRIORITY). 정정으로 대체된 보고서의 원문은 재등록하지 않는다 (불필요한 호출 방지).

import { sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client';
import { enqueueJob, REPORT_JOB_PRIORITY } from '../jobs/queues';
import type { Logger } from '../shared/logger';
import { documentFetchMaxAttempts } from './fetch';

/** 마지막 갱신 후 재등록까지 대기 시간 */
export const DOCUMENT_REQUEUE_COOLDOWN_MS = 5 * 60_000;
/** tick 1회 최대 재등록 수 */
export const DOCUMENT_REQUEUE_LIMIT = 50;

export interface DocumentRequeueConfig {
  /** DOCUMENT_NOT_FOUND_RETRY_MIN (max_attempts 계산용) */
  notFoundRetryMin: readonly number[];
}

/** 반환: 새로 등록한 작업 수 */
export async function requeueDocuments(
  db: DbOrTx,
  now: Date,
  cfg: DocumentRequeueConfig,
  logger?: Logger,
): Promise<number> {
  const cutoff = new Date(now.getTime() - DOCUMENT_REQUEUE_COOLDOWN_MS);
  const res = await db.execute(sql`
    SELECT d.rcept_no,
           EXISTS (
             SELECT 1 FROM report r
             WHERE r.rcept_no = d.rcept_no AND r.is_current AND r.index_status = 'waiting_source'
           ) AS is_report
    FROM filing_document d
    WHERE d.status IN ('pending', 'deferred_cap')
      AND (
        EXISTS (
          SELECT 1 FROM filing_summary s
          WHERE s.rcept_no = d.rcept_no AND s.status IN ('queued', 'waiting_source')
        )
        OR EXISTS (
          SELECT 1 FROM report r
          WHERE r.rcept_no = d.rcept_no AND r.is_current AND r.index_status = 'waiting_source'
        )
      )
      AND d.updated_at < ${cutoff}
      AND NOT EXISTS (
        SELECT 1 FROM jobs j
        WHERE j.dedupe_key = 'document:' || d.rcept_no AND j.status IN ('queued', 'running')
      )
    ORDER BY d.updated_at, d.rcept_no
    LIMIT ${DOCUMENT_REQUEUE_LIMIT}
  `);
  const maxAttempts = documentFetchMaxAttempts(cfg.notFoundRetryMin);
  let enqueued = 0;
  for (const row of res.rows as Array<{ rcept_no: string; is_report: boolean }>) {
    const rceptNo = row.rcept_no.trim();
    // 보고서 원문은 이벤트 공시 원문(기본 5)보다 낮은 우선순위로 등록한다
    const job = await enqueueJob(
      db,
      'document.fetch',
      { rceptNo },
      row.is_report ? { now, maxAttempts, priority: REPORT_JOB_PRIORITY } : { now, maxAttempts },
    );
    if (!job.deduped) enqueued += 1;
  }
  if (enqueued > 0) logger?.info('scheduler.documents_requeued', { count: enqueued });
  return enqueued;
}

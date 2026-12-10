// 사업보고서 탐색 등록 스윕 (스케줄러, halt 가 없고 DART 소프트 상한 미만일 때만 호출된다, P2-M1 D3).
// 활성 관심 회사 중 아래 조건을 모두 만족하면 report.discover 를 등록한다 (dedupe report-discover:{corp}):
//   - 트리거 (하나 이상)
//     · 탐색 성공 기록 없음 (새로 추가한 회사, 업그레이드 시점의 기존 관심 회사 전부)
//     · 마지막 성공이 구성원 시작(effective_from)보다 이전 (재추가)
//     · 마지막 성공 이후 Phase 1 수집(origin='list')이 새 사업보고서(정정 포함)를 저장함
//       (탐색이 넣은 행은 origin='report_discovery' 라서 스스로 다시 트리거하지 않는다)
//   - 재시도 간격: 마지막 시도 후 연속 실패 수에 따라 15분 → 1시간 → 6시간 → 24시간
//   - 활성 report.discover 작업 없음
// tick 1회 최대 REPORT_DISCOVERY_SWEEP_LIMIT 곳.

import { sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client';
import { enqueueJob } from '../jobs/queues';
import type { Logger } from '../shared/logger';

/** tick 1회 최대 등록 수 */
export const REPORT_DISCOVERY_SWEEP_LIMIT = 50;

const MIN = 60_000;

/**
 * 연속 실패 수에 따른 탐색 재시도 간격. 백필 재개 간격(src/worker/scheduler.ts backfillResumeCooldownMs)과 같은 단계다.
 * 0회 15분, 1회 1시간, 2회 6시간, 3회 이상 24시간
 */
export function reportDiscoveryCooldownMs(consecutiveFailures: number): number {
  if (consecutiveFailures <= 0) return 15 * MIN;
  if (consecutiveFailures === 1) return 60 * MIN;
  if (consecutiveFailures === 2) return 6 * 60 * MIN;
  return 24 * 60 * MIN;
}

/** 반환: 새로 등록한 작업 수 */
export async function enqueueDueReportDiscoveries(
  db: DbOrTx,
  now: Date,
  logger?: Logger,
): Promise<number> {
  const res = await db.execute(sql`
    SELECT m.corp_code, s.last_attempt_at, coalesce(s.consecutive_failures, 0) AS consecutive_failures
    FROM workspace_member m
    LEFT JOIN report_discovery_state s ON s.corp_code = m.corp_code
    WHERE m.effective_to IS NULL
      AND (
        s.last_success_at IS NULL
        OR s.last_success_at < m.effective_from
        OR EXISTS (
          SELECT 1 FROM filing f
          WHERE f.corp_code = m.corp_code
            AND f.origin = 'list'
            AND f.category = 'periodic_report'
            AND f.base_report_nm LIKE '사업보고서%'
            AND f.first_seen_at > s.last_success_at
        )
      )
      AND NOT EXISTS (
        SELECT 1 FROM jobs j
        WHERE j.dedupe_key = 'report-discover:' || m.corp_code AND j.status IN ('queued', 'running')
      )
    ORDER BY s.last_attempt_at NULLS FIRST, m.corp_code
  `);
  let enqueued = 0;
  for (const row of res.rows as Array<{
    corp_code: string;
    last_attempt_at: Date | string | null;
    consecutive_failures: number | string;
  }>) {
    if (enqueued >= REPORT_DISCOVERY_SWEEP_LIMIT) break;
    const lastAttempt = row.last_attempt_at ? new Date(row.last_attempt_at) : null;
    const cooldown = reportDiscoveryCooldownMs(Number(row.consecutive_failures));
    if (lastAttempt && now.getTime() - lastAttempt.getTime() < cooldown) continue;
    const corpCode = row.corp_code.trim();
    const job = await enqueueJob(db, 'report.discover', { corpCode }, { now });
    if (!job.deduped) {
      enqueued++;
      logger?.info('scheduler.report_discovery_enqueued', { jobId: job.id, corpCode });
    }
  }
  return enqueued;
}

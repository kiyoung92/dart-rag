// 스케줄러 tick. 워커가 WORKER_TICK_SEC 마다 호출한다.
// 현재(M0): 만료 리스 회수 + 보존 기간이 지난 완료 작업 배치 삭제.
// M2 에서 추가: isPollDue → poll.run 등록, master.sync 필요 여부 판단, 만료된 halt 해제.

import { purgeFinishedJobs, reapExpiredLeases } from '../core/jobs/queue';
import type { Clock } from '../core/shared/clock';
import type { Logger } from '../core/shared/logger';
import type { DbOrTx } from '../db/client';

export interface JobRetention {
  succeededDays: number;
  failedDays: number;
  /** tick 1회 최대 삭제 건수 (기본 1000) */
  batchSize?: number;
}

/** env 기본값과 같은 보존 기간 */
export const DEFAULT_JOB_RETENTION: Readonly<JobRetention> = { succeededDays: 14, failedDays: 60 };

export interface TickDeps {
  db: DbOrTx;
  clock: Clock;
  logger: Logger;
  /**
   * 완료 작업 보존 기간 (env: JOB_RETENTION_SUCCEEDED_DAYS / JOB_RETENTION_FAILED_DAYS).
   * 생략 시 DEFAULT_JOB_RETENTION (env 기본값과 동일)
   */
  jobRetention?: JobRetention;
}

/** 스케줄러 tick 1회. 실패해도 다음 tick 에서 다시 시도한다. */
export async function tick(deps: TickDeps): Promise<void> {
  const reaped = await reapExpiredLeases(deps.db, { now: deps.clock.now() });
  if (reaped.length > 0) deps.logger.warn('scheduler.reaped_leases', { jobs: reaped });

  // 배치 크기만큼만 지운다. 남은 행은 다음 tick 에서 이어서 삭제된다 (긴 잠금·대량 WAL 방지)
  const retention = deps.jobRetention ?? DEFAULT_JOB_RETENTION;
  const purged = await purgeFinishedJobs(deps.db, {
    now: deps.clock.now(),
    succeededRetentionDays: retention.succeededDays,
    failedRetentionDays: retention.failedDays,
    batchSize: retention.batchSize,
  });
  if (purged > 0) deps.logger.info('scheduler.purged_jobs', { count: purged });
}

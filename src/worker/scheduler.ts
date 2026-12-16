// 스케줄러 tick. 워커가 WORKER_TICK_SEC 마다 호출한다.
// 항상 수행:
//   - 만료 리스 회수, 보존 기간이 지난 완료 작업 배치 삭제
//   - 만료된 관리자 세션·하루 지난 로그인 시도 기록 정리
//   - 윈도우가 끝난 요청 상한 버킷(rate_limit_bucket) 정리 (실패해도 경고만 남기고 다음 단계를 계속한다)
//   - 만료된 DART halt(rate_limited/maintenance) 정리 (ADR-022, config_error 는 대상 아님)
//   - 활성 notify.slack 작업 없이 15분 넘게 pending/sending 으로 남은 Slack 전송 행 정리 (M4, DART halt 와 무관)
//     sending → unknown(lease_expired, 재전송 안 함), pending → failed(job_exhausted).
//     실패해도 경고만 남기고 다음 단계를 계속한다
//   - 요약 상태 정리 (M5, DART halt 와 무관): 작업 없이 남은 generating → failed(lease_expired),
//     원문이 끝내 없는 대기 요약 → no_source, 72시간 넘게 기다린 요약 → no_source(abandoned),
//     원문은 있는데 작업이 없는 queued → summary.generate 재등록. 실패해도 경고만 남기고 계속한다
//   - Q&A 질문 정리 (P2-M3, DART halt 와 무관, DB 만): 작업 없이 남은 generating → failed(lease_expired)
//     (pending llm_call 도 함께), 작업 없이 남은 queued → failed(lease_expired). 실패해도 경고만 남기고 계속한다
//   - 사업보고서 색인 스윕 (P2-M2, reportIndex 설정이 있을 때 = REPORT_INDEX_ENABLED, DART halt 와 무관):
//     모델이 바뀐 ready → queued, 작업 없이 남은 indexing → failed(index_interrupted),
//     작업 없는 현재 queued → report.index 등록. 실패해도 경고만 남기고 계속한다
// schedule 설정이 있을 때(워커 본 실행) 추가로 작업을 등록한다. halt 가 유효하면 아무것도 등록하지 않는다:
//   - poll.run: 현재 폴링 슬롯의 정기 폴링이 아직 없으면 (폴링 대상 회사가 있을 때만)
//   - master.sync: 마지막 성공이 MASTER_SYNC_INTERVAL_DAYS 보다 오래되었거나 없으면 (재시도 간격 1시간)
//   - master.market_sync: 마스터가 있고, 시장 구분 갱신의 마지막 성공이 MARKET_SYNC_INTERVAL_DAYS 보다
//     오래되었거나 없으면 (재시도 간격 30분, 소프트 상한 도달 시 보류)
//   - backfill.company 재개: 활성 구성원 중 백필이 끝나지 않았고(pending/running/paused_cap)
//     활성 작업이 없으며 마지막 작업 종료 후 대기 시간이 지난 경우. 대기 시간은 최근 연속 실패 수에 따라
//     15분 → 1시간 → 6시간 → 24시간 (소프트 상한 도달 시 보류 → 다음 KST 날 재개)
//   - document.fetch 재등록 (M5, schedule.documents 가 있을 때): 원문이 pending/deferred_cap 이고 요약이 기다리며
//     활성 작업이 없는 공시 (소프트 상한 도달 시 보류 → 다음 KST 날 재개, halt 해제 후 재개)
//   - report.discover (P2-M1, schedule.reports 가 있을 때 = REPORT_DISCOVERY_ENABLED): 탐색 성공 기록이 없거나,
//     재추가되었거나, 마지막 성공 이후 폴링·백필이 새 사업보고서를 저장한 활성 관심 회사
//     (연속 실패 수에 따른 재시도 간격, 소프트 상한 도달 시 보류 → 다음 KST 날 재개, halt 해제 후 재개)
//   - fin.bulk_load (P3-M1, schedule.finBulk 가 있을 때 = FIN_BULK_ENABLED): 마스터 동기화 성공 기록과 상장사가 있고
//     대상 기간 중 할 일(미완료 재개 — 마지막 시도 후 30분, 첫 적재, 주간 갱신, 실패 배치가 남은 연도 재실행)이 있으면
//     (소프트 상한 도달 시 보류 → 다음 KST 날 커서부터 재개, halt 해제 후 재개)
//   - fin.fetch_full (P3-M3, schedule.finFull 이 있을 때 = FIN_FULL_ENABLED): 마스터 동기화 성공 기록이 있고,
//     활성 관심 회사 중 상장사이며 활성 작업이 없고 최근 15분 안에 실패로 끝난 작업이 없는 회사마다,
//     전체 재무제표 항목(연도 창 × CFS/OFS) 중 할 일(첫 조회, 실패 항목의 재시도 간격 경과, 최근 2개 연도의 주간 갱신)이
//     있으면 1건씩 (소프트 상한 도달 시 보류 → 다음 KST 날 재개, halt 해제 후 재개). 관심 회사에서 빼면 갱신을 멈춘다
//     (저장된 값은 그대로 둔다)
//   - ownership.refresh (P4-M1, schedule.ownership 이 있을 때 = OWNERSHIP_ENABLED): 활성 관심 회사(상장 여부 무관) 중
//     활성 작업이 없고 최근 15분 안에 실패로 끝난 작업이 없는 회사마다, 지분 항목 중 할 일(첫 조회, 실패 항목의 재시도 간격 경과,
//     대량보유 상황보고의 OWNERSHIP_REFRESH_DAYS 주기 갱신, 새 관련 공시(대량보유·사업보고서) 이벤트)이 있으면 1건씩
//     (halt·소프트 상한 도달 시 등록하지 않음 → 해제 후 남은 항목만 재개, P4-2). 관심 회사에서 빼면 조회를 멈춘다 (데이터는 남긴다).
//     halt·상한으로 보류된 관리자 수동 갱신은 해제 후 같은 요청 시각의 수동 작업으로 다시 등록한다
//     (OWNERSHIP_ENABLED=false 여도 이 재등록은 한다. 관리자 수동 요청은 항상 처리한다)
// 모든 등록은 큐의 dedupe 키로 중복이 막힌다.

import { and, eq, isNull, max, sql } from 'drizzle-orm';
import { purgeExpiredSessions, purgeOldLoginAttempts } from '../core/auth/maintenance';
import { duePollSlot, type PollScheduleConfig } from '../core/ingestion/schedule';
import { requeueDocuments } from '../core/documents/sweep';
import { sweepReportIndex } from '../core/reports/index-sweep';
import { enqueueDueReportDiscoveries } from '../core/reports/sweep';
import { purgeFinishedJobs, reapExpiredLeases } from '../core/jobs/queue';
import { enqueueJob } from '../core/jobs/queues';
import { sweepStaleSlackDeliveries } from '../core/notifications/slack-delivery';
import { purgeExpiredRateLimits } from '../core/rate-limit/bucket';
import { readMarketSyncState } from '../core/master/market-state';
import { listFullSweepCorps, readFullStates } from '../core/financials/full-persist';
import { planFullItems } from '../core/financials/full-plan';
import { hasListedCorp, readFinPeriods } from '../core/financials/persist';
import { planFinPeriods, targetFinPeriods } from '../core/financials/plan';
import { clearExpiredDartHalt, getDartHalt } from '../core/opendart/guard';
import {
  enqueueDueOwnershipRefreshes,
  enqueuePendingManualOwnershipRefreshes,
} from '../core/ownership/sweep';
import { countDartCalls } from '../core/opendart/ledger';
import type { Clock } from '../core/shared/clock';
import { toKstDate } from '../core/shared/kst';
import type { Logger } from '../core/shared/logger';
import { sweepQaQuestions } from '../core/qa/sweep';
import { sweepSummaries } from '../core/summaries/sweep';
import type { DbOrTx } from '../db/client';
import { corpMasterSync } from '../db/schema/master';
import { isDartHaltActive } from '../db/schema/ops';
import { workspaceMember } from '../db/schema/workspace';

export interface JobRetention {
  succeededDays: number;
  failedDays: number;
  /** tick 1회 최대 삭제 건수 (기본 1000) */
  batchSize?: number;
}

/** env 기본값과 같은 보존 기간 */
export const DEFAULT_JOB_RETENTION: Readonly<JobRetention> = { succeededDays: 14, failedDays: 60 };

const MIN = 60_000;
const DAY = 24 * 60 * MIN;

/** master.sync 실패 후 재시도 간격 */
export const MASTER_SYNC_RETRY_MS = 60 * MIN;
/** master.market_sync 미완료(실패·중단·양보) 후 재시도 간격 */
export const MARKET_SYNC_RETRY_MS = 30 * MIN;
/** 백필 재개 전 마지막 작업 종료 후 대기 시간 */
export const BACKFILL_RESUME_COOLDOWN_MS = 15 * MIN;

/** 작업 등록 스케줄 설정 (워커 env 에서 만든다) */
export interface SchedulerConfig {
  poll: PollScheduleConfig;
  masterSyncIntervalDays: number;
  marketSyncIntervalDays: number;
  /** DART_DAILY_SOFT_CAP */
  softCap: number;
  /** 원문 수집 재등록 설정 (M5). 생략하면 재등록하지 않는다 */
  documents?: { notFoundRetryMin: readonly number[] };
  /**
   * 사업보고서 탐색 등록 설정 (P2-M1). 생략하면(REPORT_DISCOVERY_ENABLED=false) 탐색을 등록하지 않는다.
   * 이미 등록된 보고서 원문의 재등록은 documents 설정을 따른다
   */
  reports?: { notFoundRetryMin: readonly number[] };
  /**
   * 재무 주요계정 일괄 적재 등록 설정 (P3-M1, FIN_BULK_YEARS·FIN_BULK_REFRESH_DAYS).
   * 생략하면(FIN_BULK_ENABLED=false) 자동 등록하지 않는다 (관리자 수동 갱신은 그대로 동작)
   */
  finBulk?: { years: number; refreshDays: number };
  /**
   * 관심 회사 전체 재무제표 자동 조회 설정 (P3-M3, 연도 창·갱신 주기는 FIN_BULK_YEARS·FIN_BULK_REFRESH_DAYS).
   * 생략하면(FIN_FULL_ENABLED=false) 자동 등록하지 않는다 (관리자 버튼은 그대로 동작)
   */
  finFull?: { years: number; refreshDays: number };
  /**
   * 관심 회사 지분 데이터 자동 갱신 설정 (P4-M1, OWNERSHIP_REFRESH_DAYS).
   * 생략하면(OWNERSHIP_ENABLED=false) 자동 등록하지 않는다 (관리자 갱신 라우트는 그대로 동작)
   */
  ownership?: { refreshDays: number };
}

export interface TickDeps {
  db: DbOrTx;
  clock: Clock;
  logger: Logger;
  /**
   * 완료 작업 보존 기간 (env: JOB_RETENTION_SUCCEEDED_DAYS / JOB_RETENTION_FAILED_DAYS).
   * 생략 시 DEFAULT_JOB_RETENTION (env 기본값과 동일)
   */
  jobRetention?: JobRetention;
  /** 생략하면 작업 등록(폴링·동기화·백필 재개)을 하지 않는다 (정리 작업만) */
  schedule?: SchedulerConfig;
  /** 사업보고서 색인 스윕 설정 (P2-M2). 생략하면(REPORT_INDEX_ENABLED=false) 색인 스윕을 하지 않는다 */
  reportIndex?: { embedModel: string };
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

  // 인증 테이블 정리 (웹 로그인 시에도 정리하지만, 로그인이 없으면 쌓이기만 하므로 tick 에서도 수행).
  // 두 테이블 모두 단일 관리자 규모라 작다 (login_attempt 는 전역 상한 때문에 하루 최대 약 1만 행)
  const now = deps.clock.now();
  const sessions = await purgeExpiredSessions(deps.db, now);
  const attempts = await purgeOldLoginAttempts(deps.db, now);
  if (sessions > 0 || attempts > 0) {
    deps.logger.info('scheduler.purged_auth', { sessions, attempts });
  }

  // 요청 상한 버킷 정리. 정확성은 정리에 의존하지 않으므로(만료 행은 다음 소비 때 초기화) 실패해도
  // 작업 등록을 막지 않는다 (예: 0005 마이그레이션 전 기동)
  try {
    const buckets = await purgeExpiredRateLimits(deps.db, now);
    if (buckets > 0) deps.logger.info('scheduler.purged_rate_limits', { count: buckets });
  } catch (err) {
    deps.logger.warn('scheduler.rate_limit_purge_failed', { err });
  }

  // 만료된 halt 정리 (ADR-022). 조건부 DELETE 한 문장이라 새 halt 와 경합하지 않는다
  if (await clearExpiredDartHalt(deps.db, deps.clock.now())) {
    deps.logger.info('scheduler.dart_halt_cleared');
  }

  // 작업이 죽어 남은 Slack 전송 행 정리 (scheduleJobs 는 halt 중 바로 반환하므로 여기서 실행한다)
  try {
    const swept = await sweepStaleSlackDeliveries(deps.db, deps.clock.now());
    if (swept.unknown > 0 || swept.failed > 0) {
      deps.logger.warn('scheduler.slack_deliveries_swept', { ...swept });
    }
  } catch (err) {
    deps.logger.warn('scheduler.slack_sweep_failed', { err });
  }

  // 요약 상태 정리 (M5). halt 중에도 실행한다 (원문·LLM 호출 없음, DB 정리와 작업 등록만)
  try {
    const swept = await sweepSummaries(deps.db, deps.clock.now());
    if (swept.leaseExpired > 0 || swept.noSource > 0 || swept.abandoned > 0 || swept.requeued > 0) {
      deps.logger.warn('scheduler.summaries_swept', { ...swept });
    }
  } catch (err) {
    deps.logger.warn('scheduler.summary_sweep_failed', { err });
  }

  // Q&A 질문 정리 (P2-M3). halt 중에도 실행한다 (외부 호출 없음, DB 정리만)
  try {
    const swept = await sweepQaQuestions(deps.db, deps.clock.now());
    if (swept.leaseExpired > 0 || swept.queuedExpired > 0) {
      deps.logger.warn('scheduler.qa_swept', { ...swept });
    }
  } catch (err) {
    deps.logger.warn('scheduler.qa_sweep_failed', { err });
  }

  // 사업보고서 색인 스윕 (P2-M2). halt 중에도 실행한다 (OpenDART 호출 없음, DB 정리와 작업 등록만)
  if (deps.reportIndex) {
    try {
      await sweepReportIndex(deps.db, deps.clock.now(), deps.reportIndex, deps.logger);
    } catch (err) {
      deps.logger.warn('scheduler.report_index_sweep_failed', { err });
    }
  }

  if (deps.schedule) await scheduleJobs(deps, deps.schedule);
}

/** 작업 등록 (halt 가 유효하면 아무것도 등록하지 않는다) */
export async function scheduleJobs(deps: TickDeps, cfg: SchedulerConfig): Promise<void> {
  const now = deps.clock.now();
  const halt = await getDartHalt(deps.db);
  if (isDartHaltActive(halt, now)) return;

  await enqueueDuePoll(deps, cfg, now);
  await enqueueDueMasterSync(deps, cfg, now);
  const softCapReached = (await countDartCalls(deps.db, toKstDate(now))) >= cfg.softCap;
  if (!softCapReached) {
    await enqueueDueMarketSync(deps, cfg, now);
    if (cfg.finBulk) await enqueueDueFinBulkLoad(deps, cfg.finBulk, now);
    if (cfg.finFull) await enqueueDueFinFullFetches(deps, cfg.finFull, now);
    await resumeStalledBackfills(deps, now);
    if (cfg.documents) await requeueDocuments(deps.db, now, cfg.documents, deps.logger);
    if (cfg.reports) await enqueueDueReportDiscoveries(deps.db, now, deps.logger);
    if (cfg.ownership) await enqueueDueOwnershipRefreshes(deps.db, now, cfg.ownership, deps.logger);
    else await enqueuePendingManualOwnershipRefreshes(deps.db, now, deps.logger);
  }
}

/** 현재 슬롯의 정기 폴링 등록. 반환: 등록한 작업 ID (없으면 null) */
export async function enqueueDuePoll(
  deps: TickDeps,
  cfg: SchedulerConfig,
  now: Date,
): Promise<number | null> {
  const [target] = await deps.db
    .select({ id: workspaceMember.id })
    .from(workspaceMember)
    .where(and(isNull(workspaceMember.effectiveTo), eq(workspaceMember.backfillStatus, 'done')))
    .limit(1);
  if (!target) return null;
  const slot = await duePollSlot(deps.db, now, cfg.poll);
  if (!slot) return null;
  const res = await enqueueJob(
    deps.db,
    'poll.run',
    { kind: 'scheduled', slotStart: slot.toISOString() },
    { now },
  );
  if (res.deduped) return null;
  deps.logger.info('scheduler.poll_enqueued', { jobId: res.id, slotStart: slot });
  return res.id;
}

/** 마스터 동기화 등록 (주기 경과 또는 최초). 반환: 등록한 작업 ID (없으면 null) */
export async function enqueueDueMasterSync(
  deps: TickDeps,
  cfg: SchedulerConfig,
  now: Date,
): Promise<number | null> {
  const [okRow] = await deps.db
    .select({ at: max(corpMasterSync.finishedAt) })
    .from(corpMasterSync)
    .where(sql`${corpMasterSync.status} in ('success', 'skipped')`);
  const [anyRow] = await deps.db.select({ at: max(corpMasterSync.startedAt) }).from(corpMasterSync);
  const lastOk = okRow?.at ?? null;
  const lastAttempt = anyRow?.at ?? null;
  if (lastOk && now.getTime() - lastOk.getTime() < cfg.masterSyncIntervalDays * DAY) return null;
  if (lastAttempt && now.getTime() - lastAttempt.getTime() < MASTER_SYNC_RETRY_MS) return null;
  const res = await enqueueJob(
    deps.db,
    'master.sync',
    { reason: lastOk ? 'scheduled' : 'empty' },
    { now },
  );
  if (res.deduped) return null;
  deps.logger.info('scheduler.master_sync_enqueued', { jobId: res.id });
  return res.id;
}

/** 시장 구분 일괄 갱신 등록 (MK3). 반환: 등록한 작업 ID (없으면 null) */
export async function enqueueDueMarketSync(
  deps: TickDeps,
  cfg: SchedulerConfig,
  now: Date,
): Promise<number | null> {
  // 마스터가 없으면 갱신할 대상이 없다
  const [master] = await deps.db
    .select({ id: corpMasterSync.id })
    .from(corpMasterSync)
    .where(sql`${corpMasterSync.status} in ('success', 'skipped')`)
    .limit(1);
  if (!master) return null;
  const state = await readMarketSyncState(deps.db);
  const lastSuccess = state?.lastSuccessAt ? Date.parse(state.lastSuccessAt) : null;
  if (lastSuccess !== null && now.getTime() - lastSuccess < cfg.marketSyncIntervalDays * DAY) {
    return null;
  }
  if (state && now.getTime() - Date.parse(state.startedAt) < MARKET_SYNC_RETRY_MS) return null;
  const res = await enqueueJob(deps.db, 'master.market_sync', { reason: 'scheduled' }, { now });
  if (res.deduped) return null;
  deps.logger.info('scheduler.market_sync_enqueued', { jobId: res.id });
  return res.id;
}

/** 재무 주요계정 일괄 적재 등록 (P3-M1). 반환: 등록한 작업 ID (없으면 null) */
export async function enqueueDueFinBulkLoad(
  deps: TickDeps,
  cfg: { years: number; refreshDays: number },
  now: Date,
): Promise<number | null> {
  // 마스터 동기화 성공 기록과 상장사가 있어야 적재할 대상이 있다 (마스터는 비어 있으면 자동 등록된다)
  const [master] = await deps.db
    .select({ id: corpMasterSync.id })
    .from(corpMasterSync)
    .where(sql`${corpMasterSync.status} in ('success', 'skipped')`)
    .limit(1);
  if (!master) return null;
  if (!(await hasListedCorp(deps.db))) return null;
  const due = planFinPeriods(await readFinPeriods(deps.db), now, cfg, { applyRetryGap: true });
  if (due.length === 0) return null;
  const res = await enqueueJob(deps.db, 'fin.bulk_load', { reason: 'scheduled' }, { now });
  if (res.deduped) return null;
  deps.logger.info('scheduler.fin_bulk_enqueued', {
    jobId: res.id,
    periods: due.map((p) => `${p.bsnsYear}/${p.reprtCode}:${p.kind}`),
  });
  return res.id;
}

/** 관심 회사 전체 재무제표 조회 등록 (P3-M3). 반환: 등록한 작업 수 */
export async function enqueueDueFinFullFetches(
  deps: TickDeps,
  cfg: { years: number; refreshDays: number },
  now: Date,
): Promise<number> {
  // 마스터 동기화 성공 기록이 있어야 상장 여부를 알 수 있다
  const [master] = await deps.db
    .select({ id: corpMasterSync.id })
    .from(corpMasterSync)
    .where(sql`${corpMasterSync.status} in ('success', 'skipped')`)
    .limit(1);
  if (!master) return 0;
  const corps = await listFullSweepCorps(deps.db, now);
  if (corps.length === 0) return 0;
  const years = targetFinPeriods(now, cfg.years).map((p) => p.bsnsYear);
  const states = await readFullStates(deps.db, corps, years);
  let enqueued = 0;
  for (const corpCode of corps) {
    const due = planFullItems(
      states.filter((s) => s.corpCode === corpCode),
      now,
      cfg,
      { reason: 'scheduled' },
    );
    if (due.length === 0) continue;
    const res = await enqueueJob(
      deps.db,
      'fin.fetch_full',
      { corpCode, reason: 'scheduled' },
      { now },
    );
    if (res.deduped) continue;
    enqueued++;
    deps.logger.info('scheduler.fin_full_enqueued', {
      jobId: res.id,
      corpCode,
      items: due.map((d) => `${d.bsnsYear}/${d.fsDiv}:${d.kind}`),
    });
  }
  return enqueued;
}

/**
 * 최근 연속 실패(failed/dead) 횟수에 따른 백필 재개 대기 시간.
 * 0회(정상 종료·소프트 상한·halt 후) 15분, 1회 1시간, 2회 6시간, 3회 이상 24시간.
 * 영구 오류가 있는 회사의 백필이 15분마다 무한 반복되며 호출을 쓰지 않도록 한다.
 */
export function backfillResumeCooldownMs(recentFailures: number): number {
  if (recentFailures <= 0) return BACKFILL_RESUME_COOLDOWN_MS;
  if (recentFailures === 1) return 60 * MIN;
  if (recentFailures === 2) return 6 * 60 * MIN;
  return 24 * 60 * MIN;
}

/** 백오프 계산에 볼 최근 작업 수 */
const BACKFILL_FAILURE_LOOKBACK = 3;

/** 끝나지 않은 백필 재개 (소프트 상한 해제 후, halt 해제 후, 작업 소진 후). 반환: 등록한 작업 수 */
export async function resumeStalledBackfills(deps: TickDeps, now: Date): Promise<number> {
  const res = await deps.db.execute(sql`
    SELECT m.id, m.corp_code
    FROM workspace_member m
    WHERE m.effective_to IS NULL
      AND m.backfill_status IN ('pending', 'running', 'paused_cap')
      AND NOT EXISTS (
        SELECT 1 FROM jobs j
        WHERE j.dedupe_key = 'backfill:' || m.id::text AND j.status IN ('queued', 'running')
      )
    ORDER BY m.id
  `);
  let enqueued = 0;
  for (const row of res.rows as Array<{ id: unknown; corp_code: string }>) {
    const memberId = Number(row.id);
    const dedupeKey = `backfill:${memberId}`;
    // 최근 완료 작업들: 맨 앞부터 연속된 failed/dead 수로 대기 시간을 정한다
    const recent = await deps.db.execute(sql`
      SELECT status, finished_at FROM jobs
      WHERE dedupe_key = ${dedupeKey} AND status IN ('succeeded', 'failed', 'dead')
      ORDER BY id DESC
      LIMIT ${BACKFILL_FAILURE_LOOKBACK}
    `);
    const jobs = recent.rows as Array<{ status: string; finished_at: Date | string | null }>;
    let failures = 0;
    for (const j of jobs) {
      if (j.status === 'failed' || j.status === 'dead') failures++;
      else break;
    }
    const last = jobs[0]?.finished_at ? new Date(jobs[0].finished_at) : null;
    const cooldown = backfillResumeCooldownMs(failures);
    if (last && now.getTime() - last.getTime() < cooldown) continue;
    const job = await enqueueJob(
      deps.db,
      'backfill.company',
      { corpCode: row.corp_code, memberId },
      { now },
    );
    if (!job.deduped) {
      enqueued++;
      deps.logger.info('scheduler.backfill_resumed', {
        jobId: job.id,
        memberId,
        recentFailures: failures,
      });
    }
  }
  return enqueued;
}

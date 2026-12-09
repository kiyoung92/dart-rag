// 워커 큐 핸들러 레지스트리 (dart 레인 + side 레인의 LLM 설정 작업).
// - master.sync: 회사 마스터 동기화. 실제로 바뀐 내용이 있으면(success) master.market_sync 를 이어서 등록한다
// - master.market_sync: 시장 구분(corp_cls) 일괄 갱신
// - poll.run: 정기/수동 폴링
// - backfill.company: 구성원 추가/재추가 시 과거 공시 백필
// - llm.models_refresh / llm.connection_test (side 레인, M3): deps.llm 이 있을 때만 등록한다
// M4 에서 document.fetch, notify.slack, summary.generate 가 추가된다.
// 새 알림 직후 같은 트랜잭션에서 실행할 아웃박스 훅(onAlertCreated)은 M4 에서 연결한다 (M2 는 알림 행만 생성).

import { runBackfill, type BackfillConfig } from '../core/ingestion/backfill';
import { runPoll, type PollConfig } from '../core/ingestion/poll';
import { markCompanyFailure } from '../core/ingestion/run-state';
import type { AlertCreatedHook } from '../core/ingestion/persist';
import type { HandlerRegistry, JobHandler } from '../core/jobs/runner';
import { NonRetryableJobError } from '../core/jobs/runner';
import { enqueueJob } from '../core/jobs/queues';
import { runMarketSync, type MarketSyncConfig } from '../core/master/market-sync';
import { runMasterSync } from '../core/master/sync';
import { runConnectionTestJob, runModelsRefreshJob } from '../core/llm/jobs';
import type { LlmWorkerDeps } from '../core/llm/types';
import type { OpenDartClient } from '../core/opendart/client';
import { DartError } from '../core/opendart/types';
import type { Db } from '../db/client';

/** 작업 실행 파라미터 (워커 env 에서 만든다) */
export interface WorkerJobConfig {
  poll: PollConfig;
  backfill: BackfillConfig;
  marketSync: MarketSyncConfig;
}

/** env 기본값과 같은 설정 */
export const DEFAULT_WORKER_JOB_CONFIG: Readonly<WorkerJobConfig> = {
  poll: { lookbackDays: 7, pageCount: 100 },
  backfill: { backfillDays: 90, pageCount: 100, catchUpOverlapDays: 7 },
  marketSync: { maxCompanyCalls: 1000, pageCount: 100, intervalDays: 7 },
};

export interface HandlerDeps {
  db: Db;
  client: OpenDartClient;
  /** 생략 시 DEFAULT_WORKER_JOB_CONFIG */
  config?: WorkerJobConfig;
  /** 새 알림 아웃박스 훅 (M4) */
  onAlertCreated?: AlertCreatedHook;
  /** LLM 설정 작업 의존성 (M3). 생략하면 LLM 작업 핸들러를 등록하지 않는다 */
  llm?: LlmWorkerDeps;
}

/** 재시도해도 소용없는 OpenDART 오류(halt, 요청 오류 등)는 즉시 실패로 돌린다 */
function toJobError(err: unknown): unknown {
  if (err instanceof DartError && !err.retryable) {
    return new NonRetryableJobError(`${err.errorClass}: ${err.message}`, { cause: err });
  }
  return err;
}

export function createMasterSyncHandler(deps: HandlerDeps): JobHandler<'master.sync'> {
  return async ({ clock, logger, signal }) => {
    let result;
    try {
      result = await runMasterSync({ db: deps.db, client: deps.client, clock, logger, signal });
    } catch (err) {
      throw toJobError(err);
    }
    if (result.status === 'success') {
      const job = await enqueueJob(
        deps.db,
        'master.market_sync',
        { reason: 'after_master_sync' },
        { now: clock.now() },
      );
      logger.info('master.market_sync_enqueued', { jobId: job.id, deduped: job.deduped });
    }
  };
}

export function createMarketSyncHandler(deps: HandlerDeps): JobHandler<'master.market_sync'> {
  const config = deps.config ?? DEFAULT_WORKER_JOB_CONFIG;
  return async ({ clock, logger, signal }) => {
    // 중단(halt·소프트 상한·양보)은 실행 기록(system_state)에 남기고 작업은 정상 종료한다.
    // 스케줄러가 재시도 간격 후 다시 등록한다
    await runMarketSync(
      { db: deps.db, client: deps.client, clock, logger, signal },
      config.marketSync,
    );
  };
}

export function createPollHandler(deps: HandlerDeps): JobHandler<'poll.run'> {
  const config = deps.config ?? DEFAULT_WORKER_JOB_CONFIG;
  return async ({ payload, clock, logger, signal }) => {
    // 회사별 실패·halt 는 poll_run/poll_company_run 에 기록되므로 작업 자체는 정상 종료한다
    await runPoll(
      {
        db: deps.db,
        client: deps.client,
        clock,
        logger,
        signal,
        onAlertCreated: deps.onAlertCreated,
      },
      config.poll,
      {
        kind: payload.kind,
        slotStart: payload.slotStart ? new Date(payload.slotStart) : null,
      },
    );
  };
}

export function createBackfillHandler(deps: HandlerDeps): JobHandler<'backfill.company'> {
  const config = deps.config ?? DEFAULT_WORKER_JOB_CONFIG;
  return async ({ payload, clock, logger, signal }) => {
    let res;
    try {
      res = await runBackfill(
        { db: deps.db, client: deps.client, clock, logger, signal },
        config.backfill,
        { corpCode: payload.corpCode, memberId: payload.memberId },
      );
    } catch (err) {
      // 예상하지 못한 실패(DB 오류 등)도 회사 상태(company_poll_state.last_error_class)에 남겨
      // 상태 화면(getStatus companies[].lastErrorClass)에서 보이게 한다. 기록 실패는 원래 오류를 가리지 않는다
      await markCompanyFailure(
        deps.db,
        payload.corpCode,
        clock.now(),
        'internal_error',
        null,
      ).catch(() => undefined);
      throw err;
    }
    // 실패(재시도 후에도 네트워크/5xx, 요청 오류 등)만 작업 실패로 돌린다. 이 경우 회사 상태에는
    // ingestCompany 가 이미 오류 분류를 기록했다. 반복 실패 시 스케줄러가 재개 간격을 늘린다 (1h → 6h → 24h).
    // halt·소프트 상한은 구성원 상태로 남기고 스케줄러가 해제 후 다시 등록한다
    if (res.outcome === 'failed') {
      throw toJobError(res.error ?? new Error('백필 실패'));
    }
  };
}

export function createModelsRefreshHandler(
  deps: HandlerDeps & { llm: LlmWorkerDeps },
): JobHandler<'llm.models_refresh'> {
  return async ({ job, clock, logger, signal }) => {
    // 연결 실패 등은 system_state 에 오류 코드로 기록하고 작업은 정상 종료한다
    await runModelsRefreshJob({ db: deps.db, llm: deps.llm, clock, logger, signal, jobId: job.id });
  };
}

export function createConnectionTestHandler(
  deps: HandlerDeps & { llm: LlmWorkerDeps },
): JobHandler<'llm.connection_test'> {
  return async ({ job, payload, clock, logger, signal }) => {
    await runConnectionTestJob(
      { db: deps.db, llm: deps.llm, clock, logger, signal, jobId: job.id },
      payload.provider,
    );
  };
}

export function createHandlers(deps: HandlerDeps): HandlerRegistry {
  const registry: HandlerRegistry = {
    'master.sync': createMasterSyncHandler(deps),
    'master.market_sync': createMarketSyncHandler(deps),
    'poll.run': createPollHandler(deps),
    'backfill.company': createBackfillHandler(deps),
  };
  if (deps.llm) {
    const llmDeps = { ...deps, llm: deps.llm };
    registry['llm.models_refresh'] = createModelsRefreshHandler(llmDeps);
    registry['llm.connection_test'] = createConnectionTestHandler(llmDeps);
  }
  return registry;
}

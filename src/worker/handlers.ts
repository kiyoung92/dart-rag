// 워커 큐 핸들러 레지스트리 (dart 레인 + side 레인의 LLM 설정 작업).
// - master.sync: 회사 마스터 동기화. 실제로 바뀐 내용이 있으면(success) master.market_sync 를 이어서 등록한다
// - master.market_sync: 시장 구분(corp_cls) 일괄 갱신
// - poll.run: 정기/수동 폴링
// - backfill.company: 구성원 추가/재추가 시 과거 공시 백필
// - llm.models_refresh / llm.connection_test (side 레인, M3): deps.llm 이 있을 때만 등록한다
// - notify.slack (side 레인, M4): 항상 등록한다. 웹훅이 없으면 남은 pending 행을 skipped 로 정리한다
//   (deps.slack 이 없으면 Slack 비활성 기본값을 쓴다)
// - document.fetch (dart 레인, M5): deps.documents 가 있을 때만 등록한다
// - report.discover (dart 레인, P2-M1): deps.documents 와 deps.reports 가 모두 있을 때만 등록한다
// - report.index (llm 레인, P2-M2): deps.reportIndex 가 있을 때만 등록한다 (REPORT_INDEX_ENABLED).
//   텍스트 생성 제공자(deps.llm·LLM_PROVIDER)와 무관하다 (임베딩은 Ollama 전용, D11)
// - summary.generate (llm 레인, M5): deps.summary 와 deps.llm 이 모두 있을 때 등록한다.
//   deps.summary 만 있고 deps.llm 이 없으면 createHandlers 가 오류를 던진다 (M6, 기동 시 실패)
// - qa.answer (llm 레인, P2-M3): deps.qa 와 deps.llm 이 모두 있을 때 등록한다.
//   deps.qa 만 있고 deps.llm 이 없으면 createHandlers 가 오류를 던진다 (summary 와 같은 규칙)
// - fin.bulk_load (dart 레인, P3-M1): 항상 등록한다 (FIN_BULK_ENABLED 는 스케줄러 자동 등록만 끈다.
//   관리자의 수동 갱신은 항상 처리한다). 설정은 deps.finBulk, 없으면 기본값(5개 연도, 7일)
// - fin.fetch_full (dart 레인, P3-M3): 항상 등록한다 (FIN_FULL_ENABLED 는 스케줄러 자동 등록만 끈다.
//   관리자의 전체 재무제표 불러오기는 항상 처리한다). 연도 창·갱신 주기는 deps.finBulk 와 같다 (없으면 기본값)
// - ownership.refresh (dart 레인, P4-M1): 항상 등록한다 (OWNERSHIP_ENABLED 는 스케줄러 자동 등록만 끈다.
//   관리자의 지분 갱신 요청은 항상 처리한다). 갱신 주기는 deps.ownership, 없으면 기본값(7일)
// - 새 알림 아웃박스 훅(onAlertCreated): 지정하지 않으면 Slack 아웃박스 훅(deps.slack 이 있을 때)과
//   요약 아웃박스 훅(deps.summary 와 deps.documents 가 있을 때, Slack 과 무관)을 이 순서로 묶어
//   poll.run 에만 연결한다 (같은 트랜잭션. 백필은 알림을 만들지 않는다)

import { runBackfill, type BackfillConfig } from '../core/ingestion/backfill';
import { runPoll, type PollConfig } from '../core/ingestion/poll';
import { markCompanyFailure } from '../core/ingestion/run-state';
import type { AlertCreatedHook } from '../core/ingestion/persist';
import type { HandlerRegistry, JobHandler } from '../core/jobs/runner';
import { NonRetryableJobError, YIELD_JOB } from '../core/jobs/runner';
import { enqueueJob } from '../core/jobs/queues';
import { runMarketSync, type MarketSyncConfig } from '../core/master/market-sync';
import { runMasterSync } from '../core/master/sync';
import { runFinBulkLoad } from '../core/financials/bulk-load';
import { runFinFetchFull } from '../core/financials/fetch-full';
import { runOwnershipRefresh } from '../core/ownership/refresh';
import { runConnectionTestJob, runModelsRefreshJob } from '../core/llm/jobs';
import type { LlmWorkerDeps } from '../core/llm/types';
import {
  documentFetchMaxAttempts,
  runDocumentFetch,
  type DocumentWorkerConfig,
} from '../core/documents/fetch';
import type { StructuredGenerateFn } from '../core/llm/types';
import { composeAlertHooks, createAlertOutboxHook } from '../core/notifications/outbox';
import { runQaAnswer, type QaWorkerConfig } from '../core/qa/answer';
import type { EmbedFn } from '../core/llm/embed-ollama';
import { runSummaryGenerate, type SummaryWorkerConfig } from '../core/summaries/generate';
import { createSummaryOutboxHook } from '../core/summaries/hook';
import { noopSlackPacer } from '../core/notifications/pacer';
import { deliverSlackAlert } from '../core/notifications/slack-delivery';
import { DEFAULT_SLACK_TIMEOUT_MS, type SlackWorkerDeps } from '../core/notifications/types';
import type { OpenDartClient } from '../core/opendart/client';
import { runReportDiscovery } from '../core/reports/discover';
import { runReportIndexUnit, type ReportIndexConfig } from '../core/reports/index-job';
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
  /**
   * 새 알림 아웃박스 훅 (M4). 생략하면 Slack 아웃박스 훅(deps.slack)과 요약 아웃박스 훅
   * (deps.summary + deps.documents)을 묶는다 (둘 다 없으면 훅 없음 — 알림 행만 생성)
   */
  onAlertCreated?: AlertCreatedHook;
  /** Slack 전송 의존성 (M4). 생략하면 notify.slack 은 웹훅 없음으로 처리한다 (skipped) */
  slack?: SlackWorkerDeps;
  /** LLM 설정 작업 의존성 (M3). 생략하면 LLM 작업 핸들러를 등록하지 않는다 */
  llm?: LlmWorkerDeps;
  /** 원문 수집 설정 (M5). 생략하면 document.fetch 를 등록하지 않는다 */
  documents?: DocumentWorkerConfig;
  /**
   * 요약 생성 설정 (M5). deps.llm 이 반드시 함께 있어야 하며(없으면 createHandlers 가 던진다) summary.generate 를 등록하고,
   * deps.documents 와 함께 있으면 요약 아웃박스 훅을 연결한다. generate 는 테스트용 주입 (생략 시 실제 제공자 호출)
   */
  summary?: SummaryWorkerConfig & { generate?: StructuredGenerateFn };
  /**
   * 사업보고서 Q&A 설정 (P2-M3). deps.llm 이 반드시 함께 있어야 하며(없으면 createHandlers 가 던진다) qa.answer 를 등록한다.
   * generate·embed 는 테스트용 주입 (생략 시 실제 제공자 호출·Ollama /api/embed)
   */
  qa?: QaWorkerConfig & { generate?: StructuredGenerateFn; embed?: EmbedFn };
  /**
   * 사업보고서 탐색 설정 (P2-M1). deps.documents 와 함께 있을 때 report.discover 를 등록한다
   * (보고서 원문 document.fetch 의 max_attempts 는 documents.notFoundRetryMin 으로 계산한다)
   */
  reports?: ReportsWorkerConfig;
  /**
   * 사업보고서 색인 설정 (P2-M2). 있으면 report.index 를 등록한다. fetch 에는 기본값이 없다.
   * embed·unitChunks 는 테스트용 주입 (생략 시 실제 Ollama /api/embed, 64청크 단위)
   */
  reportIndex?: ReportIndexConfig;
  /**
   * 재무 주요계정 일괄 적재 설정 (P3-M1, FIN_BULK_YEARS·FIN_BULK_REFRESH_DAYS). 생략하면 기본값.
   * 전체 재무제표 조회(fin.fetch_full, P3-M3)도 같은 연도 창·갱신 주기를 쓴다
   */
  finBulk?: FinBulkWorkerConfig;
  /** 지분 갱신 설정 (P4-M1, OWNERSHIP_REFRESH_DAYS). 생략하면 기본값 */
  ownership?: OwnershipWorkerConfig;
}

/** 지분 갱신 설정 */
export interface OwnershipWorkerConfig {
  refreshDays: number;
}

/** 재무 주요계정 일괄 적재 설정 */
export interface FinBulkWorkerConfig {
  years: number;
  refreshDays: number;
}

/** 사업보고서 탐색 설정 (REPORT_DISCOVERY_LOOKBACK_DAYS, LIST_PAGE_COUNT) */
export interface ReportsWorkerConfig {
  lookbackDays: number;
  pageCount: number;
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

export function createFinBulkLoadHandler(deps: HandlerDeps): JobHandler<'fin.bulk_load'> {
  return async ({ payload, clock, logger, signal }) => {
    // 중단(halt·소프트 상한·취소)은 fin_load_period 에 paused 로 남기고 작업은 정상 종료한다.
    // 스케줄러가 해제 후 커서부터 다시 등록한다. 정기 폴링에 양보하면 같은 작업이 이어서 실행된다 (YIELD_JOB)
    const result = await runFinBulkLoad(
      { db: deps.db, client: deps.client, clock, logger, signal },
      {
        years: deps.finBulk?.years,
        refreshDays: deps.finBulk?.refreshDays,
        reason: payload.reason,
        requestedAt: payload.requestedAt ? new Date(payload.requestedAt) : undefined,
      },
    );
    if (result.stopReason === 'yielded') return YIELD_JOB;
  };
}

export function createFinFetchFullHandler(deps: HandlerDeps): JobHandler<'fin.fetch_full'> {
  return async ({ payload, clock, logger, signal }) => {
    // 항목 실패는 fin_full_statement 에 남기고 계속한다. 중단(halt·소프트 상한·취소)은 정상 종료하며
    // 스케줄러 스윕이 해제 후 남은 항목을 다시 등록한다. 정기 폴링에 양보하면 같은 작업이 이어서 실행된다 (YIELD_JOB)
    const result = await runFinFetchFull(
      { db: deps.db, client: deps.client, clock, logger, signal },
      {
        corpCode: payload.corpCode,
        years: deps.finBulk?.years,
        refreshDays: deps.finBulk?.refreshDays,
        reason: payload.reason,
        requestedAt: payload.requestedAt ? new Date(payload.requestedAt) : undefined,
      },
    );
    if (result.stopReason === 'yielded') return YIELD_JOB;
  };
}

export function createOwnershipRefreshHandler(deps: HandlerDeps): JobHandler<'ownership.refresh'> {
  return async ({ payload, clock, logger, signal }) => {
    // 항목 실패는 상태 테이블에 남기고 계속한다. 중단(halt·소프트 상한·취소)은 보류(deferred)로 기록하고 정상 종료하며
    // 스케줄러 스윕이 해제 후 남은 항목을 다시 등록한다 (수동 요청은 보류 기록 pendingManual 로 같은 requestedAt 의 수동 작업을 다시 등록).
    // 정기 폴링에 양보하면 같은 작업이 이어서 실행된다 (YIELD_JOB)
    const result = await runOwnershipRefresh(
      { db: deps.db, client: deps.client, clock, logger, signal },
      {
        corpCode: payload.corpCode,
        refreshDays: deps.ownership?.refreshDays,
        reason: payload.reason,
        requestedAt: payload.requestedAt ? new Date(payload.requestedAt) : undefined,
      },
    );
    if (result.outcome === 'yielded') return YIELD_JOB;
  };
}

/** 지정한 훅, 없으면 Slack 아웃박스 훅(deps.slack)과 요약 아웃박스 훅(deps.summary + deps.documents)의 조합 */
function resolveAlertHook(deps: HandlerDeps): AlertCreatedHook | undefined {
  if (deps.onAlertCreated) return deps.onAlertCreated;
  const hooks: AlertCreatedHook[] = [];
  if (deps.slack) {
    hooks.push(
      createAlertOutboxHook({
        slackEnabled: Boolean(deps.slack.webhookUrl),
        slackMaxRetries: deps.slack.maxRetries,
      }),
    );
  }
  if (deps.summary && deps.documents) {
    hooks.push(
      createSummaryOutboxHook({
        envProvider: deps.summary.envProvider,
        documentFetchMaxAttempts: documentFetchMaxAttempts(deps.documents.notFoundRetryMin),
      }),
    );
  }
  if (hooks.length === 0) return undefined;
  if (hooks.length === 1) return hooks[0];
  return composeAlertHooks(...hooks);
}

export function createPollHandler(deps: HandlerDeps): JobHandler<'poll.run'> {
  const config = deps.config ?? DEFAULT_WORKER_JOB_CONFIG;
  const onAlertCreated = resolveAlertHook(deps);
  return async ({ payload, clock, logger, signal }) => {
    // 회사별 실패·halt 는 poll_run/poll_company_run 에 기록되므로 작업 자체는 정상 종료한다
    await runPoll(
      {
        db: deps.db,
        client: deps.client,
        clock,
        logger,
        signal,
        onAlertCreated,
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

export function createDocumentFetchHandler(
  deps: HandlerDeps & { documents: DocumentWorkerConfig },
): JobHandler<'document.fetch'> {
  return async ({ job, payload, clock, logger, signal }) => {
    // 예상 가능한 결과(원문 없음·추출 실패·보류)는 문서·요약 상태로 남기고 정상 종료한다.
    // 014 지연 재시도는 RetryJobError(고정 메시지), 재시도 가능한 네트워크 오류는 그대로 던진다
    await runDocumentFetch(
      { db: deps.db, client: deps.client, clock, logger, signal, job },
      payload.rceptNo,
      deps.documents,
    );
  };
}

export function createSummaryGenerateHandler(
  deps: HandlerDeps & { llm: LlmWorkerDeps; summary: NonNullable<HandlerDeps['summary']> },
): JobHandler<'summary.generate'> {
  const { generate, ...cfg } = deps.summary;
  return async ({ payload, clock, logger, signal }) => {
    // 결과(ready·검증 실패·실패·한도 초과 등)는 filing_summary 에 남기고 정상 종료한다 (큐 재시도 없음, AC22)
    await runSummaryGenerate(
      { db: deps.db, llm: deps.llm, generate, clock, logger, signal, cfg },
      payload.rceptNo,
    );
  };
}

export function createQaAnswerHandler(
  deps: HandlerDeps & { llm: LlmWorkerDeps; qa: NonNullable<HandlerDeps['qa']> },
): JobHandler<'qa.answer'> {
  const { generate, embed, ...cfg } = deps.qa;
  return async ({ payload, clock, logger, signal }) => {
    // 결과(ready·근거 없음·검증 실패·한도 초과·실패)는 qa_question 에 남기고 정상 종료한다 (큐 재시도 없음, P2-18).
    // 예상하지 못한 DB 오류는 던진다 — 작업이 끝나면 스윕이 질문을 failed(lease_expired)로 정리한다
    await runQaAnswer(
      { db: deps.db, llm: deps.llm, generate, embed, clock, logger, signal, cfg },
      payload.questionId,
    );
  };
}

export function createReportDiscoverHandler(
  deps: HandlerDeps & { documents: DocumentWorkerConfig; reports: ReportsWorkerConfig },
): JobHandler<'report.discover'> {
  return async ({ payload, clock, logger, signal }) => {
    // 결과(성공·보류·DART 실패)는 report_discovery_state 에 남기고 정상 종료한다 (큐 재시도 없음).
    // 스케줄러 스윕이 연속 실패 수에 따른 간격 후 다시 등록한다. 취소는 고정 메시지 오류, DB 오류는 그대로 던진다
    await runReportDiscovery(
      { db: deps.db, client: deps.client, clock, logger, signal },
      {
        lookbackDays: deps.reports.lookbackDays,
        pageCount: deps.reports.pageCount,
        notFoundRetryMin: deps.documents.notFoundRetryMin,
      },
      { corpCode: payload.corpCode },
    );
  };
}

export function createReportIndexHandler(
  deps: HandlerDeps & { reportIndex: ReportIndexConfig },
): JobHandler<'report.index'> {
  return async ({ job, payload, clock, logger, signal }) => {
    // 결과(ready·failed·대체됨)는 report 에 남기고 정상 종료한다. 남은 청크가 있으면 양보(YIELD_JOB)한다.
    // 재시도 가능한 임베딩 실패·DB 오류는 던져 큐 재시도한다
    return runReportIndexUnit({ db: deps.db, clock, logger, signal, job }, deps.reportIndex, {
      reportId: payload.reportId,
    });
  };
}

/** Slack 비활성 기본 의존성 (웹훅 없음 → 남은 pending 행은 skipped, 외부 호출 없음) */
function disabledSlackDeps(): SlackWorkerDeps {
  return {
    fetch: () => Promise.reject(new Error('Slack 비활성')),
    webhookUrl: undefined,
    maxRetries: 0,
    appBaseUrl: 'http://localhost:3000',
    dartViewerTemplate: 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo={rcept_no}',
    timeoutMs: DEFAULT_SLACK_TIMEOUT_MS,
    pacer: noopSlackPacer,
  };
}

export function createNotifySlackHandler(deps: HandlerDeps): JobHandler<'notify.slack'> {
  const slack = deps.slack ?? disabledSlackDeps();
  return async ({ payload, clock, logger, signal }) => {
    // 재시도 대기는 RetryJobError(고정 메시지)로, 그 밖의 결과는 전송 행 상태로 남기고 정상 종료한다
    await deliverSlackAlert({ db: deps.db, slack }, payload.alertId, { signal, clock, logger });
  };
}

export function createHandlers(deps: HandlerDeps): HandlerRegistry {
  // M6 (코드 F2): summary 만 있고 llm 이 없으면 요약 훅은 연결되는데 summary.generate 핸들러가 없어
  // 작업이 쌓이기만 한다. 조용히 넘어가지 않고 기동 시점에 실패시킨다
  if (deps.summary && !deps.llm) {
    throw new Error('createHandlers: summary 설정에는 llm 의존성이 필요합니다');
  }
  // P2-M3: qa 도 같은 이유로 llm 없이 주면 기동 시점에 실패시킨다
  if (deps.qa && !deps.llm) {
    throw new Error('createHandlers: qa 설정에는 llm 의존성이 필요합니다');
  }
  const registry: HandlerRegistry = {
    'master.sync': createMasterSyncHandler(deps),
    'master.market_sync': createMarketSyncHandler(deps),
    'poll.run': createPollHandler(deps),
    'backfill.company': createBackfillHandler(deps),
    'notify.slack': createNotifySlackHandler(deps),
    'fin.bulk_load': createFinBulkLoadHandler(deps),
    'fin.fetch_full': createFinFetchFullHandler(deps),
    'ownership.refresh': createOwnershipRefreshHandler(deps),
  };
  if (deps.llm) {
    const llmDeps = { ...deps, llm: deps.llm };
    registry['llm.models_refresh'] = createModelsRefreshHandler(llmDeps);
    registry['llm.connection_test'] = createConnectionTestHandler(llmDeps);
    if (deps.summary) {
      registry['summary.generate'] = createSummaryGenerateHandler({
        ...deps,
        llm: deps.llm,
        summary: deps.summary,
      });
    }
    if (deps.qa) {
      registry['qa.answer'] = createQaAnswerHandler({ ...deps, llm: deps.llm, qa: deps.qa });
    }
  }
  if (deps.reportIndex) {
    registry['report.index'] = createReportIndexHandler({ ...deps, reportIndex: deps.reportIndex });
  }
  if (deps.documents) {
    registry['document.fetch'] = createDocumentFetchHandler({ ...deps, documents: deps.documents });
    if (deps.reports) {
      registry['report.discover'] = createReportDiscoverHandler({
        ...deps,
        documents: deps.documents,
        reports: deps.reports,
      });
    }
  }
  return registry;
}

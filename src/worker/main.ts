// 워커 프로세스 진입점.
// - 작업 실행기(runner)를 레인별로 기동한다 (dart: 동시성 1, side: WORKER_SIDE_CONCURRENCY, llm: 동시성 1).
// - 기동 시 OpenDART 키 지문이 config_error halt 의 지문과 다르면(키 교체) halt 를 해제한다.
// - LLM 설정 작업(모델 목록 새로고침·연결 테스트)을 side 레인에서 처리한다 (M3).
// - Slack 전송(notify.slack)을 side 레인에서 처리한다 (M4). 기동 시 Slack 사용 여부를
//   system_state['slack_notify'] 에 보고한다 (URL 은 저장·로그하지 않고 사용 여부만).
//   env 의 LLM 키·모델이 비어 있어도 기동은 막지 않고 경고만 남긴다 (설정 화면에서 지정 가능).
// - 새 알림마다 원문 수집(document.fetch, dart 레인)과 요약 생성(summary.generate, llm 레인)을 처리한다 (M5).
//   원문 응답·해제 크기 상한은 DOCUMENT_MAX_ZIP_MB, 요약 호출 상한은 LLM_DAILY_CAP.
// - 사업보고서 탐색(report.discover, dart 레인, P2-M1)을 처리한다. REPORT_DISCOVERY_ENABLED=false 면 스케줄러가
//   탐색을 등록하지 않는다. 보고서 원문의 문단 상한은 REPORT_MAX_PARAGRAPHS.
// - 사업보고서 청크·임베딩 색인(report.index, llm 레인, P2-M2)과 색인 스윕을 처리한다. 임베딩은 Ollama
//   (OLLAMA_BASE_URL, OLLAMA_EMBED_MODEL)만 쓰며 텍스트 생성 제공자와 무관하다. REPORT_INDEX_ENABLED=false 면
//   핸들러와 스윕을 두지 않는다 (등록된 작업은 실행되지 않고 남는다).
// - 사업보고서 Q&A(qa.answer, llm 레인 우선순위 20, P2-M3)를 처리한다. 질문 임베딩은 OLLAMA_EMBED_MODEL,
//   생성은 요약과 같은 제공자·LLM_* 설정·OLLAMA_NUM_CTX 를 쓰고, 호출 상한은 QA_DAILY_CAP (요약과 별도).
//   스케줄러 tick 이 작업 없이 남은 질문을 정리한다 (failed/lease_expired).
// - WORKER_TICK_SEC 마다 스케줄러 tick 을 실행한다 (만료 리스 회수·완료 작업 정리·만료 halt 정리,
//   정기 폴링·마스터 동기화·시장 구분 갱신 등록, 멈춘 백필 재개).
// - 기동 직후 markWorkerProcess() 로 워커 프로세스임을 표시한다 (LLM API 키 복호화 런타임 경계).
// - WORKER_HEARTBEAT_FILE 이 설정되면 스케줄러 tick 이 성공할 때마다 그 파일에 현재 시각을 쓴다
//   (컨테이너 healthcheck 용 생존 신호, 최선 노력 — 실패해도 워커는 계속 동작).
// - SIGTERM/SIGINT 수신 시 새 작업 클레임을 멈추고 실행 중 작업을 기다린 뒤 DB 풀을 닫고 종료한다.

import os from 'node:os';
import { randomBytes } from 'node:crypto';
import { getWorkerEnv } from '../core/config/env';
import { createRunner } from '../core/jobs/runner';
import { markWorkerProcess } from '../core/llm/runtime';
import { createSlackPacer } from '../core/notifications/pacer';
import { reportSlackNotifyState } from '../core/notifications/state';
import { DEFAULT_SLACK_TIMEOUT_MS, type SlackWorkerDeps } from '../core/notifications/types';
import type { LlmWorkerDeps } from '../core/llm/types';
import {
  DEFAULT_DOCUMENT_MAX_ENTRIES,
  DEFAULT_DOCUMENT_MAX_PARAGRAPHS,
  type DocumentWorkerConfig,
} from '../core/documents/fetch';
import { createOpenDartClient } from '../core/opendart/client';
import { clearConfigErrorIfKeyChanged } from '../core/opendart/guard';
import { systemClock } from '../core/shared/clock';
import { createLogger } from '../core/shared/logger';
import { realSleep } from '../core/shared/sleep';
import { closeDb, getDb } from '../db/client';
import { createHandlers } from './handlers';
import { createHeartbeat } from './heartbeat';
import type { ReportIndexWorkerConfig } from '../core/reports/index-job';
import { tick, type SchedulerConfig } from './scheduler';

const SHUTDOWN_GRACE_MS = 25_000;
const MIB = 1024 * 1024;

/** env LLM_PROVIDER 에 필요한데 비어 있는 변수 이름 목록 */
function missingLlmEnv(env: ReturnType<typeof getWorkerEnv>): string[] {
  switch (env.LLM_PROVIDER) {
    case 'anthropic':
      return env.ANTHROPIC_API_KEY ? [] : ['ANTHROPIC_API_KEY'];
    case 'openai':
      return [
        ...(env.OPENAI_API_KEY ? [] : ['OPENAI_API_KEY']),
        ...(env.OPENAI_MODEL ? [] : ['OPENAI_MODEL']),
      ];
    case 'ollama':
      return env.OLLAMA_MODEL ? [] : ['OLLAMA_MODEL'];
    default:
      return [];
  }
}

async function main(): Promise<void> {
  // 가장 먼저 워커 프로세스로 표시한다 (API 키 복호화는 이 표식이 있을 때만 허용된다)
  markWorkerProcess();
  const env = getWorkerEnv();
  // 원문 수집 설정 (M5). 응답 상한과 해제 총량 상한 모두 DOCUMENT_MAX_ZIP_MB
  const documentMaxBytes = env.DOCUMENT_MAX_ZIP_MB * MIB;
  const documents: DocumentWorkerConfig = {
    notFoundRetryMin: env.DOCUMENT_NOT_FOUND_RETRY_MIN,
    maxZipBytes: documentMaxBytes,
    maxUnzippedBytes: documentMaxBytes,
    maxEntries: DEFAULT_DOCUMENT_MAX_ENTRIES,
    maxParagraphs: DEFAULT_DOCUMENT_MAX_PARAGRAPHS,
    reportMaxParagraphs: env.REPORT_MAX_PARAGRAPHS,
  };
  const logger = createLogger({ level: env.LOG_LEVEL, bindings: { proc: 'worker' } });
  const clock = systemClock;
  const db = getDb({
    // 유휴 커넥션 오류 (로거가 접속 문자열의 비밀번호를 마스킹한다)
    onError: (err) => logger.warn('db.pool_error', { err }),
  });
  const workerId = `${os.hostname()}:${process.pid}:${randomBytes(3).toString('hex')}`;

  // OpenDART 클라이언트 (워커만 외부 호출을 한다). 키는 로그에 남지 않도록 등록·마스킹된다.
  const dartClient = createOpenDartClient({
    db,
    fetch: globalThis.fetch,
    clock,
    sleep: realSleep,
    logger: logger.child({ component: 'opendart' }),
    apiKey: env.OPENDART_API_KEY,
    baseUrl: env.OPENDART_BASE_URL,
    timeoutMs: env.DART_HTTP_TIMEOUT_MS,
    maxRetries: env.DART_MAX_RETRIES,
    retryBaseMs: env.DART_RETRY_BASE_MS,
    softCap: env.DART_DAILY_SOFT_CAP,
    quotaResetHourKst: env.DART_QUOTA_RESET_HOUR_KST,
    documentMaxBytes,
  });
  if (await clearConfigErrorIfKeyChanged(db, dartClient.keyFingerprint)) {
    logger.info('worker.config_error_halt_cleared', { reason: 'key_changed' });
  }
  // LLM 설정 작업 의존성. 비밀값은 로거 마스킹 대상으로 이미 등록되어 있다 (env 파싱 시)
  const llm: LlmWorkerDeps = {
    fetch: globalThis.fetch,
    ollamaBaseUrl: env.OLLAMA_BASE_URL,
    encryptionKeyRaw: env.APP_ENCRYPTION_KEY,
    env: {
      provider: env.LLM_PROVIDER,
      anthropicModel: env.ANTHROPIC_MODEL,
      anthropicKey: env.ANTHROPIC_API_KEY,
      openaiModel: env.OPENAI_MODEL,
      openaiKey: env.OPENAI_API_KEY,
      ollamaModel: env.OLLAMA_MODEL,
    },
  };
  const missingEnv = missingLlmEnv(env);
  if (missingEnv.length > 0) {
    // 변수 이름만 남긴다 (값 없음). 설정 화면(DB)에 값이 있으면 그 값을 쓴다
    logger.warn('llm.env_incomplete', { provider: env.LLM_PROVIDER, missing: missingEnv });
  }

  // Slack 전송 의존성. 웹훅 URL 은 env 파싱 시 마스킹 대상으로 등록되어 있다
  const slackEnabled = Boolean(env.SLACK_WEBHOOK_URL);
  const slack: SlackWorkerDeps = {
    fetch: globalThis.fetch,
    webhookUrl: env.SLACK_WEBHOOK_URL,
    maxRetries: env.SLACK_MAX_RETRIES,
    appBaseUrl: env.APP_BASE_URL,
    dartViewerTemplate: env.DART_VIEWER_URL_TEMPLATE,
    timeoutMs: DEFAULT_SLACK_TIMEOUT_MS,
    // 프로세스당 1개 (side 레인의 모든 슬롯이 공유)
    pacer: createSlackPacer({ clock, sleep: realSleep }),
  };
  try {
    await reportSlackNotifyState(db, {
      enabled: slackEnabled,
      maxRetries: env.SLACK_MAX_RETRIES,
      now: clock.now(),
    });
  } catch (err) {
    // 상태 화면 표시용이므로 기동은 막지 않는다
    logger.warn('worker.slack_state_report_failed', { err });
  }

  // 사업보고서 색인 (P2-M2). 끄면 핸들러·스윕 모두 없다
  const reportIndex: ReportIndexWorkerConfig | undefined = env.REPORT_INDEX_ENABLED
    ? {
        fetch: globalThis.fetch,
        ollamaBaseUrl: env.OLLAMA_BASE_URL,
        embedModel: env.OLLAMA_EMBED_MODEL,
      }
    : undefined;
  // 모델 이름은 비밀값이 아니다 (URL 은 남기지 않는다)
  logger.info('worker.report_index', {
    enabled: env.REPORT_INDEX_ENABLED,
    embedModel: env.OLLAMA_EMBED_MODEL,
  });

  // 사업보고서 Q&A (P2-M3). 모델 이름은 비밀값이 아니다
  logger.info('worker.qa', { dailyCap: env.QA_DAILY_CAP, embedModel: env.OLLAMA_EMBED_MODEL });

  // 재무 주요계정 일괄 적재 (P3-M1). FIN_BULK_ENABLED 는 자동 등록만 끈다 (핸들러는 항상 등록, 관리자 수동 갱신용)
  const finBulk = { years: env.FIN_BULK_YEARS, refreshDays: env.FIN_BULK_REFRESH_DAYS };
  logger.info('worker.fin_bulk', {
    enabled: env.FIN_BULK_ENABLED,
    years: env.FIN_BULK_YEARS,
    refreshDays: env.FIN_BULK_REFRESH_DAYS,
  });

  // 관심 회사 전체 재무제표 자동 조회 (P3-M3). FIN_FULL_ENABLED 는 자동 등록만 끈다 (핸들러는 항상 등록, 관리자 버튼용)
  logger.info('worker.fin_full', { enabled: env.FIN_FULL_ENABLED });

  // 지분·주주 데이터 갱신 (P4-M1). OWNERSHIP_ENABLED 는 자동 등록만 끈다 (핸들러는 항상 등록, 관리자 갱신용)
  const ownership = { refreshDays: env.OWNERSHIP_REFRESH_DAYS };
  logger.info('worker.ownership', {
    enabled: env.OWNERSHIP_ENABLED,
    refreshDays: env.OWNERSHIP_REFRESH_DAYS,
  });

  const handlers = createHandlers({
    db,
    client: dartClient,
    llm,
    slack,
    documents,
    reports: {
      lookbackDays: env.REPORT_DISCOVERY_LOOKBACK_DAYS,
      pageCount: env.LIST_PAGE_COUNT,
    },
    ...(reportIndex ? { reportIndex } : {}),
    finBulk,
    ownership,
    qa: {
      envProvider: env.LLM_PROVIDER,
      dailyCap: env.QA_DAILY_CAP,
      maxInputChars: env.LLM_MAX_INPUT_CHARS,
      maxOutputTokens: env.LLM_MAX_OUTPUT_TOKENS,
      timeoutMs: env.LLM_TIMEOUT_MS,
      // 요약과 같은 num_ctx (Ollama 가 다른 컨텍스트 크기로 모델을 다시 올리지 않도록)
      ollamaNumCtx: env.OLLAMA_NUM_CTX,
      anthropicEffort: env.ANTHROPIC_EFFORT,
      anthropicServerFallbacks: env.ANTHROPIC_SERVER_FALLBACKS,
      embedModel: env.OLLAMA_EMBED_MODEL,
    },
    summary: {
      envProvider: env.LLM_PROVIDER,
      dailyCap: env.LLM_DAILY_CAP,
      maxInputChars: env.LLM_MAX_INPUT_CHARS,
      maxOutputTokens: env.LLM_MAX_OUTPUT_TOKENS,
      timeoutMs: env.LLM_TIMEOUT_MS,
      ollamaNumCtx: env.OLLAMA_NUM_CTX,
      anthropicEffort: env.ANTHROPIC_EFFORT,
      anthropicServerFallbacks: env.ANTHROPIC_SERVER_FALLBACKS,
    },
    config: {
      poll: { lookbackDays: env.POLL_LOOKBACK_DAYS, pageCount: env.LIST_PAGE_COUNT },
      backfill: {
        backfillDays: env.BACKFILL_DAYS,
        pageCount: env.LIST_PAGE_COUNT,
        // 재추가 따라잡기 기간의 겹침은 정기 폴링과 같은 값을 쓴다
        catchUpOverlapDays: env.POLL_LOOKBACK_DAYS,
      },
      marketSync: {
        maxCompanyCalls: env.MARKET_SYNC_MAX_COMPANY_CALLS,
        pageCount: env.LIST_PAGE_COUNT,
        intervalDays: env.MARKET_SYNC_INTERVAL_DAYS,
      },
    },
  });
  const schedule: SchedulerConfig = {
    poll: {
      peakDays: env.POLL_PEAK_DAYS,
      peakStartMin: env.POLL_PEAK_START,
      peakEndMin: env.POLL_PEAK_END,
      peakIntervalMin: env.POLL_PEAK_INTERVAL_MIN,
      offpeakIntervalMin: env.POLL_OFFPEAK_INTERVAL_MIN,
    },
    masterSyncIntervalDays: env.MASTER_SYNC_INTERVAL_DAYS,
    marketSyncIntervalDays: env.MARKET_SYNC_INTERVAL_DAYS,
    softCap: env.DART_DAILY_SOFT_CAP,
    documents: { notFoundRetryMin: env.DOCUMENT_NOT_FOUND_RETRY_MIN },
    // 사업보고서 자동 탐색 (D3). 끄면 탐색만 멈추고 이미 등록된 보고서 원문은 documents 재등록을 따른다
    ...(env.REPORT_DISCOVERY_ENABLED
      ? { reports: { notFoundRetryMin: env.DOCUMENT_NOT_FOUND_RETRY_MIN } }
      : {}),
    ...(env.FIN_BULK_ENABLED ? { finBulk } : {}),
    // 전체 재무제표는 주요계정 일괄 적재와 같은 연도 창·갱신 주기를 쓴다
    ...(env.FIN_FULL_ENABLED ? { finFull: finBulk } : {}),
    ...(env.OWNERSHIP_ENABLED ? { ownership } : {}),
  };

  const runner = createRunner({
    db,
    clock,
    sleep: realSleep,
    logger,
    workerId,
    handlers,
    lanes: [
      { name: 'dart', concurrency: 1 },
      { name: 'side', concurrency: env.WORKER_SIDE_CONCURRENCY },
      // 질의 응답·요약 생성·보고서 색인은 프로세스당 1건씩 (로컬 모델 중복 로드 방지, Slack 슬롯 비점유, P2-26)
      { name: 'llm', concurrency: 1 },
    ],
  });

  const heartbeat = env.WORKER_HEARTBEAT_FILE
    ? createHeartbeat(env.WORKER_HEARTBEAT_FILE, logger)
    : undefined;

  const stopTicks = new AbortController();
  const tickLoop = (async () => {
    while (!stopTicks.signal.aborted) {
      try {
        await tick({
          db,
          clock,
          logger,
          jobRetention: {
            succeededDays: env.JOB_RETENTION_SUCCEEDED_DAYS,
            failedDays: env.JOB_RETENTION_FAILED_DAYS,
          },
          schedule,
          ...(reportIndex ? { reportIndex: { embedModel: reportIndex.embedModel } } : {}),
        });
        if (heartbeat) await heartbeat(clock.now());
      } catch (err) {
        logger.error('scheduler.tick_failed', { err });
      }
      await realSleep(env.WORKER_TICK_SEC * 1000, stopTicks.signal);
    }
  })();

  runner.start();
  logger.info('worker.started', {
    workerId,
    tickSec: env.WORKER_TICK_SEC,
    llmEnvProvider: env.LLM_PROVIDER,
    slackEnabled,
  });

  let shuttingDown = false;
  const shutdown = async (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('worker.stopping', { signal });
    stopTicks.abort();
    try {
      await runner.stop(SHUTDOWN_GRACE_MS);
      await tickLoop;
      await closeDb();
      logger.info('worker.stopped');
      process.exitCode = 0;
    } catch (err) {
      logger.error('worker.stop_failed', { err });
      process.exitCode = 1;
    }
  };
  process.once('SIGTERM', (s) => void shutdown(s));
  process.once('SIGINT', (s) => void shutdown(s));
}

main().catch((err: unknown) => {
  // 기동 실패(설정 오류 등). 메시지는 마스킹되어 출력된다
  createLogger({ bindings: { proc: 'worker' } }).error('worker.start_failed', { err });
  process.exit(1);
});

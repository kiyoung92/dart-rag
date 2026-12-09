// LLM 설정 작업 실행 (워커 전용, side 레인).
// - llm.models_refresh: Ollama 모델 목록 새로고침 → system_state['llm_ollama_models']
// - llm.connection_test: 제공자 1곳에 최소 호출 1회 → llm_provider_config.last_test_* (revision 가드)
// 예상 가능한 실패(연결 실패, 인증 실패 등)는 고정 코드로 기록하고 작업은 정상 종료한다.
// DB 오류 같은 예상하지 못한 실패만 예외로 전파한다 (작업 failed, last_error 는 마스킹됨).
// 워커 종료·리스 상실로 중단(ctx.signal aborted)되면 결과·상태를 쓰지 않고 예외를 다시 던진다
// (다른 워커가 이미 같은 작업을 다시 잡았을 수 있으므로 중단된 실행은 아무것도 남기지 않는다).
// 이때 원래 예외 대신 고정 메시지 오류를 던져 jobs.last_error 에 공급자 메시지가 남지 않게 한다.
// 연결 테스트·새로고침은 llm_call 원장에 기록하지 않는다 (요약 비용 한도 LLM_DAILY_CAP 와 무관, ADR-032).

import type { DbOrTx } from '../../db/client';
import type { LlmOllamaModelsStateValue } from '../../db/schema/llm';
import { isValidModelName, type LlmProviderId } from '../../lib/llm-settings';
import {
  ensureProviderRow,
  readOllamaModelsState,
  readProviderConfig,
  writeOllamaModelsState,
  writeTestResult,
  type ConnectionTestResult,
} from '../llm-settings/repository';
import type { Clock } from '../shared/clock';
import type { Logger } from '../shared/logger';
import { runConnectionCall } from './connection-test';
import { classifyLlmError, logVendorError } from './errors';
import { fetchOllamaModels } from './ollama';
import { resolveProviderConfig } from './resolve';
import { DEFAULT_LLM_TIMEOUTS, type LlmWorkerDeps } from './types';

/** 중단된 실행이 던지는 고정 메시지 (공급자 오류 문구를 jobs.last_error 에 남기지 않는다) */
export const LLM_JOB_ABORTED_MESSAGE = 'aborted: worker shutdown or lease lost';

export interface LlmJobContext {
  db: DbOrTx;
  llm: LlmWorkerDeps;
  clock: Clock;
  logger: Logger;
  signal?: AbortSignal;
  jobId: number;
}

/** Ollama 모델 목록 새로고침. 실패하면 이전 목록과 마지막 성공 시각을 유지한다 */
export async function runModelsRefreshJob(ctx: LlmJobContext): Promise<LlmOllamaModelsStateValue> {
  const { db, llm, clock, logger } = ctx;
  const timeouts = { ...DEFAULT_LLM_TIMEOUTS, ...llm.timeouts };
  const started = clock.now();
  const previous = await readOllamaModelsState(db);

  let value: LlmOllamaModelsStateValue;
  try {
    const partition = await fetchOllamaModels({
      fetch: llm.fetch,
      baseUrl: llm.ollamaBaseUrl,
      timeoutMs: timeouts.ollamaListMs,
      signal: ctx.signal,
    });
    const now = clock.now();
    value = {
      status: 'success',
      jobId: ctx.jobId,
      refreshedAt: now.toISOString(),
      lastSuccessAt: now.toISOString(),
      error: null,
      models: partition.models,
      excluded: partition.excluded,
    };
    logger.info('llm.models_refreshed', {
      count: partition.models.length,
      excludedCount: partition.excluded.length,
      durationMs: now.getTime() - started.getTime(),
    });
  } catch (err) {
    // 중단된 실행은 상태를 덮어쓰지 않는다 (작업은 failed 로 끝나고 UI 는 기존 '중단됨' 안내를 보여 준다)
    if (ctx.signal?.aborted) throw new Error(LLM_JOB_ABORTED_MESSAGE);
    const classified = classifyLlmError(err);
    logVendorError(logger, 'ollama', classified, err);
    value = {
      status: 'failed',
      jobId: ctx.jobId,
      refreshedAt: clock.now().toISOString(),
      lastSuccessAt: previous?.lastSuccessAt ?? null,
      error: classified.code,
      models: previous?.models ?? [],
      excluded: previous?.excluded ?? [],
    };
    logger.warn('llm.models_refresh_failed', { errorCode: classified.code });
  }
  const stored = await writeOllamaModelsState(db, value, clock.now());
  if (!stored) {
    // 더 나중 작업의 결과가 이미 저장되어 있어 이번 결과는 버렸다
    logger.info('llm.models_refresh_stale', { jobId: ctx.jobId });
  }
  return value;
}

/** 응답 모델 이름 최대 길이 (DB 에 그대로 저장되므로 상한을 둔다) */
const REPORTED_MODEL_MAX_LENGTH = 200;

/**
 * 공급자·Ollama 응답이 알려 준 모델 이름은 외부 입력이므로 길이·형식을 검사한다.
 * 형식에 맞지 않으면 설정된 모델 이름을 대신 저장한다.
 */
function sanitizeReportedModel(
  provider: LlmProviderId,
  reported: string | null | undefined,
  configured: string | null,
): string | null {
  if (
    typeof reported === 'string' &&
    reported.length <= REPORTED_MODEL_MAX_LENGTH &&
    isValidModelName(provider, reported)
  ) {
    return reported;
  }
  return configured;
}

export interface ConnectionTestOutcome {
  result: ConnectionTestResult;
  /** false 면 테스트 중 설정이 바뀌어 결과를 버렸다 */
  stored: boolean;
}

/** 제공자 연결 테스트. 결과는 revision 이 그대로일 때만 저장한다 */
export async function runConnectionTestJob(
  ctx: LlmJobContext,
  provider: LlmProviderId,
): Promise<ConnectionTestOutcome> {
  const { db, llm, clock, logger } = ctx;
  const timeouts = { ...DEFAULT_LLM_TIMEOUTS, ...llm.timeouts };

  // 웹이 등록 전에 행을 만들지만, 직접 등록된 작업도 처리할 수 있게 한 번 더 보장한다
  await ensureProviderRow(db, provider, clock.now());
  const resolved = await resolveProviderConfig(db, provider, llm);
  const revision = resolved.revision ?? (await readProviderConfig(db, provider))?.revision ?? 0;

  let result: ConnectionTestResult;
  if (!resolved.ok) {
    // 설정 누락·복호화 실패는 네트워크 호출 없이 기록한다
    result = {
      jobId: ctx.jobId,
      ok: false,
      errorCode: resolved.code,
      httpStatus: null,
      latencyMs: null,
      model: resolved.model,
      keySource: resolved.keySource,
      testedAt: clock.now(),
    };
  } else {
    const started = clock.now();
    try {
      const call = await runConnectionCall({
        provider,
        model: resolved.model,
        apiKey: resolved.apiKey,
        fetch: llm.fetch,
        ollamaBaseUrl: llm.ollamaBaseUrl,
        timeoutMs: provider === 'ollama' ? timeouts.ollamaChatMs : timeouts.cloudMs,
        signal: ctx.signal,
      });
      const finished = clock.now();
      result = {
        jobId: ctx.jobId,
        ok: true,
        errorCode: null,
        httpStatus: call.httpStatus,
        latencyMs: finished.getTime() - started.getTime(),
        model: sanitizeReportedModel(provider, call.modelUsed, resolved.model),
        keySource: resolved.keySource,
        testedAt: finished,
      };
    } catch (err) {
      // 중단된 실행은 결과를 기록하지 않는다
      if (ctx.signal?.aborted) throw new Error(LLM_JOB_ABORTED_MESSAGE);
      const finished = clock.now();
      const classified = classifyLlmError(err);
      logVendorError(logger, provider, classified, err);
      result = {
        jobId: ctx.jobId,
        ok: false,
        errorCode: classified.code,
        httpStatus: classified.httpStatus,
        latencyMs: finished.getTime() - started.getTime(),
        model: resolved.model,
        keySource: resolved.keySource,
        testedAt: finished,
      };
    }
  }

  const stored = await writeTestResult(db, provider, revision, result);
  if (!stored) {
    logger.info('llm.connection_test_stale', { provider });
  }
  logger.info('llm.connection_test_finished', {
    provider,
    ok: result.ok,
    errorCode: result.errorCode,
    httpStatus: result.httpStatus,
    latencyMs: result.latencyMs,
    model: result.model,
    keySource: result.keySource,
  });
  return { result, stored };
}

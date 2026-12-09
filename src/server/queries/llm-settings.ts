// 읽기 모델: LLM 설정 (설정 화면, /api/admin/llm/* 응답).
// - 웹은 DB 만 읽는다. 외부 호출·복호화를 하지 않는다 (복호화 모듈 src/core/llm 은 import 금지).
// - API 키는 원문을 절대 내보내지 않는다: 등록 여부, 끝 4자리, 갱신 시각, 재등록 필요 여부만.
// - 재등록 필요 여부는 저장된 키 ID 와 현재 APP_ENCRYPTION_KEY 의 키 ID 를 비교한다 (암호화 전용 모듈 사용).

import 'server-only';
import { LLM_MODELS_REFRESH_DEDUPE_KEY, llmConnectionTestDedupeKey } from '@/core/jobs/queues';
import { findActiveByDedupeKey, type Job } from '@/core/jobs/queue';
import {
  readEffectiveProvider,
  readOllamaModelsState,
  readProviderConfigs,
} from '@/core/llm-settings/repository';
import { encryptionKeyId, parseEncryptionKey } from '@/core/llm-settings/secret-box';
import type { CommonEnv, WebEnv } from '@/core/config/env';
import type { DbOrTx } from '@/db/client';
import type { LlmProviderConfigRow } from '@/db/schema/llm';
import {
  ANTHROPIC_DEFAULT_MODEL,
  LLM_ERROR_LABELS,
  LLM_PROVIDER_IDS,
  isApiKeyProvider,
  isLlmErrorCode,
  type LlmProviderId,
} from '@/lib/llm-settings';
import type {
  LlmActiveJobDTO,
  LlmOllamaModelsDTO,
  LlmProviderSettingsDTO,
  LlmPublicSettingsDTO,
  LlmSettingsDTO,
  LlmTestResultDTO,
} from '../contracts';
import { getServerDeps } from '../deps';

function toActiveJob(job: Job | null): LlmActiveJobDTO | null {
  if (!job || (job.status !== 'queued' && job.status !== 'running')) return null;
  return { jobId: job.id, status: job.status };
}

/** 현재 APP_ENCRYPTION_KEY 의 키 ID (없으면 null) */
function currentKeyId(raw: string | undefined): string | null {
  if (!raw) return null;
  const key = parseEncryptionKey(raw);
  try {
    return encryptionKeyId(key);
  } finally {
    key.fill(0);
  }
}

function toTestResult(row: LlmProviderConfigRow): LlmTestResultDTO | null {
  if (row.lastTestJobId === null || row.lastTestOk === null || row.lastTestAt === null) return null;
  const errorCode =
    row.lastTestErrorCode === null
      ? null
      : isLlmErrorCode(row.lastTestErrorCode)
        ? row.lastTestErrorCode
        : 'internal_error';
  return {
    jobId: row.lastTestJobId,
    ok: row.lastTestOk,
    errorCode,
    errorLabel: errorCode ? LLM_ERROR_LABELS[errorCode] : null,
    httpStatus: row.lastTestHttpStatus,
    latencyMs: row.lastTestLatencyMs,
    model: row.lastTestModel,
    keySource: row.lastTestKeySource ?? null,
    testedAt: row.lastTestAt.toISOString(),
  };
}

function toProviderDTO(
  provider: LlmProviderId,
  row: LlmProviderConfigRow | undefined,
  keyId: string | null,
  testJob: Job | null,
): LlmProviderSettingsDTO {
  let apiKey: LlmProviderSettingsDTO['apiKey'] = null;
  if (isApiKeyProvider(provider)) {
    const isSet = Boolean(row?.apiKeyCiphertext);
    apiKey = {
      isSet,
      last4: isSet ? (row?.apiKeyLast4 ?? null) : null,
      updatedAt: isSet && row?.apiKeyUpdatedAt ? row.apiKeyUpdatedAt.toISOString() : null,
      needsReentry: isSet && (keyId === null || row?.apiKeyKeyId !== keyId),
    };
  }
  return {
    provider,
    model: row?.model ?? null,
    apiKey,
    lastTest: row ? toTestResult(row) : null,
    testJob: toActiveJob(testJob),
  };
}

/**
 * 관리자용 LLM 설정 DTO (라우트 공용).
 * webEnv 는 APP_ENCRYPTION_KEY 유무·키 ID 계산에만 쓴다.
 */
export async function buildLlmSettingsDTO(
  db: DbOrTx,
  webEnv: Pick<WebEnv, 'APP_ENCRYPTION_KEY'>,
  commonEnv: Pick<CommonEnv, 'LLM_PROVIDER'>,
): Promise<LlmSettingsDTO> {
  const keyId = currentKeyId(webEnv.APP_ENCRYPTION_KEY);
  // 진행 중 작업을 먼저 읽고, 그 다음에 결과(제공자 설정·모델 목록)를 읽는다.
  // 워커는 결과를 커밋한 뒤에 작업을 complete 하므로, 이 순서면 '작업이 끝났다'고 본 경우
  // 그 작업의 결과도 반드시 보인다 (동시에 읽으면 끝난 작업 + 이전 결과가 함께 보일 수 있다).
  const [refreshJob, ...testJobs] = await Promise.all([
    findActiveByDedupeKey(db, LLM_MODELS_REFRESH_DEDUPE_KEY),
    ...LLM_PROVIDER_IDS.map((provider) =>
      findActiveByDedupeKey(db, llmConnectionTestDedupeKey(provider)),
    ),
  ]);
  const [effective, rows, modelsState] = await Promise.all([
    readEffectiveProvider(db, commonEnv.LLM_PROVIDER),
    readProviderConfigs(db),
    readOllamaModelsState(db),
  ]);
  const byProvider = new Map(rows.map((r) => [r.provider, r]));
  const providers = Object.fromEntries(
    LLM_PROVIDER_IDS.map((provider, i) => [
      provider,
      toProviderDTO(provider, byProvider.get(provider), keyId, testJobs[i] ?? null),
    ]),
  ) as Record<LlmProviderId, LlmProviderSettingsDTO>;

  const ollamaModels: LlmOllamaModelsDTO = {
    models: (modelsState?.models ?? []).map((m) => ({
      name: m.name,
      parameterSize: m.parameterSize,
      family: m.family,
    })),
    excluded: modelsState?.excluded ?? [],
    status: modelsState?.status ?? null,
    error: modelsState?.error ?? null,
    errorLabel: modelsState?.error ? LLM_ERROR_LABELS[modelsState.error] : null,
    jobId: modelsState?.jobId ?? null,
    refreshedAt: modelsState?.refreshedAt ?? null,
    lastSuccessAt: modelsState?.lastSuccessAt ?? null,
    refreshJob: toActiveJob(refreshJob),
  };

  return {
    activeProvider: effective.provider,
    activeProviderSource: effective.source,
    encryptionConfigured: keyId !== null,
    anthropicDefaultModel: ANTHROPIC_DEFAULT_MODEL,
    providers,
    ollamaModels,
  };
}

/** 설정 화면(관리자)용 */
export async function getLlmSettings(db?: DbOrTx): Promise<LlmSettingsDTO> {
  const deps = getServerDeps();
  return buildLlmSettingsDTO(db ?? deps.db, deps.webEnv(), deps.commonEnv());
}

/** 설정 화면(방문자)용 — 제공자와 모델만 (키·테스트 정보 없음) */
export async function getLlmPublicSettings(db?: DbOrTx): Promise<LlmPublicSettingsDTO> {
  const deps = getServerDeps();
  const d = db ?? deps.db;
  const effective = await readEffectiveProvider(d, deps.commonEnv().LLM_PROVIDER);
  let model: string | null = null;
  if (effective.provider !== 'none' && effective.provider !== 'mock') {
    const rows = await readProviderConfigs(d);
    model = rows.find((r) => r.provider === effective.provider)?.model ?? null;
  }
  return {
    activeProvider: effective.provider,
    activeProviderSource: effective.source,
    model,
  };
}

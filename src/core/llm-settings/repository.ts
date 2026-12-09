// LLM 설정 DB 접근 계층 (웹·워커 공용). 외부 호출과 복호화는 하지 않는다.
// - 활성 제공자: llm_settings 싱글턴 (행이 없으면 env LLM_PROVIDER)
// - 제공자별 설정: llm_provider_config (모델, 암호화된 API 키, 마지막 연결 테스트 결과)
// - 관리자 변경(모델·키 저장/삭제)은 revision 을 1 올리고 마지막 테스트 결과를 같은 UPDATE 에서 지운다.
//   워커의 테스트 결과 쓰기는 읽은 revision 과 같을 때만 반영된다 (writeTestResult).
// - Ollama 모델 목록: system_state['llm_ollama_models']

import { and, eq, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client';
import {
  llmProviderConfig,
  llmSettings,
  parseLlmOllamaModelsValue,
  type LlmOllamaModelsStateValue,
  type LlmProviderConfigRow,
} from '../../db/schema/llm';
import { SYSTEM_STATE_KEYS, systemState } from '../../db/schema/ops';
import type {
  ApiKeyProviderId,
  LlmActiveProvider,
  LlmErrorCode,
  LlmProviderId,
} from '../../lib/llm-settings';
import type { SealedApiKey } from './secret-box';

/** env LLM_PROVIDER 값 (mock 포함) */
export type EnvLlmProvider = LlmActiveProvider | 'mock';

export interface EffectiveProvider {
  provider: EnvLlmProvider;
  source: 'db' | 'env';
}

/** 마지막 연결 테스트 결과를 지우는 SET 절 */
const CLEARED_TEST = {
  lastTestJobId: null,
  lastTestOk: null,
  lastTestErrorCode: null,
  lastTestHttpStatus: null,
  lastTestLatencyMs: null,
  lastTestModel: null,
  lastTestKeySource: null,
  lastTestAt: null,
} as const;

const nextRevision = sql`${llmProviderConfig.revision} + 1`;

// ---------------------------------------------------------------------------
// 활성 제공자
// ---------------------------------------------------------------------------

/** DB 에 저장된 활성 제공자 (행이 없으면 null) */
export async function readActiveProviderRow(
  db: DbOrTx,
): Promise<{ activeProvider: LlmActiveProvider; updatedAt: Date } | null> {
  const [row] = await db
    .select({ activeProvider: llmSettings.activeProvider, updatedAt: llmSettings.updatedAt })
    .from(llmSettings)
    .where(eq(llmSettings.id, 1));
  return row ?? null;
}

/** 실제 적용 중인 제공자: DB 행이 있으면 그 값, 없으면 env */
export async function readEffectiveProvider(
  db: DbOrTx,
  envProvider: EnvLlmProvider,
): Promise<EffectiveProvider> {
  const row = await readActiveProviderRow(db);
  return row
    ? { provider: row.activeProvider, source: 'db' }
    : { provider: envProvider, source: 'env' };
}

/** 활성 제공자 저장 (싱글턴 upsert). 이전 값(없으면 null)을 돌려준다 */
export async function upsertActiveProvider(
  db: DbOrTx,
  provider: LlmActiveProvider,
  now: Date,
): Promise<LlmActiveProvider | null> {
  const before = await readActiveProviderRow(db);
  await db
    .insert(llmSettings)
    .values({ id: 1, activeProvider: provider, updatedAt: now })
    .onConflictDoUpdate({
      target: llmSettings.id,
      set: { activeProvider: provider, updatedAt: now },
    });
  return before?.activeProvider ?? null;
}

// ---------------------------------------------------------------------------
// 제공자별 설정
// ---------------------------------------------------------------------------

export async function readProviderConfigs(db: DbOrTx): Promise<LlmProviderConfigRow[]> {
  return db.select().from(llmProviderConfig);
}

export async function readProviderConfig(
  db: DbOrTx,
  provider: LlmProviderId,
): Promise<LlmProviderConfigRow | null> {
  const [row] = await db
    .select()
    .from(llmProviderConfig)
    .where(eq(llmProviderConfig.provider, provider));
  return row ?? null;
}

/** 제공자 행이 없으면 만든다 (연결 테스트 등록 전) */
export async function ensureProviderRow(
  db: DbOrTx,
  provider: LlmProviderId,
  now: Date,
): Promise<void> {
  await db
    .insert(llmProviderConfig)
    .values({ provider, updatedAt: now })
    .onConflictDoNothing({ target: llmProviderConfig.provider });
}

/** 모델 저장 (null = env 설정 사용). revision 증가 + 마지막 테스트 결과 삭제 */
export async function setProviderModel(
  db: DbOrTx,
  provider: LlmProviderId,
  model: string | null,
  now: Date,
): Promise<void> {
  await db
    .insert(llmProviderConfig)
    .values({ provider, model, revision: 1, updatedAt: now })
    .onConflictDoUpdate({
      target: llmProviderConfig.provider,
      set: { model, revision: nextRevision, updatedAt: now, ...CLEARED_TEST },
    });
}

/** 암호화된 API 키 저장. revision 증가 + 마지막 테스트 결과 삭제 */
export async function setProviderApiKey(
  db: DbOrTx,
  provider: ApiKeyProviderId,
  sealed: SealedApiKey,
  last4: string,
  now: Date,
): Promise<void> {
  const keyColumns = {
    apiKeyCiphertext: sealed.ciphertext,
    apiKeyIv: sealed.iv,
    apiKeyTag: sealed.tag,
    apiKeyVersion: sealed.version,
    apiKeyKeyId: sealed.keyId,
    apiKeyLast4: last4,
    apiKeyUpdatedAt: now,
  };
  await db
    .insert(llmProviderConfig)
    .values({ provider, revision: 1, updatedAt: now, ...keyColumns })
    .onConflictDoUpdate({
      target: llmProviderConfig.provider,
      set: { ...keyColumns, revision: nextRevision, updatedAt: now, ...CLEARED_TEST },
    });
}

/**
 * 저장된 API 키 삭제 (멱등). 키가 있었을 때만 revision 증가 + 마지막 테스트 결과 삭제.
 * 반환: 삭제한 키가 있었는지
 */
export async function deleteProviderApiKey(
  db: DbOrTx,
  provider: ApiKeyProviderId,
  now: Date,
): Promise<boolean> {
  const rows = await db
    .update(llmProviderConfig)
    .set({
      apiKeyCiphertext: null,
      apiKeyIv: null,
      apiKeyTag: null,
      apiKeyVersion: null,
      apiKeyKeyId: null,
      apiKeyLast4: null,
      apiKeyUpdatedAt: null,
      revision: nextRevision,
      updatedAt: now,
      ...CLEARED_TEST,
    })
    .where(
      and(eq(llmProviderConfig.provider, provider), isNotNull(llmProviderConfig.apiKeyCiphertext)),
    )
    .returning({ provider: llmProviderConfig.provider });
  return rows.length > 0;
}

/** 행의 암호화된 키 (없으면 null) */
export function sealedKeyOf(row: LlmProviderConfigRow | null): SealedApiKey | null {
  if (
    !row ||
    !row.apiKeyCiphertext ||
    !row.apiKeyIv ||
    !row.apiKeyTag ||
    row.apiKeyVersion === null ||
    row.apiKeyKeyId === null
  ) {
    return null;
  }
  return {
    version: row.apiKeyVersion,
    keyId: row.apiKeyKeyId,
    iv: row.apiKeyIv,
    ciphertext: row.apiKeyCiphertext,
    tag: row.apiKeyTag,
  };
}

export interface ConnectionTestResult {
  jobId: number;
  ok: boolean;
  errorCode: LlmErrorCode | null;
  httpStatus: number | null;
  latencyMs: number | null;
  model: string | null;
  keySource: 'db' | 'env' | null;
  testedAt: Date;
}

/**
 * 연결 테스트 결과 기록 (낙관적 revision 가드).
 * 테스트 중 관리자가 모델·키를 바꿔 revision 이 달라졌으면 0행이 갱신되고 false 를 돌려준다 (결과 폐기).
 * 이미 더 최근 작업(job id 가 큰 작업)의 결과가 저장되어 있으면 오래된 작업의 결과로 덮어쓰지 않는다.
 */
export async function writeTestResult(
  db: DbOrTx,
  provider: LlmProviderId,
  revision: number,
  result: ConnectionTestResult,
): Promise<boolean> {
  const rows = await db
    .update(llmProviderConfig)
    .set({
      lastTestJobId: result.jobId,
      lastTestOk: result.ok,
      lastTestErrorCode: result.errorCode,
      lastTestHttpStatus: result.httpStatus,
      lastTestLatencyMs:
        result.latencyMs === null ? null : Math.max(0, Math.round(result.latencyMs)),
      lastTestModel: result.model,
      lastTestKeySource: result.keySource,
      lastTestAt: result.testedAt,
    })
    .where(
      and(
        eq(llmProviderConfig.provider, provider),
        eq(llmProviderConfig.revision, revision),
        or(
          isNull(llmProviderConfig.lastTestJobId),
          lte(llmProviderConfig.lastTestJobId, result.jobId),
        ),
      ),
    )
    .returning({ provider: llmProviderConfig.provider });
  return rows.length > 0;
}

// ---------------------------------------------------------------------------
// Ollama 모델 목록 (system_state)
// ---------------------------------------------------------------------------

export async function readOllamaModelsState(db: DbOrTx): Promise<LlmOllamaModelsStateValue | null> {
  const [row] = await db
    .select({ value: systemState.value })
    .from(systemState)
    .where(eq(systemState.key, SYSTEM_STATE_KEYS.llmOllamaModels));
  return row ? parseLlmOllamaModelsValue(row.value) : null;
}

/**
 * Ollama 모델 목록 상태를 쓴다. 저장된 값의 jobId 가 새 jobId 보다 크면(더 나중 작업이 이미 기록) 덮어쓰지 않는다.
 * 저장된 jobId 가 없거나 숫자가 아니면(구 형식·손상) 덮어쓴다. 반환값: 저장했으면 true.
 */
export async function writeOllamaModelsState(
  db: DbOrTx,
  value: LlmOllamaModelsStateValue,
  now: Date,
): Promise<boolean> {
  const storedJobId = sql`${systemState.value} -> 'jobId'`;
  // 형식이 깨진 값이 들어와도 SQL 매개변수가 undefined 가 되지 않게 한다 (그 경우 숫자 jobId 를 덮어쓰지 않는다)
  const newJobId = Number.isSafeInteger(value.jobId) ? value.jobId : null;
  const rows = await db
    .insert(systemState)
    .values({ key: SYSTEM_STATE_KEYS.llmOllamaModels, value, updatedAt: now })
    .onConflictDoUpdate({
      target: systemState.key,
      set: { value, updatedAt: now },
      // 단조 증가 가드: 늦게 끝난 이전 작업이 최신 결과를 덮어쓰지 않게 한다
      // OR 평가 순서는 보장되지 않으므로 CASE 로 숫자일 때만 ::numeric 캐스트한다 (새 jobId 가 NULL 이면 NULL → 갱신 안 함)
      setWhere: sql`CASE WHEN jsonb_typeof(${storedJobId}) = 'number'
        THEN (${storedJobId})::numeric <= ${newJobId}::numeric
        ELSE true END`,
    })
    .returning({ key: systemState.key });
  return rows.length > 0;
}

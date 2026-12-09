// LLM 설정 (M3, ADR-027): 활성 제공자(싱글턴)와 제공자별 모델·암호화된 API 키·마지막 연결 테스트 결과.
// - API 키는 AES-256-GCM 암호문(iv 12바이트, tag 16바이트, 버전, 키 ID)과 끝 4자리만 저장한다. 원문은 저장하지 않는다.
// - 관리자 변경(모델·키)은 revision 을 1 올리고 마지막 테스트 결과를 지운다.
//   워커는 읽은 revision 과 같을 때만 테스트 결과를 쓴다 (낙관적 가드, 늦게 끝난 테스트 결과는 버린다).
// - Ollama 모델 목록은 system_state['llm_ollama_models'] 에 저장한다 (LlmOllamaModelsStateValue).
// 주의: drizzle-kit 이 이 파일을 직접 로드하므로 '@/...' 별칭 대신 상대 경로만 사용한다.

import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  customType,
  integer,
  pgTable,
  smallint,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';
import {
  OLLAMA_EXCLUDED_REASONS,
  OLLAMA_MODELS_MAX,
  OLLAMA_MODEL_NAME_RE,
  isLlmErrorCode,
  type LlmActiveProvider,
  type LlmErrorCode,
  type LlmProviderId,
  type OllamaExcludedReason,
} from '../../lib/llm-settings';

const tz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** Postgres bytea ↔ Buffer */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'bytea',
});

/** 활성 제공자 싱글턴 (id = 1). 행이 없으면 env LLM_PROVIDER 를 사용한다 */
export const llmSettings = pgTable(
  'llm_settings',
  {
    id: smallint('id').primaryKey().default(1),
    activeProvider: text('active_provider').$type<LlmActiveProvider>().notNull(),
    updatedAt: tz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('llm_settings_singleton_chk', sql`${t.id} = 1`),
    check(
      'llm_settings_active_provider_chk',
      sql`${t.activeProvider} in ('none', 'ollama', 'anthropic', 'openai')`,
    ),
  ],
);

/** 제공자별 설정 (최대 3행) */
export const llmProviderConfig = pgTable(
  'llm_provider_config',
  {
    provider: text('provider').$type<LlmProviderId>().primaryKey(),
    /** null 이면 env 설정(또는 기본값) 사용 */
    model: text('model'),
    /** 관리자 변경마다 1 증가 (연결 테스트 결과의 낙관적 가드) */
    revision: integer('revision').notNull().default(0),
    apiKeyCiphertext: bytea('api_key_ciphertext'),
    apiKeyIv: bytea('api_key_iv'),
    apiKeyTag: bytea('api_key_tag'),
    apiKeyVersion: smallint('api_key_version'),
    /** 암호화에 쓴 APP_ENCRYPTION_KEY 의 ID (HMAC 앞 16 hex). 현재 키와 다르면 재등록 필요 */
    apiKeyKeyId: text('api_key_key_id'),
    apiKeyLast4: text('api_key_last4'),
    apiKeyUpdatedAt: tz('api_key_updated_at'),
    /** jobs 행은 보존 기간 후 삭제되므로 FK 를 두지 않는다 */
    lastTestJobId: bigint('last_test_job_id', { mode: 'number' }),
    lastTestOk: boolean('last_test_ok'),
    /** src/lib/llm-settings.ts 의 LLM_ERROR_CODES (DB CHECK 없음) */
    lastTestErrorCode: text('last_test_error_code'),
    lastTestHttpStatus: integer('last_test_http_status'),
    lastTestLatencyMs: integer('last_test_latency_ms'),
    lastTestModel: text('last_test_model'),
    lastTestKeySource: text('last_test_key_source').$type<'db' | 'env'>(),
    lastTestAt: tz('last_test_at'),
    updatedAt: tz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check(
      'llm_provider_config_provider_chk',
      sql`${t.provider} in ('ollama', 'anthropic', 'openai')`,
    ),
    check(
      'llm_provider_config_model_len_chk',
      sql`${t.model} is null or char_length(${t.model}) between 1 and 200`,
    ),
    check('llm_provider_config_revision_chk', sql`${t.revision} >= 0`),
    check(
      'llm_provider_config_api_key_all_or_none_chk',
      sql`num_nulls(${t.apiKeyCiphertext}, ${t.apiKeyIv}, ${t.apiKeyTag}, ${t.apiKeyVersion}, ${t.apiKeyKeyId}, ${t.apiKeyLast4}, ${t.apiKeyUpdatedAt}) in (0, 7)`,
    ),
    check(
      'llm_provider_config_api_key_shape_chk',
      sql`${t.apiKeyCiphertext} is null or (octet_length(${t.apiKeyIv}) = 12 and octet_length(${t.apiKeyTag}) = 16 and octet_length(${t.apiKeyCiphertext}) between 20 and 512 and ${t.apiKeyVersion} = 1 and ${t.apiKeyKeyId} ~ '^[0-9a-f]{16}$' and char_length(${t.apiKeyLast4}) = 4)`,
    ),
    check(
      'llm_provider_config_ollama_no_key_chk',
      sql`${t.provider} <> 'ollama' or ${t.apiKeyCiphertext} is null`,
    ),
    check(
      'llm_provider_config_test_all_or_none_chk',
      sql`num_nulls(${t.lastTestJobId}, ${t.lastTestOk}, ${t.lastTestAt}) in (0, 3)`,
    ),
    check(
      'llm_provider_config_test_key_source_chk',
      sql`${t.lastTestKeySource} is null or ${t.lastTestKeySource} in ('db', 'env')`,
    ),
    check(
      'llm_provider_config_test_latency_chk',
      sql`${t.lastTestLatencyMs} is null or ${t.lastTestLatencyMs} >= 0`,
    ),
  ],
);

export type LlmSettingsRow = typeof llmSettings.$inferSelect;
export type LlmProviderConfigRow = typeof llmProviderConfig.$inferSelect;

// ---------------------------------------------------------------------------
// system_state['llm_ollama_models'] — 워커가 읽어 온 Ollama 모델 목록
// ---------------------------------------------------------------------------

export interface LlmOllamaModelEntry {
  name: string;
  parameterSize: string | null;
  family: string | null;
  sizeBytes: number | null;
}

export interface LlmOllamaExcludedEntry {
  name: string;
  reason: OllamaExcludedReason;
}

export interface LlmOllamaModelsStateValue {
  status: 'success' | 'failed';
  /** 이 결과를 기록한 llm.models_refresh 작업 ID */
  jobId: number;
  /** ISO 시각 */
  refreshedAt: string;
  /** 마지막 성공 시각 (ISO). 실패해도 이전 값을 유지한다 */
  lastSuccessAt: string | null;
  error: LlmErrorCode | null;
  /** 텍스트 생성(completion) 가능 모델. 실패하면 이전 목록을 유지한다 */
  models: LlmOllamaModelEntry[];
  excluded: LlmOllamaExcludedEntry[];
}

const isoOrNull = (x: unknown) =>
  typeof x === 'string' && !Number.isNaN(Date.parse(x)) ? x : null;
const shortStrOrNull = (x: unknown, max = 100) =>
  typeof x === 'string' && x.length > 0 && x.length <= max ? x : null;
const isModelName = (x: unknown): x is string =>
  typeof x === 'string' && OLLAMA_MODEL_NAME_RE.test(x);

/** jsonb 값을 LlmOllamaModelsStateValue 로 해석한다 (형식이 틀리면 null, 잘못된 항목은 버린다) */
export function parseLlmOllamaModelsValue(value: unknown): LlmOllamaModelsStateValue | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (v.status !== 'success' && v.status !== 'failed') return null;
  const refreshedAt = isoOrNull(v.refreshedAt);
  if (refreshedAt === null) return null;
  const jobId =
    typeof v.jobId === 'number' && Number.isSafeInteger(v.jobId) && v.jobId > 0 ? v.jobId : null;
  if (jobId === null) return null;

  const models: LlmOllamaModelEntry[] = [];
  if (Array.isArray(v.models)) {
    for (const m of v.models.slice(0, OLLAMA_MODELS_MAX)) {
      if (typeof m !== 'object' || m === null) continue;
      const e = m as Record<string, unknown>;
      if (!isModelName(e.name)) continue;
      models.push({
        name: e.name,
        parameterSize: shortStrOrNull(e.parameterSize),
        family: shortStrOrNull(e.family),
        sizeBytes:
          typeof e.sizeBytes === 'number' && Number.isSafeInteger(e.sizeBytes) && e.sizeBytes >= 0
            ? e.sizeBytes
            : null,
      });
    }
  }
  const excluded: LlmOllamaExcludedEntry[] = [];
  if (Array.isArray(v.excluded)) {
    for (const m of v.excluded.slice(0, OLLAMA_MODELS_MAX)) {
      if (typeof m !== 'object' || m === null) continue;
      const e = m as Record<string, unknown>;
      if (!isModelName(e.name)) continue;
      if (!(OLLAMA_EXCLUDED_REASONS as readonly unknown[]).includes(e.reason)) continue;
      excluded.push({ name: e.name, reason: e.reason as OllamaExcludedReason });
    }
  }

  return {
    status: v.status,
    jobId,
    refreshedAt,
    lastSuccessAt: isoOrNull(v.lastSuccessAt),
    // 알 수 없는 코드는 internal_error 로 취급한다
    error:
      v.error === null || v.error === undefined
        ? null
        : isLlmErrorCode(v.error)
          ? v.error
          : 'internal_error',
    models,
    excluded,
  };
}

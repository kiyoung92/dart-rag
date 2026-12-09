// 제공자별 실제 설정(모델·API 키) 결정 (워커 전용, M5 요약 생성도 재사용한다).
// 우선순위: DB 값 → env 값.
// - 모델: llm_provider_config.model 이 있으면 그 값, 없으면 env (ANTHROPIC_MODEL 기본 claude-opus-5-5 / OPENAI_MODEL / OLLAMA_MODEL)
// - API 키(anthropic/openai): DB 암호문이 있으면 복호화한 값, 없으면 env 키.
//   DB 암호문이 있는데 복호화할 수 없으면 env 로 넘어가지 않고 오류 코드를 돌려준다 (재등록 필요를 드러내기 위해).
// - 워커 프로세스로 표시되지 않았으면(runtime.ts) DB 를 읽기 전에 DecryptNotAllowedError 를 던진다.

import type { DbOrTx } from '../../db/client';
import type { LlmErrorCode, LlmProviderId } from '../../lib/llm-settings';
import { readProviderConfig, sealedKeyOf } from '../llm-settings/repository';
import { parseEncryptionKey } from '../llm-settings/secret-box';
import { ApiKeyDecryptError, openApiKey } from './decrypt';
import { DecryptNotAllowedError, assertWorkerProcess } from './runtime';
import type { LlmWorkerDeps } from './types';

export type ResolvedProviderConfig =
  | {
      ok: true;
      provider: LlmProviderId;
      model: string;
      modelSource: 'db' | 'env';
      /** Ollama 는 null */
      apiKey: string | null;
      keySource: 'db' | 'env' | null;
      /** 읽은 시점의 revision (행이 없으면 null) */
      revision: number | null;
    }
  | {
      ok: false;
      provider: LlmProviderId;
      code: LlmErrorCode;
      model: string | null;
      keySource: 'db' | 'env' | null;
      revision: number | null;
    };

function envModelOf(provider: LlmProviderId, deps: LlmWorkerDeps): string | undefined {
  switch (provider) {
    case 'anthropic':
      return deps.env.anthropicModel;
    case 'openai':
      return deps.env.openaiModel;
    case 'ollama':
      return deps.env.ollamaModel;
  }
}

function envKeyOf(provider: 'anthropic' | 'openai', deps: LlmWorkerDeps): string | undefined {
  return provider === 'anthropic' ? deps.env.anthropicKey : deps.env.openaiKey;
}

export async function resolveProviderConfig(
  db: DbOrTx,
  provider: LlmProviderId,
  deps: LlmWorkerDeps,
): Promise<ResolvedProviderConfig> {
  // 키 해석(복호화·env 키 반환)은 워커 프로세스에서만 한다
  assertWorkerProcess();
  const row = await readProviderConfig(db, provider);
  const revision = row?.revision ?? null;

  const dbModel = row?.model ?? null;
  const envModel = envModelOf(provider, deps)?.trim() || null;
  const model = dbModel ?? envModel;
  const modelSource: 'db' | 'env' = dbModel !== null ? 'db' : 'env';
  if (!model) {
    return { ok: false, provider, code: 'missing_model', model: null, keySource: null, revision };
  }

  if (provider === 'ollama') {
    return { ok: true, provider, model, modelSource, apiKey: null, keySource: null, revision };
  }

  const sealed = sealedKeyOf(row);
  if (sealed) {
    if (!deps.encryptionKeyRaw) {
      return {
        ok: false,
        provider,
        code: 'encryption_key_missing',
        model,
        keySource: 'db',
        revision,
      };
    }
    let key: Buffer | null = null;
    try {
      key = parseEncryptionKey(deps.encryptionKeyRaw);
      const apiKey = openApiKey(sealed, provider, key);
      return { ok: true, provider, model, modelSource, apiKey, keySource: 'db', revision };
    } catch (err) {
      // 런타임 경계 위반은 오류 코드로 바꾸지 않고 그대로 전파한다
      if (err instanceof DecryptNotAllowedError) throw err;
      if (err instanceof ApiKeyDecryptError) {
        return {
          ok: false,
          provider,
          code: 'key_decrypt_failed',
          model,
          keySource: 'db',
          revision,
        };
      }
      // 암호화 키 형식 오류는 env 검증에서 걸러지므로 정상적으로는 도달하지 않는다
      return {
        ok: false,
        provider,
        code: 'encryption_key_missing',
        model,
        keySource: 'db',
        revision,
      };
    } finally {
      key?.fill(0);
    }
  }

  const envKey = envKeyOf(provider, deps)?.trim();
  if (envKey) {
    return { ok: true, provider, model, modelSource, apiKey: envKey, keySource: 'env', revision };
  }
  return { ok: false, provider, code: 'missing_key', model, keySource: null, revision };
}

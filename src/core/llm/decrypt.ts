// LLM API 키 복호화 (워커 전용).
// 웹 코드(src/app/api, src/server, src/proxy.ts)와 src/core/llm-settings 는 이 디렉터리(src/core/llm)를
// import 할 수 없다 (ESLint no-restricted-imports + 정적 테스트).
// 복호화 직후 원문을 로거 마스킹 대상으로 등록해, 이후 어떤 로그·오류 메시지에도 원문이 남지 않게 한다.

import { createDecipheriv } from 'node:crypto';
import type { ApiKeyProviderId } from '../../lib/llm-settings';
import {
  SEALED_API_KEY_VERSION,
  SEALED_IV_BYTES,
  SEALED_TAG_BYTES,
  apiKeyAad,
  encryptionKeyId,
  type SealedApiKey,
} from '../llm-settings/secret-box';
import { registerSecret } from '../shared/logger';
import { assertWorkerProcess } from './runtime';

/** 복호화 실패 (원인은 담지 않는다 — 고정 코드 key_decrypt_failed 로 보고) */
export class ApiKeyDecryptError extends Error {
  readonly code = 'key_decrypt_failed' as const;
  constructor() {
    super('저장된 API 키를 복호화할 수 없습니다.');
    this.name = 'ApiKeyDecryptError';
  }
}

/**
 * 저장된 암호문을 복호화한다. 버전·키 ID·인증 태그·AAD 중 하나라도 맞지 않으면 ApiKeyDecryptError.
 * 워커 프로세스로 표시되지 않았으면(markWorkerProcess) DecryptNotAllowedError 를 던진다 (런타임 경계).
 */
export function openApiKey(sealed: SealedApiKey, provider: ApiKeyProviderId, key: Buffer): string {
  // 워커 외 프로세스(웹)에서는 복호화하지 않는다. ApiKeyDecryptError 로 변환되지 않도록 try 밖에서 던진다
  assertWorkerProcess();
  if (
    sealed.version !== SEALED_API_KEY_VERSION ||
    sealed.iv.length !== SEALED_IV_BYTES ||
    sealed.tag.length !== SEALED_TAG_BYTES ||
    sealed.keyId !== encryptionKeyId(key)
  ) {
    throw new ApiKeyDecryptError();
  }
  let out: Buffer | null = null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, sealed.iv, {
      authTagLength: SEALED_TAG_BYTES,
    });
    decipher.setAAD(apiKeyAad(provider));
    decipher.setAuthTag(sealed.tag);
    out = Buffer.concat([decipher.update(sealed.ciphertext), decipher.final()]);
    const plaintext = out.toString('utf8');
    registerSecret(plaintext);
    return plaintext;
  } catch {
    throw new ApiKeyDecryptError();
  } finally {
    // 중간 버퍼는 지운다 (JS 문자열은 지울 수 없다 — 알려진 한계)
    out?.fill(0);
  }
}

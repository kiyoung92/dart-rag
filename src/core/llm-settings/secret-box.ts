// LLM API 키 암호화 (암호화 전용 — 웹 프로세스가 import 한다).
// - AES-256-GCM, 키 = APP_ENCRYPTION_KEY (32바이트), IV 12바이트 무작위, 태그 16바이트.
// - AAD = 'dart-api:llm-api-key:v1:<provider>' — 암호문을 다른 제공자 행으로 옮기면 인증에 실패한다.
// - keyId = HMAC-SHA256(key, 'dart-api:llm-key-id:v1') 앞 16 hex. 키가 바뀌면 저장된 키를 다시 등록해야 함을 알린다.
// 주의: 이 모듈에는 복호화 코드를 두지 않는다. 복호화는 워커 전용 모듈 src/core/llm/decrypt.ts 에만 있다
// (ESLint 규칙과 정적 테스트로 강제).

import { createCipheriv, createHmac, randomBytes } from 'node:crypto';
import type { ApiKeyProviderId } from '../../lib/llm-settings';
import { ConfigError } from '../shared/errors';

/** 현재 암호문 형식 버전 */
export const SEALED_API_KEY_VERSION = 1;
export const SEALED_IV_BYTES = 12;
export const SEALED_TAG_BYTES = 16;
const KEY_BYTES = 32;

/** 암호화된 API 키 (DB 의 api_key_* 컬럼과 1:1) */
export interface SealedApiKey {
  version: number;
  keyId: string;
  iv: Buffer;
  ciphertext: Buffer;
  tag: Buffer;
}

/**
 * APP_ENCRYPTION_KEY 문자열(base64 44자 또는 hex 64자)을 32바이트 키로 변환한다.
 * 형식이 틀리면 ConfigError (메시지에 값을 넣지 않는다)
 */
export function parseEncryptionKey(raw: string): Buffer {
  const value = raw.trim();
  let key: Buffer | null = null;
  if (/^[0-9A-Fa-f]{64}$/.test(value)) {
    key = Buffer.from(value, 'hex');
  } else if (/^[A-Za-z0-9+/]{43}=$/.test(value)) {
    key = Buffer.from(value, 'base64');
  }
  if (!key || key.length !== KEY_BYTES) {
    key?.fill(0);
    throw new ConfigError(
      'APP_ENCRYPTION_KEY 형식이 올바르지 않습니다. `openssl rand -base64 32` 로 생성한 값을 사용하세요.',
    );
  }
  return key;
}

/** 암호화 키 ID (키 자체를 노출하지 않는 식별자) */
export function encryptionKeyId(key: Buffer): string {
  return createHmac('sha256', key).update('dart-api:llm-key-id:v1').digest('hex').slice(0, 16);
}

/** 제공자에 묶인 AAD */
export function apiKeyAad(provider: ApiKeyProviderId): Buffer {
  return Buffer.from(`dart-api:llm-api-key:v1:${provider}`, 'utf8');
}

/** API 키 원문을 암호화한다 (원문은 반환값에 포함되지 않는다) */
export function encryptApiKey(
  plaintext: string,
  provider: ApiKeyProviderId,
  key: Buffer,
): SealedApiKey {
  if (key.length !== KEY_BYTES) {
    throw new ConfigError('APP_ENCRYPTION_KEY 길이가 올바르지 않습니다.');
  }
  const iv = randomBytes(SEALED_IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: SEALED_TAG_BYTES });
  cipher.setAAD(apiKeyAad(provider));
  const input = Buffer.from(plaintext, 'utf8');
  try {
    const ciphertext = Buffer.concat([cipher.update(input), cipher.final()]);
    return {
      version: SEALED_API_KEY_VERSION,
      keyId: encryptionKeyId(key),
      iv,
      ciphertext,
      tag: cipher.getAuthTag(),
    };
  } finally {
    // 원문 바이트 버퍼는 즉시 지운다 (JS 문자열 자체는 지울 수 없다)
    input.fill(0);
  }
}

/** 표시용 끝 4자리 */
export function apiKeyLast4(plaintext: string): string {
  return plaintext.slice(-4);
}

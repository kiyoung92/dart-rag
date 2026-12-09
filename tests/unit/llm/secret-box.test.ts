// M3 (LS4, LS6): API 키 암호화(웹, 암호화 전용)와 복호화(워커 전용) 왕복, AAD·키 ID·변조 검사
import { createCipheriv, randomBytes } from 'node:crypto';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ApiKeyDecryptError, openApiKey } from '@/core/llm/decrypt';
import {
  SEALED_IV_BYTES,
  SEALED_TAG_BYTES,
  apiKeyAad,
  apiKeyLast4,
  encryptApiKey,
  encryptionKeyId,
  parseEncryptionKey,
  type SealedApiKey,
} from '@/core/llm-settings/secret-box';
import { markWorkerProcess } from '@/core/llm/runtime';
import { ConfigError } from '@/core/shared/errors';
import { MASK, clearRegisteredSecrets, maskString } from '@/core/shared/logger';
import {
  OTHER_ENCRYPTION_KEY,
  PLAIN_API_KEY,
  TEST_ENCRYPTION_KEY,
  TEST_ENCRYPTION_KEY_HEX,
} from '../../support/llm-fixtures';

// 복호화는 워커 프로세스에서만 허용된다 (runtime.ts). 이 파일의 복호화 시나리오는 워커로 표시한 뒤 검증한다.
// 표식 미설정 거동은 tests/unit/llm/runtime.test.ts 에서 모듈을 새로 불러와 검증한다.
beforeAll(() => markWorkerProcess());
afterEach(() => clearRegisteredSecrets());

const key = () => parseEncryptionKey(TEST_ENCRYPTION_KEY);
const otherKey = () => parseEncryptionKey(OTHER_ENCRYPTION_KEY);

const clone = (s: SealedApiKey, over: Partial<SealedApiKey> = {}): SealedApiKey => ({
  version: s.version,
  keyId: s.keyId,
  iv: Buffer.from(s.iv),
  ciphertext: Buffer.from(s.ciphertext),
  tag: Buffer.from(s.tag),
  ...over,
});

describe('왕복 (encrypt → open)', () => {
  it('원문이 복원되고 봉인 구조(IV 12, 태그 16, 버전 1, 키 ID 16 hex)가 맞다', () => {
    const sealed = encryptApiKey(PLAIN_API_KEY, 'anthropic', key());
    expect(sealed.version).toBe(1);
    expect(sealed.iv).toHaveLength(SEALED_IV_BYTES);
    expect(sealed.tag).toHaveLength(SEALED_TAG_BYTES);
    expect(sealed.keyId).toMatch(/^[0-9a-f]{16}$/);
    expect(openApiKey(sealed, 'anthropic', key())).toBe(PLAIN_API_KEY);
  });

  it('openai 제공자도 왕복한다', () => {
    const sealed = encryptApiKey(PLAIN_API_KEY, 'openai', key());
    expect(openApiKey(sealed, 'openai', key())).toBe(PLAIN_API_KEY);
  });

  it('유니코드가 아닌 ASCII 키 전체 범위를 보존한다', () => {
    const all = Array.from({ length: 94 }, (_, i) => String.fromCharCode(0x21 + i)).join('');
    const sealed = encryptApiKey(all, 'openai', key());
    expect(openApiKey(sealed, 'openai', key())).toBe(all);
  });

  it('암호문·IV·태그 어디에도 원문 바이트열이 들어 있지 않다', () => {
    const sealed = encryptApiKey(PLAIN_API_KEY, 'anthropic', key());
    const plain = Buffer.from(PLAIN_API_KEY);
    for (const buf of [sealed.ciphertext, sealed.iv, sealed.tag]) {
      expect(buf.includes(plain)).toBe(false);
    }
    expect(JSON.stringify(sealed)).not.toContain(PLAIN_API_KEY);
    expect(sealed.ciphertext.toString('utf8')).not.toContain(PLAIN_API_KEY);
    // 반환 객체에 원문 문자열이 어떤 필드에도 없다
    expect(Object.values(sealed).map(String).join('|')).not.toContain(PLAIN_API_KEY);
  });

  it('같은 입력도 매번 다른 IV·암호문을 만든다', () => {
    const a = encryptApiKey(PLAIN_API_KEY, 'anthropic', key());
    const b = encryptApiKey(PLAIN_API_KEY, 'anthropic', key());
    expect(a.iv.equals(b.iv)).toBe(false);
    expect(a.ciphertext.equals(b.ciphertext)).toBe(false);
    expect(a.keyId).toBe(b.keyId);
  });

  it('hex 형식 키도 동작한다', () => {
    const k = parseEncryptionKey(TEST_ENCRYPTION_KEY_HEX);
    const sealed = encryptApiKey(PLAIN_API_KEY, 'openai', k);
    expect(openApiKey(sealed, 'openai', parseEncryptionKey(TEST_ENCRYPTION_KEY_HEX))).toBe(
      PLAIN_API_KEY,
    );
  });

  it('복호화하면 원문이 로거 마스킹 대상으로 등록된다 (LS8)', () => {
    const sealed = encryptApiKey(PLAIN_API_KEY, 'anthropic', key());
    expect(maskString(`x ${PLAIN_API_KEY} y`)).toContain(PLAIN_API_KEY); // 아직 미등록
    openApiKey(sealed, 'anthropic', key());
    expect(maskString(`x ${PLAIN_API_KEY} y`)).toBe(`x ${MASK} y`);
  });

  it('암호화 입력/키 버퍼는 호출자가 쓰던 값 그대로 남는다 (키 버퍼를 변경하지 않음)', () => {
    const k = key();
    const copy = Buffer.from(k);
    encryptApiKey(PLAIN_API_KEY, 'openai', k);
    expect(k.equals(copy)).toBe(true);
  });

  it('apiKeyLast4 는 끝 4자리만 돌려준다', () => {
    expect(apiKeyLast4(PLAIN_API_KEY)).toBe('7890');
    expect(apiKeyLast4(PLAIN_API_KEY)).toHaveLength(4);
  });
});

describe('실패 → key_decrypt_failed', () => {
  const fail = (fn: () => unknown) => {
    try {
      fn();
    } catch (err) {
      expect(err).toBeInstanceOf(ApiKeyDecryptError);
      expect((err as ApiKeyDecryptError).code).toBe('key_decrypt_failed');
      // 메시지에 원문·키가 없다
      expect((err as Error).message).not.toContain(PLAIN_API_KEY);
      return;
    }
    throw new Error('ApiKeyDecryptError 가 발생해야 합니다');
  };

  it('다른 제공자의 AAD 로는 열 수 없다 (암호문을 다른 행으로 옮기기 방지)', () => {
    const sealed = encryptApiKey(PLAIN_API_KEY, 'anthropic', key());
    fail(() => openApiKey(sealed, 'openai', key()));
  });

  it('AAD 문자열은 제공자에 묶인다', () => {
    expect(apiKeyAad('anthropic').toString()).toBe('dart-api:llm-api-key:v1:anthropic');
    expect(apiKeyAad('openai').toString()).toBe('dart-api:llm-api-key:v1:openai');
  });

  it('다른 암호화 키(키 ID 불일치)로는 열 수 없다', () => {
    const sealed = encryptApiKey(PLAIN_API_KEY, 'anthropic', key());
    expect(sealed.keyId).not.toBe(encryptionKeyId(otherKey()));
    fail(() => openApiKey(sealed, 'anthropic', otherKey()));
  });

  it('키 ID 를 복호화 키의 것으로 위조해도 GCM 인증 태그 검증에서 실패한다', () => {
    const sealed = encryptApiKey(PLAIN_API_KEY, 'anthropic', key());
    // keyId 검사는 통과하지만 실제 키가 달라 인증이 실패해야 한다
    const forged = clone(sealed, { keyId: encryptionKeyId(otherKey()) });
    fail(() => openApiKey(forged, 'anthropic', otherKey()));
  });

  it.each([
    ['암호문 1비트 변조', (s: SealedApiKey) => clone(s, { ciphertext: flip(s.ciphertext) })],
    ['태그 변조', (s: SealedApiKey) => clone(s, { tag: flip(s.tag) })],
    ['IV 변조', (s: SealedApiKey) => clone(s, { iv: flip(s.iv) })],
    ['암호문 잘라냄', (s: SealedApiKey) => clone(s, { ciphertext: s.ciphertext.subarray(1) })],
    ['태그 길이 오류', (s: SealedApiKey) => clone(s, { tag: s.tag.subarray(0, 8) })],
    ['IV 길이 오류', (s: SealedApiKey) => clone(s, { iv: s.iv.subarray(0, 8) })],
    ['버전 불일치', (s: SealedApiKey) => clone(s, { version: 2 })],
    ['키 ID 변조', (s: SealedApiKey) => clone(s, { keyId: '0'.repeat(16) })],
  ])('%s', (_name, mutate) => {
    const sealed = encryptApiKey(PLAIN_API_KEY, 'anthropic', key());
    fail(() => openApiKey(mutate(sealed), 'anthropic', key()));
  });

  it('AAD 없이 암호화한 값(예: 외부에서 만든 값)은 열 수 없다', () => {
    const k = key();
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', k, iv, { authTagLength: 16 });
    const ciphertext = Buffer.concat([cipher.update(PLAIN_API_KEY, 'utf8'), cipher.final()]);
    const sealed: SealedApiKey = {
      version: 1,
      keyId: encryptionKeyId(k),
      iv,
      ciphertext,
      tag: cipher.getAuthTag(),
    };
    fail(() => openApiKey(sealed, 'anthropic', k));
  });

  it('실패한 복호화는 원문을 마스킹 대상으로 등록하지 않는다', () => {
    const sealed = encryptApiKey(PLAIN_API_KEY, 'anthropic', key());
    expect(() => openApiKey(sealed, 'openai', key())).toThrow(ApiKeyDecryptError);
    expect(maskString(PLAIN_API_KEY)).toBe(PLAIN_API_KEY);
  });
});

describe('APP_ENCRYPTION_KEY 해석 (LS6)', () => {
  it('base64(44자)와 hex(64자)를 32바이트로 해석하고 앞뒤 공백은 무시한다', () => {
    expect(parseEncryptionKey(TEST_ENCRYPTION_KEY)).toHaveLength(32);
    expect(parseEncryptionKey(TEST_ENCRYPTION_KEY_HEX)).toHaveLength(32);
    expect(parseEncryptionKey(`  ${TEST_ENCRYPTION_KEY}\n`)).toHaveLength(32);
  });

  it.each([
    ['빈 값', ''],
    ['짧은 base64', 'AAAA'],
    ['길이가 다른 hex', 'ab'.repeat(31)],
    ['base64url 문자', Buffer.alloc(32, 0xfb).toString('base64').replace(/\+/g, '-')],
    ['패딩 없음', TEST_ENCRYPTION_KEY.slice(0, 43)],
    ['16바이트 키', Buffer.alloc(16, 1).toString('base64')],
    ['임의 문자열', 'not-a-key-but-looks-secret-1234567890!!'],
  ])('형식 오류는 ConfigError 이고 메시지에 값이 없다: %s', (_n, raw) => {
    let message = '';
    try {
      parseEncryptionKey(raw);
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigError);
      message = (err as Error).message;
    }
    expect(message).toContain('APP_ENCRYPTION_KEY');
    if (raw.length >= 8) expect(message).not.toContain(raw);
  });

  it('키 ID 는 키마다 다르고 결정적이며 16 hex 이다 (키 자체를 노출하지 않음)', () => {
    const a = encryptionKeyId(key());
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(encryptionKeyId(key())).toBe(a);
    expect(encryptionKeyId(otherKey())).not.toBe(a);
    expect(Buffer.from(TEST_ENCRYPTION_KEY, 'base64').toString('hex')).not.toContain(a);
  });

  it('32바이트가 아닌 키로는 암호화하지 않는다', () => {
    expect(() => encryptApiKey(PLAIN_API_KEY, 'openai', Buffer.alloc(16))).toThrow(ConfigError);
  });
});

function flip(buf: Buffer): Buffer {
  const out = Buffer.from(buf);
  out[0] = out[0]! ^ 0x01;
  return out;
}

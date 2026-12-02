// M3 (LS5 심층 방어): 워커 프로세스 표식 런타임 가드.
// 표식은 모듈 수준 변수이므로, 매 테스트에서 vi.resetModules() 후 모듈을 새로 불러와 "표식 없음" 상태를 재현한다.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_ENCRYPTION_KEY, PLAIN_API_KEY } from '../../support/llm-fixtures';

beforeEach(() => {
  vi.resetModules();
});

/** 새 모듈 인스턴스(표식 없음)를 불러온다 */
async function fresh() {
  const runtime = await import('@/core/llm/runtime');
  const decrypt = await import('@/core/llm/decrypt');
  const box = await import('@/core/llm-settings/secret-box');
  return { runtime, decrypt, box };
}

describe('runtime.ts 표식', () => {
  it('새 프로세스(모듈)는 워커가 아니다', async () => {
    const { runtime } = await fresh();
    expect(runtime.isWorkerProcess()).toBe(false);
    expect(() => runtime.assertWorkerProcess()).toThrow(runtime.DecryptNotAllowedError);
  });

  it('markWorkerProcess() 후에는 워커이며 assert 가 통과한다', async () => {
    const { runtime } = await fresh();
    runtime.markWorkerProcess();
    expect(runtime.isWorkerProcess()).toBe(true);
    expect(() => runtime.assertWorkerProcess()).not.toThrow();
  });

  it('환경 변수로는 표식을 켤 수 없다', async () => {
    vi.stubEnv('WORKER', '1');
    vi.stubEnv('IS_WORKER', 'true');
    vi.stubEnv('NEXT_RUNTIME', 'nodejs');
    try {
      const { runtime } = await fresh();
      expect(runtime.isWorkerProcess()).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('모듈을 다시 불러오면 표식은 초기화된다 (프로세스 간 비공유 모사)', async () => {
    const first = await fresh();
    first.runtime.markWorkerProcess();
    vi.resetModules();
    const second = await fresh();
    expect(first.runtime.isWorkerProcess()).toBe(true);
    expect(second.runtime.isWorkerProcess()).toBe(false);
  });

  it('DecryptNotAllowedError 는 고정 메시지이며 키 재료를 담지 않는다', async () => {
    const { runtime } = await fresh();
    const err = new runtime.DecryptNotAllowedError();
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('DecryptNotAllowedError');
    expect(err.message).toBe('decrypt_not_allowed_outside_worker');
  });
});

describe('openApiKey 가드', () => {
  it('표식이 없으면 DecryptNotAllowedError 를 던지고 원문·키를 메시지에 담지 않는다', async () => {
    const { runtime, decrypt, box } = await fresh();
    const key = box.parseEncryptionKey(TEST_ENCRYPTION_KEY);
    const sealed = box.encryptApiKey(PLAIN_API_KEY, 'anthropic', key);
    let caught: unknown;
    try {
      decrypt.openApiKey(sealed, 'anthropic', key);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(runtime.DecryptNotAllowedError);
    // ApiKeyDecryptError 로 변환되지 않는다
    expect(caught).not.toBeInstanceOf(decrypt.ApiKeyDecryptError);
    const text = JSON.stringify({ m: (caught as Error).message, s: (caught as Error).stack });
    expect(text).not.toContain(PLAIN_API_KEY);
    expect(text).not.toContain(TEST_ENCRYPTION_KEY);
  });

  it('표식이 없으면 잘못된 봉인(버전 불일치)이라도 ApiKeyDecryptError 가 아니라 가드 오류가 먼저다', async () => {
    const { runtime, decrypt, box } = await fresh();
    const key = box.parseEncryptionKey(TEST_ENCRYPTION_KEY);
    const sealed = box.encryptApiKey(PLAIN_API_KEY, 'anthropic', key);
    expect(() => decrypt.openApiKey({ ...sealed, version: 99 as never }, 'anthropic', key)).toThrow(
      runtime.DecryptNotAllowedError,
    );
  });

  it('표식 후에는 복호화가 동작한다', async () => {
    const { runtime, decrypt, box } = await fresh();
    runtime.markWorkerProcess();
    const key = box.parseEncryptionKey(TEST_ENCRYPTION_KEY);
    const sealed = box.encryptApiKey(PLAIN_API_KEY, 'anthropic', key);
    expect(decrypt.openApiKey(sealed, 'anthropic', key)).toBe(PLAIN_API_KEY);
  });

  it('표식 후에도 변조된 봉인은 여전히 ApiKeyDecryptError 이다', async () => {
    const { runtime, decrypt, box } = await fresh();
    runtime.markWorkerProcess();
    const key = box.parseEncryptionKey(TEST_ENCRYPTION_KEY);
    const sealed = box.encryptApiKey(PLAIN_API_KEY, 'anthropic', key);
    expect(() => decrypt.openApiKey(sealed, 'openai', key)).toThrow(decrypt.ApiKeyDecryptError);
  });
});

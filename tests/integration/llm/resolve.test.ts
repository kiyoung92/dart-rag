// M3 (LS9): 제공자별 실제 설정 결정 — DB 값이 env 값보다 우선하고, 누락·복호화 실패는 사용 시점에 고정 코드로 보고한다.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveProviderConfig } from '@/core/llm/resolve';
import { markWorkerProcess } from '@/core/llm/runtime';
import {
  deleteProviderApiKey,
  setProviderApiKey,
  setProviderModel,
} from '@/core/llm-settings/repository';
import { apiKeyLast4, encryptApiKey, parseEncryptionKey } from '@/core/llm-settings/secret-box';
import { MASK, clearRegisteredSecrets, maskString } from '@/core/shared/logger';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import {
  ANTHROPIC_TEST_KEY,
  OPENAI_TEST_KEY,
  OTHER_ENCRYPTION_KEY,
  PLAIN_API_KEY,
  TEST_ENCRYPTION_KEY,
  makeLlmDeps,
} from '../../support/llm-fixtures';

const { db, close } = createTestDb();
const clock = createFakeClock('2026-12-02T01:00:00.000Z');

// 복호화·키 해석은 워커 프로세스에서만 허용된다 (runtime.ts). 이 파일은 워커 동작을 검증하므로 워커로 표시한다.
// 표식이 없을 때의 거동은 아래 '런타임 경계' 테스트가 모듈을 새로 불러와 검증한다.
beforeAll(() => markWorkerProcess());

beforeEach(async () => {
  clearRegisteredSecrets();
  await truncateAll(db);
});
afterAll(async () => close());

async function seedKey(
  provider: 'anthropic' | 'openai',
  plain = PLAIN_API_KEY,
  encKey = TEST_ENCRYPTION_KEY,
) {
  const key = parseEncryptionKey(encKey);
  await setProviderApiKey(
    db,
    provider,
    encryptApiKey(plain, provider, key),
    apiKeyLast4(plain),
    clock.now(),
  );
}

describe('모델 우선순위: DB > env > (Anthropic 기본값)', () => {
  it('Anthropic: DB → env → 기본값 순', async () => {
    const { deps } = makeLlmDeps({
      env: { anthropicModel: 'claude-from-env', anthropicKey: ANTHROPIC_TEST_KEY },
    });
    expect(await resolveProviderConfig(db, 'anthropic', deps)).toMatchObject({
      ok: true,
      model: 'claude-from-env',
      modelSource: 'env',
    });
    await setProviderModel(db, 'anthropic', 'claude-from-db', clock.now());
    expect(await resolveProviderConfig(db, 'anthropic', deps)).toMatchObject({
      ok: true,
      model: 'claude-from-db',
      modelSource: 'db',
    });
    // env 에 모델이 지정되지 않으면 환경 스키마 기본값(claude-opus-5-5)이 deps 로 들어온다
    await setProviderModel(db, 'anthropic', null, clock.now());
    const dflt = makeLlmDeps({ env: { anthropicKey: ANTHROPIC_TEST_KEY } }).deps;
    expect(await resolveProviderConfig(db, 'anthropic', dflt)).toMatchObject({
      model: 'claude-opus-5-5',
      modelSource: 'env',
    });
  });

  it('OpenAI: DB → env → missing_model', async () => {
    const withEnv = makeLlmDeps({
      env: { openaiModel: 'gpt-env', openaiKey: OPENAI_TEST_KEY },
    }).deps;
    expect(await resolveProviderConfig(db, 'openai', withEnv)).toMatchObject({
      ok: true,
      model: 'gpt-env',
      modelSource: 'env',
    });
    await setProviderModel(db, 'openai', 'gpt-db', clock.now());
    expect(await resolveProviderConfig(db, 'openai', withEnv)).toMatchObject({
      ok: true,
      model: 'gpt-db',
      modelSource: 'db',
    });

    await setProviderModel(db, 'openai', null, clock.now());
    const none = makeLlmDeps({ env: { openaiKey: OPENAI_TEST_KEY } }).deps;
    expect(await resolveProviderConfig(db, 'openai', none)).toMatchObject({
      ok: false,
      code: 'missing_model',
      model: null,
    });
  });

  it('Ollama: DB → env → missing_model, 키는 항상 null', async () => {
    const env = makeLlmDeps({ env: { ollamaModel: 'env:1b' } }).deps;
    expect(await resolveProviderConfig(db, 'ollama', env)).toMatchObject({
      ok: true,
      model: 'env:1b',
      modelSource: 'env',
      apiKey: null,
      keySource: null,
    });
    await setProviderModel(db, 'ollama', 'db:1b', clock.now());
    expect(await resolveProviderConfig(db, 'ollama', env)).toMatchObject({
      model: 'db:1b',
      modelSource: 'db',
    });
    await setProviderModel(db, 'ollama', null, clock.now());
    expect(await resolveProviderConfig(db, 'ollama', makeLlmDeps().deps)).toMatchObject({
      ok: false,
      code: 'missing_model',
    });
  });

  it('공백뿐인 env 모델은 없는 것으로 본다', async () => {
    const deps = makeLlmDeps({ env: { openaiModel: '   ', openaiKey: OPENAI_TEST_KEY } }).deps;
    expect(await resolveProviderConfig(db, 'openai', deps)).toMatchObject({
      code: 'missing_model',
    });
  });

  it('모델 확인이 키 확인보다 먼저다 (둘 다 없으면 missing_model)', async () => {
    const deps = makeLlmDeps().deps;
    expect(await resolveProviderConfig(db, 'openai', deps)).toMatchObject({
      code: 'missing_model',
    });
  });
});

describe('API 키 우선순위: DB(복호화) > env', () => {
  it('DB 키가 있으면 env 키보다 우선한다 (keySource=db)', async () => {
    await seedKey('anthropic');
    const deps = makeLlmDeps({ env: { anthropicKey: ANTHROPIC_TEST_KEY } }).deps;
    expect(await resolveProviderConfig(db, 'anthropic', deps)).toMatchObject({
      ok: true,
      apiKey: PLAIN_API_KEY,
      keySource: 'db',
    });
  });

  it('DB 키가 없으면 env 키 (keySource=env), 앞뒤 공백은 제거한다', async () => {
    const deps = makeLlmDeps({ env: { anthropicKey: `  ${ANTHROPIC_TEST_KEY} ` } }).deps;
    expect(await resolveProviderConfig(db, 'anthropic', deps)).toMatchObject({
      ok: true,
      apiKey: ANTHROPIC_TEST_KEY,
      keySource: 'env',
    });
  });

  it('둘 다 없거나 env 키가 공백이면 missing_key (모델은 함께 보고)', async () => {
    for (const anthropicKey of [undefined, '', '   ']) {
      const deps = makeLlmDeps({ env: { anthropicKey } }).deps;
      expect(await resolveProviderConfig(db, 'anthropic', deps)).toMatchObject({
        ok: false,
        code: 'missing_key',
        model: 'claude-opus-5-5',
        keySource: null,
      });
    }
  });

  it('DB 키를 지우면 env 키로 돌아간다', async () => {
    await seedKey('openai');
    await deleteProviderApiKey(db, 'openai', clock.now());
    const deps = makeLlmDeps({ env: { openaiModel: 'gpt-5.1', openaiKey: OPENAI_TEST_KEY } }).deps;
    expect(await resolveProviderConfig(db, 'openai', deps)).toMatchObject({
      apiKey: OPENAI_TEST_KEY,
      keySource: 'env',
    });
  });

  it('제공자별로 키가 섞이지 않는다 (anthropic 키는 openai 에 쓰이지 않는다)', async () => {
    await seedKey('anthropic');
    const deps = makeLlmDeps({ env: { openaiModel: 'gpt-5.1' } }).deps;
    expect(await resolveProviderConfig(db, 'openai', deps)).toMatchObject({ code: 'missing_key' });
  });
});

describe('저장된 키를 쓸 수 없을 때는 env 로 넘어가지 않는다 (재등록 필요를 드러낸다)', () => {
  it('워커에 APP_ENCRYPTION_KEY 가 없으면 encryption_key_missing', async () => {
    await seedKey('anthropic');
    const deps = makeLlmDeps({
      encryptionKeyRaw: undefined,
      env: { anthropicKey: ANTHROPIC_TEST_KEY },
    }).deps;
    expect(await resolveProviderConfig(db, 'anthropic', deps)).toMatchObject({
      ok: false,
      code: 'encryption_key_missing',
      keySource: 'db',
    });
  });

  it('키 ID 불일치(다른 암호화 키로 저장)는 key_decrypt_failed', async () => {
    await seedKey('anthropic', PLAIN_API_KEY, OTHER_ENCRYPTION_KEY);
    const deps = makeLlmDeps({ env: { anthropicKey: ANTHROPIC_TEST_KEY } }).deps;
    expect(await resolveProviderConfig(db, 'anthropic', deps)).toMatchObject({
      ok: false,
      code: 'key_decrypt_failed',
      keySource: 'db',
    });
  });

  it('워커의 APP_ENCRYPTION_KEY 형식이 틀리면 encryption_key_missing 으로 취급하고 값을 노출하지 않는다', async () => {
    await seedKey('openai');
    const deps = makeLlmDeps({
      encryptionKeyRaw: 'definitely-not-valid-secret-looking',
      env: { openaiModel: 'gpt-5.1' },
    }).deps;
    const out = await resolveProviderConfig(db, 'openai', deps);
    expect(out).toMatchObject({ ok: false, code: 'encryption_key_missing' });
    expect(JSON.stringify(out)).not.toContain('definitely-not-valid');
  });
});

describe('revision 과 로깅 보호', () => {
  it('행이 없으면 revision=null, 있으면 현재 revision 을 돌려준다', async () => {
    const deps = makeLlmDeps({ env: { openaiModel: 'gpt-5.1', openaiKey: OPENAI_TEST_KEY } }).deps;
    expect(await resolveProviderConfig(db, 'openai', deps)).toMatchObject({ revision: null });
    await setProviderModel(db, 'openai', 'gpt-5.1', clock.now());
    expect(await resolveProviderConfig(db, 'openai', deps)).toMatchObject({ revision: 1 });
    await seedKey('openai');
    expect(await resolveProviderConfig(db, 'openai', deps)).toMatchObject({ revision: 2 });
  });

  it('복호화에 성공하면 키 원문이 로거 마스킹 대상이 된다', async () => {
    await seedKey('anthropic');
    const deps = makeLlmDeps().deps;
    expect(maskString(`k=${PLAIN_API_KEY}`)).toContain(PLAIN_API_KEY);
    await resolveProviderConfig(db, 'anthropic', deps);
    expect(maskString(`k=${PLAIN_API_KEY}`)).toBe(`k=${MASK}`);
  });

  it('결과 객체는 실패 시 키 원문을 담지 않는다', async () => {
    await seedKey('anthropic', PLAIN_API_KEY, OTHER_ENCRYPTION_KEY);
    const out = await resolveProviderConfig(db, 'anthropic', makeLlmDeps().deps);
    expect(JSON.stringify(out)).not.toContain(PLAIN_API_KEY);
  });
});

describe('런타임 경계: 워커 표식이 없으면 키 해석을 거부한다 (LS5)', () => {
  /** 표식이 없는 새 모듈 인스턴스 */
  async function unmarked() {
    vi.resetModules();
    const runtime = await import('@/core/llm/runtime');
    const resolve = await import('@/core/llm/resolve');
    return { runtime, resolve };
  }

  it('DB 암호문이 있어도 DecryptNotAllowedError 를 던지고 오류 코드로 바꾸지 않는다', async () => {
    await seedKey('anthropic');
    const { runtime, resolve } = await unmarked();
    expect(runtime.isWorkerProcess()).toBe(false);
    const { deps } = makeLlmDeps({ env: { anthropicModel: 'm' } });
    await expect(resolve.resolveProviderConfig(db, 'anthropic', deps)).rejects.toBeInstanceOf(
      runtime.DecryptNotAllowedError,
    );
  });

  it('env 키만 있는 경우와 Ollama 도 거부한다 (env 키를 돌려주지 않는다)', async () => {
    const { runtime, resolve } = await unmarked();
    const { deps } = makeLlmDeps({
      env: { openaiModel: 'm', openaiKey: OPENAI_TEST_KEY, ollamaModel: 'qwen3:8b' },
    });
    await expect(resolve.resolveProviderConfig(db, 'openai', deps)).rejects.toBeInstanceOf(
      runtime.DecryptNotAllowedError,
    );
    await expect(resolve.resolveProviderConfig(db, 'ollama', deps)).rejects.toBeInstanceOf(
      runtime.DecryptNotAllowedError,
    );
  });

  it('오류 메시지는 고정 문구이며 키 재료를 담지 않는다', async () => {
    await seedKey('anthropic');
    const { resolve } = await unmarked();
    const { deps } = makeLlmDeps({ env: { anthropicModel: 'm' } });
    const err = await resolve.resolveProviderConfig(db, 'anthropic', deps).catch((e: unknown) => e);
    expect((err as Error).message).toBe('decrypt_not_allowed_outside_worker');
    expect(JSON.stringify(err) + String((err as Error).stack)).not.toContain(PLAIN_API_KEY);
  });

  it('표식 후에는 같은 호출이 정상 동작한다 (양성 대조)', async () => {
    await seedKey('anthropic');
    const { runtime, resolve } = await unmarked();
    runtime.markWorkerProcess();
    const { deps } = makeLlmDeps({ env: { anthropicModel: 'm' } });
    expect(await resolve.resolveProviderConfig(db, 'anthropic', deps)).toMatchObject({
      ok: true,
      apiKey: PLAIN_API_KEY,
    });
  });
});

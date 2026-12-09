// M3 (LS10): 방문자용 읽기 모델 — 제공자와 모델만 보이고 키·테스트·작업 정보는 없다.
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  setProviderApiKey,
  setProviderModel,
  upsertActiveProvider,
  writeTestResult,
} from '@/core/llm-settings/repository';
import { apiKeyLast4, encryptApiKey, parseEncryptionKey } from '@/core/llm-settings/secret-box';
import { clearRegisteredSecrets } from '@/core/shared/logger';
import { getLlmPublicSettings, getLlmSettings } from '@/server/queries/llm-settings';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { PLAIN_API_KEY, TEST_ENCRYPTION_KEY } from '../../support/llm-fixtures';
import { installWebDeps, uninstallWebDeps } from '../../support/web';

const { db, close } = createTestDb();
const clock = createFakeClock('2026-03-03T01:00:00.000Z');
const NOW = clock.now();

beforeEach(async () => {
  clearRegisteredSecrets();
  await truncateAll(db);
  await installWebDeps({ db, clock, appEncryptionKey: TEST_ENCRYPTION_KEY });
});
afterEach(() => uninstallWebDeps());
afterAll(async () => close());

describe('getLlmPublicSettings', () => {
  it('설정이 없으면 env(none) 와 모델 없음', async () => {
    expect(await getLlmPublicSettings(db)).toEqual({
      activeProvider: 'none',
      activeProviderSource: 'env',
      model: null,
    });
  });

  it('적용 중인 제공자의 저장된 모델만 보인다 (다른 제공자 모델은 보이지 않는다)', async () => {
    await setProviderModel(db, 'openai', 'gpt-5.1', NOW);
    await setProviderModel(db, 'anthropic', 'claude-x', NOW);
    await upsertActiveProvider(db, 'openai', NOW);
    expect(await getLlmPublicSettings(db)).toEqual({
      activeProvider: 'openai',
      activeProviderSource: 'db',
      model: 'gpt-5.1',
    });
  });

  it('none 이면 모델은 null 이다 (저장된 모델이 있어도)', async () => {
    await setProviderModel(db, 'openai', 'gpt-5.1', NOW);
    await upsertActiveProvider(db, 'none', NOW);
    expect((await getLlmPublicSettings(db)).model).toBeNull();
  });

  it('키·테스트 결과가 있어도 응답에는 provider/source/model 세 필드뿐이고 비밀 정보가 없다', async () => {
    const key = parseEncryptionKey(TEST_ENCRYPTION_KEY);
    await setProviderApiKey(
      db,
      'anthropic',
      encryptApiKey(PLAIN_API_KEY, 'anthropic', key),
      apiKeyLast4(PLAIN_API_KEY),
      NOW,
    );
    await writeTestResult(db, 'anthropic', 1, {
      jobId: 4,
      ok: true,
      errorCode: null,
      httpStatus: 200,
      latencyMs: 5,
      model: 'm',
      keySource: 'db',
      testedAt: NOW,
    });
    await upsertActiveProvider(db, 'anthropic', NOW);
    const pub = await getLlmPublicSettings(db);
    expect(Object.keys(pub).sort()).toEqual(['activeProvider', 'activeProviderSource', 'model']);
    const text = JSON.stringify(pub);
    expect(text).not.toContain(PLAIN_API_KEY.slice(-4));
    expect(text).not.toMatch(/last4|apiKey|lastTest|testJob/);
  });
});

describe('getLlmSettings (관리자)', () => {
  it('반환한 DTO 에는 암호문·평문·키 ID 가 없다', async () => {
    const key = parseEncryptionKey(TEST_ENCRYPTION_KEY);
    await setProviderApiKey(
      db,
      'openai',
      encryptApiKey(PLAIN_API_KEY, 'openai', key),
      apiKeyLast4(PLAIN_API_KEY),
      NOW,
    );
    const text = JSON.stringify(await getLlmSettings(db));
    expect(text).not.toContain(PLAIN_API_KEY);
    expect(text).toContain(PLAIN_API_KEY.slice(-4));
    expect(text).not.toMatch(/ciphertext|keyId|"iv"|"tag"/i);
  });
});

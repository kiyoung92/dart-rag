// M3 (B2): buildLlmSettingsDTO 는 진행 중 작업을 먼저 읽고, 그 작업들의 조회가 모두 끝난 뒤에 결과(제공자 설정·모델 목록)를 읽는다.
// 워커는 결과를 커밋한 뒤에 작업을 complete 하므로, 이 순서에서는 '작업이 끝났다'고 본 경우 그 결과도 반드시 보인다.
// 호출 순서를 직접 기록해 검증한다 (실제 DB 사용, 읽기 함수는 원본을 감싸 순서만 기록).
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LLM_PROVIDER_IDS } from '@/lib/llm-settings';

const events = vi.hoisted(() => [] as string[]);

vi.mock('@/core/jobs/queue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/core/jobs/queue')>();
  return {
    ...actual,
    findActiveByDedupeKey: async (...args: Parameters<typeof actual.findActiveByDedupeKey>) => {
      events.push(`job:start:${args[1]}`);
      // 조회가 지연돼도 결과 읽기가 먼저 시작되지 않아야 한다
      await new Promise((r) => setTimeout(r, 25));
      const job = await actual.findActiveByDedupeKey(...args);
      events.push(`job:end:${args[1]}`);
      return job;
    },
  };
});

vi.mock('@/core/llm-settings/repository', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/core/llm-settings/repository')>();
  return {
    ...actual,
    readEffectiveProvider: (...a: Parameters<typeof actual.readEffectiveProvider>) => {
      events.push('read:effective');
      return actual.readEffectiveProvider(...a);
    },
    readProviderConfigs: (...a: Parameters<typeof actual.readProviderConfigs>) => {
      events.push('read:configs');
      return actual.readProviderConfigs(...a);
    },
    readOllamaModelsState: (...a: Parameters<typeof actual.readOllamaModelsState>) => {
      events.push('read:ollama');
      return actual.readOllamaModelsState(...a);
    },
  };
});

const { createFakeClock } = await import('../../support/clock');
const { createTestDb, truncateAll } = await import('../../support/db');
const { installWebDeps, uninstallWebDeps } = await import('../../support/web');
const { buildLlmSettingsDTO } = await import('@/server/queries/llm-settings');
const { clearRegisteredSecrets } = await import('@/core/shared/logger');

const { db, close } = createTestDb();
const clock = createFakeClock('2026-12-02T01:00:00.000Z');

beforeEach(async () => {
  clearRegisteredSecrets();
  events.length = 0;
  await truncateAll(db);
  await installWebDeps({ db, clock });
});
afterEach(() => uninstallWebDeps());
afterAll(async () => close());

describe('buildLlmSettingsDTO 읽기 순서 (B2)', () => {
  it('작업 조회 4건이 모두 끝난 뒤에야 제공자 설정·모델 목록·활성 제공자 읽기가 시작된다', async () => {
    await buildLlmSettingsDTO(db, { APP_ENCRYPTION_KEY: undefined }, { LLM_PROVIDER: 'none' });

    const jobEnds = events.flatMap((e, i) => (e.startsWith('job:end:') ? [i] : []));
    const jobStarts = events.flatMap((e, i) => (e.startsWith('job:start:') ? [i] : []));
    const reads = events.flatMap((e, i) => (e.startsWith('read:') ? [i] : []));

    // 새로고침 1 + 제공자별 연결 테스트
    expect(jobStarts).toHaveLength(1 + LLM_PROVIDER_IDS.length);
    expect(jobEnds).toHaveLength(1 + LLM_PROVIDER_IDS.length);
    expect(events.filter((e) => e.startsWith('read:')).sort()).toEqual([
      'read:configs',
      'read:effective',
      'read:ollama',
    ]);
    // 결과 읽기는 모든 작업 조회 종료 이후
    expect(Math.min(...reads)).toBeGreaterThan(Math.max(...jobEnds));
  });
});

// Playwright 설정.
// - `pnpm test:e2e` 는 `playwright test --pass-with-no-tests`.
// - 웹 서버는 `next build && next start` (포트 3100). 전용 테스트 DB(dart_api_test), 테스트 전용 관리자 해시,
//   외부 서비스 키 없음. 합성 마스터 픽스처는 globalSetup 에서 적재한다 (실제 OpenDART 호출 없음).
// - M1: 설정 화면(AC3/AC27/AC32) 스펙. 이후 마일스톤에서 워커와 가짜 OpenDART/Slack 서버를 추가한다.
// - 이 파일은 vitest 의 `pnpm test` 대상이 아니다 (vitest 는 tests/unit, tests/integration 만 탐색).
import { existsSync, readdirSync } from 'node:fs';
import { defineConfig, devices } from '@playwright/test';
import {
  E2E_BASE_URL,
  E2E_NO_KEY_BASE_URL,
  E2E_NO_KEY_PORT,
  E2E_PORT,
  e2eWebServerEnv,
} from './tests/e2e/support/env';

const PORT = E2E_PORT;
const baseURL = E2E_BASE_URL;
/** 키 없음 서버 전용 스펙 (다른 프로젝트에서는 제외) */
const NO_KEY_SPEC = '**/llm-no-encryption-key.spec.ts';

/** tests/e2e 아래에 *.spec.ts 가 하나라도 있는지 (없으면 웹 서버를 띄우지 않는다).
 *  빈 디렉터리는 git 에 남지 않으므로 새로 clone 한 환경에서는 디렉터리 자체가 없을 수 있다. */
const hasSpecs =
  existsSync('tests/e2e') &&
  readdirSync('tests/e2e', { recursive: true, encoding: 'utf8' }).some((f) =>
    f.endsWith('.spec.ts'),
  );

export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: [['list']],
  outputDir: 'test-results',
  globalSetup: hasSpecs ? './tests/e2e/support/global-setup.ts' : undefined,
  use: {
    baseURL,
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'desktop',
      testIgnore: NO_KEY_SPEC,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } },
    },
    {
      name: 'mobile',
      testIgnore: NO_KEY_SPEC,
      use: { ...devices['Desktop Chrome'], viewport: { width: 375, height: 800 } },
    },
    // APP_ENCRYPTION_KEY 없이 뜬 두 번째 서버(3101)에서만 실행한다 (H7)
    {
      name: 'no-encryption-key',
      testMatch: NO_KEY_SPEC,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 800 },
        baseURL: E2E_NO_KEY_BASE_URL,
      },
    },
  ],
  // 스펙이 없을 때(`--pass-with-no-tests`)는 `next build` 가 실패하지 않도록 서버를 띄우지 않는다.
  // 서버 2개: [0] 빌드 + 3100(키 있음), [1] 3101(APP_ENCRYPTION_KEY 없음). Playwright 는 webServer 항목을
  // 순서대로 기다리며 시작하므로 [1] 은 [0] 의 빌드가 끝난 뒤 시작한다 (같은 .next 를 쓰므로 빌드는 한 번만).
  // 두 서버는 같은 테스트 DB 를 쓴다.
  webServer: hasSpecs
    ? [
        {
          command: `pnpm build && pnpm exec next start -p ${PORT} -H 127.0.0.1`,
          url: baseURL,
          env: e2eWebServerEnv(),
          // 다른 설정(예: 개발 DB)으로 떠 있는 서버를 재사용하지 않는다
          reuseExistingServer: false,
          timeout: 300_000,
        },
        {
          command: `pnpm exec next start -p ${E2E_NO_KEY_PORT} -H 127.0.0.1`,
          url: E2E_NO_KEY_BASE_URL,
          env: e2eWebServerEnv({ port: E2E_NO_KEY_PORT, encryptionKey: '' }),
          reuseExistingServer: false,
          timeout: 120_000,
        },
      ]
    : undefined,
});

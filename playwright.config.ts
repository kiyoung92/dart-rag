// Playwright 설정.
// - `pnpm test:e2e` 는 `playwright test --pass-with-no-tests`.
// - 웹 서버는 `next build && next start` (포트 3100). 전용 테스트 DB(dart_api_test), 테스트 전용 관리자 해시,
//   외부 서비스 키 없음. 합성 마스터 픽스처는 globalSetup 에서 적재한다 (실제 OpenDART 호출 없음).
// - M1: 설정 화면(AC3/AC27/AC32) 스펙. 이후 마일스톤에서 워커와 가짜 OpenDART/Slack 서버를 추가한다.
// - 이 파일은 vitest 의 `pnpm test` 대상이 아니다 (vitest 는 tests/unit, tests/integration 만 탐색).
import { existsSync, readdirSync } from 'node:fs';
import { defineConfig, devices } from '@playwright/test';
import { E2E_BASE_URL, E2E_PORT, e2eWebServerEnv } from './tests/e2e/support/env';

const PORT = E2E_PORT;
const baseURL = E2E_BASE_URL;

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
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } },
    },
    {
      name: 'mobile',
      use: { ...devices['Desktop Chrome'], viewport: { width: 375, height: 800 } },
    },
  ],
  // 스펙이 없을 때(`--pass-with-no-tests`)는 `next build` 가 실패하지 않도록 서버를 띄우지 않는다
  webServer: hasSpecs
    ? {
        command: `pnpm build && pnpm exec next start -p ${PORT} -H 127.0.0.1`,
        url: baseURL,
        env: e2eWebServerEnv(),
        // 다른 설정(예: 개발 DB)으로 떠 있는 서버를 재사용하지 않는다
        reuseExistingServer: false,
        timeout: 300_000,
      }
    : undefined,
});

// Vitest 설정: 단위(unit) / 통합(integration) 두 프로젝트.
// - unit: 외부 의존 없음 (tests/unit/**)
// - integration: 실제 Postgres 테스트 DB 사용 (tests/integration/**). 파일은 직렬 실행한다.
//   TEST_DATABASE_URL 미지정 시 로컬 compose 의 dart_api_test 를 사용한다.
import path from 'node:path';
import { defineConfig } from 'vitest/config';

// 'server-only' 는 react-server 조건이 없는 일반 Node 에서 import 하면 예외를 던지므로
// 테스트에서는 빈 모듈로 대체한다 (웹 전용 코드 src/server/** 를 직접 호출하기 위함).
const alias = {
  '@': path.resolve(import.meta.dirname, 'src'),
  'server-only': path.resolve(import.meta.dirname, 'tests/support/server-only-stub.ts'),
};

export default defineConfig({
  test: {
    projects: [
      {
        resolve: { alias },
        test: {
          name: 'unit',
          environment: 'node',
          include: ['tests/unit/**/*.test.ts'],
          restoreMocks: true,
        },
      },
      {
        resolve: { alias },
        test: {
          name: 'integration',
          environment: 'node',
          include: ['tests/integration/**/*.test.ts'],
          globalSetup: ['tests/support/global-setup.ts'],
          // 모든 파일이 같은 DB 를 truncate 하므로 파일 간 병렬 실행을 금지한다
          fileParallelism: false,
          maxWorkers: 1,
          testTimeout: 20_000,
          hookTimeout: 30_000,
          restoreMocks: true,
        },
      },
    ],
  },
});

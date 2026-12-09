// ESLint 9 flat config — Next.js 권장 규칙 + XSS 방지 + 모듈 경계 규칙
import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

// 웹 UI(src/app 의 api 제외, src/components)가 import 할 수 있는 서버 모듈은
// src/server/queries, src/server/auth/session, src/server/contracts, src/lib 뿐이다.
const uiBoundaryPatterns = [
  {
    regex: '^@/(core|db|worker)(/|$)',
    message:
      'UI 코드는 src/core, src/db, src/worker 를 직접 import 할 수 없습니다. src/server/queries 를 사용하세요.',
  },
  {
    regex: '^@/server/(?!queries(/|$)|auth/session$|contracts$)',
    message:
      'UI 코드는 src/server/queries, src/server/auth/session, src/server/contracts 만 import 할 수 있습니다.',
  },
  {
    regex: '^(\\.\\./)+(core|db|worker|server)(/|$)',
    message: '경계를 넘는 상대 경로 import 는 금지됩니다. @/ 별칭과 허용된 모듈만 사용하세요.',
  },
];

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      // 신뢰할 수 없는 공시 원문/LLM 출력이 HTML 로 렌더링되지 않도록 강제
      'react/no-danger': 'error',
      // App Router 전용 프로젝트 (pages/ 디렉터리 없음) — pages 라우터 전용 규칙 비활성화
      '@next/next/no-html-link-for-pages': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
    },
  },
  {
    files: ['src/app/**/*.{ts,tsx}', 'src/components/**/*.{ts,tsx}'],
    ignores: ['src/app/api/**'],
    rules: {
      'no-restricted-imports': ['error', { patterns: uiBoundaryPatterns }],
    },
  },
  {
    // 도메인 계층은 웹 계층(app/components/server)에 의존하지 않는다
    files: ['src/core/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^@/(app|components|server)(/|$)',
              message: 'src/core 는 src/app, src/components, src/server 를 import 할 수 없습니다.',
            },
            {
              regex: '^(\\.\\./)+(app|components|server)(/|$)',
              message: 'src/core 는 src/app, src/components, src/server 를 import 할 수 없습니다.',
            },
          ],
        },
      ],
    },
  },
  {
    // 웹 프로세스(라우트 핸들러, 서버 읽기 모델)는 외부 호출을 하지 않는다 — OpenDART 클라이언트는 워커 전용
    files: ['src/app/api/**/*.ts', 'src/server/**/*.ts', 'src/proxy.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^@/(core/opendart|worker)(/|$)',
              message:
                '웹 코드는 src/core/opendart, src/worker 를 import 할 수 없습니다 (외부 호출은 워커 전용).',
            },
            {
              regex: '^(\\.\\./)+(core/opendart|worker)(/|$)',
              message:
                '웹 코드는 src/core/opendart, src/worker 를 import 할 수 없습니다 (외부 호출은 워커 전용).',
            },
          ],
        },
      ],
    },
  },
  {
    // src/lib 는 브라우저/서버 공용(isomorphic) 헬퍼이므로 서버 전용 모듈을 import 할 수 없다
    files: ['src/lib/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^@/(core|db|server|worker)(/|$)',
              message:
                'src/lib 는 isomorphic 모듈이므로 src/core, src/db 등 서버 모듈을 import 할 수 없습니다.',
            },
            {
              regex: '^(\\.\\./)+(core|db|server|worker)(/|$)',
              message:
                'src/lib 는 isomorphic 모듈이므로 src/core, src/db 등 서버 모듈을 import 할 수 없습니다.',
            },
          ],
        },
      ],
    },
  },
  globalIgnores([
    '.next/**',
    'out/**',
    'dist/**',
    'build/**',
    'next-env.d.ts',
    'drizzle/**',
    'spikes-output/**',
    'playwright-report/**',
    'test-results/**',
    'coverage/**',
  ]),
]);

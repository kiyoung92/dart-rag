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

// 도메인 계층(src/core)은 웹 계층(app/components/server)에 의존하지 않는다
const coreLayerPatterns = [
  {
    regex: '^@/(app|components|server)(/|$)',
    message: 'src/core 는 src/app, src/components, src/server 를 import 할 수 없습니다.',
  },
  {
    regex: '^(\\.\\./)+(app|components|server)(/|$)',
    message: 'src/core 는 src/app, src/components, src/server 를 import 할 수 없습니다.',
  },
];

// 경로 중간의 '.'·'..' 세그먼트(예: '@/core/../core/llm', './../core/llm', '../llm-settings/../llm')는
// 접두어 기반 경계 규칙을 우회할 수 있으므로 경계가 중요한 파일에서는 전부 금지한다.
// (맨 앞의 연속된 '../' 와 맨 앞의 './' 만 허용)
const dotSegmentPattern = {
  regex: '(^|/)(?!\\.\\.(/|$))[^/]+/(.*/)?\\.\\.?(/|$)',
  message:
    "경로 중간에 '.' 또는 '..' 세그먼트가 있는 import 는 금지됩니다 (경계 규칙 우회 방지). 정규화된 경로를 사용하세요.",
};

// 빈 세그먼트('//')와 맨 앞이 아닌 위치의 '.' 세그먼트(예: '@/core//llm', '../.././core/llm')도
// 접두어 기반 경계 규칙을 우회할 수 있으므로 금지한다. (맨 앞의 './' 와 '.hidden' 같은 이름은 허용)
const pathAnomalyPattern = {
  regex: '//|/\\.(/|$)',
  message:
    "빈 세그먼트('//') 또는 경로 중간의 '.' 세그먼트가 있는 import 는 금지됩니다 (경계 규칙 우회 방지). 정규화된 경로를 사용하세요.",
};

// 동적 import(import('...'), import(`...`))는 no-restricted-imports 가 검사하지 않으므로
// 문자열 리터럴·식이 없는 템플릿 리터럴 지정자를 no-restricted-syntax 로 검사한다.
// (esquery 정규식에는 '/' 를 쓸 수 없어 구분자를 \W 로 표현한다)
function dynamicImportBans(regexSource, message) {
  return [
    {
      selector: `ImportExpression[source.type='Literal'][source.value=/${regexSource}/]`,
      message,
    },
    {
      selector: `ImportExpression > TemplateLiteral.source[expressions.length=0] > TemplateElement[value.raw=/${regexSource}/]`,
      message,
    },
  ];
}

// src/core/llm(복호화·외부 호출)·src/core/notifications(Slack 전송)·src/core/documents(원문 수집·해제)·
// src/core/summaries(요약 생성)·src/core/qa(Q&A 임베딩·생성, P2-M3)·src/core/financials(재무 일괄 적재, P3-M1)·src/core/ownership(지분 적재, P4-M1)·src/worker 동적 import 금지 — 웹 코드·UI·src/lib
// (src/worker/main 을 불러오면 markWorkerProcess() 가 실행되어 런타임 복호화 가드가 풀리므로 함께 막는다)
const noDynamicCoreLlm = dynamicImportBans(
  '(^|\\W)(core\\W+(llm|notifications|documents|summaries|qa|financials|ownership)|worker)(?![\\w-])',
  '웹 코드·UI 는 src/core/llm, src/core/notifications, src/core/documents, src/core/summaries, src/core/qa, src/core/financials, src/core/ownership, src/worker 를 동적 import 할 수 없습니다 (복호화·외부 호출은 워커 전용).',
);

// src/core/llm-settings 에서는 상대 경로 '../llm' 도 막는다 ('llm-settings' 는 허용)
const noDynamicLlmFromSettings = dynamicImportBans(
  '(^|\\W)((core\\W+)?llm|worker)(?![\\w-])',
  'src/core/llm-settings 는 src/core/llm(복호화·외부 호출)과 src/worker 를 동적 import 할 수 없습니다.',
);

// LLM API 키 복호화는 워커(src/core/llm/decrypt.ts)에서만 한다 (M3, LS5).
// 웹 코드·UI·src/core/llm-settings 는 node:crypto 의 createDecipheriv 를 import 할 수 없다.
const noDecipherPaths = ['node:crypto', 'crypto'].map((name) => ({
  name,
  importNames: ['createDecipheriv'],
  message: '복호화(createDecipheriv)는 워커 전용 모듈 src/core/llm/decrypt.ts 에서만 사용합니다.',
}));

// 웹 프로세스(라우트 핸들러, 서버 읽기 모델, proxy)가 import 할 수 없는 워커 전용 모듈 패턴
const webOutboundMessage =
  '웹 코드는 src/core/opendart, src/core/llm, src/core/notifications, src/core/documents, src/core/summaries, src/core/qa, src/core/financials, src/core/ownership, src/worker 를 import 할 수 없습니다 (외부 호출·복호화는 워커 전용).';
const webOutboundPatterns = [
  dotSegmentPattern,
  pathAnomalyPattern,
  {
    regex:
      '^@/(core/opendart|core/llm|core/notifications|core/documents|core/summaries|core/qa|core/financials|core/ownership|worker)(/|$)',
    message: webOutboundMessage,
  },
  {
    regex:
      '^(\\.\\./)+(core/opendart|core/llm|core/notifications|core/documents|core/summaries|core/qa|core/financials|core/ownership|worker)(/|$)',
    message: webOutboundMessage,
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
      'no-restricted-imports': [
        'error',
        {
          paths: noDecipherPaths,
          patterns: [...uiBoundaryPatterns, dotSegmentPattern, pathAnomalyPattern],
        },
      ],
      'no-restricted-syntax': ['error', ...noDynamicCoreLlm],
    },
  },
  {
    // 도메인 계층은 웹 계층(app/components/server)에 의존하지 않는다
    files: ['src/core/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: coreLayerPatterns,
        },
      ],
    },
  },
  {
    // 웹 프로세스(라우트 핸들러, 서버 읽기 모델)는 외부 호출을 하지 않는다 — OpenDART 클라이언트와
    // LLM 호출·API 키 복호화(src/core/llm), Slack 전송(src/core/notifications, M4)은 워커 전용 (M3, LS5)
    files: ['src/app/api/**/*.ts', 'src/server/**/*.ts', 'src/proxy.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: noDecipherPaths,
          patterns: webOutboundPatterns,
        },
      ],
      'no-restricted-syntax': ['error', ...noDynamicCoreLlm],
    },
  },
  {
    // src/proxy.ts 는 src/ 바로 아래에 있으므로 './core/llm', './worker' 같은 상대 경로로도 경계를 넘을 수 있다.
    // 같은 규칙은 뒤 블록이 덮어쓰므로 웹 공통 패턴에 './' 접두 패턴을 더해 다시 선언한다
    files: ['src/proxy.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: noDecipherPaths,
          patterns: [
            ...webOutboundPatterns,
            {
              regex:
                '^\\./(core/opendart|core/llm|core/notifications|core/documents|core/summaries|core/qa|core/financials|core/ownership|worker)(/|$)',
              message: webOutboundMessage,
            },
          ],
        },
      ],
      'no-restricted-syntax': ['error', ...noDynamicCoreLlm],
    },
  },
  {
    // src/core/llm-settings 는 웹·워커 공용(암호화 전용)이므로 복호화 모듈(src/core/llm)과
    // createDecipheriv 를 쓸 수 없다. src/core 공통 경계 규칙도 함께 유지한다 (같은 규칙은 뒤 블록이 덮어쓰므로)
    files: ['src/core/llm-settings/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: noDecipherPaths,
          patterns: [
            ...coreLayerPatterns,
            dotSegmentPattern,
            pathAnomalyPattern,
            {
              regex: '^@/(core/llm|worker)(/|$)',
              message:
                'src/core/llm-settings 는 src/core/llm(복호화·외부 호출)과 src/worker 를 import 할 수 없습니다.',
            },
            {
              regex: '^(\\.\\./)+(core/llm|llm|worker)(/|$)',
              message:
                'src/core/llm-settings 는 src/core/llm(복호화·외부 호출)과 src/worker 를 import 할 수 없습니다.',
            },
          ],
        },
      ],
      'no-restricted-syntax': ['error', ...noDynamicLlmFromSettings],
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
            dotSegmentPattern,
            pathAnomalyPattern,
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
      'no-restricted-syntax': ['error', ...noDynamicCoreLlm],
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

// AC27 (구조 검증): 웹 코드(src/app/api, src/server)는 OpenDART/LLM/Slack 모듈을 import 하지 않고
// 외부로 fetch 하지 않으며, 인증키·외부 호출 비밀을 참조하지 않는다.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '../../..');

function listTs(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listTs(full));
    else if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

const read = (f: string) => readFileSync(f, 'utf8');
const rel = (f: string) => path.relative(ROOT, f);
/** 주석을 제거한 코드 (주석에 있는 단어로 오탐하지 않도록) */
const stripComments = (s: string) =>
  s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const serverSide = [
  ...listTs(path.join(ROOT, 'src/app/api')),
  ...listTs(path.join(ROOT, 'src/server')),
];
const allWeb = [
  ...listTs(path.join(ROOT, 'src/app')),
  ...listTs(path.join(ROOT, 'src/components')),
  ...listTs(path.join(ROOT, 'src/server')),
  ...listTs(path.join(ROOT, 'src/lib')),
];

describe('웹 코드는 외부 호출을 하지 않는다 (AC27)', () => {
  it('대상 파일이 충분히 수집되었다', () => {
    expect(serverSide.length).toBeGreaterThan(15);
    expect(allWeb.length).toBeGreaterThan(serverSide.length);
  });

  it('src/app/api 와 src/server 는 OpenDART 클라이언트·마스터 동기화·LLM·Slack 모듈을 import 하지 않는다', () => {
    const forbidden =
      /from\s+['"][^'"]*(core\/opendart|opendart\/client|core\/summaries|core\/qa|core\/notifications|core\/ingestion|core\/documents|master\/sync|@anthropic-ai|openai|worker\/)[^'"]*['"]/;
    const offenders = serverSide.filter((f) => forbidden.test(stripComments(read(f)))).map(rel);
    expect(offenders).toEqual([]);
  });

  // M4: Slack 모듈(src/core/notifications)은 워커 전용이다. UI·공용 lib 까지 포함한 모든 웹 코드가 import 할 수 없다.
  it('UI·lib 를 포함한 모든 웹 코드는 core/notifications 를 어떤 형태로도 import 하지 않는다 (정적·동적·상대 경로)', () => {
    const pattern = /(['"`])[^'"`\n]*(?:core\/notifications|\.\.\/notifications)(?:\/[^'"`\n]*)?\1/;
    const offenders = allWeb.filter((f) => pattern.test(stripComments(read(f)))).map(rel);
    expect(offenders).toEqual([]);
  });

  // M5: 원문 수집·요약 모듈(src/core/documents, src/core/summaries)은 워커 전용이다. UI·공용 lib 까지 포함한 모든 웹 코드가
  // 정적·동적·상대 경로 어떤 형태로도 import 할 수 없다 (M5-28)
  it('UI·lib 를 포함한 모든 웹 코드는 core/documents·core/summaries 를 어떤 형태로도 import 하지 않는다 (정적·동적·상대 경로)', () => {
    const pattern =
      /(['"`])[^'"`\n]*(?:core\/(?:documents|summaries)|\.\.\/(?:documents|summaries))(?:\/[^'"`\n]*)?\1/;
    const offenders = allWeb.filter((f) => pattern.test(stripComments(read(f)))).map(rel);
    expect(offenders).toEqual([]);
    // 검사기 자체 검증
    for (const bad of [
      `import { x } from '@/core/summaries/validate';`,
      `import { x } from '../../core/documents/unzip';`,
      `const m = await import('@/core/summaries/generate');`,
      'const m = await import(`../summaries/hook`);',
    ]) {
      expect(pattern.test(bad), bad).toBe(true);
    }
    for (const ok of [
      `import { x } from '@/server/queries/source';`,
      `import { x } from '@/core/classify/classify';`,
    ]) {
      expect(pattern.test(ok), ok).toBe(false);
    }
  });

  // P2-M3: Q&A 워커 모듈(src/core/qa — 임베딩·생성 호출)도 워커 전용이다. UI·lib 포함 모든 웹 코드가
  // 정적·동적·상대 경로 어떤 형태로도 import 할 수 없다 (M3-15)
  it('UI·lib 를 포함한 모든 웹 코드는 core/qa 를 어떤 형태로도 import 하지 않는다 (정적·동적·상대 경로)', () => {
    const pattern = /(['"`])[^'"`\n]*(?:core\/qa|\.\.\/qa)(?:\/[^'"`\n]*)?\1/;
    const offenders = allWeb.filter((f) => pattern.test(stripComments(read(f)))).map(rel);
    expect(offenders).toEqual([]);
    // 검사기 자체 검증
    for (const bad of [
      `import { x } from '@/core/qa/answer';`,
      `import { x } from '../../core/qa/retrieve';`,
      `const m = await import('@/core/qa/prompt');`,
      'const m = await import(`../qa/sweep`);',
    ]) {
      expect(pattern.test(bad), bad).toBe(true);
    }
    for (const ok of [
      `import { x } from '@/server/qa';`,
      `import { x } from '@/server/queries/qa';`,
      `import { x } from '@/db/schema/qa';`,
    ]) {
      expect(pattern.test(ok), ok).toBe(false);
    }
  });

  it('P2-M3 Q&A 라우트·서비스·읽기 모델이 수집 대상에 있다 (정적 검사가 새 파일을 건너뛰지 않는다)', () => {
    expect(serverSide.map(rel)).toEqual(
      expect.arrayContaining([
        'src/app/api/admin/qa/questions/route.ts',
        'src/app/api/admin/qa/questions/[questionId]/route.ts',
        'src/server/qa.ts',
        'src/server/queries/qa.ts',
      ]),
    );
  });

  it('P2-M3 Q&A 쓰기 모듈 src/server/qa.ts 는 UI(src/app 페이지·src/components)에서 import 하지 않는다', () => {
    const uiFiles = [
      ...listTs(path.join(ROOT, 'src/components')),
      ...listTs(path.join(ROOT, 'src/app')).filter((f) => !f.includes(`${path.sep}api${path.sep}`)),
    ];
    const offenders = uiFiles
      .filter((f) => /from\s+['"]@\/server\/qa['"]/.test(stripComments(read(f))))
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it('P2-M3 Q&A 라우트·서비스는 허용된 모듈만 import 한다 (normalizeText 는 lib 에서)', () => {
    const code = stripComments(read(path.join(ROOT, 'src/server/qa.ts')));
    expect(code).toMatch(/from\s+['"]@\/lib\/normalize-text['"]/);
    expect(code).not.toMatch(/core\/documents/);
    for (const f of [
      'src/app/api/admin/qa/questions/route.ts',
      'src/app/api/admin/qa/questions/[questionId]/route.ts',
    ]) {
      const c = stripComments(read(path.join(ROOT, f)));
      expect(c, f).not.toMatch(/core\/(qa|documents|llm|summaries)/);
      expect(c, f).toContain('requireAdmin(req)');
      expect(c, f).toContain('runRoute');
    }
  });

  it('M5 원문 뷰어·요약 화면이 수집 대상에 있다 (정적 검사가 새 파일을 건너뛰지 않는다)', () => {
    expect(allWeb.map(rel)).toEqual(
      expect.arrayContaining([
        'src/app/filings/[rceptNo]/source/page.tsx',
        'src/components/SourceViewer.tsx',
        'src/components/SourceHighlightFocus.tsx',
        'src/components/SummarySection.tsx',
        'src/server/queries/source.ts',
      ]),
    );
  });

  it('M5 화면은 dangerouslySetInnerHTML 과 style= 속성을 쓰지 않는다 (M5-26, CSP style-src nonce)', () => {
    const m5Ui = [
      'src/components/SourceViewer.tsx',
      'src/components/SourceHighlightFocus.tsx',
      'src/components/SummarySection.tsx',
      'src/app/filings/[rceptNo]/source/page.tsx',
    ];
    for (const f of m5Ui) {
      const code = stripComments(read(path.join(ROOT, f)));
      expect(code, f).not.toMatch(/dangerouslySetInnerHTML/);
      expect(code, f).not.toMatch(/\bstyle\s*=/);
    }
  });

  // ── P2-M4 사업보고서 Q&A 화면 (M4-3, M4-11, M4-14) ──────────────────────────────────────────
  const qaUiFiles = [
    ...listTs(path.join(ROOT, 'src/app/qa')),
    ...listTs(path.join(ROOT, 'src/components/qa')),
    path.join(ROOT, 'src/lib/qa-query.ts'),
  ];
  const qaComponentFiles = listTs(path.join(ROOT, 'src/components/qa'));
  const qaClientFiles = qaComponentFiles.filter((f) =>
    /^\s*['"]use client['"]/.test(
      read(f)
        .trimStart()
        .replace(/^(\/\/.*\n)+/, ''),
    ),
  );

  it('P2-M4 Q&A 화면(페이지·컴포넌트·쿼리 lib)이 수집 대상에 있다 (정적 검사가 새 파일을 건너뛰지 않는다)', () => {
    expect(allWeb.map(rel)).toEqual(
      expect.arrayContaining([
        'src/app/qa/page.tsx',
        'src/app/qa/[questionId]/page.tsx',
        'src/components/qa/QaAskForm.tsx',
        'src/components/qa/QaStatusPoller.tsx',
        'src/components/qa/QaAnswer.tsx',
        'src/components/qa/QaAdminDetails.tsx',
        'src/components/qa/QaHistoryList.tsx',
        'src/components/qa/QaDeleteButton.tsx',
        'src/components/qa/qa-text.ts',
        'src/lib/qa-query.ts',
      ]),
    );
    expect(qaUiFiles.length).toBeGreaterThanOrEqual(10);
    // 클라이언트 컴포넌트 판별이 동작한다 (아래 검사가 빈 목록으로 통과하지 않도록)
    expect(qaClientFiles.map(rel).sort()).toEqual(
      [
        'src/components/qa/QaAskForm.tsx',
        'src/components/qa/QaDeleteButton.tsx',
        'src/components/qa/QaStatusPoller.tsx',
      ].sort(),
    );
  });

  it('P2-M4 Q&A 화면은 dangerouslySetInnerHTML 과 style= 속성을 쓰지 않는다 (M4-11, P2-20, CSP style-src nonce)', () => {
    for (const f of qaUiFiles) {
      const code = stripComments(read(f));
      expect(code, rel(f)).not.toMatch(/dangerouslySetInnerHTML/);
      expect(code, rel(f)).not.toMatch(/\bstyle\s*=/);
      expect(code, rel(f)).not.toMatch(/\.innerHTML\b|\binsertAdjacentHTML\b|\bdocument\.write\b/);
    }
  });

  it('P2-M4 getQaAskState 는 /qa 페이지만 import 하고 관리자 분기 안에서만 호출한다 (M4-3, P2-21)', () => {
    const uiFiles = [
      ...listTs(path.join(ROOT, 'src/components')),
      ...listTs(path.join(ROOT, 'src/app')).filter((f) => !f.includes(`${path.sep}api${path.sep}`)),
      ...listTs(path.join(ROOT, 'src/lib')),
    ];
    const users = uiFiles.filter((f) => /\bgetQaAskState\b/.test(stripComments(read(f)))).map(rel);
    expect(users).toEqual(['src/app/qa/page.tsx']);

    const code = stripComments(read(path.join(ROOT, 'src/app/qa/page.tsx')));
    expect(code.match(/getQaAskState\s*\(/g)?.length, '호출은 한 번뿐').toBe(1);
    const guard = code.indexOf('if (isAdmin) {');
    const call = code.indexOf('getQaAskState(');
    expect(guard, 'isAdmin 분기가 있다').toBeGreaterThan(-1);
    expect(call, '호출이 isAdmin 분기보다 뒤에 있다').toBeGreaterThan(guard);
    // 분기 앞(방문자도 지나는 경로)에는 호출식이 없다 (import 줄은 제외)
    expect(code.slice(0, guard)).not.toMatch(/getQaAskState\s*\(/);
  });

  it('P2-M4 질문 상세 페이지는 includeAdminDetails 를 세션의 관리자 여부로만 켠다 (M4-3, ADR-047)', () => {
    const code = stripComments(read(path.join(ROOT, 'src/app/qa/[questionId]/page.tsx')));
    expect(code).toMatch(
      /getQaQuestion\(\s*id\s*,\s*\{\s*includeAdminDetails:\s*session\.isAdmin\s*\}\s*\)/,
    );
    expect(code).not.toMatch(/includeAdminDetails:\s*true/);
    // 관리자 진단 정보는 서버 컴포넌트 QaAdminDetails 로만 그린다 (dto.admin 이 있을 때만)
    expect(code).toMatch(/dto\.admin\s*\?\s*<QaAdminDetails/);
    for (const f of qaClientFiles) {
      expect(stripComments(read(f)), rel(f)).not.toMatch(/\.admin\b/);
    }
  });

  it('P2-M4 Q&A 컴포넌트는 서버 읽기 모델·세션을 import 하지 않고 데이터는 props 로만 받는다 (M4-3)', () => {
    const serverImport = /from\s+['"]@\/server\/(?!contracts['"])[^'"]*['"]/;
    for (const f of qaComponentFiles) {
      expect(stripComments(read(f)), rel(f)).not.toMatch(serverImport);
    }
  });

  it('P2-M4 클라이언트 컴포넌트는 DTO 전체(관리자 필드 포함)를 받지 않는다 (RSC 페이로드, M4-3)', () => {
    const dtoTypes =
      /\b(QaQuestionDTO|QaAdminDetailsDTO|QaAskStateDTO|QaReportOptionDTO|QaHistoryPage|StatusDTO)\b/;
    for (const f of qaClientFiles) {
      expect(stripComments(read(f)), rel(f)).not.toMatch(dtoTypes);
    }
  });

  it('P2-M4 Q&A 화면은 같은 출처 내부 링크만 만든다 (외부 URL 없음, M4-14)', () => {
    for (const f of qaUiFiles) {
      const code = stripComments(read(f));
      expect(code, rel(f)).not.toMatch(/https?:\/\//);
      expect(code, rel(f)).not.toMatch(/\bfetch\s*\(/); // 호출은 apiRequest 로만
    }
  });

  it('M4 알림 라우트 3개가 수집 대상에 있다 (정적 검사가 새 라우트를 건너뛰지 않는다)', () => {
    const routes = serverSide.filter((f) => f.endsWith('route.ts')).map(rel);
    expect(routes).toEqual(
      expect.arrayContaining([
        'src/app/api/admin/alerts/unread-count/route.ts',
        'src/app/api/admin/alerts/[id]/read/route.ts',
        'src/app/api/admin/alerts/read-all/route.ts',
      ]),
    );
  });

  it('M6 관리 작업 라우트 2개가 수집 대상에 있다 (run-now, clear-halt)', () => {
    const routes = serverSide.filter((f) => f.endsWith('route.ts')).map(rel);
    expect(routes).toEqual(
      expect.arrayContaining([
        'src/app/api/admin/poll/run-now/route.ts',
        'src/app/api/admin/system/clear-halt/route.ts',
      ]),
    );
  });

  it('M6 쓰기 모듈 src/server/system.ts 는 UI(src/app 페이지·src/components)에서 import 하지 않는다', () => {
    const uiFiles = [
      ...listTs(path.join(ROOT, 'src/components')),
      ...listTs(path.join(ROOT, 'src/app')).filter((f) => !f.includes(`${path.sep}api${path.sep}`)),
    ];
    const offenders = uiFiles
      .filter((f) => /from\s+['"]@\/server\/system['"]/.test(stripComments(read(f))))
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it('알림 읽음 변경(쓰기) 모듈 src/server/alerts.ts 는 UI(src/app 페이지·src/components)에서 import 하지 않는다', () => {
    const uiFiles = [
      ...listTs(path.join(ROOT, 'src/components')),
      ...listTs(path.join(ROOT, 'src/app')).filter((f) => !f.includes(`${path.sep}api${path.sep}`)),
    ];
    const offenders = uiFiles
      .filter((f) => /from\s+['"]@\/server\/alerts['"]/.test(stripComments(read(f))))
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it('src/app/api 와 src/server 는 fetch 를 호출하지 않는다', () => {
    const offenders = serverSide
      .filter((f) => /\bfetch\s*\(/.test(stripComments(read(f))))
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it('웹 코드 어디에도 OpenDART 도메인·인증키·외부 서비스 비밀 변수 참조가 없다', () => {
    const pattern =
      /(opendart\.fss\.or\.kr|crtfc_key|OPENDART_API_KEY|ANTHROPIC_API_KEY|OPENAI_API_KEY|SLACK_WEBHOOK_URL|hooks\.slack\.com)/;
    const offenders = allWeb.filter((f) => pattern.test(stripComments(read(f)))).map(rel);
    expect(offenders).toEqual([]);
  });

  it('src/app/api 의 라우트는 서버 의존성 주입점(runRoute)과 관리자 가드를 사용한다', () => {
    const routes = serverSide.filter((f) => f.endsWith('route.ts'));
    // M2: POST /api/admin/master/market-sync 라우트가 추가되어 9 → 10
    // M3: /api/admin/llm/** 라우트 5개(settings, providers/[provider], api-key, test, models/refresh)가 추가되어 10 → 15
    // 관심 회사 전환: our-company / peers / peers/[corpCode] 3개 삭제, companies / companies/[corpCode] 2개 추가로 15 → 14
    // M4: /api/admin/alerts/** 라우트 3개(unread-count, [id]/read, read-all)가 추가되어 14 → 17
    // M6: POST /api/admin/poll/run-now, POST /api/admin/system/clear-halt 2개가 추가되어 17 → 19
    // P2-M2: POST /api/admin/reports/[reportId]/reindex 1개가 추가되어 19 → 20
    // P2-M3: POST /api/admin/qa/questions, DELETE /api/admin/qa/questions/[questionId] 2개가 추가되어 20 → 22
    // P3-M1: POST /api/admin/financials/refresh 1개가 추가되어 22 → 23
    // P3-M2: GET /api/compare/companies/search 1개(공개, 방문자 허용)가 추가되어 23 → 24
    // P3-M3: POST /api/admin/financials/full-statements 1개(관리자)가 추가되어 24 → 25
    // P3-M4: GET /api/compare/export 1개(공개, 방문자 허용, CSV 내려받기)가 추가되어 25 → 26
    // P4-M1: POST /api/admin/ownership/refresh 1개(관리자)가 추가되어 26 → 27
    // P4-M3: GET /api/ownership/export 1개(공개, 방문자 허용, CSV 내려받기)가 추가되어 27 → 28
    // #120: GET /api/health 1개(공개 생존 확인, DB·env·인증 없음)가 추가되어 28 → 29
    expect(routes.length).toBe(29);
    // 공개 라우트는 허용 목록에만 둔다: 관리자 가드 대신 동일 출처 검사를 쓰고 읽기 전용(GET)이어야 한다
    const publicRoutes = routes.filter(
      (f) =>
        rel(f).startsWith('src/app/api/compare/') || rel(f).startsWith('src/app/api/ownership/'),
    );
    expect(publicRoutes.map(rel).sort()).toEqual([
      'src/app/api/compare/companies/search/route.ts',
      'src/app/api/compare/export/route.ts',
      'src/app/api/ownership/export/route.ts',
    ]);
    // #120: 컨테이너 healthcheck 용 생존 확인 라우트는 허용 목록에만 둔다.
    // GET 만 내보내고, 가드·DB·env·서버 모듈을 쓰지 않으며 고정 응답만 돌려준다
    const livenessRoutes = routes.filter((f) => rel(f) === 'src/app/api/health/route.ts');
    expect(livenessRoutes.map(rel)).toEqual(['src/app/api/health/route.ts']);
    for (const f of livenessRoutes) {
      const code = stripComments(read(f));
      expect(/export\s+(async\s+)?function\s+(POST|PUT|PATCH|DELETE)\b/.test(code), rel(f)).toBe(
        false,
      );
      expect(/export\s+(async\s+)?function\s+GET\b/.test(code), rel(f)).toBe(true);
      expect(code, rel(f)).not.toMatch(/from\s+['"](@\/|\.\.?\/)/); // 앱 내부 모듈 import 없음 (DB·env 불가)
      expect(code, rel(f)).not.toMatch(/process\.env|getDb|requireAdmin|assertSameOrigin/);
    }
    for (const f of routes.filter((r) => !livenessRoutes.includes(r))) {
      const code = stripComments(read(f));
      expect(code, rel(f)).toContain('runRoute');
      const isAuthRoute = f.includes(`${path.sep}auth${path.sep}`);
      const isPublicRoute = publicRoutes.includes(f);
      if (isPublicRoute) {
        expect(code, rel(f)).toContain('assertSameOrigin(req)');
        expect(code, rel(f)).not.toContain('requireAdmin');
        // 읽기 전용: GET 만 내보낸다
        expect(/export\s+async\s+function\s+(POST|PUT|PATCH|DELETE)\b/.test(code), rel(f)).toBe(
          false,
        );
      } else if (!isAuthRoute) {
        expect(code, rel(f)).toContain('requireAdmin(req)');
      }
    }
  });

  it('변경(mutating) 메서드를 내보내는 라우트는 모두 출처 검사 또는 관리자 가드를 통과한다', () => {
    const routes = serverSide.filter((f) => f.endsWith('route.ts'));
    for (const f of routes) {
      const code = stripComments(read(f));
      const mutating = /export\s+async\s+function\s+(POST|PUT|PATCH|DELETE)\b/.test(code);
      if (!mutating) continue;
      expect(/requireAdmin\(req\)|assertSameOrigin\(req\)/.test(code), rel(f)).toBe(true);
    }
  });
});

// M3 (LS5, ADR-027): 웹은 API 키를 암호화만 하고 복호화하지 않는다.
// 복호화 모듈(src/core/llm)은 워커 전용이며 웹 코드·UI·src/core/llm-settings 는 import 할 수 없다.
const llmSettingsModule = listTs(path.join(ROOT, 'src/core/llm-settings'));
const llmWorkerModule = listTs(path.join(ROOT, 'src/core/llm'));
// 웹 경로: API 라우트, 서버 읽기 모델, UI(src/app, src/components), 공용 lib, 공용 암호화 전용 모듈, 프록시
const webPaths = [
  ...new Set([...allWeb, ...llmSettingsModule, path.join(ROOT, 'src/proxy.ts')]),
].filter((f) => !f.includes(`${path.sep}core${path.sep}llm${path.sep}`));

const LLM_WORKER_DIR = path.join(ROOT, 'src/core/llm');
// src/worker 를 불러오면 main() 의 markWorkerProcess() 로 런타임 복호화 가드가 풀리므로 함께 금지한다
const WORKER_DIR = path.join(ROOT, 'src/worker');
const SPECIFIER_PATTERNS = [
  // import x from '…' / export … from '…' / import '…' (백틱은 정적 import 에서는 문법 오류지만 보수적으로 함께 잡는다)
  /\b(?:from|import)\s*['"`]([^'"`\n]+)['"`]/g,
  // import('…') / import(`…`) / require('…') / require(`…`)
  /\b(?:import|require)\s*\(\s*['"`]([^'"`\n]+)['"`]\s*\)/g,
];

/** import 경로 문자열을 실제 파일 경로로 푼다 (`@/` → src/, 상대 경로 → 파일 기준). 외부 패키지는 null */
function resolveSpecifier(fromFile: string, spec: string): string | null {
  if (spec.startsWith('@/')) return path.resolve(ROOT, 'src', spec.slice(2));
  if (spec.startsWith('.')) return path.resolve(path.dirname(fromFile), spec);
  return null;
}

/** 코드의 import 경로 중 src/core/llm 하위로 해석되는 것 (경로 중간의 `.`/`..` 포함) */
function resolvedLlmImports(fromFile: string, code: string): string[] {
  const hits: string[] = [];
  for (const re of SPECIFIER_PATTERNS) {
    for (const m of code.matchAll(re)) {
      const spec = m[1]!;
      const resolved = resolveSpecifier(fromFile, spec);
      if (
        resolved !== null &&
        [LLM_WORKER_DIR, WORKER_DIR].some(
          (dir) => resolved === dir || resolved.startsWith(dir + path.sep),
        )
      ) {
        hits.push(spec);
      }
    }
  }
  return hits;
}

describe('웹은 복호화하지 않는다 (LS5)', () => {
  // src/core/llm 및 src/core/llm/* (core/llm-settings 는 해당하지 않는다)
  const decryptModuleImport = new RegExp(
    String.raw`(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"\x60](?:[^'"\x60]*core\/llm|(?:\.\.?\/)+llm)(?:\/[^'"\x60]*)?['"\x60]`,
  );

  it('대상 파일이 충분히 수집되었다 (정적 검사가 비어 있지 않다)', () => {
    expect(llmSettingsModule.map(rel)).toEqual(
      expect.arrayContaining([
        'src/core/llm-settings/repository.ts',
        'src/core/llm-settings/secret-box.ts',
      ]),
    );
    expect(llmWorkerModule.map(rel)).toEqual(
      expect.arrayContaining(['src/core/llm/decrypt.ts', 'src/core/llm/jobs.ts']),
    );
    expect(webPaths.length).toBeGreaterThan(allWeb.length);
  });

  it('import 정규식은 core/llm 하위를 잡고 core/llm-settings 는 잡지 않는다 (검사기 자체 검증)', () => {
    for (const bad of [
      `import { openApiKey } from '@/core/llm/decrypt';`,
      `import x from "../../core/llm/jobs";`,
      `import x from '../llm/decrypt';`,
      `const m = await import('@/core/llm/resolve');`,
      `import x from '@/core/llm';`,
      'const m = await import(`@/core/llm/resolve`);',
      'const r = require(`../llm/decrypt`);',
    ]) {
      expect(decryptModuleImport.test(bad), bad).toBe(true);
    }
    for (const ok of [
      `import { encryptApiKey } from '@/core/llm-settings/secret-box';`,
      `import x from '../llm-settings/repository';`,
      `import x from '@/lib/llm-settings';`,
      'const m = await import(`@/core/llm-settings/secret-box`);',
    ]) {
      expect(decryptModuleImport.test(ok), ok).toBe(false);
    }
  });

  it('import 경로 해석기는 `..`·`.` 우회를 실제 경로로 풀어 core/llm 하위를 잡는다 (검사기 자체 검증)', () => {
    const from = path.join(ROOT, 'src/core/llm-settings/repository.ts');
    const bad = [
      `import x from '@/core/llm-settings/../llm/resolve';`,
      `import x from '@/core/./llm/resolve';`,
      `import x from '@/core/../core/llm/decrypt';`,
      `import x from '../llm-settings/../llm/decrypt';`,
      `import x from '../llm/decrypt';`,
      `export { x } from '../../core/llm/jobs';`,
      `const m = await import('@/core/x/../llm');`,
      `import '@/core/llm/jobs';`,
      `const r = require('./../llm/decrypt');`,
      // R2/T1: 빈 세그먼트·`./` 중간 세그먼트·백틱 지정자
      `import { x } from '@/core//llm/decrypt';`,
      `import { x } from '../.././core/llm/decrypt';`,
      'const m = await import(`@/core/llm/resolve`);',
      'const m = await import(`../llm/decrypt`);',
      'const r = require(`@/core//llm/jobs`);',
      // 표현식이 있는 템플릿도 접두어가 core/llm 이면 잡는다
      'const m = await import(`@/core/llm/${name}`);',
      // 워커 진입점 동적 import (markWorkerProcess 실행으로 런타임 가드 무력화)
      "const m = await import('@/worker/main');",
      'const m = await import(`../../worker/main`);',
    ];
    for (const code of bad) {
      expect(resolvedLlmImports(from, code), code).not.toEqual([]);
    }
    const ok = [
      `import x from '@/core/llm-settings/repository';`,
      `import x from '../llm-settings/repository';`,
      `import x from '@/core/llm-settings/../shared/clock';`,
      `import x from '@/lib/llm-settings';`,
      `import x from 'node:crypto';`,
      // 정상 지정자 (이름에 점이 있거나 숨김 이름, `./` 시작, 외부 패키지)
      `import x from '@/lib/a.b';`,
      `import x from './.hidden';`,
      `import x from './secret-box';`,
      `import x from 'next/font/google';`,
      'const m = await import(`@/core/llm-settings/secret-box`);',
      'const m = await import(`@/lib/llm-settings`);',
    ];
    for (const code of ok) {
      expect(resolvedLlmImports(from, code), code).toEqual([]);
    }
  });

  it('웹 코드·UI·core/llm-settings 의 import 경로를 실제 경로로 해석해도 src/core/llm 하위로 가지 않는다 (우회 방지)', () => {
    const offenders = webPaths
      .flatMap((f) =>
        resolvedLlmImports(f, stripComments(read(f))).map((spec) => `${rel(f)} -> ${spec}`),
      )
      .sort();
    expect(offenders).toEqual([]);
  });

  it('웹 코드·UI·core/llm-settings 어디에서도 core/llm(복호화·워커 전용) 모듈을 import 하지 않는다', () => {
    const offenders = webPaths
      .filter((f) => decryptModuleImport.test(stripComments(read(f))))
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it('웹 코드·UI·core/llm-settings 어디에도 createDecipheriv / openApiKey / resolveProviderConfig 가 없다', () => {
    const banned = /\b(createDecipheriv|openApiKey|ApiKeyDecryptError|resolveProviderConfig)\b/;
    const offenders = webPaths.filter((f) => banned.test(stripComments(read(f)))).map(rel);
    expect(offenders).toEqual([]);
  });

  it('금지 식별자 정규식은 resolveProviderConfig 를 잡고 비슷한 이름은 잡지 않는다 (검사기 자체 검증)', () => {
    const banned = /\b(createDecipheriv|openApiKey|ApiKeyDecryptError|resolveProviderConfig)\b/;
    for (const bad of [
      `const c = await resolveProviderConfig(db, 'openai', deps);`,
      `import { resolveProviderConfig } from './x';`,
      `x.resolveProviderConfig()`,
    ]) {
      expect(banned.test(bad), bad).toBe(true);
    }
    for (const ok of [`resolveProviderConfigs`, `myresolveProviderConfig`, `resolveProvider`]) {
      expect(banned.test(ok), ok).toBe(false);
    }
  });

  it('markWorkerProcess() 호출은 워커 진입점(src/worker/main.ts) 한 곳뿐이고 main() 의 맨 처음이다 (R1)', () => {
    const srcFiles = listTs(path.join(ROOT, 'src'));
    const callers = srcFiles
      .filter((f) => /\bmarkWorkerProcess\s*\(/.test(stripComments(read(f))))
      // 정의 파일(runtime.ts)은 제외
      .filter((f) => rel(f) !== 'src/core/llm/runtime.ts')
      .map(rel);
    expect(callers).toEqual(['src/worker/main.ts']);
    const main = stripComments(read(path.join(ROOT, 'src/worker/main.ts')));
    const body = main.slice(main.indexOf('async function main()'));
    const firstStatement = body.slice(body.indexOf('{') + 1).trimStart();
    expect(firstStatement.startsWith('markWorkerProcess();')).toBe(true);
    // 웹 경로에서는 표식 API 자체를 참조하지 않는다
    const offenders = webPaths
      .filter((f) =>
        /\b(markWorkerProcess|isWorkerProcess|assertWorkerProcess)\b/.test(stripComments(read(f))),
      )
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it('openApiKey 와 resolveProviderConfig 는 첫 문장에서 워커 표식을 확인한다 (R1)', () => {
    const decrypt = stripComments(read(path.join(ROOT, 'src/core/llm/decrypt.ts')));
    const resolve = stripComments(read(path.join(ROOT, 'src/core/llm/resolve.ts')));
    const firstOf = (code: string, header: RegExp) => {
      const m = header.exec(code);
      expect(m, String(header)).not.toBeNull();
      return code
        .slice(m!.index + m![0].length)
        .trimStart()
        .split('\n')[0]!;
    };
    expect(firstOf(decrypt, /export function openApiKey\([^)]*\)[^{]*\{/)).toContain(
      'assertWorkerProcess()',
    );
    expect(
      firstOf(resolve, /export async function resolveProviderConfig\([^)]*\)[^{]*\{/),
    ).toContain('assertWorkerProcess()');
  });

  it('복호화는 src/core/llm/decrypt.ts 한 곳에만 있다 (양성 대조)', () => {
    const holders = [...llmWorkerModule, ...llmSettingsModule]
      .filter((f) => /\bcreateDecipheriv\b/.test(stripComments(read(f))))
      .map(rel);
    expect(holders).toEqual(['src/core/llm/decrypt.ts']);
  });

  it('core/llm-settings 는 외부 호출(fetch)과 LLM SDK 를 사용하지 않는다', () => {
    const offenders = llmSettingsModule
      .filter((f) => {
        const code = stripComments(read(f));
        return /\bfetch\s*\(/.test(code) || /from\s+['"](@anthropic-ai|openai)/.test(code);
      })
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it('웹 경로에서 외부 서비스 비밀 변수 이름(ANTHROPIC_API_KEY 등)을 참조하지 않는다 (core/llm-settings 포함)', () => {
    const pattern = /(ANTHROPIC_API_KEY|OPENAI_API_KEY|OPENDART_API_KEY|SLACK_WEBHOOK_URL)/;
    const offenders = webPaths.filter((f) => pattern.test(stripComments(read(f)))).map(rel);
    expect(offenders).toEqual([]);
  });

  it('LLM 라우트는 연결 테스트·모델 새로고침을 작업 등록(enqueueJob)으로만 처리하고 페이로드에 키를 넣지 않는다', () => {
    const llmRoutes = serverSide.filter((f) =>
      f.includes(`${path.sep}admin${path.sep}llm${path.sep}`),
    );
    expect(llmRoutes.map(rel).sort()).toEqual([
      'src/app/api/admin/llm/models/refresh/route.ts',
      'src/app/api/admin/llm/providers/[provider]/api-key/route.ts',
      'src/app/api/admin/llm/providers/[provider]/route.ts',
      'src/app/api/admin/llm/providers/[provider]/test/route.ts',
      'src/app/api/admin/llm/settings/route.ts',
    ]);
    const enqueuing = llmRoutes.filter((f) => /enqueueJob\(/.test(stripComments(read(f))));
    expect(enqueuing.map(rel).sort()).toEqual([
      'src/app/api/admin/llm/models/refresh/route.ts',
      'src/app/api/admin/llm/providers/[provider]/test/route.ts',
    ]);
    // api-key 라우트는 작업을 등록하지 않는다 (키는 암호화해 DB 에만 쓴다)
    const keyRoute = read(
      path.join(ROOT, 'src/app/api/admin/llm/providers/[provider]/api-key/route.ts'),
    );
    expect(stripComments(keyRoute)).not.toMatch(/enqueueJob/);
  });
});

// P3-M3 (P3-14, ADR-047, P3-15c 정적 부분): 전체 재무제표 화면·읽기 모델은 DB 읽기만 한다.
// - 새 웹 파일은 core/financials·core/opendart 를 import 하지 않고, fetch·쓰기 SQL·dangerouslySetInnerHTML 이 없다
// - 읽기 모델은 fin_raw_statement(응답 원본)를 읽지 않고 읽기 전용 REPEATABLE READ 트랜잭션이며 관리자 열은 조건부로만 고른다
// - 뷰 모델·lib 는 금액을 Number 로 바꾸지 않는다 (2^53 초과)
// - 관리자 버튼은 서버 세션이 관리자일 때만 렌더링된다 (방문자 HTML/RSC 에 경로·testid 가 없다)
// - 실제 파일이 웹 경계 ESLint 규칙을 통과하고, 워커 모듈(core/financials/full-*)을 웹이 import 하면 규칙이 막는다
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '../../..');
const rel = (f: string) => path.relative(ROOT, f);
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const read = (r: string) => strip(readFileSync(path.join(ROOT, r), 'utf8'));

const WEB_FILES = [
  'src/app/compare/statements/page.tsx',
  'src/components/compare/FullStatementTable.tsx',
  'src/components/compare/FullStatementFetchButton.tsx',
  'src/components/compare/FullStatementPoller.tsx',
  'src/lib/fin-full.ts',
  'src/lib/full-statement-query.ts',
  'src/lib/full-statement-view.ts',
  'src/server/queries/full-statements.ts',
];
/** 관리자 라우트는 쓰기(enqueue)를 하므로 쓰기 SQL 검사에서 뺀다 */
const ROUTE = 'src/app/api/admin/financials/full-statements/route.ts';

describe('전체 재무제표 웹 모듈 정적 가드 (P3-14)', () => {
  it('대상 파일이 모두 존재한다 (검사가 비어 있지 않다)', () => {
    for (const f of [...WEB_FILES, ROUTE]) expect(read(f).length, f).toBeGreaterThan(100);
  });

  it('워커 전용 모듈(core/financials, core/opendart, core/llm, worker)과 외부 SDK 를 import 하지 않는다 (정적·동적·상대 경로)', () => {
    const pattern =
      /(['"`])[^'"`\n]*(?:core\/(?:financials|opendart|qa|summaries|notifications|ingestion|documents|llm)|\.\.\/(?:financials|opendart)|worker\/|@anthropic-ai|openai)(?:\/[^'"`\n]*)?\1/;
    const offenders = [...WEB_FILES, ROUTE].filter((f) => pattern.test(read(f)));
    expect(offenders).toEqual([]);
  });

  it('fetch 호출 계열이 없다. 클라이언트 버튼은 apiRequest 로 같은 출처 API 만 부른다', () => {
    for (const f of [...WEB_FILES, ROUTE]) {
      expect(read(f), f).not.toMatch(/\bfetch\s*\(/);
      expect(read(f), f).not.toMatch(/\b(XMLHttpRequest|WebSocket|EventSource)\b/);
    }
    expect(read('src/components/compare/FullStatementFetchButton.tsx')).toMatch(/apiRequest/);
  });

  it('OpenDART 도메인·인증키·외부 서비스 비밀 변수 참조가 없다', () => {
    const pattern =
      /(opendart\.fss\.or\.kr|crtfc_key|OPENDART_API_KEY|ANTHROPIC_API_KEY|OPENAI_API_KEY|SLACK_WEBHOOK_URL|hooks\.slack\.com)/;
    expect([...WEB_FILES, ROUTE].filter((f) => pattern.test(read(f)))).toEqual([]);
  });

  it('화면·읽기 모델·lib 에는 쓰기 SQL 과 drizzle 쓰기 호출이 없다 (라우트는 enqueueJob 만 쓴다)', () => {
    const sqlWrite =
      /\b(INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|TRUNCATE|ALTER\s+TABLE|DROP\s+(TABLE|INDEX)|CREATE\s+(TABLE|INDEX))\b/i;
    const drizzleWrite = /\.(insert|update|delete)\s*\(/;
    const offenders = WEB_FILES.filter((f) => sqlWrite.test(read(f)) || drizzleWrite.test(read(f)));
    expect(offenders).toEqual([]);
    const route = read(ROUTE);
    expect(route).toContain('enqueueJob');
    expect(route).not.toMatch(sqlWrite);
    expect(route).not.toMatch(drizzleWrite);
  });

  it('UI 는 dangerouslySetInnerHTML·innerHTML 을 쓰지 않는다 (계정명·회사명은 텍스트 노드)', () => {
    const offenders = WEB_FILES.filter((f) =>
      /dangerouslySetInnerHTML|\.innerHTML\b/.test(read(f)),
    );
    expect(offenders).toEqual([]);
  });
});

describe('읽기 모델 getFullStatements (ADR-047, 원본 비노출)', () => {
  const code = read('src/server/queries/full-statements.ts');

  it('fin_raw_statement·finRawStatement(응답 원본)를 어디서도 참조하지 않는다', () => {
    for (const f of WEB_FILES) {
      expect(read(f), f).not.toMatch(/fin_raw_statement|finRawStatement|\braw_statement\b/);
    }
    // 웹 코드 전체에서도 원본 테이블을 읽지 않는다
    expect(read('src/server/contracts.ts')).not.toMatch(/fin_raw_statement|finRawStatement/);
  });

  it('읽기 전용 REPEATABLE READ 트랜잭션이고 server-only 이다', () => {
    expect(code).toContain("isolationLevel: 'repeatable read'");
    expect(code).toContain("accessMode: 'read only'");
    expect(code).toMatch(/import\s+['"]server-only['"]/);
  });

  it('관리자 진단 열(last_error_class·last_dart_status·consecutive_failures)은 adminDetails 조건 안에서만 선택하고 방문자에게는 NULL 로 비운다', () => {
    expect(code).toMatch(
      /adminDetails\s*\n?\s*\?\s*sql`s\.last_error_class, s\.last_dart_status, s\.consecutive_failures`/,
    );
    expect(code).toMatch(/NULL::text AS last_error_class/);
    // 조건 밖 SELECT 문에는 진단 열 이름이 직접 들어 있지 않다 (adminCols 조각으로만 들어간다)
    const outsideCols = code.replace(/const adminCols[\s\S]*?: sql`[^`]*`;/, '');
    expect(outsideCols).not.toMatch(/s\.last_error_class/);
    expect(outsideCols).not.toMatch(/s\.consecutive_failures/);
  });

  it('행(rows)은 ok 스냅숏만, 표시 연도 하나만 읽는다 (jsonb 를 전 연도로 읽지 않는다)', () => {
    expect(code).toMatch(/s\.bsns_year = \$\{year\}/);
    expect(code).toMatch(/s\.status = 'ok'/);
  });

  it('조회 SQL 은 PK 접두 조건(corp_code·reprt_code·bsns_year)과 jobs 활성 조건(status in queued/running)을 쓴다', () => {
    expect(code).toMatch(/s\.corp_code = ANY/);
    expect(code).toMatch(/s\.reprt_code = /);
    expect(code).toMatch(/status IN \('queued', 'running'\)/);
    expect(code).toMatch(/dedupe_key = ANY/);
  });
});

describe('금액 정확성: lib 에서 Number 로 변환하지 않는다', () => {
  it('뷰 모델·저장 형식 lib 는 parseFloat/parseInt/Number()/toFixed/Math.* 를 쓰지 않는다 (2^53 초과 값)', () => {
    for (const f of ['src/lib/full-statement-view.ts', 'src/lib/fin-full.ts']) {
      const code = read(f);
      expect(code, f).not.toMatch(/\bparseFloat\s*\(/);
      expect(code, f).not.toMatch(/\bparseInt\s*\(/);
      expect(code, f).not.toMatch(/(?<![\w.])Number\s*\(/);
      expect(code, f).not.toMatch(/\.toFixed\s*\(/);
      expect(code, f).not.toMatch(/Math\.(round|floor|ceil|trunc)\s*\(/);
    }
  });

  it('저장 형식 스키마는 amt 를 숫자가 아닌 문자열로 정의한다 (JSON 숫자 금지)', () => {
    const code = read('src/lib/fin-full.ts');
    expect(code).toMatch(/amt:\s*z\.string\(\)\.regex\(FIN_FULL_AMOUNT_RE\)/);
  });

  it('isomorphic lib 는 서버 모듈과 Node 전용 API 를 import 하지 않는다', () => {
    for (const f of [
      'src/lib/fin-full.ts',
      'src/lib/full-statement-query.ts',
      'src/lib/full-statement-view.ts',
    ]) {
      expect(read(f), f).not.toMatch(
        /from\s+['"](?:@\/server|@\/db|@\/core|\.\.\/server|server-only|node:|pg|drizzle-orm)/,
      );
      expect(read(f), f).not.toMatch(/\bprocess\.env\b/);
    }
  });
});

describe('P3-15c: 관리자 버튼은 서버 세션이 관리자일 때만 렌더링된다', () => {
  const page = read('src/app/compare/statements/page.tsx');

  it('버튼 컴포넌트는 페이지에서 한 번만 쓰이고 isAdmin 조건 안에 있다', () => {
    const uses = page.match(/<FullStatementFetchButton\b/g) ?? [];
    expect(uses).toHaveLength(1);
    const at = page.indexOf('<FullStatementFetchButton');
    const before = page.slice(Math.max(0, at - 160), at);
    expect(before).toMatch(/isAdmin\s*\?/);
  });

  it('관리자 여부는 서버 세션(getSession)에서 얻고 오류가 나면 방문자로 본다', () => {
    expect(page).toMatch(/getSession\(\)\.catch\(\(\) => \(\{ isAdmin: false \}\)\)/);
  });

  it('읽기 모델에 includeAdminDetails 를 isAdmin 으로 넘긴다 (방문자 DTO 는 진단 열이 비어 있다)', () => {
    expect(page).toMatch(/getFullStatements\(query,\s*\{\s*includeAdminDetails:\s*isAdmin\s*\}\)/);
  });

  it('관리자 API 경로 문자열은 클라이언트 버튼 파일에만 있고 페이지·표·뷰 모델에는 없다', () => {
    const path = '/api/admin/financials/full-statements';
    expect(read('src/components/compare/FullStatementFetchButton.tsx')).toContain(path);
    for (const f of [
      'src/app/compare/statements/page.tsx',
      'src/components/compare/FullStatementTable.tsx',
      'src/lib/full-statement-view.ts',
      'src/server/queries/full-statements.ts',
    ]) {
      expect(read(f), f).not.toContain(path);
    }
  });
});

describe('웹 경계 ESLint 규칙', () => {
  it('실제 새 파일과 라우트가 규칙(no-restricted-imports 등)을 통과한다', async () => {
    const eslint = new ESLint({ cwd: ROOT });
    const results = await eslint.lintFiles([...WEB_FILES, ROUTE]);
    const problems = results.flatMap((r) =>
      r.messages.map((m) => `${rel(r.filePath)}:${m.line} ${m.ruleId}: ${m.message}`),
    );
    expect(problems).toEqual([]);
  });

  it.each([
    ['웹 읽기 모델', 'src/server/queries/zz-boundary.ts'],
    ['API 라우트', 'src/app/api/admin/zz-boundary/route.ts'],
    ['UI 컴포넌트', 'src/components/ZzBoundary.tsx'],
    ['공용 lib', 'src/lib/zz-boundary.ts'],
  ])('%s 에서 core/financials/full-* 워커 모듈 import 는 오류다 (회귀 대조)', async (_n, file) => {
    const eslint = new ESLint({ cwd: ROOT });
    for (const spec of [
      '@/core/financials/fetch-full',
      '@/core/financials/full-persist',
      '@/core/financials/full-rows',
    ]) {
      const [result] = await eslint.lintText(
        `import * as m from '${spec}';\nexport const x = m;\n`,
        {
          filePath: path.join(ROOT, file),
        },
      );
      const msgs = (result?.messages ?? []).filter((m) => m.ruleId === 'no-restricted-imports');
      expect(msgs.length, `${file} ${spec}`).toBeGreaterThan(0);
    }
  });

  it('워커(src/worker)에서는 허용된다 (양성 대조)', async () => {
    const eslint = new ESLint({ cwd: ROOT });
    const [result] = await eslint.lintText(
      `import * as m from '@/core/financials/fetch-full';\nexport const x = m;\n`,
      { filePath: path.join(ROOT, 'src/worker/zz-boundary.ts') },
    );
    expect((result?.messages ?? []).filter((m) => m.ruleId === 'no-restricted-imports')).toEqual(
      [],
    );
  });
});

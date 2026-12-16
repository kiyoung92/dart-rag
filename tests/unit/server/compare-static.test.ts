// P3-14 (정적): 재무 비교(P3-M2) 모듈은 DB 읽기만 한다.
// - 외부 호출(fetch)·워커 전용 모듈(core/financials, core/opendart, worker)·쓰기 SQL·dangerouslySetInnerHTML 이 없다
// - 실제 파일을 ESLint 로 검사해 웹 경계 규칙을 통과한다 (새 파일이 규칙 범위에 들어간다)
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '../../..');

function listTs(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return listTs(full);
    return /\.(ts|tsx)$/.test(name) ? [full] : [];
  });
}

const rel = (f: string) => path.relative(ROOT, f);
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const read = (f: string) => strip(readFileSync(f, 'utf8'));

const FILES = [
  ...listTs(path.join(ROOT, 'src/app/compare')),
  ...listTs(path.join(ROOT, 'src/app/api/compare')),
  ...listTs(path.join(ROOT, 'src/components/compare')),
  path.join(ROOT, 'src/lib/compare-query.ts'),
  path.join(ROOT, 'src/lib/compare-metrics.ts'),
  path.join(ROOT, 'src/lib/compare-format.ts'),
  // P3-M4: CSV 작성기와 차트 뷰 모델 (둘 다 순수 isomorphic, Number 변환 금지)
  path.join(ROOT, 'src/lib/compare-csv.ts'),
  path.join(ROOT, 'src/lib/compare-chart.ts'),
  path.join(ROOT, 'src/server/queries/compare.ts'),
];

describe('재무 비교 모듈 정적 가드 (P3-14)', () => {
  it('대상 파일이 모두 수집되었다 (검사가 비어 있지 않다)', () => {
    const names = FILES.map(rel);
    expect(names).toEqual(
      expect.arrayContaining([
        'src/app/compare/page.tsx',
        'src/app/api/compare/companies/search/route.ts',
        'src/components/compare/CompareTable.tsx',
        'src/components/compare/CompareSelector.tsx',
        'src/components/compare/CompareOptions.tsx',
        // P3-M4
        'src/app/api/compare/export/route.ts',
        'src/components/compare/CompareChart.tsx',
        'src/lib/compare-csv.ts',
        'src/lib/compare-chart.ts',
        'src/lib/compare-query.ts',
        'src/lib/compare-metrics.ts',
        'src/lib/compare-format.ts',
        'src/server/queries/compare.ts',
      ]),
    );
  });

  it('fetch 호출·XMLHttpRequest·WebSocket 이 없다 (서버 모듈). 클라이언트 선택기만 같은 출처 검색 fetch 를 가진다', () => {
    const offenders = FILES.filter((f) =>
      /\b(XMLHttpRequest|WebSocket|EventSource)\b/.test(read(f)),
    );
    expect(offenders.map(rel)).toEqual([]);
    const fetchers = FILES.filter((f) => /\bfetch\s*\(/.test(read(f))).map(rel);
    // 서버 코드(page, route, queries, lib)에는 fetch 가 없다. 검색은 CompanySearch(공용 컴포넌트)가 담당한다
    expect(fetchers).toEqual([]);
  });

  it('워커 전용 모듈(core/financials, core/opendart, core/qa, worker)과 LLM SDK 를 import 하지 않는다 (정적·동적·상대 경로)', () => {
    const pattern =
      /(['"`])[^'"`\n]*(?:core\/(?:financials|opendart|qa|summaries|notifications|ingestion|documents|llm)|\.\.\/(?:financials|opendart)|worker\/|@anthropic-ai|openai)(?:\/[^'"`\n]*)?\1/;
    const offenders = FILES.filter((f) => pattern.test(read(f))).map(rel);
    expect(offenders).toEqual([]);
  });

  it('OpenDART 도메인·인증키·외부 서비스 비밀 변수 참조가 없다', () => {
    const pattern =
      /(opendart\.fss\.or\.kr|crtfc_key|OPENDART_API_KEY|ANTHROPIC_API_KEY|OPENAI_API_KEY|SLACK_WEBHOOK_URL|hooks\.slack\.com)/;
    expect(FILES.filter((f) => pattern.test(read(f))).map(rel)).toEqual([]);
  });

  it('쓰기 SQL(INSERT/UPDATE/DELETE/TRUNCATE/ALTER/DROP/CREATE)과 drizzle 쓰기 호출이 없다', () => {
    const sqlWrite =
      /\b(INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|TRUNCATE|ALTER\s+TABLE|DROP\s+(TABLE|INDEX)|CREATE\s+(TABLE|INDEX))\b/i;
    const drizzleWrite = /\.(insert|update|delete)\s*\(/;
    const offenders = FILES.filter((f) => {
      const code = read(f);
      return sqlWrite.test(code) || drizzleWrite.test(code);
    }).map(rel);
    expect(offenders).toEqual([]);
  });

  it('읽기 모델 getCompare 는 읽기 전용 REPEATABLE READ 트랜잭션이고 failures 를 선택하지 않는다 (ADR-047)', () => {
    const code = read(path.join(ROOT, 'src/server/queries/compare.ts'));
    expect(code).toContain("isolationLevel: 'repeatable read'");
    expect(code).toContain("accessMode: 'read only'");
    expect(code).not.toMatch(/\bfailures\b/);
    expect(code).toMatch(/import\s+['"]server-only['"]/);
  });

  it('UI 는 dangerouslySetInnerHTML·innerHTML 을 쓰지 않는다 (모든 값은 텍스트 노드)', () => {
    const offenders = FILES.filter((f) => /dangerouslySetInnerHTML|\.innerHTML\b/.test(read(f)));
    expect(offenders.map(rel)).toEqual([]);
  });

  it('엔진·URL 파서·포매터(src/lib/compare-*)는 서버 모듈과 Node 전용 API 를 import 하지 않는다 (isomorphic)', () => {
    for (const name of [
      'compare-query',
      'compare-metrics',
      'compare-format',
      'compare-csv',
      'compare-chart',
    ]) {
      const code = read(path.join(ROOT, `src/lib/${name}.ts`));
      expect(code, name).not.toMatch(
        /from\s+['"](?:@\/server|@\/db|@\/core|\.\.\/server|server-only|node:|pg|drizzle-orm)/,
      );
      expect(code, name).not.toMatch(/\bprocess\.env\b/);
    }
  });

  it('엔진은 금액을 Number 로 변환하지 않는다 (2^53 초과 값, parseFloat/Number()/parseInt 금지)', () => {
    for (const name of ['compare-metrics', 'compare-format', 'compare-csv', 'compare-chart']) {
      const code = read(path.join(ROOT, `src/lib/${name}.ts`));
      expect(code, name).not.toMatch(/\bparseFloat\s*\(/);
      expect(code, name).not.toMatch(/\bparseInt\s*\(/);
      expect(code, name).not.toMatch(/(?<![\w.])Number\s*\(/);
      expect(code, name).not.toMatch(/\.toFixed\s*\(/);
      expect(code, name).not.toMatch(/Math\.(round|floor|ceil|trunc)\s*\(/);
    }
  });

  // P3-M4 (D8, P3-21): CSP style-src 가 nonce 만 허용하므로 인라인 style 속성은 막힌다
  it('재무 비교 UI(src/app/compare, src/components/compare)에 인라인 style 속성·<style> 태그가 없다 (CSP)', () => {
    const ui = FILES.filter(
      (f) => rel(f).startsWith('src/app/compare') || rel(f).startsWith('src/components/compare'),
    );
    expect(ui.map(rel)).toContain('src/components/compare/CompareChart.tsx');
    const offenders = ui.filter((f) => /\bstyle\s*=|<style\b|\bstyle\s*:\s*\{/.test(read(f)));
    expect(offenders.map(rel)).toEqual([]);
  });

  it('차트 컴포넌트는 서버 컴포넌트다 (use client·이벤트 핸들러·훅 없음)', () => {
    const raw = readFileSync(path.join(ROOT, 'src/components/compare/CompareChart.tsx'), 'utf8');
    const code = strip(raw);
    expect(raw).not.toMatch(/['"]use client['"]/);
    expect(code).not.toMatch(/\buse(State|Effect|Ref|Memo|Callback|Reducer)\s*\(/);
    expect(code).not.toMatch(/\bon[A-Z][A-Za-z]*\s*=\s*\{/);
  });

  it('차트 색은 AA 대비 토큰만 쓴다 (A: brand-700, B: amber-700, 글자: slate-700, 눈금: slate-300) — 색에만 의존하지 않는 점선·사각형 표식 포함', () => {
    const code = read(path.join(ROOT, 'src/components/compare/CompareChart.tsx'));
    const tokens = new Set(
      [...code.matchAll(/\b(?:stroke|fill)-([a-z]+-\d{2,3}|white|none)\b/g)].map((m) => m[1]),
    );
    expect([...tokens].sort()).toEqual(
      ['amber-700', 'brand-700', 'slate-300', 'slate-700', 'white'].sort(),
    );
    expect(code).toContain('strokeDasharray');
    expect(code).toMatch(/<rect/);
    expect(code).toMatch(/<circle/);
    const css = readFileSync(path.join(ROOT, 'src/app/globals.css'), 'utf8');
    expect(css).toContain('--color-brand-700');
  });

  it('차트 SVG 는 role=img 와 title·desc(aria-labelledby), 표가 정확한 대안이라는 figcaption 을 가진다', () => {
    const code = read(path.join(ROOT, 'src/components/compare/CompareChart.tsx'));
    expect(code).toContain('role="img"');
    expect(code).toMatch(/aria-labelledby=\{`\$\{titleId\} \$\{descId\}`\}/);
    expect(code).toMatch(/<title id=\{titleId\}>/);
    expect(code).toMatch(/<desc id=\{descId\}>/);
    expect(code).toContain('<figcaption');
    expect(code).toContain('<figure');
  });

  it('CSV 라우트는 GET 만, 동일 출처 검사, 관리자 가드 없음, 쓰기·fetch 없음, 응답 헤더 4개를 직접 설정한다', () => {
    const code = read(path.join(ROOT, 'src/app/api/compare/export/route.ts'));
    expect(code).toContain('export async function GET');
    expect(code).not.toMatch(/export\s+async\s+function\s+(POST|PUT|PATCH|DELETE)\b/);
    expect(code).toContain('assertSameOrigin(req)');
    expect(code).not.toContain('requireAdmin');
    expect(code).toContain("'text/csv; charset=utf-8'");
    expect(code).toContain("'Cache-Control': 'no-store'");
    expect(code).toContain("'X-Content-Type-Options': 'nosniff'");
    expect(code).toContain('attachment; filename=');
    // 파일 이름은 사용자 입력 문자열이 아니라 검증된 코드로만 만든다
    expect(code).toContain('compareCsvFilename(query)');
    expect(code).not.toMatch(/\bfetch\s*\(/);
  });

  // #108: 회사 선택기(클라이언트)는 화면별 직렬화 모듈을 import 하지 않는다 — fin-full 이 zod 를 끌고 와 번들이 커진다
  it('클라이언트 회사 선택기는 full-statement-query·fin-full·zod 를 import 하지 않고 compare-query 만 쓴다', () => {
    const raw = readFileSync(path.join(ROOT, 'src/components/compare/CompareSelector.tsx'), 'utf8');
    expect(raw).toMatch(/^['"]use client['"]/);
    const code = strip(raw);
    const imports = [...code.matchAll(/(?:from|import)\s+['"]([^'"]+)['"]/g)].map((m) => m[1]!);
    expect(imports.filter((i) => /full-statement|fin-full|zod/.test(i))).toEqual([]);
    expect(imports.filter((i) => i.startsWith('@/lib/'))).toEqual(['@/lib/compare-query']);
    expect(code).not.toMatch(/\bfetch\s*\(/);
  });

  it('compare-query 는 zod·fin-full·full-statement 모듈을 import 하지 않는다 (선택기 번들 보호)', () => {
    const code = read(path.join(ROOT, 'src/lib/compare-query.ts'));
    expect(code).not.toMatch(
      /from\s+['"](?:zod|\.\/fin-full|\.\/full-statement|@\/lib\/(?:fin-full|full-statement))/,
    );
  });

  // #108 fix 1: 대기 문구는 이동할 화면에 맞춘다 (/compare 문구는 그대로)
  it('선택기 대기 문구는 이동 경로별이다: statements 는 전체 재무제표, /compare 는 기존 비교 문구', () => {
    const raw = readFileSync(path.join(ROOT, 'src/components/compare/CompareSelector.tsx'), 'utf8');
    expect(raw).toMatch(
      /props\.target\.path === '\/compare\/statements'\s*\?\s*'전체 재무제표 화면을 불러오는 중…'\s*:\s*'비교 화면을 불러오는 중…'/,
    );
  });

  // #108 fix 1 (D1-a): 표가 없어 연도가 보이지 않는 화면은 옵션 폼에 연도를 싣지 않는다
  it('statements 페이지는 표(columns)가 있을 때만 표시 연도를 옵션 폼에 싣는다', () => {
    const code = read(path.join(ROOT, 'src/app/compare/statements/page.tsx'));
    expect(code).toMatch(
      /year:\s*view\.columns\.length\s*>\s*0\s*\?\s*view\.query\.year\s*:\s*null/,
    );
  });

  it('옵션 폼은 서버 컴포넌트다 (use client 없음)', () => {
    const raw = readFileSync(path.join(ROOT, 'src/components/compare/CompareOptions.tsx'), 'utf8');
    expect(raw).not.toMatch(/['"]use client['"]/);
  });

  it('실제 파일이 웹 경계 ESLint 규칙(no-restricted-imports 등)을 통과한다', async () => {
    const eslint = new ESLint({ cwd: ROOT });
    const results = await eslint.lintFiles(FILES.map((f) => path.relative(ROOT, f)));
    const problems = results.flatMap((r) =>
      r.messages.map((m) => `${rel(r.filePath)}:${m.line} ${m.ruleId}: ${m.message}`),
    );
    expect(problems).toEqual([]);
  });
});

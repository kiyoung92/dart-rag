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
    for (const name of ['compare-query', 'compare-metrics', 'compare-format']) {
      const code = read(path.join(ROOT, `src/lib/${name}.ts`));
      expect(code, name).not.toMatch(
        /from\s+['"](?:@\/server|@\/db|@\/core|\.\.\/server|server-only|node:|pg|drizzle-orm)/,
      );
      expect(code, name).not.toMatch(/\bprocess\.env\b/);
    }
  });

  it('엔진은 금액을 Number 로 변환하지 않는다 (2^53 초과 값, parseFloat/Number()/parseInt 금지)', () => {
    for (const name of ['compare-metrics', 'compare-format']) {
      const code = read(path.join(ROOT, `src/lib/${name}.ts`));
      expect(code, name).not.toMatch(/\bparseFloat\s*\(/);
      expect(code, name).not.toMatch(/\bparseInt\s*\(/);
      expect(code, name).not.toMatch(/(?<![\w.])Number\s*\(/);
      expect(code, name).not.toMatch(/\.toFixed\s*\(/);
      expect(code, name).not.toMatch(/Math\.(round|floor|ceil|trunc)\s*\(/);
    }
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

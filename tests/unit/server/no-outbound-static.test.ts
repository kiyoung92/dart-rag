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
      /from\s+['"][^'"]*(core\/opendart|opendart\/client|core\/summaries|core\/notifications|core\/ingestion|core\/documents|master\/sync|@anthropic-ai|openai|worker\/)[^'"]*['"]/;
    const offenders = serverSide.filter((f) => forbidden.test(stripComments(read(f)))).map(rel);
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
    expect(routes.length).toBe(10);
    for (const f of routes) {
      const code = stripComments(read(f));
      expect(code, rel(f)).toContain('runRoute');
      const isAuthRoute = f.includes(`${path.sep}auth${path.sep}`);
      if (!isAuthRoute) expect(code, rel(f)).toContain('requireAdmin(req)');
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

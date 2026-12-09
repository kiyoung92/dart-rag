// M6-21: README 의 "Admin API" 표 ⇄ src/app/api/**/route.ts 가 내보내는 HTTP 메서드 (양방향 일치)
// 라우트를 추가·삭제하면서 README 표를 갱신하지 않으면 실패한다 (문서 드리프트 방지).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '../../..');
const API_DIR = path.join(ROOT, 'src/app/api');
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

function listRouteFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return listRouteFiles(full);
    return name === 'route.ts' ? [full] : [];
  });
}

/** 경로 매개변수 이름은 달라도 같은 라우트다: [corpCode] / {corpCode} / {p} → {} */
const normalizePath = (p: string) => p.replace(/\[[^\]]+\]|\{[^}]+\}/g, '{}');

/** 파일 시스템 기준: "METHOD /api/..." 집합 */
function routesFromFiles(): Set<string> {
  const out = new Set<string>();
  for (const file of listRouteFiles(API_DIR)) {
    const rel = path.relative(path.join(ROOT, 'src/app'), path.dirname(file)).split(path.sep).join('/');
    const urlPath = normalizePath(`/${rel}`);
    const code = readFileSync(file, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    for (const m of METHODS) {
      if (new RegExp(`export\\s+(?:async\\s+)?function\\s+${m}\\b`).test(code)) {
        out.add(`${m} ${urlPath}`);
      }
    }
  }
  return out;
}

/** README 의 Admin API 표(### Admin API 제목 아래, 다음 제목 전까지) 첫 열에서 "METHOD /api/..." 를 뽑는다 */
function routesFromReadme(): { found: Set<string>; section: string } {
  const readme = readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const start = readme.search(/^###\s+Admin API\b.*$/m);
  if (start < 0) throw new Error('README.md 에 "### Admin API" 절이 없습니다');
  const rest = readme.slice(start);
  const next = rest.slice(3).search(/^#{1,3}\s/m);
  const section = next < 0 ? rest : rest.slice(0, next + 3);
  const found = new Set<string>();
  for (const line of section.split('\n')) {
    const cell = /^\|\s*`((?:GET|POST|PUT|PATCH|DELETE)\s+\/api\/[^`]*)`/.exec(line);
    if (!cell) continue;
    const [method, rawPath] = cell[1]!.split(/\s+/, 2) as [string, string];
    const urlPath = rawPath.replace(/\?.*$/, ''); // 쿼리스트링 제거
    found.add(`${method} ${normalizePath(urlPath)}`);
  }
  return { found, section };
}

describe('M6-21: README Admin API 표 ⇄ 라우트 파일', () => {
  const files = routesFromFiles();
  const { found: readme, section } = routesFromReadme();

  it('라우트 파일에서 메서드를 읽어 낸다 (스캔이 비어 있지 않음, M6 라우트 2개 포함)', () => {
    expect(files.size).toBeGreaterThanOrEqual(19);
    expect(files).toContain('POST /api/admin/poll/run-now');
    expect(files).toContain('POST /api/admin/system/clear-halt');
  });

  it('README 표에 있는 모든 항목이 실제 라우트로 존재한다 (삭제·오타된 라우트가 문서에 남지 않음)', () => {
    const extra = [...readme].filter((r) => !files.has(r)).sort();
    expect(extra, `README 에는 있으나 라우트 파일에 없는 항목: ${extra.join(', ')}`).toEqual([]);
  });

  it('모든 라우트 메서드가 README 표에 있다 (문서화되지 않은 라우트 없음)', () => {
    const missing = [...files].filter((r) => !readme.has(r)).sort();
    expect(missing, `라우트 파일에는 있으나 README 에 없는 항목: ${missing.join(', ')}`).toEqual([]);
  });

  it('README 표 머리글(Method & path | Success | Errors)이 유지된다 (표 형식이 깨지면 파싱이 조용히 비지 않도록)', () => {
    expect(section).toMatch(/\|\s*Method & path\s*\|\s*Success\s*\|\s*Errors\s*\|/);
  });
});

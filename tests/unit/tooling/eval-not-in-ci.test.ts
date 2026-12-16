// P2-M5 M5-6 (PD-46-6): Q&A 평가 스크립트(scripts/eval)는 로컬 전용이다 — 제품 코드·테스트 스크립트·CI 어디에도 연결되지 않는다
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import vitestConfig from '../../../vitest.config';

const ROOT = path.resolve(import.meta.dirname, '../../..');
const EVAL_DIR = path.join(ROOT, 'scripts', 'eval');

/** 디렉터리 아래의 파일을 모두 모은다 (node_modules·.next 제외) */
function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.next') continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

/** 소스에서 import·export from·동적 import·require 의 모듈 경로를 뽑는다 */
function moduleSpecifiers(source: string): string[] {
  const re = /(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)(['"])([^'"\n]+)\1/g;
  return [...source.matchAll(re)].map((m) => m[2] as string);
}

const isEvalTarget = (file: string, spec: string): boolean => {
  if (/(^|\/)scripts\/eval(\/|$)/.test(spec)) return true;
  if (spec.startsWith('.')) {
    const resolved = path.resolve(path.dirname(file), spec);
    return resolved === EVAL_DIR || resolved.startsWith(EVAL_DIR + path.sep);
  }
  return false;
};

describe('평가 스크립트는 CI·제품 경로에 연결되지 않는다 (M5-6)', () => {
  it('평가 스크립트 파일이 실제로 있다 (이 점검이 "없어서 통과"하지 않게)', () => {
    for (const f of [
      'qa-eval.ts',
      'eval-lib.ts',
      'eval-db.ts',
      'keyword-variants.ts',
      // P3-M4: 재무 골든 평가 (P3-24)
      'fin-golden.ts',
      'fin-golden-lib.ts',
      // P4-M3: 지분 골든 평가 (P4-24)
      'own-golden.ts',
      'own-golden-lib.ts',
    ]) {
      expect(existsSync(path.join(EVAL_DIR, f)), f).toBe(true);
    }
  });

  it('src/ 아래의 어떤 파일도 scripts/eval 을 import 하지 않는다', () => {
    const files = walk(path.join(ROOT, 'src')).filter((f) => /\.(ts|tsx|mts|js|mjs)$/.test(f));
    expect(files.length).toBeGreaterThan(50);
    const offenders: string[] = [];
    for (const f of files) {
      for (const spec of moduleSpecifiers(readFileSync(f, 'utf8'))) {
        if (isEvalTarget(f, spec)) offenders.push(`${path.relative(ROOT, f)} → ${spec}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('scripts/eval 에는 테스트 파일(*.test.ts·*.spec.ts)이 없다 (테스트 러너가 줍지 못하게)', () => {
    const stray = walk(EVAL_DIR).filter((f) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(f));
    expect(stray).toEqual([]);
  });

  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
    scripts: Record<string, string>;
  };

  it('test·test:integration·test:e2e 와 생애 주기 훅(pre·post)은 eval 을 부르지 않는다', () => {
    for (const name of ['test', 'test:integration', 'test:e2e']) {
      expect(pkg.scripts[name], name).toBeDefined();
      expect(pkg.scripts[name], name).not.toMatch(/eval/i);
    }
    const hooks = Object.entries(pkg.scripts).filter(
      ([k]) =>
        /^(pre|post)(test|install|prepare|build|lint|typecheck|format)/.test(k) || k === 'prepare',
    );
    for (const [k, v] of hooks) expect(v, k).not.toMatch(/eval/i);
  });

  it('eval 을 부르는 package 스크립트는 eval:qa, eval:fin(P3-M4), eval:own(P4-M3) 셋뿐이고 각자의 평가 진입점만 실행한다', () => {
    const callers = Object.entries(pkg.scripts)
      .filter(([, v]) => /scripts\/eval|eval:(qa|fin|own)/.test(v))
      .map(([k]) => k);
    expect(callers).toEqual(['eval:qa', 'eval:fin', 'eval:own']);
    expect(pkg.scripts['eval:qa']).toContain('scripts/eval/qa-eval.ts');
    expect(pkg.scripts['eval:fin']).toContain('scripts/eval/fin-golden.ts');
    expect(pkg.scripts['eval:own']).toContain('scripts/eval/own-golden.ts');
    // eval:fin·eval:own 은 다른 스크립트를 연쇄 호출하지 않는다
    expect(pkg.scripts['eval:fin']).not.toMatch(/&&|\|\||;|pnpm|npm run/);
    expect(pkg.scripts['eval:own']).not.toMatch(/&&|\|\||;|pnpm|npm run/);
  });

  it('vitest 프로젝트의 include 는 모두 tests/ 아래이고 scripts/ 를 덮지 않는다', () => {
    const projects = (vitestConfig as { test?: { projects?: unknown[] } }).test?.projects ?? [];
    expect(projects.length).toBeGreaterThan(0);
    for (const p of projects) {
      const include = (p as { test?: { include?: string[] } }).test?.include ?? [];
      expect(include.length).toBeGreaterThan(0);
      for (const glob of include) {
        expect(glob.startsWith('tests/'), glob).toBe(true);
        expect(glob).not.toMatch(/scripts|eval/);
      }
    }
  });

  it('playwright 설정은 tests/e2e 만 보고 평가 스크립트를 가리키지 않는다', () => {
    const text = readFileSync(path.join(ROOT, 'playwright.config.ts'), 'utf8');
    expect(text).toMatch(/testDir:\s*'tests\/e2e'/);
    expect(text).not.toMatch(/scripts\/eval|eval:(qa|fin|own)/);
  });

  it('CI 워크플로가 있다면 eval 을 부르지 않는다 (현재는 .github/workflows 가 없다)', () => {
    const dir = path.join(ROOT, '.github', 'workflows');
    if (!existsSync(dir)) return;
    for (const f of walk(dir)) {
      expect(readFileSync(f, 'utf8'), path.relative(ROOT, f)).not.toMatch(
        /eval:(qa|fin|own)|scripts\/eval/,
      );
    }
  });
});

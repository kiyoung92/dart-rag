// H17 (ADR-034): .githooks/pre-commit 의 내장 패턴 검사 — 일회용 git 저장소에서 스테이징 후 훅을 직접 실행한다.
// - gitleaks 가 PATH 에 있어도 내장 패턴 경로를 검증하도록 PATH 를 git/sed/grep 위치로만 제한한다.
// - 비밀처럼 보이는 문자열은 런타임에 조각을 이어 만든다 (이 파일 자체가 훅 검사에 걸리지 않도록).
// - 훅은 일치한 값을 출력하지 않는다 (파일 이름과 규칙 이름만).
import { execFileSync, spawnSync } from 'node:child_process';
import { accessSync, constants, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const HOOK = path.resolve(process.cwd(), '.githooks/pre-commit');
const gitBin = execFileSync('sh', ['-c', 'command -v git']).toString().trim();
const SAFE_PATH = ['/usr/bin', '/bin', path.dirname(gitBin)].join(':');
const ENV = {
  PATH: SAFE_PATH,
  HOME: os.tmpdir(),
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  NODE_ENV: 'test' as const, // ProcessEnv 타입이 요구한다 (훅과는 무관)
};

let repo: string;

const git = (...args: string[]) =>
  execFileSync('git', ['-C', repo, ...args], { env: ENV, stdio: ['ignore', 'pipe', 'pipe'] });

function write(rel: string, content: string) {
  const full = path.join(repo, rel);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content);
}

/** 파일을 쓰고 스테이징한 뒤 훅을 실행한다 */
function stageAndRun(files: Record<string, string>) {
  for (const [rel, content] of Object.entries(files)) {
    write(rel, content);
    git('add', '-f', '--', rel);
  }
  const res = spawnSync('sh', [HOOK], { cwd: repo, env: ENV, encoding: 'utf8' });
  return { status: res.status, out: `${res.stdout}${res.stderr}` };
}

beforeAll(() => {
  repo = mkdtempSync(path.join(os.tmpdir(), 'dart-api-hook-'));
});
afterAll(() => rmSync(repo, { recursive: true, force: true }));
beforeEach(() => {
  rmSync(path.join(repo, '.git'), { recursive: true, force: true });
  for (const entry of ['a', 'config', 'drizzle', 'src', 'x']) {
    rmSync(path.join(repo, entry), { recursive: true, force: true });
  }
  execFileSync('git', ['init', '-q', repo], { env: ENV });
  git('config', 'user.name', 'tester');
  git('config', 'user.email', 'tester@example.invalid');
});

// 런타임에 조립한 비밀 모양 문자열
const anthropicToken = () => ['sk', 'ant', 'api03'].join('-') + '-' + 'A1b2C3d4E5'.repeat(4);
const openaiToken = () => 'sk-' + 'proj-' + 'Zy9X8w7V6u'.repeat(4);
const slackHook = () =>
  ['https://hooks.slack.com/services', 'T0ABCDEF1', 'B0ABCDEF2', 'abcdEFGH1234ijklMNOP5678'].join(
    '/',
  );
const privateKeyHeader = () => ['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' ');
const scryptHash = () => ['scrypt', '131072', '8', '1', 'A'.repeat(22), 'B'.repeat(86)].join(':');

describe('pre-commit 훅: 파일 형태', () => {
  it('실행 권한이 있고 sh 구문 오류가 없다', () => {
    expect(() => accessSync(HOOK, constants.X_OK)).not.toThrow();
    expect(spawnSync('sh', ['-n', HOOK]).status).toBe(0);
  });
});

describe('pre-commit 훅: 내용 검사 (내장 패턴)', () => {
  it('비밀이 없는 평범한 파일은 통과한다', () => {
    const r = stageAndRun({ 'src/a.ts': 'export const answer = 42;\n', 'README.md': '# hi\n' });
    expect(r).toMatchObject({ status: 0 });
  });

  it.each([
    ['Anthropic API 키', () => `const k = '${anthropicToken()}';\n`],
    ['OpenAI API 키', () => `const k = '${openaiToken()}';\n`],
    ['Slack 웹훅 URL', () => `const u = '${slackHook()}';\n`],
    ['개인 키', () => `${privateKeyHeader()}\nMIIB...\n`],
    ['scrypt 비밀번호 해시', () => `ADMIN = "${scryptHash()}"\n`],
    ['비밀 env 값', () => `SESSION_SECRET=${'k'.repeat(40)}\n`],
    ['비밀 env 값', () => `OPENDART_API_KEY = ${'a'.repeat(40)}\n`],
  ])('%s 모양이 스테이징되면 거부하고 파일·규칙 이름만 출력한다', (rule, make) => {
    const content = make();
    const r = stageAndRun({ 'src/leak.ts': content });
    expect(r.status).toBe(1);
    expect(r.out).toContain('src/leak.ts');
    expect(r.out).toContain(rule);
    // 값은 출력하지 않는다
    for (const secret of content.split(/[\s'"=]+/).filter((t) => t.length >= 20)) {
      expect(r.out).not.toContain(secret);
    }
  });

  it('저장소의 가짜 값처럼 줄에 example 이 있으면 통과한다 (대소문자 무관)', () => {
    const r = stageAndRun({
      'src/fixture.ts': [
        `const a = 'sk-ant-example-key-${'x'.repeat(30)}';`,
        `const b = '${anthropicToken()}'; // EXAMPLE 값`,
        `SESSION_SECRET=example-session-secret-${'0'.repeat(30)}`,
      ].join('\n'),
    });
    expect(r).toMatchObject({ status: 0 });
  });

  it('값이 비어 있는 env 줄과 짧은 sk- 문자열은 통과한다', () => {
    const r = stageAndRun({ 'src/ok.ts': 'SESSION_SECRET=\nconst s = "sk-short";\n' });
    expect(r).toMatchObject({ status: 0 });
  });

  it('추가된 줄만 검사한다: 비밀이 있던 줄을 지우는 커밋은 통과한다', () => {
    write('src/old.ts', `const k = '${anthropicToken()}';\n`);
    git('add', '-f', '--', 'src/old.ts');
    git('commit', '-q', '--no-verify', '-m', 'seed');
    const r = stageAndRun({ 'src/old.ts': 'const k = process.env.KEY;\n' });
    expect(r).toMatchObject({ status: 0 });
  });

  it('여러 파일 중 하나만 문제여도 거부하고 문제 파일만 지목한다', () => {
    const r = stageAndRun({
      'src/clean.ts': 'export {};\n',
      'src/dirty.ts': `const k = '${anthropicToken()}';\n`,
    });
    expect(r.status).toBe(1);
    expect(r.out).toContain('src/dirty.ts');
    expect(r.out).not.toContain('src/clean.ts');
  });
});

describe('pre-commit 훅: 커밋하면 안 되는 파일 경로', () => {
  it.each([
    '.env',
    '.env.local',
    '.env.production',
    'config/.env',
    'dump.sql',
    'backup-before-0004.sql',
    'dump.sql.gz',
    'a/data.dump',
    'server.pem',
    'config/id.key',
  ])('%s → 거부', (file) => {
    const r = stageAndRun({ [file]: 'harmless content\n' });
    expect(r.status, file).toBe(1);
    expect(r.out).toContain(file);
  });

  it.each([
    '.env.example',
    'config/.env.example',
    'drizzle/0006_next.sql', // 하위 폴더의 마이그레이션 SQL 은 허용
    'docker/initdb/01-create-test-db.sql',
    'src/keyboard.ts',
    'docs/environment.md',
  ])('%s → 통과', (file) => {
    const r = stageAndRun({ [file]: 'harmless content\n' });
    expect(r, file).toMatchObject({ status: 0 });
  });
});

// #120: 로컬 Docker 배포 설정 정적 검사 (docker 없이 파일 내용만 본다)
// - 호스트 포트는 127.0.0.1 에만 바인딩, db 서비스는 개발 흐름과 같다(HEAD 와 동일), 비밀값은 이미지·빌드 컨텍스트에 없다
// - 런타임 스테이지는 비 root, worker 종료 유예는 SHUTDOWN_GRACE_MS(25초)보다 길다
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();
const read = (f: string) => readFileSync(path.join(root, f), 'utf8');
const compose = read('docker-compose.yml');
const dockerfile = read('Dockerfile');
const dockerignore = read('.dockerignore');

/** 주석을 뺀 줄 목록 */
const codeLines = (text: string) =>
  text
    .split('\n')
    .map((l) => l.replace(/(^|\s)#.*$/, '').trimEnd())
    .filter((l) => l.trim() !== '');

/** `services:` 아래 2칸 들여쓰기 서비스 블록을 이름별로 자른다 */
function serviceBlocks(text: string): Record<string, string> {
  const lines = codeLines(text);
  const start = lines.findIndex((l) => l === 'services:');
  expect(start).toBeGreaterThanOrEqual(0);
  const out: Record<string, string[]> = {};
  let current: string | null = null;
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) break; // 최상위 키(volumes: 등)에서 끝
    const m = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (m) {
      current = m[1]!;
      out[current] = [];
    } else if (current) out[current]!.push(line);
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.join('\n')]));
}

const services = serviceBlocks(compose);

describe('docker-compose.yml: 서비스 구성', () => {
  it('db, migrate, web, worker 네 서비스만 있다', () => {
    expect(Object.keys(services).sort()).toEqual(['db', 'migrate', 'web', 'worker']);
  });

  it('이미지 이름은 로컬 태그이고 DART_IMAGE_TAG 로 바꿀 수 있다 (기본 local)', () => {
    expect(services.web).toContain('image: dart-api-web:${DART_IMAGE_TAG:-local}');
    expect(services.worker).toContain('image: dart-api-worker:${DART_IMAGE_TAG:-local}');
    expect(services.migrate).toContain('image: dart-api-worker:${DART_IMAGE_TAG:-local}');
  });

  it('migrate 는 보호 모드로 실행하고 재시작하지 않는다', () => {
    expect(services.migrate).toMatch(/command:\s*\['node', 'dist\/migrate\.js', '--guard'\]/);
    expect(services.migrate).toMatch(/restart:\s*'no'/);
    expect(services.migrate).toMatch(/db:\s*\n\s+condition: service_healthy/);
  });

  it('web 과 worker 는 db 가 healthy 이고 migrate 가 성공해야 시작한다', () => {
    for (const name of ['web', 'worker'] as const) {
      expect(services[name], name).toMatch(/db:\s*\n\s+condition: service_healthy/);
      expect(services[name], name).toMatch(
        /migrate:\s*\n\s+condition: service_completed_successfully/,
      );
    }
  });

  it('web·worker 는 restart unless-stopped, init, no-new-privileges, cap_drop ALL 을 적용한다', () => {
    // x-app-hardening 앵커를 병합한다
    const hardening = /x-app-hardening: &app-hardening\n([\s\S]*?)\n\n/.exec(compose)?.[1] ?? '';
    expect(hardening).toContain('restart: unless-stopped');
    expect(hardening).toContain('init: true');
    expect(hardening).toContain('no-new-privileges:true');
    expect(hardening).toMatch(/cap_drop:\s*\n\s+- ALL/);
    expect(hardening).toContain('max-size: 10m');
    for (const name of ['web', 'worker'] as const) {
      expect(services[name], name).toContain('<<: *app-hardening');
    }
    // migrate 도 권한 상승·capability 를 막는다
    expect(services.migrate).toContain('no-new-privileges:true');
    expect(services.migrate).toMatch(/cap_drop:\s*\n\s+- ALL/);
  });

  it('worker 종료 유예는 워커 종료 대기(25초)보다 길다 (≥ 30초)', () => {
    const m = /stop_grace_period:\s*(\d+)s/.exec(services.worker!);
    expect(m).not.toBeNull();
    expect(Number(m![1])).toBeGreaterThanOrEqual(30);
  });

  it('web·worker 에 healthcheck 가 있고 web 은 /api/health, worker 는 생존 신호 파일을 본다', () => {
    expect(services.web).toContain('healthcheck:');
    expect(services.web).toContain('/api/health');
    expect(services.worker).toContain('healthcheck:');
    expect(services.worker).toContain('/tmp/dart-worker-heartbeat');
    expect(services.worker).toContain('WORKER_HEARTBEAT_FILE: /tmp/dart-worker-heartbeat');
  });

  it('web 은 컨테이너 안에서 0.0.0.0:3000 으로 연다', () => {
    expect(services.web).toContain('HOSTNAME: 0.0.0.0');
    expect(services.web).toContain(`PORT: '3000'`);
  });

  it('APP_BASE_URL 은 공유 앵커(x-app-env)에서 127.0.0.1 로 고정되고 web·worker·migrate 가 모두 병합한다', () => {
    const anchor = /x-app-env: &app-env[^\n]*\n([\s\S]*?)\n\n/.exec(compose)?.[1] ?? '';
    expect(codeLines(anchor).join('\n')).toContain(
      'APP_BASE_URL: http://127.0.0.1:${DART_WEB_PORT:-3000}',
    );
    for (const name of ['web', 'worker', 'migrate'] as const) {
      expect(services[name], name).toMatch(/environment:\s*\n\s+<<: \*app-env/);
      // 서비스별로 APP_BASE_URL 을 다르게 덮어쓰지 않는다
      expect(services[name], name).not.toContain('APP_BASE_URL');
    }
  });

  it('DATABASE_URL 은 컨테이너 네트워크의 db 서비스를 가리킨다 (호스트 포트가 아니다)', () => {
    expect(compose).toContain('DATABASE_URL: postgres://dart:dart@db:5432/dart_api');
  });

  it('env_file 은 필수이며 DART_ENV_FILE 로 바꿀 수 있고 기본은 .env 다', () => {
    expect(compose).toContain('path: ${DART_ENV_FILE:-.env}');
    expect(compose).toMatch(/x-app-env-file: &app-env-file\n\s+- path: .*\n\s+required: true/);
    for (const name of ['migrate', 'web', 'worker'] as const) {
      expect(services[name], name).toContain('env_file: *app-env-file');
    }
    expect(services.db).not.toContain('env_file');
  });
});

describe('docker-compose.yml: 포트는 127.0.0.1 에만 바인딩한다', () => {
  it('모든 ports 항목이 127.0.0.1: 로 시작한다', () => {
    const entries: string[] = [];
    for (const [name, block] of Object.entries(services)) {
      const m = /\n? {4}ports:\s*\n((?: {6}.*\n?)+)/.exec(`\n${block}\n`);
      if (!m) continue;
      for (const line of m[1]!.split('\n')) {
        const item = /^\s+-\s*['"]?([^'"]+)['"]?\s*$/.exec(line);
        if (item) entries.push(`${name}: ${item[1]}`);
      }
    }
    expect(entries.length).toBeGreaterThanOrEqual(2);
    for (const e of entries) expect(e, e).toMatch(/^[a-z]+: 127\.0\.0\.1:/);
  });

  it('web 은 127.0.0.1:${DART_WEB_PORT:-3000}:3000, db 는 127.0.0.1:${DART_DB_PORT:-54339}:5432', () => {
    expect(services.web).toContain(`- '127.0.0.1:\${DART_WEB_PORT:-3000}:3000'`);
    expect(services.db).toContain(`- '127.0.0.1:\${DART_DB_PORT:-54339}:5432'`);
  });

  it('migrate 와 worker 는 포트를 열지 않는다', () => {
    expect(services.migrate).not.toContain('ports:');
    expect(services.worker).not.toContain('ports:');
  });

  it('0.0.0.0 으로 호스트 포트를 여는 항목이 없다', () => {
    expect(compose).not.toMatch(/-\s*['"]?0\.0\.0\.0:\d/);
    expect(compose).not.toMatch(/-\s*['"]?\d+:\d+['"]?\s*$/m); // 호스트 주소 없는 "3000:3000" 금지
  });
});

describe('docker-compose.yml: db 서비스는 개발 흐름과 같다', () => {
  it('포트·볼륨·initdb·healthcheck·자격 증명이 개발 값 그대로다', () => {
    const db = services.db!;
    expect(db).toContain('image: pgvector/pgvector:pg17');
    expect(db).toContain('54339');
    expect(db).toContain('dart_api_pgdata:/var/lib/postgresql/data');
    expect(db).toContain('./docker/initdb:/docker-entrypoint-initdb.d:ro');
    expect(db).toContain('pg_isready -U dart -d dart_api');
    expect(db).toContain('POSTGRES_USER: dart');
    expect(db).toContain('POSTGRES_DB: dart_api');
    expect(compose).toMatch(/^volumes:\n {2}dart_api_pgdata:/m);
  });

  it('HEAD 의 db 블록과 한 글자도 다르지 않다 (컨테이너가 재생성되지 않는다)', () => {
    let head: string;
    try {
      head = execFileSync('git', ['show', 'HEAD:docker-compose.yml'], {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      return; // git 이력이 없는 환경(복사본)에서는 건너뛴다 — 위 검사들이 값은 이미 고정한다
    }
    const dbBlock = (text: string) => /^ {2}db:\n((?: {4}.*\n|\n)+)/m.exec(text)?.[1]?.trimEnd();
    expect(dbBlock(read('docker-compose.yml'))).toBeDefined();
    expect(dbBlock(read('docker-compose.yml'))).toBe(dbBlock(head));
  });
});

describe('비밀값이 이미지·빌드 컨텍스트에 들어가지 않는다', () => {
  const SECRET_NAMES =
    /(OPENDART_API_KEY|ANTHROPIC_API_KEY|OPENAI_API_KEY|SLACK_WEBHOOK_URL|SESSION_SECRET|ADMIN_PASSWORD_HASH|APP_ENCRYPTION_KEY|DATABASE_URL)/;

  it('Dockerfile 에 ARG 가 없고 비밀 변수 이름도 없다', () => {
    const code = codeLines(dockerfile).join('\n');
    expect(code).not.toMatch(/^\s*ARG\b/m);
    expect(code).not.toContain('--build-arg');
    expect(code).not.toMatch(SECRET_NAMES);
  });

  it('Dockerfile 이 .env 를 복사하지 않는다', () => {
    const code = codeLines(dockerfile).join('\n');
    expect(code).not.toMatch(/^\s*(COPY|ADD)\b.*\.env/m);
    expect(code).not.toMatch(/^\s*ENV\b.*(KEY|SECRET|PASSWORD|TOKEN|HASH)/im);
  });

  it('compose 의 build 에 args 가 없다', () => {
    expect(compose).not.toMatch(/^\s*args:/m);
    expect(compose).not.toContain('--build-arg');
  });

  it('compose 에 비밀값 리터럴(키·시크릿·해시)이 없다', () => {
    const code = codeLines(compose).join('\n');
    expect(code).not.toMatch(
      /^\s*(OPENDART_API_KEY|SESSION_SECRET|ADMIN_PASSWORD_HASH|APP_ENCRYPTION_KEY)\s*:/m,
    );
    expect(code).not.toMatch(/scrypt\$/);
  });

  it('.dockerignore 가 .env*, 키·덤프·VCS·테스트·문서를 제외한다', () => {
    const lines = new Set(codeLines(dockerignore).map((l) => l.trim()));
    for (const must of [
      '.env',
      '.env*',
      '**/.env*',
      '*.pem',
      '**/*.pem',
      '*.key',
      '**/*.key',
      '.claude',
      '**/.claude',
      '.git',
      '.github',
      '.githooks',
      '*.dump',
      '**/*.dump',
      'backup-*.sql',
      '**/backup-*.sql',
      '/*.sql',
      '/*.sql.gz',
      '**/*.sql.gz',
      'node_modules',
      '.next',
      'dist',
      'tests',
      'docs',
      'spikes-output',
      'test-results',
      'playwright-report',
    ]) {
      expect(lines.has(must), `.dockerignore 에 ${must} 가 있어야 한다`).toBe(true);
    }
  });

  it('.dockerignore 의 비밀값 패턴마다 하위 디렉터리용 **/ 짝이 있다 (Docker 패턴은 루트 기준)', () => {
    const lines = new Set(codeLines(dockerignore).map((l) => l.trim()));
    for (const base of ['.env*', '*.pem', '*.key', '.claude', '*.dump', 'backup-*.sql']) {
      expect(lines.has(base), base).toBe(true);
      expect(lines.has(`**/${base}`), `**/${base}`).toBe(true);
    }
    expect(lines.has('**/*.sql.gz')).toBe(true);
  });

  it('.env.example 은 .dockerignore 의 .env* 로 가려져도 이미지에는 필요 없다 (COPY 하지 않는다)', () => {
    expect(codeLines(dockerfile).join('\n')).not.toContain('.env.example');
  });
});

describe('Dockerfile: 베이스 이미지 고정', () => {
  const fromLines = codeLines(dockerfile).filter((l) => /^FROM\b/.test(l));

  it('모든 FROM 이 node:24-bookworm-slim 의 sha256 다이제스트로 고정되어 있다', () => {
    expect(fromLines.length).toBeGreaterThanOrEqual(3);
    for (const l of fromLines.filter((l) => l.startsWith('FROM node:'))) {
      expect(l).toMatch(/^FROM node:24-bookworm-slim@sha256:[0-9a-f]{64} AS (base|web|worker)$/);
    }
  });

  it('node 베이스를 쓰는 모든 스테이지가 같은 다이제스트를 쓴다', () => {
    const digests = new Set(
      fromLines
        .filter((l) => l.startsWith('FROM node:'))
        .map((l) => /@(sha256:[0-9a-f]{64})/.exec(l)?.[1]),
    );
    expect(digests.size).toBe(1);
    expect([...digests][0]).toBeDefined();
  });

  it('나머지 FROM 은 앞선 스테이지 이름만 참조한다 (고정되지 않은 외부 이미지가 없다)', () => {
    const stages = new Set<string>();
    for (const l of fromLines) {
      const m = /^FROM (\S+)(?: AS (\S+))?$/.exec(l);
      expect(m, l).not.toBeNull();
      if (!m![1]!.startsWith('node:')) expect(stages.has(m![1]!), l).toBe(true);
      if (m![2]) stages.add(m![2]);
    }
  });

  it('pnpm 은 corepack 하나로만 설치한다 (npm install -g 대체 경로 없음)', () => {
    const code = codeLines(dockerfile).join('\n');
    expect(code).toContain('corepack enable');
    expect(code).toContain('corepack prepare');
    expect(code).not.toMatch(/npm install -g/);
    expect(code).not.toMatch(/npm i -g/);
  });
});

describe('docker compose config: 변수 해석 (docker 데몬 없이 설정만 해석)', () => {
  const hasCompose = (() => {
    const r = spawnSync('docker', ['compose', 'version'], { encoding: 'utf8' });
    return r.status === 0;
  })();

  /** 셸에 DART_* 가 있어도 보간 결과가 흔들리지 않게 뺀다 (HOME 은 compose CLI 플러그인 탐색에 필요해 유지) */
  const cleanEnv = (): NodeJS.ProcessEnv => ({
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('DART_'))),
    NODE_ENV: 'test',
  });

  /** 합성 보간 파일·합성 env_file 로 compose 설정을 해석한다 (실제 .env 는 읽지 않는다) */
  function resolve(interp: string[]): Record<string, unknown> {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'dart-compose-cfg-'));
    try {
      const envFile = path.join(dir, 'service.env');
      const interpFile = path.join(dir, 'interp.env');
      writeFileSync(envFile, '');
      writeFileSync(interpFile, [`DART_ENV_FILE=${envFile}`, ...interp].join('\n') + '\n');
      const r = spawnSync(
        'docker',
        [
          'compose',
          '-p',
          'dart-api-cfgtest',
          '--project-directory',
          root,
          '-f',
          path.join(root, 'docker-compose.yml'),
          '--env-file',
          interpFile,
          'config',
          '--format',
          'json',
        ],
        { encoding: 'utf8', env: cleanEnv() },
      );
      expect(r.status, r.stderr).toBe(0);
      return JSON.parse(r.stdout) as Record<string, unknown>;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  type Svc = { image?: string; environment?: Record<string, string> };
  const svcs = (cfg: Record<string, unknown>) => cfg.services as Record<string, Svc>;

  it.skipIf(!hasCompose)(
    'web·worker·migrate 가 같은 APP_BASE_URL(127.0.0.1:<DART_WEB_PORT>)을 받는다',
    () => {
      const s = svcs(resolve(['DART_WEB_PORT=3456']));
      for (const name of ['web', 'worker', 'migrate']) {
        expect(s[name]!.environment!.APP_BASE_URL, name).toBe('http://127.0.0.1:3456');
      }
    },
  );

  it.skipIf(!hasCompose)('DART_WEB_PORT 가 없으면 세 서비스 모두 기본 3000 이다', () => {
    const s = svcs(resolve([]));
    for (const name of ['web', 'worker', 'migrate']) {
      expect(s[name]!.environment!.APP_BASE_URL, name).toBe('http://127.0.0.1:3000');
    }
  });

  it.skipIf(!hasCompose)('이미지 태그는 기본 local, DART_IMAGE_TAG 로 바뀐다', () => {
    const dflt = svcs(resolve([]));
    expect(dflt.web!.image).toBe('dart-api-web:local');
    expect(dflt.worker!.image).toBe('dart-api-worker:local');
    expect(dflt.migrate!.image).toBe('dart-api-worker:local');
    const tagged = svcs(resolve(['DART_IMAGE_TAG=smoke-1']));
    expect(tagged.web!.image).toBe('dart-api-web:smoke-1');
    expect(tagged.worker!.image).toBe('dart-api-worker:smoke-1');
    expect(tagged.migrate!.image).toBe('dart-api-worker:smoke-1');
  });
});

describe('Dockerfile: 런타임 스테이지', () => {
  /** FROM … AS <name> 이후 다음 FROM 전까지 */
  function stage(name: string): string {
    const re = new RegExp(`^FROM .* AS ${name}\\n([\\s\\S]*?)(?=^FROM |(?![\\s\\S]))`, 'm');
    const m = re.exec(dockerfile);
    expect(m, `스테이지 ${name}`).not.toBeNull();
    return codeLines(m![1]!).join('\n');
  }

  it('web·worker 스테이지는 USER node (비 root) 이고 USER 뒤에 root 로 돌아가지 않는다', () => {
    for (const name of ['web', 'worker']) {
      const body = stage(name);
      expect(body, name).toMatch(/^USER node$/m);
      const users = [...body.matchAll(/^USER (\S+)$/gm)].map((m) => m[1]);
      expect(users.at(-1), name).toBe('node');
    }
  });

  it('런타임 스테이지는 실행 명령(CMD)을 갖고 web 은 3000 포트를 안내한다', () => {
    expect(stage('web')).toContain('CMD ["node", "server.js"]');
    expect(stage('web')).toContain('EXPOSE 3000');
    expect(stage('worker')).toContain('CMD ["node", "dist/worker.js"]');
  });

  it('web 스테이지는 HOSTNAME=0.0.0.0, NODE_ENV=production 이다 (Docker 기본 HOSTNAME 무력화)', () => {
    const body = stage('web');
    expect(body).toContain('HOSTNAME=0.0.0.0');
    expect(body).toContain('NODE_ENV=production');
  });

  it('standalone 은 빌드 스테이지에서만 켠다 (DART_NEXT_STANDALONE=1)', () => {
    expect(stage('build')).toContain('DART_NEXT_STANDALONE=1');
    expect(stage('web')).not.toContain('DART_NEXT_STANDALONE');
  });

  it('잠긴 의존성으로 설치한다 (--frozen-lockfile)', () => {
    const installs = codeLines(dockerfile).filter((l) => /pnpm install/.test(l));
    expect(installs.length).toBeGreaterThanOrEqual(2);
    for (const l of installs) expect(l).toContain('--frozen-lockfile');
  });

  it('worker 이미지에 drizzle 마이그레이션과 dist 번들(worker·migrate·hash-password)이 있다', () => {
    const body = stage('worker');
    expect(body).toContain('COPY drizzle ./drizzle');
    expect(body).toMatch(/COPY --from=build \/app\/dist \.\/dist/);
    const tsup = read('tsup.config.ts');
    for (const entry of ['worker', 'migrate', "'hash-password'"]) expect(tsup).toContain(entry);
  });
});

describe('next.config.ts: standalone 은 환경 변수로만 켠다', () => {
  it('DART_NEXT_STANDALONE === "1" 일 때만 standalone', () => {
    expect(read('next.config.ts')).toMatch(
      /output:\s*process\.env\.DART_NEXT_STANDALONE === '1' \? 'standalone' : undefined/,
    );
  });

  it('개발·E2E 스크립트는 DART_NEXT_STANDALONE 을 설정하지 않는다', () => {
    const pkg = read('package.json');
    expect(pkg).not.toContain('DART_NEXT_STANDALONE');
    expect(read('playwright.config.ts')).not.toContain('DART_NEXT_STANDALONE');
  });
});

describe('스모크 테스트 진입점', () => {
  it('package.json 의 test:docker 가 tests/docker/smoke.sh 를 실행하고 pnpm test 에 들어가지 않는다', () => {
    const pkg = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
    expect(pkg.scripts['test:docker']).toBe('bash tests/docker/smoke.sh');
    expect(pkg.scripts.test).toBe('vitest run --project unit');
  });
});

// P2-M5 Q&A 평가 — 일회용 평가 DB 와 캐시 (로컬 docker Postgres 전용).
// - evalDbUrls(): DATABASE_URL 이 localhost·127.0.0.1:54339 일 때만 호스트·포트·자격 증명을 빌려 DB 이름만
//   dart_api_eval(평가)·postgres(관리)로 바꾼다. 다른 호스트·포트·DB 이름은 거부한다 (dart_api·dart_api_test 금지).
//   쿼리 매개변수는 sslmode·application_name 만 받는다 (host·port·dbname 등으로 접속 대상을 덮어쓰지 못하게)
//   접속 문자열과 비밀번호는 registerSecret 으로 마스킹 대상에 넣는다 (출력은 maskString 을 거친 값만)
// - 평가 DB 생성·삭제(WITH (FORCE))·마이그레이션, 회사·관심 회사 시드
// - 캐시: docker compose exec -T db pg_dump -Fc / pg_restore --no-owner (컨테이너 안 로컬 trust 접속, README 와 같은 방식).
//   디렉터리 0700, 파일 0600. 덤프에는 공개 공시 원문이 들어 있으므로 저장소 밖(EVAL_CACHE_DIR)에 둔다
// URL 로직(evalDbUrls·cacheFileName)은 접속하지 않는 순수 함수라 단위 테스트할 수 있다.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { sql } from 'drizzle-orm';
import type { Db } from '../../src/db/client';
import { registerSecret } from '../../src/core/shared/logger';
import { EVAL_CORP_CODE, EvalGuardError } from './eval-lib';

/** 평가 DB 이름 (고정) */
export const EVAL_DB_NAME = 'dart_api_eval';
/** 관리 접속 DB 이름 */
export const ADMIN_DB_NAME = 'postgres';
/** 로컬 docker Postgres 포트 */
export const EVAL_DB_PORT = '54339';
/** DATABASE_URL 에 허용하는 쿼리 매개변수 (접속 대상·세션 설정을 바꾸지 않는 것만) */
const EVAL_ALLOWED_URL_PARAMS: ReadonlySet<string> = new Set(['sslmode', 'application_name']);
/** 절대 건드리지 않는 DB 이름 */
const FORBIDDEN_DB_NAMES = new Set(['dart_api', 'dart_api_test']);

export interface EvalDbUrls {
  /** 관리 접속 (/postgres) */
  admin: string;
  /** 평가 DB 접속 (/dart_api_eval) */
  eval: string;
  /** 접속 사용자 (pg_dump -U 용) */
  user: string;
}

/**
 * DATABASE_URL 에서 평가 DB 접속 문자열을 만든다. 로컬(localhost·127.0.0.1):54339 가 아니면 던진다.
 * register 가 참이면 접속 문자열·비밀번호를 마스킹 대상으로 등록한다 (단위 테스트는 false 로 부른다)
 */
export function evalDbUrls(raw: string | undefined, register = true): EvalDbUrls {
  const value = raw?.trim();
  if (!value) throw new EvalGuardError('DATABASE_URL 이 설정되지 않았습니다.');
  if (register) registerSecret(value);
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    throw new EvalGuardError('DATABASE_URL 형식이 올바르지 않습니다.');
  }
  if (u.protocol !== 'postgres:' && u.protocol !== 'postgresql:') {
    throw new EvalGuardError('DATABASE_URL 은 postgres:// 접속 문자열이어야 합니다.');
  }
  if (!['localhost', '127.0.0.1'].includes(u.hostname) || u.port !== EVAL_DB_PORT) {
    throw new EvalGuardError(
      `평가는 로컬 docker Postgres(localhost:${EVAL_DB_PORT})에서만 실행합니다.`,
    );
  }
  // 쿼리 매개변수는 허용 목록만 받는다. pg-connection-string 은 host·port·hostaddr·dbname·user·options 같은
  // 쿼리 매개변수로 URL 의 호스트·포트·DB 이름을 덮어쓰거나 세션 설정을 바꿀 수 있기 때문이다
  for (const key of u.searchParams.keys()) {
    if (!EVAL_ALLOWED_URL_PARAMS.has(key)) {
      throw new EvalGuardError(
        `DATABASE_URL 에는 ${[...EVAL_ALLOWED_URL_PARAMS].join('·')} 외의 쿼리 매개변수를 쓸 수 없습니다.`,
      );
    }
  }
  if (register && u.password) registerSecret(decodeURIComponent(u.password));
  const user = decodeURIComponent(u.username);
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(user)) {
    throw new EvalGuardError('DATABASE_URL 사용자 이름 형식이 올바르지 않습니다.');
  }
  const admin = new URL(u);
  admin.pathname = `/${ADMIN_DB_NAME}`;
  const evalUrl = new URL(u);
  evalUrl.pathname = `/${EVAL_DB_NAME}`;
  // 이름 바꾸기 결과를 다시 확인한다 (경로 조작·이상 입력 방어)
  const evalName = decodeURIComponent(evalUrl.pathname.slice(1));
  if (evalName !== EVAL_DB_NAME || FORBIDDEN_DB_NAMES.has(evalName)) {
    throw new EvalGuardError('평가 DB 이름이 dart_api_eval 이 아닙니다.');
  }
  return { admin: admin.toString(), eval: evalUrl.toString(), user };
}

/** 관리 접속으로 SQL 1개 실행 (DB 생성·삭제용) */
async function adminQuery(adminUrl: string, text: string): Promise<pg.QueryResult> {
  const client = new pg.Client({ connectionString: adminUrl, application_name: 'dart-api-eval' });
  await client.connect();
  try {
    return await client.query(text);
  } finally {
    await client.end();
  }
}

export async function evalDbExists(urls: EvalDbUrls): Promise<boolean> {
  const client = new pg.Client({
    connectionString: urls.admin,
    application_name: 'dart-api-eval',
  });
  await client.connect();
  try {
    const res = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [EVAL_DB_NAME]);
    return (res.rowCount ?? 0) > 0;
  } finally {
    await client.end();
  }
}

/** 평가 DB 삭제 (접속 강제 종료). 이름은 상수라 식별자 삽입 위험이 없다 */
export async function dropEvalDb(urls: EvalDbUrls): Promise<void> {
  await adminQuery(urls.admin, `DROP DATABASE IF EXISTS ${EVAL_DB_NAME} WITH (FORCE)`);
}

/** 평가 DB 생성 (이미 있으면 오류) */
export async function createEvalDb(urls: EvalDbUrls): Promise<void> {
  await adminQuery(urls.admin, `CREATE DATABASE ${EVAL_DB_NAME}`);
}

/** 회사 1곳과 활성 관심 회사(어제부터) 시드. 탐색은 활성 구성원만 실행한다 (discover.ts) */
export async function seedEvalCorp(db: Db, now: Date): Promise<void> {
  const from = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  await db.execute(sql`
    INSERT INTO corp (corp_code, corp_name) VALUES (${EVAL_CORP_CODE}, '삼성전자')
    ON CONFLICT (corp_code) DO NOTHING
  `);
  await db.execute(sql`
    INSERT INTO workspace_member (corp_code, effective_from, created_by)
    SELECT ${EVAL_CORP_CODE}, ${from}, 'eval'
    WHERE NOT EXISTS (
      SELECT 1 FROM workspace_member WHERE corp_code = ${EVAL_CORP_CODE} AND effective_to IS NULL
    )
  `);
}

// ---------------------------------------------------------------------------
// 캐시 (pg_dump / pg_restore)
// ---------------------------------------------------------------------------

/** 캐시 디렉터리: EVAL_CACHE_DIR, 없으면 $HOME/dart-api-eval */
export function cacheDir(env: NodeJS.ProcessEnv = process.env): string {
  const dir = env.EVAL_CACHE_DIR?.trim();
  return dir ? path.resolve(dir) : path.join(os.homedir(), 'dart-api-eval');
}

/** 출력용: 홈 디렉터리를 $HOME 으로 바꾼다 (로컬 절대 경로를 남기지 않는다) */
export function displayPath(p: string): string {
  const home = os.homedir();
  return p === home || p.startsWith(home + path.sep) ? `$HOME${p.slice(home.length)}` : p;
}

/** 캐시 키: rcept + CHUNKER_VERSION + 임베딩 모델 + 최신 마이그레이션 번호 */
export function cacheFileName(input: {
  rceptNo: string;
  chunkerVersion: number;
  embedModel: string;
  migrationTag: string;
}): string {
  const model = input.embedModel.replace(/[^A-Za-z0-9._-]/g, '_');
  const m = /^(\d{4})/.exec(input.migrationTag)?.[1];
  if (!m) throw new Error('마이그레이션 태그 형식이 올바르지 않습니다.');
  if (!/^\d{14}$/.test(input.rceptNo)) throw new Error('rcept_no 형식이 올바르지 않습니다.');
  return `${EVAL_DB_NAME}-${input.rceptNo}-c${input.chunkerVersion}-${model}-m${m}.dump`;
}

/** drizzle/meta/_journal.json 의 마지막 마이그레이션 태그 (예: 0009_p2_qa) */
export function latestMigrationTag(repoRoot: string = process.cwd()): string {
  const journal = JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'drizzle', 'meta', '_journal.json'), 'utf8'),
  ) as { entries: Array<{ idx: number; tag: string }> };
  const last = [...journal.entries].sort((a, b) => a.idx - b.idx).at(-1);
  if (!last) throw new Error('마이그레이션 기록이 비어 있습니다.');
  return last.tag;
}

function ensureCacheDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
}

function assertComposeRoot(): void {
  if (!fs.existsSync(path.join(process.cwd(), 'docker-compose.yml'))) {
    throw new Error('저장소 루트(docker-compose.yml 위치)에서 실행해야 합니다.');
  }
}

/** pg_dump -Fc 로 평가 DB 를 캐시 파일에 쓴다 (0600). 실패하면 덜 쓴 파일을 지운다 */
export function dumpCache(urls: EvalDbUrls, file: string): void {
  assertComposeRoot();
  ensureCacheDir(path.dirname(file));
  const tmp = `${file}.partial`;
  const fd = fs.openSync(tmp, 'w', 0o600);
  try {
    execFileSync(
      'docker',
      ['compose', 'exec', '-T', 'db', 'pg_dump', '-U', urls.user, '-Fc', EVAL_DB_NAME],
      { stdio: ['ignore', fd, 'inherit'] },
    );
  } catch (err) {
    fs.closeSync(fd);
    fs.rmSync(tmp, { force: true });
    throw err;
  }
  fs.closeSync(fd);
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}

/** 캐시 파일을 평가 DB 에 pg_restore --no-owner 로 되살린다 (DB 는 비어 있어야 한다) */
export function restoreCache(urls: EvalDbUrls, file: string): void {
  assertComposeRoot();
  const fd = fs.openSync(file, 'r');
  try {
    execFileSync(
      'docker',
      [
        'compose',
        'exec',
        '-T',
        'db',
        'pg_restore',
        '--no-owner',
        '--exit-on-error',
        '-U',
        urls.user,
        '-d',
        EVAL_DB_NAME,
      ],
      { stdio: [fd, 'inherit', 'inherit'] },
    );
  } finally {
    fs.closeSync(fd);
  }
}

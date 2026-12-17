// #120: 보호 모드 마이그레이션 — 빈 DB 면 전부 적용, 최신이면 그대로, 데이터가 있는 DB 에 미적용분이 있으면 적용하지 않고 거부.
// 공용 테스트 DB 는 건드리지 않는다. 일회용 DB(dart_api_guard_test)를 만들고 마지막에 지운다. 개발 DB 는 쓰지 않는다.
// 미적용 마이그레이션은 임시 폴더에 저널 항목(9999_guard_future)을 하나 더 붙여 만든다 (실제 drizzle/ 는 수정하지 않는다).
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createPool } from '@/db/client';
import {
  listPendingMigrations,
  MIGRATIONS_FOLDER,
  pendingFromJournal,
  pingDatabase,
  readMigrationJournal,
  runMigrations,
} from '@/db/migrate';
import { assertTestDatabase, getTestDatabaseUrl } from '../../support/db';

const THROWAWAY_DB = 'dart_api_guard_test';
const FUTURE_TAG = '9999_guard_future';
const FUTURE_TABLE = 'guard_future_marker';

const baseUrl = new URL(getTestDatabaseUrl());
const adminUrl = new URL(baseUrl);
adminUrl.pathname = '/postgres';
const throwawayUrl = new URL(baseUrl);
throwawayUrl.pathname = `/${THROWAWAY_DB}`;
const URL_STR = throwawayUrl.toString();

const TOTAL = readMigrationJournal(MIGRATIONS_FOLDER).length;

let admin: pg.Pool;
let pool: pg.Pool | undefined;
let futureFolder: string;

/** 실제 마이그레이션 폴더 + 미래 항목 1개 (when 은 마지막 항목보다 크다) */
async function buildFutureFolder(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dart-api-guard-'));
  await cp(MIGRATIONS_FOLDER, dir, { recursive: true });
  const journalPath = path.join(dir, 'meta', '_journal.json');
  const journal = JSON.parse(await readFile(journalPath, 'utf8')) as {
    entries: Array<Record<string, unknown>>;
  };
  const last = journal.entries.at(-1)!;
  journal.entries.push({
    idx: journal.entries.length,
    version: last.version,
    when: (last.when as number) + 60_000,
    tag: FUTURE_TAG,
    breakpoints: true,
  });
  await writeFile(journalPath, JSON.stringify(journal, null, 2));
  await writeFile(path.join(dir, `${FUTURE_TAG}.sql`), `CREATE TABLE ${FUTURE_TABLE} (id int);\n`);
  return dir;
}

async function recreateDb() {
  await pool?.end().catch(() => undefined);
  pool = undefined;
  await admin.query(`DROP DATABASE IF EXISTS ${THROWAWAY_DB} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${THROWAWAY_DB}`);
  pool = createPool(URL_STR, { max: 2, applicationName: 'dart-api-guard-test' });
}

const q = async <T = Record<string, unknown>>(text: string) =>
  (await pool!.query(text)).rows as T[];
const migrationRows = async () =>
  Number((await q<{ n: string }>(`SELECT count(*) AS n FROM drizzle.__drizzle_migrations`))[0]!.n);
const hasTable = async (name: string) =>
  (await q(`SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = '${name}'`))
    .length === 1;

beforeAll(async () => {
  assertTestDatabase(baseUrl.toString());
  assertTestDatabase(URL_STR);
  admin = createPool(adminUrl.toString(), { max: 1, applicationName: 'dart-api-guard-admin' });
  futureFolder = await buildFutureFolder();
});
afterAll(async () => {
  await pool?.end().catch(() => undefined);
  await admin.query(`DROP DATABASE IF EXISTS ${THROWAWAY_DB} WITH (FORCE)`);
  await admin.end();
  await rm(futureFolder, { recursive: true, force: true });
});
beforeEach(recreateDb);

describe('listPendingMigrations (읽기 전용)', () => {
  it('빈 DB(기록 테이블 없음): fresh=true, 저널 전체가 미적용이고 DB 는 그대로다', async () => {
    const r = await listPendingMigrations(URL_STR);
    expect(r.fresh).toBe(true);
    expect(r.pending).toEqual(readMigrationJournal().map((e) => e.tag));
    // 읽기만 했으므로 drizzle 스키마도 만들지 않는다
    expect(await q(`SELECT 1 FROM pg_namespace WHERE nspname = 'drizzle'`)).toHaveLength(0);
  });

  it('기록 테이블이 있고 행이 0개여도 public 테이블이 남아 있으면 fresh 가 아니다 (DB-3)', async () => {
    await runMigrations(URL_STR);
    await pool!.query(`TRUNCATE drizzle.__drizzle_migrations`);
    const r = await listPendingMigrations(URL_STR);
    expect(r.fresh).toBe(false);
    expect(r.pending).toHaveLength(TOTAL);
  });

  it('기록 테이블은 있으나 행이 0개이고 public 테이블도 없으면 fresh', async () => {
    await pool!.query(`CREATE SCHEMA drizzle`);
    await pool!.query(
      `CREATE TABLE drizzle.__drizzle_migrations (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint)`,
    );
    const r = await listPendingMigrations(URL_STR);
    expect(r.fresh).toBe(true);
    expect(r.pending).toHaveLength(TOTAL);
  });

  it('적용 기록 없이 public 테이블만 있으면 fresh=false (전체가 미적용)', async () => {
    await pool!.query(`CREATE TABLE public.guard_orphan (id int)`);
    const r = await listPendingMigrations(URL_STR);
    expect(r.fresh).toBe(false);
    expect(r.pending).toEqual(readMigrationJournal().map((e) => e.tag));
  });

  it('모두 적용된 DB: fresh=false, pending 없음', async () => {
    await runMigrations(URL_STR);
    expect(await listPendingMigrations(URL_STR)).toEqual({ fresh: false, pending: [] });
  });

  it('미래 항목이 있는 폴더: 그 항목만 미적용이고 DB 를 바꾸지 않는다', async () => {
    await runMigrations(URL_STR);
    const before = await migrationRows();
    expect(await listPendingMigrations(URL_STR, futureFolder)).toEqual({
      fresh: false,
      pending: [FUTURE_TAG],
    });
    expect(await migrationRows()).toBe(before);
    expect(await hasTable(FUTURE_TABLE)).toBe(false);
  });

  it('일부만 적용된 DB(마지막 기록 삭제): 실제 저널과 같은 규칙으로 마지막 항목이 미적용', async () => {
    await runMigrations(URL_STR);
    await pool!.query(
      `DELETE FROM drizzle.__drizzle_migrations WHERE created_at = (SELECT max(created_at) FROM drizzle.__drizzle_migrations)`,
    );
    const journal = readMigrationJournal();
    const r = await listPendingMigrations(URL_STR);
    expect(r.pending).toEqual([journal.at(-1)!.tag]);
    // 순수 계산 결과와 일치한다
    const last = Number(
      (
        await q<{ m: string }>(
          `SELECT max(created_at)::text AS m FROM drizzle.__drizzle_migrations`,
        )
      )[0]!.m,
    );
    expect(r.pending).toEqual(pendingFromJournal(journal, last));
  });
});

describe('runMigrations (guard)', () => {
  it('빈 DB: 전부 적용하고 fresh-applied', async () => {
    const r = await runMigrations(URL_STR, MIGRATIONS_FOLDER, { guard: true });
    expect(r.status).toBe('fresh-applied');
    expect(r.pending).toHaveLength(TOTAL);
    expect(await migrationRows()).toBe(TOTAL);
    expect(await hasTable('jobs')).toBe(true);
  });

  it('최신 DB: up-to-date, 아무것도 바꾸지 않는다', async () => {
    await runMigrations(URL_STR, MIGRATIONS_FOLDER, { guard: true });
    const r = await runMigrations(URL_STR, MIGRATIONS_FOLDER, { guard: true });
    expect(r).toEqual({ status: 'up-to-date', pending: [] });
    expect(await migrationRows()).toBe(TOTAL);
  });

  it('데이터가 있는 DB 에 미적용분이 있으면 거부하고 DB 를 전혀 바꾸지 않는다', async () => {
    await runMigrations(URL_STR);
    const r = await runMigrations(URL_STR, futureFolder, { guard: true });
    expect(r).toEqual({ status: 'refused', pending: [FUTURE_TAG] });
    expect(await migrationRows()).toBe(TOTAL);
    expect(await hasTable(FUTURE_TABLE)).toBe(false);
  });

  it('거부는 반복해도 같다 (멱등)', async () => {
    await runMigrations(URL_STR);
    for (let i = 0; i < 2; i++) {
      expect((await runMigrations(URL_STR, futureFolder, { guard: true })).status).toBe('refused');
    }
    expect(await migrationRows()).toBe(TOTAL);
  });

  it('빈 DB 는 미래 항목이 포함돼도 보호 모드에서 전부 적용한다', async () => {
    const r = await runMigrations(URL_STR, futureFolder, { guard: true });
    expect(r.status).toBe('fresh-applied');
    expect(r.pending).toHaveLength(TOTAL + 1);
    expect(await hasTable(FUTURE_TABLE)).toBe(true);
  });
});

describe('runMigrations (guard): public 테이블이 있으나 적용 기록이 없는 DB (DB-3)', () => {
  it('기록만 비운(TRUNCATE) DB 는 보호 모드에서 거부하고 아무것도 바꾸지 않는다', async () => {
    await runMigrations(URL_STR);
    await pool!.query(`TRUNCATE drizzle.__drizzle_migrations`);
    const r = await runMigrations(URL_STR, MIGRATIONS_FOLDER, { guard: true });
    expect(r).toEqual({ status: 'refused', pending: readMigrationJournal().map((e) => e.tag) });
    expect(await migrationRows()).toBe(0);
    expect(await hasTable('jobs')).toBe(true);
  });

  it('빈 DB 에 public 테이블 하나만 있어도 보호 모드는 거부한다 (apply-all 을 시도하지 않는다)', async () => {
    await pool!.query(`CREATE TABLE public.guard_orphan (id int)`);
    const r = await runMigrations(URL_STR, MIGRATIONS_FOLDER, { guard: true });
    expect(r.status).toBe('refused');
    expect(r.pending).toHaveLength(TOTAL);
    expect(await hasTable('jobs')).toBe(false);
    expect(await q(`SELECT 1 FROM pg_namespace WHERE nspname = 'drizzle'`)).toHaveLength(0);
  });
});

describe('runMigrations (guard): DB 가 이미지 저널보다 앞서 있음 (DB-1)', () => {
  /** 저널의 마지막 when 보다 나중의 적용 기록을 하나 넣는다 */
  async function insertAheadRow(): Promise<void> {
    const lastWhen = Math.max(...readMigrationJournal().map((e) => e.when));
    await pool!.query(
      `INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('guard-ahead', ${lastWhen + 60_000})`,
    );
  }

  it('보호 모드: db-ahead 로 거부하고 DB 를 바꾸지 않는다', async () => {
    await runMigrations(URL_STR);
    await insertAheadRow();
    const r = await runMigrations(URL_STR, MIGRATIONS_FOLDER, { guard: true });
    expect(r).toEqual({ status: 'db-ahead', pending: [] });
    expect(await migrationRows()).toBe(TOTAL + 1);
  });

  it('보호 모드 없음(pnpm db:migrate): 기존처럼 up-to-date 이고 DB 를 바꾸지 않는다', async () => {
    await runMigrations(URL_STR);
    await insertAheadRow();
    expect(await runMigrations(URL_STR)).toEqual({ status: 'up-to-date', pending: [] });
    expect(await migrationRows()).toBe(TOTAL + 1);
  });

  it('최신(앞서 있지 않은) DB 는 보호 모드에서도 up-to-date 이다', async () => {
    await runMigrations(URL_STR);
    expect(await runMigrations(URL_STR, MIGRATIONS_FOLDER, { guard: true })).toEqual({
      status: 'up-to-date',
      pending: [],
    });
  });

  it('listPendingMigrations 는 앞선 DB 에서도 pending 이 비어 있다', async () => {
    await runMigrations(URL_STR);
    await insertAheadRow();
    expect(await listPendingMigrations(URL_STR)).toEqual({ fresh: false, pending: [] });
  });
});

describe('runMigrations: advisory lock 직렬화 (DB-2)', () => {
  it('빈 DB 에서 두 실행기를 동시에 돌려도 한쪽만 적용하고 나머지는 up-to-date 다 (중복 적용 없음)', async () => {
    const results = await Promise.all([runMigrations(URL_STR), runMigrations(URL_STR)]);
    expect(results.map((r) => r.status).sort()).toEqual(['fresh-applied', 'up-to-date']);
    expect(await migrationRows()).toBe(TOTAL);
  });

  it('보호 모드로 동시에 돌려도 같다', async () => {
    const results = await Promise.all([
      runMigrations(URL_STR, MIGRATIONS_FOLDER, { guard: true }),
      runMigrations(URL_STR, MIGRATIONS_FOLDER, { guard: true }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fresh-applied', 'up-to-date']);
    expect(await migrationRows()).toBe(TOTAL);
  });

  it('다른 세션이 락을 쥐고 있는 동안 기다리다가 풀리면 진행한다', async () => {
    const holder = await pool!.connect();
    try {
      await holder.query(`SELECT pg_advisory_lock(hashtext('dart-api-migrate'))`);
      let settled = false;
      const run = runMigrations(URL_STR).finally(() => {
        settled = true;
      });
      await new Promise((r) => setTimeout(r, 1500));
      expect(settled, '락이 잡혀 있는 동안에는 끝나지 않아야 한다').toBe(false);
      expect(await migrationRows().catch(() => 0)).toBe(0);
      await holder.query(`SELECT pg_advisory_unlock(hashtext('dart-api-migrate'))`);
      expect((await run).status).toBe('fresh-applied');
    } finally {
      holder.release();
    }
    expect(await migrationRows()).toBe(TOTAL);
  });

  it('실행이 끝나면 advisory lock 이 남지 않는다 (성공·거부 모두)', async () => {
    const leftover = async () =>
      (
        await q<{ n: string }>(
          `SELECT count(*) AS n FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
           WHERE l.locktype = 'advisory' AND a.application_name = 'dart-api-migrate'`,
        )
      )[0]!.n;
    await runMigrations(URL_STR);
    expect(await leftover()).toBe('0');
    await runMigrations(URL_STR, futureFolder, { guard: true }); // refused
    expect(await leftover()).toBe('0');
    await pool!.query(`DELETE FROM drizzle.__drizzle_migrations`);
    await runMigrations(URL_STR, MIGRATIONS_FOLDER, { guard: true }); // refused (DB-3)
    expect(await leftover()).toBe('0');
  });
});

describe('접속 시간 제한 (CR-4)', () => {
  it('받아주지 않는 주소로는 멈추지 않고 5초 안에 실패한다 (pingDatabase)', async () => {
    // 192.0.2.0/24 (TEST-NET-1): 라우팅되지 않아 연결이 멈추는 주소. 환경에 따라 즉시 거부될 수도 있다 (둘 다 실패여야 한다)
    const unroutable = new URL(baseUrl);
    unroutable.hostname = '192.0.2.1';
    unroutable.port = '5432';
    const started = Date.now();
    await expect(pingDatabase(unroutable.toString())).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(15_000);
  }, 20_000);

  it('runMigrations 도 접속 실패 시 예외를 던지고 풀을 남기지 않는다', async () => {
    const unroutable = new URL(baseUrl);
    unroutable.hostname = '192.0.2.1';
    unroutable.port = '5432';
    const started = Date.now();
    await expect(runMigrations(unroutable.toString())).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(15_000);
  }, 20_000);
});

describe('runMigrations (guard 없음 = pnpm db:migrate)', () => {
  it('미적용분이 있으면 적용한다 (applied)', async () => {
    await runMigrations(URL_STR);
    const r = await runMigrations(URL_STR, futureFolder);
    expect(r).toEqual({ status: 'applied', pending: [FUTURE_TAG] });
    expect(await migrationRows()).toBe(TOTAL + 1);
    expect(await hasTable(FUTURE_TABLE)).toBe(true);
  });

  it('거부된 뒤 guard 없이 적용하면 이후 보호 모드는 up-to-date', async () => {
    await runMigrations(URL_STR);
    expect((await runMigrations(URL_STR, futureFolder, { guard: true })).status).toBe('refused');
    expect((await runMigrations(URL_STR, futureFolder)).status).toBe('applied');
    expect((await runMigrations(URL_STR, futureFolder, { guard: true })).status).toBe('up-to-date');
  });

  it('최신이면 up-to-date, 빈 DB 면 fresh-applied', async () => {
    expect((await runMigrations(URL_STR)).status).toBe('fresh-applied');
    expect((await runMigrations(URL_STR)).status).toBe('up-to-date');
  });
});

describe('pingDatabase', () => {
  it('접속 가능하면 성공한다', async () => {
    await expect(pingDatabase(URL_STR)).resolves.toBeUndefined();
  });

  it('접속할 수 없으면 예외 (없는 DB)', async () => {
    const missing = new URL(baseUrl);
    missing.pathname = '/dart_api_guard_missing_test';
    await expect(pingDatabase(missing.toString())).rejects.toThrow();
  });
});

describe('CLI: scripts/migrate.ts --guard 종료 코드', () => {
  const tsx = path.resolve(process.cwd(), 'node_modules/.bin/tsx');
  const SCRIPT = path.resolve(process.cwd(), 'scripts/migrate.ts');
  /** 개발 .env 를 읽지 않도록 필요한 변수만 넘긴다 (NODE_ENV 는 ProcessEnv 타입이 요구한다) */
  const cliEnv = (extra: Record<string, string>) => ({
    PATH: process.env.PATH ?? '',
    HOME: os.tmpdir(),
    NODE_ENV: 'test' as const,
    ...extra,
  });
  // 개발 .env 를 읽지 않도록 필요한 변수만 넘긴다 (tsx 는 --env-file 없이 실행)
  const run = (args: string[], env: Record<string, string>, folder?: string) =>
    spawnSync(tsx, ['scripts/migrate.ts', ...args], {
      cwd: folder ?? process.cwd(),
      env: cliEnv(env),
      encoding: 'utf8',
      timeout: 60_000,
    });

  it('빈 DB: 종료 코드 0, fresh 메시지', async () => {
    const res = run(['--guard'], { DATABASE_URL: URL_STR });
    expect(res.status, `signal=${res.signal} stderr=${res.stderr}`).toBe(0);
    expect(res.stdout).toContain('fresh');
    expect(await migrationRows()).toBe(TOTAL);
  });

  it('최신 DB: 종료 코드 0, no pending', async () => {
    await runMigrations(URL_STR);
    const res = run(['--guard'], { DATABASE_URL: URL_STR });
    expect(res.status, `signal=${res.signal} stderr=${res.stderr}`).toBe(0);
    expect(res.stdout).toContain('no pending');
  });

  it('미적용분이 있는 DB: 종료 코드 3, 태그·백업·적용 안내를 출력하고 DB 는 그대로, 비밀값은 없다', async () => {
    await runMigrations(URL_STR);
    // 작업 디렉터리의 drizzle/ 를 쓰므로 임시 폴더에 futureFolder 를 drizzle/ 로 연결한다
    const work = await mkdtemp(path.join(os.tmpdir(), 'dart-api-guard-cwd-'));
    try {
      await cp(futureFolder, path.join(work, 'drizzle'), { recursive: true });
      const res = spawnSync(tsx, [SCRIPT, '--guard'], {
        cwd: work,
        env: cliEnv({ DATABASE_URL: URL_STR }),
        encoding: 'utf8',
        timeout: 60_000,
      });
      expect(res.status, `signal=${res.signal} stderr=${res.stderr}`).toBe(3);
      expect(res.stderr).toContain(`미적용 마이그레이션 (1개): ${FUTURE_TAG}`);
      expect(res.stderr).toContain('pg_dump');
      expect(res.stderr).toContain('docker compose run --rm migrate node dist/migrate.js');
      // 접속 문자열의 비밀번호는 마스킹된다
      expect(res.stdout + res.stderr).toContain('postgres://dart:***@');
      expect(res.stdout + res.stderr).not.toContain(`:${throwawayUrl.password}@`);
      expect(await migrationRows()).toBe(TOTAL);
      expect(await hasTable(FUTURE_TABLE)).toBe(false);
      // 보호 모드 없이 같은 폴더로 적용하면 종료 코드 0
      const apply = spawnSync(tsx, [SCRIPT], {
        cwd: work,
        env: cliEnv({ DATABASE_URL: URL_STR }),
        encoding: 'utf8',
        timeout: 60_000,
      });
      expect(apply.status, `signal=${apply.signal} stderr=${apply.stderr}`).toBe(0);
      expect(await hasTable(FUTURE_TABLE)).toBe(true);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  });

  it('DB 가 이미지 저널보다 앞서 있으면: 종료 코드 3, 재빌드 안내를 출력하고 DB 는 그대로다 (DB-1)', async () => {
    await runMigrations(URL_STR);
    const lastWhen = Math.max(...readMigrationJournal().map((e) => e.when));
    await pool!.query(
      `INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('guard-ahead', ${lastWhen + 60_000})`,
    );
    const res = run(['--guard'], { DATABASE_URL: URL_STR });
    expect(res.status, `signal=${res.signal} stderr=${res.stderr}`).toBe(3);
    expect(res.stderr).toContain('저널에 없는');
    expect(res.stderr).toContain('docker compose up -d --build');
    expect(await migrationRows()).toBe(TOTAL + 1);
    // 보호 모드가 아니면 막지 않는다 (pnpm db:migrate 동작 유지)
    const plain = run([], { DATABASE_URL: URL_STR });
    expect(plain.status, `signal=${plain.signal} stderr=${plain.stderr}`).toBe(0);
    expect(plain.stdout).toContain('no pending');
  });

  it('적용 기록 없이 public 테이블만 있는 DB: 종료 코드 3 (거부 안내, DB 는 그대로) (DB-3)', async () => {
    await pool!.query(`CREATE TABLE public.guard_orphan (id int)`);
    const res = run(['--guard'], { DATABASE_URL: URL_STR });
    expect(res.status, `signal=${res.signal} stderr=${res.stderr}`).toBe(3);
    expect(res.stderr).toContain('pg_dump');
    expect(await hasTable('jobs')).toBe(false);
  });

  it('DATABASE_URL 이 없으면 종료 코드 1', () => {
    const res = run(['--guard'], {});
    expect(res.status, `signal=${res.signal} stderr=${res.stderr}`).toBe(1);
  });
});

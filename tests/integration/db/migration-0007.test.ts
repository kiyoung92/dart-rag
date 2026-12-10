// P2-M1 M1-9: 마이그레이션 0007(p2_reports) — 0006 상태의 일회용 DB 에 기존 공시 행을 넣고 0007 을 적용해
// (1) 기존 filing 행이 origin='list' 가 되고 (2) vector 확장·새 테이블·제약이 생기며 (3) 재실행이 멱등인지 확인한다.
// 권한 시나리오(superuser 가 아닌 앱 역할):
//  - vector 확장이 없으면 CREATE EXTENSION 이 실패하고 단일 트랜잭션이라 DB 는 0006 그대로다 (부분 적용 없음)
//  - superuser 가 확장을 미리 만들어 두면 CREATE EXTENSION IF NOT EXISTS vector 가 비 superuser 에서도 통과한다
// 공용 테스트 DB 는 건드리지 않는다. 일회용 DB(dart_api_m0007_test)와 일회용 역할을 만들고 마지막에 지운다.
import { randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool } from '@/db/client';
import { MIGRATIONS_FOLDER, runMigrations } from '@/db/migrate';
import { assertTestDatabase, getTestDatabaseUrl } from '../../support/db';

const THROWAWAY_DB = 'dart_api_m0007_test';
const THROWAWAY_ROLE = 'dart_m0007_app_test';

const baseUrl = new URL(getTestDatabaseUrl());
const adminUrl = new URL(baseUrl);
adminUrl.pathname = '/postgres';
const throwawayUrl = new URL(baseUrl);
throwawayUrl.pathname = `/${THROWAWAY_DB}`;
/** 비 superuser 앱 역할로 접속하는 URL (비밀번호는 실행마다 새로 만든다) */
const rolePassword = randomUUID();
const roleUrl = new URL(throwawayUrl);
roleUrl.username = THROWAWAY_ROLE;
roleUrl.password = rolePassword;

let admin: pg.Pool;
let pool: pg.Pool | undefined;
let folder0006: string;
/** 0000~0007 만 담은 임시 폴더 (0008 이후 마이그레이션이 생겨도 이 테스트는 0007 만 검증한다) */
let folder0007: string;

const code = (n: number) => String(n).padStart(8, '0');

/** 0000~(maxIdx) 만 담은 임시 마이그레이션 폴더 (실제 파일을 복사하고 저널만 잘라 낸다) */
async function buildFolderUpTo(maxIdx: number): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dart-api-m0007-'));
  await mkdir(path.join(dir, 'meta'));
  const journal = JSON.parse(
    await readFile(path.join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
  ) as { entries: Array<{ idx: number; tag: string }> };
  const kept = journal.entries.filter((e) => e.idx <= maxIdx);
  expect(kept.map((e) => e.tag).slice(0, 7)).toEqual([
    '0000_extensions',
    '0001_jobs_queue',
    '0002_phase1_schema',
    '0003_llm_settings',
    '0004_watchlist',
    '0005_audit_rate_limit',
    '0006_m6_indexes',
  ]);
  expect(journal.entries.find((e) => e.idx === 7)?.tag).toBe('0007_p2_reports');
  await writeFile(
    path.join(dir, 'meta', '_journal.json'),
    JSON.stringify({ ...journal, entries: kept }, null, 2),
  );
  for (const e of kept)
    await cp(path.join(MIGRATIONS_FOLDER, `${e.tag}.sql`), path.join(dir, `${e.tag}.sql`));
  return dir;
}

async function dropThrowaway() {
  await pool?.end().catch(() => undefined);
  pool = undefined;
  await admin.query(`DROP DATABASE IF EXISTS ${THROWAWAY_DB} WITH (FORCE)`);
}

async function dropRole() {
  await admin.query(`DROP ROLE IF EXISTS ${THROWAWAY_ROLE}`);
}

/** 일회용 DB 를 새로 만들고(소유자 지정 가능) pool 을 연다 */
async function recreateDb(owner?: string) {
  await dropThrowaway();
  await admin.query(`CREATE DATABASE ${THROWAWAY_DB}${owner ? ` OWNER ${owner}` : ''}`);
  pool = createPool(throwawayUrl.toString(), { max: 2, applicationName: 'dart-api-m0007-test' });
}

const q = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
  (await pool!.query(text, params)).rows as T[];
const migrationCount = async () =>
  Number((await q<{ n: string }>(`SELECT count(*) AS n FROM drizzle.__drizzle_migrations`))[0]!.n);
const hasTable = async (name: string) =>
  (await q<{ r: string | null }>(`SELECT to_regclass($1)::text AS r`, [`public.${name}`]))[0]!.r !==
  null;
const hasOriginColumn = async () =>
  (
    await q(
      `SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='filing' AND column_name='origin'`,
    )
  ).length === 1;
const hasVector = async () =>
  (await q(`SELECT 1 FROM pg_extension WHERE extname = 'vector'`)).length === 1;

beforeAll(async () => {
  assertTestDatabase(throwawayUrl.toString());
  admin = createPool(adminUrl.toString(), { max: 1, applicationName: 'dart-api-m0007-admin' });
  folder0006 = await buildFolderUpTo(6);
  folder0007 = await buildFolderUpTo(7);
  // 이전 실행이 남긴 일회용 DB·역할 정리 (역할은 DB 를 소유하므로 DB 를 먼저 지운다)
  await dropThrowaway();
  await dropRole();
});

afterAll(async () => {
  await dropThrowaway().catch(() => undefined);
  await dropRole().catch(() => undefined);
  await admin?.end();
  if (folder0006) await rm(folder0006, { recursive: true, force: true });
  if (folder0007) await rm(folder0007, { recursive: true, force: true });
});

/** 0006 스키마에 기존 공시·작업 행을 넣는다 */
async function seed0006() {
  await q(`INSERT INTO corp (corp_code, corp_name, stock_code)
           SELECT lpad(g::text, 8, '0'), '회사' || g, lpad((100000 + g)::text, 6, '0') FROM generate_series(1, 3) g`);
  const cols = `(rcept_no, corp_code, corp_name, report_nm, base_report_nm, category, classifier_version, rcept_dt, first_seen_at, raw, is_backfill)`;
  for (const [no, n, backfill] of [
    ['20260301000001', 1, false],
    ['20260301000002', 2, true],
    ['20260301000003', 3, true],
  ] as const) {
    await q(
      `INSERT INTO filing ${cols} VALUES ($1, $2, $3, '주요사항보고서(회사합병결정)', '주요사항보고서(회사합병결정)', 'merger', 1, '2026-03-01', '2026-03-01T00:00:00Z', '{}'::jsonb, $4)`,
      [no, code(n), `회사${n}`, backfill],
    );
  }
  await q(
    `INSERT INTO jobs (queue, status, dedupe_key, payload) VALUES ('poll.run', 'queued', 'poll', '{}'::jsonb)`,
  );
}

describe('M1-9: 0006 상태 + 기존 공시 → 0007 적용 (superuser 앱 역할)', () => {
  let filingsBefore: Array<Record<string, unknown>>;

  beforeAll(async () => {
    await recreateDb();
    await runMigrations(throwawayUrl.toString(), folder0006);
    await seed0006();
    filingsBefore = await q(
      `SELECT rcept_no, corp_code, report_nm, category, is_backfill, first_seen_at FROM filing ORDER BY rcept_no`,
    );
  });

  it('선행 확인: 0006 에는 origin 열·report 테이블이 없고 마이그레이션 이력은 7건이다', async () => {
    expect(await hasOriginColumn()).toBe(false);
    expect(await hasTable('report')).toBe(false);
    expect(await hasTable('report_discovery_state')).toBe(false);
    expect(await migrationCount()).toBe(7);
    expect(filingsBefore).toHaveLength(3);
  });

  it('0007 적용: 기존 filing 행은 모두 origin=list 이고 나머지 열은 그대로다', async () => {
    await runMigrations(throwawayUrl.toString(), folder0007);
    expect(await migrationCount()).toBe(8);
    const rows = await q<{ origin: string }>(`SELECT origin FROM filing`);
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.origin === 'list')).toBe(true);
    expect(
      await q(
        `SELECT rcept_no, corp_code, report_nm, category, is_backfill, first_seen_at FROM filing ORDER BY rcept_no`,
      ),
    ).toEqual(filingsBefore);
    // 새 열은 NOT NULL + 기본값 list
    const col = await q<{ is_nullable: string; column_default: string }>(
      `SELECT is_nullable, column_default FROM information_schema.columns WHERE table_schema='public' AND table_name='filing' AND column_name='origin'`,
    );
    expect(col[0]!.is_nullable).toBe('NO');
    expect(col[0]!.column_default).toContain("'list'");
  });

  it('pg_extension 에 vector 가 있다', async () => {
    expect(await hasVector()).toBe(true);
  });

  it('report·report_discovery_state 테이블과 report_current_uq, filing_origin_chk 가 생기고 비어 있다', async () => {
    expect(await hasTable('report')).toBe(true);
    expect(await hasTable('report_discovery_state')).toBe(true);
    expect(await q(`SELECT count(*)::int AS n FROM report`)).toEqual([{ n: 0 }]);
    expect(await q(`SELECT count(*)::int AS n FROM report_discovery_state`)).toEqual([{ n: 0 }]);
    const idx = await q<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes WHERE indexname = 'report_current_uq'`,
    );
    expect(idx[0]!.indexdef).toMatch(/UNIQUE/);
    expect(idx[0]!.indexdef).toMatch(/WHERE is_current/);
    // 제약이 실제로 동작한다
    await expect(
      pool!.query(`UPDATE filing SET origin = 'zzz' WHERE rcept_no = '20260301000001'`),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('마이그레이션을 다시 실행해도 변화가 없다 (멱등)', async () => {
    await runMigrations(throwawayUrl.toString(), folder0007);
    expect(await migrationCount()).toBe(8);
    expect(await q(`SELECT count(*)::int AS n FROM filing WHERE origin = 'list'`)).toEqual([
      { n: 3 },
    ]);
  });

  it('이력의 마지막 행 created_at 이 저널 0007 when 과 같다', async () => {
    const journal = JSON.parse(
      await readFile(path.join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
    ) as { entries: Array<{ tag: string; when: number }> };
    const when = journal.entries.find((e) => e.tag === '0007_p2_reports')!.when;
    const last = await q<{ created_at: string }>(
      `SELECT created_at FROM drizzle.__drizzle_migrations ORDER BY id DESC LIMIT 1`,
    );
    expect(Number(last[0]!.created_at)).toBe(when);
  });
});

describe('M1-9: 새(빈) DB 에 전체 마이그레이션', () => {
  it('0000~0007 이 적용되고 vector·새 테이블이 있다', async () => {
    await recreateDb();
    await runMigrations(throwawayUrl.toString(), folder0007);
    expect(await migrationCount()).toBe(8);
    expect(await hasVector()).toBe(true);
    expect(await hasTable('report')).toBe(true);
    expect(await hasOriginColumn()).toBe(true);
  });
});

describe('M1-9: superuser 가 아닌 앱 역할', () => {
  beforeAll(async () => {
    await admin.query(
      `CREATE ROLE ${THROWAWAY_ROLE} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '${rolePassword}'`,
    );
  });

  it('vector 확장이 없으면 0007 이 실패하고 DB 는 0006 그대로다 (단일 트랜잭션, 부분 적용 없음)', async () => {
    await recreateDb(THROWAWAY_ROLE);
    await runMigrations(roleUrl.toString(), folder0006); // pg_trgm 은 trusted 확장이라 비 superuser 도 만들 수 있다
    expect(await migrationCount()).toBe(7);
    expect(await hasVector()).toBe(false);
    const err = await runMigrations(roleUrl.toString(), folder0007).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err, '확장 생성 권한이 없으면 마이그레이션이 실패해야 합니다').toBeDefined();
    const msg = JSON.stringify([
      String((err as Error).message),
      String(((err as { cause?: Error }).cause ?? {}).message ?? ''),
    ]);
    expect(msg).toMatch(/vector|permission denied/i);
    // 0007 의 변경이 하나도 남지 않는다
    expect(await migrationCount()).toBe(7);
    expect(await hasVector()).toBe(false);
    expect(await hasTable('report')).toBe(false);
    expect(await hasTable('report_discovery_state')).toBe(false);
    expect(await hasOriginColumn()).toBe(false);
  });

  it('superuser 가 확장을 미리 만들어 두면 비 superuser 앱 역할의 0007 이 통과한다 (IF NOT EXISTS 는 확장이 있으면 권한을 요구하지 않는다)', async () => {
    // 앞 테스트의 DB(0006, 확장 없음)를 이어서 쓴다. superuser(admin 과 같은 계정)로 DB 안에 확장을 만든다
    const superPool = createPool(throwawayUrl.toString(), {
      max: 1,
      applicationName: 'dart-api-m0007-super',
    });
    try {
      await superPool.query('CREATE EXTENSION IF NOT EXISTS vector');
    } finally {
      await superPool.end();
    }
    expect(await hasVector()).toBe(true);
    await runMigrations(roleUrl.toString(), folder0007);
    expect(await migrationCount()).toBe(8);
    expect(await hasTable('report')).toBe(true);
    expect(await hasOriginColumn()).toBe(true);
    // 앱 역할이 새 테이블을 쓸 수 있다 (소유자)
    const roleSuper = (
      await admin.query(`SELECT rolsuper FROM pg_roles WHERE rolname = $1`, [THROWAWAY_ROLE])
    ).rows[0] as { rolsuper: boolean };
    expect(roleSuper.rolsuper).toBe(false);
  });
});

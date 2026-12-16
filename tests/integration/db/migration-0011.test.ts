// P3-M1 (P3-25): 마이그레이션 0011(p3_fin_key_account) — 0010 상태의 일회용 DB 에 기존 데이터를 넣고 0011 을 적용해
// (1) fin_key_account·fin_load_period 두 테이블만 새로 생기고 (2) 기존 테이블 행·구조는 한 글자도 바뀌지 않으며
// (3) 열 타입·기본 키·CHECK 가 계획과 같고 FK·보조 인덱스가 없고 (4) 재실행이 멱등이며 (5) 빈 DB 에 전체 마이그레이션도 같은 구조인지 확인한다.
// 공용 테스트 DB 는 건드리지 않는다. 일회용 DB(dart_api_m0011_test)를 만들고 마지막에 지운다.
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool } from '@/db/client';
import { MIGRATIONS_FOLDER, runMigrations } from '@/db/migrate';
import { assertTestDatabase, getTestDatabaseUrl } from '../../support/db';

const THROWAWAY_DB = 'dart_api_m0011_test';
const NEW_TABLES = ['fin_key_account', 'fin_load_period'] as const;
/** 이후 마이그레이션(P3-M3 0012, P4-M1 0013)이 만드는 테이블: 0011 의 "기존 테이블 구조" 비교에서 뺀다 */
const LATER_TABLES = [
  'fin_full_statement',
  'fin_raw_statement',
  'own_filing_meta',
  'own_holder',
  'own_holder_change',
  'own_major_holding',
  'own_period_report',
  'own_share_total',
  'own_source_state',
] as const;

const baseUrl = new URL(getTestDatabaseUrl());
const adminUrl = new URL(baseUrl);
adminUrl.pathname = '/postgres';
const throwawayUrl = new URL(baseUrl);
throwawayUrl.pathname = `/${THROWAWAY_DB}`;

let admin: pg.Pool;
let pool: pg.Pool | undefined;
let folder0010: string;
let folder0011: string;

interface JournalEntry {
  idx: number;
  tag: string;
  when: number;
}
const readJournal = async () =>
  JSON.parse(await readFile(path.join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8')) as {
    entries: JournalEntry[];
  };

/** 0000~maxIdx 만 담은 임시 마이그레이션 폴더 (실제 파일을 복사하고 저널만 잘라 낸다) */
async function buildFolderUpTo(maxIdx: 10 | 11): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dart-api-m0011-'));
  await mkdir(path.join(dir, 'meta'));
  const journal = await readJournal();
  const kept = journal.entries.filter((e) => e.idx <= maxIdx);
  expect(kept.at(-1)?.tag).toBe(
    maxIdx === 10 ? '0010_p2_drop_chunk_trgm' : '0011_p3_fin_key_account',
  );
  expect(journal.entries.find((e) => e.idx === 11)?.tag).toBe('0011_p3_fin_key_account');
  expect(journal.entries.find((e) => e.idx === 12)?.tag).toBe('0012_p3_fin_full_statement');
  await writeFile(
    path.join(dir, 'meta', '_journal.json'),
    JSON.stringify({ ...journal, entries: kept }, null, 2),
  );
  for (const e of kept)
    await cp(path.join(MIGRATIONS_FOLDER, `${e.tag}.sql`), path.join(dir, `${e.tag}.sql`));
  return dir;
}

async function recreateDb() {
  await pool?.end().catch(() => undefined);
  pool = undefined;
  await admin.query(`DROP DATABASE IF EXISTS ${THROWAWAY_DB} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${THROWAWAY_DB}`);
  pool = createPool(throwawayUrl.toString(), { max: 2, applicationName: 'dart-api-m0011-test' });
}

const q = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
  (await pool!.query(text, params)).rows as T[];
const migrationCount = async () =>
  Number((await q<{ n: string }>(`SELECT count(*) AS n FROM drizzle.__drizzle_migrations`))[0]!.n);
const hasTable = async (name: string) =>
  (await q(`SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = $1`, [name]))
    .length === 1;
const publicTables = async () =>
  (
    await q<{ tablename: string }>(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`,
    )
  ).map((r) => r.tablename);
const columnsOf = async (table: string) =>
  q<{
    column_name: string;
    data_type: string;
    udt_name: string;
    is_nullable: string;
    column_default: string | null;
    character_maximum_length: number | null;
  }>(
    `SELECT column_name, data_type, udt_name, is_nullable, column_default, character_maximum_length
       FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position`,
    [table],
  );
const constraintsOf = async (table: string) =>
  q<{ conname: string; contype: string; def: string; convalidated: boolean }>(
    `SELECT conname, contype, pg_get_constraintdef(oid) AS def, convalidated FROM pg_constraint
      WHERE conrelid = $1::regclass ORDER BY conname`,
    [table],
  );
const indexesOf = async (table: string) =>
  q<{ indexname: string; indexdef: string }>(
    `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname='public' AND tablename=$1 ORDER BY indexname`,
    [table],
  );
/** 새 테이블을 제외한 기존 테이블의 구조 스냅샷 (열·제약·인덱스) */
async function legacyStructure() {
  const tables = (await publicTables()).filter(
    (t) =>
      !(NEW_TABLES as readonly string[]).includes(t) &&
      !(LATER_TABLES as readonly string[]).includes(t),
  );
  const out: Record<string, unknown> = {};
  for (const t of tables) {
    out[t] = {
      columns: await columnsOf(t),
      constraints: await constraintsOf(t),
      indexes: await indexesOf(t),
    };
  }
  return out;
}

beforeAll(async () => {
  assertTestDatabase(throwawayUrl.toString());
  admin = createPool(adminUrl.toString(), { max: 1, applicationName: 'dart-api-m0011-admin' });
  folder0010 = await buildFolderUpTo(10);
  folder0011 = await buildFolderUpTo(11);
  await admin.query(`DROP DATABASE IF EXISTS ${THROWAWAY_DB} WITH (FORCE)`);
});

afterAll(async () => {
  await pool?.end().catch(() => undefined);
  await admin?.query(`DROP DATABASE IF EXISTS ${THROWAWAY_DB} WITH (FORCE)`).catch(() => undefined);
  await admin?.end();
  if (folder0010) await rm(folder0010, { recursive: true, force: true });
  if (folder0011) await rm(folder0011, { recursive: true, force: true });
});

/** 0010 스키마에 기존 데이터를 넣는다: 회사, 마스터 동기화, 작업(여러 큐), 호출 원장 */
async function seed0010() {
  await q(
    `INSERT INTO corp (corp_code, corp_name, stock_code) VALUES ('00126380', '삼성전자', '005930'), ('00164779', 'SK하이닉스', '000660')`,
  );
  await q(
    `INSERT INTO corp_master_sync (started_at, finished_at, status) VALUES ('2026-12-01T00:00:00Z', '2026-12-01T00:01:00Z', 'success')`,
  );
  await q(
    `INSERT INTO jobs (queue, status, dedupe_key, payload) VALUES
       ('master.sync', 'queued', 'master.sync', '{"reason":"manual"}'::jsonb),
       ('poll.run', 'succeeded', NULL, '{"kind":"manual"}'::jsonb)`,
  );
  await q(
    `INSERT INTO api_call_ledger (called_at, kst_date, endpoint, purpose, http_status, dart_status, duration_ms)
     VALUES ('2026-12-01T00:00:00Z', '2026-12-01', 'list.json', 'poll', 200, '000', 12),
            ('2026-12-01T00:00:01Z', '2026-12-01', 'corpCode.xml', 'master', 200, null, 800)`,
  );
}

const legacyRows = async () => ({
  corp: await q(`SELECT * FROM corp ORDER BY corp_code`),
  sync: await q(`SELECT * FROM corp_master_sync ORDER BY id`),
  jobs: await q(`SELECT * FROM jobs ORDER BY id`),
  ledger: await q(`SELECT * FROM api_call_ledger ORDER BY id`),
});

describe('P3-25: 0010 상태 + 기존 데이터 → 0011 적용', () => {
  let rowsBefore: Awaited<ReturnType<typeof legacyRows>>;
  let structureBefore: Record<string, unknown>;

  beforeAll(async () => {
    await recreateDb();
    await runMigrations(throwawayUrl.toString(), folder0010);
    await seed0010();
    rowsBefore = await legacyRows();
    structureBefore = await legacyStructure();
  });

  it('선행 확인: 0010 에는 재무 테이블이 없고 이력은 11건이며 시드 행이 있다', async () => {
    expect(await hasTable('fin_key_account')).toBe(false);
    expect(await hasTable('fin_load_period')).toBe(false);
    expect(await migrationCount()).toBe(11);
    expect(rowsBefore.corp).toHaveLength(2);
    expect(rowsBefore.jobs).toHaveLength(2);
  });

  it('0011 적용: 새 테이블 2개만 생기고 이력은 12건이며 마지막 행이 저널 0011 when 이다', async () => {
    const before = await publicTables();
    // 0011 까지만 적용한다 (이후 마이그레이션 0012 는 migration-0012.test.ts 가 검증한다)
    await runMigrations(throwawayUrl.toString(), folder0011);
    const after = await publicTables();
    expect(after.filter((t) => !before.includes(t))).toEqual([
      'fin_key_account',
      'fin_load_period',
    ]);
    expect(before.filter((t) => !after.includes(t))).toEqual([]);
    expect(await migrationCount()).toBe(12);
    const journal = await readJournal();
    const when11 = journal.entries.find((e) => e.tag === '0011_p3_fin_key_account')!.when;
    const when10 = journal.entries.find((e) => e.tag === '0010_p2_drop_chunk_trgm')!.when;
    expect(when11).toBeGreaterThan(when10);
    const last = await q<{ created_at: string }>(
      `SELECT created_at FROM drizzle.__drizzle_migrations ORDER BY id DESC LIMIT 2`,
    );
    expect(last.map((r) => Number(r.created_at))).toEqual([when11, when10]);
  });

  it('기존 테이블의 행과 구조(열·제약·인덱스)가 한 글자도 바뀌지 않는다', async () => {
    expect(await legacyRows()).toEqual(rowsBefore);
    expect(await legacyStructure()).toEqual(structureBefore);
  });

  it('두 테이블은 비어 있고 열 타입이 계획과 같다 (금액은 bigint, 날짜는 date, 코드는 고정 길이 char)', async () => {
    for (const t of NEW_TABLES) expect(await q(`SELECT 1 FROM ${t}`)).toHaveLength(0);
    const acc = Object.fromEntries(
      (await columnsOf('fin_key_account')).map((c) => [
        c.column_name,
        `${c.udt_name}${c.character_maximum_length ? `(${c.character_maximum_length})` : ''}${c.is_nullable === 'YES' ? '?' : ''}`,
      ]),
    );
    expect(acc).toEqual({
      corp_code: 'bpchar(8)',
      bsns_year: 'int2',
      reprt_code: 'bpchar(5)',
      fs_div: 'bpchar(3)',
      account_key: 'text',
      sj_div: 'text',
      account_nm: 'text',
      ord: 'int2',
      currency: 'bpchar(3)',
      rcept_no: 'bpchar(14)',
      thstrm_dt: 'text',
      period_start: 'date?',
      period_end: 'date?',
      thstrm_amount: 'int8?',
      updated_at: 'timestamptz',
    });
    const per = Object.fromEntries(
      (await columnsOf('fin_load_period')).map((c) => [
        c.column_name,
        `${c.udt_name}${c.is_nullable === 'YES' ? '?' : ''}`,
      ]),
    );
    expect(per).toEqual({
      bsns_year: 'int2',
      reprt_code: 'bpchar',
      status: 'text',
      stop_reason: 'text?',
      pass_started_at: 'timestamptz',
      last_attempt_at: 'timestamptz',
      last_completed_at: 'timestamptz?',
      cursor_corp_code: 'bpchar?',
      corp_count: 'int4',
      batches_ok: 'int4',
      batches_no_data: 'int4',
      batches_failed: 'int4',
      failures: 'jsonb',
      updated_at: 'timestamptz',
    });
  });

  it('기본 키는 계획한 열 순서이고 CHECK 는 모두 검증된 상태이며 FK 와 보조 인덱스가 없다', async () => {
    const acc = await constraintsOf('fin_key_account');
    expect(acc.find((c) => c.contype === 'p')!.def).toBe(
      'PRIMARY KEY (corp_code, bsns_year, reprt_code, fs_div, account_key)',
    );
    expect(acc.filter((c) => c.contype === 'c')).toHaveLength(10);
    const per = await constraintsOf('fin_load_period');
    expect(per.find((c) => c.contype === 'p')!.def).toBe('PRIMARY KEY (bsns_year, reprt_code)');
    expect(per.filter((c) => c.contype === 'c')).toHaveLength(6);
    for (const c of [...acc, ...per]) {
      expect(c.convalidated, c.conname).toBe(true);
      expect(c.contype, c.conname).not.toBe('f'); // FK 없음
    }
    expect((await indexesOf('fin_key_account')).map((i) => i.indexname)).toEqual([
      'fin_key_account_pk',
    ]);
    expect((await indexesOf('fin_load_period')).map((i) => i.indexname)).toEqual([
      'fin_load_period_pk',
    ]);
    // 다른 테이블이 새 테이블을 참조하지도 않는다
    expect(
      await q(
        `SELECT conname FROM pg_constraint WHERE contype = 'f' AND confrelid IN ('fin_key_account'::regclass, 'fin_load_period'::regclass)`,
      ),
    ).toHaveLength(0);
  });

  it('새 테이블에 데이터를 넣고 읽을 수 있다 (금액 bigint 정확 보존)', async () => {
    await q(
      `INSERT INTO fin_key_account (corp_code, bsns_year, reprt_code, fs_div, account_key, sj_div, account_nm, ord, currency, rcept_no, thstrm_dt, thstrm_amount, updated_at)
       VALUES ('00126380', 2025, '11011', 'CFS', 'total_assets', 'BS', '자산총계', 1, 'KRW', '20260315000123', '2025.12.31 현재', 9007199254740993, now())`,
    );
    expect(
      await q(
        `SELECT thstrm_amount::text AS a FROM fin_key_account WHERE account_key = 'total_assets'`,
      ),
    ).toEqual([{ a: '9007199254740993' }]);
    await q(`DELETE FROM fin_key_account`);
  });

  it('마이그레이션을 다시 실행해도 변화가 없다 (멱등)', async () => {
    await runMigrations(throwawayUrl.toString(), folder0011);
    expect(await migrationCount()).toBe(12);
    expect(await legacyRows()).toEqual(rowsBefore);
    expect((await publicTables()).filter((t) => t.startsWith('fin_'))).toEqual([
      'fin_key_account',
      'fin_load_period',
    ]);
  });
});

describe('P3-25: 새(빈) DB 에 전체 마이그레이션', () => {
  it('0000~0013 이 적용되고(14건) 0011 재무 테이블의 열·제약·인덱스가 0010 경유 결과와 같다', async () => {
    // 0010 경유 결과(위 describe 의 일회용 DB)와 비교하기 위해 먼저 구조를 읽는다
    const viaUpgrade = {
      accColumns: await columnsOf('fin_key_account'),
      accConstraints: await constraintsOf('fin_key_account'),
      accIndexes: await indexesOf('fin_key_account'),
      perColumns: await columnsOf('fin_load_period'),
      perConstraints: await constraintsOf('fin_load_period'),
      perIndexes: await indexesOf('fin_load_period'),
      legacy: await legacyStructure(),
    };
    await recreateDb();
    await runMigrations(throwawayUrl.toString(), MIGRATIONS_FOLDER);
    // P3-M3·P4-M1: 전체 폴더에는 0012(전체 재무제표 테이블)·0013(지분 테이블)도 들어 있어 이력이 14건이다 (0011 테이블 구조 검증은 그대로)
    expect(await migrationCount()).toBe(14);
    expect(await columnsOf('fin_key_account')).toEqual(viaUpgrade.accColumns);
    expect(await constraintsOf('fin_key_account')).toEqual(viaUpgrade.accConstraints);
    expect(await indexesOf('fin_key_account')).toEqual(viaUpgrade.accIndexes);
    expect(await columnsOf('fin_load_period')).toEqual(viaUpgrade.perColumns);
    expect(await constraintsOf('fin_load_period')).toEqual(viaUpgrade.perConstraints);
    expect(await indexesOf('fin_load_period')).toEqual(viaUpgrade.perIndexes);
    expect(await legacyStructure()).toEqual(viaUpgrade.legacy);
  });
});

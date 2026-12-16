// P3-M3 (P3-25 analog): 마이그레이션 0012(p3_fin_full_statement) — 0011 상태의 일회용 DB 에 기존 데이터(주요계정 포함)를 넣고 0012 를 적용해
// (1) fin_full_statement·fin_raw_statement 두 테이블만 새로 생기고 (2) 기존 테이블 행·구조는 한 글자도 바뀌지 않으며
// (3) 열 타입·기본 키·CHECK 가 계획과 같고 FK·보조 인덱스가 없고 (4) 재실행이 멱등이며 (5) 빈 DB 에 전체 마이그레이션도 같은 구조인지 확인한다.
// 0012 까지만 담은 폴더로 적용해 0013(P4-M1) 이후 마이그레이션과 독립이다 (0013 은 migration-0013.test.ts). 공용 테스트 DB 는 건드리지 않는다. 일회용 DB(dart_api_m0012_test)를 만들고 마지막에 지운다.
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool } from '@/db/client';
import { MIGRATIONS_FOLDER, runMigrations } from '@/db/migrate';
import { assertTestDatabase, getTestDatabaseUrl } from '../../support/db';

const THROWAWAY_DB = 'dart_api_m0012_test';
const NEW_TABLES = ['fin_full_statement', 'fin_raw_statement'] as const;
/** 이후 마이그레이션(P4-M1 0013)이 만드는 테이블: 0012 의 "기존 테이블 구조" 비교에서 뺀다 */
const LATER_TABLES = [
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
let folder0011: string;
let folder0012: string;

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
async function buildFolderUpTo(maxIdx: 11 | 12): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dart-api-m0012-'));
  await mkdir(path.join(dir, 'meta'));
  const journal = await readJournal();
  const kept = journal.entries.filter((e) => e.idx <= maxIdx);
  expect(kept.at(-1)?.tag).toBe(
    maxIdx === 11 ? '0011_p3_fin_key_account' : '0012_p3_fin_full_statement',
  );
  expect(journal.entries.find((e) => e.idx === 12)?.tag).toBe('0012_p3_fin_full_statement');
  expect(journal.entries.find((e) => e.idx === 13)?.tag).toBe('0013_p4_ownership');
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
  pool = createPool(throwawayUrl.toString(), { max: 2, applicationName: 'dart-api-m0012-test' });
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
  admin = createPool(adminUrl.toString(), { max: 1, applicationName: 'dart-api-m0012-admin' });
  folder0011 = await buildFolderUpTo(11);
  folder0012 = await buildFolderUpTo(12);
  await admin.query(`DROP DATABASE IF EXISTS ${THROWAWAY_DB} WITH (FORCE)`);
});

afterAll(async () => {
  await pool?.end().catch(() => undefined);
  await admin?.query(`DROP DATABASE IF EXISTS ${THROWAWAY_DB} WITH (FORCE)`).catch(() => undefined);
  await admin?.end();
  if (folder0011) await rm(folder0011, { recursive: true, force: true });
  if (folder0012) await rm(folder0012, { recursive: true, force: true });
});

/** 0011 스키마에 기존 데이터를 넣는다: 회사, 마스터 동기화, 작업(여러 큐), 호출 원장, 주요계정, 적재 기간 */
async function seed0011() {
  await q(
    `INSERT INTO corp (corp_code, corp_name, stock_code) VALUES ('00126380', '삼성전자', '005930'), ('00164779', 'SK하이닉스', '000660')`,
  );
  await q(
    `INSERT INTO corp_master_sync (started_at, finished_at, status) VALUES ('2026-12-01T00:00:00Z', '2026-12-01T00:01:00Z', 'success')`,
  );
  await q(
    `INSERT INTO jobs (queue, status, dedupe_key, payload) VALUES
       ('master.sync', 'queued', 'master.sync', '{"reason":"manual"}'::jsonb),
       ('fin.bulk_load', 'queued', 'fin.bulk_load', '{"reason":"scheduled"}'::jsonb),
       ('poll.run', 'succeeded', NULL, '{"kind":"manual"}'::jsonb)`,
  );
  await q(
    `INSERT INTO api_call_ledger (called_at, kst_date, endpoint, purpose, http_status, dart_status, duration_ms)
     VALUES ('2026-12-01T00:00:00Z', '2026-12-01', 'list.json', 'poll', 200, '000', 12),
            ('2026-12-01T00:00:01Z', '2026-12-01', 'fnlttMultiAcnt.json', 'fin_bulk', 200, '000', 700)`,
  );
  await q(
    `INSERT INTO fin_key_account (corp_code, bsns_year, reprt_code, fs_div, account_key, sj_div, account_nm, ord, currency, rcept_no, thstrm_dt, thstrm_amount, updated_at)
     VALUES ('00126380', 2025, '11011', 'CFS', 'total_assets', 'BS', '자산총계', 1, 'KRW', '20260315000123', '2025.12.31 현재', 9007199254740993, now())`,
  );
  await q(
    `INSERT INTO fin_load_period (bsns_year, reprt_code, status, pass_started_at, last_attempt_at, last_completed_at, updated_at)
     VALUES (2025, '11011', 'completed', now(), now(), now(), now())`,
  );
}

const legacyRows = async () => ({
  corp: await q(`SELECT * FROM corp ORDER BY corp_code`),
  sync: await q(`SELECT * FROM corp_master_sync ORDER BY id`),
  jobs: await q(`SELECT * FROM jobs ORDER BY id`),
  ledger: await q(`SELECT * FROM api_call_ledger ORDER BY id`),
  fin: await q(`SELECT * FROM fin_key_account ORDER BY corp_code, account_key`),
  period: await q(`SELECT * FROM fin_load_period ORDER BY bsns_year`),
});

describe('P3-25 analog: 0011 상태 + 기존 데이터 → 0012 적용', () => {
  let rowsBefore: Awaited<ReturnType<typeof legacyRows>>;
  let structureBefore: Record<string, unknown>;

  beforeAll(async () => {
    await recreateDb();
    await runMigrations(throwawayUrl.toString(), folder0011);
    await seed0011();
    rowsBefore = await legacyRows();
    structureBefore = await legacyStructure();
  });

  it('선행 확인: 0011 에는 전체 재무제표 테이블이 없고 이력은 12건이며 시드 행이 있다', async () => {
    expect(await hasTable('fin_full_statement')).toBe(false);
    expect(await hasTable('fin_raw_statement')).toBe(false);
    expect(await migrationCount()).toBe(12);
    expect(rowsBefore.corp).toHaveLength(2);
    expect(rowsBefore.jobs).toHaveLength(3);
    expect(rowsBefore.fin).toHaveLength(1);
  });

  it('0012 적용: 새 테이블 2개만 생기고 이력은 13건이며 마지막 행이 저널 0012 when 이다', async () => {
    const before = await publicTables();
    await runMigrations(throwawayUrl.toString(), folder0012);
    const after = await publicTables();
    expect(after.filter((t) => !before.includes(t))).toEqual([
      'fin_full_statement',
      'fin_raw_statement',
    ]);
    expect(before.filter((t) => !after.includes(t))).toEqual([]);
    expect(await migrationCount()).toBe(13);
    const journal = await readJournal();
    const when12 = journal.entries.find((e) => e.tag === '0012_p3_fin_full_statement')!.when;
    const when11 = journal.entries.find((e) => e.tag === '0011_p3_fin_key_account')!.when;
    expect(when12).toBeGreaterThan(when11);
    const last = await q<{ created_at: string }>(
      `SELECT created_at FROM drizzle.__drizzle_migrations ORDER BY id DESC LIMIT 2`,
    );
    expect(last.map((r) => Number(r.created_at))).toEqual([when12, when11]);
  });

  it('기존 테이블의 행(주요계정·적재 기간 포함)과 구조(열·제약·인덱스)가 한 글자도 바뀌지 않는다', async () => {
    expect(await legacyRows()).toEqual(rowsBefore);
    expect(await legacyStructure()).toEqual(structureBefore);
  });

  it('두 테이블은 비어 있고 열 타입이 계획과 같다 (행은 jsonb, 코드는 고정 길이 char, 시각은 timestamptz)', async () => {
    for (const t of NEW_TABLES) expect(await q(`SELECT 1 FROM ${t}`)).toHaveLength(0);
    const shape = (cols: Awaited<ReturnType<typeof columnsOf>>) =>
      Object.fromEntries(
        cols.map((c) => [
          c.column_name,
          `${c.udt_name}${c.character_maximum_length ? `(${c.character_maximum_length})` : ''}${c.is_nullable === 'YES' ? '?' : ''}${c.column_default ? ` =${c.column_default}` : ''}`,
        ]),
      );
    expect(shape(await columnsOf('fin_full_statement'))).toEqual({
      corp_code: 'bpchar(8)',
      bsns_year: 'int2',
      reprt_code: 'bpchar(5)',
      fs_div: 'bpchar(3)',
      status: 'text',
      rcept_no: 'bpchar(14)?',
      currency: 'bpchar(3)?',
      rows: "jsonb ='[]'::jsonb",
      row_count: 'int2 =0',
      main_row_count: 'int2 =0',
      nonstandard_count: 'int2 =0',
      rejected_count: 'int2 =0',
      fetched_at: 'timestamptz?',
      attempted_at: 'timestamptz',
      consecutive_failures: 'int2 =0',
      last_error_class: 'text?',
      last_dart_status: 'text?',
      updated_at: 'timestamptz',
    });
    expect(shape(await columnsOf('fin_raw_statement'))).toEqual({
      corp_code: 'bpchar(8)',
      bsns_year: 'int2',
      reprt_code: 'bpchar(5)',
      fs_div: 'bpchar(3)',
      rcept_no: 'bpchar(14)',
      body: 'jsonb',
      body_bytes: 'int4',
      first_seen_at: 'timestamptz',
      last_seen_at: 'timestamptz',
    });
  });

  it('기본 키는 계획한 열 순서이고 CHECK 는 모두 검증된 상태이며 FK 와 보조 인덱스가 없다', async () => {
    const full = await constraintsOf('fin_full_statement');
    expect(full.find((c) => c.contype === 'p')!.def).toBe(
      'PRIMARY KEY (corp_code, bsns_year, reprt_code, fs_div)',
    );
    expect(full.filter((c) => c.contype === 'c').map((c) => c.conname)).toEqual([
      'fin_full_statement_bsns_year_chk',
      'fin_full_statement_corp_code_chk',
      'fin_full_statement_counts_chk',
      'fin_full_statement_currency_chk',
      'fin_full_statement_fs_div_chk',
      'fin_full_statement_ok_rcept_chk',
      'fin_full_statement_rcept_no_chk',
      'fin_full_statement_reprt_code_chk',
      'fin_full_statement_rows_chk',
      'fin_full_statement_status_chk',
    ]);
    const raw = await constraintsOf('fin_raw_statement');
    expect(raw.find((c) => c.contype === 'p')!.def).toBe(
      'PRIMARY KEY (corp_code, bsns_year, reprt_code, fs_div, rcept_no)',
    );
    expect(raw.filter((c) => c.contype === 'c')).toHaveLength(7);
    for (const c of [...full, ...raw]) {
      expect(c.convalidated, c.conname).toBe(true);
      expect(c.contype, c.conname).not.toBe('f'); // FK 없음
    }
    expect((await indexesOf('fin_full_statement')).map((i) => i.indexname)).toEqual([
      'fin_full_statement_pk',
    ]);
    expect((await indexesOf('fin_raw_statement')).map((i) => i.indexname)).toEqual([
      'fin_raw_statement_pk',
    ]);
    // 다른 테이블이 새 테이블을 참조하지도 않는다
    expect(
      await q(
        `SELECT conname FROM pg_constraint WHERE contype = 'f' AND confrelid IN ('fin_full_statement'::regclass, 'fin_raw_statement'::regclass)`,
      ),
    ).toHaveLength(0);
  });

  it('새 테이블에 데이터를 넣고 읽을 수 있다 (금액 문자열은 jsonb 안에서 정확히 보존, 기본값 적용)', async () => {
    await q(
      `INSERT INTO fin_full_statement (corp_code, bsns_year, reprt_code, fs_div, status, rcept_no, currency, rows, attempted_at, updated_at)
       VALUES ('00126380', 2025, '11011', 'CFS', 'ok', '20260315000123', 'KRW',
               '[{"sj":"BS","id":"ifrs-full_Assets","nm":"자산총계","detail":"-","ord":1,"amt":"9007199254740993"}]'::jsonb, now(), now())`,
    );
    expect(
      await q(
        `SELECT rows->0->>'amt' AS a, jsonb_typeof(rows->0->'amt') AS t, row_count, consecutive_failures FROM fin_full_statement`,
      ),
    ).toEqual([{ a: '9007199254740993', t: 'string', row_count: 0, consecutive_failures: 0 }]);
    await q(
      `INSERT INTO fin_raw_statement VALUES ('00126380', 2025, '11011', 'CFS', '20260315000123', '{"status":"000"}'::jsonb, 16, now(), now())`,
    );
    expect(await q(`SELECT body_bytes FROM fin_raw_statement`)).toEqual([{ body_bytes: 16 }]);
    await q(`DELETE FROM fin_full_statement`);
    await q(`DELETE FROM fin_raw_statement`);
  });

  it('새 큐/용도는 DDL 이 필요 없다: fin.fetch_full 작업과 fin_full 원장 행이 그대로 들어간다 (ADR-010)', async () => {
    await q(
      `INSERT INTO jobs (queue, status, dedupe_key, payload) VALUES ('fin.fetch_full', 'queued', 'fin.fetch_full:00126380', '{"corpCode":"00126380","reason":"manual"}'::jsonb)`,
    );
    await q(
      `INSERT INTO api_call_ledger (called_at, kst_date, endpoint, purpose, corp_code, http_status, dart_status, duration_ms)
       VALUES ('2026-12-15T00:00:00Z', '2026-12-15', 'fnlttSinglAcntAll.json', 'fin_full', '00126380', 200, '000', 70)`,
    );
    // 회사별 활성 dedupe: 같은 키의 두 번째 활성 작업은 거부된다
    await expect(
      q(
        `INSERT INTO jobs (queue, status, dedupe_key, payload) VALUES ('fin.fetch_full', 'queued', 'fin.fetch_full:00126380', '{}'::jsonb)`,
      ),
    ).rejects.toThrow(/jobs_dedupe_key_active_uq/);
    await q(`DELETE FROM jobs WHERE queue = 'fin.fetch_full'`);
    await q(`DELETE FROM api_call_ledger WHERE purpose = 'fin_full'`);
    expect(await legacyRows()).toEqual(rowsBefore);
  });

  it('마이그레이션을 다시 실행해도 변화가 없다 (멱등)', async () => {
    await runMigrations(throwawayUrl.toString(), folder0012);
    expect(await migrationCount()).toBe(13);
    expect(await legacyRows()).toEqual(rowsBefore);
    expect((await publicTables()).filter((t) => t.startsWith('fin_'))).toEqual([
      'fin_full_statement',
      'fin_key_account',
      'fin_load_period',
      'fin_raw_statement',
    ]);
  });
});

describe('P3-25 analog: 새(빈) DB 에 전체 마이그레이션', () => {
  it('0000~0013 이 적용되고(14건, 0013 지분 테이블 포함) 전체 재무제표 테이블의 열·제약·인덱스가 0011 경유 결과와 같다', async () => {
    const viaUpgrade = {
      fullColumns: await columnsOf('fin_full_statement'),
      fullConstraints: await constraintsOf('fin_full_statement'),
      fullIndexes: await indexesOf('fin_full_statement'),
      rawColumns: await columnsOf('fin_raw_statement'),
      rawConstraints: await constraintsOf('fin_raw_statement'),
      rawIndexes: await indexesOf('fin_raw_statement'),
      legacy: await legacyStructure(),
    };
    await recreateDb();
    await runMigrations(throwawayUrl.toString(), MIGRATIONS_FOLDER);
    expect(await migrationCount()).toBe(14);
    expect(await columnsOf('fin_full_statement')).toEqual(viaUpgrade.fullColumns);
    expect(await constraintsOf('fin_full_statement')).toEqual(viaUpgrade.fullConstraints);
    expect(await indexesOf('fin_full_statement')).toEqual(viaUpgrade.fullIndexes);
    expect(await columnsOf('fin_raw_statement')).toEqual(viaUpgrade.rawColumns);
    expect(await constraintsOf('fin_raw_statement')).toEqual(viaUpgrade.rawConstraints);
    expect(await indexesOf('fin_raw_statement')).toEqual(viaUpgrade.rawIndexes);
    expect(await legacyStructure()).toEqual(viaUpgrade.legacy);
  });
});

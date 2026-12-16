// P4-M1 (P4-22): 마이그레이션 0013(p4_ownership) — 0012 상태의 일회용 DB 에 기존 데이터(전체 재무제표 포함)를 넣고 0013 을 적용해
// (1) 지분 테이블 7개만 새로 생기고 (2) 기존 테이블 행·구조는 한 글자도 바뀌지 않으며 (3) 열 타입·기본 키·CHECK 가 계획과 같고
// FK·보조 인덱스가 없고 (4) 새 큐·용도는 DDL 없이 쓰이고 (5) 재실행이 멱등이며 (6) 빈 DB 에 전체 마이그레이션도 같은 구조인지 확인한다.
// 공용 테스트 DB 는 건드리지 않는다. 일회용 DB(dart_api_m0013_test)를 만들고 마지막에 지운다. 롤백 SQL 은 migration-rollback.test.ts 가 검증한다.
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool } from '@/db/client';
import { MIGRATIONS_FOLDER, runMigrations } from '@/db/migrate';
import { assertTestDatabase, getTestDatabaseUrl } from '../../support/db';

const THROWAWAY_DB = 'dart_api_m0013_test';
const NEW_TABLES = [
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

/** 0000~0012 만 담은 임시 마이그레이션 폴더 (실제 파일을 복사하고 저널만 잘라 낸다) */
async function buildFolderUpTo0012(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dart-api-m0013-'));
  await mkdir(path.join(dir, 'meta'));
  const journal = await readJournal();
  const kept = journal.entries.filter((e) => e.idx <= 12);
  expect(kept.at(-1)?.tag).toBe('0012_p3_fin_full_statement');
  expect(journal.entries.find((e) => e.idx === 13)?.tag).toBe('0013_p4_ownership');
  expect(journal.entries.at(-1)?.tag).toBe('0013_p4_ownership'); // 0013 이 최신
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
  pool = createPool(throwawayUrl.toString(), { max: 2, applicationName: 'dart-api-m0013-test' });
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
    numeric_precision: number | null;
  }>(
    `SELECT column_name, data_type, udt_name, is_nullable, column_default, character_maximum_length, numeric_precision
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
    (t) => !(NEW_TABLES as readonly string[]).includes(t),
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
/** 열 요약: "타입(길이)? =기본값" */
const shape = (cols: Awaited<ReturnType<typeof columnsOf>>) =>
  Object.fromEntries(
    cols.map((c) => [
      c.column_name,
      `${c.udt_name}${c.character_maximum_length ? `(${c.character_maximum_length})` : ''}${c.is_nullable === 'YES' ? '?' : ''}${c.column_default ? ` =${c.column_default}` : ''}`,
    ]),
  );

beforeAll(async () => {
  assertTestDatabase(throwawayUrl.toString());
  admin = createPool(adminUrl.toString(), { max: 1, applicationName: 'dart-api-m0013-admin' });
  folder0012 = await buildFolderUpTo0012();
  await admin.query(`DROP DATABASE IF EXISTS ${THROWAWAY_DB} WITH (FORCE)`);
});

afterAll(async () => {
  await pool?.end().catch(() => undefined);
  await admin?.query(`DROP DATABASE IF EXISTS ${THROWAWAY_DB} WITH (FORCE)`).catch(() => undefined);
  await admin?.end();
  if (folder0012) await rm(folder0012, { recursive: true, force: true });
});

/** 0012 스키마에 기존 데이터를 넣는다: 회사, 작업(여러 큐), 호출 원장, 주요계정, 전체 재무제표, system_state */
async function seed0012() {
  await q(
    `INSERT INTO corp (corp_code, corp_name, stock_code) VALUES ('00126380', '삼성전자', '005930'), ('00164779', 'SK하이닉스', '000660')`,
  );
  await q(
    `INSERT INTO jobs (queue, status, dedupe_key, payload) VALUES
       ('master.sync', 'queued', 'master.sync', '{"reason":"manual"}'::jsonb),
       ('fin.fetch_full', 'queued', 'fin.fetch_full:00126380', '{"corpCode":"00126380","reason":"manual"}'::jsonb),
       ('poll.run', 'succeeded', NULL, '{"kind":"manual"}'::jsonb)`,
  );
  await q(
    `INSERT INTO api_call_ledger (called_at, kst_date, endpoint, purpose, http_status, dart_status, duration_ms)
     VALUES ('2026-12-01T00:00:00Z', '2026-12-01', 'list.json', 'poll', 200, '000', 12),
            ('2026-12-01T00:00:01Z', '2026-12-01', 'fnlttSinglAcntAll.json', 'fin_full', 200, '000', 70)`,
  );
  await q(
    `INSERT INTO fin_full_statement (corp_code, bsns_year, reprt_code, fs_div, status, rcept_no, currency, rows, attempted_at, updated_at)
     VALUES ('00126380', 2025, '11011', 'CFS', 'ok', '20260315000123', 'KRW',
             '[{"sj":"BS","id":"ifrs-full_Assets","nm":"자산총계","detail":"-","ord":1,"amt":"9007199254740993"}]'::jsonb, now(), now())`,
  );
  await q(
    `INSERT INTO system_state (key, value, updated_at) VALUES ('seed', '{"a":1}'::jsonb, '2026-12-01T00:00:00Z')`,
  );
}

const legacyRows = async () => ({
  corp: await q(`SELECT * FROM corp ORDER BY corp_code`),
  jobs: await q(`SELECT * FROM jobs ORDER BY id`),
  ledger: await q(`SELECT * FROM api_call_ledger ORDER BY id`),
  full: await q(`SELECT * FROM fin_full_statement ORDER BY corp_code`),
  state: await q(`SELECT * FROM system_state ORDER BY key`),
});

const INS_PERIOD = `INSERT INTO own_period_report (corp_code, source, bsns_year, reprt_code, status, attempted_at, updated_at)
  VALUES ('00126380', 'hyslr', 2025, '11011', 'failed', now(), now())`;

describe('P4-22: 0012 상태 + 기존 데이터 → 0013 적용', () => {
  let rowsBefore: Awaited<ReturnType<typeof legacyRows>>;
  let structureBefore: Record<string, unknown>;

  beforeAll(async () => {
    await recreateDb();
    await runMigrations(throwawayUrl.toString(), folder0012);
    await seed0012();
    rowsBefore = await legacyRows();
    structureBefore = await legacyStructure();
  });

  it('선행 확인: 0012 에는 지분 테이블이 없고 이력은 13건이며 시드 행이 있다', async () => {
    for (const t of NEW_TABLES) expect(await hasTable(t), t).toBe(false);
    expect(await migrationCount()).toBe(13);
    expect(rowsBefore.corp).toHaveLength(2);
    expect(rowsBefore.jobs).toHaveLength(3);
    expect(rowsBefore.full).toHaveLength(1);
  });

  it('0013 적용: 새 테이블 7개만 생기고 이력은 14건이며 마지막 행이 저널 0013 when 이다', async () => {
    const before = await publicTables();
    await runMigrations(throwawayUrl.toString(), MIGRATIONS_FOLDER);
    const after = await publicTables();
    expect(after.filter((t) => !before.includes(t))).toEqual([...NEW_TABLES]);
    expect(before.filter((t) => !after.includes(t))).toEqual([]);
    expect(await migrationCount()).toBe(14);
    const journal = await readJournal();
    const when13 = journal.entries.find((e) => e.tag === '0013_p4_ownership')!.when;
    const when12 = journal.entries.find((e) => e.tag === '0012_p3_fin_full_statement')!.when;
    expect(when13).toBeGreaterThan(when12);
    const last = await q<{ created_at: string }>(
      `SELECT created_at FROM drizzle.__drizzle_migrations ORDER BY id DESC LIMIT 2`,
    );
    expect(last.map((r) => Number(r.created_at))).toEqual([when13, when12]);
  });

  it('기존 테이블의 행(전체 재무제표·system_state 포함)과 구조(열·제약·인덱스)가 한 글자도 바뀌지 않는다', async () => {
    expect(await legacyRows()).toEqual(rowsBefore);
    expect(await legacyStructure()).toEqual(structureBefore);
  });

  it('새 테이블은 모두 비어 있다 (백필·데이터 변경 없음)', async () => {
    for (const t of NEW_TABLES) expect(await q(`SELECT 1 FROM ${t}`), t).toHaveLength(0);
  });

  it('열 타입이 계획과 같다: 지분 수는 bigint, 지분율은 제한 없는 numeric, 원문은 jsonb, 코드는 고정 길이 char, 시각은 timestamptz', async () => {
    expect(shape(await columnsOf('own_major_holding'))).toEqual({
      corp_code: 'bpchar(8)',
      rcept_no: 'bpchar(14)',
      rcept_dt: 'date',
      report_tp: 'text?',
      repror: 'text',
      repror_key: 'text',
      stkqy: 'int8?',
      stkqy_irds: 'int8?',
      stkrt: 'numeric?',
      stkrt_irds: 'numeric?',
      ctr_stkqy: 'int8?',
      ctr_stkrt: 'numeric?',
      report_resn: 'text?',
      rejected_fields: 'int2 =0',
      raw: 'jsonb',
      superseded_at: 'timestamptz?',
      first_seen_at: 'timestamptz',
      updated_at: 'timestamptz',
    });
    expect(shape(await columnsOf('own_filing_meta'))).toEqual({
      corp_code: 'bpchar(8)',
      rcept_no: 'bpchar(14)',
      rcept_dt: 'date',
      report_nm: 'text',
      base_report_nm: 'text',
      is_amendment: 'bool',
      flr_nm: 'text?',
      superseded_at: 'timestamptz?',
      first_seen_at: 'timestamptz',
      updated_at: 'timestamptz',
    });
    expect(shape(await columnsOf('own_source_state'))).toEqual({
      corp_code: 'bpchar(8)',
      source: 'text',
      status: 'text',
      row_count: 'int4 =0',
      rejected_count: 'int4 =0',
      fetched_at: 'timestamptz?',
      attempted_at: 'timestamptz',
      consecutive_failures: 'int2 =0',
      last_error_class: 'text?',
      last_dart_status: 'text?',
      updated_at: 'timestamptz',
    });
    expect(shape(await columnsOf('own_period_report'))).toEqual({
      corp_code: 'bpchar(8)',
      source: 'text',
      bsns_year: 'int2',
      reprt_code: 'bpchar(5)',
      status: 'text',
      rcept_no: 'bpchar(14)?',
      stlm_dt: 'date?',
      row_count: 'int2 =0',
      rejected_count: 'int2 =0',
      content_sha256: 'bpchar(64)?',
      fetched_at: 'timestamptz?',
      attempted_at: 'timestamptz',
      consecutive_failures: 'int2 =0',
      last_error_class: 'text?',
      last_dart_status: 'text?',
      updated_at: 'timestamptz',
    });
    expect(shape(await columnsOf('own_holder'))).toEqual({
      corp_code: 'bpchar(8)',
      bsns_year: 'int2',
      reprt_code: 'bpchar(5)',
      seq: 'int2',
      rcept_no: 'bpchar(14)',
      nm: 'text',
      nm_key: 'text',
      relate: 'text?',
      stock_knd: 'text?',
      is_total: 'bool',
      bsis_posesn_stock_co: 'int8?',
      bsis_posesn_stock_qota_rt: 'numeric?',
      trmend_posesn_stock_co: 'int8?',
      trmend_posesn_stock_qota_rt: 'numeric?',
      rm: 'text?',
      raw: 'jsonb',
    });
    expect(shape(await columnsOf('own_holder_change'))).toEqual({
      corp_code: 'bpchar(8)',
      bsns_year: 'int2',
      reprt_code: 'bpchar(5)',
      seq: 'int2',
      rcept_no: 'bpchar(14)',
      change_on: 'date?',
      mxmm_shrholdr_nm: 'text?',
      posesn_stock_co: 'int8?',
      qota_rt: 'numeric?',
      change_cause: 'text?',
      rm: 'text?',
      raw: 'jsonb',
    });
    expect(shape(await columnsOf('own_share_total'))).toEqual({
      corp_code: 'bpchar(8)',
      bsns_year: 'int2',
      reprt_code: 'bpchar(5)',
      seq: 'int2',
      rcept_no: 'bpchar(14)',
      se: 'text',
      isu_stock_totqy: 'int8?',
      now_to_isu_stock_totqy: 'int8?',
      now_to_dcrs_stock_totqy: 'int8?',
      redc: 'int8?',
      profit_incnr: 'int8?',
      rdmstk_repy: 'int8?',
      etc: 'int8?',
      istc_totqy: 'int8?',
      tesstk_co: 'int8?',
      distb_stock_co: 'int8?',
      raw: 'jsonb',
    });
    // numeric 에는 자릿수 제한이 없다 (정밀도·스케일 미지정)
    const numerics = await q<{
      table_name: string;
      column_name: string;
      numeric_precision: number | null;
      numeric_scale: number | null;
    }>(
      `SELECT table_name, column_name, numeric_precision, numeric_scale FROM information_schema.columns
        WHERE table_schema='public' AND table_name LIKE 'own\\_%' AND data_type = 'numeric'`,
    );
    expect(numerics.length).toBe(6);
    for (const n of numerics) {
      expect(n.numeric_precision, `${n.table_name}.${n.column_name}`).toBeNull();
      expect(n.numeric_scale).toBeNull();
    }
    // 부동소수점 열이 없다
    expect(
      await q(
        `SELECT table_name, column_name FROM information_schema.columns
          WHERE table_schema='public' AND table_name LIKE 'own\\_%' AND data_type IN ('real', 'double precision')`,
      ),
    ).toEqual([]);
  });

  it('기본 키는 계획한 열 순서이고 CHECK 는 모두 검증된 상태이며 FK 와 보조 인덱스가 없다', async () => {
    const pk: Record<string, string> = {
      own_filing_meta: 'PRIMARY KEY (corp_code, rcept_no)',
      own_holder: 'PRIMARY KEY (corp_code, bsns_year, reprt_code, seq)',
      own_holder_change: 'PRIMARY KEY (corp_code, bsns_year, reprt_code, seq)',
      own_major_holding: 'PRIMARY KEY (corp_code, rcept_no)',
      own_period_report: 'PRIMARY KEY (corp_code, source, bsns_year, reprt_code)',
      own_share_total: 'PRIMARY KEY (corp_code, bsns_year, reprt_code, seq)',
      own_source_state: 'PRIMARY KEY (corp_code, source)',
    };
    for (const t of NEW_TABLES) {
      const cons = await constraintsOf(t);
      expect(cons.find((c) => c.contype === 'p')!.def, t).toBe(pk[t]);
      expect(cons.find((c) => c.contype === 'p')!.conname).toBe(`${t}_pk`);
      for (const c of cons) {
        expect(c.convalidated, c.conname).toBe(true);
        expect(c.contype, c.conname).not.toBe('f'); // FK 없음
      }
      expect(
        (await indexesOf(t)).map((i) => i.indexname),
        t,
      ).toEqual([`${t}_pk`]);
    }
    expect(
      (await constraintsOf('own_period_report'))
        .filter((c) => c.contype === 'c')
        .map((c) => c.conname),
    ).toEqual([
      'own_period_report_bsns_year_chk',
      'own_period_report_corp_code_chk',
      'own_period_report_counts_chk',
      'own_period_report_dart_status_chk',
      'own_period_report_error_class_chk',
      'own_period_report_ok_chk',
      'own_period_report_rcept_no_chk',
      'own_period_report_reprt_code_chk',
      'own_period_report_sha_chk',
      'own_period_report_source_chk',
      'own_period_report_status_chk',
    ]);
    // 다른 테이블이 새 테이블을 참조하지도 않는다
    expect(
      await q(
        `SELECT conname FROM pg_constraint WHERE contype = 'f' AND confrelid = ANY (ARRAY(SELECT ('public.' || t)::regclass FROM unnest($1::text[]) t))`,
        [[...NEW_TABLES]],
      ),
    ).toHaveLength(0);
  });

  it('CHECK 가 실제로 거부한다: 잘못된 코드·접수번호·출처·상태·reprt_code·연도·sha·오류 형식', async () => {
    const bad = (text: string, re: RegExp) => expect(q(text)).rejects.toThrow(re);
    const P = `INSERT INTO own_period_report (corp_code, source, bsns_year, reprt_code, status, attempted_at, updated_at, rcept_no, content_sha256, last_error_class, last_dart_status) VALUES `;
    await bad(
      `${P}('1234567', 'hyslr', 2025, '11011', 'failed', now(), now(), NULL, NULL, NULL, NULL)`,
      /corp_code_chk|value too long/,
    );
    await bad(
      `${P}('0012638a', 'hyslr', 2025, '11011', 'failed', now(), now(), NULL, NULL, NULL, NULL)`,
      /corp_code_chk/,
    );
    await bad(
      `${P}('00126380', 'majorstock', 2025, '11011', 'failed', now(), now(), NULL, NULL, NULL, NULL)`,
      /source_chk/,
    );
    await bad(
      `${P}('00126380', 'hyslr', 2025, '11011', 'weird', now(), now(), NULL, NULL, NULL, NULL)`,
      /status_chk/,
    );
    await bad(
      `${P}('00126380', 'hyslr', 2025, '11010', 'failed', now(), now(), NULL, NULL, NULL, NULL)`,
      /reprt_code_chk/,
    );
    await bad(
      `${P}('00126380', 'hyslr', 1999, '11011', 'failed', now(), now(), NULL, NULL, NULL, NULL)`,
      /bsns_year_chk/,
    );
    await bad(
      `${P}('00126380', 'hyslr', 2025, '11011', 'failed', now(), now(), '1234', NULL, NULL, NULL)`,
      /rcept_no_chk/,
    );
    await bad(
      `${P}('00126380', 'hyslr', 2025, '11011', 'failed', now(), now(), NULL, 'ZZ', NULL, NULL)`,
      /sha_chk|value too long/,
    );
    await bad(
      `${P}('00126380', 'hyslr', 2025, '11011', 'failed', now(), now(), NULL, NULL, 'Bad Class', NULL)`,
      /error_class_chk/,
    );
    await bad(
      `${P}('00126380', 'hyslr', 2025, '11011', 'failed', now(), now(), NULL, NULL, NULL, '21')`,
      /dart_status_chk/,
    );
    // ok 상태는 접수번호·sha 가 모두 있어야 한다
    await bad(
      `${P}('00126380', 'hyslr', 2025, '11011', 'ok', now(), now(), NULL, NULL, NULL, NULL)`,
      /ok_chk/,
    );
    await bad(
      `INSERT INTO own_source_state (corp_code, source, status, attempted_at, updated_at) VALUES ('00126380', 'hyslr', 'ok', now(), now())`,
      /source_chk/,
    );
    await bad(
      `INSERT INTO own_source_state (corp_code, source, status, attempted_at, updated_at, row_count) VALUES ('00126380', 'majorstock', 'ok', now(), now(), -1)`,
      /counts_chk/,
    );
    await bad(
      `INSERT INTO own_major_holding (corp_code, rcept_no, rcept_dt, repror, repror_key, raw, first_seen_at, updated_at) VALUES ('00126380', '20260315000123', '2026-03-15', 'x', 'x', '[]'::jsonb, now(), now())`,
      /raw_chk/,
    );
    await bad(
      `INSERT INTO own_major_holding (corp_code, rcept_no, rcept_dt, repror, repror_key, raw, first_seen_at, updated_at, report_resn) VALUES ('00126380', '20260315000123', '2026-03-15', 'x', 'x', '{}'::jsonb, now(), now(), repeat('가', 2001))`,
      /report_resn_chk/,
    );
    await bad(
      `INSERT INTO own_holder (corp_code, bsns_year, reprt_code, seq, rcept_no, nm, nm_key, is_total, raw) VALUES ('00126380', 2025, '11011', -1, '20260315000123', 'a', 'a', false, '{}'::jsonb)`,
      /seq_chk/,
    );
    // 올바른 행은 들어간다 (no_data 는 접수번호·sha 없이, ok 는 둘 다 있어야 한다)
    await q(
      `${P}('00126380', 'hyslr', 2025, '11011', 'no_data', now(), now(), NULL, NULL, NULL, NULL)`,
    );
    await q(
      `${P}('00126380', 'hyslr_chg', 2025, '11011', 'ok', now(), now(), '20260315000123', repeat('a', 64), NULL, NULL)`,
    );
    await q(
      `${P}('00126380', 'stock_tot', 2025, '11011', 'failed', now(), now(), NULL, NULL, 'dart_db_error', '503')`,
    );
    await q(`DELETE FROM own_period_report`);
  });

  it('정확한 값 보존: 9007199254740993 같은 큰 정수는 bigint 로, 소수는 numeric 으로 손실 없이 저장·조회된다 (0 으로 바뀌지 않는다)', async () => {
    await q(
      `INSERT INTO own_major_holding (corp_code, rcept_no, rcept_dt, repror, repror_key, stkqy, stkrt, stkqy_irds, raw, first_seen_at, updated_at)
       VALUES ('00126380', '20260315000123', '2026-03-15', '홍길동', '홍길동', 9007199254740993, 12.3400, NULL, '{"stkrt":"12.3400"}'::jsonb, now(), now())`,
    );
    expect(
      await q(
        `SELECT stkqy::text AS qy, stkrt::text AS rt, stkqy_irds, raw->>'stkrt' AS raw_rt, rejected_fields FROM own_major_holding`,
      ),
    ).toEqual([
      {
        qy: '9007199254740993',
        rt: '12.3400',
        stkqy_irds: null,
        raw_rt: '12.3400',
        rejected_fields: 0,
      },
    ]);
    await q(`DELETE FROM own_major_holding`);
  });

  it('새 큐/용도는 DDL 이 필요 없다: ownership.refresh 작업과 ownership 원장 행이 그대로 들어가고 회사별 활성 dedupe 가 걸린다', async () => {
    await q(
      `INSERT INTO jobs (queue, status, dedupe_key, payload) VALUES ('ownership.refresh', 'queued', 'ownership.refresh:00126380', '{"corpCode":"00126380","reason":"manual"}'::jsonb)`,
    );
    await q(
      `INSERT INTO api_call_ledger (called_at, kst_date, endpoint, purpose, corp_code, http_status, dart_status, duration_ms)
       VALUES ('2026-12-15T00:00:00Z', '2026-12-15', 'majorstock.json', 'ownership', '00126380', 200, '000', 70)`,
    );
    await expect(
      q(
        `INSERT INTO jobs (queue, status, dedupe_key, payload) VALUES ('ownership.refresh', 'queued', 'ownership.refresh:00126380', '{}'::jsonb)`,
      ),
    ).rejects.toThrow(/jobs_dedupe_key_active_uq/);
    // 다른 회사는 따로 들어간다
    await q(
      `INSERT INTO jobs (queue, status, dedupe_key, payload) VALUES ('ownership.refresh', 'queued', 'ownership.refresh:00164779', '{}'::jsonb)`,
    );
    await q(`DELETE FROM jobs WHERE queue = 'ownership.refresh'`);
    await q(`DELETE FROM api_call_ledger WHERE purpose = 'ownership'`);
    expect(await legacyRows()).toEqual(rowsBefore);
  });

  it('system_state 에 ownership_run 키를 DDL 없이 저장할 수 있다', async () => {
    await q(
      `INSERT INTO system_state (key, value, updated_at) VALUES ('ownership_run', '{"outcome":"completed"}'::jsonb, now())`,
    );
    expect(
      await q(`SELECT value->>'outcome' AS o FROM system_state WHERE key = 'ownership_run'`),
    ).toEqual([{ o: 'completed' }]);
    await q(`DELETE FROM system_state WHERE key = 'ownership_run'`);
    expect(await legacyRows()).toEqual(rowsBefore);
  });

  it('마이그레이션을 다시 실행해도 변화가 없다 (멱등)', async () => {
    await q(INS_PERIOD); // 새 테이블 데이터도 재실행에 영향받지 않아야 한다
    await runMigrations(throwawayUrl.toString(), MIGRATIONS_FOLDER);
    expect(await migrationCount()).toBe(14);
    expect(await legacyRows()).toEqual(rowsBefore);
    expect(await q(`SELECT count(*)::int AS n FROM own_period_report`)).toEqual([{ n: 1 }]);
    expect((await publicTables()).filter((t) => t.startsWith('own_'))).toEqual([...NEW_TABLES]);
    await q(`DELETE FROM own_period_report`);
  });
});

describe('P4-22: 새(빈) DB 에 전체 마이그레이션', () => {
  it('0000~0013 이 적용되고(14건) 지분 테이블의 열·제약·인덱스가 0012 경유 결과와 같다', async () => {
    const viaUpgrade: Record<string, unknown> = {};
    for (const t of NEW_TABLES) {
      viaUpgrade[t] = {
        columns: await columnsOf(t),
        constraints: await constraintsOf(t),
        indexes: await indexesOf(t),
      };
    }
    const legacy = await legacyStructure();
    await recreateDb();
    await runMigrations(throwawayUrl.toString(), MIGRATIONS_FOLDER);
    expect(await migrationCount()).toBe(14);
    for (const t of NEW_TABLES) {
      expect(
        {
          columns: await columnsOf(t),
          constraints: await constraintsOf(t),
          indexes: await indexesOf(t),
        },
        t,
      ).toEqual(viaUpgrade[t]);
    }
    expect(await legacyStructure()).toEqual(legacy);
  });
});

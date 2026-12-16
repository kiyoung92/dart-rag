// P2-M2 M2-1: 마이그레이션 0008(p2_chunks) — 0007 상태의 일회용 DB 에 queued·failed·waiting_source 보고서를 넣고 0008 을 적용해
// (1) 기존 report 행과 상태가 그대로이고 새 색인 열은 모두 NULL 이며 (2) report_chunk 테이블·제약·인덱스가 생기고
// (3) 새 CHECK 가 기존 행에 대해 유효하며 (4) 재실행이 멱등이고 (5) 빈 DB 에 전체 마이그레이션도 같은 결과인지 확인한다.
// 공용 테스트 DB 는 건드리지 않는다. 일회용 DB(dart_api_m0008_test)를 만들고 마지막에 지운다.
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool } from '@/db/client';
import { MIGRATIONS_FOLDER, runMigrations } from '@/db/migrate';
import { assertTestDatabase, getTestDatabaseUrl } from '../../support/db';

const THROWAWAY_DB = 'dart_api_m0008_test';

const baseUrl = new URL(getTestDatabaseUrl());
const adminUrl = new URL(baseUrl);
adminUrl.pathname = '/postgres';
const throwawayUrl = new URL(baseUrl);
throwawayUrl.pathname = `/${THROWAWAY_DB}`;

let admin: pg.Pool;
let pool: pg.Pool | undefined;
let folder0007: string;

const NOS = {
  queued: '20260301000001',
  failed: '20260301000002',
  waiting: '20260301000003',
  superseded: '20260301000004',
} as const;

/** 0000~0007 만 담은 임시 마이그레이션 폴더 (실제 파일을 복사하고 저널만 잘라 낸다) */
async function buildFolderUpTo0007(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dart-api-m0008-'));
  await mkdir(path.join(dir, 'meta'));
  const journal = JSON.parse(
    await readFile(path.join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
  ) as { entries: Array<{ idx: number; tag: string }> };
  const kept = journal.entries.filter((e) => e.idx <= 7);
  expect(kept.at(-1)?.tag).toBe('0007_p2_reports');
  expect(journal.entries.find((e) => e.idx === 8)?.tag).toBe('0008_p2_chunks');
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
  pool = createPool(throwawayUrl.toString(), { max: 2, applicationName: 'dart-api-m0008-test' });
}

const q = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
  (await pool!.query(text, params)).rows as T[];
const migrationCount = async () =>
  Number((await q<{ n: string }>(`SELECT count(*) AS n FROM drizzle.__drizzle_migrations`))[0]!.n);
const hasTable = async (name: string) =>
  (await q<{ r: string | null }>(`SELECT to_regclass($1)::text AS r`, [`public.${name}`]))[0]!.r !==
  null;
const reportColumns = async () =>
  (
    await q<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='report'`,
    )
  ).map((c) => c.column_name);

beforeAll(async () => {
  assertTestDatabase(throwawayUrl.toString());
  admin = createPool(adminUrl.toString(), { max: 1, applicationName: 'dart-api-m0008-admin' });
  folder0007 = await buildFolderUpTo0007();
  await admin.query(`DROP DATABASE IF EXISTS ${THROWAWAY_DB} WITH (FORCE)`);
});

afterAll(async () => {
  await pool?.end().catch(() => undefined);
  await admin?.query(`DROP DATABASE IF EXISTS ${THROWAWAY_DB} WITH (FORCE)`).catch(() => undefined);
  await admin?.end();
  if (folder0007) await rm(folder0007, { recursive: true, force: true });
});

/** 0007 스키마에 보고서 4건(대기·실패·원문 대기·대체됨)과 작업을 넣는다 */
async function seed0007() {
  await q(
    `INSERT INTO corp (corp_code, corp_name, stock_code) VALUES ('00126380', '삼성전자', '005930')`,
  );
  const cols = `(rcept_no, corp_code, corp_name, report_nm, base_report_nm, category, classifier_version, rcept_dt, first_seen_at, raw, origin, is_backfill)`;
  for (const no of Object.values(NOS)) {
    await q(
      `INSERT INTO filing ${cols} VALUES ($1, '00126380', '삼성전자', '사업보고서 (2024.12)', '사업보고서', 'periodic_report', 1, '2026-03-01', '2026-03-01T00:00:00Z', '{}'::jsonb, 'report_discovery', true)`,
      [no],
    );
    await q(`INSERT INTO filing_document (rcept_no, status) VALUES ($1, 'fetched')`, [no]);
  }
  const rep = (no: string, period: string, current: boolean, status: string, err: string | null) =>
    q(
      `INSERT INTO report (rcept_no, corp_code, fiscal_period, is_current, index_status, error_code, discovered_at, updated_at)
       VALUES ($1, '00126380', $2, $3, $4, $5, '2026-03-01T00:00:00Z', '2026-03-01T00:00:00Z')`,
      [no, period, current, status, err],
    );
  await rep(NOS.queued, '2024.12', true, 'queued', null);
  await rep(NOS.failed, '2023.12', true, 'failed', 'dart_013');
  await rep(NOS.waiting, '2022.12', true, 'waiting_source', null);
  await rep(NOS.superseded, '2021.12', false, 'queued', null);
  await q(
    `INSERT INTO jobs (queue, status, dedupe_key, payload, priority) VALUES ('summary.generate', 'queued', 'summary:1', '{"rceptNo":"20260301000001"}'::jsonb, 0)`,
  );
}

describe('M2-1: 0007 상태 + 기존 보고서 → 0008 적용', () => {
  let reportsBefore: Array<Record<string, unknown>>;

  beforeAll(async () => {
    await recreateDb();
    await runMigrations(throwawayUrl.toString(), folder0007);
    await seed0007();
    reportsBefore = await q(
      `SELECT id, rcept_no, corp_code, fiscal_period, is_current, index_status, error_code, discovered_at, updated_at FROM report ORDER BY id`,
    );
  });

  it('선행 확인: 0007 에는 report_chunk 와 색인 열이 없고 이력은 8건이다', async () => {
    expect(await hasTable('report_chunk')).toBe(false);
    const cols = await reportColumns();
    for (const c of ['chunk_count', 'chunker_version', 'embed_model', 'indexed_at']) {
      expect(cols).not.toContain(c);
    }
    expect(await migrationCount()).toBe(8);
    expect(reportsBefore).toHaveLength(4);
  });

  it('0008 적용: 기존 report 행·상태는 그대로이고 새 색인 열 4개는 모두 NULL 이다', async () => {
    await runMigrations(throwawayUrl.toString(), MIGRATIONS_FOLDER);
    // P2-M3: 전체 폴더 적용에는 0009_p2_qa 도, P2-M5 이월: 0010_p2_drop_chunk_trgm 도, P3-M1: 0011_p3_fin_key_account 도, P3-M3: 0012_p3_fin_full_statement 도, P4-M1: 0013_p4_ownership 도
    // 포함되어 이력이 9 → 14건이다 (0008 의 효과 검증은 그대로)
    expect(await migrationCount()).toBe(14);
    expect(
      await q(
        `SELECT id, rcept_no, corp_code, fiscal_period, is_current, index_status, error_code, discovered_at, updated_at FROM report ORDER BY id`,
      ),
    ).toEqual(reportsBefore);
    const cols = await reportColumns();
    for (const c of ['chunk_count', 'chunker_version', 'embed_model', 'indexed_at']) {
      expect(cols).toContain(c);
    }
    expect(
      await q(
        `SELECT count(*)::int AS n FROM report WHERE chunk_count IS NOT NULL OR chunker_version IS NOT NULL OR embed_model IS NOT NULL OR indexed_at IS NOT NULL`,
      ),
    ).toEqual([{ n: 0 }]);
    const types = await q<{ column_name: string; data_type: string; is_nullable: string }>(
      `SELECT column_name, data_type, is_nullable FROM information_schema.columns
        WHERE table_schema='public' AND table_name='report'
          AND column_name IN ('chunk_count','chunker_version','embed_model','indexed_at') ORDER BY column_name`,
    );
    expect(types).toEqual([
      { column_name: 'chunk_count', data_type: 'integer', is_nullable: 'YES' },
      { column_name: 'chunker_version', data_type: 'smallint', is_nullable: 'YES' },
      { column_name: 'embed_model', data_type: 'text', is_nullable: 'YES' },
      { column_name: 'indexed_at', data_type: 'timestamp with time zone', is_nullable: 'YES' },
    ]);
  });

  it('작업·다른 테이블은 그대로다 (summary.generate 작업 1건)', async () => {
    expect(await q(`SELECT count(*)::int AS n FROM jobs`)).toEqual([{ n: 1 }]);
    expect(await q(`SELECT count(*)::int AS n FROM filing_document`)).toEqual([{ n: 4 }]);
  });

  it('report_chunk 가 비어 있고 vector(1024) 열과 PK 가 있으며 trigram GIN 인덱스는 0010 이 지운다', async () => {
    expect(await hasTable('report_chunk')).toBe(true);
    expect(await q(`SELECT count(*)::int AS n FROM report_chunk`)).toEqual([{ n: 0 }]);
    expect(
      await q<{ t: string }>(
        `SELECT format_type(atttypid, atttypmod) AS t FROM pg_attribute WHERE attrelid = 'report_chunk'::regclass AND attname = 'embedding'`,
      ),
    ).toEqual([{ t: 'vector(1024)' }]);
    const idx = await q<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'report_chunk' ORDER BY indexname`,
    );
    // P2-M5 이월(0010): 전체 폴더 적용은 0010 이 본문 trgm GIN 인덱스를 지운다 (0008 이 만든 것은 migration-0010.test.ts 가 확인)
    expect(idx.map((i) => i.indexname)).toEqual(['report_chunk_report_id_chunk_no_pk']);
    expect(idx.some((i) => /gin_trgm_ops|report_chunk_body_trgm_idx/.test(i.indexdef))).toBe(false);
    expect(idx.some((i) => /hnsw|ivfflat/i.test(i.indexdef))).toBe(false);
  });

  it('새 CHECK 제약이 검증된 상태(convalidated)로 있다', async () => {
    const cons = await q<{ conname: string; convalidated: boolean }>(
      `SELECT conname, convalidated FROM pg_constraint WHERE conname IN ('report_ready_chk', 'report_chunk_count_chk', 'report_chunk_embedding_chk', 'report_chunk_report_id_report_id_fk')`,
    );
    expect(cons.map((c) => c.conname).sort()).toEqual([
      'report_chunk_count_chk',
      'report_chunk_embedding_chk',
      'report_chunk_report_id_report_id_fk',
      'report_ready_chk',
    ]);
    expect(cons.every((c) => c.convalidated)).toBe(true);
  });

  it('기존 보고서가 마이그레이션 직후에도 색인 작업 대상 상태 전이를 받는다 (queued → indexing 갱신 허용, ready 는 메타데이터 필요)', async () => {
    await q(`UPDATE report SET index_status = 'indexing' WHERE rcept_no = $1`, [NOS.queued]);
    await expect(
      pool!.query(`UPDATE report SET index_status = 'ready' WHERE rcept_no = $1`, [NOS.queued]),
    ).rejects.toMatchObject({ code: '23514' });
    await q(
      `UPDATE report SET index_status = 'ready', chunk_count = 0, embed_model = 'bge-m3', indexed_at = now() WHERE rcept_no = $1`,
      [NOS.queued],
    );
    expect(await q(`SELECT index_status FROM report WHERE rcept_no = $1`, [NOS.queued])).toEqual([
      { index_status: 'ready' },
    ]);
  });

  it('마이그레이션을 다시 실행해도 변화가 없다 (멱등)', async () => {
    await runMigrations(throwawayUrl.toString(), MIGRATIONS_FOLDER);
    expect(await migrationCount()).toBe(14); // P2-M3: 0009, P2-M5 이월: 0010, P3-M1: 0011, P3-M3: 0012, P4-M1: 0013 포함
    expect(await q(`SELECT count(*)::int AS n FROM report`)).toEqual([{ n: 4 }]);
  });

  it('이력에서 0008 행의 created_at 이 저널 0008 when 이고 0007 when 보다 크며 바로 다음 행이 0009, 마지막 행이 0013 이다', async () => {
    const journal = JSON.parse(
      await readFile(path.join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
    ) as { entries: Array<{ tag: string; when: number }> };
    const when8 = journal.entries.find((e) => e.tag === '0008_p2_chunks')!.when;
    const when7 = journal.entries.find((e) => e.tag === '0007_p2_reports')!.when;
    expect(when8).toBeGreaterThan(when7);
    const when9 = journal.entries.find((e) => e.tag === '0009_p2_qa')!.when;
    expect(when9).toBeGreaterThan(when8);
    const when10 = journal.entries.find((e) => e.tag === '0010_p2_drop_chunk_trgm')!.when;
    expect(when10).toBeGreaterThan(when9);
    const when11 = journal.entries.find((e) => e.tag === '0011_p3_fin_key_account')!.when;
    expect(when11).toBeGreaterThan(when10);
    const when12 = journal.entries.find((e) => e.tag === '0012_p3_fin_full_statement')!.when;
    expect(when12).toBeGreaterThan(when11);
    const when13 = journal.entries.find((e) => e.tag === '0013_p4_ownership')!.when;
    expect(when13).toBeGreaterThan(when12);
    const hist = await q<{ created_at: string }>(
      `SELECT created_at FROM drizzle.__drizzle_migrations ORDER BY id DESC LIMIT 6`,
    );
    // P4-M1: 마지막 행은 0013, 그 앞이 0012, 0011, 0010, 0009, 0008 이다
    expect(hist.map((h) => Number(h.created_at))).toEqual([
      when13,
      when12,
      when11,
      when10,
      when9,
      when8,
    ]);
  });
});

describe('M2-1: 새(빈) DB 에 전체 마이그레이션', () => {
  it('0000~0013 이 적용되고 report_chunk·색인 열이 있다 (P2-M3: 0009, P2-M5 이월: 0010, P3-M1: 0011, P3-M3: 0012, P4-M1: 0013 포함 14건)', async () => {
    await recreateDb();
    await runMigrations(throwawayUrl.toString(), MIGRATIONS_FOLDER);
    expect(await migrationCount()).toBe(14);
    expect(await hasTable('report_chunk')).toBe(true);
    expect(await reportColumns()).toEqual(
      expect.arrayContaining(['chunk_count', 'chunker_version', 'embed_model', 'indexed_at']),
    );
  });
});

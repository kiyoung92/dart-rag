// P2-M5 이월 (ADR-082): 마이그레이션 0010(p2_drop_chunk_trgm) — 0009 상태의 일회용 DB 에 보고서·청크를 넣고 0010 을 적용해
// (1) report_chunk 본문 trgm GIN 인덱스만 사라지고 기본 키·CHECK·FK 는 그대로이며 (2) 청크 행이 한 글자도 바뀌지 않고
// (3) pg_trgm 확장과 corp_name_trgm_idx 는 남고 (4) 재실행이 멱등이며 (5) 빈 DB 에 전체 마이그레이션도 같은 인덱스 집합인지 확인한다.
// 공용 테스트 DB 는 건드리지 않는다. 일회용 DB(dart_api_m0010_test)를 만들고 마지막에 지운다.
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool } from '@/db/client';
import { MIGRATIONS_FOLDER, runMigrations } from '@/db/migrate';
import { assertTestDatabase, getTestDatabaseUrl } from '../../support/db';

const THROWAWAY_DB = 'dart_api_m0010_test';
const TRGM_INDEX = 'report_chunk_body_trgm_idx';
const PK_INDEX = 'report_chunk_report_id_chunk_no_pk';

const baseUrl = new URL(getTestDatabaseUrl());
const adminUrl = new URL(baseUrl);
adminUrl.pathname = '/postgres';
const throwawayUrl = new URL(baseUrl);
throwawayUrl.pathname = `/${THROWAWAY_DB}`;

let admin: pg.Pool;
let pool: pg.Pool | undefined;
let folder0009: string;

const REPORT_NO = '20260301000001';

interface JournalEntry {
  idx: number;
  tag: string;
  when: number;
}
const readJournal = async () =>
  JSON.parse(await readFile(path.join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8')) as {
    entries: JournalEntry[];
  };

/** 0000~0009 만 담은 임시 마이그레이션 폴더 (실제 파일을 복사하고 저널만 잘라 낸다) */
async function buildFolderUpTo0009(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dart-api-m0010-'));
  await mkdir(path.join(dir, 'meta'));
  const journal = await readJournal();
  const kept = journal.entries.filter((e) => e.idx <= 9);
  expect(kept.at(-1)?.tag).toBe('0009_p2_qa');
  expect(journal.entries.find((e) => e.idx === 10)?.tag).toBe('0010_p2_drop_chunk_trgm');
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
  pool = createPool(throwawayUrl.toString(), { max: 2, applicationName: 'dart-api-m0010-test' });
}

const q = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
  (await pool!.query(text, params)).rows as T[];
const migrationCount = async () =>
  Number((await q<{ n: string }>(`SELECT count(*) AS n FROM drizzle.__drizzle_migrations`))[0]!.n);
const constraintsOf = async (table: string) =>
  q<{ conname: string; def: string; convalidated: boolean }>(
    `SELECT conname, pg_get_constraintdef(oid) AS def, convalidated FROM pg_constraint
      WHERE conrelid = $1::regclass ORDER BY conname`,
    [table],
  );
const indexesOf = async (table: string) =>
  q<{ indexname: string; indexdef: string }>(
    `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname='public' AND tablename=$1 ORDER BY indexname`,
    [table],
  );
const hasExtension = async (name: string) =>
  (await q(`SELECT 1 FROM pg_extension WHERE extname = $1`, [name])).length === 1;
const chunkRows = () =>
  q(
    `SELECT report_id, chunk_no, file_name, start_seq, end_seq, heading_path, table_context, body,
            embedding_model, embedded_at, embedding::text AS embedding
       FROM report_chunk ORDER BY report_id, chunk_no`,
  );

beforeAll(async () => {
  assertTestDatabase(throwawayUrl.toString());
  admin = createPool(adminUrl.toString(), { max: 1, applicationName: 'dart-api-m0010-admin' });
  folder0009 = await buildFolderUpTo0009();
  await admin.query(`DROP DATABASE IF EXISTS ${THROWAWAY_DB} WITH (FORCE)`);
});

afterAll(async () => {
  await pool?.end().catch(() => undefined);
  await admin?.query(`DROP DATABASE IF EXISTS ${THROWAWAY_DB} WITH (FORCE)`).catch(() => undefined);
  await admin?.end();
  if (folder0009) await rm(folder0009, { recursive: true, force: true });
});

/** 0009 스키마에 보고서 1건(ready)과 청크 3건(임베딩 있음 2, 없음 1)을 넣는다 */
async function seed0009() {
  await q(
    `INSERT INTO corp (corp_code, corp_name, stock_code) VALUES ('00126380', '삼성전자', '005930')`,
  );
  await q(
    `INSERT INTO filing (rcept_no, corp_code, corp_name, report_nm, base_report_nm, category, classifier_version, rcept_dt, first_seen_at, raw, origin, is_backfill)
     VALUES ($1, '00126380', '삼성전자', '사업보고서 (2025.12)', '사업보고서', 'periodic_report', 1, '2026-03-01', '2026-03-01T00:00:00Z', '{}'::jsonb, 'list', true)`,
    [REPORT_NO],
  );
  await q(`INSERT INTO filing_document (rcept_no, status) VALUES ($1, 'fetched')`, [REPORT_NO]);
  await q(
    `INSERT INTO report (rcept_no, corp_code, fiscal_period, is_current, index_status, discovered_at, updated_at,
                         chunk_count, chunker_version, embed_model, indexed_at)
     VALUES ($1, '00126380', '2025.12', true, 'ready', '2026-03-01T00:00:00Z', '2026-03-01T00:00:00Z', 3, 1, 'bge-m3', '2026-03-01T00:00:00Z')`,
    [REPORT_NO],
  );
  const zero = `'[${Array.from({ length: 1024 }, () => '0').join(',')}]'::vector`;
  const reportId = Number((await q<{ id: string }>(`SELECT id FROM report LIMIT 1`))[0]!.id);
  const bodies = ['매출액은 300조 원이다.', 'HBM 수요가 늘었다.', '배당금은 361원이다.'];
  for (const [i, body] of bodies.entries()) {
    const embedded = i < 2;
    await q(
      `INSERT INTO report_chunk (report_id, chunk_no, file_name, start_seq, end_seq, heading_path, table_context, body,
                                 embedding, embedding_model, embedded_at)
       VALUES ($1, $2, 'a.xml', $2, $2, ARRAY['II. 사업의 내용'], $3, $4,
               ${embedded ? zero : 'NULL'}, ${embedded ? `'bge-m3'` : 'NULL'}, ${embedded ? `'2026-03-01T00:00:00Z'::timestamptz` : 'NULL'})`,
      [reportId, i, i === 1 ? '표 앞 문단' : null, body],
    );
  }
}

describe('P2-M5 이월: 0009 상태 + 청크 데이터 → 0010 적용', () => {
  let chunksBefore: Array<Record<string, unknown>>;
  let reportBefore: Array<Record<string, unknown>>;
  let chunkConstraintsBefore: Array<{ conname: string; def: string; convalidated: boolean }>;
  let corpIndexesBefore: Array<{ indexname: string; indexdef: string }>;

  beforeAll(async () => {
    await recreateDb();
    await runMigrations(throwawayUrl.toString(), folder0009);
    await seed0009();
    chunksBefore = await chunkRows();
    reportBefore = await q(`SELECT * FROM report ORDER BY id`);
    chunkConstraintsBefore = await constraintsOf('report_chunk');
    corpIndexesBefore = await indexesOf('corp');
  });

  it('선행 확인: 0009 에는 trgm GIN 인덱스(gin_trgm_ops)와 PK 가 있고 이력은 10건이며 청크가 3건이다', async () => {
    const idx = await indexesOf('report_chunk');
    expect(idx.map((i) => i.indexname)).toEqual([TRGM_INDEX, PK_INDEX]);
    expect(idx.find((i) => i.indexname === TRGM_INDEX)!.indexdef).toMatch(
      /USING gin \(body gin_trgm_ops\)/,
    );
    expect(await migrationCount()).toBe(10);
    expect(chunksBefore).toHaveLength(3);
    expect(await hasExtension('pg_trgm')).toBe(true);
    // 저널: 0009 다음이 0010 이고 when 이 더 크다
    const journal = await readJournal();
    expect(journal.entries.find((e) => e.idx === 9)?.tag).toBe('0009_p2_qa');
    expect(journal.entries.find((e) => e.idx === 10)?.tag).toBe('0010_p2_drop_chunk_trgm');
  });

  it('0010 적용: report_chunk 인덱스는 PK 뿐이고 trgm GIN 인덱스는 사라진다', async () => {
    // P3-M1: 전체 폴더에는 0011(재무 테이블 추가)도, P3-M3: 0012(전체 재무제표 테이블 추가)도, P4-M1: 0013(지분 테이블 추가)도 들어 있어 이력이 10 → 14건이다 (0010 의 효과 검증은 그대로)
    await runMigrations(throwawayUrl.toString(), MIGRATIONS_FOLDER);
    expect(await migrationCount()).toBe(14);
    const idx = await indexesOf('report_chunk');
    expect(idx.map((i) => i.indexname)).toEqual([PK_INDEX]);
    expect(idx[0]!.indexdef).toMatch(/UNIQUE INDEX .* USING btree \(report_id, chunk_no\)/);
    expect(idx.some((i) => /gin_trgm_ops|hnsw|ivfflat/i.test(i.indexdef))).toBe(false);
    expect(
      await q(`SELECT 1 FROM pg_class WHERE relname = $1 AND relkind = 'i'`, [TRGM_INDEX]),
    ).toHaveLength(0);
  });

  it('청크 행(임베딩 포함)과 report 행이 한 글자도 바뀌지 않는다', async () => {
    expect(await chunkRows()).toEqual(chunksBefore);
    expect(await q(`SELECT * FROM report ORDER BY id`)).toEqual(reportBefore);
  });

  it('report_chunk 의 PK·CHECK 4개·FK 가 그대로이고 검증된 상태다', async () => {
    const after = await constraintsOf('report_chunk');
    expect(after).toEqual(chunkConstraintsBefore);
    expect(after.map((c) => c.conname)).toEqual(
      expect.arrayContaining([
        'report_chunk_body_chk',
        'report_chunk_embedding_chk',
        'report_chunk_no_chk',
        'report_chunk_report_id_chunk_no_pk',
        'report_chunk_report_id_report_id_fk',
        'report_chunk_seq_chk',
      ]),
    );
    expect(after.every((c) => c.convalidated)).toBe(true);
    const fk = after.find((c) => c.conname === 'report_chunk_report_id_report_id_fk')!;
    expect(fk.def).toMatch(/ON DELETE CASCADE/);
  });

  it('pg_trgm 확장과 corp_name_trgm_idx 는 남는다', async () => {
    expect(await hasExtension('pg_trgm')).toBe(true);
    expect(await indexesOf('corp')).toEqual(corpIndexesBefore);
    const corpIdx = (await indexesOf('corp')).find((i) => i.indexname === 'corp_name_trgm_idx');
    expect(corpIdx?.indexdef).toMatch(/USING gin \(corp_name gin_trgm_ops\)/);
  });

  it('인덱스 없이도 청크가 읽히고 CASCADE·CHECK 가 계속 동작한다', async () => {
    // 인덱스를 지워도 본문 부분 문자열 검색(제품 키워드 레그 방식)이 같은 행을 돌려준다
    expect(
      await q(
        `SELECT chunk_no FROM report_chunk WHERE strpos(lower(body), lower($1)) > 0 ORDER BY chunk_no`,
        ['hbm'],
      ),
    ).toEqual([{ chunk_no: 1 }]);
    // 빈 본문은 여전히 CHECK 로 거부된다
    await expect(
      pool!.query(
        `INSERT INTO report_chunk (report_id, chunk_no, file_name, start_seq, end_seq, body)
         VALUES ((SELECT id FROM report LIMIT 1), 9, 'a.xml', 0, 0, '')`,
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'report_chunk_body_chk' });
  });

  it('마이그레이션을 다시 실행해도 변화가 없다 (멱등)', async () => {
    await runMigrations(throwawayUrl.toString(), MIGRATIONS_FOLDER);
    expect(await migrationCount()).toBe(14);
    expect(await chunkRows()).toEqual(chunksBefore);
    expect((await indexesOf('report_chunk')).map((i) => i.indexname)).toEqual([PK_INDEX]);
  });

  it('이력의 마지막 행은 0013, 그 앞이 0012, 0011, 그 앞 행 created_at 이 저널 0010 when 이고 0009 when 보다 크다', async () => {
    const journal = await readJournal();
    const when10 = journal.entries.find((e) => e.tag === '0010_p2_drop_chunk_trgm')!.when;
    const when9 = journal.entries.find((e) => e.tag === '0009_p2_qa')!.when;
    const when11 = journal.entries.find((e) => e.tag === '0011_p3_fin_key_account')!.when;
    expect(when10).toBeGreaterThan(when9);
    expect(when11).toBeGreaterThan(when10);
    const when12 = journal.entries.find((e) => e.tag === '0012_p3_fin_full_statement')!.when;
    expect(when12).toBeGreaterThan(when11);
    const when13 = journal.entries.find((e) => e.tag === '0013_p4_ownership')!.when;
    expect(when13).toBeGreaterThan(when12);
    const last = await q<{ created_at: string }>(
      `SELECT created_at FROM drizzle.__drizzle_migrations ORDER BY id DESC LIMIT 5`,
    );
    expect(last.map((r) => Number(r.created_at))).toEqual([when13, when12, when11, when10, when9]);
  });
});

describe('P2-M5 이월: 새(빈) DB 에 전체 마이그레이션', () => {
  it('0000~0013 이 적용되고 report_chunk 인덱스 집합이 0009 경유 결과와 같다', async () => {
    // 0009 경유 결과(위 describe 의 일회용 DB)와 비교하기 위해 먼저 구조를 읽는다
    const viaUpgrade = {
      chunkIndexes: await indexesOf('report_chunk'),
      chunkConstraints: await constraintsOf('report_chunk'),
      corpIndexes: await indexesOf('corp'),
    };
    await recreateDb();
    await runMigrations(throwawayUrl.toString(), MIGRATIONS_FOLDER);
    expect(await migrationCount()).toBe(14);
    expect(await indexesOf('report_chunk')).toEqual(viaUpgrade.chunkIndexes);
    expect((await indexesOf('report_chunk')).map((i) => i.indexname)).toEqual([PK_INDEX]);
    expect(await constraintsOf('report_chunk')).toEqual(viaUpgrade.chunkConstraints);
    expect(await indexesOf('corp')).toEqual(viaUpgrade.corpIndexes);
    expect(await hasExtension('pg_trgm')).toBe(true);
  });
});

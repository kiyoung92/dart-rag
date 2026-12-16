// P2-M3 M3-1: 마이그레이션 0009(p2_qa) — 0008 상태의 일회용 DB 에 보고서·요약 호출 원장·인용·작업을 넣고 0009 를 적용해
// (1) 기존 행(report·llm_call·citation·jobs)과 기존 테이블 구조가 그대로이고 (2) qa_question·qa_answer 가 빈 테이블로 생기며
// (3) CHECK·FK·인덱스가 계획대로이고 (4) 재실행이 멱등이며 (5) 빈 DB 에 전체 마이그레이션도 같은 결과인지 확인한다.
// 공용 테스트 DB 는 건드리지 않는다. 일회용 DB(dart_api_m0009_test)를 만들고 마지막에 지운다.
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool } from '@/db/client';
import { MIGRATIONS_FOLDER, runMigrations } from '@/db/migrate';
import { assertTestDatabase, getTestDatabaseUrl } from '../../support/db';

const THROWAWAY_DB = 'dart_api_m0009_test';

const baseUrl = new URL(getTestDatabaseUrl());
const adminUrl = new URL(baseUrl);
adminUrl.pathname = '/postgres';
const throwawayUrl = new URL(baseUrl);
throwawayUrl.pathname = `/${THROWAWAY_DB}`;

let admin: pg.Pool;
let pool: pg.Pool | undefined;
let folder0008: string;

const REPORT_NO = '20260301000001';
const EVENT_NO = '20260301000002';

/** 0000~0008 만 담은 임시 마이그레이션 폴더 (실제 파일을 복사하고 저널만 잘라 낸다) */
async function buildFolderUpTo0008(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dart-api-m0009-'));
  await mkdir(path.join(dir, 'meta'));
  const journal = JSON.parse(
    await readFile(path.join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
  ) as { entries: Array<{ idx: number; tag: string; when: number }> };
  const kept = journal.entries.filter((e) => e.idx <= 8);
  expect(kept.at(-1)?.tag).toBe('0008_p2_chunks');
  expect(journal.entries.find((e) => e.idx === 9)?.tag).toBe('0009_p2_qa');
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
  pool = createPool(throwawayUrl.toString(), { max: 2, applicationName: 'dart-api-m0009-test' });
}

const q = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
  (await pool!.query(text, params)).rows as T[];
const migrationCount = async () =>
  Number((await q<{ n: string }>(`SELECT count(*) AS n FROM drizzle.__drizzle_migrations`))[0]!.n);
const hasTable = async (name: string) =>
  (await q<{ r: string | null }>(`SELECT to_regclass($1)::text AS r`, [`public.${name}`]))[0]!.r !==
  null;
const columnsOf = async (table: string) =>
  q<{ column_name: string; data_type: string; is_nullable: string; column_default: string | null }>(
    `SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
      WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position`,
    [table],
  );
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

beforeAll(async () => {
  assertTestDatabase(throwawayUrl.toString());
  admin = createPool(adminUrl.toString(), { max: 1, applicationName: 'dart-api-m0009-admin' });
  folder0008 = await buildFolderUpTo0008();
  await admin.query(`DROP DATABASE IF EXISTS ${THROWAWAY_DB} WITH (FORCE)`);
});

afterAll(async () => {
  await pool?.end().catch(() => undefined);
  await admin?.query(`DROP DATABASE IF EXISTS ${THROWAWAY_DB} WITH (FORCE)`).catch(() => undefined);
  await admin?.end();
  if (folder0008) await rm(folder0008, { recursive: true, force: true });
});

/** 0008 스키마에 사업보고서(ready)·요약 호출 원장·인용·작업·감사 기록을 넣는다 */
async function seed0008() {
  await q(
    `INSERT INTO corp (corp_code, corp_name, stock_code) VALUES ('00126380', '삼성전자', '005930')`,
  );
  const cols = `(rcept_no, corp_code, corp_name, report_nm, base_report_nm, category, classifier_version, rcept_dt, first_seen_at, raw, origin, is_backfill)`;
  await q(
    `INSERT INTO filing ${cols} VALUES ($1, '00126380', '삼성전자', '사업보고서 (2025.12)', '사업보고서', 'periodic_report', 1, '2026-03-01', '2026-03-01T00:00:00Z', '{}'::jsonb, 'list', true)`,
    [REPORT_NO],
  );
  await q(
    `INSERT INTO filing ${cols} VALUES ($1, '00126380', '삼성전자', '주요사항보고서(유상증자결정)', '주요사항보고서(유상증자결정)', 'capital', 1, '2026-03-01', '2026-03-01T00:00:00Z', '{}'::jsonb, 'list', false)`,
    [EVENT_NO],
  );
  for (const no of [REPORT_NO, EVENT_NO]) {
    await q(`INSERT INTO filing_document (rcept_no, status) VALUES ($1, 'fetched')`, [no]);
  }
  await q(
    `INSERT INTO report (rcept_no, corp_code, fiscal_period, is_current, index_status, discovered_at, updated_at,
                         chunk_count, chunker_version, embed_model, indexed_at)
     VALUES ($1, '00126380', '2025.12', true, 'ready', '2026-03-01T00:00:00Z', '2026-03-01T00:00:00Z', 1, 1, 'bge-m3', '2026-03-01T00:00:00Z')`,
    [REPORT_NO],
  );
  await q(
    `INSERT INTO llm_call (called_at, kst_date, purpose, rcept_no, provider, model, status)
     VALUES ('2026-03-01T00:00:00Z', '2026-03-01', 'filing_summary', $1, 'mock', 'mock', 'succeeded')`,
    [EVENT_NO],
  );
  await q(
    `INSERT INTO citation (owner_type, owner_id, rcept_no, file_name, para_id, char_start, char_end, quote)
     VALUES ('summary_bullet', 1, $1, 'a.xml', 'p00000', 0, 2, '본문')`,
    [EVENT_NO],
  );
  await q(
    `INSERT INTO jobs (queue, status, dedupe_key, payload, priority) VALUES
       ('summary.generate', 'queued', 'summary:1', '{}'::jsonb, 10),
       ('report.index', 'queued', 'report-index:1', '{"reportId":1}'::jsonb, 0)`,
  );
  await q(
    `INSERT INTO admin_audit_log (occurred_at, actor, action, target, detail)
     VALUES ('2026-03-01T00:00:00Z', 'admin', 'report.reindex', $1, '{}'::jsonb)`,
    [REPORT_NO],
  );
}

const SNAPSHOT_TABLES = ['report', 'llm_call', 'citation', 'jobs', 'admin_audit_log', 'filing'];
async function snapshotRows() {
  const out: Record<string, unknown[]> = {};
  for (const t of SNAPSHOT_TABLES) out[t] = await q(`SELECT * FROM ${t} ORDER BY 1`);
  return out;
}

describe('M3-1: 0008 상태 + 기존 데이터 → 0009 적용', () => {
  let before: Record<string, unknown[]>;
  const columnsBefore: Record<string, unknown> = {};
  const constraintsBefore: Record<string, unknown> = {};
  const indexesBefore: Record<string, unknown> = {};

  beforeAll(async () => {
    await recreateDb();
    await runMigrations(throwawayUrl.toString(), folder0008);
    await seed0008();
    before = await snapshotRows();
    for (const t of ['report', 'llm_call', 'citation', 'jobs', 'admin_audit_log']) {
      columnsBefore[t] = await columnsOf(t);
      constraintsBefore[t] = await constraintsOf(t);
      indexesBefore[t] = await indexesOf(t);
    }
  });

  it('선행 확인: 0008 에는 Q&A 테이블이 없고 이력은 9건이다', async () => {
    expect(await hasTable('qa_question')).toBe(false);
    expect(await hasTable('qa_answer')).toBe(false);
    expect(await migrationCount()).toBe(9);
    expect(before.report).toHaveLength(1);
  });

  it('0009 적용: 기존 report·llm_call·citation·jobs·감사 기록·공시 행이 한 글자도 바뀌지 않는다', async () => {
    // P2-M5 이월: 전체 폴더에는 0010(trgm 인덱스 삭제)도, P3-M1: 0011(재무 테이블 추가)도, P3-M3: 0012(전체 재무제표 테이블 추가)도, P4-M1: 0013(지분 테이블 추가)도 들어 있어 이력이 14건이 된다
    await runMigrations(throwawayUrl.toString(), MIGRATIONS_FOLDER);
    expect(await migrationCount()).toBe(14);
    expect(await snapshotRows()).toEqual(before);
  });

  it('기존 테이블의 열·제약·인덱스에는 DDL 이 없다 (llm_call·citation·report 등 구조 동일)', async () => {
    for (const t of Object.keys(columnsBefore)) {
      expect(await columnsOf(t), `${t} 열`).toEqual(columnsBefore[t]);
      expect(await constraintsOf(t), `${t} 제약`).toEqual(constraintsBefore[t]);
      expect(await indexesOf(t), `${t} 인덱스`).toEqual(indexesBefore[t]);
    }
  });

  it('qa_question·qa_answer 가 빈 테이블로 생긴다', async () => {
    expect(await hasTable('qa_question')).toBe(true);
    expect(await hasTable('qa_answer')).toBe(true);
    expect(await q(`SELECT count(*)::int AS n FROM qa_question`)).toEqual([{ n: 0 }]);
    expect(await q(`SELECT count(*)::int AS n FROM qa_answer`)).toEqual([{ n: 0 }]);
  });

  it('qa_question 열: 22개, NOT NULL·기본값이 계획대로다', async () => {
    const cols = await columnsOf('qa_question');
    expect(cols).toHaveLength(22);
    const by = new Map(cols.map((c) => [c.column_name, c]));
    for (const c of ['id', 'report_id', 'question', 'status', 'created_at']) {
      expect(by.get(c)!.is_nullable, c).toBe('NO');
    }
    for (const c of ['dropped_statements', 'dropped_citations']) {
      expect(by.get(c)).toMatchObject({ is_nullable: 'NO', column_default: '0' });
    }
    expect(by.get('status')!.column_default).toBe("'queued'::text");
    for (const c of [
      'error_class',
      'provider',
      'model_requested',
      'model_used',
      'prompt_version',
      'embed_model',
      'llm_call_id',
      'context_chunks',
      'input_chars',
      'input_tokens',
      'output_tokens',
      'stop_reason',
      'output_raw',
      'started_at',
      'completed_at',
    ]) {
      expect(by.get(c)!.is_nullable, c).toBe('YES');
    }
    expect(by.get('output_raw')!.data_type).toBe('jsonb');
    expect(by.get('created_at')!.data_type).toBe('timestamp with time zone');
  });

  it('qa_answer 열: id·question_id·seq·text·number_warning(기본 false)', async () => {
    const cols = await columnsOf('qa_answer');
    expect(cols.map((c) => c.column_name)).toEqual([
      'id',
      'question_id',
      'seq',
      'text',
      'number_warning',
    ]);
    expect(cols.find((c) => c.column_name === 'number_warning')).toMatchObject({
      is_nullable: 'NO',
      column_default: 'false',
    });
  });

  it('CHECK 5개(qa_question)와 2개(qa_answer)가 검증된 상태로 있다', async () => {
    const qc = (await constraintsOf('qa_question')).filter((c) => c.def.startsWith('CHECK'));
    expect(qc.map((c) => c.conname)).toEqual([
      'qa_question_call_chk',
      'qa_question_dropped_chk',
      'qa_question_status_chk',
      'qa_question_terminal_chk',
      'qa_question_text_chk',
    ]);
    const ac = (await constraintsOf('qa_answer')).filter((c) => c.def.startsWith('CHECK'));
    expect(ac.map((c) => c.conname)).toEqual(['qa_answer_seq_chk', 'qa_answer_text_chk']);
    expect([...qc, ...ac].every((c) => c.convalidated)).toBe(true);
  });

  it('FK: qa_question → report·llm_call (CASCADE 없음), qa_answer → qa_question (ON DELETE CASCADE)', async () => {
    const fks = (t: string) =>
      constraintsOf(t).then((cs) => cs.filter((c) => c.def.startsWith('FOREIGN KEY')));
    const qq = await fks('qa_question');
    expect(qq.map((c) => c.conname)).toEqual([
      'qa_question_llm_call_id_llm_call_id_fk',
      'qa_question_report_id_report_id_fk',
    ]);
    for (const c of qq) expect(c.def).not.toMatch(/ON DELETE CASCADE/);
    const qa = await fks('qa_answer');
    expect(qa).toHaveLength(1);
    expect(qa[0]!.def).toMatch(/REFERENCES qa_question\(id\) ON DELETE CASCADE/);
  });

  it('인덱스: 대기 질문 부분 유니크(상수 식), 호출 유니크, 문장 순번 유니크 — 서술부와 식이 계획대로다', async () => {
    const qq = await indexesOf('qa_question');
    expect(qq.map((i) => i.indexname)).toEqual([
      'qa_question_llm_call_uq',
      'qa_question_pending_uq',
      'qa_question_pkey',
    ]);
    const pending = qq.find((i) => i.indexname === 'qa_question_pending_uq')!;
    expect(pending.indexdef).toMatch(/UNIQUE INDEX/);
    expect(pending.indexdef).toMatch(/\(\(true\)\)/);
    expect(pending.indexdef).toMatch(/WHERE .*status.*queued.*generating/);
    expect(qq.find((i) => i.indexname === 'qa_question_llm_call_uq')!.indexdef).toMatch(
      /UNIQUE INDEX.*\(llm_call_id\)/,
    );
    const qa = await indexesOf('qa_answer');
    expect(qa.map((i) => i.indexname)).toEqual(['qa_answer_pkey', 'qa_answer_question_seq_uq']);
    expect(qa.find((i) => i.indexname === 'qa_answer_question_seq_uq')!.indexdef).toMatch(
      /UNIQUE INDEX.*\(question_id, seq\)/,
    );
  });

  it('새 제약이 실제로 동작한다: 대기 질문 2건은 거부, 종료 질문은 여러 건 허용', async () => {
    const reportId = (await q<{ id: string }>(`SELECT id FROM report LIMIT 1`))[0]!.id;
    const ins = (status: string, done: boolean) =>
      pool!.query(
        `INSERT INTO qa_question (report_id, question, status, created_at, completed_at)
         VALUES ($1, '질문', $2, now(), ${done ? 'now()' : 'NULL'})`,
        [reportId, status],
      );
    await ins('queued', false);
    await expect(ins('generating', false)).rejects.toMatchObject({
      code: '23505',
      constraint: 'qa_question_pending_uq',
    });
    await ins('failed', true);
    await ins('failed', true);
    expect(await q(`SELECT count(*)::int AS n FROM qa_question`)).toEqual([{ n: 3 }]);
    await q(`DELETE FROM qa_question`);
  });

  it('마이그레이션을 다시 실행해도 변화가 없다 (멱등)', async () => {
    await runMigrations(throwawayUrl.toString(), MIGRATIONS_FOLDER);
    expect(await migrationCount()).toBe(14);
    expect(await snapshotRows()).toEqual(before);
    expect(await constraintsOf('qa_question')).toHaveLength(8); // PK + CHECK 5 + FK 2
  });

  it('이력에서 0009 행의 created_at 이 저널 0009 when 이고 0008 when 보다 크며, 마지막 행은 0013, 그 앞은 0012, 0011, 0010 이다', async () => {
    const journal = JSON.parse(
      await readFile(path.join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
    ) as { entries: Array<{ tag: string; when: number }> };
    const when10 = journal.entries.find((e) => e.tag === '0010_p2_drop_chunk_trgm')!.when;
    const when9 = journal.entries.find((e) => e.tag === '0009_p2_qa')!.when;
    const when8 = journal.entries.find((e) => e.tag === '0008_p2_chunks')!.when;
    const when11 = journal.entries.find((e) => e.tag === '0011_p3_fin_key_account')!.when;
    const when12 = journal.entries.find((e) => e.tag === '0012_p3_fin_full_statement')!.when;
    expect(when12).toBeGreaterThan(when11);
    const when13 = journal.entries.find((e) => e.tag === '0013_p4_ownership')!.when;
    expect(when13).toBeGreaterThan(when12);
    expect(when11).toBeGreaterThan(when10);
    expect(when10).toBeGreaterThan(when9);
    expect(when9).toBeGreaterThan(when8);
    // P4-M1: 전체 폴더 적용 후 마지막 행은 0013, 그 앞이 0012, 0011, 0010, 0009 다
    const last = await q<{ created_at: string }>(
      `SELECT created_at FROM drizzle.__drizzle_migrations ORDER BY id DESC LIMIT 5`,
    );
    expect(last.map((r) => Number(r.created_at))).toEqual([when13, when12, when11, when10, when9]);
  });
});

describe('M3-1: 새(빈) DB 에 전체 마이그레이션', () => {
  it('0000~0013 이 적용되고 Q&A 테이블이 있으며 기존 테이블 구조가 0008 경유와 같다', async () => {
    // 0008 경유 결과(위 describe 의 일회용 DB)와 비교하기 위해 먼저 구조를 읽는다
    const viaUpgrade = {
      qaQuestion: await columnsOf('qa_question'),
      qaAnswer: await columnsOf('qa_answer'),
      indexes: await indexesOf('qa_question'),
    };
    await recreateDb();
    await runMigrations(throwawayUrl.toString(), MIGRATIONS_FOLDER);
    expect(await migrationCount()).toBe(14);
    expect(await hasTable('qa_question')).toBe(true);
    expect(await hasTable('qa_answer')).toBe(true);
    expect(await columnsOf('qa_question')).toEqual(viaUpgrade.qaQuestion);
    expect(await columnsOf('qa_answer')).toEqual(viaUpgrade.qaAnswer);
    expect(await indexesOf('qa_question')).toEqual(viaUpgrade.indexes);
  });
});

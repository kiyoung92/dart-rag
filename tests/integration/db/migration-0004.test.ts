// WL1: 마이그레이션 0004(watchlist) — 0003 상태의 일회용 DB 에 예전 our/peer 데이터를 넣고 0004 를 적용해
// 매핑(our → 대량보유 알림 켜짐, peer → 꺼짐, 종료된 이력 포함), 행 보존, 제거된 컬럼/제약/인덱스, 유지된 제약을 검증한다.
// 공용 테스트 DB 는 건드리지 않고, 같은 서버에 일회용 DB(dart_api_m0004_test)를 만들어 쓰고 마지막에 지운다.
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool } from '@/db/client';
import { MIGRATIONS_FOLDER, runMigrations } from '@/db/migrate';
import { assertTestDatabase, getTestDatabaseUrl } from '../../support/db';

const THROWAWAY_DB = 'dart_api_m0004_test';

const baseUrl = new URL(getTestDatabaseUrl());
const adminUrl = new URL(baseUrl);
adminUrl.pathname = '/postgres';
const throwawayUrl = new URL(baseUrl);
throwawayUrl.pathname = `/${THROWAWAY_DB}`;

let admin: pg.Pool;
let pool: pg.Pool;
let folder0003: string;
/** 0000~0004 만 담은 폴더. 0005 이후가 생겨도 이 테스트는 0004 가 마지막인 상태를 검증한다 */
let folder0004: string;

const T0 = '2026-01-01T00:00:00.000Z';
const T1 = '2026-02-01T00:00:00.000Z';
const T2 = '2026-02-15T00:00:00.000Z';
const code = (n: number) => String(n).padStart(8, '0');

async function dropThrowawayDb() {
  await admin.query(`DROP DATABASE IF EXISTS ${THROWAWAY_DB} WITH (FORCE)`);
}

/** 0000~(maxIdx) 만 담은 임시 마이그레이션 폴더 (실제 파일을 복사하고 저널만 잘라 낸다) */
async function buildFolderUpTo(maxIdx: 3 | 4): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), `dart-api-m000${maxIdx}-`));
  await mkdir(path.join(dir, 'meta'));
  const journal = JSON.parse(
    await readFile(path.join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8'),
  ) as { entries: Array<{ idx: number; tag: string }> };
  const kept = journal.entries.filter((e) => e.idx <= maxIdx);
  const expectedTags = [
    '0000_extensions',
    '0001_jobs_queue',
    '0002_phase1_schema',
    '0003_llm_settings',
    ...(maxIdx === 4 ? ['0004_watchlist'] : []),
  ];
  expect(kept.map((e) => e.tag)).toEqual(expectedTags);
  await writeFile(
    path.join(dir, 'meta', '_journal.json'),
    JSON.stringify({ ...journal, entries: kept }, null, 2),
  );
  for (const e of kept)
    await cp(path.join(MIGRATIONS_FOLDER, `${e.tag}.sql`), path.join(dir, `${e.tag}.sql`));
  return dir;
}

async function recreateDbAt0003() {
  await pool?.end();
  await dropThrowawayDb();
  await admin.query(`CREATE DATABASE ${THROWAWAY_DB}`);
  await runMigrations(throwawayUrl.toString(), folder0003);
  pool = createPool(throwawayUrl.toString(), { max: 2, applicationName: 'dart-api-m0004-test' });
}

const q = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
  (await pool.query(text, params)).rows as T[];

beforeAll(async () => {
  assertTestDatabase(throwawayUrl.toString());
  admin = createPool(adminUrl.toString(), { max: 1, applicationName: 'dart-api-m0004-admin' });
  folder0003 = await buildFolderUpTo(3);
  folder0004 = await buildFolderUpTo(4);
});

afterAll(async () => {
  await pool?.end().catch(() => undefined);
  await dropThrowawayDb().catch(() => undefined);
  await admin?.end();
  if (folder0003) await rm(folder0003, { recursive: true, force: true });
  if (folder0004) await rm(folder0004, { recursive: true, force: true });
});

/** 0003 스키마에 예전 모델 데이터를 넣는다 (우리 회사 1 + 경쟁사 10 + 종료된 이력 + 알림) */
async function seedOldModel() {
  await q(
    `INSERT INTO corp (corp_code, corp_name, stock_code)
     SELECT lpad(g::text, 8, '0'), '회사' || g, lpad((100000 + g)::text, 6, '0') FROM generate_series(1, 16) g`,
  );
  const m = (
    corpCode: string,
    role: 'our' | 'peer',
    from: string,
    to: string | null,
    backfill = 'done',
  ) =>
    q<{ id: string }>(
      `INSERT INTO workspace_member
         (corp_code, role, effective_from, effective_to, backfill_status, backfill_completed_at, created_by, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'admin', $3) RETURNING id`,
      [corpCode, role, from, to, backfill, backfill === 'done' ? T2 : null],
    );
  // 종료된 이력 먼저 (id 순서와 시각을 섞어 둔다)
  await m(code(12), 'our', T0, T1); // 이전 우리 회사
  await m(code(13), 'peer', T0, T1); // 이전 경쟁사
  await m(code(2), 'peer', T0, T1); // 재추가된 경쟁사의 과거 행
  await m(code(14), 'our', T0, T0); // 같은 시각에 시작·종료 (effective_range_chk 경계)
  await m(code(1), 'our', T1, null); // 활성 우리 회사
  for (let n = 2; n <= 11; n++) await m(code(n), 'peer', T2, null, n === 3 ? 'pending' : 'done'); // 활성 경쟁사 10

  // 알림: 우리 회사 / 경쟁사 / 종료된 우리 회사
  const filingCols = `(rcept_no, corp_code, corp_name, report_nm, base_report_nm, category, classifier_version, rcept_dt, first_seen_at, raw)`;
  for (const [no, n] of [
    ['20260301000001', 1],
    ['20260301000002', 2],
    ['20260301000003', 12],
  ] as const) {
    await q(
      `INSERT INTO filing ${filingCols} VALUES ($1, $2, $3, '주요사항보고서(회사합병결정)', '주요사항보고서(회사합병결정)', 'merger', 1, '2026-03-01', $4, '{}'::jsonb)`,
      [no, code(n), `회사${n}`, T2],
    );
  }
  const alerts = await q<{ id: string }>(
    `INSERT INTO alert (rcept_no, corp_code, role_at_detection, category, created_at, read_at)
     VALUES ('20260301000001', $1, 'our', 'merger', $4, NULL),
            ('20260301000002', $2, 'peer', 'merger', $4, $5),
            ('20260301000003', $3, 'our', 'merger', $4, NULL) RETURNING id`,
    [code(1), code(2), code(12), T2, T2],
  );
  await q(`INSERT INTO notification_delivery (alert_id, channel) VALUES ($1, 'slack')`, [
    alerts[0]!.id,
  ]);
}

const MEMBER_SNAPSHOT = `SELECT id, corp_code, effective_from, effective_to, backfill_status, backfill_completed_at, created_by, created_at
   FROM workspace_member ORDER BY id`;
const ALERT_SNAPSHOT = `SELECT id, rcept_no, corp_code, category, created_at, read_at FROM alert ORDER BY id`;

describe('migration 0004 (watchlist): our/peer 데이터가 있는 0003 DB', () => {
  let membersBefore: Array<Record<string, unknown>>;
  let rolesBefore: Array<{ id: string; role: string; effective_to: string | null }>;
  let alertsBefore: Array<Record<string, unknown>>;
  let alertRolesBefore: Array<{ id: string; role_at_detection: string }>;
  let deliveriesBefore: Array<Record<string, unknown>>;

  beforeAll(async () => {
    await recreateDbAt0003();
    await seedOldModel();
    // 적용 전 상태 확인: 예전 객체가 실제로 존재한다 (테스트가 의미 있는지)
    const cols = await q<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name IN ('workspace_member','alert')`,
    );
    expect(cols.map((c) => c.column_name)).toEqual(
      expect.arrayContaining(['role', 'role_at_detection']),
    );
    expect(cols.map((c) => c.column_name)).not.toContain('large_holding_alert');

    membersBefore = await q(MEMBER_SNAPSHOT);
    rolesBefore = await q(`SELECT id, role, effective_to FROM workspace_member ORDER BY id`);
    alertsBefore = await q(ALERT_SNAPSHOT);
    alertRolesBefore = await q(`SELECT id, role_at_detection FROM alert ORDER BY id`);
    deliveriesBefore = await q(`SELECT * FROM notification_delivery ORDER BY id`);
    expect(membersBefore).toHaveLength(15);
    expect(rolesBefore.filter((r) => r.role === 'our')).toHaveLength(3); // 활성 1 + 종료 2

    await runMigrations(throwawayUrl.toString(), folder0004);
  });

  it('모든 workspace_member 행이 같은 id·값으로 남는다 (종료된 이력 포함, 행 손실 없음)', async () => {
    const after = await q(MEMBER_SNAPSHOT);
    expect(after).toHaveLength(membersBefore.length);
    expect(after).toEqual(membersBefore);
  });

  it('role=our 였던 행(종료된 이력 포함)만 large_holding_alert=true, peer 는 false', async () => {
    const after = await q<{ id: string; large_holding_alert: boolean }>(
      `SELECT id, large_holding_alert FROM workspace_member ORDER BY id`,
    );
    const expected = rolesBefore.map((r) => ({ id: r.id, large_holding_alert: r.role === 'our' }));
    expect(after).toEqual(expected);
    expect(after.filter((r) => r.large_holding_alert)).toHaveLength(3);
    expect(after.filter((r) => !r.large_holding_alert)).toHaveLength(12);
    // 활성 행: 예전 우리 회사 1곳만 켜짐, 경쟁사 10곳은 꺼짐 (현재 동작 보존)
    const active = await q<{ corp_code: string; large_holding_alert: boolean }>(
      `SELECT corp_code, large_holding_alert FROM workspace_member WHERE effective_to IS NULL ORDER BY id`,
    );
    expect(active).toHaveLength(11);
    expect(active.filter((r) => r.large_holding_alert).map((r) => r.corp_code)).toEqual([code(1)]);
  });

  it('모든 alert 행이 같은 id·값으로 남고 알림 전송 이력(FK)도 그대로다', async () => {
    expect(await q(ALERT_SNAPSHOT)).toEqual(alertsBefore);
    expect(alertsBefore).toHaveLength(3);
    expect(alertRolesBefore.map((r) => r.role_at_detection)).toEqual(['our', 'peer', 'our']);
    expect(await q(`SELECT * FROM notification_delivery ORDER BY id`)).toEqual(deliveriesBefore);
  });

  it('role / role_at_detection 컬럼이 없고 large_holding_alert(boolean NOT NULL DEFAULT false)가 있다', async () => {
    const cols = await q<{
      table_name: string;
      column_name: string;
      data_type: string;
      is_nullable: string;
      column_default: string | null;
    }>(
      `SELECT table_name, column_name, data_type, is_nullable, column_default
         FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name IN ('workspace_member', 'alert')`,
    );
    const has = (t: string, c: string) =>
      cols.some((x) => x.table_name === t && x.column_name === c);
    expect(has('workspace_member', 'role')).toBe(false);
    expect(has('alert', 'role_at_detection')).toBe(false);
    expect(
      cols.find(
        (c) => c.table_name === 'workspace_member' && c.column_name === 'large_holding_alert',
      ),
    ).toMatchObject({ data_type: 'boolean', is_nullable: 'NO', column_default: 'false' });
    // 나머지 컬럼은 그대로
    expect(
      cols
        .filter((c) => c.table_name === 'workspace_member')
        .map((c) => c.column_name)
        .sort(),
    ).toEqual(
      [
        'backfill_completed_at',
        'backfill_status',
        'corp_code',
        'created_at',
        'created_by',
        'effective_from',
        'effective_to',
        'id',
        'large_holding_alert',
      ].sort(),
    );
    expect(
      cols
        .filter((c) => c.table_name === 'alert')
        .map((c) => c.column_name)
        .sort(),
    ).toEqual(['category', 'corp_code', 'created_at', 'id', 'rcept_no', 'read_at']);
  });

  it('role/alert CHECK 와 our 유니크 인덱스는 사라지고 active_corp_uq 등 나머지 제약·인덱스는 유지된다', async () => {
    const constraints = (
      await q<{ conname: string }>(
        `SELECT conname FROM pg_constraint WHERE conrelid IN ('workspace_member'::regclass, 'alert'::regclass)`,
      )
    ).map((r) => r.conname);
    expect(constraints).not.toContain('workspace_member_role_chk');
    expect(constraints).not.toContain('alert_role_chk');
    expect(constraints).toEqual(
      expect.arrayContaining([
        'workspace_member_backfill_status_chk',
        'workspace_member_effective_range_chk',
        'workspace_member_corp_code_corp_corp_code_fk',
        'alert_rcept_no_filing_rcept_no_fk',
      ]),
    );

    const indexes = await q<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef FROM pg_indexes WHERE tablename IN ('workspace_member', 'alert')`,
    );
    const names = indexes.map((i) => i.indexname);
    expect(names).not.toContain('workspace_member_active_our_uq');
    expect(names).toEqual(
      expect.arrayContaining([
        'workspace_member_active_corp_uq',
        'workspace_member_corp_idx',
        'alert_rcept_no_uq',
        'alert_created_idx',
        'alert_unread_idx',
        'alert_corp_idx',
      ]),
    );
    const corpUq = indexes.find((i) => i.indexname === 'workspace_member_active_corp_uq')!;
    expect(corpUq.indexdef).toMatch(/UNIQUE/i);
    expect(corpUq.indexdef).toMatch(/effective_to IS NULL/i);
    // role 컬럼을 참조하는 인덱스는 남아 있지 않다
    expect(indexes.some((i) => /\brole\b|role_at_detection/.test(i.indexdef))).toBe(false);
  });

  it('active_corp_uq 가 계속 동작한다: 같은 회사의 활성 행 2건은 거부, 종료 이력과의 공존은 허용', async () => {
    await expect(
      pool.query(
        `INSERT INTO workspace_member (corp_code, effective_from, created_by) VALUES ($1, $2, 'test')`,
        [code(5), T2],
      ),
    ).rejects.toMatchObject({ code: '23505', constraint: 'workspace_member_active_corp_uq' });
    await expect(
      pool.query(
        `INSERT INTO workspace_member (corp_code, effective_from, created_by, large_holding_alert) VALUES ($1, $2, 'test', true) RETURNING id`,
        [code(15), T2],
      ),
    ).resolves.toBeDefined();
    // 활성 + 켜짐이 여러 곳이어도 된다 (our 유니크 없음)
    await expect(
      pool.query(
        `INSERT INTO workspace_member (corp_code, effective_from, created_by, large_holding_alert) VALUES ($1, $2, 'test', true)`,
        [code(16), T2],
      ),
    ).resolves.toBeDefined();
    await pool.query(`DELETE FROM workspace_member WHERE created_by = 'test'`);
  });

  it('새 행의 기본값은 large_holding_alert=false 이고 role 컬럼으로의 쓰기는 거부된다', async () => {
    const [row] = await q<{ large_holding_alert: boolean }>(
      `INSERT INTO workspace_member (corp_code, effective_from, created_by) VALUES ($1, $2, 'test') RETURNING large_holding_alert`,
      [code(15), T2],
    );
    expect(row!.large_holding_alert).toBe(false);
    await expect(
      pool.query(
        `INSERT INTO workspace_member (corp_code, role, effective_from, created_by) VALUES ($1, 'our', $2, 'test')`,
        [code(16), T2],
      ),
    ).rejects.toMatchObject({ code: '42703' });
    await expect(
      pool.query(
        `INSERT INTO alert (rcept_no, corp_code, role_at_detection, category, created_at)
         VALUES ('20260301000001', $1, 'our', 'merger', $2)`,
        [code(1), T2],
      ),
    ).rejects.toMatchObject({ code: '42703' });
    await pool.query(`DELETE FROM workspace_member WHERE created_by = 'test'`);
  });

  it('마이그레이션 이력에 0004 까지 5건이 기록되고 다시 적용해도 변화가 없다 (멱등)', async () => {
    const count = async () =>
      Number(
        (await q<{ n: string }>(`SELECT count(*) AS n FROM drizzle.__drizzle_migrations`))[0]!.n,
      );
    expect(await count()).toBe(5);
    const snapshot = await q(MEMBER_SNAPSHOT);
    await runMigrations(throwawayUrl.toString(), folder0004);
    expect(await count()).toBe(5);
    expect(await q(MEMBER_SNAPSHOT)).toEqual(snapshot);
  });

  it('0000~0003 마이그레이션 파일은 이미 배포된 내용과 같다 (SHA-256 고정, 0004 가 이전 파일을 고치지 않는다)', async () => {
    // 값은 0004 도입 전에 개발 DB 에 적용된 drizzle.__drizzle_migrations.hash 와 같다
    const PINNED: Record<string, string> = {
      '0000_extensions': 'c5f259057673e979f15c0fee8453943dccf37a100d67de751e58a3ad4aef25b6',
      '0001_jobs_queue': 'ed7241059266e9b50f9ce282d1c181d4affb6cbb8932e5f72321e71a3ade10de',
      '0002_phase1_schema': '4c2d60bc6f46fbd98297878a1137f9807e8875a87881e5290e84713157efa6de',
      '0003_llm_settings': '5a3c9773d6643719ee9b9007db285d91d42c8e2df2c9aa240aa5f7d19c270c29',
    };
    for (const [tag, hash] of Object.entries(PINNED)) {
      const sql = await readFile(path.join(MIGRATIONS_FOLDER, `${tag}.sql`), 'utf8');
      expect(createHash('sha256').update(sql).digest('hex'), tag).toBe(hash);
    }
    const rows = await q<{ hash: string }>(
      `SELECT hash FROM drizzle.__drizzle_migrations ORDER BY id`,
    );
    expect(rows.map((r) => r.hash).slice(0, 4)).toEqual(Object.values(PINNED));
    expect(new Set(rows.map((r) => r.hash)).size).toBe(5);
  });
});

describe('migration 0004 (watchlist): 경계 상황', () => {
  it('빈 0003 DB 에도 적용된다 (행 없음)', async () => {
    await recreateDbAt0003();
    await runMigrations(throwawayUrl.toString(), folder0004);
    expect(await q(`SELECT * FROM workspace_member`)).toEqual([]);
    expect(await q(`SELECT * FROM alert`)).toEqual([]);
    const cols = (
      await q<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='workspace_member'`,
      )
    ).map((c) => c.column_name);
    expect(cols).toContain('large_holding_alert');
    expect(cols).not.toContain('role');
  });

  it('우리 회사 없이 경쟁사만 있던 DB: 모두 꺼짐으로 남고 행 손실이 없다', async () => {
    await recreateDbAt0003();
    await q(
      `INSERT INTO corp (corp_code, corp_name) SELECT lpad(g::text, 8, '0'), '회사' || g FROM generate_series(1, 3) g`,
    );
    await q(
      `INSERT INTO workspace_member (corp_code, role, effective_from, created_by)
       SELECT lpad(g::text, 8, '0'), 'peer', $1, 'admin' FROM generate_series(1, 3) g`,
      [T0],
    );
    await runMigrations(throwawayUrl.toString(), folder0004);
    const rows = await q<{ large_holding_alert: boolean }>(
      `SELECT large_holding_alert FROM workspace_member`,
    );
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.large_holding_alert === false)).toBe(true);
  });

  it('우리 회사만 종료된 이력(활성 없음)이어도 그 행은 켜짐으로 매핑된다', async () => {
    await recreateDbAt0003();
    await q(`INSERT INTO corp (corp_code, corp_name) VALUES ($1, '이전회사')`, [code(1)]);
    await q(
      `INSERT INTO workspace_member (corp_code, role, effective_from, effective_to, created_by)
       VALUES ($1, 'our', $2, $3, 'admin')`,
      [code(1), T0, T1],
    );
    await runMigrations(throwawayUrl.toString(), folder0004);
    const rows = await q<{ large_holding_alert: boolean; effective_to: Date | null }>(
      `SELECT large_holding_alert, effective_to FROM workspace_member`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.large_holding_alert).toBe(true);
    expect(rows[0]!.effective_to).not.toBeNull();
  });

  it('마이그레이션은 한 트랜잭션이다: 중간에 실패하면 0004 의 어떤 변경도 남지 않는다', async () => {
    await recreateDbAt0003();
    // 0004 의 마지막 DROP 이 실패하도록 alert 를 참조하는 뷰를 만들어 둔다 (컬럼 의존성)
    await q(`CREATE VIEW test_alert_role_view AS SELECT id, role_at_detection FROM alert`);
    await expect(runMigrations(throwawayUrl.toString(), folder0004)).rejects.toThrow();
    const cols = (
      await q<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='workspace_member'`,
      )
    ).map((c) => c.column_name);
    expect(cols).toContain('role'); // 롤백됨
    expect(cols).not.toContain('large_holding_alert');
    const idx = (
      await q<{ indexname: string }>(
        `SELECT indexname FROM pg_indexes WHERE tablename='workspace_member'`,
      )
    ).map((i) => i.indexname);
    expect(idx).toContain('workspace_member_active_our_uq');
    expect(
      Number(
        (await q<{ n: string }>(`SELECT count(*) AS n FROM drizzle.__drizzle_migrations`))[0]!.n,
      ),
    ).toBe(4);
    // 뷰를 지우면 다시 적용 가능
    await q(`DROP VIEW test_alert_role_view`);
    await runMigrations(throwawayUrl.toString(), folder0004);
    expect(
      Number(
        (await q<{ n: string }>(`SELECT count(*) AS n FROM drizzle.__drizzle_migrations`))[0]!.n,
      ),
    ).toBe(5);
  });
});

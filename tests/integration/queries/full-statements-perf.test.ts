// P3-M3 (ADR-052, ADR-085, ADR-093): 전체 재무제표 읽기 모델의 실행 계획과 지연.
// - 합성 모집단: 200 회사 × 5개 연도 × 기준(CFS·OFS) = 2,000 스냅숏, 스냅숏마다 230행 jsonb (약 수십 MB, 결정적·합성 값만, 실제 데이터 없음).
// - 실행 계획: 제품이 실행한 SQL 을 그대로 가로채 EXPLAIN 한다 (사본이 어긋나지 않는다).
//   fin_full_statement 순차 스캔이 없고 fin_full_statement_pk 를 쓴다 → 보조 인덱스는 필요 없다 (인덱스는 PK 하나).
// - 지연: getFullStatements 전체(스냅숏 트랜잭션, 모든 SELECT)를 결정적으로 고른 200개 회사 쌍에 대해 재고, 최대 3블록 중 최선 블록의
//   p95 < 200 ms (ADR-085, 한도를 measureBlocks 에 명시적으로 넘긴다). 정확성(회사 수·스냅숏 수·행 수)은 매 블록 단언한다.
import { PgDialect } from 'drizzle-orm/pg-core';
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DbOrTx } from '@/db/client';
import { getFullStatements } from '@/server/queries/full-statements';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { loadNote, measureBlocks } from '../../support/measure';
import { installWebDeps, uninstallWebDeps } from '../../support/web';

const { db, pool, close } = createTestDb({ max: 5 });
const clock = createFakeClock('2026-12-15T03:00:00.000Z');
const dialect = new PgDialect();

const CORPS = 200;
const YEARS = [2021, 2022, 2023, 2024, 2025] as const;
const ROWS_PER_SNAPSHOT = 230;
const MAX_BLOCKS = 3;
const SAMPLES = 200;
const P95_LIMIT_MS = 200;
const corpCodeOf = (n: number) => String(n).padStart(8, '0');

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

beforeAll(async () => {
  await truncateAll(db);
  await installWebDeps({ db, clock });
  await pool.query(
    `INSERT INTO corp (corp_code, corp_name, stock_code, corp_cls)
     SELECT lpad(c::text, 8, '0'), '합성회사' || c, lpad((100000 + c)::text, 6, '0'), 'K'
     FROM generate_series(1, $1::int) AS c`,
    [CORPS],
  );
  // 스냅숏: 5개 연도 × (CFS, OFS) × 230행 (BS 70 / IS 40 / CIS 30 / CF 50 / SCE 40, 비표준 약 11%)
  await pool.query(
    `INSERT INTO fin_full_statement
       (corp_code, bsns_year, reprt_code, fs_div, status, rcept_no, currency, rows,
        row_count, main_row_count, nonstandard_count, rejected_count,
        fetched_at, attempted_at, consecutive_failures, updated_at)
     SELECT lpad(c::text, 8, '0'), y, '11011', f.fs, 'ok',
            lpad((y + 1)::text || '0301' || lpad(c::text, 6, '0'), 14, '0'), 'KRW',
            r.rows, $3::int, $3::int - 40, 20, 0, now(), now(), 0, now()
     FROM generate_series(1, $1::int) AS c
     CROSS JOIN unnest($2::int[]) AS y
     CROSS JOIN (SELECT 'CFS' AS fs UNION ALL SELECT 'OFS') AS f
     CROSS JOIN LATERAL (
       SELECT jsonb_agg(
         jsonb_build_object(
           'sj', CASE WHEN k <= 70 THEN 'BS' WHEN k <= 110 THEN 'IS' WHEN k <= 140 THEN 'CIS'
                      WHEN k <= 190 THEN 'CF' ELSE 'SCE' END,
           'id', CASE WHEN k % 9 = 0 THEN '-표준계정코드 미사용-' ELSE 'ifrs-full_Synthetic' || k END,
           'nm', '합성 계정 ' || k,
           'detail', '-',
           'ord', k,
           'amt', CASE WHEN (c + y + k) % 17 = 0 THEN NULL
                       ELSE (((c::bigint * 7919 + y * 31 + k * 17) % 1000003 + 1) * 1000000)::text END
         ) ORDER BY k
       ) AS rows
       FROM generate_series(1, $3::int) AS k
     ) AS r`,
    [CORPS, [...YEARS], ROWS_PER_SNAPSHOT],
  );
  // 결산일 (주요계정, 회사 × 연도 × 기준 1행)
  await pool.query(
    `INSERT INTO fin_key_account
       (corp_code, bsns_year, reprt_code, fs_div, account_key, sj_div, account_nm, ord, currency,
        rcept_no, thstrm_dt, period_end, thstrm_amount, updated_at)
     SELECT lpad(c::text, 8, '0'), y, '11011', f.fs, 'revenue', 'IS', '매출액', 1, 'KRW',
            lpad((y + 1)::text || '0301' || lpad(c::text, 6, '0'), 14, '0'),
            y::text || '.12.31 현재', make_date(y, 12, 31), 1000000, now()
     FROM generate_series(1, $1::int) AS c
     CROSS JOIN unnest($2::int[]) AS y
     CROSS JOIN (SELECT 'CFS' AS fs UNION ALL SELECT 'OFS') AS f`,
    [CORPS, [...YEARS]],
  );
  // 관심 회사 일부와 활성 작업 몇 건 (조회 경로가 비어 있지 않게)
  await pool.query(
    `INSERT INTO workspace_member (corp_code, effective_from, backfill_status, created_by)
     SELECT lpad(c::text, 8, '0'), now(), 'done', 'test' FROM generate_series(1, 10) AS c`,
  );
  await pool.query(
    `INSERT INTO jobs (queue, payload, dedupe_key)
     SELECT 'fin.fetch_full', jsonb_build_object('corpCode', lpad(c::text, 8, '0'), 'reason', 'scheduled'),
            'fin.fetch_full:' || lpad(c::text, 8, '0')
     FROM generate_series(1, 5) AS c`,
  );
  await db.execute(sql`ANALYZE corp`);
  await db.execute(sql`ANALYZE fin_full_statement`);
  await db.execute(sql`ANALYZE fin_key_account`);
  await db.execute(sql`ANALYZE jobs`);
}, 300_000);

afterAll(async () => {
  uninstallWebDeps();
  await truncateAll(db);
  await close();
});

interface PlanNode {
  'Node Type': string;
  'Relation Name'?: string;
  'Index Name'?: string;
  Plans?: PlanNode[];
}
function flatten(node: PlanNode): PlanNode[] {
  return [node, ...(node.Plans ?? []).flatMap(flatten)];
}

/** 제품이 실행한 SQL(와 인자)을 기록하는 db 래퍼 */
function recording(): { wrapped: DbOrTx; captured: Array<{ sql: string; params: unknown[] }> } {
  const captured: Array<{ sql: string; params: unknown[] }> = [];
  const wrapped = new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === 'execute') {
        return (query: SQL) => {
          const q = dialect.sqlToQuery(query);
          captured.push({ sql: q.sql, params: q.params });
          return target.execute(query);
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  }) as DbOrTx;
  return { wrapped, captured };
}

async function planOf(stmt: { sql: string; params: unknown[] }): Promise<PlanNode[]> {
  const res = await pool.query(`EXPLAIN (FORMAT JSON) ${stmt.sql}`, stmt.params);
  const raw = (res.rows[0] as Record<string, unknown>)['QUERY PLAN'];
  const parsed = (typeof raw === 'string' ? JSON.parse(raw) : raw) as Array<{ Plan: PlanNode }>;
  return flatten(parsed[0]!.Plan);
}

const scansOf = (nodes: PlanNode[], rel: string) => nodes.filter((n) => n['Relation Name'] === rel);
const indexesUsed = (nodes: PlanNode[]) =>
  nodes.map((n) => n['Index Name']).filter((x): x is string => typeof x === 'string');

describe('합성 모집단', () => {
  it('규모가 의도한 대로 준비되었다 (2,000 스냅숏 × 230행, 모두 ok, 행 수 열과 jsonb 길이가 같다)', async () => {
    const r = await db.execute(sql`
      SELECT count(*)::int AS n, count(DISTINCT corp_code)::int AS corps,
             min(jsonb_array_length(rows))::int AS lo, max(jsonb_array_length(rows))::int AS hi,
             bool_and(row_count = jsonb_array_length(rows)) AS counts_ok,
             bool_and(status = 'ok') AS all_ok,
             (pg_total_relation_size('fin_full_statement') / 1024 / 1024)::int AS mb
      FROM fin_full_statement`);
    const row = r.rows[0] as {
      n: number;
      corps: number;
      lo: number;
      hi: number;
      counts_ok: boolean;
      all_ok: boolean;
      mb: number;
    };
    expect(row).toMatchObject({
      n: CORPS * YEARS.length * 2,
      corps: CORPS,
      lo: ROWS_PER_SNAPSHOT,
      hi: ROWS_PER_SNAPSHOT,
      counts_ok: true,
      all_ok: true,
    });
    expect(row.mb).toBeGreaterThan(5);
    const amt = await db.execute(sql`
      SELECT count(*)::int AS bad FROM fin_full_statement, jsonb_array_elements(rows) e
      WHERE jsonb_typeof(e->'amt') NOT IN ('string', 'null') AND bsns_year = 2025 AND corp_code <= '00000010'`);
    expect((amt.rows[0] as { bad: number }).bad).toBe(0);
  });
});

describe('실행 계획: 보조 인덱스 없이 PK 로 충분하다', () => {
  it('getFullStatements 의 모든 SELECT 에서 fin_full_statement·fin_key_account 순차 스캔이 없고 fin_full_statement_pk 를 쓴다', async () => {
    const { wrapped, captured } = recording();
    const d = await getFullStatements(
      { a: corpCodeOf(3), b: corpCodeOf(4), year: null, basis: 'auto' },
      {},
      wrapped,
    );
    expect(d.statements).toHaveLength(4);
    expect(captured.length).toBeGreaterThanOrEqual(4); // 회사, 작업, 스냅숏 메타데이터, 행
    const plans = await Promise.all(captured.map(planOf));
    plans.forEach((nodes, i) => {
      for (const rel of ['fin_full_statement', 'fin_key_account']) {
        const seq = scansOf(nodes, rel).filter((n) => n['Node Type'] === 'Seq Scan');
        expect(seq, `문장 ${i + 1} ${rel}: ${captured[i]!.sql.slice(0, 70)}`).toEqual([]);
      }
    });
    // 스냅숏 메타데이터 문장과 행 문장은 PK 인덱스를 쓴다
    const metaIdx = captured.findIndex((c) => /row_count/.test(c.sql) && /period_end/.test(c.sql));
    const rowsIdx = captured.findIndex((c) =>
      /SELECT s\.corp_code, s\.fs_div, s\.rows/.test(c.sql),
    );
    expect(metaIdx).toBeGreaterThanOrEqual(0);
    expect(rowsIdx).toBeGreaterThanOrEqual(0);
    for (const idx of [metaIdx, rowsIdx]) {
      const used = indexesUsed(plans[idx]!).filter((n) => n.startsWith('fin_full_statement'));
      expect(used.length, `문장 ${idx + 1}`).toBeGreaterThan(0);
      expect(new Set(used)).toEqual(new Set(['fin_full_statement_pk']));
    }
    // 결산일 서브쿼리는 fin_key_account_pk 를 쓴다
    const keyUsed = indexesUsed(plans[metaIdx]!).filter((n) => n.startsWith('fin_key_account'));
    expect(new Set(keyUsed)).toEqual(new Set(['fin_key_account_pk']));
  });

  it('원본 테이블(fin_raw_statement)을 읽는 문장이 하나도 없다', async () => {
    const { wrapped, captured } = recording();
    await getFullStatements(
      { a: corpCodeOf(5), b: corpCodeOf(6), year: 2024, basis: 'cfs' },
      { includeAdminDetails: true },
      wrapped,
    );
    expect(captured.length).toBeGreaterThan(0);
    for (const c of captured) expect(c.sql).not.toMatch(/fin_raw_statement/);
  });

  it('대기 중 작업 조회는 jobs_dedupe_key_active_uq 조건(status in queued/running)과 같은 술어를 쓴다', async () => {
    const { wrapped, captured } = recording();
    await getFullStatements(
      { a: corpCodeOf(1), b: corpCodeOf(2), year: null, basis: 'auto' },
      {},
      wrapped,
    );
    const jobsSql = captured.find((c) => /FROM jobs/.test(c.sql))!;
    expect(jobsSql.sql).toMatch(/dedupe_key = ANY/);
    expect(jobsSql.sql).toMatch(/status IN \('queued', 'running'\)/);
    const idx = await db.execute(
      sql`SELECT indexdef FROM pg_indexes WHERE indexname = 'jobs_dedupe_key_active_uq'`,
    );
    expect((idx.rows[0] as { indexdef: string }).indexdef).toMatch(
      /queued.*running|running.*queued/,
    );
  });

  it('보조 인덱스가 따로 없다 (fin_full_statement·fin_raw_statement 의 인덱스는 PK 하나씩)', async () => {
    const r = await db.execute(sql`
      SELECT tablename, indexname FROM pg_indexes
      WHERE schemaname = 'public' AND tablename IN ('fin_full_statement', 'fin_raw_statement')
      ORDER BY tablename`);
    expect(r.rows).toEqual([
      { tablename: 'fin_full_statement', indexname: 'fin_full_statement_pk' },
      { tablename: 'fin_raw_statement', indexname: 'fin_raw_statement_pk' },
    ]);
  });
});

describe('지연', () => {
  it(`getFullStatements 전체(스냅숏 트랜잭션, 모든 SELECT) p95 < ${P95_LIMIT_MS} ms — 200개 결정적 쌍, 정확성은 매 블록 단언`, async () => {
    const rand = rng(20261215);
    const pairs: Array<[number, number]> = [];
    for (let i = 0; i < SAMPLES; i++) {
      const a = 1 + Math.floor(rand() * CORPS);
      let b = 1 + Math.floor(rand() * CORPS);
      if (b === a) b = (b % CORPS) + 1;
      pairs.push([a, b]);
    }
    const years = [2025, 2024, 2023, 2022, 2021];
    for (const [a, b] of pairs.slice(0, 5)) {
      await getFullStatements({ a: corpCodeOf(a), b: corpCodeOf(b), year: null, basis: 'auto' });
    }
    const m = await measureBlocks(
      MAX_BLOCKS,
      async () => {
        const times: number[] = [];
        for (const [a, b] of pairs) {
          const t = performance.now();
          const d = await getFullStatements({
            a: corpCodeOf(a),
            b: corpCodeOf(b),
            year: null,
            basis: 'auto',
          });
          times.push(performance.now() - t);
          // 정확성: 창, 두 회사, 스냅숏 20개(2 × 5 × 2), 표시 연도(최신)의 행 4세트 × 230행
          expect(d.years).toEqual(years);
          expect(d.year).toBe(2025);
          expect(d.companies.map((c) => c.corpCode).sort()).toEqual(
            [corpCodeOf(a), corpCodeOf(b)].sort(),
          );
          expect(d.snapshots).toHaveLength(20);
          expect(d.statements).toHaveLength(4);
          for (const s of d.statements) {
            expect(s.rows).toHaveLength(ROWS_PER_SNAPSHOT);
            expect(s.invalidRows).toBe(0);
          }
        }
        return times;
      },
      P95_LIMIT_MS,
    );
    console.info(
      `[full-statements-perf] getFullStatements p95 blocks=[${m.p95s.map((x) => x.toFixed(1)).join(', ')}]ms (n=${SAMPLES}/block, 스냅숏 2,000 × 230행)`,
    );
    expect(
      m.best,
      `getFullStatements 블록별 p95 [${m.p95s.map((x) => x.toFixed(1)).join(', ')}]ms (한도 ${P95_LIMIT_MS}ms, 최대 ${MAX_BLOCKS}블록) ${loadNote()}`,
    ).toBeLessThan(P95_LIMIT_MS);
  }, 300_000);
});

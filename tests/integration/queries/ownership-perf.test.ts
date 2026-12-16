// P4-M2 (P4-23, ADR-085): 지분 현황 읽기 모델의 실행 계획과 지연.
// - 합성 모집단: 회사 200곳(관심 11 + 이전 관심 5), 회사마다 대량보유 40건(무거운 회사 1곳은 400건), D001 목록 120건,
//   최대주주 현황 3개 연도 × 27행, 변동 5개 연도 × 41행, 주식 수 5개 연도 × 7행, 출처 상태 2행, 저장된 공시 4,000건 + 무관한 공시 10만 건
//   (filing 조인이 공시 표 크기에 비례해 느려지지 않는지), 대기 작업 (결정적·합성 값만)
// - 실행 계획: 제품이 실행한 SQL 을 그대로 가로채 EXPLAIN 한다 (사본이 어긋나지 않는다).
//   상세: 지분 표(own_*)의 순차 스캔이 없고 PK 인덱스(own_*_pk)를 쓴다. 목록: 지분 표가 작아 계획기가 순차 스캔을 고를 수 있으므로
//   (실행마다 달라진다) 순차 스캔을 금지한 계획(enable_seqscan=off)에서 PK 인덱스만으로 풀 수 있음을 확인한다 → 보조 인덱스는 필요 없다.
// - 지연: getOwnershipDetail(스냅숏 트랜잭션, 모든 SELECT)을 결정적으로 고른 회사 200곳에 대해, getOwnershipOverview 를 200번 재고
//   최대 3블록 중 최선 블록의 p95 < 200 ms (ADR-085, 한도를 measureBlocks 에 명시적으로 넘긴다). 정확성은 매 블록 단언한다.
import { PgDialect } from 'drizzle-orm/pg-core';
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DbOrTx } from '@/db/client';
import {
  buildOwnershipDetailView,
  OWNERSHIP_TIMELINE_LIMIT,
  type OwnershipDetailDTO,
} from '@/lib/ownership-view';
import { getOwnershipDetail, getOwnershipOverview } from '@/server/queries/ownership';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { loadNote, measureBlocks } from '../../support/measure';
import { installWebDeps, uninstallWebDeps } from '../../support/web';

const { db, pool, close } = createTestDb({ max: 5 });
const clock = createFakeClock('2026-12-17T03:00:00.000Z');
const dialect = new PgDialect();

const CORPS = 200;
const WATCHED = 11;
const FORMER = 5;
const HEAVY = 1; // 무거운 회사 (대량보유 400건)
const MAJORS = 40;
const HEAVY_MAJORS = 400;
const METAS = 120;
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
  // 관심 회사 11곳, 이전 관심 회사 5곳
  await pool.query(
    `INSERT INTO workspace_member (corp_code, effective_from, effective_to, backfill_status, created_by)
     SELECT lpad(c::text, 8, '0'), now() - interval '100 days',
            CASE WHEN c <= $1::int THEN NULL ELSE now() - interval '10 days' END, 'done', 'test'
     FROM generate_series(1, $1::int + $2::int) AS c`,
    [WATCHED, FORMER],
  );
  // 출처 상태 (회사 × 2)
  await pool.query(
    `INSERT INTO own_source_state (corp_code, source, status, row_count, fetched_at, attempted_at, updated_at)
     SELECT lpad(c::text, 8, '0'), s, 'ok', 0, now(), now(), now()
     FROM generate_series(1, $1::int) AS c CROSS JOIN (VALUES ('majorstock'), ('d001_list')) AS v(s)`,
    [CORPS],
  );
  // 대량보유 보고: 회사마다 40건, 무거운 회사는 400건. 일부는 정정으로 대체됨
  await pool.query(
    `INSERT INTO own_major_holding (corp_code, rcept_no, rcept_dt, report_tp, repror, repror_key, stkqy, stkqy_irds,
                                    stkrt, stkrt_irds, report_resn, raw, superseded_at, first_seen_at, updated_at)
     SELECT lpad(c::text, 8, '0'), '2026' || lpad((c * 1000 + i)::text, 10, '0'),
            DATE '2024-12-20' + ((i * 7 + c) % 700), '일반', '보고자' || (i % 9), '보고자' || (i % 9),
            ((c::bigint * 7919 + i * 31) % 1000003 + 1) * 1000, ((i % 21) - 10) * 1000,
            ((c + i) % 4000)::numeric / 100, ((i % 21) - 10)::numeric / 100, '단순 투자 목적',
            '{}'::jsonb, CASE WHEN i % 25 = 0 THEN now() ELSE NULL END, now(), now()
     FROM generate_series(1, $1::int) AS c
     CROSS JOIN LATERAL generate_series(1, CASE WHEN c = $2::int THEN $3::int ELSE $4::int END) AS i`,
    [CORPS, HEAVY, HEAVY_MAJORS, MAJORS],
  );
  // D001 목록 (대량보유와 접수번호가 겹치지 않는다)
  await pool.query(
    `INSERT INTO own_filing_meta (corp_code, rcept_no, rcept_dt, report_nm, base_report_nm, is_amendment, flr_nm,
                                  first_seen_at, updated_at)
     SELECT lpad(c::text, 8, '0'), '2019' || lpad((c * 1000 + i)::text, 10, '0'),
            DATE '2015-02-01' + (i * 17 % 1500), '주식등의대량보유상황보고서(일반)',
            '주식등의대량보유상황보고서(일반)', false, '제출인' || (i % 7), now(), now()
     FROM generate_series(1, $1::int) AS c CROSS JOIN generate_series(1, $2::int) AS i`,
    [CORPS, METAS],
  );
  // 기간 머리: hyslr 3개 연도, hyslr_chg·stock_tot 5개 연도 (모두 ok)
  await pool.query(
    `INSERT INTO own_period_report (corp_code, source, bsns_year, reprt_code, status, rcept_no, stlm_dt, row_count,
                                    content_sha256, fetched_at, attempted_at, updated_at)
     SELECT lpad(c::text, 8, '0'), s.src, y, '11011', 'ok', (y + 1)::text || '0315' || lpad(c::text, 6, '0'),
            make_date(y, 12, 31), 1, repeat('a', 64), now(), now(), now()
     FROM generate_series(1, $1::int) AS c
     CROSS JOIN (VALUES ('hyslr', 3), ('hyslr_chg', 5), ('stock_tot', 5)) AS s(src, n)
     CROSS JOIN LATERAL generate_series(2025 - s.n + 1, 2025) AS y`,
    [CORPS],
  );
  // 최대주주 현황: 3개 연도 × 27행 (마지막 두 행은 합계 행: 보통주·우선주)
  await pool.query(
    `INSERT INTO own_holder (corp_code, bsns_year, reprt_code, seq, rcept_no, nm, nm_key, relate, stock_knd, is_total,
                             bsis_posesn_stock_co, bsis_posesn_stock_qota_rt, trmend_posesn_stock_co,
                             trmend_posesn_stock_qota_rt, rm, raw)
     SELECT lpad(c::text, 8, '0'), y, '11011', q, (y + 1)::text || '0315' || lpad(c::text, 6, '0'),
            CASE WHEN q >= 25 THEN '계' ELSE '합성주주' || q END, CASE WHEN q >= 25 THEN '계' ELSE '합성주주' || q END,
            '본인', CASE WHEN q = 26 THEN '우선주' ELSE '보통주' END, q >= 25,
            (c::bigint * 100 + q) * 1000, ((c + q) % 4000)::numeric / 100, (c::bigint * 100 + q) * 1100,
            ((c + q + 3) % 4000)::numeric / 100, '-', '{}'::jsonb
     FROM generate_series(1, $1::int) AS c
     CROSS JOIN generate_series(2023, 2025) AS y
     CROSS JOIN generate_series(0, 26) AS q`,
    [CORPS],
  );
  // 최대주주 변동: 5개 연도 × 41행
  await pool.query(
    `INSERT INTO own_holder_change (corp_code, bsns_year, reprt_code, seq, rcept_no, change_on, mxmm_shrholdr_nm,
                                    posesn_stock_co, qota_rt, change_cause, rm, raw)
     SELECT lpad(c::text, 8, '0'), y, '11011', q, (y + 1)::text || '0315' || lpad(c::text, 6, '0'),
            make_date(y, 1 + q % 12, 1 + q % 27), '합성대주주' || q, (c::bigint * 100 + q) * 1000,
            ((c + q) % 4000)::numeric / 100, '장내매수', NULL, '{}'::jsonb
     FROM generate_series(1, $1::int) AS c
     CROSS JOIN generate_series(2021, 2025) AS y CROSS JOIN generate_series(0, 40) AS q`,
    [CORPS],
  );
  // 주식 수: 5개 연도 × 7행
  await pool.query(
    `INSERT INTO own_share_total (corp_code, bsns_year, reprt_code, seq, rcept_no, se, isu_stock_totqy,
                                  now_to_isu_stock_totqy, istc_totqy, tesstk_co, distb_stock_co, raw)
     SELECT lpad(c::text, 8, '0'), y, '11011', q, (y + 1)::text || '0315' || lpad(c::text, 6, '0'),
            '구분' || q, 1000000000, 100000000, 90000000 + q, 500000, 89500000 + q, '{}'::jsonb
     FROM generate_series(1, $1::int) AS c
     CROSS JOIN generate_series(2021, 2025) AS y CROSS JOIN generate_series(0, 6) AS q`,
    [CORPS],
  );
  // 저장된 공시 (대량보유 앞 20건 → 출처 링크가 /filings/…)
  await pool.query(
    `INSERT INTO filing (rcept_no, corp_code, corp_name, report_nm, base_report_nm, category, classifier_version,
                         rcept_dt, first_seen_at, raw, origin, is_backfill)
     SELECT '2026' || lpad((c * 1000 + i)::text, 10, '0'), lpad(c::text, 8, '0'), '합성회사' || c,
            '주식등의대량보유상황보고서(일반)', '주식등의대량보유상황보고서(일반)', 'large_holding', 1,
            DATE '2025-06-01', now(), '{}'::jsonb, 'list', false
     FROM generate_series(1, $1::int) AS c CROSS JOIN generate_series(1, 20) AS i`,
    [CORPS],
  );
  // 지분과 무관한 공시 10만 건 (filing 조인 비용이 공시 표 크기에 묶이지 않는지 보기 위한 규모)
  await pool.query(
    `INSERT INTO filing (rcept_no, corp_code, corp_name, report_nm, base_report_nm, category, classifier_version,
                         rcept_dt, first_seen_at, raw, origin, is_backfill)
     SELECT '2027' || lpad(i::text, 10, '0'), lpad(((i % $1::int) + 1)::text, 8, '0'), '합성회사', '사업보고서',
            '사업보고서', 'periodic_report', 1, DATE '2025-06-01' + (i % 300), now(), '{}'::jsonb, 'list', false
     FROM generate_series(1, 100000) AS i`,
    [CORPS],
  );
  // 대기 작업 몇 건 (조회 경로가 비어 있지 않게)
  await pool.query(
    `INSERT INTO jobs (queue, payload, dedupe_key)
     SELECT 'ownership.refresh', jsonb_build_object('corpCode', lpad(c::text, 8, '0'), 'reason', 'manual'),
            'ownership.refresh:' || lpad(c::text, 8, '0')
     FROM generate_series(1, 5) AS c`,
  );
  for (const t of [
    'corp',
    'workspace_member',
    'own_source_state',
    'own_major_holding',
    'own_filing_meta',
    'own_period_report',
    'own_holder',
    'own_holder_change',
    'own_share_total',
    'filing',
    'jobs',
  ]) {
    await db.execute(sql.raw(`ANALYZE ${t}`));
  }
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

const OWN_TABLES = [
  'own_source_state',
  'own_major_holding',
  'own_filing_meta',
  'own_period_report',
  'own_holder',
  'own_holder_change',
  'own_share_total',
];
const ownScans = (nodes: PlanNode[]) =>
  nodes.filter((n) => n['Relation Name'] !== undefined && OWN_TABLES.includes(n['Relation Name']));
const indexesUsed = (nodes: PlanNode[]) =>
  nodes.map((n) => n['Index Name']).filter((x): x is string => typeof x === 'string');

type Found = Extract<OwnershipDetailDTO, { kind: 'found' }>;

describe('합성 모집단', () => {
  it('규모가 의도한 대로 준비되었다 (표별 행 수, 관심 11 + 이전 5, 보조 인덱스 없음)', async () => {
    const r = await db.execute(sql`
      SELECT (SELECT count(*)::int FROM own_major_holding) AS majors,
             (SELECT count(*)::int FROM own_major_holding WHERE superseded_at IS NOT NULL) AS superseded,
             (SELECT count(*)::int FROM own_major_holding WHERE corp_code = ${corpCodeOf(HEAVY)}) AS heavy,
             (SELECT count(*)::int FROM own_filing_meta) AS metas,
             (SELECT count(*)::int FROM own_period_report) AS periods,
             (SELECT count(*)::int FROM own_holder) AS holders,
             (SELECT count(*)::int FROM own_holder_change) AS changes,
             (SELECT count(*)::int FROM own_share_total) AS shares,
             (SELECT count(*)::int FROM workspace_member WHERE effective_to IS NULL) AS watched,
             (SELECT count(*)::int FROM workspace_member WHERE effective_to IS NOT NULL) AS former,
             (SELECT count(*)::int FROM jobs) AS jobs`);
    const row = r.rows[0] as Record<string, number>;
    expect(row).toMatchObject({
      majors: (CORPS - 1) * MAJORS + HEAVY_MAJORS,
      heavy: HEAVY_MAJORS,
      metas: CORPS * METAS,
      periods: CORPS * 13,
      holders: CORPS * 3 * 27,
      changes: CORPS * 5 * 41,
      shares: CORPS * 5 * 7,
      watched: WATCHED,
      former: FORMER,
      jobs: 5,
    });
    expect(row.superseded).toBeGreaterThan(0);
    const idx = await db.execute(sql`
      SELECT tablename, indexname FROM pg_indexes
      WHERE schemaname = 'public' AND tablename LIKE 'own\\_%' ORDER BY tablename`);
    const names = (idx.rows as Array<{ tablename: string; indexname: string }>).map(
      (x) => `${x.tablename}:${x.indexname}`,
    );
    expect(names).toEqual([
      'own_filing_meta:own_filing_meta_pk',
      'own_holder:own_holder_pk',
      'own_holder_change:own_holder_change_pk',
      'own_major_holding:own_major_holding_pk',
      'own_period_report:own_period_report_pk',
      'own_share_total:own_share_total_pk',
      'own_source_state:own_source_state_pk',
    ]);
  });
});

/** 순차 스캔을 금지한 연결에서 EXPLAIN (인덱스로 풀 수 있는지 결정적으로 확인) */
async function planWithoutSeqScan(stmt: { sql: string; params: unknown[] }): Promise<PlanNode[]> {
  const client = await pool.connect();
  try {
    await client.query('SET enable_seqscan = off');
    const res = await client.query(`EXPLAIN (FORMAT JSON) ${stmt.sql}`, stmt.params);
    const raw = (res.rows[0] as Record<string, unknown>)['QUERY PLAN'];
    const parsed = (typeof raw === 'string' ? JSON.parse(raw) : raw) as Array<{ Plan: PlanNode }>;
    return flatten(parsed[0]!.Plan);
  } finally {
    await client.query('RESET enable_seqscan');
    client.release();
  }
}

describe('실행 계획: 보조 인덱스 없이 PK 로 충분하다', () => {
  it('getOwnershipDetail 의 모든 SELECT 에서 지분 표·공시 표 순차 스캔이 없고 각 표의 PK 인덱스를 쓴다 (무거운 회사)', async () => {
    const { wrapped, captured } = recording();
    const d = await getOwnershipDetail(corpCodeOf(HEAVY), wrapped);
    expect(d.kind).toBe('found');
    expect(captured.length).toBeGreaterThanOrEqual(9);
    const plans = await Promise.all(captured.map(planOf));
    const touched = new Set<string>();
    plans.forEach((nodes, i) => {
      for (const n of nodes.filter((x) => x['Relation Name'] !== undefined)) {
        const rel = n['Relation Name']!;
        if (OWN_TABLES.includes(rel)) touched.add(rel);
        if (OWN_TABLES.includes(rel) || rel === 'filing') {
          expect(n['Node Type'], `문장 ${i + 1} ${rel}: ${captured[i]!.sql.slice(0, 80)}`).not.toBe(
            'Seq Scan',
          );
        }
      }
      for (const idx of indexesUsed(nodes).filter((x) => x.startsWith('own_'))) {
        expect(idx, `문장 ${i + 1}`).toMatch(/^own_[a-z_]+_pk$/);
      }
    });
    // 상세가 읽는 일곱 표를 모두 계획에서 확인했다
    expect([...touched].sort()).toEqual([...OWN_TABLES].sort());
    // 대량보유 문장: PK 로 corp 범위를 읽는다 (정렬을 위한 Sort 는 허용, 순차 스캔은 불가)
    const majorIdx = captured.findIndex((c) => /FROM own_major_holding h\b/.test(c.sql));
    expect(majorIdx).toBeGreaterThanOrEqual(0);
    expect(new Set(indexesUsed(plans[majorIdx]!).filter((x) => x.startsWith('own_major')))).toEqual(
      new Set(['own_major_holding_pk']),
    );
    // filing 조인도 인덱스로만 읽는다 (순차 스캔 아님은 위에서 확인)
    expect(indexesUsed(plans[majorIdx]!).some((x) => x.startsWith('filing'))).toBe(true);
  });

  it('getOwnershipOverview: 순차 스캔을 금지하면 모든 SELECT 가 지분 표의 PK 인덱스만으로 풀린다 (보조 인덱스 불필요)', async () => {
    const { wrapped, captured } = recording();
    const d = await getOwnershipOverview(wrapped);
    expect(d.active).toHaveLength(WATCHED);
    expect(d.former).toHaveLength(FORMER);
    expect(captured.length).toBeGreaterThanOrEqual(7);
    const natural = await Promise.all(captured.map(planOf));
    const forced = await Promise.all(captured.map(planWithoutSeqScan));
    // 자연 계획: 지분 표가 작아 계획기가 순차 스캔을 고를 수 있다 (실행마다 달라질 수 있어 기록만 한다)
    const naturalSeq = natural.flatMap((nodes, i) =>
      ownScans(nodes)
        .filter((n) => n['Node Type'] === 'Seq Scan')
        .map((n) => `문장 ${i + 1} ${n['Relation Name']}`),
    );
    console.info(
      `[ownership-perf] overview 자연 계획의 지분 표 순차 스캔: [${naturalSeq.join(', ')}]`,
    );
    // 강제 계획: 지분 표는 PK 인덱스로만 접근한다
    const touched = new Set<string>();
    forced.forEach((nodes, i) => {
      for (const n of ownScans(nodes)) {
        touched.add(n['Relation Name']!);
        expect(n['Node Type'], `문장 ${i + 1} ${n['Relation Name']}`).not.toBe('Seq Scan');
      }
      for (const idx of indexesUsed(nodes).filter((x) => x.startsWith('own_'))) {
        expect(idx, `문장 ${i + 1}`).toMatch(/^own_[a-z_]+_pk$/);
      }
    });
    // 목록이 읽는 표: 출처 상태, 기간 머리, 최대주주 현황(합계 행), 대량보유
    expect([...touched].sort()).toEqual(
      ['own_holder', 'own_major_holding', 'own_period_report', 'own_source_state'].sort(),
    );
    // 큰 표(대량보유·최대주주 현황·기간 머리)는 자연 계획에서도 대량보유가 순차 스캔이 아니다
    expect(naturalSeq.filter((x) => /own_major_holding/.test(x))).toEqual([]);
  });

  it('두 읽기가 실행한 SQL 은 응답 원본·내용 해시·관리자 진단 열을 읽지 않는다', async () => {
    const a = recording();
    await getOwnershipOverview(a.wrapped);
    await getOwnershipDetail(corpCodeOf(2), a.wrapped);
    expect(a.captured.length).toBeGreaterThan(10);
    for (const c of a.captured) {
      expect(c.sql).not.toMatch(
        /last_error_class|last_dart_status|consecutive_failures|content_sha256|\braw\b/,
      );
      expect(c.sql).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/i);
    }
  });

  it('대기 작업 조회는 jobs_dedupe_key_active_uq 조건(status in queued/running)과 같은 술어를 쓴다', async () => {
    const { wrapped, captured } = recording();
    await getOwnershipDetail(corpCodeOf(1), wrapped);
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
});

describe('지연', () => {
  it(`getOwnershipDetail 전체(스냅숏 트랜잭션, 모든 SELECT) p95 < ${P95_LIMIT_MS} ms — 결정적 회사 ${SAMPLES}곳(무거운 회사 포함), 정확성은 매 블록 단언`, async () => {
    const rand = rng(20261217);
    const picks: number[] = [HEAVY, 2, 15, 16, 17];
    while (picks.length < SAMPLES) picks.push(1 + Math.floor(rand() * CORPS));
    for (const n of picks.slice(0, 5)) await getOwnershipDetail(corpCodeOf(n));
    const m = await measureBlocks(
      MAX_BLOCKS,
      async () => {
        const times: number[] = [];
        for (const n of picks) {
          const t = performance.now();
          const d = await getOwnershipDetail(corpCodeOf(n));
          times.push(performance.now() - t);
          // 정확성: 회사, 구획별 행 수, 대량보유 상한(301행까지 읽음), 대체 건수
          expect(d.kind).toBe('found');
          const f = d as Found;
          expect(f.corp.corpCode).toBe(corpCodeOf(n));
          expect(f.periodReports).toHaveLength(13);
          expect(f.holders).toHaveLength(3 * 27);
          expect(f.changes).toHaveLength(5 * 41);
          expect(f.shareTotals).toHaveLength(5 * 7);
          const total = n === HEAVY ? HEAVY_MAJORS : MAJORS;
          const superseded = Math.floor(total / 25);
          expect(f.majorStats.supersededCount).toBe(superseded);
          expect(f.majors).toHaveLength(Math.min(total - superseded, OWNERSHIP_TIMELINE_LIMIT + 1));
          expect(f.metas).toHaveLength(Math.min(METAS, OWNERSHIP_TIMELINE_LIMIT + 1));
          expect(f.corp.isWatched).toBe(n <= WATCHED);
        }
        return times;
      },
      P95_LIMIT_MS,
    );
    console.info(
      `[ownership-perf] getOwnershipDetail p95 blocks=[${m.p95s.map((x) => x.toFixed(1)).join(', ')}]ms (n=${SAMPLES}/block, 대량보유 ${(CORPS - 1) * MAJORS + HEAVY_MAJORS}건, 변동 ${CORPS * 5 * 41}행)`,
    );
    expect(
      m.best,
      `getOwnershipDetail 블록별 p95 [${m.p95s.map((x) => x.toFixed(1)).join(', ')}]ms (한도 ${P95_LIMIT_MS}ms, 최대 ${MAX_BLOCKS}블록) ${loadNote()}`,
    ).toBeLessThan(P95_LIMIT_MS);
  }, 300_000);

  it(`뷰 모델 조립까지 포함한 가장 무거운 상세(대량보유 400건 + D001 120건)도 p95 < ${P95_LIMIT_MS} ms`, async () => {
    for (let i = 0; i < 3; i++) {
      buildOwnershipDetailView(await getOwnershipDetail(corpCodeOf(HEAVY)), { isAdmin: true });
    }
    const m = await measureBlocks(
      MAX_BLOCKS,
      async () => {
        const times: number[] = [];
        for (let i = 0; i < 60; i++) {
          const t = performance.now();
          const v = buildOwnershipDetailView(await getOwnershipDetail(corpCodeOf(HEAVY)), {
            isAdmin: true,
          });
          times.push(performance.now() - t);
          expect(v.kind).toBe('ok');
          if (v.kind === 'ok') {
            // 수치 행 400 - 대체 16 = 384 → 상한 300 + 목록 행을 합쳐 300 에서 잘린다
            expect(v.large.timeline).toHaveLength(OWNERSHIP_TIMELINE_LIMIT);
            expect(v.large.notes).toContain('가장 최근 300건만 표시합니다');
          }
        }
        return times;
      },
      P95_LIMIT_MS,
    );
    console.info(
      `[ownership-perf] heavy detail+view p95 blocks=[${m.p95s.map((x) => x.toFixed(1)).join(', ')}]ms`,
    );
    expect(
      m.best,
      `heavy detail+view 블록별 p95 [${m.p95s.map((x) => x.toFixed(1)).join(', ')}]ms (한도 ${P95_LIMIT_MS}ms) ${loadNote()}`,
    ).toBeLessThan(P95_LIMIT_MS);
  }, 300_000);

  it(`getOwnershipOverview 전체(관심 ${WATCHED} + 이전 ${FORMER}, 모든 SELECT) p95 < ${P95_LIMIT_MS} ms — 정확성은 매 블록 단언`, async () => {
    await getOwnershipOverview();
    const m = await measureBlocks(
      MAX_BLOCKS,
      async () => {
        const times: number[] = [];
        for (let i = 0; i < SAMPLES; i++) {
          const t = performance.now();
          const d = await getOwnershipOverview();
          times.push(performance.now() - t);
          expect(d.active).toHaveLength(WATCHED);
          expect(d.former).toHaveLength(FORMER);
          const first = d.active[0]!;
          expect(first.corpCode).toBe(corpCodeOf(1));
          expect(first.pending).toBe(true);
          expect(first.latestHyslr!.bsnsYear).toBe(2025);
          expect(first.latestHyslr!.totals).toHaveLength(2);
          expect(first.majorstockStatus).toBe('ok');
          expect(first.recentMajorCount).toBeGreaterThan(0);
          expect(d.active.every((c) => c.hasAnyData)).toBe(true);
        }
        return times;
      },
      P95_LIMIT_MS,
    );
    console.info(
      `[ownership-perf] getOwnershipOverview p95 blocks=[${m.p95s.map((x) => x.toFixed(1)).join(', ')}]ms (n=${SAMPLES}/block)`,
    );
    expect(
      m.best,
      `getOwnershipOverview 블록별 p95 [${m.p95s.map((x) => x.toFixed(1)).join(', ')}]ms (한도 ${P95_LIMIT_MS}ms) ${loadNote()}`,
    ).toBeLessThan(P95_LIMIT_MS);
  }, 300_000);
});

// P3-22 (ADR-052, ADR-085, ADR-093): 전체 모집단 규모에서 재무 비교 읽기 모델의 실행 계획과 지연.
// - 합성 모집단: 4,025 회사 × 5개 연도 × 기준(전 회사 OFS, 69% 는 CFS 도 있음) × 16개 계정 키 ≈ 54만 행.
//   실제 개발 DB(약 34만 행, 2,953 회사)의 약 1.6배라 상한 근사다. 결정적(난수 없음)이며 테스트 DB 에만 쓴다.
// - 실행 계획은 제품이 실행한 SQL 을 그대로 가로채 EXPLAIN 한다 (사본이 어긋나지 않는다): fin_key_account 순차 스캔이 없고
//   fin_key_account_pk 를 쓴다 → 보조 인덱스는 필요 없다 (ADR-093 이월 해소).
// - 지연: getCompare 전체(스냅숏 트랜잭션, 네 SELECT)를 결정적으로 고른 200개 회사 쌍에 대해 재고, 최대 3블록 중 최선 블록의
//   p95 < 200 ms (ADR-085). 정확성(회사 수·연도·행 수)은 매 블록 단언한다.
// - 데이터 필터 검색(searchCompanies requireFinancials)은 3글자 질의 p95 < 500 ms 보호 장치 (AC1 기준).
import { PgDialect } from 'drizzle-orm/pg-core';
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { searchCompanies } from '@/core/master/search';
import type { DbOrTx } from '@/db/client';
import { COMPARE_ACCOUNT_KEYS } from '@/lib/compare-metrics';
import { getCompare } from '@/server/queries/compare';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { loadNote, measureBlocks } from '../../support/measure';
import { installWebDeps, uninstallWebDeps } from '../../support/web';

const { db, pool, close } = createTestDb({ max: 5 });
const clock = createFakeClock('2026-12-15T03:00:00.000Z');
const dialect = new PgDialect();

const CORPS = 4_025;
const NO_DATA_CORPS = 400;
const YEARS = [2021, 2022, 2023, 2024, 2025] as const;
/** 69% 는 연결(CFS)도 있고, 나머지는 별도(OFS)만 있다 */
const CFS_SHARE_PERCENT = 69;
const KEYS = [...COMPARE_ACCOUNT_KEYS, 'net_income_secondary', 'gross_profit', 'cash_equivalents'];
const MAX_BLOCKS = 3;
const SAMPLES = 200;
const P95_LIMIT_MS = 200;
const SEARCH_P95_LIMIT_MS = 500;

const hasCfs = (n: number) => n % 100 < CFS_SHARE_PERCENT;
const corpCodeOf = (n: number) => String(n).padStart(8, '0');

// 결정적 난수 (mulberry32)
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
const SYLLABLES = Array.from(
  '가나다라마바사아자차카타파하경국기남대동명미민부서성소수신안양영오우원유은이인장전정제조지진천태한현호화희금난두리보상선승시연예일재중창치테프환건결공관광권규극도래림만문백봉세송순',
);
const names: string[] = [];

beforeAll(async () => {
  await truncateAll(db);
  await installWebDeps({ db, clock });
  const rand = rng(20261215);
  const total = CORPS + NO_DATA_CORPS;
  const codes: string[] = [];
  for (let i = 1; i <= total; i++) {
    const len = 2 + Math.floor(rand() * 5);
    let name = '';
    for (let k = 0; k < len; k++) name += SYLLABLES[Math.floor(rand() * SYLLABLES.length)];
    names.push(name);
    codes.push(corpCodeOf(i));
  }
  await pool.query(
    `INSERT INTO corp (corp_code, corp_name, stock_code, corp_cls)
     SELECT c, n, CASE WHEN i % 3 = 0 THEN lpad((100000 + i)::text, 6, '0') END, 'K'
     FROM unnest($1::text[], $2::text[]) WITH ORDINALITY AS t(c, n, i)`,
    [codes, names],
  );
  await pool.query(
    `INSERT INTO fin_load_period
       (bsns_year, reprt_code, status, pass_started_at, last_attempt_at, last_completed_at, corp_count, updated_at)
     SELECT y, '11011', 'completed', now(), now(), now(), ${CORPS}, now() FROM unnest($1::int[]) AS y`,
    [[...YEARS]],
  );
  // 사실: 데이터 있는 회사 1..CORPS 의 연도 × 기준 × 계정 키
  await pool.query(
    `INSERT INTO fin_key_account
       (corp_code, bsns_year, reprt_code, fs_div, account_key, sj_div, account_nm, ord, currency,
        rcept_no, thstrm_dt, period_end, thstrm_amount, updated_at)
     SELECT lpad(c::text, 8, '0'), y, '11011', f.fs, k.key,
            CASE WHEN k.ord <= 3 THEN 'IS' ELSE 'BS' END, k.key, k.ord, 'KRW',
            lpad((y + 1)::text || '0301' || lpad(c::text, 6, '0'), 14, '0'),
            y::text || '.12.31 현재', make_date(y, 12, 31),
            CASE WHEN (c + y + k.ord) % 53 = 0 THEN NULL
                 ELSE ((c::bigint * 7919 + y * 31 + k.ord * 17) % 1000003 + 1) * 1000000
                      * CASE WHEN (c + k.ord) % 97 = 0 THEN -1 ELSE 1 END
            END,
            now()
     FROM generate_series(1, $1::int) AS c
     CROSS JOIN unnest($2::int[]) AS y
     CROSS JOIN LATERAL (SELECT 'OFS' AS fs UNION ALL SELECT 'CFS' WHERE c % 100 < $3::int) AS f
     CROSS JOIN unnest($4::text[]) WITH ORDINALITY AS k(key, ord)`,
    [CORPS, [...YEARS], CFS_SHARE_PERCENT, KEYS],
  );
  await db.execute(sql`ANALYZE corp`);
  await db.execute(sql`ANALYZE fin_key_account`);
  await db.execute(sql`ANALYZE fin_load_period`);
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

const finScans = (nodes: PlanNode[]) =>
  nodes.filter((n) => n['Relation Name'] === 'fin_key_account');
/** 계획에서 쓴 인덱스 이름 (Bitmap Heap Scan 은 Relation Name 만, 자식 Bitmap Index Scan 이 Index Name 을 가진다) */
const indexesUsed = (nodes: PlanNode[]) =>
  nodes.map((n) => n['Index Name']).filter((x): x is string => typeof x === 'string');

describe('합성 모집단 (P3-22)', () => {
  it('규모가 의도한 대로 준비되었다 (≥ 50만 행, 4,025 데이터 회사, 5개 연도)', async () => {
    const r = await db.execute(sql`
      SELECT count(*)::int AS n, count(DISTINCT corp_code)::int AS corps, count(DISTINCT bsns_year)::int AS years
      FROM fin_key_account`);
    const row = r.rows[0] as { n: number; corps: number; years: number };
    let expected = 0;
    for (let c = 1; c <= CORPS; c++) expected += YEARS.length * KEYS.length * (hasCfs(c) ? 2 : 1);
    expect(row.n).toBe(expected);
    expect(row.n).toBeGreaterThan(500_000);
    expect(row.corps).toBe(CORPS);
    expect(row.years).toBe(5);
    const corps = await db.execute(sql`SELECT count(*)::int AS n FROM corp`);
    expect((corps.rows[0] as { n: number }).n).toBe(CORPS + NO_DATA_CORPS);
  });
});

describe('실행 계획: 보조 인덱스 없이 PK 로 충분하다 (ADR-093 이월 해소)', () => {
  it('getCompare 의 모든 SELECT 에서 fin_key_account 순차 스캔이 없고, 사실·회사 조회는 fin_key_account_pk 를 쓴다', async () => {
    const { wrapped, captured } = recording();
    await getCompare({ a: corpCodeOf(1), b: corpCodeOf(2) }, wrapped);
    expect(captured).toHaveLength(4); // 연도, 회사, 사실, 빠른 선택
    const plans = await Promise.all(captured.map(planOf));
    plans.forEach((nodes, i) => {
      const seq = finScans(nodes).filter((n) => n['Node Type'] === 'Seq Scan');
      expect(seq, `문장 ${i + 1}: ${captured[i]!.sql.slice(0, 60)}`).toEqual([]);
    });
    // 사실 조회(3번째)와 회사 has_data 확인(2번째)은 PK 인덱스를 쓴다
    for (const idx of [1, 2]) {
      const used = indexesUsed(plans[idx]!).filter((n) => n.startsWith('fin_key_account'));
      expect(used.length, `문장 ${idx + 1}`).toBeGreaterThan(0);
      expect(new Set(used)).toEqual(new Set(['fin_key_account_pk']));
    }
    // 사실 문장은 우리가 의도한 SQL 이다 (계정 키 13개 + 11011 + 연도 범위)
    expect(captured[2]!.sql).toMatch(/FROM fin_key_account k/);
  });

  it('데이터 필터 검색(EXISTS)도 fin_key_account 순차 스캔 없이 PK 로 반 조인한다', async () => {
    const { wrapped, captured } = recording();
    // 이름에 실제로 있는 3글자 부분 문자열
    const probe =
      names[10]!.length >= 3 ? names[10]!.slice(0, 3) : `${names[10]!}${names[11]!}`.slice(0, 3);
    await searchCompanies(wrapped, probe, 20, { requireFinancials: true });
    expect(captured).toHaveLength(1);
    const nodes = await planOf(captured[0]!);
    expect(finScans(nodes).filter((n) => n['Node Type'] === 'Seq Scan')).toEqual([]);
    const used = indexesUsed(nodes).filter((n) => n.startsWith('fin_key_account'));
    expect(used.length).toBeGreaterThan(0);
    expect(new Set(used)).toEqual(new Set(['fin_key_account_pk']));
    expect(captured[0]!.sql).toMatch(/EXISTS/);
  });

  it('보조 인덱스가 따로 없다 (fin_key_account 의 인덱스는 PK 하나)', async () => {
    const r = await db.execute(sql`
      SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'fin_key_account'`);
    expect((r.rows as Array<{ indexname: string }>).map((x) => x.indexname)).toEqual([
      'fin_key_account_pk',
    ]);
  });
});

describe('지연 (P3-22)', () => {
  it(`getCompare 전체(스냅숏 트랜잭션, 4개 SELECT) p95 < ${P95_LIMIT_MS} ms — 200개 결정적 쌍, 정확성은 매 블록 단언`, async () => {
    const rand = rng(77);
    const pairs: Array<[number, number]> = [];
    for (let i = 0; i < SAMPLES; i++) {
      const a = 1 + Math.floor(rand() * CORPS);
      let b = 1 + Math.floor(rand() * CORPS);
      if (b === a) b = (b % CORPS) + 1;
      pairs.push([a, b]);
    }
    // 워밍업 (연결·플랜 캐시)
    for (const [a, b] of pairs.slice(0, 5)) {
      await getCompare({ a: corpCodeOf(a), b: corpCodeOf(b) });
    }
    const m = await measureBlocks(
      MAX_BLOCKS,
      async () => {
        const times: number[] = [];
        for (const [a, b] of pairs) {
          const t = performance.now();
          const d = await getCompare({ a: corpCodeOf(a), b: corpCodeOf(b) });
          times.push(performance.now() - t);
          // 정확성: 연도 창, 두 회사 모두 데이터 있음, 행 수가 모집단 공식과 정확히 같다
          expect(d.years).toEqual([2025, 2024, 2023, 2022, 2021]);
          expect(d.loading).toBe(false);
          expect(d.companies.map((c) => c.corpCode).sort()).toEqual(
            [corpCodeOf(a), corpCodeOf(b)].sort(),
          );
          expect(d.companies.every((c) => c.hasData)).toBe(true);
          const periods = YEARS.length * ((hasCfs(a) ? 2 : 1) + (hasCfs(b) ? 2 : 1));
          expect(d.periods).toHaveLength(periods);
          expect(d.values).toHaveLength(periods * COMPARE_ACCOUNT_KEYS.length);
        }
        return times;
      },
      P95_LIMIT_MS,
    );
    console.info(
      `[compare-perf] getCompare p95 blocks=[${m.p95s.map((x) => x.toFixed(1)).join(', ')}]ms (n=${SAMPLES}/block, rows≈544k)`,
    );
    expect(
      m.best,
      `getCompare 블록별 p95 [${m.p95s.map((x) => x.toFixed(1)).join(', ')}]ms (한도 ${P95_LIMIT_MS}ms, 최대 ${MAX_BLOCKS}블록) ${loadNote()}`,
    ).toBeLessThan(P95_LIMIT_MS);
  }, 300_000);

  it(`데이터 필터 검색(requireFinancials) 3글자 질의 p95 < ${SEARCH_P95_LIMIT_MS} ms, 데이터 없는 회사는 결과에 없다`, async () => {
    const rand = rng(5);
    const queries: string[] = [];
    while (queries.length < SAMPLES) {
      const n = names[Math.floor(rand() * names.length)]!;
      if (n.length < 3) continue;
      const start = Math.floor(rand() * (n.length - 2));
      queries.push(n.slice(start, start + 3));
    }
    const noDataCodes = new Set<string>();
    for (let i = CORPS + 1; i <= CORPS + NO_DATA_CORPS; i++) noDataCodes.add(corpCodeOf(i));
    for (const q of ['가나다', '경국기', '대동명']) {
      await searchCompanies(db, q, 20, { requireFinancials: true });
    }
    const m = await measureBlocks(
      MAX_BLOCKS,
      async () => {
        const times: number[] = [];
        for (const q of queries) {
          const t = performance.now();
          const hits = await searchCompanies(db, q, 20, { requireFinancials: true });
          times.push(performance.now() - t);
          expect(hits.length).toBeLessThanOrEqual(20);
          for (const h of hits)
            expect(noDataCodes.has(h.corpCode), `${q} → ${h.corpCode}`).toBe(false);
        }
        return times;
      },
      SEARCH_P95_LIMIT_MS,
    );
    console.info(
      `[compare-perf] search(requireFinancials) p95 blocks=[${m.p95s.map((x) => x.toFixed(1)).join(', ')}]ms (n=${SAMPLES}/block)`,
    );
    expect(
      m.best,
      `검색 블록별 p95 [${m.p95s.map((x) => x.toFixed(1)).join(', ')}]ms (한도 ${SEARCH_P95_LIMIT_MS}ms) ${loadNote()}`,
    ).toBeLessThan(SEARCH_P95_LIMIT_MS);
  }, 300_000);

  it('필터가 실제로 작동한다: 데이터 없는 회사의 이름으로 검색하면 requireFinancials 에서만 빠진다', async () => {
    const code = corpCodeOf(CORPS + 1);
    const name = names[CORPS]!; // CORPS+1 번째 회사
    const all = await searchCompanies(db, name, 20);
    expect(all.map((h) => h.corpCode)).toContain(code);
    const filtered = await searchCompanies(db, name, 20, { requireFinancials: true });
    expect(filtered.map((h) => h.corpCode)).not.toContain(code);
  });
});

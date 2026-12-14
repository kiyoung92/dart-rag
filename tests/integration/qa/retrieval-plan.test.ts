// P2-M3 M3-4 (P2-12, ADR-054): 보고서 40건 × 1,250청크 = 50,000청크 규모에서 검색 쿼리의 실행 계획과 지연 시간.
// - 계획 검사는 제품이 실행하는 SQL 빌더(vectorLegQuery·keywordLegQuery)를 그대로 EXPLAIN 한다 (SQL 사본이 어긋나지 않는다, P2-M5 PD-51)
// - 벡터 다리: report_chunk 전체 순차 스캔이 아니라 PK(report_id, chunk_no) 접두 스캔이어야 한다
// - 키워드 다리 (P2-M5 K5, ADR-076): 보고서 범위를 PK(report_id, chunk_no) 접두로만 읽는다. report_chunk 순차 스캔 금지,
//   pg_trgm GIN(report_chunk_body_trgm_idx) 은 0010(ADR-082)에서 삭제됐고, 다시 생겨도 쓰지 않아야 한다 (부분 문자열 strpos 점수 — 트라이그램 계산 없음)
// - 두 다리 모두 30회 측정 블록에서 p95 < 200 ms. 호스트 부하 잡음은 한쪽으로만 지연을 더하므로 최대 3블록까지 다시 재고
//   한 블록이라도 p95 < 200 ms 이면 통과한다 (P2-M5 이월, ADR-085). 한도·표본 수는 그대로이고 실제 회귀(트라이그램 스캔 0.7~0.9초,
//   순차 스캔)는 모든 블록을 느리게 하므로 여전히 실패한다. 실패 메시지에 모든 블록의 p95 와 loadavg 를 싣는다
// - 현실형 블록 (P2-M5 PD-51): 보고서 1건 × 1,250청크 × 약 1,500자, 결정적 해시로 뽑은 한글 단어, 키워드별 df 를 실제 보고서처럼 맞춘다
//   (회사 80% / 주요 40% / 매출액 10% / 그 밖 1~3%). P8 키워드 8개 탐침, 워밍업 3회 + 측정 20회 블록(최대 3블록), 키워드 다리 p95 < 200 ms
// 청크는 한 트랜잭션 안에서 만들고 마지막에 ROLLBACK 한다 (테스트 DB 에 남지 않는다). 보고서 행 40건은 afterAll 에서 비운다.
// 데이터는 결정적이다 (난수 없음): 실제 키워드 3개가 각각 정확히 3% 의 청크에 들어 있어 실제 질문 수준의 선택도를 재현한다.
import { loadavg } from 'node:os';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { keywordLeg, keywordLegQuery, vectorLeg, vectorLegQuery } from '@/core/qa/retrieve';
import type { Db } from '@/db/client';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { REPORT_START, fakeVector, seedQaReport } from '../../support/qa';

const { db, close } = createTestDb({ max: 5 });
const clock = createFakeClock(REPORT_START);

const REPORTS = 40;
const CHUNKS_PER_REPORT = 1250;
const TOTAL = REPORTS * CHUNKS_PER_REPORT;
const KEYWORDS = ['반도체', '매출액', '영업이익'] as const;
const MODEL = 'bge-m3';
const P95_LIMIT_MS = 200;
const PK_INDEX = 'report_chunk_report_id_chunk_no_pk';
const TRGM_INDEX = 'report_chunk_body_trgm_idx';
const SAMPLES = 30;
/** 지연 측정 블록 최대 반복 수 (ADR-085): 한 블록이라도 p95 가 한도 아래면 통과 */
const MAX_BLOCKS = 3;

/** 트랜잭션을 되돌리기 위한 내부 신호 */
class Rollback extends Error {}

const reportIds: number[] = [];

beforeAll(async () => {
  await truncateAll(db);
  for (let i = 0; i < REPORTS; i++) {
    const s = await seedQaReport(db, clock, {
      rceptNo: `20260401${String(i).padStart(6, '0')}`,
      corpCode: String(90_000_000 + i),
      fiscalPeriod: '2025.12',
      files: [{ fileName: 'a.xml', paragraphs: [{ text: '시드' }] }],
      chunks: [],
    });
    reportIds.push(s.reportId);
  }
}, 120_000);

afterAll(async () => {
  await truncateAll(db);
  await close();
});

/** 한 트랜잭션에서 50,000 청크를 만들고 콜백을 실행한 뒤 항상 되돌린다 */
async function withBulkChunks(fn: (tx: Db) => Promise<void>): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      const q = tx as unknown as Db;
      // 기반 벡터 256개 (결정적 sin 함수). 청크 n 은 기반 벡터 n % 256 을 쓴다
      await q.execute(sql`
        CREATE TEMP TABLE zz_base ON COMMIT DROP AS
        SELECT g AS id,
               (SELECT array_agg(sin(g::float8 * j + g)::real ORDER BY j) FROM generate_series(1, 1024) j)::vector AS v
        FROM generate_series(0, 255) g
      `);
      const ids = sql.raw(`ARRAY[${reportIds.join(',')}]::bigint[]`);
      const words = sql.raw(
        `ARRAY['회사는','기술을','개발하고','있으며','주요','고객과','협력','사업장','소재','지역','경영진','위원회']`,
      );
      await q.execute(sql`
        INSERT INTO report_chunk
          (report_id, chunk_no, file_name, start_seq, end_seq, heading_path, body, embedding, embedding_model, embedded_at)
        SELECT (${ids})[1 + n / ${CHUNKS_PER_REPORT}],
               n % ${CHUNKS_PER_REPORT},
               'a.xml', 0, 0, '{}'::text[],
               (SELECT string_agg((${words})[1 + abs(hashtext(n::text || ':' || k::text)) % 12], ' ')
                  FROM generate_series(1, 40) k)
               || CASE WHEN (n * 37) % 100 < 3 THEN ' 반도체 부문' ELSE '' END
               || CASE WHEN (n * 53) % 100 < 3 THEN ' 매출액 증가' ELSE '' END
               || CASE WHEN (n * 71) % 100 < 3 THEN ' 영업이익 개선' ELSE '' END,
               b.v, ${MODEL}, now()
        FROM generate_series(0, ${TOTAL - 1}) n
        JOIN zz_base b ON b.id = n % 256
      `);
      // 커밋하지 않은 행은 통계가 없으므로 운영과 같은 상태(자동 ANALYZE 후)를 재현한다
      await q.execute(sql`ANALYZE report_chunk`);
      await q.execute(sql`ANALYZE report`);
      await fn(q);
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
}

interface PlanNode {
  'Node Type': string;
  'Relation Name'?: string;
  'Index Name'?: string;
  Plans?: PlanNode[];
}
function flatten(node: PlanNode): PlanNode[] {
  return [node, ...(node.Plans ?? []).flatMap(flatten)];
}
async function explain(tx: Db, query: ReturnType<typeof sql>): Promise<PlanNode[]> {
  const res = await tx.execute(sql`EXPLAIN (FORMAT JSON) ${query}`);
  const row = res.rows[0] as { 'QUERY PLAN': Array<{ Plan: PlanNode }> | string };
  const parsed =
    typeof row['QUERY PLAN'] === 'string' ? JSON.parse(row['QUERY PLAN']) : row['QUERY PLAN'];
  return flatten((parsed as Array<{ Plan: PlanNode }>)[0]!.Plan);
}
/** 지연 단언 실패 메시지용: 호스트 부하(1·5·15분 평균)를 같이 보여 부하 탓 실패인지 가려낸다 (한도는 그대로) */
const loadNote = () =>
  `(호스트 loadavg 1/5/15분: ${loadavg()
    .map((x) => x.toFixed(2))
    .join(' / ')})`;
const p95 = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.ceil(0.95 * xs.length) - 1]!;

interface BlockMeasure {
  /** 실행한 블록마다의 p95 (ms) */
  p95s: number[];
  /** 블록 p95 중 최솟값 */
  best: number;
}
/**
 * 지연 측정 블록을 최대 maxBlocks 번 반복한다. 어떤 블록의 p95 가 limit 아래면 거기서 멈춘다 (조용한 호스트는 1블록).
 * 호스트 부하는 지연을 더하기만 하므로 한 블록의 통과는 제품 쿼리가 목표를 지킨다는 직접 증거이고,
 * 실제 회귀는 모든 블록을 느리게 해 계속 실패한다. runOnce 의 정확성 단언은 매 블록 실행된다.
 */
async function measureBlocks(
  maxBlocks: number,
  runOnce: () => Promise<number[]>,
  limit = P95_LIMIT_MS,
): Promise<BlockMeasure> {
  const p95s: number[] = [];
  for (let b = 0; b < maxBlocks; b++) {
    p95s.push(p95(await runOnce()));
    if (p95s[b]! < limit) break;
  }
  return { p95s, best: Math.min(...p95s) };
}
/** 실패 메시지용: 모든 블록의 p95 와 호스트 부하 */
const blocksNote = (label: string, m: BlockMeasure) =>
  `${label} 블록별 p95 [${m.p95s.map((x) => `${x.toFixed(1)}ms`).join(', ')}] (한도 ${P95_LIMIT_MS}ms, 최대 ${MAX_BLOCKS}블록) ${loadNote()}`;

describe('50,000 청크 규모의 검색 계획·지연 (P2-12)', () => {
  it('실제 키워드 선택도는 키워드당 약 3%, 벡터·키워드 다리 모두 PK 접두 스캔(순차 스캔 없음, 키워드 다리는 GIN 미사용), 두 다리 p95 가 200ms 미만이다', async () => {
    await withBulkChunks(async (tx) => {
      // --- 데이터 규모·선택도 ---
      const total = await tx.execute(sql`SELECT count(*)::int AS n FROM report_chunk`);
      expect((total.rows[0] as { n: number }).n).toBe(TOTAL);
      for (const k of KEYWORDS) {
        const r = await tx.execute(
          sql`SELECT count(*)::int AS n FROM report_chunk WHERE body LIKE ${`%${k}%`}`,
        );
        const n = (r.rows[0] as { n: number }).n;
        expect(n).toBe(TOTAL * 0.03); // 정확히 3%
      }
      // 유사도 연산자도 필러 단어를 키워드로 오인하지 않는다 (선택도가 3% 근처)
      for (const k of KEYWORDS) {
        const r = await tx.execute(
          sql`SELECT count(*)::int AS n FROM report_chunk WHERE ${k} <% body`,
        );
        const n = (r.rows[0] as { n: number }).n;
        expect(n).toBeGreaterThanOrEqual(TOTAL * 0.03);
        expect(n).toBeLessThan(TOTAL * 0.06);
      }

      const probe = fakeVector('반도체 부문 매출액은 얼마인가요');
      const target = reportIds[17]!;

      // --- 실행 계획: 벡터 다리 (제품이 실행하는 vectorLegQuery 를 그대로 EXPLAIN — SQL 사본 없음, PD-51) ---
      const vecPlan = await explain(tx, vectorLegQuery(target, MODEL, probe));
      // report_chunk 를 순차 스캔하지 않고, PK(report_id, chunk_no) 접두 인덱스로 보고서 범위만 읽는다
      // (report 40행은 순차 스캔해도 무방하다)
      expect(vecPlan.some((n) => n['Relation Name'] === 'report_chunk')).toBe(true);
      expect(
        vecPlan.some(
          (n) => n['Node Type'].includes('Seq Scan') && n['Relation Name'] === 'report_chunk',
        ),
      ).toBe(false);
      const vecIndexes = vecPlan.map((n) => n['Index Name']).filter((x): x is string => !!x);
      expect(vecIndexes).toEqual([PK_INDEX]);

      // --- 실행 계획: 키워드 다리 (제품이 실행하는 keywordLegQuery 를 그대로 EXPLAIN) ---
      const kwPlan = await explain(tx, keywordLegQuery(target, [...KEYWORDS]));
      expect(kwPlan.some((n) => n['Relation Name'] === 'report_chunk')).toBe(true);
      expect(
        kwPlan.some(
          (n) => n['Node Type'].includes('Seq Scan') && n['Relation Name'] === 'report_chunk',
        ),
      ).toBe(false);
      // K5 는 base CTE 가 PK 접두로 보고서 범위만 읽고 strpos 로 거른다 — 트라이그램 GIN 은 계획에 나오지 않는다 (ADR-076; 0010 이후 인덱스 자체가 없고, 다시 생겨도 쓰지 않아야 한다)
      const kwIndexes = kwPlan.map((n) => n['Index Name']).filter((x): x is string => !!x);
      expect(kwIndexes).toContain(PK_INDEX);
      expect(kwIndexes).not.toContain(TRGM_INDEX);
      for (const name of kwIndexes) expect(name).toBe(PK_INDEX);

      // --- 지연: 실제 함수 그대로 보고서를 바꿔가며 30회 블록, 벡터·키워드 다리는 서로 독립으로 판정 (최대 3블록, ADR-085) ---
      // 워밍업 (플랜 캐시·버퍼)
      await vectorLeg(tx, reportIds[0]!, MODEL, probe);
      await keywordLeg(tx, reportIds[0]!, [...KEYWORDS]);
      const vec = await measureBlocks(MAX_BLOCKS, async () => {
        const times: number[] = [];
        for (let i = 0; i < SAMPLES; i++) {
          const rid = reportIds[(i * 7) % REPORTS]!;
          const t = performance.now();
          const v = await vectorLeg(tx, rid, MODEL, probe);
          times.push(performance.now() - t);
          // 범위·상한이 지켜진다 (매 블록 확인)
          expect(v).toHaveLength(50);
          expect(new Set(v).size).toBe(50);
          expect(v.every((n) => n >= 0 && n < CHUNKS_PER_REPORT)).toBe(true);
        }
        return times;
      });
      const kw = await measureBlocks(MAX_BLOCKS, async () => {
        const times: number[] = [];
        for (let i = 0; i < SAMPLES; i++) {
          const rid = reportIds[(i * 7) % REPORTS]!;
          const t = performance.now();
          const k = await keywordLeg(tx, rid, [...KEYWORDS]);
          times.push(performance.now() - t);
          expect(k.length).toBeGreaterThan(0);
          expect(k.length).toBeLessThanOrEqual(50);
          expect(k.every((n) => n >= 0 && n < CHUNKS_PER_REPORT)).toBe(true);
        }
        return times;
      });
      console.info(
        `[retrieval-plan] vector p95 blocks=[${vec.p95s.map((x) => x.toFixed(1)).join(', ')}]ms keyword p95 blocks=[${kw.p95s.map((x) => x.toFixed(1)).join(', ')}]ms (n=${SAMPLES}/block)`,
      );
      expect(vec.best, blocksNote('벡터 다리', vec)).toBeLessThan(P95_LIMIT_MS);
      expect(kw.best, blocksNote('키워드 다리', kw)).toBeLessThan(P95_LIMIT_MS);
    });

    // 되돌렸으므로 청크가 남지 않는다
    const left = await db.execute(sql`SELECT count(*)::int AS n FROM report_chunk`);
    expect((left.rows[0] as { n: number }).n).toBe(0);
  }, 300_000);
});

// ---------------------------------------------------------------------------------------------
// 현실형 블록 (P2-M5, PD-51): 실제 보고서 1건 규모 — 1,250청크 × 약 1,500자
// 50k 블록의 본문은 12개 단어의 반복이라 트라이그램 다양성이 낮다. 실제 본문은 다양하므로(그래서 pg_trgm 다리가 느렸다, ADR-076)
// 2~4음절 한글 단어를 해시로 결정적으로 뽑아 본문을 만든다. 난수·시계는 쓰지 않는다.
// ---------------------------------------------------------------------------------------------

/** P8 탐침: 실제 질문에서 뽑은 키워드 8개 (QA_MAX_KEYWORDS) */
const P8_PROBE = ['메모리', '반도체', '사업', '회사', '주요', '위험', '요인', '매출액'] as const;
const REAL_CHUNKS = 1250;
const REAL_WARMUPS = 3;
const REAL_RUNS = 20;
/** 키워드별 목표 df (전체 청크 대비 %) — 회사 80, 주요 40, 매출액 10, 그 밖 1~3 */
const REAL_DF_PERCENT: Record<(typeof P8_PROBE)[number], number> = {
  회사: 80,
  주요: 40,
  매출액: 10,
  반도체: 3,
  메모리: 2,
  위험: 2,
  사업: 1,
  요인: 1,
};

/** FNV-1a 32비트 해시 (결정적, 난수 아님) */
function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** 키워드에 쓰인 글자는 필러 단어에서 뺀다 — 필러가 우연히 키워드를 만들어 df 를 흐리지 않게 */
const KEYWORD_CHARS = new Set([...P8_PROBE].join('').split(''));
/** 약 2,000개 한글 음절 (가~힣 에서 일정 간격으로 고른 뒤 키워드 글자를 뺀다) */
const SYLLABLES: string[] = [];
for (let i = 0; SYLLABLES.length < 2000; i++) {
  const ch = String.fromCharCode(0xac00 + ((i * 5 + 3) % 11172));
  if (!KEYWORD_CHARS.has(ch) && !SYLLABLES.includes(ch)) SYLLABLES.push(ch);
}

/** 청크 n 의 필러 단어 하나 (2~4음절) */
function fillerWord(n: number, k: number): string {
  const len = 2 + (fnv1a(`len:${n}:${k}`) % 3);
  let w = '';
  for (let j = 0; j < len; j++) w += SYLLABLES[fnv1a(`syl:${n}:${k}:${j}`) % SYLLABLES.length]!;
  return w;
}

/** 청크 n 이 키워드 kw 를 포함하는가: n 을 키워드별 해시로 0~99 구간에 흩뿌려 목표 비율에 맞춘다 */
function hasKeyword(n: number, kw: string): boolean {
  return fnv1a(`kw:${kw}:${n}`) % 100 < REAL_DF_PERCENT[kw as keyof typeof REAL_DF_PERCENT]!;
}

/** 청크 n 의 본문 (약 1,500자). 키워드는 독립된 단어로 1~3번 들어간다 */
function realisticBody(n: number): string {
  const words: string[] = [];
  let len = 0;
  for (let k = 0; len < 1450; k++) {
    const w = fillerWord(n, k);
    words.push(w);
    len += w.length + 1;
  }
  for (const kw of P8_PROBE) {
    if (!hasKeyword(n, kw)) continue;
    const times = 1 + (fnv1a(`tf:${kw}:${n}`) % 3);
    for (let t = 0; t < times; t++)
      words.splice(fnv1a(`pos:${kw}:${n}:${t}`) % words.length, 0, kw);
  }
  return words.join(' ');
}

describe('현실형 보고서 1건 규모 키워드 다리 지연 (PD-51, ADR-076)', () => {
  it('1,250청크 × 약 1,500자, df(회사 80% · 주요 40% · 매출액 10% · 그 밖 1~3%) 에서 P8 탐침 키워드 다리 p95 가 200ms 미만이다', async () => {
    const target = reportIds[5]!;
    try {
      await db.transaction(async (txRaw) => {
        const tx = txRaw as unknown as Db;
        const nos = Array.from({ length: REAL_CHUNKS }, (_, i) => i);
        const bodies = nos.map(realisticBody);
        await tx.execute(sql`
          INSERT INTO report_chunk (report_id, chunk_no, file_name, start_seq, end_seq, heading_path, body)
          SELECT ${target}, u.n, 'a.xml', 0, 0, '{}'::text[], u.b
          FROM unnest(${sql.param(nos)}::int[], ${sql.param(bodies)}::text[]) AS u(n, b)
        `);
        // 커밋하지 않은 행은 통계가 없으므로 운영과 같은 상태(자동 ANALYZE 후)를 재현한다
        await tx.execute(sql`ANALYZE report_chunk`);

        // --- 데이터 규모·본문 길이·df 가 목표대로인지 (측정 전제) ---
        const sizes = await tx.execute(sql`
          SELECT count(*)::int AS n, avg(length(body))::float8 AS avg_len, min(length(body))::int AS min_len, max(length(body))::int AS max_len
          FROM report_chunk WHERE report_id = ${target}
        `);
        const sz = sizes.rows[0] as {
          n: number;
          avg_len: number;
          min_len: number;
          max_len: number;
        };
        expect(sz.n).toBe(REAL_CHUNKS);
        expect(sz.avg_len).toBeGreaterThan(1400);
        expect(sz.avg_len).toBeLessThan(1700);
        expect(sz.min_len).toBeGreaterThan(1300);
        for (const kw of P8_PROBE) {
          const r = await tx.execute(
            sql`SELECT count(*)::int AS n FROM report_chunk WHERE report_id = ${target} AND strpos(body, ${kw}) > 0`,
          );
          const pct = ((r.rows[0] as { n: number }).n / REAL_CHUNKS) * 100;
          const want = REAL_DF_PERCENT[kw];
          // 해시 분포이므로 목표 ±(1.5%p 또는 목표의 20%) 이내
          const tol = Math.max(1.5, want * 0.2);
          expect(
            Math.abs(pct - want),
            `${kw} df ${pct.toFixed(2)}% (목표 ${want}%)`,
          ).toBeLessThanOrEqual(tol);
        }

        // 실행 계획은 단언하지 않는다: 이 블록은 report_chunk 에 보고서 1건뿐이라 report_id 조건이 선택적이지 않아
        // 순차 스캔이 정상 계획이다 (PK 접두 스캔·순차 스캔 금지 검증은 40건 규모의 50k 블록이 맡는다)

        // --- 지연: 제품 keywordLeg 그대로 워밍업 3 + 측정 20 블록 (최대 3블록, 한 블록이라도 p95 < 한도면 통과, ADR-085) ---
        let last: number[] = [];
        for (let i = 0; i < REAL_WARMUPS; i++) last = await keywordLeg(tx, target, [...P8_PROBE]);
        const maxes: number[] = [];
        const real = await measureBlocks(MAX_BLOCKS, async () => {
          const times: number[] = [];
          for (let i = 0; i < REAL_RUNS; i++) {
            const t = performance.now();
            const out = await keywordLeg(tx, target, [...P8_PROBE]);
            times.push(performance.now() - t);
            // 같은 입력은 같은 결과 (결정적, 매 블록 확인), 후보 상한과 범위
            expect(out).toEqual(last);
          }
          maxes.push(Math.max(...times));
          expect(last).toHaveLength(50);
          expect(new Set(last).size).toBe(50);
          expect(last.every((n) => n >= 0 && n < REAL_CHUNKS)).toBe(true);
          return times;
        });
        console.info(
          `[retrieval-plan] realistic keyword p95 blocks=[${real.p95s.map((x) => x.toFixed(1)).join(', ')}]ms max=[${maxes.map((x) => x.toFixed(1)).join(', ')}]ms (warmup=${REAL_WARMUPS}, n=${REAL_RUNS}/block)`,
        );
        expect(real.best, blocksNote('현실형 키워드 다리', real)).toBeLessThan(P95_LIMIT_MS);
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
    // 되돌렸으므로 청크가 남지 않는다
    const left = await db.execute(sql`SELECT count(*)::int AS n FROM report_chunk`);
    expect((left.rows[0] as { n: number }).n).toBe(0);
  }, 300_000);
});

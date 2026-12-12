// P2-M3 M3-4 (P2-12, ADR-054): 보고서 40건 × 1,250청크 = 50,000청크 규모에서 검색 쿼리의 실행 계획과 지연 시간.
// - 벡터 다리: report_chunk 전체 순차 스캔이 아니라 PK(report_id, chunk_no) 접두 스캔이어야 한다
// - 키워드 다리: GIN(report_chunk_body_trgm_idx) 또는 PK 접두로 거른다 (전체 순차 스캔 금지)
// - 두 다리 모두 30회 측정에서 p95 < 200 ms
// 청크는 한 트랜잭션 안에서 만들고 마지막에 ROLLBACK 한다 (테스트 DB 에 남지 않는다). 보고서 행 40건은 afterAll 에서 비운다.
// 데이터는 결정적이다 (난수 없음): 실제 키워드 3개가 각각 정확히 3% 의 청크에 들어 있어 실제 질문 수준의 선택도를 재현한다.
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { keywordLeg, vectorLeg } from '@/core/qa/retrieve';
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
const p95 = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.ceil(0.95 * xs.length) - 1]!;

describe('50,000 청크 규모의 검색 계획·지연 (P2-12)', () => {
  it('실제 키워드 선택도는 키워드당 약 3%, 벡터 다리는 PK 접두 스캔(순차 스캔 없음), 키워드 다리는 GIN/PK 로 거르고, 두 다리 p95 가 200ms 미만이다', async () => {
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
      const vecLiteral = `[${probe.join(',')}]`;
      const target = reportIds[17]!;

      // --- 실행 계획: 벡터 다리 (retrieve.ts vectorLeg 와 같은 SQL) ---
      const vecPlan = await explain(
        tx,
        sql`
            SELECT c.chunk_no FROM report_chunk c
            JOIN report r ON r.id = c.report_id AND r.is_current AND r.index_status = 'ready'
            WHERE c.report_id = ${target} AND c.embedding IS NOT NULL AND c.embedding_model = ${MODEL}
            ORDER BY c.embedding <=> ${vecLiteral}::vector, c.chunk_no
            LIMIT 50
          `,
      );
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

      // --- 실행 계획: 키워드 다리 ---
      const kwPlan = await explain(
        tx,
        sql`
            SELECT c.chunk_no, sum(word_similarity(k.k, c.body)) AS s
            FROM report_chunk c
            JOIN report r ON r.id = c.report_id AND r.is_current AND r.index_status = 'ready'
            JOIN unnest(ARRAY[${sql.join(
              KEYWORDS.map((k) => sql`${k}`),
              sql`, `,
            )}]::text[]) AS k(k) ON k.k <% c.body
            WHERE c.report_id = ${target}
            GROUP BY c.chunk_no
            ORDER BY s DESC, c.chunk_no
            LIMIT 50
          `,
      );
      expect(kwPlan.some((n) => n['Relation Name'] === 'report_chunk')).toBe(true);
      expect(
        kwPlan.some(
          (n) => n['Node Type'].includes('Seq Scan') && n['Relation Name'] === 'report_chunk',
        ),
      ).toBe(false);
      const kwIndexes = kwPlan.map((n) => n['Index Name']).filter((x): x is string => !!x);
      expect(kwIndexes.length).toBeGreaterThan(0);
      for (const name of kwIndexes) expect([PK_INDEX, TRGM_INDEX]).toContain(name);

      // --- 지연: 실제 함수 그대로 보고서를 바꿔가며 30회 ---
      const vecTimes: number[] = [];
      const kwTimes: number[] = [];
      // 워밍업 (플랜 캐시·버퍼)
      await vectorLeg(tx, reportIds[0]!, MODEL, probe);
      await keywordLeg(tx, reportIds[0]!, [...KEYWORDS]);
      for (let i = 0; i < SAMPLES; i++) {
        const rid = reportIds[(i * 7) % REPORTS]!;
        let t = performance.now();
        const v = await vectorLeg(tx, rid, MODEL, probe);
        vecTimes.push(performance.now() - t);
        t = performance.now();
        const k = await keywordLeg(tx, rid, [...KEYWORDS]);
        kwTimes.push(performance.now() - t);
        // 범위·상한이 지켜진다
        expect(v).toHaveLength(50);
        expect(new Set(v).size).toBe(50);
        expect(v.every((n) => n >= 0 && n < CHUNKS_PER_REPORT)).toBe(true);
        expect(k.length).toBeGreaterThan(0);
        expect(k.length).toBeLessThanOrEqual(50);
        expect(k.every((n) => n >= 0 && n < CHUNKS_PER_REPORT)).toBe(true);
      }
      const vp = p95(vecTimes);
      const kp = p95(kwTimes);
      console.info(
        `[retrieval-plan] vector p95=${vp.toFixed(1)}ms keyword p95=${kp.toFixed(1)}ms (n=${SAMPLES})`,
      );
      expect(vp, `벡터 다리 p95 ${vp.toFixed(1)}ms`).toBeLessThan(P95_LIMIT_MS);
      expect(kp, `키워드 다리 p95 ${kp.toFixed(1)}ms`).toBeLessThan(P95_LIMIT_MS);
    });

    // 되돌렸으므로 청크가 남지 않는다
    const left = await db.execute(sql`SELECT count(*)::int AS n FROM report_chunk`);
    expect((left.rows[0] as { n: number }).n).toBe(0);
  }, 300_000);
});

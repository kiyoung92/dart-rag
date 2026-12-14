// P2-M5 키워드 다리 변형 SQL — 측정 전용, 제품 경로 아님 (PD-50).
// - K0: P2-M3 제품 SQL 사본 (기준선. 제품 SQL 이 K5 로 바뀐 뒤에도 "이전" 수치를 다시 잴 수 있게 사본으로 둔다)
// - K1: 한 번 계산 — GIN 사전 거르기 없이 word_similarity 를 키워드마다 1번만 계산하고 <% 와 같은 임계값(0.6)으로 거른다
// - K3: K1 + 키워드 가지치기 — 부분 문자열 문서 빈도 df/N > 0.25 버림, df = 0 버림, df 낮은 순 최대 5개,
//       df 가 가장 낮은 키워드는 항상 남긴다 (df 는 같은 문장의 CTE 에서 strpos 로 센다)
// - K4: strict_word_similarity / <<% (기본 임계값 0.5) — 재현율이 바뀐다
// - K5: 부분 문자열 IDF 점수 (트라이그램 계산 없음) — Σ ln((N+1)/(df+0.5)) · (1 + ln tf).
//       C1 에서 제품 키워드 다리로 채택됐다 (ADR-076). 사본이 아니라 제품 keywordLegQuery 를 그대로 쓴다
// 모든 변형은 키워드 값을 sql.param(text[]) 하나로 바인드하고 (K0 는 P2-M3 제품과 같은 ARRAY[$1, …]),
// 같은 보고서 범위(현재·ready 조인)와 ORDER BY s DESC, chunk_no LIMIT 50 을 쓴다. 키워드가 없으면 쿼리 없이 [] 다.
// 마이그레이션 0010 부터 report_chunk 본문 trgm GIN 인덱스가 없다 (ADR-082). K0(<%)·K4(<<%)는 GIN 사전 거르기 없이
// 보고서 범위 행을 필터로 평가하므로 순위·hit 은 같지만, 지연 시간은 P2-M5 에 기록한 K0(인덱스 계획)와 비교할 수 없다.
// 인덱스 계획의 K0 를 다시 재려면 0009 상태 DB 를 복원하거나, 버리는 dart_api_eval DB 에서 0010 롤백 블록
// (docs/DATA_MODEL.md)을 실행한다.

import { sql, type SQL } from 'drizzle-orm';
import type { DbOrTx } from '../../src/db/client';
import { QA_CANDIDATES_PER_LEG, keywordLegQuery } from '../../src/core/qa/retrieve';
import type { KeywordVariant } from './eval-lib';

/** pg_trgm 기본 word_similarity_threshold (<% 와 같은 값) */
export const K1_MIN_SIMILARITY = 0.6;
/** K3: 문서 빈도 비율 상한 */
export const K3_DF_MAX = 0.25;
/** K3: 남기는 키워드 최대 수 */
export const K3_MAX_KEYWORDS = 5;

const REPORT_SCOPE = sql`JOIN report r ON r.id = c.report_id AND r.is_current AND r.index_status = 'ready'`;

/** K0: P2-M3 제품 keywordLeg SQL 사본 (기준선) */
export function k0Query(reportId: number, keywords: readonly string[]): SQL {
  const kws = sql`ARRAY[${sql.join(
    keywords.map((k) => sql`${k}`),
    sql`, `,
  )}]::text[]`;
  return sql`
    SELECT c.chunk_no, sum(word_similarity(k.k, c.body)) AS s
    FROM report_chunk c
    ${REPORT_SCOPE}
    JOIN unnest(${kws}) AS k(k) ON k.k <% c.body
    WHERE c.report_id = ${reportId}
    GROUP BY c.chunk_no
    ORDER BY s DESC, c.chunk_no
    LIMIT ${QA_CANDIDATES_PER_LEG}
  `;
}

/** K1: 키워드마다 word_similarity 1회, 임계값으로 거른다 */
export function k1Query(reportId: number, keywords: readonly string[]): SQL {
  return sql`
    SELECT c.chunk_no, sum(w.s) AS s
    FROM report_chunk c
    ${REPORT_SCOPE}
    CROSS JOIN LATERAL (
      SELECT word_similarity(k, c.body) AS s FROM unnest(${sql.param([...keywords])}::text[]) AS k
    ) w
    WHERE c.report_id = ${reportId} AND w.s >= ${K1_MIN_SIMILARITY}::float8
    GROUP BY c.chunk_no
    ORDER BY s DESC, c.chunk_no
    LIMIT ${QA_CANDIDATES_PER_LEG}
  `;
}

/** K3: 문서 빈도로 키워드를 가지치기한 뒤 K1 */
export function k3Query(reportId: number, keywords: readonly string[]): SQL {
  return sql`
    WITH kw AS (
      SELECT u.k, u.ord FROM unnest(${sql.param([...keywords])}::text[]) WITH ORDINALITY AS u(k, ord)
    ),
    base AS (
      SELECT c.chunk_no, c.body FROM report_chunk c
      ${REPORT_SCOPE}
      WHERE c.report_id = ${reportId}
    ),
    n AS (SELECT count(*)::float8 AS n FROM base),
    df AS (
      SELECT kw.k, kw.ord, (SELECT count(*) FROM base b WHERE strpos(b.body, kw.k) > 0) AS df FROM kw
    ),
    ranked AS (
      SELECT df.k, df.df, row_number() OVER (ORDER BY df.df, df.ord) AS rn FROM df WHERE df.df > 0
    ),
    kept AS (
      SELECT ranked.k FROM ranked, n
      WHERE ranked.rn = 1 OR (ranked.rn <= ${K3_MAX_KEYWORDS} AND ranked.df / n.n <= ${K3_DF_MAX})
    )
    SELECT b.chunk_no, sum(w.s) AS s
    FROM base b
    CROSS JOIN LATERAL (SELECT word_similarity(kept.k, b.body) AS s FROM kept) w
    WHERE w.s >= ${K1_MIN_SIMILARITY}::float8
    GROUP BY b.chunk_no
    ORDER BY s DESC, b.chunk_no
    LIMIT ${QA_CANDIDATES_PER_LEG}
  `;
}

/** K4: strict_word_similarity / <<% (GIN) */
export function k4Query(reportId: number, keywords: readonly string[]): SQL {
  return sql`
    SELECT c.chunk_no, sum(strict_word_similarity(k.k, c.body)) AS s
    FROM report_chunk c
    ${REPORT_SCOPE}
    JOIN unnest(${sql.param([...keywords])}::text[]) AS k(k) ON k.k <<% c.body
    WHERE c.report_id = ${reportId}
    GROUP BY c.chunk_no
    ORDER BY s DESC, c.chunk_no
    LIMIT ${QA_CANDIDATES_PER_LEG}
  `;
}

/** K5: 부분 문자열 IDF 점수 — 제품 keywordLegQuery 와 같은 객체 (ADR-076, 어긋남 방지) */
export function k5Query(reportId: number, keywords: readonly string[]): SQL {
  return keywordLegQuery(reportId, keywords);
}

export const KEYWORD_VARIANT_QUERIES: Record<
  KeywordVariant,
  (reportId: number, keywords: readonly string[]) => SQL
> = {
  K0: k0Query,
  K1: k1Query,
  K3: k3Query,
  K4: k4Query,
  K5: k5Query,
};

/** 변형 실행: 순위 chunk_no 목록 (키워드가 없으면 쿼리 없이 []) */
export async function runKeywordVariant(
  db: DbOrTx,
  variant: KeywordVariant,
  reportId: number,
  keywords: readonly string[],
): Promise<number[]> {
  if (keywords.length === 0) return [];
  const res = await db.execute(KEYWORD_VARIANT_QUERIES[variant](reportId, keywords));
  return (res.rows as Array<{ chunk_no: number | string }>).map((r) => Number(r.chunk_no));
}

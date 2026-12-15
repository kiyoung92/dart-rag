// 회사 검색 (AC1).
// - 회사명 부분 일치: corp_name ILIKE '%q%' (pg_trgm GIN 인덱스 corp_name_trgm_idx 사용)
// - 종목코드: 검색어가 영숫자 6자이면 대문자화해 stock_code 정확 일치도 함께 찾는다 (예: 0001A0)
// - 정렬: 종목코드 정확 일치 > 상장사 우선 > 이름 정확 일치 > 접두 일치 > 포함 > 이름 길이 > 이름 > 코드
// - 결과 최대 20건
// - requireFinancials: 사업보고서(11011) 재무 주요계정 행이 있는 회사만 (공개 재무 비교 선택기, ADR-088).
//   fin_key_account_pk 의 선두 열(corp_code)로 EXISTS 를 확인한다. 기본값(false)은 기존 관리자 검색과 같다

import { sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client';
import type { CorpCls } from '../../db/schema/master';

export const SEARCH_MAX_LIMIT = 20;
export const SEARCH_QUERY_MAX_LENGTH = 50;

export interface CompanySearchHit {
  corpCode: string;
  corpName: string;
  stockCode: string | null;
  corpCls: CorpCls | null;
  isListed: boolean;
  /** 현재 관심 회사로 등록되어 있으면 true */
  isWatched: boolean;
}

/** 검색어 정규화: NFC, 공백 정리. 빈 문자열이면 null */
export function normalizeSearchQuery(q: string): string | null {
  const v = q.normalize('NFC').replace(/\s+/g, ' ').trim();
  return v === '' ? null : v.slice(0, SEARCH_QUERY_MAX_LENGTH);
}

/** LIKE 패턴 특수문자(\, %, _) 이스케이프 */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

const STOCK_QUERY_RE = /^[0-9A-Za-z]{6}$/;

export interface SearchCompaniesOptions {
  /** true 면 사업보고서 재무 데이터(fin_key_account, reprt_code '11011')가 있는 회사만 */
  requireFinancials?: boolean;
}

export async function searchCompanies(
  db: DbOrTx,
  query: string,
  limit: number = SEARCH_MAX_LIMIT,
  options: SearchCompaniesOptions = {},
): Promise<CompanySearchHit[]> {
  const q = normalizeSearchQuery(query);
  if (!q) return [];
  const lim = Math.min(Math.max(1, Math.floor(limit)), SEARCH_MAX_LIMIT);
  const escaped = escapeLike(q);
  const contains = `%${escaped}%`;
  const prefix = `${escaped}%`;
  const stock = STOCK_QUERY_RE.test(q) ? q.toUpperCase() : null;
  const lower = q.toLowerCase();

  // 술어를 조건부로 만든다: coalesce 로 감싸면 플래너가 stock_code 인덱스를 쓰지 못한다.
  // - 종목코드 형식이 아니면 이름 ILIKE 만 (corp_name_trgm_idx)
  // - 종목코드 형식이면 이름 ILIKE OR stock_code 정확 일치 (트라이그램 + corp_stock_code_idx BitmapOr)
  const nameMatch = sql`c.corp_name ILIKE ${contains} ESCAPE '\\'`;
  const match = stock === null ? nameMatch : sql`(${nameMatch} OR c.stock_code = ${stock})`;
  const where = options.requireFinancials
    ? sql`${match} AND EXISTS (
        SELECT 1 FROM fin_key_account k
        WHERE k.corp_code = c.corp_code AND k.reprt_code = '11011'
      )`
    : match;
  // 종목코드 정확 일치를 맨 앞에 두는 정렬 키. 종목코드 검색이 아니면 생략한다
  // (ORDER BY 에 상수 false 를 쓰면 Postgres 가 "non-integer constant in ORDER BY" 로 거부한다).
  // stock_code 가 NULL 인 행은 IS TRUE 로 false 가 되어 뒤로 간다
  const stockRank = stock === null ? sql`` : sql`(c.stock_code = ${stock}) IS TRUE DESC,`;

  const res = await db.execute(sql`
    SELECT c.corp_code, c.corp_name, c.stock_code, c.corp_cls,
           (c.stock_code IS NOT NULL) AS is_listed,
           (m.id IS NOT NULL) AS is_watched
    FROM corp c
    LEFT JOIN workspace_member m ON m.corp_code = c.corp_code AND m.effective_to IS NULL
    WHERE ${where}
    ORDER BY
      ${stockRank}
      (c.stock_code IS NOT NULL) DESC,
      CASE
        WHEN lower(c.corp_name) = ${lower} THEN 0
        WHEN c.corp_name ILIKE ${prefix} ESCAPE '\\' THEN 1
        ELSE 2
      END,
      length(c.corp_name),
      c.corp_name,
      c.corp_code
    LIMIT ${lim}
  `);

  return (res.rows as Array<Record<string, unknown>>).map((r) => ({
    corpCode: String(r.corp_code),
    corpName: String(r.corp_name),
    stockCode: (r.stock_code as string | null) ?? null,
    corpCls: (r.corp_cls as CorpCls | null) ?? null,
    isListed: Boolean(r.is_listed),
    isWatched: Boolean(r.is_watched),
  }));
}

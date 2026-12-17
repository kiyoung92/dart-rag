// 읽기 모델: 공시 피드 (AC4, AC5, AC12, AC13, AC25).
// - 회사명은 corp 에 LEFT JOIN 하고 없으면 filing.corp_name 을 쓴다 (filing.corp_code 에는 FK 가 없음, ADR-019)
// - 관심 회사 여부: now 시점에 활성인 구성원이면 현재 관심 회사, 구성원 이력만 있으면 이전 관심 회사(isFormer)
//   (반개구간 effective_from <= now AND (effective_to IS NULL OR now < effective_to))
// - 기본은 현재 관심 회사의 공시만, former=true 면 이전 관심 회사의 공시도 포함 (AC5)
// - 정렬: rcept_dt DESC, rcept_no DESC (API 순서에 의존하지 않음, ADR-016), 페이지당 50건, 오프셋 방식
// - 웹 프로세스는 DB 만 읽는다 (외부 호출 없음)

import 'server-only';
import { sql, type SQL } from 'drizzle-orm';
import type { DbOrTx } from '@/db/client';
import { normalizeReportName } from '@/core/classify/normalize';
import { categoryLabel, isAlertCategory, isCategoryKey, OTHER_CATEGORY } from '@/lib/categories';
import { dartViewerUrl } from '@/lib/dart-viewer';
import {
  PAGE_SIZE,
  type BackfillStatus,
  type CorpCls,
  type FeedCompanyDTO,
  type FeedItemDTO,
  type FeedQuery,
  type FeedResult,
} from '../contracts';
import { getServerDeps } from '../deps';

/** DART 원문 뷰어 URL — 웹·워커 공용 순수 함수 src/lib/dart-viewer.ts 를 다시 내보낸다 (기존 import 호환) */
export { dartViewerUrl };

const CORP_CLS = new Set(['Y', 'K', 'N', 'E']);
const toCorpCls = (v: unknown): CorpCls | null =>
  typeof v === 'string' && CORP_CLS.has(v.trim()) ? (v.trim() as CorpCls) : null;

export const toIso = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

/** 반복 값 목록 → SQL IN 목록 */
const inList = (values: readonly string[]) =>
  sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  );

/**
 * 공시(f)의 회사 정보(c)와 now 시점 구성원 여부(mem) 조인. FROM 절에서 filing f 뒤에 붙인다.
 * mem.member_id 가 NULL 이면 구성원 이력 없음(배지 없음), 이력이 있고 mem.is_active 가 true 가 아니면 이전 관심 회사.
 * 피드·알림함·공시 상세가 같은 규칙을 쓴다.
 */
export function filingJoins(now: Date): SQL {
  return sql`
    LEFT JOIN corp c ON c.corp_code = f.corp_code
    LEFT JOIN LATERAL (
      SELECT wm.id AS member_id,
             (wm.effective_to IS NULL OR ${now}::timestamptz < wm.effective_to) AS is_active
      FROM workspace_member wm
      WHERE wm.corp_code = f.corp_code AND wm.effective_from <= ${now}::timestamptz
      ORDER BY (wm.effective_to IS NULL OR ${now}::timestamptz < wm.effective_to) DESC,
               wm.effective_from DESC, wm.id DESC
      LIMIT 1
    ) mem ON true
  `;
}

/** 피드 공통 FROM 절 (회사·now 시점 구성원 여부) */
function fromClause(now: Date): SQL {
  return sql`FROM filing f ${filingJoins(now)}`;
}

/** toFeedItem 이 읽는 열 중 has_alert 를 뺀 공통 목록 (filingJoins 와 함께 사용) */
const FEED_ITEM_BASE_COLUMNS: SQL = sql`
  f.rcept_no, f.corp_code,
  coalesce(c.corp_name, f.corp_name) AS corp_name,
  coalesce(c.corp_cls, f.corp_cls) AS corp_cls,
  f.report_nm, f.report_nm_detail, f.prefixes, f.is_amendment, f.original_rcept_no,
  f.category, to_char(f.rcept_dt, 'YYYY-MM-DD') AS rcept_dt, f.flr_nm, f.is_backfill,
  mem.is_active,
  (mem.member_id IS NOT NULL) AS has_member
`;

/** toFeedItem 이 읽는 열 목록 (filingJoins 와 함께 사용, has_alert 포함) */
export const FEED_ITEM_COLUMNS: SQL = sql`${FEED_ITEM_BASE_COLUMNS},
  EXISTS (SELECT 1 FROM alert a0 WHERE a0.rcept_no = f.rcept_no) AS has_alert
`;

/** 알림 목록용 열 목록: 알림 목록은 alert 에서 시작하므로 has_alert 는 항상 참 (EXISTS 서브플랜 생략) */
export const ALERT_ITEM_COLUMNS: SQL = sql`${FEED_ITEM_BASE_COLUMNS},
  true AS has_alert
`;

function whereClause(q: FeedQuery): SQL {
  const conds: SQL[] = [];
  // 피드에는 Phase 1 수집(폴링·백필)이 목록에서 본 공시만 보인다. 사업보고서 탐색만 넣은 행은 숨긴다 (P2-M1)
  conds.push(sql`f.origin = 'list'`);
  conds.push(q.former ? sql`mem.member_id IS NOT NULL` : sql`mem.is_active IS TRUE`);
  if (q.companies.length > 0) conds.push(sql`f.corp_code IN (${inList(q.companies)})`);
  if (q.categories.length > 0) conds.push(sql`f.category IN (${inList(q.categories)})`);
  if (q.amend) conds.push(sql`f.is_amendment`);
  if (q.from) conds.push(sql`f.rcept_dt >= ${q.from}::date`);
  if (q.to) conds.push(sql`f.rcept_dt <= ${q.to}::date`);
  if (q.alertOnly) conds.push(sql`EXISTS (SELECT 1 FROM alert a WHERE a.rcept_no = f.rcept_no)`);
  return sql`WHERE ${sql.join(conds, sql` AND `)}`;
}

export interface FeedRow {
  rcept_no: string;
  corp_code: string;
  corp_name: string;
  corp_cls: string | null;
  report_nm: string;
  report_nm_detail: string | null;
  prefixes: string[] | null;
  is_amendment: boolean;
  original_rcept_no: string | null;
  category: string;
  rcept_dt: string;
  flr_nm: string | null;
  is_backfill: boolean;
  is_active: boolean | null;
  /** 구성원 이력이 있는지 (filingJoins 의 mem.member_id IS NOT NULL) */
  has_member: boolean;
  has_alert: boolean;
}

/** FEED_ITEM_COLUMNS 행 → FeedItemDTO */
export function toFeedItem(r: FeedRow, viewerTemplate: string): FeedItemDTO {
  const normalized = normalizeReportName(r.report_nm);
  const category = isCategoryKey(r.category) ? r.category : OTHER_CATEGORY;
  return {
    rceptNo: r.rcept_no,
    corpCode: r.corp_code,
    corpName: r.corp_name,
    // 구성원 이력이 있고 현재 활성이 아닐 때만 이전 관심 회사 (이력이 없는 회사는 배지 없음)
    isFormer: r.has_member === true && r.is_active !== true,
    category,
    categoryLabel: categoryLabel(category),
    isAlertCategory: isAlertCategory(category),
    reportNm: normalized.display,
    reportNmDetail: r.report_nm_detail ?? normalized.detail,
    prefixes: r.prefixes ?? normalized.prefixes,
    isAmendment: r.is_amendment,
    isSubsidiary: normalized.isSubsidiary,
    originalRceptNo: r.original_rcept_no?.trim() || null,
    rceptDt: r.rcept_dt,
    flrNm: r.flr_nm,
    corpCls: toCorpCls(r.corp_cls),
    hasAlert: r.has_alert === true,
    isBackfill: r.is_backfill,
    dartViewerUrl: dartViewerUrl(viewerTemplate, r.rcept_no),
  };
}

interface CompanyRow {
  corp_code: string;
  corp_name: string;
  corp_cls: string | null;
  is_active: boolean;
  backfill_status: BackfillStatus;
  last_success_at: Date | string | null;
  filing_count: number;
}

/** 피드 회사 목록 (필터 선택지·빈 피드 안내). former=true 면 이전 관심 회사 포함. 현재 관심 회사 먼저 */
export async function getFeedCompanies(
  db: DbOrTx,
  now: Date,
  includeFormer: boolean,
): Promise<FeedCompanyDTO[]> {
  const res = await db.execute(sql`
    SELECT DISTINCT ON (wm.corp_code)
           wm.corp_code, c.corp_name, c.corp_cls, wm.backfill_status,
           (wm.effective_to IS NULL OR ${now}::timestamptz < wm.effective_to) AS is_active,
           s.last_success_at,
           (SELECT count(*)::int FROM filing f
            WHERE f.corp_code = wm.corp_code AND f.origin = 'list') AS filing_count
    FROM workspace_member wm
    JOIN corp c ON c.corp_code = wm.corp_code
    LEFT JOIN company_poll_state s ON s.corp_code = wm.corp_code
    WHERE wm.effective_from <= ${now}::timestamptz
    ORDER BY wm.corp_code,
             (wm.effective_to IS NULL OR ${now}::timestamptz < wm.effective_to) DESC,
             wm.effective_from DESC, wm.id DESC
  `);
  return (res.rows as unknown as CompanyRow[])
    .filter((r) => r.is_active || includeFormer)
    .map((r): FeedCompanyDTO => ({
      corpCode: r.corp_code,
      corpName: r.corp_name,
      isFormer: !r.is_active,
      corpCls: toCorpCls(r.corp_cls),
      lastSuccessAt: toIso(r.last_success_at),
      filingCount: Number(r.filing_count ?? 0),
      backfillStatus: r.is_active ? r.backfill_status : null,
    }))
    .sort(
      (a, b) =>
        Number(a.isFormer) - Number(b.isFormer) ||
        a.corpName.localeCompare(b.corpName, 'ko') ||
        a.corpCode.localeCompare(b.corpCode),
    );
}

/** 공시 피드 (RSC 에서 호출). page 는 1부터 */
export async function getFeed(q: FeedQuery, db?: DbOrTx): Promise<FeedResult> {
  const deps = getServerDeps();
  const d = db ?? deps.db;
  const env = deps.commonEnv();
  const now = deps.clock.now();
  const page = Number.isInteger(q.page) && q.page >= 1 ? q.page : 1;
  const offset = (page - 1) * PAGE_SIZE;

  const from = fromClause(now);
  const where = whereClause(q);
  const [rowsRes, countRes, companies] = await Promise.all([
    d.execute(sql`
      SELECT ${FEED_ITEM_COLUMNS}
      ${from}
      ${where}
      ORDER BY f.rcept_dt DESC, f.rcept_no DESC
      LIMIT ${PAGE_SIZE} OFFSET ${offset}
    `),
    d.execute(sql`SELECT count(*)::int AS n ${from} ${where}`),
    getFeedCompanies(d, now, q.former),
  ]);

  const items = (rowsRes.rows as unknown as FeedRow[]).map((r) =>
    toFeedItem(r, env.DART_VIEWER_URL_TEMPLATE),
  );
  const total = Number((countRes.rows[0] as { n?: unknown } | undefined)?.n ?? 0);
  return { items, page, pageSize: PAGE_SIZE, total, companies, coverageDays: env.BACKFILL_DAYS };
}

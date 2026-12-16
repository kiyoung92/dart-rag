// 읽기 모델: 알림함과 읽지 않은 알림 수 (M4, AC9', AC26).
// - 모든 알림을 created_at DESC, id DESC 로 50건씩 (이전 관심 회사의 알림도 항상 포함, M4 D7)
// - 읽음 상태는 관리자에게만 공개한다 (M4 D3/D4). includeReadState=false(방문자)이면
//   readAt·unreadCount 를 서버에서 null 로 만들고 unreadOnly 필터도 무시한다 (RSC 페이로드에 읽음 상태가 실리지 않음)
// - 읽지 않은 알림 수는 이전 관심 회사를 포함한 전체 미읽음 수다 (알림함 기본 목록·"모두 읽음" 과 같은 범위)
// - summaryStatus (M5): filing_summary 행의 상태, 행이 없으면 null (요약 상태 문구만 표시, P6)
// - 읽음 처리(쓰기)는 src/server/alerts.ts 에 있다
// - 웹 프로세스는 DB 만 읽는다 (외부 호출 없음)
// - 목록·건수·최대 id·미읽음 수는 한 스냅숏(REPEATABLE READ 읽기 전용)에서 읽는다 (M6)
// - 목록 열은 ALERT_ITEM_COLUMNS 를 쓴다: has_alert 는 상수 true (alert 에서 시작하므로 EXISTS 가 불필요)
// - ownershipHref (P4-28): 목록 행 쿼리 안의 열(ownershipAvailableSql)로 계산한다. 문장 수는 그대로 네 개

import 'server-only';
import { sql } from 'drizzle-orm';
import type { DbOrTx } from '@/db/client';
import {
  PAGE_SIZE,
  SUMMARY_STATUS_LABELS,
  type AlertDTO,
  type AlertsPage,
  type AlertsQuery,
  type SummaryStatus,
} from '../contracts';
import { getServerDeps } from '../deps';
import { ownershipHref } from '@/lib/ownership';
import { ALERT_ITEM_COLUMNS, filingJoins, toFeedItem, toIso, type FeedRow } from './feed';
import { ownershipAvailableSql } from './ownership';

export interface ReadStateOptions {
  /** 읽음 상태 포함 여부 (관리자만 true) */
  includeReadState: boolean;
}

interface AlertRow extends FeedRow {
  alert_id: number | string;
  alert_created_at: Date | string;
  alert_read_at: Date | string | null;
  summary_status: string | null;
  ownership_available: boolean | null;
}

function toSummaryStatus(v: string | null | undefined): SummaryStatus | null {
  return typeof v === 'string' && Object.hasOwn(SUMMARY_STATUS_LABELS, v)
    ? (v as SummaryStatus)
    : null;
}

function toAlertDTO(r: AlertRow, viewerTemplate: string, includeReadState: boolean): AlertDTO {
  const f = toFeedItem(r, viewerTemplate);
  return {
    id: Number(r.alert_id),
    rceptNo: f.rceptNo,
    corpCode: f.corpCode,
    corpName: f.corpName,
    isFormer: f.isFormer,
    category: f.category,
    categoryLabel: f.categoryLabel,
    reportNm: f.reportNm,
    reportNmDetail: f.reportNmDetail,
    prefixes: f.prefixes,
    isAmendment: f.isAmendment,
    isSubsidiary: f.isSubsidiary,
    originalRceptNo: f.originalRceptNo,
    rceptDt: f.rceptDt,
    flrNm: f.flrNm,
    createdAt: toIso(r.alert_created_at) ?? new Date(0).toISOString(),
    readAt: includeReadState ? toIso(r.alert_read_at) : null,
    summaryStatus: toSummaryStatus(r.summary_status),
    dartViewerUrl: f.dartViewerUrl,
    ownershipHref: r.ownership_available === true ? ownershipHref(f.corpCode) : null,
  };
}

/** 읽지 않은 알림 전체 수 (alert_unread_idx 사용) */
export async function getUnreadCount(db?: DbOrTx): Promise<number> {
  const d = db ?? getServerDeps().db;
  const res = await d.execute(sql`SELECT count(*)::int AS n FROM alert WHERE read_at IS NULL`);
  return Number((res.rows[0] as { n?: unknown } | undefined)?.n ?? 0);
}

/**
 * 알림함 (RSC 에서 호출). page 는 1부터.
 * M6 (M4 DB LOW 1): 목록·전체 수·최대 id·미읽음 수를 같은 스냅숏에서 읽는다. db 를 넘기지 않으면
 * REPEATABLE READ 읽기 전용 트랜잭션을 열고, 넘기면(테스트·호출자 트랜잭션) 그 연결에서 순서대로 실행한다
 * (중첩 트랜잭션은 savepoint 라 격리 수준을 바꿀 수 없으므로 열지 않는다)
 */
export async function getAlerts(
  q: AlertsQuery,
  opts: ReadStateOptions,
  db?: DbOrTx,
): Promise<AlertsPage> {
  if (db) return readAlertsPage(db, q, opts);
  return getServerDeps().db.transaction((tx) => readAlertsPage(tx, q, opts), {
    isolationLevel: 'repeatable read',
    accessMode: 'read only',
  });
}

/** getAlerts 본체: 네 문장을 한 연결에서 순서대로 실행한다 */
async function readAlertsPage(
  d: DbOrTx,
  q: AlertsQuery,
  opts: ReadStateOptions,
): Promise<AlertsPage> {
  const deps = getServerDeps();
  const env = deps.commonEnv();
  const now = deps.clock.now();
  const page = Number.isInteger(q.page) && q.page >= 1 ? q.page : 1;
  const offset = (page - 1) * PAGE_SIZE;
  const unreadOnly = opts.includeReadState && q.unreadOnly;
  const where = unreadOnly ? sql`WHERE a.read_at IS NULL` : sql``;

  const rowsRes = await d.execute(sql`
    SELECT ${ALERT_ITEM_COLUMNS},
           a.id AS alert_id, a.created_at AS alert_created_at, a.read_at AS alert_read_at,
           s.status AS summary_status,
           ${ownershipAvailableSql(sql`f.corp_code`, sql`c.corp_code IS NOT NULL`)} AS ownership_available
    FROM alert a
    JOIN filing f ON f.rcept_no = a.rcept_no
    ${filingJoins(now)}
    LEFT JOIN filing_summary s ON s.rcept_no = a.rcept_no
    ${where}
    ORDER BY a.created_at DESC, a.id DESC
    LIMIT ${PAGE_SIZE} OFFSET ${offset}
  `);
  const countRes = await d.execute(sql`SELECT count(*)::int AS n FROM alert a ${where}`);
  const latestRes = await d.execute(sql`SELECT max(id) AS id FROM alert`);
  const unreadCount = opts.includeReadState ? await getUnreadCount(d) : null;

  const items = (rowsRes.rows as unknown as AlertRow[]).map((r) =>
    toAlertDTO(r, env.DART_VIEWER_URL_TEMPLATE, opts.includeReadState),
  );
  const total = Number((countRes.rows[0] as { n?: unknown } | undefined)?.n ?? 0);
  const latest = (latestRes.rows[0] as { id?: unknown } | undefined)?.id;
  return {
    items,
    page,
    pageSize: PAGE_SIZE,
    total,
    unreadCount,
    latestAlertId: latest === null || latest === undefined ? null : Number(latest),
  };
}

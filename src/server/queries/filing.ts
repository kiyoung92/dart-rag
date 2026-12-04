// 읽기 모델: 공시 상세 /filings/{rceptNo} (M4 D5, D6).
// - 저장된 모든 공시(알림 여부 무관)에 대해 피드와 같은 항목 형식(FeedItemDTO)을 돌려준다
// - alert: 알림이 있으면 { id, createdAt, readAt }. readAt 은 관리자(includeReadState)에게만 채운다
// - original: 정정 공시의 추정 원본이 저장되어 있으면 그 요약 정보, 없으면 null
// - summary: M5 전까지 항상 null (요약 섹션 숨김, D6)
// - 공시가 없으면 null. 웹 프로세스는 DB 만 읽는다 (외부 호출 없음)

import 'server-only';
import { sql } from 'drizzle-orm';
import { normalizeReportName } from '@/core/classify/normalize';
import type { DbOrTx } from '@/db/client';
import type { FilingDetailDTO } from '../contracts';
import { getServerDeps } from '../deps';
import { FEED_ITEM_COLUMNS, filingJoins, toFeedItem, toIso, type FeedRow } from './feed';
import type { ReadStateOptions } from './alerts';

const RCEPT_NO_RE = /^[0-9]{14}$/;

interface DetailRow extends FeedRow {
  alert_id: number | string | null;
  alert_created_at: Date | string | null;
  alert_read_at: Date | string | null;
}

export async function getFilingDetail(
  rceptNo: string,
  opts: ReadStateOptions,
  db?: DbOrTx,
): Promise<FilingDetailDTO | null> {
  if (!RCEPT_NO_RE.test(rceptNo)) return null;
  const deps = getServerDeps();
  const d = db ?? deps.db;
  const env = deps.commonEnv();
  const now = deps.clock.now();

  const res = await d.execute(sql`
    SELECT ${FEED_ITEM_COLUMNS},
           a.id AS alert_id, a.created_at AS alert_created_at, a.read_at AS alert_read_at
    FROM filing f
    ${filingJoins(now)}
    LEFT JOIN alert a ON a.rcept_no = f.rcept_no
    WHERE f.rcept_no = ${rceptNo}
  `);
  const row = res.rows[0] as unknown as DetailRow | undefined;
  if (!row) return null;
  const filing = toFeedItem(row, env.DART_VIEWER_URL_TEMPLATE);

  let original: FilingDetailDTO['original'] = null;
  if (filing.originalRceptNo && RCEPT_NO_RE.test(filing.originalRceptNo)) {
    const origRes = await d.execute(sql`
      SELECT rcept_no, report_nm, to_char(rcept_dt, 'YYYY-MM-DD') AS rcept_dt
      FROM filing WHERE rcept_no = ${filing.originalRceptNo}
    `);
    const o = origRes.rows[0] as
      { rcept_no: string; report_nm: string; rcept_dt: string } | undefined;
    if (o) {
      original = {
        rceptNo: o.rcept_no.trim(),
        reportNm: normalizeReportName(o.report_nm).display,
        rceptDt: o.rcept_dt,
      };
    }
  }

  const alertId = row.alert_id;
  return {
    filing,
    alert:
      alertId === null || alertId === undefined
        ? null
        : {
            id: Number(alertId),
            createdAt: toIso(row.alert_created_at) ?? new Date(0).toISOString(),
            readAt: opts.includeReadState ? toIso(row.alert_read_at) : null,
          },
    summary: null,
    original,
  };
}

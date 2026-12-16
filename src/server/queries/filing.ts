// 읽기 모델: 공시 상세 /filings/{rceptNo} (M4 D5, D6).
// - 저장된 모든 공시(알림 여부 무관)에 대해 피드와 같은 항목 형식(FeedItemDTO)을 돌려준다
// - alert: 알림이 있으면 { id, createdAt, readAt }. readAt 은 관리자(includeReadState)에게만 채운다
// - original: 정정 공시의 추정 원본이 저장되어 있으면 그 요약 정보, 없으면 null
// - summary (M5): filing_summary 행이 없으면 null (요약 섹션 없음, P3). 있으면 상태·문구, ready 일 때 글머리표와 인용,
//   제공자·모델·프롬프트 버전·생성 시각(KST 표시는 화면에서), 잘림(truncated)·일부 제외(partial) 여부, 원문 수집 상태.
//   output_raw 의 원시 텍스트는 읽지 않는다 (검증 집계 두 정수만 partial 계산에 쓴다, M5-17)
// - ownershipHref (P4-28): 상세 행 쿼리 안의 열(ownershipAvailableSql)로 계산한다. 지분 화면이 있을 때만 링크
// - 공시가 없으면 null. 웹 프로세스는 DB 만 읽는다 (외부 호출 없음)

import 'server-only';
import { sql } from 'drizzle-orm';
import { normalizeReportName } from '@/core/classify/normalize';
import type { DbOrTx } from '@/db/client';
import {
  SUMMARY_STATUS_LABELS,
  type CitationDTO,
  type FilingDetailDTO,
  type SourceStatus,
  type SummaryDTO,
  type SummaryStatus,
} from '../contracts';
import { ownershipHref } from '@/lib/ownership';
import { getServerDeps } from '../deps';
import { FEED_ITEM_COLUMNS, filingJoins, toFeedItem, toIso, type FeedRow } from './feed';
import type { ReadStateOptions } from './alerts';
import { ownershipAvailableSql } from './ownership';

const RCEPT_NO_RE = /^[0-9]{14}$/;

interface DetailRow extends FeedRow {
  alert_id: number | string | null;
  alert_created_at: Date | string | null;
  alert_read_at: Date | string | null;
  summary_id: number | string | null;
  summary_status: string | null;
  summary_provider: string | null;
  summary_model_used: string | null;
  summary_prompt_version: string | null;
  summary_completed_at: Date | string | null;
  summary_truncated: boolean | null;
  summary_partial: boolean | null;
  document_status: string | null;
  ownership_available: boolean | null;
}

const SUMMARY_STATUS_SET = new Set<string>(Object.keys(SUMMARY_STATUS_LABELS));
const SOURCE_STATUS_SET = new Set<string>([
  'pending',
  'fetched',
  'not_found',
  'extract_failed',
  'deferred_cap',
]);

export function toSourceStatus(v: string | null | undefined): SourceStatus | null {
  return typeof v === 'string' && SOURCE_STATUS_SET.has(v) ? (v as SourceStatus) : null;
}

/** output_raw.validation 의 집계 정수가 0 보다 큰지 (숫자가 아니면 0 으로 본다) */
const droppedCount = (key: 'droppedCitations' | 'droppedBullets') => sql`
  CASE WHEN jsonb_typeof(s.output_raw #> ${`{validation,${key}}`}::text[]) = 'number'
       THEN (s.output_raw #>> ${`{validation,${key}}`}::text[])::numeric ELSE 0 END`;

/** ready 요약의 글머리표(seq 순)와 인용(id 순) */
async function loadBullets(d: DbOrTx, summaryId: number): Promise<SummaryDTO['bullets']> {
  const bulletsRes = await d.execute(sql`
    SELECT id, text FROM summary_bullet WHERE summary_id = ${summaryId} ORDER BY seq
  `);
  const bullets = bulletsRes.rows as Array<{ id: number | string; text: string }>;
  if (bullets.length === 0) return [];
  const ids = bullets.map((b) => Number(b.id));
  const citesRes = await d.execute(sql`
    SELECT id, owner_id, file_name, para_id, quote
    FROM citation
    WHERE owner_type = 'summary_bullet'
      AND owner_id IN (${sql.join(
        ids.map((id) => sql`${id}`),
        sql`, `,
      )})
    ORDER BY owner_id, id
  `);
  const byOwner = new Map<number, CitationDTO[]>();
  for (const c of citesRes.rows as Array<{
    id: number | string;
    owner_id: number | string;
    file_name: string;
    para_id: string;
    quote: string;
  }>) {
    const owner = Number(c.owner_id);
    const list = byOwner.get(owner) ?? [];
    list.push({ id: Number(c.id), fileName: c.file_name, paraId: c.para_id, quote: c.quote });
    byOwner.set(owner, list);
  }
  return bullets.map((b) => ({ text: b.text, citations: byOwner.get(Number(b.id)) ?? [] }));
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
           a.id AS alert_id, a.created_at AS alert_created_at, a.read_at AS alert_read_at,
           s.id AS summary_id, s.status AS summary_status, s.provider AS summary_provider,
           s.model_used AS summary_model_used, s.prompt_version AS summary_prompt_version,
           s.completed_at AS summary_completed_at, s.truncated AS summary_truncated,
           (${droppedCount('droppedCitations')} > 0 OR ${droppedCount('droppedBullets')} > 0)
             AS summary_partial,
           doc.status AS document_status,
           ${ownershipAvailableSql(sql`f.corp_code`, sql`c.corp_code IS NOT NULL`)} AS ownership_available
    FROM filing f
    ${filingJoins(now)}
    LEFT JOIN alert a ON a.rcept_no = f.rcept_no
    LEFT JOIN filing_summary s ON s.rcept_no = f.rcept_no
    LEFT JOIN filing_document doc ON doc.rcept_no = f.rcept_no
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

  let summary: SummaryDTO | null = null;
  if (
    row.summary_id !== null &&
    row.summary_id !== undefined &&
    row.summary_status !== null &&
    SUMMARY_STATUS_SET.has(row.summary_status)
  ) {
    const status = row.summary_status as SummaryStatus;
    const ready = status === 'ready';
    summary = {
      status,
      label: SUMMARY_STATUS_LABELS[status],
      bullets: ready ? await loadBullets(d, Number(row.summary_id)) : [],
      provider: row.summary_provider,
      modelUsed: row.summary_model_used,
      promptVersion: row.summary_prompt_version,
      generatedAt: ready ? toIso(row.summary_completed_at) : null,
      truncated: row.summary_truncated === true,
      partial: ready && row.summary_partial === true,
      sourceStatus: toSourceStatus(row.document_status),
    };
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
    summary,
    original,
    ownershipHref: row.ownership_available === true ? ownershipHref(filing.corpCode) : null,
  };
}

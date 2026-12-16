// 읽기 모델: 상태 화면과 레이아웃 배너 (M1 최소 구현, M5·M6 에서 확장).
// 웹 프로세스는 OpenDART 모듈(src/core/opendart)·Slack 모듈(src/core/notifications)을 import 하지 않고 DB 만 읽는다.
// Slack 섹션(M4): 워커가 보고한 system_state['slack_notify'], 상태별 전송 건수, 최근 결과 불명/실패 항목.
// Slack 미설정은 상태 화면에만 표시하고 전역 배너(slack_disabled)는 만들지 않는다.
// 공개 범위(M6, ADR-047): 집계·상태 배지는 모두에게, 항목별 진단 정보(회사별 오류 코드·문구,
// halt.dartMessage, Slack 최근 문제 항목)는 관리자에게만. includeAdminDetails 기본값은 false(방문자)이며
// 감추는 값은 UI 가 아니라 이 모듈에서 비운다 (RSC 페이로드에 실리지 않음). 배너도 BANNER_AUDIENCE 로 거른다.
// 사업보고서 색인(P2-M2): 질의 가능 청크 수·색인 진행은 건수만 공개하고, 색인 실패 목록(회사·rcept_no·오류 코드)은
// 관리자에게만 채운다 (방문자는 null).
// LLM 호출 집계(P2-M3): llmCallsToday 는 요약(filing_summary) 호출만 센다 (LLM_DAILY_CAP 과 같은 기준).
// 사업보고서 Q&A 호출은 qaCallsToday / qaDailyCap(QA_DAILY_CAP) 로 따로 보여 준다 (공개 집계).
// 재무 주요계정 적재(P3-M1): 기간별 상태·데이터 있는 회사 수·마지막 완료·실패 배치 수·활성 작업 상태는 공개하고,
// 배치별 실패 목록(fin_load_period.failures)은 관리자에게만 채운다. 방문자 요청은 그 jsonb 열을 선택하지 않는다.
// 지분·주주 데이터 적재(P4-M1): 출처별 데이터 있는 회사 수·마지막 성공·실패 항목 수·작업 상태·마지막 실행(보류 사유 포함)은
// 공개하고, 항목별 실패 진단(회사·출처·연도·오류 코드·OpenDART status)은 관리자에게만 채운다 (방문자는 쿼리를 실행하지 않고 null).

import 'server-only';
import { and, count, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { CommonEnv } from '@/core/config/env';
import type { DbOrTx } from '@/db/client';
import { companyPollState } from '@/db/schema/filings';
import { corp, corpMasterSync } from '@/db/schema/master';
import { finLoadPeriod, parseFinFailures } from '@/db/schema/financials';
import { isFinLoadStatus, isFinStopReason } from '@/lib/fin-bulk';
import {
  OWNERSHIP_SOURCES,
  OWNERSHIP_SOURCE_LABELS,
  isOwnershipSource,
  parseOwnershipRunValue,
  type OwnershipSource,
} from '@/lib/ownership';
import { normalizeReportName } from '@/core/classify/normalize';
import {
  SYSTEM_STATE_KEYS,
  apiCallLedger,
  isDartHaltActive,
  parseDartHaltValue,
  parseMarketSyncValue,
  parseSlackNotifyStateValue,
  jobs,
  systemState,
  type DartHaltValue,
} from '@/db/schema/ops';
import { llmCall } from '@/db/schema/summaries';
import { workspaceMember } from '@/db/schema/workspace';
import { pollScheduleConfigFromCommonEnv, pollStaleThresholdMs } from '@/core/shared/poll-schedule';
import { readEffectiveProvider } from '@/core/llm-settings/repository';
import { countUnknownListedCorps } from '@/core/master/corp-cls';
import { toKstDate } from '@/core/shared/kst';
import { formatKstDateTime } from '@/lib/kst-format';
import {
  BANNER_AUDIENCE,
  DELIVERY_STATUS_KEYS,
  DOCUMENT_STATUS_KEYS,
  POLL_STALE_MESSAGE,
  POLL_STALE_NO_SUCCESS_DETAIL,
  REPORT_INDEX_STATUS_KEYS,
  SUMMARY_STATUS_KEYS,
  ownershipErrorLabel,
  pollErrorLabel,
  reportIndexErrorLabel,
  slackErrorLabel,
  type Banner,
  type CompanyStatusDTO,
  type DartHaltDTO,
  type DeliveryStatus,
  type FinBulkFailureDTO,
  type FinBulkPeriodDTO,
  type FinBulkStatusDTO,
  type MarketSyncDTO,
  type OwnershipFailureDTO,
  type OwnershipRunDTO,
  type OwnershipSourceStatusDTO,
  type OwnershipStatusDTO,
  type PipelineStatusDTO,
  type ReportIndexFailureDTO,
  type ReportIndexStatus,
  type SlackDeliveryIssueDTO,
  type SlackStatusDTO,
  type SourceStatus,
  type StatusDTO,
  type SummaryStatus,
} from '../contracts';
import { getServerDeps } from '../deps';

/** 상태 화면·배너의 공개 범위 옵션 (ADR-041 includeReadState 와 같은 방식) */
export interface AdminDetailsOptions {
  /** 관리자 전용 진단 정보·배너 포함 여부 (관리자 세션일 때만 true) */
  includeAdminDetails: boolean;
}

const VISITOR: AdminDetailsOptions = { includeAdminDetails: false };

export const HALT_MESSAGES: Record<DartHaltValue['reason'], string> = {
  rate_limited: 'OpenDART 일일 호출 한도 초과 — 한도 초기화 후 자동으로 재개합니다.',
  config_error: 'OpenDART 인증키 설정 오류 — 관리자 확인 필요',
  maintenance: 'DART 점검 중 — 점검이 끝나면 자동으로 다시 수집합니다.',
};

export interface BannerInput {
  halt: DartHaltValue | null;
  masterRowCount: number;
  isConfigured: boolean;
  softCapReached: boolean;
  /** 마지막 성공 폴링 시각 (rate_limited 배너 상세용, 이전 관심 회사 포함 전체) */
  lastPollSuccessAt: Date | null;
  /** 현재 시각 (poll_stale 판정용) */
  now: Date;
  /** 폴링 대상(활성 + 백필 완료) 회사가 1곳 이상인지 */
  hasPollTarget: boolean;
  /**
   * poll_stale 기준 시각: 폴링 대상의 마지막 성공 시각, 성공이 없으면 가장 이른 백필 완료 시각.
   * 둘 다 없으면 null (배너 없음)
   */
  pollReference: Date | null;
  /** pollReference 가 성공 시각인지 (false 면 백필 완료 시각) */
  pollReferenceIsSuccess: boolean;
  /** poll_stale 임계값(ms) — pollStaleThresholdMs(now, pollReference). pollReference 가 없으면 null */
  pollThresholdMs: number | null;
}

/** poll_stale 판정 (순수 함수): 중단 없음 + 폴링 대상 있음 + 기준 시각 이후 임계값 초과 */
export function isPollStale(input: BannerInput): boolean {
  if (input.halt) return false;
  if (!input.hasPollTarget || !input.pollReference || input.pollThresholdMs === null) return false;
  return input.now.getTime() - input.pollReference.getTime() > input.pollThresholdMs;
}

/**
 * 배너 계산 (순수 함수). 순서: 중단 배너 → poll_stale → 설정 안내 → 소프트 상한.
 * 마지막에 공개 범위(BANNER_AUDIENCE)를 적용한다 (기본: 방문자 — 관리자 전용 배너 제외)
 */
export function computeBanners(input: BannerInput, opts: AdminDetailsOptions = VISITOR): Banner[] {
  const banners: Banner[] = [];
  const { halt } = input;
  if (halt?.reason === 'config_error') {
    banners.push({
      id: 'dart_config_error',
      level: 'error',
      message: HALT_MESSAGES.config_error,
      detail: halt.dartStatus ? `OpenDART 상태 코드 ${halt.dartStatus}` : null,
      href: '/status',
    });
  } else if (halt?.reason === 'rate_limited') {
    const parts: string[] = [];
    if (halt.until) parts.push(`재개 예정 ${formatKstDateTime(halt.until)} (KST)`);
    if (input.lastPollSuccessAt) {
      parts.push(`마지막 성공 ${formatKstDateTime(input.lastPollSuccessAt)} (KST)`);
    }
    banners.push({
      id: 'dart_rate_limited',
      level: 'warning',
      message: HALT_MESSAGES.rate_limited,
      detail: parts.length > 0 ? parts.join(' · ') : null,
      href: '/status',
    });
  } else if (halt?.reason === 'maintenance') {
    banners.push({
      id: 'dart_maintenance',
      level: 'warning',
      message: HALT_MESSAGES.maintenance,
      detail: null,
      href: '/status',
    });
  }
  if (isPollStale(input)) {
    banners.push({
      id: 'poll_stale',
      level: 'warning',
      message: POLL_STALE_MESSAGE,
      detail:
        input.pollReferenceIsSuccess && input.pollReference
          ? `마지막 성공 ${formatKstDateTime(input.pollReference)} (KST)`
          : POLL_STALE_NO_SUCCESS_DETAIL,
      href: '/status',
    });
  }
  if (input.masterRowCount === 0) {
    banners.push({
      id: 'master_missing',
      level: 'warning',
      message: '회사 마스터가 비어 있습니다. 설정 화면에서 마스터 동기화를 실행하세요.',
      detail: null,
      href: '/settings',
    });
  }
  if (!input.isConfigured) {
    banners.push({
      id: 'workspace_unconfigured',
      level: 'info',
      message: '관심 회사가 아직 없습니다. 설정 화면에서 관심 회사를 추가하세요.',
      detail: null,
      href: '/settings',
    });
  }
  if (input.softCapReached) {
    banners.push({
      id: 'soft_cap_reached',
      level: 'info',
      message: '오늘 OpenDART 호출이 소프트 상한에 도달해 백필·원문 수집을 보류했습니다.',
      detail: null,
      href: '/status',
    });
  }
  return opts.includeAdminDetails
    ? banners
    : banners.filter((b) => BANNER_AUDIENCE[b.id] === 'all');
}

async function readHalt(db: DbOrTx, now: Date): Promise<DartHaltValue | null> {
  const [row] = await db
    .select({ value: systemState.value })
    .from(systemState)
    .where(eq(systemState.key, SYSTEM_STATE_KEYS.dartHalt));
  const halt = row ? parseDartHaltValue(row.value) : null;
  return isDartHaltActive(halt, now) ? halt : null;
}

function toHaltDTO(halt: DartHaltValue, includeAdminDetails: boolean): DartHaltDTO {
  return {
    reason: halt.reason,
    until: halt.until,
    dartStatus: halt.dartStatus,
    // 저장 시점에 이미 마스킹된 값 (인증키 미포함). 관리자 전용 (ADR-047)
    dartMessage: includeAdminDetails ? halt.dartMessage : null,
    message: HALT_MESSAGES[halt.reason],
  };
}

async function readMarketSync(
  db: DbOrTx,
): Promise<{ dto: MarketSyncDTO | null; lastSuccessAt: string | null }> {
  const [row] = await db
    .select({ value: systemState.value })
    .from(systemState)
    .where(eq(systemState.key, SYSTEM_STATE_KEYS.marketSync));
  const v = row ? parseMarketSyncValue(row.value) : null;
  if (!v) return { dto: null, lastSuccessAt: null };
  return {
    dto: {
      status: v.status,
      startedAt: v.startedAt,
      finishedAt: v.finishedAt,
      updatedCount: v.updatedCount,
      remainingUnknown: v.remainingUnknown,
      error: v.error,
    },
    lastSuccessAt: v.lastSuccessAt,
  };
}

/** 상태 화면에 보여 줄 최근 결과 불명/실패 전송 최대 수 */
export const SLACK_RECENT_ISSUES_LIMIT = 10;

const toIsoString = (v: unknown): string => {
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? new Date(0).toISOString() : d.toISOString();
};

/**
 * Slack 전송 섹션 (워커 보고 + 전송 행 집계). 웹훅 URL 은 어디에도 없다.
 * 최근 문제 항목(recentIssues)은 관리자 전용 — 방문자이면 조회하지 않고 빈 배열 (ADR-047)
 */
export async function readSlackStatus(
  db: DbOrTx,
  opts: AdminDetailsOptions = VISITOR,
): Promise<SlackStatusDTO> {
  const noIssues = Promise.resolve({ rows: [] as unknown[] });
  const [stateRows, countRes, issueRes] = await Promise.all([
    db
      .select({ value: systemState.value })
      .from(systemState)
      .where(eq(systemState.key, SYSTEM_STATE_KEYS.slackNotify)),
    db.execute(sql`
      SELECT status, count(*)::int AS n
      FROM notification_delivery
      WHERE channel = 'slack'
      GROUP BY status
    `),
    opts.includeAdminDetails
      ? db.execute(sql`
          SELECT d.alert_id, f.rcept_no, coalesce(c.corp_name, f.corp_name) AS corp_name,
                 f.report_nm, d.status, d.last_error, d.updated_at
          FROM notification_delivery d
          JOIN alert a ON a.id = d.alert_id
          JOIN filing f ON f.rcept_no = a.rcept_no
          LEFT JOIN corp c ON c.corp_code = f.corp_code
          WHERE d.channel = 'slack' AND d.status IN ('unknown', 'failed')
          ORDER BY d.updated_at DESC, d.id DESC
          LIMIT ${SLACK_RECENT_ISSUES_LIMIT}
        `)
      : noIssues,
  ]);
  const state = stateRows[0] ? parseSlackNotifyStateValue(stateRows[0].value) : null;

  const counts = Object.fromEntries(DELIVERY_STATUS_KEYS.map((k) => [k, 0])) as Record<
    DeliveryStatus,
    number
  >;
  for (const row of countRes.rows as Array<{ status: string; n: unknown }>) {
    if ((DELIVERY_STATUS_KEYS as readonly string[]).includes(row.status)) {
      counts[row.status as DeliveryStatus] = Number(row.n ?? 0);
    }
  }

  const recentIssues = (
    issueRes.rows as Array<{
      alert_id: number | string;
      rcept_no: string;
      corp_name: string;
      report_nm: string;
      status: string;
      last_error: string | null;
      updated_at: Date | string;
    }>
  ).map((r): SlackDeliveryIssueDTO => ({
    alertId: Number(r.alert_id),
    rceptNo: r.rcept_no.trim(),
    corpName: r.corp_name,
    reportNm: normalizeReportName(r.report_nm).display,
    status: r.status === 'unknown' ? 'unknown' : 'failed',
    lastError: r.last_error,
    lastErrorLabel: slackErrorLabel(r.last_error),
    updatedAt: toIsoString(r.updated_at),
  }));

  return {
    enabled: state ? state.enabled : null,
    reportedAt: state ? state.reportedAt : null,
    counts,
    recentIssues,
  };
}

async function countCorps(db: DbOrTx): Promise<number> {
  const [row] = await db.select({ n: count() }).from(corp);
  return Number(row?.n ?? 0);
}

/** 마스터에 행이 하나라도 있는지 (배너용 — 12만 행 count(*) 대신 EXISTS) */
async function hasAnyCorp(db: DbOrTx): Promise<boolean> {
  const res = await db.execute(sql`SELECT EXISTS (SELECT 1 FROM ${corp}) AS present`);
  const row = res.rows[0] as { present?: unknown } | undefined;
  return row?.present === true;
}

async function countDartCallsToday(db: DbOrTx, kstDate: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(apiCallLedger)
    .where(eq(apiCallLedger.kstDate, kstDate));
  return Number(row?.n ?? 0);
}

const toDateOrNull = (v: unknown): Date | null => {
  if (v === null || v === undefined) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d;
};

/** 관심 회사·폴링 상태 집계 (배너용, 활성 구성원 최대 11행 + company_poll_state max 1회) */
export interface PollHealth {
  /** 활성 관심 회사가 1곳 이상인지 */
  hasActive: boolean;
  /** 폴링 대상(활성 + 백필 완료) 회사가 1곳 이상인지 */
  hasTarget: boolean;
  /** 폴링 대상의 마지막 성공 시각 중 가장 늦은 값 */
  targetLastSuccess: Date | null;
  /** 폴링 대상의 백필 완료 시각 중 가장 이른 값 (성공이 없을 때의 poll_stale 기준) */
  targetBackfillDoneAt: Date | null;
  /** 전체(이전 관심 회사 포함) 마지막 성공 시각 — rate_limited 배너 "마지막 성공" (기존 의미 유지) */
  anyLastSuccess: Date | null;
}

/** 활성 관심 회사 여부와 폴링 기준 시각을 한 번에 읽는다 (M6: hasActiveMember + lastPollSuccess 대체) */
export async function readPollHealth(db: DbOrTx): Promise<PollHealth> {
  const res = await db.execute(sql`
    SELECT count(*) > 0 AS has_active,
           count(*) FILTER (WHERE m.backfill_status = 'done') > 0 AS has_target,
           max(ps.last_success_at) FILTER (WHERE m.backfill_status = 'done') AS target_last_success,
           min(m.backfill_completed_at) FILTER (WHERE m.backfill_status = 'done')
             AS target_backfill_done_at,
           (SELECT max(last_success_at) FROM company_poll_state) AS any_last_success
    FROM workspace_member m
    LEFT JOIN company_poll_state ps ON ps.corp_code = m.corp_code
    WHERE m.effective_to IS NULL
  `);
  const row = res.rows[0] as
    | {
        has_active?: unknown;
        has_target?: unknown;
        target_last_success?: unknown;
        target_backfill_done_at?: unknown;
        any_last_success?: unknown;
      }
    | undefined;
  return {
    hasActive: row?.has_active === true,
    hasTarget: row?.has_target === true,
    targetLastSuccess: toDateOrNull(row?.target_last_success),
    targetBackfillDoneAt: toDateOrNull(row?.target_backfill_done_at),
    anyLastSuccess: toDateOrNull(row?.any_last_success),
  };
}

/** PollHealth + 스케줄 설정 → computeBanners 의 poll_stale 입력 */
function pollStaleInput(
  health: PollHealth,
  now: Date,
  env: CommonEnv,
): Pick<
  BannerInput,
  'now' | 'hasPollTarget' | 'pollReference' | 'pollReferenceIsSuccess' | 'pollThresholdMs'
> {
  const reference = health.targetLastSuccess ?? health.targetBackfillDoneAt;
  return {
    now,
    hasPollTarget: health.hasTarget,
    pollReference: reference,
    pollReferenceIsSuccess: health.targetLastSuccess !== null,
    pollThresholdMs: reference
      ? pollStaleThresholdMs(now, reference, pollScheduleConfigFromCommonEnv(env))
      : null,
  };
}

/** 레이아웃 배너 (기본: 방문자 — 관리자 전용 배너 제외) */
export async function getBanners(
  opts: AdminDetailsOptions = VISITOR,
  db?: DbOrTx,
): Promise<Banner[]> {
  const deps = getServerDeps();
  const d = db ?? deps.db;
  const env = deps.commonEnv();
  const now = deps.clock.now();
  const [halt, masterPresent, callsToday, health] = await Promise.all([
    readHalt(d, now),
    hasAnyCorp(d),
    countDartCallsToday(d, toKstDate(now)),
    readPollHealth(d),
  ]);
  return computeBanners(
    {
      halt,
      // 배너는 0 여부만 본다 (정확한 행 수는 /status 에서만 계산)
      masterRowCount: masterPresent ? 1 : 0,
      isConfigured: health.hasActive,
      softCapReached: callsToday >= env.DART_DAILY_SOFT_CAP,
      lastPollSuccessAt: health.anyLastSuccess,
      ...pollStaleInput(health, now, env),
    },
    opts,
  );
}

/**
 * 원문·요약·사업보고서 처리 현황 (공개 집계). zip_bytes IS NOT NULL 판정은 TOAST 값을 읽지 않고,
 * 용량은 octet_length 대신 저장된 zip_size 를 더한다.
 * 원문 수집 건수와 ZIP 합계에는 사업보고서 원문도 포함된다 (실제 수집·디스크 사용량이므로, P2-M1).
 * 사업보고서 색인은 건수만 돌려준다 (회사·rcept_no·오류 코드 없음, ADR-047).
 * 질의 가능 청크 수는 현재 ready 보고서의 chunk_count 합계, 색인 진행은 현재 indexing 보고서의 청크를
 * PK 앞부분(report_id)으로 센다 (P2-M2). 임베딩 완료는 목표 모델(indexing 동안의 report.embed_model)로
 * 임베딩된 청크만 센다 (모델 변경 재임베딩 중 이전 모델 벡터를 완료로 세지 않도록)
 */
export async function readPipelineStatus(db: DbOrTx): Promise<PipelineStatusDTO> {
  const [docRes, sumRes, reportRes, chunkRes] = await Promise.all([
    db.execute(sql`
      SELECT status,
             count(*)::int AS n,
             coalesce(sum(zip_size) FILTER (WHERE zip_bytes IS NOT NULL), 0)::bigint AS zip_bytes,
             count(*) FILTER (WHERE zip_bytes IS NOT NULL)::int AS zip_count
      FROM filing_document
      GROUP BY status
    `),
    db.execute(sql`SELECT status, count(*)::int AS n FROM filing_summary GROUP BY status`),
    db.execute(sql`
      SELECT is_current, index_status, count(*)::int AS n FROM report GROUP BY is_current, index_status
    `),
    db.execute(sql`
      SELECT
        (SELECT coalesce(sum(chunk_count), 0)::bigint FROM report
         WHERE is_current AND index_status = 'ready') AS ready_chunks,
        (SELECT count(*) FILTER (WHERE c.embedded_at IS NOT NULL AND c.embedding_model = r.embed_model)::bigint
         FROM report_chunk c
         JOIN report r ON r.id = c.report_id
         WHERE r.is_current AND r.index_status = 'indexing') AS embedded,
        (SELECT count(*)::bigint FROM report_chunk c
         JOIN report r ON r.id = c.report_id
         WHERE r.is_current AND r.index_status = 'indexing') AS total
    `),
  ]);
  const documents = Object.fromEntries(DOCUMENT_STATUS_KEYS.map((k) => [k, 0])) as Record<
    SourceStatus,
    number
  >;
  let zipStoredBytes = 0;
  let zipStoredCount = 0;
  for (const row of docRes.rows as Array<{
    status: string;
    n: unknown;
    zip_bytes: unknown;
    zip_count: unknown;
  }>) {
    if ((DOCUMENT_STATUS_KEYS as readonly string[]).includes(row.status)) {
      documents[row.status as SourceStatus] = Number(row.n ?? 0);
    }
    // bigint 는 문자열로 온다. 2^53 바이트 미만이면 Number 변환이 정확하다
    zipStoredBytes += Number(row.zip_bytes ?? 0);
    zipStoredCount += Number(row.zip_count ?? 0);
  }
  const summaries = Object.fromEntries(SUMMARY_STATUS_KEYS.map((k) => [k, 0])) as Record<
    SummaryStatus,
    number
  >;
  for (const row of sumRes.rows as Array<{ status: string; n: unknown }>) {
    if ((SUMMARY_STATUS_KEYS as readonly string[]).includes(row.status)) {
      summaries[row.status as SummaryStatus] = Number(row.n ?? 0);
    }
  }
  const reports = Object.fromEntries(REPORT_INDEX_STATUS_KEYS.map((k) => [k, 0])) as Record<
    ReportIndexStatus,
    number
  >;
  let reportsSuperseded = 0;
  for (const row of reportRes.rows as Array<{
    is_current: boolean;
    index_status: string;
    n: unknown;
  }>) {
    const n = Number(row.n ?? 0);
    if (!row.is_current) reportsSuperseded += n;
    else if ((REPORT_INDEX_STATUS_KEYS as readonly string[]).includes(row.index_status)) {
      reports[row.index_status as ReportIndexStatus] = n;
    }
  }
  const chunkRow = chunkRes.rows[0] as
    { ready_chunks: unknown; embedded: unknown; total: unknown } | undefined;
  return {
    documents,
    summaries,
    zipStoredBytes,
    zipStoredCount,
    reports,
    reportsSuperseded,
    reportChunks: Number(chunkRow?.ready_chunks ?? 0),
    reportIndexProgress: {
      embedded: Number(chunkRow?.embedded ?? 0),
      total: Number(chunkRow?.total ?? 0),
    },
  };
}

/**
 * 재무 주요계정 적재 현황 (P3-M1). 기간은 사업연도 내림차순.
 * 배치별 실패 목록은 admin 일 때만 failures 열을 선택해 채운다 (방문자는 null, ADR-047)
 */
export async function readFinBulkStatus(db: DbOrTx, admin: boolean): Promise<FinBulkStatusDTO> {
  const base = {
    bsnsYear: finLoadPeriod.bsnsYear,
    reprtCode: finLoadPeriod.reprtCode,
    status: finLoadPeriod.status,
    stopReason: finLoadPeriod.stopReason,
    corpCount: finLoadPeriod.corpCount,
    lastCompletedAt: finLoadPeriod.lastCompletedAt,
    lastAttemptAt: finLoadPeriod.lastAttemptAt,
    batchesFailed: finLoadPeriod.batchesFailed,
  };
  const order = [desc(finLoadPeriod.bsnsYear), finLoadPeriod.reprtCode] as const;
  const [rows, jobRows] = await Promise.all([
    admin
      ? db
          .select({ ...base, failures: finLoadPeriod.failures })
          .from(finLoadPeriod)
          .orderBy(...order)
      : db
          .select(base)
          .from(finLoadPeriod)
          .orderBy(...order),
    db
      .select({ status: jobs.status })
      .from(jobs)
      .where(and(eq(jobs.queue, 'fin.bulk_load'), inArray(jobs.status, ['queued', 'running'])))
      .orderBy(desc(jobs.id))
      .limit(1),
  ]);
  const periods: FinBulkPeriodDTO[] = rows.map((r) => {
    let failures: FinBulkFailureDTO[] | null = null;
    if (admin && 'failures' in r) {
      // 저장 순서는 오래된 것부터 → 최근 순으로 뒤집는다. 형식이 틀린 항목은 버린다
      failures = parseFinFailures(r.failures)
        .reverse()
        .map((f) => ({
          firstCorpCode: f.first,
          lastCorpCode: f.last,
          size: f.size,
          errorClass: f.errorClass,
          dartStatus: f.dartStatus,
          errorLabel: pollErrorLabel(f.errorClass) ?? f.errorClass,
          failedAt: f.at,
        }));
    }
    return {
      bsnsYear: r.bsnsYear,
      reprtCode: r.reprtCode,
      // DB CHECK 가 상태 집합을 보장한다. 모르는 값은 failed 로 본다
      status: isFinLoadStatus(r.status) ? r.status : 'failed',
      stopReason:
        r.stopReason === null
          ? null
          : isFinStopReason(r.stopReason)
            ? r.stopReason
            : 'internal_error',
      corpCount: r.corpCount,
      lastCompletedAt: r.lastCompletedAt ? r.lastCompletedAt.toISOString() : null,
      lastAttemptAt: r.lastAttemptAt.toISOString(),
      batchesFailed: r.batchesFailed,
      failures,
    };
  });
  const jobStatus = jobRows[0]?.status;
  return {
    job: jobStatus === 'queued' || jobStatus === 'running' ? jobStatus : null,
    periods,
  };
}

/** 지분 항목별 실패 목록 최대 건수 */
export const OWNERSHIP_FAILURES_LIMIT = 50;

const toIso = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

/**
 * 지분 항목별 실패 (관리자 전용, ADR-047). 연속 실패 중인 회사 단위·기간 단위 항목을 최근 시도 순 최대
 * OWNERSHIP_FAILURES_LIMIT 건. readOwnershipStatus 가 admin 일 때만 호출한다 (방문자 요청에서는 실행하지 않는다)
 */
export async function readOwnershipFailures(db: DbOrTx): Promise<OwnershipFailureDTO[]> {
  const res = await db.execute(sql`
    SELECT f.corp_code, coalesce(c.corp_name, f.corp_code) AS corp_name, f.source, f.bsns_year,
           f.reprt_code, f.last_error_class, f.last_dart_status, f.consecutive_failures, f.attempted_at
    FROM (
      SELECT s.corp_code, s.source, NULL::smallint AS bsns_year, NULL::text AS reprt_code,
             s.last_error_class, s.last_dart_status, s.consecutive_failures, s.attempted_at
      FROM own_source_state s
      WHERE s.consecutive_failures > 0
      UNION ALL
      SELECT p.corp_code, p.source, p.bsns_year, p.reprt_code::text,
             p.last_error_class, p.last_dart_status, p.consecutive_failures, p.attempted_at
      FROM own_period_report p
      WHERE p.consecutive_failures > 0
    ) f
    LEFT JOIN corp c ON c.corp_code = f.corp_code
    ORDER BY f.attempted_at DESC, f.corp_code, f.source, f.bsns_year DESC NULLS FIRST
    LIMIT ${OWNERSHIP_FAILURES_LIMIT}
  `);
  const out: OwnershipFailureDTO[] = [];
  for (const r of res.rows as Array<{
    corp_code: string;
    corp_name: string;
    source: string;
    bsns_year: number | string | null;
    reprt_code: string | null;
    last_error_class: string | null;
    last_dart_status: string | null;
    consecutive_failures: number | string;
    attempted_at: Date | string;
  }>) {
    if (!isOwnershipSource(r.source)) continue;
    const errorClass = r.last_error_class ?? 'unknown';
    out.push({
      corpCode: String(r.corp_code).trim(),
      corpName: String(r.corp_name).trim(),
      source: r.source,
      bsnsYear: r.bsns_year === null ? null : Number(r.bsns_year),
      reprtCode: r.reprt_code === null ? null : r.reprt_code.trim(),
      errorClass,
      dartStatus: r.last_dart_status,
      errorLabel: ownershipErrorLabel(errorClass) ?? errorClass,
      consecutiveFailures: Number(r.consecutive_failures),
      attemptedAt: toIso(r.attempted_at) ?? new Date(0).toISOString(),
    });
  }
  return out;
}

/**
 * 지분·주주 데이터 적재 현황 (P4-M1). 출처별 집계·작업 상태·마지막 실행은 공개,
 * 항목별 실패는 admin 일 때만 조회한다 (방문자는 null, ADR-047)
 */
export async function readOwnershipStatus(db: DbOrTx, admin: boolean): Promise<OwnershipStatusDTO> {
  const [
    jobRes,
    runRows,
    holdingRes,
    metaRes,
    periodDataRes,
    corpStateRes,
    periodStateRes,
    failures,
  ] = await Promise.all([
    db.execute(sql`
        SELECT status, count(*)::int AS n FROM jobs
        WHERE queue = 'ownership.refresh' AND status IN ('queued', 'running')
        GROUP BY status
      `),
    db
      .select({ value: systemState.value })
      .from(systemState)
      .where(eq(systemState.key, SYSTEM_STATE_KEYS.ownershipRun)),
    db.execute(sql`SELECT count(DISTINCT corp_code)::int AS n FROM own_major_holding`),
    db.execute(sql`SELECT count(DISTINCT corp_code)::int AS n FROM own_filing_meta`),
    db.execute(sql`
        SELECT source, count(DISTINCT corp_code)::int AS n FROM own_period_report
        WHERE status = 'ok' GROUP BY source
      `),
    db.execute(sql`
        SELECT source, max(fetched_at) AS last_success_at,
               count(*) FILTER (WHERE consecutive_failures > 0)::int AS failed
        FROM own_source_state GROUP BY source
      `),
    db.execute(sql`
        SELECT source, max(fetched_at) AS last_success_at,
               count(*) FILTER (WHERE consecutive_failures > 0)::int AS failed
        FROM own_period_report GROUP BY source
      `),
    // 관리자 전용 (방문자는 조회하지 않고 null)
    admin ? readOwnershipFailures(db) : Promise.resolve(null),
  ]);

  const job = { queued: 0, running: 0 };
  for (const r of jobRes.rows as Array<{ status: string; n: number | string }>) {
    if (r.status === 'queued') job.queued = Number(r.n);
    else if (r.status === 'running') job.running = Number(r.n);
  }

  const parsedRun = runRows[0] ? parseOwnershipRunValue(runRows[0].value) : null;
  const run: OwnershipRunDTO | null = parsedRun
    ? {
        outcome: parsedRun.outcome,
        stopReason: parsedRun.stopReason,
        at: parsedRun.at,
        deferredSince: parsedRun.deferredSince,
      }
    : null;

  const firstCount = (rows: unknown[]): number =>
    Number((rows[0] as { n?: number | string } | undefined)?.n ?? 0);
  const withData = new Map<OwnershipSource, number>([
    ['majorstock', firstCount(holdingRes.rows)],
    ['d001_list', firstCount(metaRes.rows)],
  ]);
  for (const r of periodDataRes.rows as Array<{ source: string; n: number | string }>) {
    if (isOwnershipSource(r.source)) withData.set(r.source, Number(r.n));
  }
  const stateBySource = new Map<
    OwnershipSource,
    { lastSuccessAt: string | null; failed: number }
  >();
  for (const r of [...corpStateRes.rows, ...periodStateRes.rows] as Array<{
    source: string;
    last_success_at: Date | string | null;
    failed: number | string;
  }>) {
    if (!isOwnershipSource(r.source)) continue;
    stateBySource.set(r.source, {
      lastSuccessAt: toIso(r.last_success_at),
      failed: Number(r.failed),
    });
  }
  const sources: OwnershipSourceStatusDTO[] = OWNERSHIP_SOURCES.map((source) => ({
    source,
    label: OWNERSHIP_SOURCE_LABELS[source],
    corpsWithData: withData.get(source) ?? 0,
    lastSuccessAt: stateBySource.get(source)?.lastSuccessAt ?? null,
    failedItems: stateBySource.get(source)?.failed ?? 0,
  }));

  return { job, run, sources, failures };
}

/** 색인 실패 목록 최대 건수 */
export const REPORT_INDEX_FAILURES_LIMIT = 50;

/**
 * 색인 실패한 현재 사업보고서 (관리자 전용, ADR-047). 최근 실패 순 최대 REPORT_INDEX_FAILURES_LIMIT 건.
 * getStatus 가 includeAdminDetails 일 때만 호출한다 (방문자 요청에서는 이 문장을 실행하지 않는다)
 */
export async function readReportIndexFailures(db: DbOrTx): Promise<ReportIndexFailureDTO[]> {
  const res = await db.execute(sql`
    SELECT r.id, r.rcept_no, coalesce(c.corp_name, r.corp_code) AS corp_name, r.fiscal_period,
           r.error_code, r.updated_at, d.status AS doc_status
    FROM report r
    JOIN filing_document d ON d.rcept_no = r.rcept_no
    LEFT JOIN corp c ON c.corp_code = r.corp_code
    WHERE r.is_current AND r.index_status = 'failed'
    ORDER BY r.updated_at DESC, r.id DESC
    LIMIT ${REPORT_INDEX_FAILURES_LIMIT}
  `);
  return (
    res.rows as Array<{
      id: number | string;
      rcept_no: string;
      corp_name: string;
      fiscal_period: string;
      error_code: string | null;
      updated_at: Date | string;
      doc_status: string;
    }>
  ).map((r) => {
    const errorCode = r.error_code ?? 'unknown';
    return {
      reportId: Number(r.id),
      rceptNo: r.rcept_no,
      corpName: r.corp_name,
      fiscalPeriod: r.fiscal_period,
      errorCode,
      errorLabel: reportIndexErrorLabel(errorCode),
      failedAt: (r.updated_at instanceof Date
        ? r.updated_at
        : new Date(r.updated_at)
      ).toISOString(),
      retryable: r.doc_status === 'fetched',
    };
  });
}

/** 회사 마스터·시장 구분 동기화 요약 (설정 화면이 쓰는 다섯 값, 공개 정보만 담는다) */
export type MasterMarketStatus = Pick<
  StatusDTO,
  | 'masterRowCount'
  | 'masterLastSyncAt'
  | 'marketLastSyncAt'
  | 'marketUnknownListedCount'
  | 'marketSync'
>;

/** 마스터·시장 구분 요약을 읽는다. getStatus 와 getMasterMarketStatus 가 함께 쓰는 단일 구현 */
async function readMasterMarket(d: DbOrTx): Promise<MasterMarketStatus> {
  const [masterRowCount, syncRow, marketSync, marketUnknownListedCount] = await Promise.all([
    countCorps(d),
    d
      .select({ finishedAt: corpMasterSync.finishedAt })
      .from(corpMasterSync)
      .where(inArray(corpMasterSync.status, ['success', 'skipped']))
      .orderBy(desc(corpMasterSync.finishedAt))
      .limit(1),
    readMarketSync(d),
    countUnknownListedCorps(d),
  ]);
  return {
    masterRowCount,
    masterLastSyncAt: syncRow[0]?.finishedAt ? syncRow[0].finishedAt.toISOString() : null,
    marketLastSyncAt: marketSync.lastSuccessAt,
    marketUnknownListedCount,
    marketSync: marketSync.dto,
  };
}

/**
 * 설정 화면용 마스터·시장 구분 요약 (M6 이월). 상태 화면 전체(getStatus)를 읽지 않으므로
 * 파이프라인 집계·Slack·폴링 상태 등 설정 화면에 쓰지 않는 문장을 실행하지 않는다.
 * 관리자 전용 값이 없어 공개 범위 옵션이 필요 없다
 */
export async function getMasterMarketStatus(db?: DbOrTx): Promise<MasterMarketStatus> {
  return readMasterMarket(db ?? getServerDeps().db);
}

/** 상태 화면 (기본: 방문자 — 항목별 진단 정보를 비운다, ADR-047) */
export async function getStatus(
  opts: AdminDetailsOptions = VISITOR,
  db?: DbOrTx,
): Promise<StatusDTO> {
  const deps = getServerDeps();
  const d = db ?? deps.db;
  const env = deps.commonEnv();
  const now = deps.clock.now();
  const today = toKstDate(now);
  const admin = opts.includeAdminDetails;

  const companyRows = await d
    .select({
      corpCode: workspaceMember.corpCode,
      corpName: corp.corpName,
      backfillStatus: workspaceMember.backfillStatus,
      lastSuccessAt: companyPollState.lastSuccessAt,
      lastAttemptAt: companyPollState.lastAttemptAt,
      lastErrorClass: companyPollState.lastErrorClass,
      lastDartStatus: companyPollState.lastDartStatus,
      consecutiveFailures: companyPollState.consecutiveFailures,
    })
    .from(workspaceMember)
    .innerJoin(corp, eq(corp.corpCode, workspaceMember.corpCode))
    .leftJoin(companyPollState, eq(companyPollState.corpCode, workspaceMember.corpCode))
    .where(isNull(workspaceMember.effectiveTo))
    .orderBy(workspaceMember.effectiveFrom, workspaceMember.id);

  const companies: CompanyStatusDTO[] = companyRows.map((r) => ({
    corpCode: r.corpCode,
    corpName: r.corpName,
    lastSuccessAt: r.lastSuccessAt ? r.lastSuccessAt.toISOString() : null,
    lastAttemptAt: r.lastAttemptAt ? r.lastAttemptAt.toISOString() : null,
    // 항목별 오류 진단은 관리자 전용 (방문자는 consecutiveFailures 기반 상태 배지만)
    lastErrorClass: admin ? (r.lastErrorClass ?? null) : null,
    lastDartStatus: admin ? (r.lastDartStatus ?? null) : null,
    lastErrorLabel: admin ? pollErrorLabel(r.lastErrorClass ?? null) : null,
    consecutiveFailures: r.consecutiveFailures ?? 0,
    backfillStatus: r.backfillStatus,
  }));

  const [
    halt,
    masterMarket,
    dartCallsToday,
    health,
    llmRow,
    qaRow,
    llmEffective,
    slack,
    pipeline,
    reportIndexFailures,
    finBulk,
    ownership,
  ] = await Promise.all([
    readHalt(d, now),
    readMasterMarket(d),
    countDartCallsToday(d, today),
    readPollHealth(d),
    // 요약 호출만 (P2-M3: Q&A 호출은 아래에서 따로 센다)
    d
      .select({ n: count() })
      .from(llmCall)
      .where(and(eq(llmCall.kstDate, today), eq(llmCall.purpose, 'filing_summary'))),
    d
      .select({ n: count() })
      .from(llmCall)
      .where(and(eq(llmCall.kstDate, today), eq(llmCall.purpose, 'qa_answer'))),
    // 설정 화면에서 지정한 제공자가 있으면 그 값, 없으면 env LLM_PROVIDER (M3)
    readEffectiveProvider(d, env.LLM_PROVIDER),
    readSlackStatus(d, opts),
    readPipelineStatus(d),
    // 관리자 전용 (방문자는 조회하지 않고 null)
    admin ? readReportIndexFailures(d) : Promise.resolve(null),
    // 실패 목록 열은 관리자일 때만 선택한다
    readFinBulkStatus(d, admin),
    // 항목별 실패는 관리자일 때만 조회한다
    readOwnershipStatus(d, admin),
  ]);

  const { masterRowCount } = masterMarket;
  const isConfigured = companies.length > 0;
  const softCapReached = dartCallsToday >= env.DART_DAILY_SOFT_CAP;
  return {
    adminDetails: admin,
    companies,
    dartCallsToday,
    softCap: env.DART_DAILY_SOFT_CAP,
    softCapReached,
    halt: halt ? toHaltDTO(halt, admin) : null,
    llmCallsToday: Number(llmRow[0]?.n ?? 0),
    llmDailyCap: env.LLM_DAILY_CAP,
    qaCallsToday: Number(qaRow[0]?.n ?? 0),
    qaDailyCap: env.QA_DAILY_CAP,
    llmProvider: llmEffective.provider,
    llmProviderSource: llmEffective.source,
    masterLastSyncAt: masterMarket.masterLastSyncAt,
    masterRowCount,
    marketLastSyncAt: masterMarket.marketLastSyncAt,
    marketUnknownListedCount: masterMarket.marketUnknownListedCount,
    marketSync: masterMarket.marketSync,
    slackEnabled: slack.enabled,
    slack,
    pipeline,
    reportIndexFailures,
    finBulk,
    ownership,
    isConfigured,
    banners: computeBanners(
      {
        halt,
        masterRowCount,
        isConfigured,
        softCapReached,
        lastPollSuccessAt: health.anyLastSuccess,
        ...pollStaleInput(health, now, env),
      },
      opts,
    ),
  };
}

// 읽기 모델: 상태 화면과 레이아웃 배너 (M1 최소 구현, M5 에서 확장).
// 웹 프로세스는 OpenDART 모듈(src/core/opendart)·Slack 모듈(src/core/notifications)을 import 하지 않고 DB 만 읽는다.
// Slack 섹션(M4): 워커가 보고한 system_state['slack_notify'], 상태별 전송 건수, 최근 결과 불명/실패 항목.
// Slack 미설정은 상태 화면에만 표시하고 전역 배너(slack_disabled)는 만들지 않는다.

import 'server-only';
import { count, desc, eq, inArray, isNull, max, sql } from 'drizzle-orm';
import type { DbOrTx } from '@/db/client';
import { companyPollState } from '@/db/schema/filings';
import { corp, corpMasterSync } from '@/db/schema/master';
import { normalizeReportName } from '@/core/classify/normalize';
import {
  SYSTEM_STATE_KEYS,
  apiCallLedger,
  isDartHaltActive,
  parseDartHaltValue,
  parseMarketSyncValue,
  parseSlackNotifyStateValue,
  systemState,
  type DartHaltValue,
} from '@/db/schema/ops';
import { llmCall } from '@/db/schema/summaries';
import { workspaceMember } from '@/db/schema/workspace';
import { readEffectiveProvider } from '@/core/llm-settings/repository';
import { countUnknownListedCorps } from '@/core/master/corp-cls';
import { toKstDate } from '@/core/shared/kst';
import { formatKstDateTime } from '@/lib/kst-format';
import {
  DELIVERY_STATUS_KEYS,
  slackErrorLabel,
  type Banner,
  type CompanyStatusDTO,
  type DartHaltDTO,
  type DeliveryStatus,
  type MarketSyncDTO,
  type SlackDeliveryIssueDTO,
  type SlackStatusDTO,
  type StatusDTO,
} from '../contracts';
import { getServerDeps } from '../deps';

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
  /** 마지막 성공 폴링 시각 (rate_limited 배너 상세용) */
  lastPollSuccessAt: Date | null;
}

/** 배너 계산 (순수 함수). 심각도 순서: error → warning → info */
export function computeBanners(input: BannerInput): Banner[] {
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
  return banners;
}

async function readHalt(db: DbOrTx, now: Date): Promise<DartHaltValue | null> {
  const [row] = await db
    .select({ value: systemState.value })
    .from(systemState)
    .where(eq(systemState.key, SYSTEM_STATE_KEYS.dartHalt));
  const halt = row ? parseDartHaltValue(row.value) : null;
  return isDartHaltActive(halt, now) ? halt : null;
}

function toHaltDTO(halt: DartHaltValue): DartHaltDTO {
  return {
    reason: halt.reason,
    until: halt.until,
    dartStatus: halt.dartStatus,
    // 저장 시점에 이미 마스킹된 값 (인증키 미포함)
    dartMessage: halt.dartMessage,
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

/** Slack 전송 섹션 (워커 보고 + 전송 행 집계). 웹훅 URL 은 어디에도 없다 */
export async function readSlackStatus(db: DbOrTx): Promise<SlackStatusDTO> {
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
    db.execute(sql`
      SELECT d.alert_id, f.rcept_no, coalesce(c.corp_name, f.corp_name) AS corp_name,
             f.report_nm, d.status, d.last_error, d.updated_at
      FROM notification_delivery d
      JOIN alert a ON a.id = d.alert_id
      JOIN filing f ON f.rcept_no = a.rcept_no
      LEFT JOIN corp c ON c.corp_code = f.corp_code
      WHERE d.channel = 'slack' AND d.status IN ('unknown', 'failed')
      ORDER BY d.updated_at DESC, d.id DESC
      LIMIT ${SLACK_RECENT_ISSUES_LIMIT}
    `),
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

/** 활성 관심 회사가 1곳이라도 있는지 (배너용) */
async function hasActiveMember(db: DbOrTx): Promise<boolean> {
  const [row] = await db
    .select({ id: workspaceMember.id })
    .from(workspaceMember)
    .where(isNull(workspaceMember.effectiveTo))
    .limit(1);
  return Boolean(row);
}

async function countDartCallsToday(db: DbOrTx, kstDate: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(apiCallLedger)
    .where(eq(apiCallLedger.kstDate, kstDate));
  return Number(row?.n ?? 0);
}

async function lastPollSuccess(db: DbOrTx): Promise<Date | null> {
  const [row] = await db.select({ at: max(companyPollState.lastSuccessAt) }).from(companyPollState);
  return row?.at ?? null;
}

/** 레이아웃 배너 */
export async function getBanners(db?: DbOrTx): Promise<Banner[]> {
  const deps = getServerDeps();
  const d = db ?? deps.db;
  const now = deps.clock.now();
  const [halt, masterPresent, isConfigured, callsToday, lastSuccess] = await Promise.all([
    readHalt(d, now),
    hasAnyCorp(d),
    hasActiveMember(d),
    countDartCallsToday(d, toKstDate(now)),
    lastPollSuccess(d),
  ]);
  return computeBanners({
    halt,
    // 배너는 0 여부만 본다 (정확한 행 수는 /status 에서만 계산)
    masterRowCount: masterPresent ? 1 : 0,
    isConfigured,
    softCapReached: callsToday >= deps.commonEnv().DART_DAILY_SOFT_CAP,
    lastPollSuccessAt: lastSuccess,
  });
}

/** 상태 화면 */
export async function getStatus(db?: DbOrTx): Promise<StatusDTO> {
  const deps = getServerDeps();
  const d = db ?? deps.db;
  const env = deps.commonEnv();
  const now = deps.clock.now();
  const today = toKstDate(now);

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
    lastErrorClass: r.lastErrorClass ?? null,
    lastDartStatus: r.lastDartStatus ?? null,
    consecutiveFailures: r.consecutiveFailures ?? 0,
    backfillStatus: r.backfillStatus,
  }));

  const [
    halt,
    masterRowCount,
    dartCallsToday,
    lastSuccess,
    llmRow,
    syncRow,
    marketSync,
    marketUnknownListedCount,
    llmEffective,
    slack,
  ] = await Promise.all([
    readHalt(d, now),
    countCorps(d),
    countDartCallsToday(d, today),
    lastPollSuccess(d),
    d.select({ n: count() }).from(llmCall).where(eq(llmCall.kstDate, today)),
    d
      .select({ finishedAt: corpMasterSync.finishedAt })
      .from(corpMasterSync)
      .where(inArray(corpMasterSync.status, ['success', 'skipped']))
      .orderBy(desc(corpMasterSync.finishedAt))
      .limit(1),
    readMarketSync(d),
    countUnknownListedCorps(d),
    // 설정 화면에서 지정한 제공자가 있으면 그 값, 없으면 env LLM_PROVIDER (M3)
    readEffectiveProvider(d, env.LLM_PROVIDER),
    readSlackStatus(d),
  ]);

  const isConfigured = companies.length > 0;
  const softCapReached = dartCallsToday >= env.DART_DAILY_SOFT_CAP;
  return {
    companies,
    dartCallsToday,
    softCap: env.DART_DAILY_SOFT_CAP,
    softCapReached,
    halt: halt ? toHaltDTO(halt) : null,
    llmCallsToday: Number(llmRow[0]?.n ?? 0),
    llmDailyCap: env.LLM_DAILY_CAP,
    llmProvider: llmEffective.provider,
    llmProviderSource: llmEffective.source,
    masterLastSyncAt: syncRow[0]?.finishedAt ? syncRow[0].finishedAt.toISOString() : null,
    masterRowCount,
    marketLastSyncAt: marketSync.lastSuccessAt,
    marketUnknownListedCount,
    marketSync: marketSync.dto,
    slackEnabled: slack.enabled,
    slack,
    isConfigured,
    banners: computeBanners({
      halt,
      masterRowCount,
      isConfigured,
      softCapReached,
      lastPollSuccessAt: lastSuccess,
    }),
  };
}

// 읽기 모델: 상태 화면과 레이아웃 배너 (M1 최소 구현, M5 에서 확장).
// 웹 프로세스는 OpenDART 모듈(src/core/opendart)을 import 하지 않고 DB 만 읽는다.

import 'server-only';
import { and, count, desc, eq, inArray, isNull, max, sql } from 'drizzle-orm';
import type { DbOrTx } from '@/db/client';
import { companyPollState } from '@/db/schema/filings';
import { corp, corpMasterSync } from '@/db/schema/master';
import {
  SYSTEM_STATE_KEYS,
  apiCallLedger,
  isDartHaltActive,
  parseDartHaltValue,
  parseMarketSyncValue,
  systemState,
  type DartHaltValue,
} from '@/db/schema/ops';
import { llmCall } from '@/db/schema/summaries';
import { workspaceMember } from '@/db/schema/workspace';
import { readEffectiveProvider } from '@/core/llm-settings/repository';
import { countUnknownListedCorps } from '@/core/master/corp-cls';
import { toKstDate } from '@/core/shared/kst';
import { formatKstDateTime } from '@/lib/kst-format';
import type { Banner, CompanyStatusDTO, DartHaltDTO, MarketSyncDTO, StatusDTO } from '../contracts';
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
      message:
        '우리 회사가 아직 설정되지 않았습니다. 설정 화면에서 우리 회사와 경쟁사를 지정하세요.',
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

async function hasOurCompany(db: DbOrTx): Promise<boolean> {
  const [row] = await db
    .select({ id: workspaceMember.id })
    .from(workspaceMember)
    .where(and(eq(workspaceMember.role, 'our'), isNull(workspaceMember.effectiveTo)))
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
    hasOurCompany(d),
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
      role: workspaceMember.role,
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
    .orderBy(workspaceMember.role, workspaceMember.effectiveFrom, workspaceMember.id);

  const companies: CompanyStatusDTO[] = companyRows.map((r) => ({
    corpCode: r.corpCode,
    corpName: r.corpName,
    role: r.role,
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
  ]);

  const isConfigured = companies.some((c) => c.role === 'our');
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
    slackEnabled: null,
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

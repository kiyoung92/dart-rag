// 시장 구분(corp_cls) 일괄 갱신 (master.market_sync 작업 본체, purpose 'market_sync').
// corpCode.xml 에는 시장 정보가 없으므로(ADR-013) OpenDART 응답으로 회사 마스터의 corp_cls 를 채운다.
//
// A 단계: corp_code 없이 시장 전체 list.json (pblntf_ty=A 정기공시), 기간 = 오늘(KST) − 89일 ~ 오늘,
//         page_count=100, 전체 페이지. 회사별 최신 corp_cls 를 모아 corp 에 있는 회사만 일괄 UPDATE
//         (IS DISTINCT FROM → 같은 데이터로 다시 실행하면 0행, MK1).
//         corp_code 없는 조회는 기간 3개월 제한이 있으므로 1페이지가 100(부적절한 값)이면 기간을 줄여 다시 시도한다.
// B 단계: 상장사(stock_code 있음) 중 아직 corp_cls 가 NULL 인 회사만 company.json 을 1건씩 순차 호출한다.
//         실행당 최대 MARKET_SYNC_MAX_COMPANY_CALLS 건 (MK2). 활성 구성원을 매번 먼저 처리하고, 나머지는
//         커서(phaseBCursor = 마지막으로 시도한 corp_code) 이후부터 corp_code 순으로 이어서 처리한다.
//         호출 한도에 걸려 커서 이후 대상이 남으면 partial(call_limit_reached) → 스케줄러가 30분 뒤 이어서 실행.
//         커서 이후 대상을 모두 시도하면 주기가 끝난 것으로 보고 커서를 비운다(다음 주기는 처음부터).
//         해석되지 않는 회사가 남아도 주기당 한 번만 시도하므로 호출이 무한히 반복되지 않는다.
// 재시도 실행(직전 실행이 미완료)은 A 단계를 MARKET_SYNC_INTERVAL_DAYS 안에 끝냈다면(phaseACompletedAt) 건너뛴다.
// 오류는 고정 코드 집합(src/lib/market-sync-errors.ts)으로만 기록한다.
//
// - 소프트 상한에 걸리면(가드가 market_sync 용도를 거부) 즉시 멈추고 partial 로 기록한다. 정기 폴링은 계속된다.
// - halt(020/800/키 오류)면 멈추고 halted 로 기록한다.
// - B 단계 도중 대기 중인 poll.run 작업이 생기면 양보하고 partial 로 끝낸다 (dart 레인은 동시성 1).
// - 마지막 실행은 system_state['market_sync'] 에 기록한다 (startedAt, finishedAt, status, updatedCount,
//   remainingUnknown, error, lastSuccessAt).

import { sql } from 'drizzle-orm';
import type { Db } from '../../db/client';
import type { MarketSyncStateValue, MarketSyncStatus } from '../../db/schema/ops';
import type { MarketSyncErrorCode } from '../../lib/market-sync-errors';
import { errorInfoOf, stopReasonOf, type StopReason } from '../ingestion/errors';
import { fetchAllListPages, PartialListError } from '../ingestion/fetch-list';
import type { OpenDartClient } from '../opendart/client';
import { DartApiStatusError, type DartListItem } from '../opendart/types';
import type { Clock } from '../shared/clock';
import { addKstDays, toCompactDate, toKstDate } from '../shared/kst';
import type { Logger } from '../shared/logger';
import {
  countUnknownListedCorps,
  latestCorpClsByCorp,
  normalizeCorpCls,
  updateCorpCls,
} from './corp-cls';
import { readMarketSyncState, writeMarketSyncState } from './market-state';

/** A 단계 조회 기간 후보 (일). 오늘 포함 90일 = 3개월 이내, 100 오류 시 다음 후보로 줄인다 */
export const MARKET_SYNC_WINDOW_DAYS: readonly number[] = [89, 59, 29];
/** B 단계에서 poll.run 대기 여부를 확인하는 주기 (호출 수) */
export const MARKET_SYNC_YIELD_CHECK_EVERY = 20;
/** B 단계 연속 실패 허용 수 (넘으면 중단) */
export const MARKET_SYNC_MAX_CONSECUTIVE_FAILURES = 5;

/** MARKET_SYNC_INTERVAL_DAYS 기본값 */
export const DEFAULT_MARKET_SYNC_INTERVAL_DAYS = 7;

export interface MarketSyncConfig {
  /** B 단계 company.json 최대 호출 수 (MARKET_SYNC_MAX_COMPANY_CALLS). 0 이면 B 단계 생략 */
  maxCompanyCalls: number;
  /** MARKET_SYNC_INTERVAL_DAYS — 재시도 실행에서 A 단계를 건너뛸지 판단 (기본 7) */
  intervalDays?: number;
  /** list.json page_count (LIST_PAGE_COUNT) */
  pageCount: number;
  windowDays?: readonly number[];
  yieldCheckEvery?: number;
}

export interface MarketSyncDeps {
  db: Db;
  client: Pick<OpenDartClient, 'listFilings' | 'getCompany'>;
  clock: Clock;
  logger: Logger;
  signal?: AbortSignal;
  /** true 면 B 단계를 멈추고 양보한다. 기본: 실행 가능한 poll.run 작업이 대기 중인지 */
  shouldYield?: () => Promise<boolean>;
}

export interface MarketSyncResult extends MarketSyncStateValue {
  /** 실행을 멈춘 사유 */
  stopReason: StopReason | 'yielded' | null;
}

/** 실행 가능한(run_after 도래) poll.run 작업이 대기 중인지 */
export async function hasPendingPollJob(db: Db, now: Date): Promise<boolean> {
  const res = await db.execute(sql`
    SELECT EXISTS (
      SELECT 1 FROM jobs WHERE queue = 'poll.run' AND status = 'queued' AND run_after <= ${now}
    ) AS pending
  `);
  return (res.rows[0] as { pending?: unknown } | undefined)?.pending === true;
}

/** 상장사·시장 미확인 조건 */
const UNKNOWN_LISTED = sql`c.stock_code IS NOT NULL AND c.corp_cls IS NULL`;
const IS_ACTIVE_MEMBER = sql`EXISTS (
  SELECT 1 FROM workspace_member m WHERE m.corp_code = c.corp_code AND m.effective_to IS NULL
)`;

export interface PhaseBTargets {
  /** 시장 미확인 활성 구성원 (매 실행 앞에 처리, 커서와 무관) */
  members: string[];
  /** 커서 이후(corp_code > cursor) 비구성원, corp_code 순 */
  rest: string[];
  /** 이번 예산 밖에 커서 이후 대상이 더 남았는지 */
  moreRemaining: boolean;
}

/**
 * B 단계 대상: 시장 미확인 상장사.
 * 활성 구성원을 먼저 처리하고, 나머지는 커서(마지막으로 시도한 corp_code) 이후부터 corp_code 순으로 처리한다.
 * 해석되지 않는 회사가 앞쪽에 쌓여도 뒤쪽 회사가 굶지 않도록 하기 위함이다 (끝에 도달하면 다음 주기에 처음부터).
 */
export async function listPhaseBTargets(
  db: Db,
  limit: number,
  cursor: string | null,
): Promise<PhaseBTargets> {
  if (limit <= 0) return { members: [], rest: [], moreRemaining: false };
  const memberRes = await db.execute(sql`
    SELECT c.corp_code FROM corp c
    WHERE ${UNKNOWN_LISTED} AND ${IS_ACTIVE_MEMBER}
    ORDER BY c.corp_code
    LIMIT ${limit}
  `);
  const members = (memberRes.rows as Array<{ corp_code: string }>).map((r) => r.corp_code);
  const budget = limit - members.length;
  if (budget <= 0) return { members, rest: [], moreRemaining: true };
  const after = cursor === null ? sql`` : sql`AND c.corp_code > ${cursor}`;
  // 예산보다 1건 더 읽어 남은 대상이 있는지 판단한다
  const restRes = await db.execute(sql`
    SELECT c.corp_code FROM corp c
    WHERE ${UNKNOWN_LISTED} AND NOT ${IS_ACTIVE_MEMBER} ${after}
    ORDER BY c.corp_code
    LIMIT ${budget + 1}
  `);
  const all = (restRes.rows as Array<{ corp_code: string }>).map((r) => r.corp_code);
  return { members, rest: all.slice(0, budget), moreRemaining: all.length > budget };
}

/** 커서 없이 본 B 단계 처리 순서 (활성 구성원 먼저, 이후 corp_code 순). 첫 주기의 순서와 같다 */
export async function listUnknownListedCorps(db: Db, limit: number): Promise<string[]> {
  const t = await listPhaseBTargets(db, limit, null);
  return [...t.members, ...t.rest];
}

/** 중단 사유 → 실행 상태 */
function statusForStop(reason: StopReason | 'yielded'): MarketSyncStatus {
  switch (reason) {
    case 'rate_limited':
    case 'config_error':
    case 'maintenance':
      return 'halted';
    case 'aborted':
      return 'failed';
    case 'soft_cap':
    case 'yielded':
    default:
      return 'partial';
  }
}

/** 중단 사유 → 기록용 오류 코드 */
function errorForStop(reason: StopReason | 'yielded'): MarketSyncErrorCode {
  return reason === 'yielded' ? 'yielded_to_poll' : reason;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export async function runMarketSync(
  deps: MarketSyncDeps,
  config: MarketSyncConfig,
): Promise<MarketSyncResult> {
  const { db, clock, logger } = deps;
  const windows = config.windowDays ?? MARKET_SYNC_WINDOW_DAYS;
  const yieldEvery = Math.max(1, config.yieldCheckEvery ?? MARKET_SYNC_YIELD_CHECK_EVERY);
  const intervalDays = config.intervalDays ?? DEFAULT_MARKET_SYNC_INTERVAL_DAYS;
  const shouldYield = deps.shouldYield ?? (() => hasPendingPollJob(db, clock.now()));

  const startedAt = clock.now();
  const prev = await readMarketSyncState(db);
  const state: MarketSyncStateValue = {
    status: 'running',
    startedAt: startedAt.toISOString(),
    finishedAt: null,
    updatedCount: 0,
    remainingUnknown: null,
    error: null,
    lastSuccessAt: prev?.lastSuccessAt ?? null,
    phaseAPages: 0,
    phaseAUpdated: 0,
    phaseBCalls: 0,
    phaseBUpdated: 0,
    phaseACompletedAt: prev?.phaseACompletedAt ?? null,
    phaseBCursor: prev?.phaseBCursor ?? null,
  };
  await writeMarketSyncState(db, state, startedAt);

  let stop: StopReason | 'yielded' | null = null;
  let error: MarketSyncErrorCode | null = null;
  let failed = false;

  try {
    // ---------------- A 단계: 시장 전체 list.json ----------------
    // 직전 실행이 미완료(재시도)이고 A 단계를 주기 안에 끝냈다면 다시 하지 않는다
    const phaseADoneAt = state.phaseACompletedAt ? Date.parse(state.phaseACompletedAt) : null;
    const skipPhaseA =
      prev !== null &&
      prev.status !== 'success' &&
      phaseADoneAt !== null &&
      startedAt.getTime() - phaseADoneAt < intervalDays * DAY_MS;
    if (skipPhaseA) {
      logger.info('market_sync.phase_a_skipped', { phaseACompletedAt: state.phaseACompletedAt });
    } else {
      let items: DartListItem[] = [];
      const today = toKstDate(startedAt);
      for (let w = 0; w < windows.length; w++) {
        const days = windows[w]!;
        try {
          const res = await fetchAllListPages({
            client: deps.client,
            bgnDe: toCompactDate(addKstDays(today, -days)),
            endDe: toCompactDate(today),
            pageCount: config.pageCount,
            pblntfTy: 'A',
            purpose: 'market_sync',
            signal: deps.signal,
          });
          items = res.items;
          state.phaseAPages! += res.pages;
          state.phaseACompletedAt = clock.now().toISOString();
          break;
        } catch (err) {
          if (!(err instanceof PartialListError)) throw err;
          items = err.partial.items;
          state.phaseAPages! += err.partial.pages;
          const cause = err.cause;
          const firstPageRejected =
            err.partial.pages === 0 &&
            cause instanceof DartApiStatusError &&
            cause.dartStatus === '100' &&
            w < windows.length - 1;
          if (firstPageRejected) {
            logger.warn('market_sync.window_rejected', { days, nextDays: windows[w + 1] });
            continue;
          }
          const reason = stopReasonOf(cause);
          if (reason) {
            stop = reason;
            error = errorForStop(reason);
          } else {
            // A 단계 실패는 치명적이지 않다 — 받은 항목은 반영하고 B 단계로 넘어간다
            error = 'phase_a_failed';
            logger.warn('market_sync.phase_a_failed', {
              errorClass: errorInfoOf(cause).errorClass,
            });
          }
          break;
        }
      }
      state.phaseAUpdated = await updateCorpCls(db, latestCorpClsByCorp(items));
      logger.info('market_sync.phase_a_done', {
        pages: state.phaseAPages,
        items: items.length,
        updated: state.phaseAUpdated,
      });
    }

    // ---------------- B 단계: company.json (미확인 상장사) ----------------
    if (stop === null && config.maxCompanyCalls > 0) {
      const targets = await listPhaseBTargets(
        db,
        config.maxCompanyCalls,
        state.phaseBCursor ?? null,
      );
      const memberSet = new Set(targets.members);
      const list = [...targets.members, ...targets.rest];
      let consecutiveFailures = 0;
      let completed = true;
      for (let i = 0; i < list.length; i++) {
        if (deps.signal?.aborted) {
          stop = 'aborted';
          break;
        }
        if (i > 0 && i % yieldEvery === 0 && (await shouldYield())) {
          stop = 'yielded';
          break;
        }
        const corpCode = list[i]!;
        try {
          state.phaseBCalls!++;
          const info = await deps.client.getCompany(corpCode, {
            purpose: 'market_sync',
            signal: deps.signal,
          });
          consecutiveFailures = 0;
          const cls = normalizeCorpCls(info?.corpCls);
          if (cls) state.phaseBUpdated! += await updateCorpCls(db, new Map([[corpCode, cls]]));
        } catch (err) {
          const reason = stopReasonOf(err);
          if (reason) {
            // 가드 거부(halt·소프트 상한)는 HTTP 시도가 아니므로 호출 수에서 빼고 커서도 옮기지 않는다
            if (!(err instanceof DartApiStatusError)) {
              state.phaseBCalls!--;
              stop = reason;
              break;
            }
            stop = reason;
            if (!memberSet.has(corpCode)) state.phaseBCursor = corpCode;
            break;
          }
          consecutiveFailures++;
          logger.warn('market_sync.company_failed', {
            corpCode,
            errorClass: errorInfoOf(err).errorClass,
          });
          if (consecutiveFailures >= MARKET_SYNC_MAX_CONSECUTIVE_FAILURES) {
            if (!memberSet.has(corpCode)) state.phaseBCursor = corpCode;
            error = 'phase_b_failed';
            failed = true;
            completed = false;
            break;
          }
        }
        if (!memberSet.has(corpCode)) state.phaseBCursor = corpCode;
      }
      if (stop !== null) {
        completed = false;
        error = errorForStop(stop);
      }
      if (completed) {
        if (targets.moreRemaining) {
          // 실행당 호출 한도에 도달했고 커서 이후 대상이 남았다 → 다음 실행이 커서부터 이어서 처리
          error = error ?? 'call_limit_reached';
        } else {
          // 커서 이후 대상을 모두 시도했다 → 이번 주기 끝, 다음 주기는 처음부터
          state.phaseBCursor = null;
        }
      }
    }
  } catch (err) {
    // 예상하지 못한 오류 (DB 등): 실패로 기록하고 다시 던진다
    const now = clock.now();
    await writeMarketSyncState(
      db,
      {
        ...state,
        status: 'failed',
        finishedAt: now.toISOString(),
        updatedCount: (state.phaseAUpdated ?? 0) + (state.phaseBUpdated ?? 0),
        error: 'internal_error',
      },
      now,
    );
    throw err;
  }

  const finishedAt = clock.now();
  const remainingUnknown = await countUnknownListedCorps(db);
  let status: MarketSyncStatus;
  if (failed) status = 'failed';
  else if (stop !== null) status = statusForStop(stop);
  else if (error !== null) status = 'partial';
  else status = 'success';

  const final: MarketSyncStateValue = {
    ...state,
    status,
    finishedAt: finishedAt.toISOString(),
    updatedCount: (state.phaseAUpdated ?? 0) + (state.phaseBUpdated ?? 0),
    remainingUnknown,
    error,
    lastSuccessAt: status === 'success' ? finishedAt.toISOString() : state.lastSuccessAt,
  };
  await writeMarketSyncState(db, final, finishedAt);
  logger[status === 'success' ? 'info' : 'warn']('market_sync.finished', {
    status,
    updatedCount: final.updatedCount,
    remainingUnknown: final.remainingUnknown,
    phaseAPages: final.phaseAPages,
    phaseBCalls: final.phaseBCalls,
    phaseBCursor: final.phaseBCursor ?? undefined,
    error: error ?? undefined,
  });
  return { ...final, stopReason: stop };
}

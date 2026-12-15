// 전체 재무제표 조회(fin.fetch_full)의 대상 항목과 실행 여부 (P3-M3). 순수 함수 — 스케줄러 스윕과 작업이 함께 쓴다.
// - 항목 = (사업연도, 기준). 연도는 주요계정 일괄 적재와 같은 창 L … L − (years − 1) (FIN_BULK_YEARS, plan.ts),
//   보고서는 사업보고서(11011)만, 기준은 항상 CFS·OFS 둘 다 (U4). 회사 1곳당 최대 10개 항목 = HTTP 시도 10회.
// - 순서: 최신 연도 먼저, 같은 연도는 CFS 다음 OFS.
// - 자동(scheduled) 실행 대상:
//   · 행이 없는 항목 (첫 조회)
//   · 연속 실패가 있는 항목: 마지막 시도 후 재시도 간격(finFullRetryCooldownMs)이 지났을 때만 (갱신 주기보다 우선)
//   · 갱신 대상 연도 {L, L − 1} 의 항목: 마지막 성공(ok/no_data) 후 refreshDays 가 지났을 때 (정정·늦은 제출 반영)
//   그 밖의 연도는 한 번 성공하면 다시 받지 않는다 (정정은 최근 2개 연도에 들어온다, ADR-089·091).
// - 수동(manual) 실행: 모든 항목. 단 requestedAt(관리자 요청 시각) 이후에 이미 시도한 항목은 뺀다
//   (정기 폴링에 양보한 뒤 같은 작업이 다시 실행돼도 수동 요청 1건당 항목별 호출은 1회).

import { FIN_FULL_REPRT_CODE } from '../../lib/fin-full';
import type { FinFsDiv } from '../../db/schema/financials';
import type { DartReprtCode } from '../opendart/types';
import { isFinRefreshYear, latestFiscalYear } from './plan';

const MIN = 60_000;
const DAY_MS = 24 * 60 * MIN;

/** 조회하는 보고서 (사업보고서만) */
export const FIN_FULL_REPRT: DartReprtCode = FIN_FULL_REPRT_CODE;
/** 항목 순서상 기준 (연결 먼저) */
export const FIN_FULL_FS_DIVS: readonly FinFsDiv[] = ['CFS', 'OFS'];

/**
 * 연속 실패 수에 따른 재시도 간격: 1회 15분, 2회 1시간, 3회 6시간, 4회 이상 24시간.
 * 영구 오류(예: 매번 HTML 오류 페이지)가 있는 항목이 하루 1회 넘게 호출을 쓰지 않도록 한다
 */
export function finFullRetryCooldownMs(consecutiveFailures: number): number {
  if (consecutiveFailures <= 1) return 15 * MIN;
  if (consecutiveFailures === 2) return 60 * MIN;
  if (consecutiveFailures === 3) return 6 * 60 * MIN;
  return 24 * 60 * MIN;
}

export interface FullItemKey {
  bsnsYear: number;
  fsDiv: FinFsDiv;
}

/** 계획에 필요한 fin_full_statement 행 필드 */
export interface FullItemStateLike {
  bsnsYear: number;
  fsDiv: string;
  fetchedAt: Date | null;
  attemptedAt: Date;
  consecutiveFailures: number;
}

export type FullPlanKind = 'initial' | 'retry' | 'refresh' | 'manual';

export interface PlannedFullItem extends FullItemKey {
  kind: FullPlanKind;
}

export interface FullPlanConfig {
  /** 대상 회계연도 수 (FIN_BULK_YEARS) */
  years: number;
  /** 갱신 주기 (FIN_BULK_REFRESH_DAYS) */
  refreshDays: number;
}

export interface FullPlanOptions {
  reason: 'scheduled' | 'manual';
  /** 수동 요청 시각. 이 시각 이후에 시도한 항목은 수동 실행에서 뺀다 */
  requestedAt?: Date;
}

/** 대상 항목 (최신 연도 먼저, CFS 다음 OFS) */
export function targetFullItems(now: Date, years: number): FullItemKey[] {
  const latest = latestFiscalYear(now);
  const out: FullItemKey[] = [];
  for (let i = 0; i < Math.max(0, years); i++) {
    for (const fsDiv of FIN_FULL_FS_DIVS) out.push({ bsnsYear: latest - i, fsDiv });
  }
  return out;
}

/** 지금 조회할 항목 (규칙은 파일 머리 주석). 비어 있으면 할 일이 없다 */
export function planFullItems(
  states: readonly FullItemStateLike[],
  now: Date,
  config: FullPlanConfig,
  options: FullPlanOptions,
): PlannedFullItem[] {
  const byKey = new Map<string, FullItemStateLike>();
  for (const s of states) byKey.set(`${s.bsnsYear}|${s.fsDiv.trim()}`, s);
  const nowMs = now.getTime();
  const requestedMs = options.requestedAt?.getTime() ?? null;
  const out: PlannedFullItem[] = [];
  for (const item of targetFullItems(now, config.years)) {
    const state = byKey.get(`${item.bsnsYear}|${item.fsDiv}`);
    if (options.reason === 'manual') {
      if (state && requestedMs !== null && state.attemptedAt.getTime() >= requestedMs) continue;
      out.push({ ...item, kind: 'manual' });
      continue;
    }
    if (!state) {
      out.push({ ...item, kind: 'initial' });
      continue;
    }
    if (state.consecutiveFailures > 0) {
      if (
        nowMs - state.attemptedAt.getTime() >=
        finFullRetryCooldownMs(state.consecutiveFailures)
      ) {
        out.push({ ...item, kind: 'retry' });
      }
      continue;
    }
    if (!isFinRefreshYear(item.bsnsYear, now)) continue;
    const fetchedMs = state.fetchedAt?.getTime() ?? null;
    if (fetchedMs === null || nowMs - fetchedMs >= config.refreshDays * DAY_MS) {
      out.push({ ...item, kind: 'refresh' });
    }
  }
  return out;
}

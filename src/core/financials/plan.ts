// 재무 주요계정 일괄 적재의 대상 기간과 실행 순서 (P3-M1, D-d). 순수 함수 — 스케줄러와 작업이 함께 쓴다.
// - 최신 대상 회계연도 L = KST 연도 − 1 (12월 결산 사업보고서는 다음 해 3월 말까지 제출된다).
// - 대상 기간: (L − i, '11011'), i = 0 … years − 1 (기본 5개). 당해 연도(Y)는 넣지 않는다 (P3-23 첫 적재 상한).
// - 갱신 대상: {L, L − 1} (D6 "당해·직전"). 정정 공시를 반영한다.
// - 순서: 재개(완료되지 않은 기간) → 첫 적재(행 없음, 최신 연도 먼저) → 갱신(완료 후 refreshDays 경과)
//   → 실패 재실행(갱신 대상이 아닌 연도 중 실패 배치가 남은 완료 기간, 완료 후 refreshDays 경과).
//   실패 배치가 남은 기간은 대상 창의 모든 연도에서 다음 주간 갱신 때 다시 실행된다 (갱신 대상 연도는 갱신으로).
//   수동 실행(force)은 갱신 대상과 실패 재실행 대상을 경과 일수와 무관하게 넣는다.
//   단 requestedAt(수동 요청 시각)이 있으면 그 시각 이후에 완료된 기간에는 force 를 적용하지 않는다
//   (양보 후 같은 작업이 다시 실행될 때 이미 갱신한 기간을 다시 받지 않도록, 수동 요청 1건 = 갱신 1회).
//   스케줄러는 재개에 재시도 간격(FIN_BULK_RETRY_MS)을 적용한다. 작업 자체는 간격 없이 이어서 처리한다.

import { toKstDate } from '../shared/kst';
import type { FinLoadStatus } from '../../lib/fin-bulk';
import type { DartReprtCode } from '../opendart/types';

/** 적재하는 보고서 코드 (P3-M1 은 사업보고서만, D1) */
export const FIN_BULK_REPRT_CODES: readonly DartReprtCode[] = ['11011'];
/** 스케줄러가 완료되지 않은 기간을 다시 실행하기 전 최소 간격 */
export const FIN_BULK_RETRY_MS = 30 * 60 * 1000;
/** 한 번에 조회하는 회사 수 (OpenDART 상한 100) */
export const FIN_BULK_BATCH_SIZE = 100;
/** HTML-200 분할 재시도의 최소 크기. 이 크기 이하에서 실패하면 더 나누지 않고 실패로 기록한다 (100 → 50 → 25) */
export const FIN_BULK_MIN_SPLIT = 25;
/** 몇 배치마다 대기 중인 정기 폴링이 있는지 확인할지 */
export const FIN_BULK_YIELD_EVERY = 5;
/** fin_load_period.failures 에 남기는 최근 실패 수 */
export const FIN_FAILURES_KEEP = 50;
/** 갱신 대상 연도 수 (L, L − 1) */
export const FIN_BULK_REFRESH_YEARS = 2;
/** FIN_BULK_YEARS 기본값 */
export const DEFAULT_FIN_BULK_YEARS = 5;
/** FIN_BULK_REFRESH_DAYS 기본값 */
export const DEFAULT_FIN_BULK_REFRESH_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface FinPeriodKey {
  bsnsYear: number;
  reprtCode: DartReprtCode;
}

/** 계획에 필요한 fin_load_period 행 필드 */
export interface FinPeriodStateLike {
  bsnsYear: number;
  reprtCode: string;
  status: FinLoadStatus;
  lastAttemptAt: Date;
  lastCompletedAt: Date | null;
  /** 마지막 패스의 실패 배치 수 (없으면 0 으로 본다) */
  batchesFailed?: number;
}

export type FinPlanKind = 'resume' | 'initial' | 'refresh' | 'retry';

export interface PlannedFinPeriod extends FinPeriodKey {
  kind: FinPlanKind;
}

export interface FinPlanConfig {
  /** 대상 회계연도 수 (FIN_BULK_YEARS) */
  years: number;
  /** 갱신 주기 (FIN_BULK_REFRESH_DAYS) */
  refreshDays: number;
}

export interface FinPlanOptions {
  /** 수동 실행: 갱신 대상·실패 재실행 대상을 경과 일수와 무관하게 넣는다 */
  force?: boolean;
  /** 수동 요청 시각. 있으면 force 는 이 시각 전에 완료된(또는 완료 기록이 없는) 기간에만 적용한다 */
  requestedAt?: Date;
  /** 스케줄러용: 마지막 시도 후 FIN_BULK_RETRY_MS 가 지난 미완료 기간만 재개 대상으로 본다 */
  applyRetryGap?: boolean;
}

/** 최신 대상 회계연도 L = KST 연도 − 1 */
export function latestFiscalYear(now: Date): number {
  return Number(toKstDate(now).slice(0, 4)) - 1;
}

/** 대상 기간 (최신 연도 먼저) */
export function targetFinPeriods(now: Date, years: number): FinPeriodKey[] {
  const latest = latestFiscalYear(now);
  const out: FinPeriodKey[] = [];
  for (let i = 0; i < Math.max(0, years); i++) {
    for (const reprtCode of FIN_BULK_REPRT_CODES) out.push({ bsnsYear: latest - i, reprtCode });
  }
  return out;
}

/** 갱신 대상 회계연도인지 ({L, L − 1}) */
export function isFinRefreshYear(bsnsYear: number, now: Date): boolean {
  const latest = latestFiscalYear(now);
  return bsnsYear <= latest && bsnsYear > latest - FIN_BULK_REFRESH_YEARS;
}

/** 지금 실행할 기간 목록 (순서는 파일 머리 주석). 비어 있으면 할 일이 없다 */
export function planFinPeriods(
  rows: readonly FinPeriodStateLike[],
  now: Date,
  config: FinPlanConfig,
  options: FinPlanOptions = {},
): PlannedFinPeriod[] {
  const byKey = new Map<string, FinPeriodStateLike>();
  for (const r of rows) byKey.set(`${r.bsnsYear}|${r.reprtCode}`, r);
  const resume: PlannedFinPeriod[] = [];
  const initial: PlannedFinPeriod[] = [];
  const refresh: PlannedFinPeriod[] = [];
  const retry: PlannedFinPeriod[] = [];
  const nowMs = now.getTime();
  const requestedMs = options.requestedAt?.getTime() ?? null;
  for (const p of targetFinPeriods(now, config.years)) {
    const row = byKey.get(`${p.bsnsYear}|${p.reprtCode}`);
    if (!row) {
      initial.push({ ...p, kind: 'initial' });
      continue;
    }
    if (row.status !== 'completed') {
      if (!options.applyRetryGap || nowMs - row.lastAttemptAt.getTime() >= FIN_BULK_RETRY_MS) {
        resume.push({ ...p, kind: 'resume' });
      }
      continue;
    }
    const completedMs = row.lastCompletedAt?.getTime() ?? null;
    // 수동 요청 이후에 이미 완료한 기간은 force 대상이 아니다
    const forced =
      options.force === true &&
      (requestedMs === null || completedMs === null || completedMs < requestedMs);
    const elapsed = completedMs === null || nowMs - completedMs >= config.refreshDays * DAY_MS;
    if (isFinRefreshYear(p.bsnsYear, now)) {
      if (forced || elapsed) refresh.push({ ...p, kind: 'refresh' });
      continue;
    }
    // 갱신 대상이 아닌 연도: 실패 배치가 남아 있을 때만 다시 실행한다 (패스 전체를 다시 요청, 저장은 멱등)
    if ((row.batchesFailed ?? 0) > 0 && (forced || elapsed)) {
      retry.push({ ...p, kind: 'retry' });
    }
  }
  return [...resume, ...initial, ...refresh, ...retry];
}

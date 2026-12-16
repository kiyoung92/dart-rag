// 지분 갱신(ownership.refresh)의 대상 항목과 실행 여부 (P4-2·P4-26). 순수 함수 — 스케줄러 스윕과 작업이 함께 쓴다.
// 항목 = OpenDART 호출 대상 1개. L = latestFiscalYear(now) (KST 연도 − 1), 보고서는 사업보고서(11011)만.
//   - majorstock: 대량보유 상황보고 (1회)
//   - d001_list: 이전 5% 보고 목록 (list.json D001, 페이지 수만큼 호출하지만 항목은 1개)
//   - hyslr: 최대주주 현황, 연도 {L, L−2, L−4} (기초·기말 수치를 함께 담으므로 한 해 걸러 조회, ADR-117)
//   - hyslr_chg: 최대주주 변동현황, 연도 L … L−4
//   - stock_tot: 주식의 총수, 연도 L … L−4
// 순서: majorstock → d001_list → 연도별(최신 먼저) hyslr·hyslr_chg·stock_tot. 회사 1곳당 최대 15개 항목.
// 자동(scheduled) 실행 대상:
//   - 상태 행이 없는 항목 (initial)
//   - 연속 실패가 있는 항목: 마지막 시도 후 재시도 간격(15분 → 1시간 → 6시간 → 24시간)이 지났을 때만 (retry, 다른 규칙보다 우선)
//   - majorstock: 마지막 성공 후 refreshDays 가 지났을 때 (refresh)
//   - majorstock: 관련 대량보유 공시(large_holding)가 새로 들어왔을 때 (event)
//   - 연도 L 의 기간 단위 항목: 관련 사업보고서(periodic_report, 사업보고서%)가 새로 들어왔을 때 (event)
//   - 연도 L 의 기간 단위 항목 중 상태가 no_data 인 것: 마지막 조회 후 refreshDays 가 지났을 때 (refresh).
//     공시 직후 DS002 가 아직 비어 있어 이벤트 조회가 no_data 로 끝나면 같은 공시로는 다시 트리거되지 않으므로 느리게 다시 확인한다
//   그 밖(다른 연도의 기간 단위 항목, d001_list)은 한 번 성공하면 수동 요청이나 재시도 때만 다시 받는다.
// 이벤트 규칙(D7-B): 공시가 항목에 해당하려면 first_seen_at > 항목의 fetched_at 이고
//   rcept_dt >= KST(fetched_at) − 1일 이어야 한다. 첫 조회 뒤에 끝난 90일 백필이 옛 공시로 헛조회를 일으키지 않게 하는 날짜 조건이다.
//   조회 후에는 fetched_at 이 공시의 first_seen_at 보다 늦어지므로 새 공시 1건이 등록을 1번만 일으킨다 (P4-26).
// 수동(manual) 실행: 모든 대상 항목. 단 requestedAt 이후에 이미 시도한 항목은 뺀다 (양보 후 재실행 시 중복 호출 방지).
// 연도가 바뀌면 새 L 항목이 initial 로 나타난다. 창 밖 연도의 저장 행은 그대로 둔다.

import { OWNERSHIP_YEARS, type OwnCorpSource, type OwnPeriodSource } from '../../lib/ownership';
import { finFullRetryCooldownMs } from '../financials/full-plan';
import { latestFiscalYear } from '../financials/plan';
import { addKstDays, toKstDate } from '../shared/kst';

const DAY_MS = 24 * 60 * 60 * 1000;

/** 연속 실패 수에 따른 재시도 간격 (전체 재무제표와 같은 단계: 15분, 1시간, 6시간, 24시간) */
export const ownershipRetryCooldownMs = finFullRetryCooldownMs;

export type OwnershipItemKey =
  { source: OwnCorpSource; bsnsYear: null } | { source: OwnPeriodSource; bsnsYear: number };

export type OwnershipPlanKind = 'initial' | 'retry' | 'refresh' | 'event' | 'manual';

export type PlannedOwnershipItem = OwnershipItemKey & { kind: OwnershipPlanKind };

/** 계획에 필요한 상태 필드 (own_source_state 또는 own_period_report 행) */
export interface OwnershipItemStateLike {
  source: string;
  /** 회사 단위 출처는 null */
  bsnsYear: number | null;
  fetchedAt: Date | null;
  attemptedAt: Date;
  consecutiveFailures: number;
  /** 저장된 상태 (ok·no_data·failed). 없으면 no_data 재확인 규칙을 적용하지 않는다 */
  status?: string;
}

/** 이벤트 트리거 후보 공시 (filing 행) */
export interface OwnershipTrigger {
  category: 'large_holding' | 'periodic_report';
  /** 'YYYY-MM-DD' (KST) */
  rceptDt: string;
  firstSeenAt: Date;
}

export interface OwnershipPlanConfig {
  /** 대상 사업연도 수 (기본 OWNERSHIP_YEARS) */
  years?: number;
  /** majorstock 자동 갱신 주기 (OWNERSHIP_REFRESH_DAYS) */
  refreshDays: number;
}

export interface OwnershipPlanOptions {
  reason: 'scheduled' | 'manual';
  requestedAt?: Date;
}

export function ownershipItemKey(item: { source: string; bsnsYear: number | null }): string {
  return item.bsnsYear === null ? item.source : `${item.source}|${item.bsnsYear}`;
}

/** hyslr 를 조회하는 연도인지 (L, L−2, L−4 …) */
export function isHolderYear(bsnsYear: number, latest: number): boolean {
  return (latest - bsnsYear) % 2 === 0;
}

/** 대상 항목 (규칙과 순서는 파일 머리 주석) */
export function targetOwnershipItems(now: Date, years = OWNERSHIP_YEARS): OwnershipItemKey[] {
  const latest = latestFiscalYear(now);
  const out: OwnershipItemKey[] = [
    { source: 'majorstock', bsnsYear: null },
    { source: 'd001_list', bsnsYear: null },
  ];
  for (let i = 0; i < Math.max(0, years); i++) {
    const y = latest - i;
    if (isHolderYear(y, latest)) out.push({ source: 'hyslr', bsnsYear: y });
    out.push({ source: 'hyslr_chg', bsnsYear: y });
    out.push({ source: 'stock_tot', bsnsYear: y });
  }
  return out;
}

/** 공시가 이 항목의 이벤트 트리거인지 (D7-B 규칙, 파일 머리 주석) */
function triggered(
  state: OwnershipItemStateLike,
  triggers: readonly OwnershipTrigger[],
  category: OwnershipTrigger['category'],
): boolean {
  if (state.fetchedAt === null) return false;
  const fetchedMs = state.fetchedAt.getTime();
  const minDt = addKstDays(toKstDate(state.fetchedAt), -1);
  return triggers.some(
    (t) => t.category === category && t.firstSeenAt.getTime() > fetchedMs && t.rceptDt >= minDt,
  );
}

/** 지금 조회할 항목 (규칙은 파일 머리 주석). 비어 있으면 할 일이 없다 */
export function planOwnershipItems(
  states: readonly OwnershipItemStateLike[],
  triggers: readonly OwnershipTrigger[],
  now: Date,
  config: OwnershipPlanConfig,
  options: OwnershipPlanOptions,
): PlannedOwnershipItem[] {
  const byKey = new Map<string, OwnershipItemStateLike>();
  for (const s of states) byKey.set(ownershipItemKey(s), s);
  const nowMs = now.getTime();
  const requestedMs = options.requestedAt?.getTime() ?? null;
  const latest = latestFiscalYear(now);
  const out: PlannedOwnershipItem[] = [];
  for (const item of targetOwnershipItems(now, config.years ?? OWNERSHIP_YEARS)) {
    const state = byKey.get(ownershipItemKey(item));
    if (options.reason === 'manual') {
      if (state && requestedMs !== null && state.attemptedAt.getTime() >= requestedMs) continue;
      out.push({ ...item, kind: 'manual' });
      continue;
    }
    if (!state || state.fetchedAt === null) {
      // 성공한 적이 없는 항목: 실패 기록이 있으면 재시도 간격을 따른다
      if (state && state.consecutiveFailures > 0) {
        if (
          nowMs - state.attemptedAt.getTime() >=
          ownershipRetryCooldownMs(state.consecutiveFailures)
        ) {
          out.push({ ...item, kind: 'retry' });
        }
        continue;
      }
      out.push({ ...item, kind: 'initial' });
      continue;
    }
    if (state.consecutiveFailures > 0) {
      if (
        nowMs - state.attemptedAt.getTime() >=
        ownershipRetryCooldownMs(state.consecutiveFailures)
      ) {
        out.push({ ...item, kind: 'retry' });
      }
      continue;
    }
    if (item.source === 'majorstock') {
      if (nowMs - state.fetchedAt.getTime() >= config.refreshDays * DAY_MS) {
        out.push({ ...item, kind: 'refresh' });
      } else if (triggered(state, triggers, 'large_holding')) {
        out.push({ ...item, kind: 'event' });
      }
      continue;
    }
    if (item.bsnsYear === latest) {
      if (triggered(state, triggers, 'periodic_report')) {
        out.push({ ...item, kind: 'event' });
      } else if (
        state.status === 'no_data' &&
        nowMs - state.fetchedAt.getTime() >= config.refreshDays * DAY_MS
      ) {
        out.push({ ...item, kind: 'refresh' });
      }
    }
  }
  return out;
}

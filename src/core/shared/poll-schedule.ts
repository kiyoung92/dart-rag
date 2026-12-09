// 폴링 스케줄의 순수 계산 (KST, DB·외부 호출 없음 — 웹과 워커가 함께 쓴다).
// - 피크: POLL_PEAK_DAYS 요일의 POLL_PEAK_START ≤ 시각 < POLL_PEAK_END 이면 POLL_PEAK_INTERVAL_MIN 간격
// - 그 외: POLL_OFFPEAK_INTERVAL_MIN 간격
// - poll_stale 배너 임계값 (M6, ADR-048)
// 슬롯 계산·정기 폴링 실행 여부(DB)는 src/core/ingestion/schedule.ts 에 있고, 이 파일의 함수를 다시 내보낸다.

import { kstParts } from './kst';

export interface PollScheduleConfig {
  /** ISO 요일 (1=월 … 7=일) */
  peakDays: readonly number[];
  /** 자정 이후 분 (KST) */
  peakStartMin: number;
  peakEndMin: number;
  peakIntervalMin: number;
  offpeakIntervalMin: number;
}

/** 해당 시각이 피크 시간대인지 */
export function isPeakAt(now: Date, cfg: PollScheduleConfig): boolean {
  const p = kstParts(now);
  const minute = p.hour * 60 + p.minute;
  return (
    cfg.peakDays.includes(p.isoWeekday) && minute >= cfg.peakStartMin && minute < cfg.peakEndMin
  );
}

/** 해당 시각의 폴링 간격(분) */
export function pollIntervalMinAt(now: Date, cfg: PollScheduleConfig): number {
  return Math.max(1, isPeakAt(now, cfg) ? cfg.peakIntervalMin : cfg.offpeakIntervalMin);
}

/** 공통 env(CommonEnv 의 POLL_* 값)로 폴링 스케줄 설정을 만든다 (웹 배너 계산과 워커가 같은 값을 쓴다) */
export function pollScheduleConfigFromCommonEnv(env: {
  POLL_PEAK_DAYS: readonly number[];
  POLL_PEAK_START: number;
  POLL_PEAK_END: number;
  POLL_PEAK_INTERVAL_MIN: number;
  POLL_OFFPEAK_INTERVAL_MIN: number;
}): PollScheduleConfig {
  return {
    peakDays: env.POLL_PEAK_DAYS,
    peakStartMin: env.POLL_PEAK_START,
    peakEndMin: env.POLL_PEAK_END,
    peakIntervalMin: env.POLL_PEAK_INTERVAL_MIN,
    offpeakIntervalMin: env.POLL_OFFPEAK_INTERVAL_MIN,
  };
}

/** poll_stale 판정 여유 시간(분): 임계값 = 2 × 간격 + 이 값 */
export const POLL_STALE_GRACE_MIN = 10;

/**
 * poll_stale 배너 임계값(ms) = (2 × max(now 의 간격, reference 의 간격) + 10)분 (M6, ADR-048).
 * 두 시각의 간격 중 큰 값을 써서 비피크→피크 경계 직후의 거짓 경보를 막는다
 * (예: 08:00 비피크 60분 간격에서 마지막 성공, 09:01 피크 10분 간격 → 30분이 아니라 130분).
 */
export function pollStaleThresholdMs(now: Date, reference: Date, cfg: PollScheduleConfig): number {
  const interval = Math.max(pollIntervalMinAt(now, cfg), pollIntervalMinAt(reference, cfg));
  return (2 * interval + POLL_STALE_GRACE_MIN) * 60_000;
}

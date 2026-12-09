// 폴링 스케줄 (KST).
// - 피크: POLL_PEAK_DAYS 요일의 POLL_PEAK_START ≤ 시각 < POLL_PEAK_END 이면 POLL_PEAK_INTERVAL_MIN 간격
// - 그 외: POLL_OFFPEAK_INTERVAL_MIN 간격
// - 슬롯 시작 = KST 자정 + floor(자정 이후 분 / 간격) × 간격. 슬롯마다 정기 폴링 1회 (poll_run.slot_start 로 기록)
// 알림 지연은 최대 "간격 + 스케줄러 tick(30초) + 실행 시간" 이다 (AC8: 간격 + 5분 이내).
// 한국 공휴일은 평일로 취급한다 (호출이 조금 늘 뿐 정확성 영향 없음).

import { and, eq, gte } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client';
import { pollRun } from '../../db/schema/filings';
import { kstDateTimeToUtc, kstParts, toKstDate } from '../shared/kst';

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

/** now 가 속한 폴링 슬롯의 시작 시각 (UTC Date) */
export function pollSlotStart(now: Date, cfg: PollScheduleConfig): Date {
  const p = kstParts(now);
  const minute = p.hour * 60 + p.minute;
  const interval = pollIntervalMinAt(now, cfg);
  const slotMinute = Math.floor(minute / interval) * interval;
  return kstDateTimeToUtc(toKstDate(now), Math.floor(slotMinute / 60), slotMinute % 60);
}

/** 현재 슬롯의 정기 폴링이 아직 실행되지 않았으면 슬롯 시작 시각을, 이미 실행되었으면 null 을 돌려준다 */
export async function duePollSlot(
  db: DbOrTx,
  now: Date,
  cfg: PollScheduleConfig,
): Promise<Date | null> {
  const slot = pollSlotStart(now, cfg);
  const [row] = await db
    .select({ id: pollRun.id })
    .from(pollRun)
    // 슬롯 실행은 항상 슬롯 시작 이후에 시작하므로 started_at 조건으로 poll_run_started_idx 를 탄다
    .where(
      and(
        gte(pollRun.startedAt, slot),
        eq(pollRun.kind, 'scheduled'),
        gte(pollRun.slotStart, slot),
      ),
    )
    .limit(1);
  return row ? null : slot;
}

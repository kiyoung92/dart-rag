// AC8 (단위): 폴링 스케줄 — 슬롯 계산, 피크/비피크 간격, 알림 지연 상한
import { describe, expect, it } from 'vitest';
import {
  isPeakAt,
  pollIntervalMinAt,
  pollSlotStart,
  type PollScheduleConfig,
} from '@/core/ingestion/schedule';

const cfg: PollScheduleConfig = {
  peakDays: [1, 2, 3, 4, 5],
  peakStartMin: 7 * 60,
  peakEndMin: 20 * 60,
  peakIntervalMin: 10,
  offpeakIntervalMin: 60,
};
// 2026-03-02 는 월요일. KST = UTC+9
const kst = (iso: string) => new Date(`${iso}+09:00`);

describe('피크/비피크 판정', () => {
  it('평일 07:00 ≤ 시각 < 20:00 은 피크 (경계 포함/제외)', () => {
    expect(isPeakAt(kst('2026-03-02T06:59:59'), cfg)).toBe(false);
    expect(isPeakAt(kst('2026-03-02T07:00:00'), cfg)).toBe(true);
    expect(isPeakAt(kst('2026-03-02T19:59:59'), cfg)).toBe(true);
    expect(isPeakAt(kst('2026-03-02T20:00:00'), cfg)).toBe(false);
  });

  it('주말은 시간대와 무관하게 비피크', () => {
    expect(isPeakAt(kst('2026-03-07T10:00:00'), cfg)).toBe(false); // 토
    expect(isPeakAt(kst('2026-03-08T10:00:00'), cfg)).toBe(false); // 일
    expect(isPeakAt(kst('2026-03-06T10:00:00'), cfg)).toBe(true); // 금
  });

  it('KST 날짜 기준이다 (UTC 일요일 22:00 = KST 월요일 07:00)', () => {
    expect(isPeakAt(new Date('2026-03-01T22:00:00Z'), cfg)).toBe(true);
    expect(isPeakAt(new Date('2026-03-01T21:59:00Z'), cfg)).toBe(false);
  });

  it('간격: 피크 10분 / 비피크 60분, 최소 1분', () => {
    expect(pollIntervalMinAt(kst('2026-03-02T10:00:00'), cfg)).toBe(10);
    expect(pollIntervalMinAt(kst('2026-03-02T21:00:00'), cfg)).toBe(60);
    expect(pollIntervalMinAt(kst('2026-03-02T10:00:00'), { ...cfg, peakIntervalMin: 0 })).toBe(1);
  });
});

describe('슬롯 시작 시각', () => {
  it('피크: 10분 단위 슬롯', () => {
    expect(pollSlotStart(kst('2026-03-02T10:07:30'), cfg)).toEqual(kst('2026-03-02T10:00:00'));
    expect(pollSlotStart(kst('2026-03-02T10:10:00'), cfg)).toEqual(kst('2026-03-02T10:10:00'));
    expect(pollSlotStart(kst('2026-03-02T10:59:59'), cfg)).toEqual(kst('2026-03-02T10:50:00'));
  });

  it('비피크: 정시 슬롯 (주말/야간)', () => {
    expect(pollSlotStart(kst('2026-03-07T10:45:00'), cfg)).toEqual(kst('2026-03-07T10:00:00'));
    expect(pollSlotStart(kst('2026-03-02T06:59:00'), cfg)).toEqual(kst('2026-03-02T06:00:00'));
    expect(pollSlotStart(kst('2026-03-02T23:59:00'), cfg)).toEqual(kst('2026-03-02T23:00:00'));
  });

  it('같은 슬롯 안의 모든 시각은 같은 슬롯을 돌려준다 (슬롯당 1회 실행의 근거)', () => {
    const slot = pollSlotStart(kst('2026-03-02T10:00:00'), cfg);
    for (let s = 0; s < 600; s += 30) {
      const t = new Date(slot.getTime() + s * 1000);
      expect(pollSlotStart(t, cfg)).toEqual(slot);
    }
  });

  it('AC8: 임의 시각의 슬롯은 now 이하이고 간격 안쪽이다 (슬롯 경계에서 최대 한 간격 뒤에 다음 폴링)', () => {
    // 월요일 00:00 KST 부터 2일(월~화)을 1분 단위로 검사
    const start = kst('2026-03-02T00:00:00').getTime();
    for (let m = 0; m < 2 * 24 * 60; m++) {
      const now = new Date(start + m * 60_000);
      const slot = pollSlotStart(now, cfg);
      const interval = pollIntervalMinAt(now, cfg);
      const sinceSlotMin = (now.getTime() - slot.getTime()) / 60_000;
      expect(sinceSlotMin).toBeGreaterThanOrEqual(0);
      expect(sinceSlotMin).toBeLessThan(interval);
    }
  });
});

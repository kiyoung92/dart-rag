// AC8 (단위): 폴링 스케줄 — 슬롯 계산, 피크/비피크 간격, 알림 지연 상한
import { describe, expect, it } from 'vitest';
import {
  isPeakAt,
  pollIntervalMinAt,
  pollScheduleConfigFromCommonEnv,
  pollSlotStart,
  pollStaleThresholdMs,
  POLL_STALE_GRACE_MIN,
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

describe('pollStaleThresholdMs (M6-7, ADR-048)', () => {
  const min = (n: number) => n * 60_000;

  it('여유 시간은 10분', () => {
    expect(POLL_STALE_GRACE_MIN).toBe(10);
  });

  it('피크(10분 간격): 2×10+10 = 30분', () => {
    const now = kst('2026-03-02T10:00:00');
    const ref = kst('2026-03-02T09:50:00');
    expect(pollStaleThresholdMs(now, ref, cfg)).toBe(min(30));
  });

  it('비피크(60분 간격): 2×60+10 = 130분', () => {
    const now = kst('2026-03-07T12:00:00'); // 토
    const ref = kst('2026-03-07T10:00:00');
    expect(pollStaleThresholdMs(now, ref, cfg)).toBe(min(130));
  });

  it('now 와 기준 시각의 간격이 다르면 큰 쪽을 쓴다 (비피크→피크 경계 직후 거짓 경보 방지)', () => {
    // 기준 06:30 은 비피크(60분), now 07:01 은 피크(10분) → 130분
    expect(pollStaleThresholdMs(kst('2026-03-02T07:01:00'), kst('2026-03-02T06:30:00'), cfg)).toBe(
      min(130),
    );
    // 반대 방향(피크→비피크): 기준 19:50 피크, now 20:10 비피크 → 130분
    expect(pollStaleThresholdMs(kst('2026-03-02T20:10:00'), kst('2026-03-02T19:50:00'), cfg)).toBe(
      min(130),
    );
  });

  it('간격이 0 이하로 설정돼도 최소 1분 간격으로 계산한다', () => {
    const tiny: PollScheduleConfig = { ...cfg, peakIntervalMin: 0, offpeakIntervalMin: 0 };
    expect(pollStaleThresholdMs(kst('2026-03-02T10:00:00'), kst('2026-03-02T09:00:00'), tiny)).toBe(
      min(2 * 1 + 10),
    );
  });
});

describe('pollScheduleConfigFromCommonEnv', () => {
  it('공통 env 의 POLL_* 값을 스케줄 설정으로 옮긴다', () => {
    expect(
      pollScheduleConfigFromCommonEnv({
        POLL_PEAK_DAYS: [1, 2, 3],
        POLL_PEAK_START: 420,
        POLL_PEAK_END: 1200,
        POLL_PEAK_INTERVAL_MIN: 5,
        POLL_OFFPEAK_INTERVAL_MIN: 45,
      }),
    ).toEqual({
      peakDays: [1, 2, 3],
      peakStartMin: 420,
      peakEndMin: 1200,
      peakIntervalMin: 5,
      offpeakIntervalMin: 45,
    });
  });
});

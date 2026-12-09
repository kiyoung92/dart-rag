// M5-7: isYoung — "접수 후 24시간" 기준 (ADR-015). rcept_dt 하루의 끝(다음 날 00:00 KST) + 24시간 미만이면 신규
import { describe, expect, it } from 'vitest';
import { documentFetchMaxAttempts, isYoung } from '@/core/documents/fetch';

const kst = (s: string) => new Date(`${s}+09:00`);

describe('isYoung', () => {
  // rcept_dt 2026-03-02 → 하루의 끝 = 03-03 00:00 KST → +24h = 03-04 00:00 KST
  it('rcept_dt 당일 접수는 신규다', () => {
    expect(isYoung('2026-03-02', kst('2026-03-02T00:00:00'))).toBe(true);
    expect(isYoung('2026-03-02', kst('2026-03-02T23:59:59'))).toBe(true);
  });

  it('다음 날 하루 종일도 신규다 (실제 접수가 rcept_dt 의 마지막 순간이어도 24시간 미만)', () => {
    expect(isYoung('2026-03-02', kst('2026-03-03T12:00:00'))).toBe(true);
    expect(isYoung('2026-03-02', kst('2026-03-03T23:59:59.999'))).toBe(true);
  });

  it('경계: rcept_dt + 2일 00:00 KST 부터는 신규가 아니다', () => {
    expect(isYoung('2026-03-02', kst('2026-03-04T00:00:00'))).toBe(false);
    expect(isYoung('2026-03-02', new Date(kst('2026-03-04T00:00:00').getTime() - 1))).toBe(true);
  });

  it('오래된 공시는 신규가 아니다', () => {
    expect(isYoung('2026-01-01', kst('2026-03-02T00:00:00'))).toBe(false);
  });

  it('월말·연말 경계에서도 날짜 계산이 맞다', () => {
    expect(isYoung('2026-12-31', kst('2027-01-01T23:00:00'))).toBe(true);
    expect(isYoung('2026-12-31', kst('2027-01-02T00:00:00'))).toBe(false);
    expect(isYoung('2026-02-28', kst('2026-03-01T10:00:00'))).toBe(true);
    expect(isYoung('2026-02-28', kst('2026-03-02T00:00:00'))).toBe(false);
  });
});

describe('documentFetchMaxAttempts', () => {
  it('014 일정 길이 + 1 + 3 (기본 일정 5개 → 9)', () => {
    expect(documentFetchMaxAttempts([10, 30, 120, 360, 1440])).toBe(9);
    expect(documentFetchMaxAttempts([])).toBe(4);
    expect(documentFetchMaxAttempts([5])).toBe(5);
  });
});

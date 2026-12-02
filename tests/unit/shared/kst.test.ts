// KST 날짜 계산 경계값 테스트
import { describe, expect, it } from 'vitest';
import {
  addKstDays,
  fromCompactDate,
  isKstDate,
  kstDateTimeToUtc,
  kstDaysBetween,
  kstParts,
  kstStartOfDay,
  toCompactDate,
  toKstDate,
} from '@/core/shared/kst';

describe('toKstDate / kstParts: UTC 15:00 경계', () => {
  it('UTC 14:59:59.999 는 KST 같은 날 23:59', () => {
    const at = new Date('2026-03-01T14:59:59.999Z');
    expect(toKstDate(at)).toBe('2026-03-01');
    expect(kstParts(at)).toMatchObject({ day: 1, hour: 23, minute: 59 });
  });

  it('UTC 15:00:00 정각은 KST 다음 날 00:00', () => {
    const at = new Date('2026-03-01T15:00:00.000Z');
    expect(toKstDate(at)).toBe('2026-03-02');
    expect(kstParts(at)).toMatchObject({ day: 2, hour: 0, minute: 0 });
  });

  it('월말·연말 경계를 넘긴다', () => {
    expect(toKstDate(new Date('2026-02-28T15:00:00Z'))).toBe('2026-03-01');
    expect(toKstDate(new Date('2025-12-31T15:00:00Z'))).toBe('2026-01-01');
    expect(toKstDate(new Date('2025-12-31T14:59:59Z'))).toBe('2025-12-31');
  });

  it('윤일(2028-02-29)을 올바르게 처리한다', () => {
    expect(toKstDate(new Date('2028-02-28T15:00:00Z'))).toBe('2028-02-29');
    expect(toKstDate(new Date('2028-02-29T15:00:00Z'))).toBe('2028-03-01');
  });
});

describe('kstParts isoWeekday', () => {
  it('KST 기준 요일을 계산한다 (일요일=7, 월요일=1)', () => {
    // 2026-03-01 은 일요일
    expect(kstParts(new Date('2026-03-01T00:00:00Z')).isoWeekday).toBe(7);
    // UTC 일요일 15:00 → KST 월요일 00:00
    expect(kstParts(new Date('2026-03-01T15:00:00Z')).isoWeekday).toBe(1);
    // UTC 토요일 15:00 → KST 일요일 00:00
    expect(kstParts(new Date('2026-02-28T15:00:00Z')).isoWeekday).toBe(7);
    expect(kstParts(new Date('2026-02-28T14:59:00Z')).isoWeekday).toBe(6);
  });
});

describe('addKstDays', () => {
  it('월/연/윤년 경계를 넘어 더하고 뺀다', () => {
    expect(addKstDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addKstDays('2028-03-01', -1)).toBe('2028-02-29');
    expect(addKstDays('2025-12-31', 1)).toBe('2026-01-01');
    expect(addKstDays('2026-01-01', -7)).toBe('2025-12-25');
    expect(addKstDays('2026-03-02', 0)).toBe('2026-03-02');
  });

  it('90일 룩백 계산', () => {
    expect(addKstDays('2026-03-02', -90)).toBe('2025-12-02');
  });

  it('잘못된 날짜는 RangeError', () => {
    expect(() => addKstDays('2026-02-30', 1)).toThrow(RangeError);
    expect(() => addKstDays('20260301', 1)).toThrow(RangeError);
  });
});

describe('compact 날짜 변환', () => {
  it('YYYY-MM-DD ↔ YYYYMMDD 왕복', () => {
    expect(toCompactDate('2026-03-02')).toBe('20260302');
    expect(fromCompactDate('20260302')).toBe('2026-03-02');
  });

  it('잘못된 형식·존재하지 않는 날짜는 RangeError', () => {
    expect(() => fromCompactDate('2026-03-02')).toThrow(RangeError);
    expect(() => fromCompactDate('20260230')).toThrow(RangeError);
    expect(() => fromCompactDate('2026031')).toThrow(RangeError);
    expect(() => toCompactDate('2026/03/02')).toThrow(RangeError);
  });
});

describe('isKstDate', () => {
  it.each([
    ['2026-03-02', true],
    ['2028-02-29', true],
    ['2026-02-29', false],
    ['2026-13-01', false],
    ['2026-00-10', false],
    ['2026-3-2', false],
    ['', false],
  ])('%s → %s', (v, expected) => {
    expect(isKstDate(v)).toBe(expected);
  });
});

describe('kstDateTimeToUtc / kstStartOfDay', () => {
  it('KST 자정은 전날 UTC 15:00', () => {
    expect(kstDateTimeToUtc('2026-03-02').toISOString()).toBe('2026-03-01T15:00:00.000Z');
  });

  it('KST 시:분을 UTC 로 변환한다 (예: 00:05 → 전날 15:05)', () => {
    expect(kstDateTimeToUtc('2026-03-02', 0, 5).toISOString()).toBe('2026-03-01T15:05:00.000Z');
    expect(kstDateTimeToUtc('2026-03-02', 9, 30).toISOString()).toBe('2026-03-02T00:30:00.000Z');
  });

  it('kstStartOfDay 는 경계 직전/직후에서 다른 날의 시작을 돌려준다', () => {
    expect(kstStartOfDay(new Date('2026-03-01T14:59:59Z')).toISOString()).toBe(
      '2026-02-28T15:00:00.000Z',
    );
    expect(kstStartOfDay(new Date('2026-03-01T15:00:00Z')).toISOString()).toBe(
      '2026-03-01T15:00:00.000Z',
    );
  });

  it('toKstDate(kstDateTimeToUtc(d)) 는 항상 d', () => {
    for (const d of ['2026-01-01', '2026-03-01', '2028-02-29', '2026-12-31']) {
      expect(toKstDate(kstDateTimeToUtc(d))).toBe(d);
      expect(toKstDate(kstDateTimeToUtc(d, 23, 59))).toBe(d);
    }
  });
});

describe('kstDaysBetween', () => {
  it('같은 날은 0, 이후 날짜는 양수, 이전 날짜는 음수', () => {
    expect(kstDaysBetween('2026-03-02', '2026-03-02')).toBe(0);
    expect(kstDaysBetween('2026-03-02', '2026-03-09')).toBe(7);
    expect(kstDaysBetween('2026-03-09', '2026-03-02')).toBe(-7);
  });

  it('월말·연말·윤일 경계를 넘겨도 달력 일수를 센다', () => {
    expect(kstDaysBetween('2026-02-28', '2026-03-01')).toBe(1);
    expect(kstDaysBetween('2028-02-28', '2028-03-01')).toBe(2); // 윤년
    expect(kstDaysBetween('2025-12-31', '2026-01-01')).toBe(1);
    expect(kstDaysBetween('2025-12-03', '2026-03-03')).toBe(90);
  });

  it('addKstDays 와 서로 역연산이다', () => {
    for (const n of [0, 1, 7, 83, 365]) {
      expect(kstDaysBetween('2026-03-03', addKstDays('2026-03-03', n))).toBe(n);
    }
  });

  it('형식이 잘못된 날짜는 RangeError', () => {
    expect(() => kstDaysBetween('2026-3-2', '2026-03-02')).toThrow(RangeError);
    expect(() => kstDaysBetween('2026-03-02', '2026-02-30')).toThrow(RangeError);
  });
});

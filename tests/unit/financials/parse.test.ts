// P3-M1 (P3-5): fnlttMultiAcnt.json 원문 값 해석 — 금액은 정확한 정수(bigint)이거나 null 이고 절대 0·부동소수점이 되지 않는다.
import { describe, expect, it } from 'vitest';
import { parseDartAmount, parseDartPeriod } from '@/core/financials/parse';

describe('parseDartAmount', () => {
  it.each([
    ['1,234,567', 1_234_567n],
    ['1234', 1234n],
    ['0', 0n],
    ['-123,456', -123_456n],
    ['-5', -5n],
    ['  7,000  ', 7000n],
    ['999', 999n],
    ['1,000', 1000n],
  ])('%j → %s (거부 아님)', (raw, expected) => {
    expect(parseDartAmount(raw)).toEqual({ value: expected, rejected: false });
  });

  it('부동소수점으로 표현할 수 없는 큰 정수도 정확히 보존한다 (Number 를 거치지 않는다)', () => {
    // 2^53 + 1 은 Number 로는 표현할 수 없다
    expect(parseDartAmount('9,007,199,254,740,993')).toEqual({
      value: 9007199254740993n,
      rejected: false,
    });
    expect(parseDartAmount('450000000000000')).toEqual({
      value: 450_000_000_000_000n,
      rejected: false,
    });
  });

  it.each(['-', '', '   '])(
    "값 없음 %j 는 null 이고 거부(오류)가 아니다 ('-' 는 null 의 뜻)",
    (raw) => {
      expect(parseDartAmount(raw)).toEqual({ value: null, rejected: false });
    },
  );

  it.each(['abc', '1.5', '1,23', '12,3456', '--5', '1 000', '₩1000', '1e3', '0x10', '(100)', '+5'])(
    '형식이 다른 %j 는 null + 거부이고 0 이 아니다',
    (raw) => {
      const r = parseDartAmount(raw);
      expect(r.value).toBeNull();
      expect(r.rejected).toBe(true);
    },
  );

  it('int64 경계: 최댓값은 허용, 최댓값 + 1 과 최솟값 − 1 은 null + 거부', () => {
    expect(parseDartAmount('9223372036854775807')).toEqual({
      value: 9223372036854775807n,
      rejected: false,
    });
    expect(parseDartAmount('-9223372036854775808')).toEqual({
      value: -9223372036854775808n,
      rejected: false,
    });
    expect(parseDartAmount('9223372036854775808')).toEqual({ value: null, rejected: true });
    expect(parseDartAmount('-9223372036854775809')).toEqual({ value: null, rejected: true });
    expect(parseDartAmount('99,999,999,999,999,999,999')).toEqual({ value: null, rejected: true });
  });

  it('결과 값은 항상 bigint 또는 null 이다 (number 가 나오지 않는다)', () => {
    for (const raw of ['1,234', '-', 'x', '0', '-0']) {
      const v = parseDartAmount(raw).value;
      expect(v === null || typeof v === 'bigint').toBe(true);
    }
  });
});

describe('parseDartPeriod', () => {
  it("기준일 형식 'YYYY.MM.DD 현재' 는 종료일만 채우고 시작일은 null", () => {
    expect(parseDartPeriod('2025.12.31 현재')).toEqual({ start: null, end: '2025-12-31' });
    expect(parseDartPeriod('2025.12.31현재')).toEqual({ start: null, end: '2025-12-31' });
  });

  it("기간 형식 'A ~ B' 는 시작·종료일을 채운다", () => {
    expect(parseDartPeriod('2025.01.01 ~ 2025.12.31')).toEqual({
      start: '2025-01-01',
      end: '2025-12-31',
    });
    expect(parseDartPeriod('2025.01.01~2025.12.31')).toEqual({
      start: '2025-01-01',
      end: '2025-12-31',
    });
  });

  it('윤일은 달력에 맞게 인정하고 존재하지 않는 날짜는 거부한다', () => {
    expect(parseDartPeriod('2024.02.29 현재')).toEqual({ start: null, end: '2024-02-29' });
    expect(parseDartPeriod('2025.02.29 현재')).toEqual({ start: null, end: null });
    expect(parseDartPeriod('2025.13.01 현재')).toEqual({ start: null, end: null });
    expect(parseDartPeriod('2025.04.31 현재')).toEqual({ start: null, end: null });
  });

  it('시작이 종료보다 늦거나 한쪽 날짜가 틀리면 둘 다 null (period_chk 보호)', () => {
    expect(parseDartPeriod('2025.12.31 ~ 2025.01.01')).toEqual({ start: null, end: null });
    expect(parseDartPeriod('2025.02.30 ~ 2025.12.31')).toEqual({ start: null, end: null });
    expect(parseDartPeriod('2025.01.01 ~ 2025.02.30')).toEqual({ start: null, end: null });
  });

  it.each(['', '-', '2025-12-31', '2025.12.31', '현재', 'abc', '2025.12.31 기준'])(
    '알 수 없는 형식 %j 는 둘 다 null',
    (raw) => {
      expect(parseDartPeriod(raw)).toEqual({ start: null, end: null });
    },
  );

  it('시작일과 종료일이 같은 기간은 허용한다', () => {
    expect(parseDartPeriod('2025.06.30 ~ 2025.06.30')).toEqual({
      start: '2025-06-30',
      end: '2025-06-30',
    });
  });
});

// P4-5: 지분 응답 값 해석(parse.ts) — 정확 정수(bigint)·정확 소수(문자열)만 만들고 값이 없거나 해석할 수 없으면 null 이다.
// 어떤 경우에도 0 으로 바꾸지 않고, Number() 를 거치지 않아 2^53 이상도 정확하다.
import { describe, expect, it } from 'vitest';
import {
  normalizeOwnershipLabel,
  parseOwnershipDate,
  parseRate,
  parseShareCount,
  sanitizeOwnershipText,
} from '@/core/ownership/parse';

describe('parseShareCount (주식 수 → bigint | null)', () => {
  it.each([
    ['1,234,567', 1234567n],
    ['1234567', 1234567n],
    ['0', 0n],
    ['+10,000', 10000n],
    ['+ 9,999', 9999n],
    ['-5,000', -5000n],
    ['  42  ', 42n],
    ['(주1) 1,000', 1000n],
    ['1,000 (주2)', 1000n],
    ['1,000(*1)', 1000n],
    ['1,000(*)', 1000n],
    ['9,007,199,254,740,993', 9007199254740993n], // 2^53 + 1 정확 보존
    ['9223372036854775807', 9223372036854775807n], // int64 최댓값
    ['-9223372036854775808', -9223372036854775808n], // int64 최솟값
  ])('%j → %s (거부 아님)', (raw, expected) => {
    expect(parseShareCount(raw)).toEqual({ value: expected, rejected: false });
  });

  it.each(['-', '', '   ', ' - '])('값 없음 %j → null, 거부 아님 (0 이 아니다)', (raw) => {
    const r = parseShareCount(raw);
    expect(r).toEqual({ value: null, rejected: false });
    expect(r.value).not.toBe(0n);
  });

  it.each([undefined, null])('필드 없음 %s → null, 거부 아님', (raw) => {
    expect(parseShareCount(raw)).toEqual({ value: null, rejected: false });
  });

  it('각주 표시만 있고 숫자가 없으면 값 없음(null, 거부 아님)', () => {
    expect(parseShareCount('(주1)')).toEqual({ value: null, rejected: false });
    expect(parseShareCount('(*1)')).toEqual({ value: null, rejected: false });
  });

  it.each(['자사주소각', 'abc', '1.5', '1,2,3x', '12 34', '１２３', '--5', '1e5', '0x10'])(
    '해석할 수 없는 값 %j → null + 거부 (0 으로 바꾸지 않는다)',
    (raw) => {
      const r = parseShareCount(raw);
      expect(r.value).toBeNull();
      expect(r.rejected).toBe(true);
    },
  );

  it('int64 범위를 넘으면 null + 거부', () => {
    expect(parseShareCount('9223372036854775808')).toEqual({ value: null, rejected: true });
    expect(parseShareCount('-9223372036854775809')).toEqual({ value: null, rejected: true });
  });

  it('문자열이 아닌 값(JSON 숫자 등)은 정밀도를 보장할 수 없어 거부한다', () => {
    expect(parseShareCount(123)).toEqual({ value: null, rejected: true });
    expect(parseShareCount(true)).toEqual({ value: null, rejected: true });
    expect(parseShareCount({})).toEqual({ value: null, rejected: true });
  });
});

describe('parseRate (지분율 → 정규 소수 문자열 | null)', () => {
  it.each([
    ['12.34', '12.34'],
    ['12.340', '12.340'], // 보고된 소수 자릿수를 그대로 둔다
    ['5.25%', '5.25'],
    ['5.25 %', '5.25'],
    ['+0.5', '0.5'],
    ['-0.50', '-0.50'],
    ['.5', '0.5'],
    ['007.10', '7.10'],
    ['0', '0'],
    ['100', '100'],
    ['(주1) 12.5', '12.5'],
    ['999999.999999', '999999.999999'], // 정수부 6자리·소수부 6자리 한계
  ])('%j → %j', (raw, expected) => {
    expect(parseRate(raw)).toEqual({ value: expected, rejected: false });
  });

  it('0 의 부호는 지운다 (-0.00 → 0.00)', () => {
    expect(parseRate('-0.00')).toEqual({ value: '0.00', rejected: false });
    expect(parseRate('-0')).toEqual({ value: '0', rejected: false });
  });

  it.each(['-', '', '  ', '%', undefined, null])('값 없음 %j → null, 거부 아님', (raw) => {
    expect(parseRate(raw)).toEqual({ value: null, rejected: false });
  });

  it.each([
    'abc',
    '1,234.5',
    '1.2.3',
    '1e3',
    '12.1234567', // 소수 7자리 (PostgreSQL numeric 에 반올림 없이 넣기 위한 상한)
    '1234567.1', // 정수 7자리
    '--1',
    '5 .5',
    'NaN',
    'Infinity',
  ])('해석할 수 없는 값 %j → null + 거부', (raw) => {
    const r = parseRate(raw);
    expect(r.value).toBeNull();
    expect(r.rejected).toBe(true);
  });

  it('숫자 타입은 거부한다 (부동소수점 입력 금지)', () => {
    expect(parseRate(12.5)).toEqual({ value: null, rejected: true });
  });
});

describe('parseOwnershipDate (날짜 → YYYY-MM-DD | null)', () => {
  it.each([
    ['2026-03-10', '2026-03-10'],
    ['20260310', '2026-03-10'],
    ['2026년 3월 10일', '2026-03-10'],
    ['2026년03월10일', '2026-03-10'],
    ['2026 년  3 월  1 일', '2026-03-01'],
    ['2024-02-29', '2024-02-29'], // 윤년
  ])('%j → %j', (raw, expected) => {
    expect(parseOwnershipDate(raw)).toEqual({ value: expected, rejected: false });
  });

  it.each(['-', '', undefined, null])('값 없음 %j → null, 거부 아님', (raw) => {
    expect(parseOwnershipDate(raw)).toEqual({ value: null, rejected: false });
  });

  it.each(['2026-02-30', '2025-02-29', '2026-13-01', '20261340', '26-03-10', '2026.03.10', 'abc'])(
    '실제 달력 날짜가 아닌 값 %j → null + 거부',
    (raw) => {
      expect(parseOwnershipDate(raw)).toEqual({ value: null, rejected: true });
    },
  );

  it('문자열이 아니면 거부한다', () => {
    expect(parseOwnershipDate(20260310)).toEqual({ value: null, rejected: true });
  });
});

describe('텍스트 정리', () => {
  it('sanitizeOwnershipText: 문자열이 아니면 null, 빈 값·"-" 는 null, 앞뒤 공백 제거', () => {
    expect(sanitizeOwnershipText(1)).toBeNull();
    expect(sanitizeOwnershipText('')).toBeNull();
    expect(sanitizeOwnershipText(' - ')).toBeNull();
    expect(sanitizeOwnershipText('  가나다  ')).toBe('가나다');
  });

  it('sanitizeOwnershipText: NUL·짝 없는 서로게이트를 정리한다 (PostgreSQL 22P05 방지)', () => {
    expect(sanitizeOwnershipText('a\u0000b')).not.toContain('\u0000');
    expect(sanitizeOwnershipText('x\uD800y')).not.toMatch(/[\uD800-\uDFFF]/);
  });

  it('sanitizeOwnershipText: 코드 포인트 기준으로 상한(기본 2000)에서 자른다 (서로게이트 쌍을 깨지 않는다)', () => {
    const long = '😀'.repeat(2500);
    const out = sanitizeOwnershipText(long)!;
    expect(Array.from(out)).toHaveLength(2000);
    expect(out).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    expect(Array.from(sanitizeOwnershipText('가'.repeat(30), 10)!)).toHaveLength(10);
  });

  it('normalizeOwnershipLabel: 공백·줄바꿈을 한 칸으로 합친다 (stock_knd 의 개행)', () => {
    expect(normalizeOwnershipLabel('보통\n주')).toBe('보통 주');
    expect(normalizeOwnershipLabel('  보통   주 \r\n')).toBe('보통 주');
    expect(normalizeOwnershipLabel('-')).toBeNull();
    expect(normalizeOwnershipLabel(undefined)).toBeNull();
  });
});

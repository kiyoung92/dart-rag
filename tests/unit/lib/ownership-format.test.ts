// P4-M2 (P4-12, P4-14, ADR-121): 지분 숫자 표시의 정확성
// 주식 수는 bigint 정확 정수(2^53 초과), 지분율은 numeric 문자열 그대로(반올림 없음), -0 없음, 형식이 틀린 값은 null (NaN 없음)
import { describe, expect, it } from 'vitest';
import {
  formatOwnDate,
  formatRate,
  formatRateDelta,
  formatShares,
  formatSignedShares,
  isNegativeRate,
  isNegativeShares,
} from '@/lib/ownership-format';

describe('formatShares / formatSignedShares (정확 정수)', () => {
  it('ko-KR 자릿수 구분으로 보인다', () => {
    expect(formatShares('0')).toBe('0');
    expect(formatShares('999')).toBe('999');
    expect(formatShares('1000')).toBe('1,000');
    expect(formatShares('1234567890')).toBe('1,234,567,890');
  });

  it('2^53 을 넘는 값도 정확하다 (Number 로 바꾸지 않는다)', () => {
    // 2^53 + 1 = 9007199254740993: Number 로 바꾸면 ...992 가 된다
    expect(formatShares('9007199254740993')).toBe('9,007,199,254,740,993');
    expect(formatShares('12345678901234567')).toBe('12,345,678,901,234,567');
    expect(formatShares('-9007199254740993')).toBe('-9,007,199,254,740,993');
    expect(formatSignedShares('9007199254740993')).toBe('+9,007,199,254,740,993');
    // bigint 상한(2^63 - 1)
    expect(formatShares('9223372036854775807')).toBe('9,223,372,036,854,775,807');
  });

  it('증감은 양수에 +, 음수에 -, 0 에는 부호가 없다 (-0 없음)', () => {
    expect(formatSignedShares('10000')).toBe('+10,000');
    expect(formatSignedShares('-10000')).toBe('-10,000');
    expect(formatSignedShares('0')).toBe('0');
    expect(formatSignedShares('-0')).toBe('0');
    expect(formatSignedShares('+0')).toBeNull(); // '+' 는 정수 형식이 아니다
    expect(formatShares('-0')).toBe('0');
    expect(formatShares('-0')).not.toContain('-');
  });

  it('형식이 틀리거나 비어 있으면 null 이다 (NaN·Infinity 문자열을 만들지 않는다)', () => {
    for (const bad of [
      null,
      undefined,
      '',
      ' ',
      '-',
      'abc',
      '1,234',
      '12.5',
      '1e3',
      'NaN',
      'Infinity',
      '-Infinity',
      '０１２',
    ]) {
      expect(formatShares(bad), String(bad)).toBeNull();
      expect(formatSignedShares(bad), String(bad)).toBeNull();
    }
  });

  it('앞뒤 공백은 무시하고 0 은 값이다 (빈 값과 구분)', () => {
    expect(formatShares(' 42 ')).toBe('42');
    expect(formatShares('0')).not.toBeNull();
  });

  it('isNegativeShares: 음수만 true, 0·형식 오류는 false', () => {
    expect(isNegativeShares('-1')).toBe(true);
    expect(isNegativeShares('-0')).toBe(false);
    expect(isNegativeShares('0')).toBe(false);
    expect(isNegativeShares('5')).toBe(false);
    expect(isNegativeShares('x')).toBe(false);
    expect(isNegativeShares(null)).toBe(false);
  });
});

describe('formatRate (정확 소수, 반올림 없음)', () => {
  it('보고된 소수 자릿수를 그대로 유지하고 % 를 붙인다', () => {
    expect(formatRate('5.25')).toBe('5.25%');
    expect(formatRate('5.250')).toBe('5.250%');
    expect(formatRate('12.5')).toBe('12.5%');
    expect(formatRate('100')).toBe('100%');
    expect(formatRate('0.01')).toBe('0.01%');
    // 소수 자리가 길어도 반올림하지 않는다
    expect(formatRate('33.333333333333')).toBe('33.333333333333%');
    expect(formatRate('99.99999999')).toBe('99.99999999%');
  });

  it('정수부가 2^53 을 넘어도 정확하다 (문자열 그대로)', () => {
    expect(formatRate('9007199254740993.5')).toBe('9007199254740993.5%');
  });

  it('양수 + 부호는 떼고, 음수는 - 를 보인다', () => {
    expect(formatRate('+5.12')).toBe('5.12%');
    expect(formatRate('-5.12')).toBe('-5.12%');
  });

  it('모든 자리가 0 이면 부호를 붙이지 않는다 (-0 금지)', () => {
    expect(formatRate('-0')).toBe('0%');
    expect(formatRate('-0.00')).toBe('0.00%');
    expect(formatRate('-000.000')).toBe('0.000%');
    expect(formatRate('+0.0')).toBe('0.0%');
    expect(formatRate('0.00')).toBe('0.00%');
    expect(formatRate('-0.00')).not.toContain('-');
    // 0 이 아닌 작은 음수는 부호를 지키지 않으면 안 된다
    expect(formatRate('-0.01')).toBe('-0.01%');
  });

  it('앞자리 0 을 정리하되 소수부는 건드리지 않는다', () => {
    expect(formatRate('007.50')).toBe('7.50%');
    expect(formatRate('00.50')).toBe('0.50%');
  });

  it('형식이 틀린 값은 null 이다 (NaN·Infinity·지수 표기·쉼표·% 포함)', () => {
    for (const bad of [
      null,
      undefined,
      '',
      ' ',
      '-',
      '+',
      '.',
      '5.',
      '.5',
      '1e3',
      '1E-2',
      'NaN',
      'Infinity',
      '-Infinity',
      '5,25',
      '5.25%',
      '5.2.5',
      '--5',
      '- 5',
      'abc',
    ]) {
      expect(formatRate(bad), String(bad)).toBeNull();
    }
  });

  it('출력 어디에도 NaN·Infinity·undefined·null 문자열이 없다', () => {
    for (const v of ['0', '-0', '0.00', '5.25', '-3.1', '100', '1e3', 'NaN', '']) {
      const t = formatRate(v);
      if (t !== null) expect(t).not.toMatch(/NaN|Infinity|undefined|null/);
    }
  });

  it('isNegativeRate: 음수만 true, -0·0·형식 오류는 false', () => {
    expect(isNegativeRate('-0.5')).toBe(true);
    expect(isNegativeRate('-0.00')).toBe(false);
    expect(isNegativeRate('0')).toBe(false);
    expect(isNegativeRate('1.5')).toBe(false);
    expect(isNegativeRate('NaN')).toBe(false);
    expect(isNegativeRate(null)).toBe(false);
  });
});

describe('formatRateDelta (%p)', () => {
  it('양수 +, 음수 -, 0 은 부호 없이 %p 를 붙인다', () => {
    expect(formatRateDelta('1.23')).toBe('+1.23%p');
    expect(formatRateDelta('+1.23')).toBe('+1.23%p');
    expect(formatRateDelta('-0.50')).toBe('-0.50%p');
    expect(formatRateDelta('0.00')).toBe('0.00%p');
  });

  it('-0 은 부호 없는 0 이다', () => {
    expect(formatRateDelta('-0.00')).toBe('0.00%p');
    expect(formatRateDelta('-0')).toBe('0%p');
    expect(formatRateDelta('+0.0')).toBe('0.0%p');
    expect(formatRateDelta('-0.00')).not.toMatch(/[-+]/);
  });

  it('보고된 자릿수를 유지하고 형식이 틀리면 null 이다', () => {
    expect(formatRateDelta('0.100')).toBe('+0.100%p');
    for (const bad of [null, undefined, '', 'NaN', '1e2', '1,5', '5%']) {
      expect(formatRateDelta(bad), String(bad)).toBeNull();
    }
  });
});

describe('formatOwnDate', () => {
  it("'YYYY-MM-DD' → 'YYYY.MM.DD'", () => {
    expect(formatOwnDate('2026-03-04')).toBe('2026.03.04');
  });

  it('형식이 아니거나 null 이면 null 이다', () => {
    for (const bad of [null, undefined, '', '20260304', '2026/03/04', 'abc', '2026-3-4']) {
      expect(formatOwnDate(bad), String(bad)).toBeNull();
    }
  });
});

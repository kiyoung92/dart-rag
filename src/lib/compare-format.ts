// 재무 비교 숫자 표시 (브라우저·서버 공용, isomorphic, P3-M2 U4).
// - 금액은 원 단위 정확 정수 문자열로 받아 BigInt 로만 계산한다 (Number 변환 금지: 2^53 초과 값이 실제로 있다)
// - 반올림은 0 에서 먼 쪽으로 (half away from zero)
// - 음수 부호는 ASCII '-' 이며, 반올림 결과가 0 이면 부호를 붙이지 않는다 (-0 금지)
// - 자릿수 구분은 Intl.NumberFormat('ko-KR').format(bigint) (bigint 에 대해 정확)
// 서버 모듈을 import 하지 않는다.

import type { CompareUnit } from './compare-query';

const GROUPING = new Intl.NumberFormat('ko-KR');

/** 단위별 제수 (원 → 표시 단위의 1/10 또는 1) */
const EOK_TENTHS_DIVISOR = 10_000_000n; // 0.1억원 = 1천만 원
const MIL_DIVISOR = 1_000_000n;

/** 정수 문자열(부호 허용)만 받는다 */
const INTEGER_RE = /^-?[0-9]+$/;

/** 원 단위 정확 정수 문자열 → bigint. 형식이 틀리거나 null 이면 null */
export function parseAmount(value: string | null | undefined): bigint | null {
  if (value === null || value === undefined) return null;
  const v = value.trim();
  if (!INTEGER_RE.test(v)) return null;
  return BigInt(v);
}

export function absBig(v: bigint): bigint {
  return v < 0n ? -v : v;
}

/** n ÷ d 를 0 에서 먼 쪽으로 반올림한 정수. d 는 0 이 아니어야 한다 */
export function roundDivHalfAwayFromZero(n: bigint, d: bigint): bigint {
  if (d === 0n) throw new RangeError('division by zero');
  // 분모를 양수로 맞춘다
  const num = d < 0n ? -n : n;
  const den = absBig(d);
  const q = num / den; // 0 쪽으로 버림
  const r = num % den;
  if (2n * absBig(r) >= den) return num < 0n ? q - 1n : q + 1n;
  return q;
}

/** 부호 처리: 0 이면 부호 없음, 음수면 '-', 양수면 signed 일 때만 '+' */
function signOf(v: bigint, signed: boolean): string {
  if (v < 0n) return '-';
  if (v > 0n && signed) return '+';
  return '';
}

/** 1/10 단위 정수 → 'x,xxx.y' (부호 규칙 포함) */
export function formatTenths(tenths: bigint, signed = false): string {
  const abs = absBig(tenths);
  return `${signOf(tenths, signed)}${GROUPING.format(abs / 10n)}.${abs % 10n}`;
}

/** 정수 → 'x,xxx' (부호 규칙 포함) */
export function formatInteger(v: bigint, signed = false): string {
  return `${signOf(v, signed)}${GROUPING.format(absBig(v))}`;
}

/**
 * 원 단위 금액(bigint) → 선택한 단위의 표시 문자열.
 * eok: 소수 첫째 자리(0.1억), mil: 정수(백만), won: 정확한 원.
 * signed=true 이면 양수에 '+' 를 붙인다 (차이 열).
 */
export function formatAmountBig(won: bigint, unit: CompareUnit, signed = false): string {
  switch (unit) {
    case 'eok':
      return formatTenths(roundDivHalfAwayFromZero(won, EOK_TENTHS_DIVISOR), signed);
    case 'mil':
      return formatInteger(roundDivHalfAwayFromZero(won, MIL_DIVISOR), signed);
    case 'won':
      return formatInteger(won, signed);
  }
}

/** 원 단위 정확 정수 문자열 → 표시 문자열. 값이 없으면 null */
export function formatAmount(value: string | null, unit: CompareUnit): string | null {
  const v = parseAmount(value);
  return v === null ? null : formatAmountBig(v, unit);
}

/** num ÷ den × 100 을 1/10 % 단위 정수로 (0 에서 먼 쪽 반올림). den 은 0 이 아니어야 한다 */
export function percentTenths(num: bigint, den: bigint): bigint {
  return roundDivHalfAwayFromZero(num * 1000n, den);
}

/** 1/10 % 정수 → '12.3%' (signed 이면 '+12.3%'). 0 이면 '0.0%' */
export function formatPercentTenths(tenths: bigint, signed = false): string {
  return `${formatTenths(tenths, signed)}%`;
}

/** 1/10 %p 정수 → '+1.2%p' (차이 열, 항상 부호 표시. 0 이면 '0.0%p') */
export function formatPercentPointTenths(tenths: bigint): string {
  return `${formatTenths(tenths, true)}%p`;
}

/** 단위 이름. 원화가 아니면 통화 코드를 붙인다 (예: '억 USD', '백만 USD', 'USD') */
export function unitLabel(unit: CompareUnit, currency = 'KRW'): string {
  if (currency === 'KRW') {
    return unit === 'eok' ? '억원' : unit === 'mil' ? '백만원' : '원';
  }
  return unit === 'eok' ? `억 ${currency}` : unit === 'mil' ? `백만 ${currency}` : currency;
}

/** 'YYYY-MM-DD' → 'YYYY.MM.DD'. 형식이 아니면 null */
export function formatPeriodEnd(value: string | null): string | null {
  if (value === null) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  return m ? `${m[1]}.${m[2]}.${m[3]}` : null;
}

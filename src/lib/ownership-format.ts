// 지분·주주 숫자 표시 (브라우저·서버 공용, isomorphic, P4-M2).
// - 주식 수는 정확 정수 문자열(bigint::text)로 받아 BigInt 로만 다룬다 (compare-format.ts 재사용)
// - 지분율은 정확 소수 문자열(numeric::text)을 문자열 그대로 다룬다. 보고된 소수 자릿수를 유지하고 반올림하지 않는다
// - Number()·parseFloat·toFixed·Math.* 를 쓰지 않는다 (ADR-121). 형식이 틀린 값은 null (화면에서 '—' 칸), NaN 을 만들지 않는다
// - 모든 자리가 0 이면 부호를 붙이지 않는다 (-0 금지)
// 서버 모듈을 import 하지 않는다.

import { formatInteger, formatPeriodEnd, parseAmount } from './compare-format';

/** 정확 소수 문자열 (부호 허용, 지수 표기 없음). numeric::text 형식 */
const DECIMAL_RE = /^([+-]?)(\d+)(?:\.(\d+))?$/;

interface ParsedDecimal {
  negative: boolean;
  /** 정수부 (앞자리 0 정리) */
  int: string;
  /** 소수부 (보고된 자릿수 그대로, 없으면 '') */
  frac: string;
  zero: boolean;
}

function parseDecimal(value: string | null | undefined): ParsedDecimal | null {
  if (value === null || value === undefined) return null;
  const m = DECIMAL_RE.exec(value.trim());
  if (!m) return null;
  const sign = m[1] ?? '';
  const intRaw = m[2] ?? '';
  const frac = m[3] ?? '';
  const int = intRaw.replace(/^0+(?=\d)/, '');
  const zero = /^0+$/.test(intRaw) && (frac === '' || /^0+$/.test(frac));
  return { negative: sign === '-' && !zero, int, frac, zero };
}

function decimalBody(d: ParsedDecimal): string {
  return d.frac === '' ? d.int : `${d.int}.${d.frac}`;
}

/** 주식 수 정수 문자열 → 'x,xxx' (ko-KR 자릿수 구분). 형식이 틀리거나 null 이면 null */
export function formatShares(value: string | null | undefined): string | null {
  const v = parseAmount(value);
  return v === null ? null : formatInteger(v);
}

/** 주식 수 증감 → '+x,xxx' / '-x,xxx' / '0'. 형식이 틀리거나 null 이면 null */
export function formatSignedShares(value: string | null | undefined): string | null {
  const v = parseAmount(value);
  return v === null ? null : formatInteger(v, true);
}

/** 주식 수 문자열이 음수인지 (형식이 틀리면 false) */
export function isNegativeShares(value: string | null | undefined): boolean {
  const v = parseAmount(value);
  return v !== null && v < 0n;
}

/**
 * 지분율 소수 문자열 → '12.34%' (보고된 자릿수 유지, 반올림 없음).
 * 양수에는 부호를 붙이지 않고, 0(모든 자리 0)에는 '-' 를 붙이지 않는다. 형식이 틀리거나 null 이면 null
 */
export function formatRate(value: string | null | undefined): string | null {
  const d = parseDecimal(value);
  if (d === null) return null;
  return `${d.negative ? '-' : ''}${decimalBody(d)}%`;
}

/** 지분율 증감 → '+1.23%p' / '-0.50%p' / '0.00%p'. 형식이 틀리거나 null 이면 null */
export function formatRateDelta(value: string | null | undefined): string | null {
  const d = parseDecimal(value);
  if (d === null) return null;
  const sign = d.zero ? '' : d.negative ? '-' : '+';
  return `${sign}${decimalBody(d)}%p`;
}

/** 지분율 문자열이 음수인지 (0 과 형식 오류는 false) */
export function isNegativeRate(value: string | null | undefined): boolean {
  const d = parseDecimal(value);
  return d !== null && d.negative;
}

/** 'YYYY-MM-DD' → 'YYYY.MM.DD'. 형식이 아니면 null */
export function formatOwnDate(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return formatPeriodEnd(value);
}

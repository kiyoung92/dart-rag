// 지분 응답 원문 값 해석 (P4-5). 순수 함수 — 값이 없거나 해석할 수 없으면 null 이며 절대 0 으로 바꾸지 않는다.
// - 주식 수(parseShareCount): 앞뒤 공백 제거 → 앞 '+' 제거 → 각주 표시('(주1)', '주1)', '(*1)', '(*)') 제거 →
//   parseDartAmount(콤마 숫자·앞 '-' 음수, BigInt 로만, int64 범위). '-'·빈 값은 null(거부 아님),
//   한글 문구('자사주소각' 등)·형식 오류는 null + 거부. 각주 표시만 있고 숫자가 없으면 값 없음(null, 거부 아님)
// - 지분율(parseRate): 각주 표시와 끝의 '%' 를 지운 뒤 ^[+-]?(\d{1,6}(\.\d{1,6})?|\.\d{1,6})$ 만 인정하고
//   정규 소수 문자열로 돌려준다 (앞 '+' 제거, 정수부 앞 0 정리, '.5' → '0.5', 소수 자릿수는 그대로).
//   자릿수를 제한하므로 PostgreSQL numeric 에 넣어도 반올림이 없다. Number() 를 쓰지 않는다
// - 날짜(parseOwnershipDate): 'YYYY-MM-DD', 'YYYYMMDD', 'YYYY년 M월 D일'(공백 자유) → 'YYYY-MM-DD'. 실제 달력 날짜만 인정한다
// - 텍스트: sanitizeOwnershipText(저장 불가 문자 정리 + 길이 상한), normalizeOwnershipLabel(공백·줄바꿈 정규화)

import { OWNERSHIP_TEXT_MAX } from '../../lib/ownership';
import { normalizeText } from '../../lib/normalize-text';
import { parseDartAmount } from '../financials/parse';
import { isKstDate } from '../shared/kst';
import { sanitizeStoredText } from '../summaries/generate';

export interface ShareCountParse {
  /** 정확 정수. 값이 없거나 거부되면 null */
  value: bigint | null;
  /** 형식 오류라 버렸는지 ('-'·빈 값은 거부가 아니다) */
  rejected: boolean;
}

export interface RateParse {
  /** 정규 소수 문자열 (예: '12.34', '-0.5'). 값이 없거나 거부되면 null */
  value: string | null;
  rejected: boolean;
}

export interface DateParse {
  /** 'YYYY-MM-DD'. 값이 없거나 거부되면 null */
  value: string | null;
  rejected: boolean;
}

const FOOTNOTE_RES: readonly RegExp[] = [/\(?\s*주\s*\d+\s*\)/g, /\(\s*\*\s*\d*\s*\)/g];

/** 각주 표시를 지운다 */
function stripFootnotes(s: string): string {
  let out = s;
  for (const re of FOOTNOTE_RES) out = out.replace(re, '');
  return out.trim();
}

/** 값이 없는 원문 ('-', 빈 값, 없는 필드) */
function isBlank(raw: unknown): boolean {
  if (raw === undefined || raw === null) return true;
  if (typeof raw !== 'string') return false;
  const s = raw.trim();
  return s === '' || s === '-';
}

/** 주식 수 문자열 → bigint (규칙은 파일 머리 주석) */
export function parseShareCount(raw: unknown): ShareCountParse {
  if (isBlank(raw)) return { value: null, rejected: false };
  // 문자열이 아닌 값(JSON 숫자 등)은 정밀도를 보장할 수 없으므로 거부한다
  if (typeof raw !== 'string') return { value: null, rejected: true };
  const stripped = stripFootnotes(raw.trim());
  if (stripped === '' || stripped === '-') return { value: null, rejected: false };
  const unsigned = stripped.startsWith('+') ? stripped.slice(1).trim() : stripped;
  const parsed = parseDartAmount(unsigned);
  return { value: parsed.value, rejected: parsed.rejected };
}

const RATE_RE = /^([+-]?)(\d{1,6}(?:\.\d{1,6})?|\.\d{1,6})$/;

/** 지분율 문자열 → 정규 소수 문자열 (규칙은 파일 머리 주석) */
export function parseRate(raw: unknown): RateParse {
  if (isBlank(raw)) return { value: null, rejected: false };
  if (typeof raw !== 'string') return { value: null, rejected: true };
  let s = stripFootnotes(raw.trim());
  if (s.endsWith('%')) s = s.slice(0, -1).trim();
  if (s === '' || s === '-') return { value: null, rejected: false };
  const m = RATE_RE.exec(s);
  if (!m) return { value: null, rejected: true };
  const sign = m[1] === '-' ? '-' : '';
  const body = m[2]!;
  const dot = body.indexOf('.');
  const intRaw = dot < 0 ? body : body.slice(0, dot);
  const frac = dot < 0 ? null : body.slice(dot + 1);
  const intPart = intRaw.replace(/^0+/, '') || '0';
  const digits = `${intPart}${frac ?? ''}`;
  // 0 은 부호 없이 둔다 ('-0.00' → '0.00')
  const isZero = /^0+$/.test(digits);
  const value = `${isZero ? '' : sign}${intPart}${frac === null ? '' : `.${frac}`}`;
  return { value, rejected: false };
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const COMPACT_DATE_RE = /^(\d{4})(\d{2})(\d{2})$/;
const KOREAN_DATE_RE = /^(\d{4})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일$/;

/** 날짜 문자열 → 'YYYY-MM-DD' (규칙은 파일 머리 주석) */
export function parseOwnershipDate(raw: unknown): DateParse {
  if (isBlank(raw)) return { value: null, rejected: false };
  if (typeof raw !== 'string') return { value: null, rejected: true };
  const s = raw.trim();
  const m = ISO_DATE_RE.exec(s) ?? COMPACT_DATE_RE.exec(s) ?? KOREAN_DATE_RE.exec(s);
  if (!m) return { value: null, rejected: true };
  const value = `${m[1]}-${m[2]!.padStart(2, '0')}-${m[3]!.padStart(2, '0')}`;
  return isKstDate(value) ? { value, rejected: false } : { value: null, rejected: true };
}

/** 코드 포인트 기준으로 자른다 (PostgreSQL char_length 와 같은 기준) */
function truncateCodePoints(s: string, max: number): string {
  const points = Array.from(s);
  return points.length <= max ? s : points.slice(0, max).join('');
}

/**
 * 자유 텍스트 저장용: 문자열이 아니면 null, 저장 불가 문자(\u0000·짝 없는 서로게이트) 정리,
 * 앞뒤 공백 제거, OWNERSHIP_TEXT_MAX 자로 자른다. 빈 문자열이나 '-' 는 null
 */
export function sanitizeOwnershipText(raw: unknown, max = OWNERSHIP_TEXT_MAX): string | null {
  if (typeof raw !== 'string') return null;
  const s = truncateCodePoints(sanitizeStoredText(raw).trim(), max);
  // 자른 끝에서 생긴 짝 없는 서로게이트가 없도록 다시 정리한다
  const clean = sanitizeStoredText(s).trim();
  return clean === '' || clean === '-' ? null : clean;
}

/** 짧은 표시 값(관계·주식 종류·보고 구분·구분): 정리 후 공백·줄바꿈을 한 칸으로 합친다 */
export function normalizeOwnershipLabel(raw: unknown, max = OWNERSHIP_TEXT_MAX): string | null {
  const s = sanitizeOwnershipText(raw, max);
  if (s === null) return null;
  const out = normalizeText(s);
  return out === '' || out === '-' ? null : out;
}

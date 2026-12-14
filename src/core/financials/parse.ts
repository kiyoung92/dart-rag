// fnlttMultiAcnt.json 원문 값 해석 (P3-5). 순수 함수.
// - 금액: 콤마 숫자('1,234'), 숫자('1234'), 앞 '-' 음수, '-'(값 없음). 부동소수점을 거치지 않고 BigInt 로만 바꾼다.
//   '-'·빈 값은 null(값 없음). 형식이 다르거나 int64 범위를 벗어나면 null + 거부로 센다. 절대 0 으로 바꾸지 않는다.
// - 기간: 'YYYY.MM.DD 현재'(재무상태표 기준일) 또는 'YYYY.MM.DD ~ YYYY.MM.DD'(손익 기간). 실제 달력 날짜만 인정한다.

import { isKstDate } from '../shared/kst';

const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;
const AMOUNT_RE = /^-?\d{1,3}(,\d{3})+$|^-?\d+$/;

export interface DartAmountParse {
  /** 원 단위 정확 정수. 값이 없거나 거부되면 null */
  value: bigint | null;
  /** 형식 오류 또는 int64 범위 밖이라 버렸는지 ('-'·빈 값은 거부가 아니다) */
  rejected: boolean;
}

/** 금액 문자열 → bigint (규칙은 파일 머리 주석) */
export function parseDartAmount(raw: string): DartAmountParse {
  const s = raw.trim();
  if (s === '' || s === '-') return { value: null, rejected: false };
  if (!AMOUNT_RE.test(s)) return { value: null, rejected: true };
  const value = BigInt(s.replaceAll(',', ''));
  if (value < INT64_MIN || value > INT64_MAX) return { value: null, rejected: true };
  return { value, rejected: false };
}

export interface DartPeriod {
  /** 'YYYY-MM-DD'. 기준일 형식(현재)이거나 해석하지 못하면 null */
  start: string | null;
  /** 'YYYY-MM-DD'. 해석하지 못하면 null */
  end: string | null;
}

const POINT_RE = /^(\d{4})\.(\d{2})\.(\d{2})\s*현재$/;
const RANGE_RE = /^(\d{4})\.(\d{2})\.(\d{2})\s*~\s*(\d{4})\.(\d{2})\.(\d{2})$/;

function toDate(y: string, m: string, d: string): string | null {
  const v = `${y}-${m}-${d}`;
  return isKstDate(v) ? v : null;
}

/** thstrm_dt → 시작·종료일. 형식이 다르거나 날짜가 틀리면 둘 다 null (원문은 따로 보관한다) */
export function parseDartPeriod(raw: string): DartPeriod {
  const s = raw.trim();
  const point = POINT_RE.exec(s);
  if (point) {
    const end = toDate(point[1]!, point[2]!, point[3]!);
    return { start: null, end };
  }
  const range = RANGE_RE.exec(s);
  if (range) {
    const start = toDate(range[1]!, range[2]!, range[3]!);
    const end = toDate(range[4]!, range[5]!, range[6]!);
    // 둘 중 하나라도 틀리거나 순서가 뒤집히면 둘 다 버린다 (fin_key_account_period_chk 보호)
    if (start === null || end === null || start > end) return { start: null, end: null };
    return { start, end };
  }
  return { start: null, end: null };
}

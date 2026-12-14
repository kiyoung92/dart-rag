// 답변 문장 숫자 검사 (D7, 워커 전용, 순수 함수).
// 문장 안의 숫자가 그 문장의 검증된 인용에 모두 나오지 않으면 경고(number_warning)를 단다. 문장은 버리지 않는다.
// - NFKC 로 전각 숫자 등을 반각으로 바꾼 뒤 /\d[\d,]*(?:\.\d+)?/ 로 숫자를 뽑는다
// - 정규형: 쉼표 제거, 앞자리 0 제거(0 하나는 남김), 소수부 끝 0 제거, 남은 '.' 제거
// - 한국어 큰 단위 합성 수: 숫자 바로 뒤(공백 1개 허용)에 조·억·만 이 붙고, 그런 조각이 공백만 사이에 두고
//   큰 단위부터 이어지면 한 덩어리로 본다 (예: "187조 9,673억", "1조 2,000억 5,000만", "35,000억").
//   덩어리의 값을 정확히(BigInt) 계산해 1·천·만·백만·억·조 단위로 나타낸 정규형들을 후보로 만든다
//   (예: "187조 9,673억" → 1879673000000000, …, 백만 단위 1879673000, 억 단위 1879673, 조 단위 187.9673).
//   반올림은 하지 않는다 — 나누어 떨어지지 않으면 소수 정규형 그대로다.
//   인용 쪽은 집합 세 개를 둔다: 숫자 조각 정규형 전체(fragments), 그중 큰 단위가 붙지 않은 조각
//   (plainFragments), 인용 덩어리의 정확한 값(composites, 1 단위 BigInt 합계 정규형만).
//   문장 덩어리(합성 수)는 (a) 단위 후보 중 하나가 plainFragments 에 있거나 (표 단위 일치: 5억 ↔ "500",
//   130조 1,282억 ↔ "1,301,282"), (b) 덩어리의 정확한 값이 composites 에 있을 때만 통과다
//   (1조 2,000억 ↔ "1.2조", 187조 9,673억 ↔ "1,879,673억").
//   단위가 다른 값끼리는 맞추지 않는다 — 인용 덩어리의 단위 후보나 단위가 붙은 인용 조각과 비교하면
//   500억 ↔ 5억(5억의 백만 단위 "500" = "500억"의 조각 "500"), 50억 ↔ 5,000만 같은 10배·100배 오류가
//   통과하기 때문이다
//   값 해석에 실패한 덩어리(소수 자릿수가 단위보다 긴 경우)는 숫자 조각이 모두 fragments 에 있어야 통과다
// - 단위가 없는 단독 숫자는 fragments 에만 비교한다 (종전 규칙). 인용 "5억원" 의 단위 후보 "500"(백만 단위)·
//   "50000"(만 단위)이 무관한 "500명"·"50,000명" 을 통과시키지 않게 하려는 것이다
// - 연도: 앞에 쉼표·소수점이 없는 4자리 19xx·20xx 숫자가 바로 뒤(공백 1개 허용)에 '년'(년도 포함)·'회계연도'·
//   '사업연도'가 오거나 바로 앞에 'FY' 가 있으면 연도로 본다. 연도는 인용 숫자, 질문의 숫자, 보고서 사업연도
//   (fiscal_period 앞 4자리), 인용·질문 안 점 날짜(YYYY.MM[.DD])의 연도 중 하나에 있으면 통과다
//   (인용 숫자 쪽은 fragments 만 본다)
// - 날짜(월·일, ADR-083): 쉼표·소수점 없는 1~2자리 단독 숫자(큰 단위 없음, 앞이 숫자·'.'·',' 가 아님)가
//   바로 뒤(공백 1개 허용)에 '월'이 오거나 "1~12월" 의 앞 숫자면 월(1~12), '일'이 오면 일(1~31)로 본다.
//   알려진 날짜는 (1) 인용·질문 안의 점·하이픈·슬래시 날짜 YYYY.MM / YYYY.MM.DD (월·일 두 자리, 앞이
//   숫자·'.'·',' 가 아님 — "2,025.12"·"2025.5" 는 날짜가 아니다)와 인용·질문 안의 한글 날짜("2025년 6월 30일",
//   "6월 30일", "2025년 6월", "6월")의 월·일·(월, 일) 쌍, (2) 보고서 사업기간(fiscal_period 'YYYY.MM')의 기말
//   월과 그 달의 말일 — 단, 그 문장의 인용 날짜(점 날짜와 한글 날짜) 중 기말 날짜와 어긋나는 것이 하나도
//   없을 때만 쓴다. 인용 날짜가 어긋난다는 것은 (a) 연도가 있고 연도.월이 fiscal_period 와 다르거나,
//   (b) 월이 기말 월과 다르거나, (c) 일이 있고 기말 월의 말일과 다른 것이다. 기말과 맞는 인용 날짜
//   ("2025.12", "2025.12.31", "2025년 12월 31일", "12월")는 막지 않는다 — 인용이 "2025.06.30 기준"·
//   "2025년 6월 30일 기준" 처럼 다른 기준일을 말하면 기말 날짜가 그것을 덮지 않게 하려는 것이다.
//   (3) 질문 안의 "6월 30일" 같은 월·일이다 (질문 날짜는 기말 날짜를 막지 않는다).
//   - 월 토큰 바로 뒤(공백 허용)에 일 토큰이 오는 "M월 D일" 쌍은 한 덩어리로 판정한다: 두 숫자가 모두 인용
//     숫자 조각에 있거나(종전 규칙), (M, D) 쌍이 알려진 날짜 하나(일까지 있는 인용·질문 점 날짜, 인용·질문의
//     "M월 D일", 허용될 때의 기말 날짜)와 같아야 통과다. 서로 다른 날짜의 월과 일을 섞어 맞추지 않는다
//     (인용 2024.03.31·2025.12.01 로 "3월 1일" 은 경고).
//   - 쌍이 아닌 단독 월·단독 일은 같은 성분이 알려진 날짜(위 1~3의 월 집합·일 집합)에 있으면 통과다.
//   날짜 성분은 날짜가 아닌 숫자("31명"·"12개월")를 통과시키지 않는다.
//   합성 수(조·억·만) 규칙은 그대로다. "30일간" 같은 기간도 일로 보지만 알려진 날짜의 일일 때만 통과한다
//   남은 보수적(경고) 경우: 문장 쪽 점 날짜("2025.12.31 기준" — 한국어 월·일 토큰이 아니라 조각 비교),
//   NFKC 가 '~' 로 바꾸지 않는 물결표(U+223C '∼', U+301C '〜')를 쓴 "1∼12월", 쉼표로 이은 월 목록("3월,12월"),
//   인용의 기간 시작 날짜("2025.01~2025.12", "1~12월" 의 1월)도 기말 월과 다른 인용 날짜라 기말 날짜를 막는다
// - 그 밖의 숫자(개수·비율 등)는 종전처럼 인용 숫자 조각(fragments)에 있어야 통과다 (보수적).
//   예: "약 35,000억 원" 과 인용 "35,000,016,135원" 은 여전히 경고 (3,500,000,000,000 ≠ 35,000,016,135)
// - 천·백 같은 작은 단위 합성("2천만")은 해석하지 않는다 (조각 숫자로만 비교 — 경고 쪽으로 보수적)

const NUMBER_RE = /\d[\d,]*(?:\.\d+)?/g;
/** 숫자 바로 뒤의 큰 단위 (공백 1개 허용) */
const UNIT_RE = /^\s?(조|억|만)/;
const UNIT_EXP: Record<string, number> = { 조: 12, 억: 8, 만: 4 };
/** 후보를 만드는 단위 지수: 1, 천, 만, 백만, 억, 조 (공시 표의 흔한 단위) */
const CANDIDATE_EXPS = [0, 3, 4, 6, 8, 12] as const;
const YEAR_RE = /^(?:19|20)\d{2}$/;
const YEAR_AFTER_RE = /^\s?(?:년|회계\s?연도|사업\s?연도)/;
const YEAR_BEFORE_RE = /FY\s?$/i;
/** 인용·질문 안의 점·하이픈·슬래시 날짜: YYYY.MM 또는 YYYY.MM.DD (월·일 두 자리) */
const DOTTED_DATE_RE =
  /(?<![\d.,])((?:19|20)\d{2})[.\-/](0[1-9]|1[0-2])(?:[.\-/](0[1-9]|[12]\d|3[01]))?(?!\d)/g;
/** "12월", "12 월" ("12개월" 은 아님) */
const MONTH_AFTER_RE = /^\s?월/;
/** "31일" */
const DAY_AFTER_RE = /^\s?일/;
/** 월 범위 약식의 앞 숫자: "1~12월", "1-12월" (NFKC 로 '～' → '~') */
const MONTH_RANGE_START_RE = /^\s?[~\-–]\s?\d{1,2}\s?월/;
/** "M월 D일" 쌍의 월 토큰과 일 토큰 사이 (공백 허용) */
const MONTH_DAY_GAP_RE = /^\s?월\s*$/;
/** "YYYY년 M월" 의 연도 토큰과 월 토큰 사이 (공백 허용) */
const YEAR_MONTH_GAP_RE = /^\s?년\s*$/;
/** 보고서 사업기간 'YYYY.MM' */
const FISCAL_PERIOD_RE = /^(\d{4})\.(0[1-9]|1[0-2])$/;

/** D7 의 추가 맥락 (연도·월·일 판정용) */
export interface NumberContext {
  /** 질문 원문 (정규화된 것) */
  question?: string | null;
  /** 보고서 사업연도 4자리 (fiscal_period 앞 4자리) */
  fiscalYear?: string | null;
  /** 보고서 사업기간 'YYYY.MM' (report.fiscal_period). 기말 월과 그 달의 말일을 날짜로 인정한다. 단, 인용 날짜
   *  (점 날짜·한글 날짜) 중 하나라도 기말과 어긋나면(연도가 있고 연도.월이 다름, 월이 다름, 일이 있고 말일과 다름)
   *  쓰지 않는다 */
  fiscalPeriod?: string | null;
}

/** 숫자 문자열 1개의 정규형 */
export function canonicalNumber(raw: string): string {
  let s = raw.replace(/,/g, '');
  let [int = '', frac = ''] = s.split('.');
  int = int.replace(/^0+(?=\d)/, '');
  frac = frac.replace(/0+$/, '');
  s = frac.length > 0 ? `${int}.${frac}` : int;
  return s;
}

/** 텍스트의 숫자 정규형 목록 (등장 순서, 중복 포함) */
export function extractNumbers(text: string): string[] {
  const normalized = text.normalize('NFKC');
  return (normalized.match(NUMBER_RE) ?? []).map(canonicalNumber);
}

/** 숫자 토큰 1개 (NFKC 텍스트 기준 위치) */
interface NumberToken {
  raw: string;
  canonical: string;
  start: number;
  end: number;
  /** 뒤에 붙은 큰 단위의 지수와 단위 끝 위치 */
  unitExp: number | null;
  unitEnd: number;
}

/** 숫자 묶음: 합성 수(단위 조각 1개 이상) 또는 단독 숫자 */
interface NumberGroup {
  tokens: NumberToken[];
  /** 합성 수면 값 후보 정규형, 아니면 빈 배열 */
  candidates: string[];
}

function tokenize(text: string): NumberToken[] {
  const out: NumberToken[] = [];
  for (const m of text.matchAll(NUMBER_RE)) {
    const start = m.index;
    const end = start + m[0].length;
    const unit = UNIT_RE.exec(text.slice(end));
    out.push({
      raw: m[0],
      canonical: canonicalNumber(m[0]),
      start,
      end,
      unitExp: unit ? UNIT_EXP[unit[1]!]! : null,
      unitEnd: unit ? end + unit[0].length : end,
    });
  }
  return out;
}

/** 정수부·소수부 정규형 문자열 × 10^exp 를 BigInt 로 (소수 자릿수가 exp 보다 길면 null) */
function scaled(canonical: string, exp: number): bigint | null {
  const [int = '0', frac = ''] = canonical.split('.');
  if (frac.length > exp) return null;
  return BigInt(`${int}${frac}`) * 10n ** BigInt(exp - frac.length);
}

/** 값(기본 단위)을 10^exp 단위로 나타낸 정규형 (반올림 없음) */
function inUnit(value: bigint, exp: number): string {
  if (exp === 0) return value.toString();
  const div = 10n ** BigInt(exp);
  const int = value / div;
  const rem = (value % div).toString().padStart(exp, '0').replace(/0+$/, '');
  return rem.length > 0 ? `${int}.${rem}` : int.toString();
}

/** 합성 수 값 후보 (조각 해석 실패 시 빈 배열) */
function compositeCandidates(tokens: readonly NumberToken[]): string[] {
  let total = 0n;
  for (const t of tokens) {
    if (t.unitExp === null) return [];
    const v = scaled(t.canonical, t.unitExp);
    if (v === null) return [];
    total += v;
  }
  return CANDIDATE_EXPS.map((e) => inUnit(total, e));
}

/** 토큰을 묶는다: 단위가 붙은 토큰이 공백만 사이에 두고 더 작은 단위로 이어지면 한 묶음 */
function groupTokens(text: string, tokens: readonly NumberToken[]): NumberGroup[] {
  const groups: NumberGroup[] = [];
  let cur: NumberToken[] = [];
  const flush = () => {
    if (cur.length > 0) groups.push({ tokens: cur, candidates: compositeCandidates(cur) });
    cur = [];
  };
  for (const t of tokens) {
    if (t.unitExp === null) {
      flush();
      groups.push({ tokens: [t], candidates: [] });
      continue;
    }
    const prev = cur.at(-1);
    const joinable =
      prev !== undefined &&
      prev.unitExp !== null &&
      t.unitExp < prev.unitExp &&
      /^\s*$/.test(text.slice(prev.unitEnd, t.start));
    if (!joinable) flush();
    cur.push(t);
  }
  flush();
  return groups;
}

function analyze(text: string): { normalized: string; groups: NumberGroup[] } {
  const normalized = text.normalize('NFKC');
  return { normalized, groups: groupTokens(normalized, tokenize(normalized)) };
}

/** 연도 토큰인가 (4자리 19xx·20xx + '년'·'회계연도'·'사업연도' 앞 또는 'FY' 뒤) */
function isYearToken(text: string, t: NumberToken): boolean {
  if (!YEAR_RE.test(t.raw)) return false;
  const before = text.slice(Math.max(0, t.start - 3), t.start);
  // "1,2025년"·"3.2025년" 처럼 더 긴 숫자의 일부는 연도가 아니다
  if (/[\d.,]$/.test(before)) return false;
  return YEAR_AFTER_RE.test(text.slice(t.end)) || YEAR_BEFORE_RE.test(before);
}

/** 월·일 날짜 성분인가 (1~2자리 단독 숫자 + '월'·'일' 앞, 또는 "1~12월" 의 앞 숫자) */
function datePartKind(text: string, t: NumberToken): 'month' | 'day' | null {
  if (!/^\d{1,2}$/.test(t.raw) || t.unitExp !== null) return null;
  const before = text.slice(Math.max(0, t.start - 1), t.start);
  // 앞이 숫자·'.'·',' 이면 날짜 성분으로 보지 않는다. "1.12월" 은 토큰화에서 이미 소수 한 덩어리라 여기까지
  // 오지 않으므로, 실제로 걸리는 것은 "3월,12월" 처럼 쉼표로 이은 월 목록의 뒤쪽 숫자다 — 그런 목록은
  // 날짜 면제를 받지 않고 종전처럼 조각 비교(경고 쪽으로 보수적)로 남긴다
  if (/[\d.,]$/.test(before)) return null;
  const v = Number(t.raw);
  const after = text.slice(t.end);
  if (v >= 1 && v <= 12 && (MONTH_AFTER_RE.test(after) || MONTH_RANGE_START_RE.test(after))) {
    return 'month';
  }
  if (v >= 1 && v <= 31 && DAY_AFTER_RE.test(after)) return 'day';
  return null;
}

/** month·day 가 "M월 D일" 쌍인가 (월 토큰 바로 뒤에 '월'·공백만 두고 일 토큰) */
function isMonthDayPair(text: string, month: NumberToken, day: NumberToken): boolean {
  return (
    datePartKind(text, month) === 'month' &&
    datePartKind(text, day) === 'day' &&
    MONTH_DAY_GAP_RE.test(text.slice(month.end, day.start))
  );
}

/** (월, 일) 쌍 키 (정규형) */
function pairKey(month: string, day: string): string {
  return `${month}/${day}`;
}

/** 알려진 날짜 성분 (정규형). pairs 는 한 날짜에서 나온 (월, 일) 쌍 */
interface DateParts {
  years: Set<string>;
  months: Set<string>;
  days: Set<string>;
  pairs: Set<string>;
}

/** 텍스트에서 찾은 월이 있는 날짜 1개 (정규형). 연도·일은 없을 수 있다 */
interface FoundDate {
  year: string | null;
  month: string;
  day: string | null;
}

/** 텍스트 안의 점·하이픈·슬래시 날짜 성분을 모은다. withKorean 이면 "2025년 6월 30일"·"6월 30일"·"6월" 같은
 *  한글 월·일도 모은다. 찾은 월이 있는 날짜 목록을 돌려준다 (기말 날짜와 어긋나는지 보는 데 쓴다) */
function collectDateParts(text: string, into: DateParts, withKorean: boolean): FoundDate[] {
  const normalized = text.normalize('NFKC');
  const found: FoundDate[] = [];
  for (const m of normalized.matchAll(DOTTED_DATE_RE)) {
    const year = canonicalNumber(m[1]!);
    const month = canonicalNumber(m[2]!);
    const day = m[3] !== undefined ? canonicalNumber(m[3]) : null;
    into.years.add(year);
    into.months.add(month);
    if (day !== null) {
      into.days.add(day);
      into.pairs.add(pairKey(month, day));
    }
    found.push({ year, month, day });
  }
  if (withKorean) {
    const tokens = tokenize(normalized);
    tokens.forEach((t, i) => {
      const kind = datePartKind(normalized, t);
      if (kind === 'day') into.days.add(t.canonical);
      if (kind !== 'month') return;
      into.months.add(t.canonical);
      // "2025년 6월" 처럼 바로 앞에 연도가 붙으면 그 연도를 날짜에 담는다
      const prev = tokens[i - 1];
      const year =
        prev !== undefined &&
        isYearToken(normalized, prev) &&
        YEAR_MONTH_GAP_RE.test(normalized.slice(prev.end, t.start))
          ? prev.canonical
          : null;
      const next = tokens[i + 1];
      let day: string | null = null;
      if (next !== undefined && isMonthDayPair(normalized, t, next)) {
        day = next.canonical;
        into.pairs.add(pairKey(t.canonical, day));
      }
      found.push({ year, month: t.canonical, day });
    });
  }
  return found;
}

/** 인용 날짜가 기말 날짜(연도, 월, 말일)와 어긋나는가 */
function conflictsWithPeriodEnd(d: FoundDate, year: string, month: string, day: string): boolean {
  if (d.year !== null && d.year !== year) return true;
  if (d.month !== month) return true;
  return d.day !== null && d.day !== day;
}

/** 인용·질문·사업기간에서 알려진 날짜 성분 */
function knownDateParts(quotes: readonly string[], context: NumberContext): DateParts {
  const parts: DateParts = {
    years: new Set(),
    months: new Set(),
    days: new Set(),
    pairs: new Set(),
  };
  // 인용 쪽 한글 날짜의 월·일은 이미 fragments 로 통과하지만, 기말 날짜와 어긋나는지 보려고 함께 모은다
  const quoteDates: FoundDate[] = [];
  for (const q of quotes) quoteDates.push(...collectDateParts(q, parts, true));
  if (context.question) collectDateParts(context.question, parts, true);
  const fp = context.fiscalPeriod ? FISCAL_PERIOD_RE.exec(context.fiscalPeriod) : null;
  if (fp) {
    const year = canonicalNumber(fp[1]!);
    const month = String(Number(fp[2]));
    // 기말 월의 말일 (Date.UTC 의 월은 0부터라 m 월의 0일 = m 월 말일)
    const day = String(new Date(Date.UTC(Number(fp[1]), Number(fp[2]), 0)).getUTCDate());
    // 기말 날짜는 인용 날짜 중 어긋나는 것이 없을 때만 쓴다 (인용의 다른 기준일을 기말 날짜가 덮지 않게)
    if (!quoteDates.some((d) => conflictsWithPeriodEnd(d, year, month, day))) {
      parts.months.add(month);
      parts.days.add(day);
      parts.pairs.add(pairKey(month, day));
    }
  }
  return parts;
}

/** 인용들의 숫자 집합: 조각 정규형 전체(fragments), 단위 없는 조각(plainFragments),
 *  합성 수의 정확한 값(composites, 1 단위)을 따로 둔다 */
interface QuoteNumbers {
  fragments: Set<string>;
  plainFragments: Set<string>;
  composites: Set<string>;
}

function availableNumbers(quotes: readonly string[]): QuoteNumbers {
  const fragments = new Set<string>();
  const plainFragments = new Set<string>();
  const composites = new Set<string>();
  for (const q of quotes) {
    for (const g of analyze(q).groups) {
      for (const t of g.tokens) {
        fragments.add(t.canonical);
        if (t.unitExp === null) plainFragments.add(t.canonical);
      }
      // 정확한 값(1 단위 후보 = BigInt 합계)만 넣는다
      const exact = g.candidates[0];
      if (exact !== undefined) composites.add(exact);
    }
  }
  return { fragments, plainFragments, composites };
}

/** 문장의 숫자 중 하나라도 인용들(연도·월·일은 질문·사업기간·인용 날짜 포함)의 숫자에 없으면 true */
export function numberWarning(
  statementText: string,
  quotes: readonly string[],
  context: NumberContext = {},
): boolean {
  const { normalized, groups } = analyze(statementText);
  if (groups.length === 0) return false;
  const { fragments, plainFragments, composites } = availableNumbers(quotes);
  let dateParts: DateParts | null = null;
  const dates = (): DateParts => {
    dateParts ??= knownDateParts(quotes, context);
    return dateParts;
  };
  let years: Set<string> | null = null;
  const knownYears = (): Set<string> => {
    if (years === null) {
      years = new Set(context.question ? extractNumbers(context.question) : []);
      if (context.fiscalYear) years.add(canonicalNumber(context.fiscalYear));
      // 인용·질문 안 점 날짜의 연도 ("2024.01~2024.12" → 2024)
      for (const y of dates().years) years.add(y);
    }
    return years;
  };
  // "M월 D일" 쌍: 월 묶음 위치 → 일 토큰 (일 묶음은 월 쪽에서 함께 판정한다)
  const pairDay = new Map<number, NumberToken>();
  const pairedDays = new Set<number>();
  groups.forEach((g, i) => {
    const next = groups[i + 1];
    if (g.tokens.length !== 1 || next === undefined || next.tokens.length !== 1) return;
    if (isMonthDayPair(normalized, g.tokens[0]!, next.tokens[0]!)) {
      pairDay.set(i, next.tokens[0]!);
      pairedDays.add(i + 1);
    }
  });
  return groups.some((g, i) => {
    if (pairedDays.has(i)) return false;
    const day = pairDay.get(i);
    if (day !== undefined) {
      // 쌍은 두 숫자가 모두 인용 조각에 있거나, (월, 일)이 알려진 날짜 하나와 같을 때만 통과
      const month = g.tokens[0]!;
      if (fragments.has(month.canonical) && fragments.has(day.canonical)) return false;
      return !dates().pairs.has(pairKey(month.canonical, day.canonical));
    }
    if (g.candidates.length > 0) {
      // 합성 수: (a) 단위 후보가 단위 없는 인용 조각에 있거나 (b) 정확한 값이 인용 합성 수의 정확한 값과 같으면 통과
      if (g.candidates.some((c) => plainFragments.has(c))) return false;
      if (composites.has(g.candidates[0]!)) return false;
      return true;
    }
    // 단독 숫자(또는 값 해석에 실패한 묶음): 숫자 조각이 모두 인용 조각에 있으면 통과 (종전 규칙)
    if (g.tokens.every((t) => fragments.has(t.canonical))) return false;
    // 단독 연도는 질문·사업연도에 있어도 통과
    if (g.tokens.length === 1) {
      const t = g.tokens[0]!;
      if (isYearToken(normalized, t) && knownYears().has(t.canonical)) return false;
      // 쌍이 아닌 단독 월·일은 알려진 날짜(인용·질문 날짜, 허용될 때의 사업기간 말)의 같은 성분이면 통과
      const kind = datePartKind(normalized, t);
      if (kind === 'month' && dates().months.has(t.canonical)) return false;
      if (kind === 'day' && dates().days.has(t.canonical)) return false;
    }
    return true;
  });
}

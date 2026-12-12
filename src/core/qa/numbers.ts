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
//   (fiscal_period 앞 4자리) 중 하나에 있으면 통과다 (인용 쪽은 fragments 만 본다)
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

/** D7 의 추가 맥락 (연도 판정용) */
export interface NumberContext {
  /** 질문 원문 (정규화된 것) */
  question?: string | null;
  /** 보고서 사업연도 4자리 (fiscal_period 앞 4자리) */
  fiscalYear?: string | null;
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

/** 문장의 숫자 중 하나라도 인용들(연도는 질문·사업연도 포함)의 숫자에 없으면 true */
export function numberWarning(
  statementText: string,
  quotes: readonly string[],
  context: NumberContext = {},
): boolean {
  const { normalized, groups } = analyze(statementText);
  if (groups.length === 0) return false;
  const { fragments, plainFragments, composites } = availableNumbers(quotes);
  let years: Set<string> | null = null;
  const knownYears = (): Set<string> => {
    if (years === null) {
      years = new Set(context.question ? extractNumbers(context.question) : []);
      if (context.fiscalYear) years.add(canonicalNumber(context.fiscalYear));
    }
    return years;
  };
  return groups.some((g) => {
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
    }
    return true;
  });
}

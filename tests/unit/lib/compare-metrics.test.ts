// P3-7/8/9/10/11/12 (단위): 재무 비교 엔진 — 고정 행·단위 변환·반올림, 비율 분모 규칙, 증감률 3×3 부호 행렬 × 3 지표,
// 영업이익 우선순위, 당기순이익 선택, 기준(auto/strict), 통화, 차이 열, -0 금지, 2^53 초과 정확성, 계정 키 부분집합
import { describe, expect, it } from 'vitest';
import { FIN_ACCOUNT_KEYS } from '@/core/financials/accounts';
import {
  COMPARE_ACCOUNT_KEYS,
  COMPARE_ROWS,
  buildCompareTable,
  selectorSlotProblem,
  type CompareCell,
  type CompareColumn,
  type CompareCompanyColumn,
  type CompareDataDTO,
  type CompareFsDiv,
  type CompareTableView,
} from '@/lib/compare-metrics';
import {
  formatAmount,
  formatAmountBig,
  formatInteger,
  formatPercentPointTenths,
  formatPercentTenths,
  formatPeriodEnd,
  formatTenths,
  parseAmount,
  percentTenths,
  roundDivHalfAwayFromZero,
  unitLabel,
} from '@/lib/compare-format';
import {
  DEFAULT_COMPARE_QUERY,
  type CompareBasis,
  type CompareQueryShape,
  type CompareUnit,
} from '@/lib/compare-query';

// ---------------------------------------------------------------------------
// 픽스처 빌더
// ---------------------------------------------------------------------------

const A = '00000001';
const B = '00000002';

interface PeriodSpec {
  fs?: CompareFsDiv;
  currency?: string;
  periodEnd?: string | null;
  rceptNo?: string;
  kind?: 'filing' | 'dart';
  /** 계정 키 → 원 단위 정확 정수 문자열 (null = 값 없음) */
  v?: Record<string, string | null>;
  /** 계정 키 → 원문 계정명 */
  nm?: Record<string, string>;
}

interface Spec {
  years?: number[];
  loading?: boolean;
  /** 회사별 사실 */
  facts?: Record<string, Record<number, PeriodSpec[]>>;
  companies?: Array<{ corpCode: string; corpName: string; hasData?: boolean }>;
  quickPicks?: Array<{ corpCode: string; corpName: string }>;
}

function data(spec: Spec): CompareDataDTO {
  const years = spec.years ?? [2025, 2024];
  const companies = (
    spec.companies ?? [
      { corpCode: A, corpName: '가나다' },
      { corpCode: B, corpName: '라마바' },
    ]
  ).map((c) => ({
    corpCode: c.corpCode,
    corpName: c.corpName,
    stockCode: null,
    corpCls: null,
    hasData: c.hasData ?? true,
  }));
  const periods: CompareDataDTO['periods'] = [];
  const values: CompareDataDTO['values'] = [];
  for (const [corpCode, byYear] of Object.entries(spec.facts ?? {})) {
    for (const [yearStr, list] of Object.entries(byYear)) {
      const bsnsYear = Number(yearStr);
      for (const p of list) {
        const fsDiv = p.fs ?? 'CFS';
        const rceptNo = p.rceptNo ?? `${bsnsYear + 1}0301${corpCode.slice(-6)}`;
        const kind = p.kind ?? 'dart';
        periods.push({
          corpCode,
          bsnsYear,
          fsDiv,
          currency: p.currency ?? 'KRW',
          periodEnd: p.periodEnd === undefined ? `${bsnsYear}-12-31` : p.periodEnd,
          rceptNo,
          sourceHref:
            kind === 'filing' ? `/filings/${rceptNo}` : `https://dart.example/view?r=${rceptNo}`,
          sourceKind: kind,
        });
        for (const [accountKey, amount] of Object.entries(p.v ?? {})) {
          values.push({
            corpCode,
            bsnsYear,
            fsDiv,
            accountKey,
            accountNm: p.nm?.[accountKey] ?? accountKey,
            amount,
          });
        }
      }
    }
  }
  return {
    years,
    loading: spec.loading ?? false,
    companies,
    periods,
    values,
    quickPicks: spec.quickPicks ?? [],
  };
}

function query(over: Partial<CompareQueryShape> = {}): CompareQueryShape {
  return { ...DEFAULT_COMPARE_QUERY, a: A, b: B, ...over };
}

function build(spec: Spec, q: Partial<CompareQueryShape> = {}): CompareTableView {
  return buildCompareTable(data(spec), query(q), []);
}

const colIndex = (v: CompareTableView, pred: (c: CompareColumn) => boolean) =>
  v.columns.findIndex(pred);

/** 행 key 와 (연도, 회사 코드) 로 셀 */
function cell(v: CompareTableView, rowKey: string, year: number, corp: string): CompareCell {
  const i = colIndex(v, (c) => c.kind === 'company' && c.year === year && c.corpCode === corp);
  expect(i, `열 없음: ${year}/${corp}`).toBeGreaterThanOrEqual(0);
  const row = v.rows.find((r) => r.key === rowKey);
  expect(row, `행 없음: ${rowKey}`).toBeDefined();
  return row!.cells[i]!;
}

function diffCell(v: CompareTableView, rowKey: string): CompareCell {
  const i = colIndex(v, (c) => c.kind === 'diff');
  expect(i, '차이 열 없음').toBeGreaterThanOrEqual(0);
  return v.rows.find((r) => r.key === rowKey)!.cells[i]!;
}

const text = (c: CompareCell) => c.text;
const reasonOf = (c: CompareCell) => (c.kind === 'empty' ? c.reason : null);

// ---------------------------------------------------------------------------
// 포맷터
// ---------------------------------------------------------------------------

describe('compare-format: 정확한 BigInt 반올림·표시', () => {
  it('roundDivHalfAwayFromZero: 0 에서 먼 쪽으로 (양수·음수 대칭)', () => {
    expect(roundDivHalfAwayFromZero(5n, 10n)).toBe(1n);
    expect(roundDivHalfAwayFromZero(-5n, 10n)).toBe(-1n);
    expect(roundDivHalfAwayFromZero(4n, 10n)).toBe(0n);
    expect(roundDivHalfAwayFromZero(-4n, 10n)).toBe(0n);
    expect(roundDivHalfAwayFromZero(15n, 10n)).toBe(2n);
    expect(roundDivHalfAwayFromZero(-15n, 10n)).toBe(-2n);
    expect(roundDivHalfAwayFromZero(25n, 10n)).toBe(3n); // 은행가 반올림(2)이 아니다
    expect(roundDivHalfAwayFromZero(-25n, 10n)).toBe(-3n);
    expect(roundDivHalfAwayFromZero(10n, 10n)).toBe(1n);
    expect(roundDivHalfAwayFromZero(0n, 7n)).toBe(0n);
  });

  it('roundDivHalfAwayFromZero: 분모가 음수여도 부호를 올바르게 처리한다', () => {
    expect(roundDivHalfAwayFromZero(5n, -10n)).toBe(-1n);
    expect(roundDivHalfAwayFromZero(-5n, -10n)).toBe(1n);
    expect(roundDivHalfAwayFromZero(4n, -10n)).toBe(0n);
  });

  it('roundDivHalfAwayFromZero: 분모 0 은 RangeError', () => {
    expect(() => roundDivHalfAwayFromZero(1n, 0n)).toThrow(RangeError);
  });

  it('억원: 0.1억(1천만 원) 단위, 경계 ±5백만 원은 0 에서 먼 쪽', () => {
    expect(formatAmountBig(5_000_000n, 'eok')).toBe('0.1');
    expect(formatAmountBig(4_999_999n, 'eok')).toBe('0.0');
    expect(formatAmountBig(-5_000_000n, 'eok')).toBe('-0.1');
    expect(formatAmountBig(-4_999_999n, 'eok')).toBe('0.0');
    expect(formatAmountBig(15_000_000n, 'eok')).toBe('0.2');
    expect(formatAmountBig(25_000_000n, 'eok')).toBe('0.3');
    expect(formatAmountBig(-25_000_000n, 'eok')).toBe('-0.3');
  });

  it('억원: 자릿수 구분과 일반 값', () => {
    expect(formatAmountBig(333_605_938_000_000n, 'eok')).toBe('3,336,059.4');
    expect(formatAmountBig(100_000_000n, 'eok')).toBe('1.0');
    expect(formatAmountBig(0n, 'eok')).toBe('0.0');
    expect(formatAmountBig(-30_000_000n, 'eok')).toBe('-0.3');
    expect(formatAmountBig(-300_000_000n, 'eok')).toBe('-3.0');
  });

  it('백만원: 정수, 경계 ±500,000 원은 0 에서 먼 쪽', () => {
    expect(formatAmountBig(500_000n, 'mil')).toBe('1');
    expect(formatAmountBig(499_999n, 'mil')).toBe('0');
    expect(formatAmountBig(-500_000n, 'mil')).toBe('-1');
    expect(formatAmountBig(-499_999n, 'mil')).toBe('0');
    expect(formatAmountBig(1_234_567_890n, 'mil')).toBe('1,235');
  });

  it('원: 정확한 정수, 자릿수 구분', () => {
    expect(formatAmountBig(1_234_567n, 'won')).toBe('1,234,567');
    expect(formatAmountBig(-1_234_567n, 'won')).toBe('-1,234,567');
    expect(formatAmountBig(0n, 'won')).toBe('0');
  });

  it('-0 금지: 반올림 결과가 0 이면 어떤 단위에서도 부호가 없다', () => {
    const smallNegatives = [-1n, -400_000n, -499_999n];
    for (const v of smallNegatives) {
      expect(formatAmountBig(v, 'eok')).toBe('0.0');
      expect(formatAmountBig(v, 'mil', true)).toBe('0');
    }
    // 억원에서 -4,999,999 원도 0.0 (경계 아래)
    expect(formatAmountBig(-4_999_999n, 'eok', true)).toBe('0.0');
    expect(formatAmountBig(-400_000n, 'eok')).toBe('0.0');
    expect(formatAmountBig(-400_000n, 'mil')).toBe('0');
    expect(formatTenths(0n)).toBe('0.0');
    expect(formatTenths(0n, true)).toBe('0.0'); // 0 은 + 도 붙이지 않는다
    expect(formatInteger(0n, true)).toBe('0');
    expect(formatPercentTenths(0n)).toBe('0.0%');
    expect(formatPercentTenths(0n, true)).toBe('0.0%');
    expect(formatPercentPointTenths(0n)).toBe('0.0%p');
  });

  it('부호는 ASCII 하이픈(-)이고 유니코드 마이너스(−)가 아니다', () => {
    const out = [
      formatAmountBig(-123_456_789_000n, 'eok'),
      formatAmountBig(-5_000_000_000n, 'mil'),
      formatAmountBig(-1n * 10n ** 12n, 'won'),
      formatPercentTenths(-123n),
      formatPercentPointTenths(-5n),
    ];
    for (const s of out) {
      expect(s.startsWith('-')).toBe(true);
      expect(s).not.toContain('−');
    }
  });

  it('signed: 양수에만 +, 음수는 -, 0 은 부호 없음', () => {
    expect(formatAmountBig(100_000_000n, 'eok', true)).toBe('+1.0');
    expect(formatAmountBig(-100_000_000n, 'eok', true)).toBe('-1.0');
    expect(formatAmountBig(0n, 'eok', true)).toBe('0.0');
    expect(formatPercentTenths(123n, true)).toBe('+12.3%');
    expect(formatPercentTenths(-40n, true)).toBe('-4.0%');
    expect(formatPercentPointTenths(5n)).toBe('+0.5%p');
    expect(formatPercentPointTenths(-1234n)).toBe('-123.4%p');
  });

  it('2^53 을 넘는 값도 정확하다 (실데이터 최대 122,129,876,850,000,000)', () => {
    const big = 122_129_876_850_000_000n;
    expect(big > BigInt(Number.MAX_SAFE_INTEGER)).toBe(true);
    expect(formatAmountBig(big, 'won')).toBe('122,129,876,850,000,000');
    expect(formatAmountBig(big, 'eok')).toBe('1,221,298,768.5');
    expect(formatAmountBig(big, 'mil')).toBe('122,129,876,850');
    // Number 로 바꾸면 달라지는 값: 2^53 + 1
    const odd = 9_007_199_254_740_993n;
    expect(formatAmountBig(odd, 'won')).toBe('9,007,199,254,740,993');
    expect(BigInt(Number(odd))).not.toBe(odd); // Number 로 바꾸면 값이 달라진다 (정확성은 BigInt 로만)
    expect(formatAmountBig(-odd, 'won')).toBe('-9,007,199,254,740,993');
  });

  it('parseAmount: 정수 문자열만 받고 그 밖은 null (소수·지수·공백만·빈 문자열)', () => {
    expect(parseAmount('123')).toBe(123n);
    expect(parseAmount('-123')).toBe(-123n);
    expect(parseAmount(' 7 ')).toBe(7n);
    expect(parseAmount('0')).toBe(0n);
    expect(parseAmount('122129876850000000')).toBe(122_129_876_850_000_000n);
    for (const bad of ['', ' ', '1.5', '1e9', 'NaN', 'Infinity', '--1', '+1', '1,000', '١٢٣']) {
      expect(parseAmount(bad), bad).toBeNull();
    }
    expect(parseAmount(null)).toBeNull();
    expect(parseAmount(undefined)).toBeNull();
  });

  it('formatAmount: null 은 null, 문자열은 단위 변환', () => {
    expect(formatAmount(null, 'eok')).toBeNull();
    expect(formatAmount('abc', 'eok')).toBeNull();
    expect(formatAmount('100000000', 'eok')).toBe('1.0');
  });

  it('percentTenths: 0 에서 먼 쪽 반올림, 정확한 BigInt', () => {
    expect(percentTenths(1n, 3n)).toBe(333n); // 33.333…% → 33.3
    expect(percentTenths(2n, 3n)).toBe(667n); // 66.666…% → 66.7
    expect(percentTenths(-1n, 3n)).toBe(-333n);
    expect(percentTenths(5n, 1000n)).toBe(5n); // 0.5% 정확
    expect(percentTenths(1n, 2000n)).toBe(1n); // 0.05% → 0.1 (half away)
    expect(percentTenths(-1n, 2000n)).toBe(-1n);
    expect(percentTenths(1n, 4000n)).toBe(0n); // 0.025% → 0.0
    // 2^53 초과 피연산자
    const big = 122_129_876_850_000_000n;
    expect(percentTenths(big, big)).toBe(1000n);
    expect(percentTenths(big, big * 2n)).toBe(500n);
  });

  it('unitLabel: 원화는 한글 단위, 외화는 통화 코드를 붙인다', () => {
    expect(unitLabel('eok')).toBe('억원');
    expect(unitLabel('mil')).toBe('백만원');
    expect(unitLabel('won')).toBe('원');
    expect(unitLabel('eok', 'KRW')).toBe('억원');
    expect(unitLabel('eok', 'USD')).toBe('억 USD');
    expect(unitLabel('mil', 'USD')).toBe('백만 USD');
    expect(unitLabel('won', 'USD')).toBe('USD');
  });

  it('formatPeriodEnd: YYYY-MM-DD → YYYY.MM.DD, 그 밖은 null', () => {
    expect(formatPeriodEnd('2025-12-31')).toBe('2025.12.31');
    expect(formatPeriodEnd('2025-3-1')).toBeNull();
    expect(formatPeriodEnd(null)).toBeNull();
    expect(formatPeriodEnd('')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 계정 키·고정 행
// ---------------------------------------------------------------------------

describe('계정 키·고정 행 (P3-7)', () => {
  it('COMPARE_ACCOUNT_KEYS 13개는 FIN_ACCOUNT_KEYS 의 부분집합이고 중복이 없다 (웹/워커 키 드리프트 방지)', () => {
    expect(COMPARE_ACCOUNT_KEYS).toHaveLength(13);
    expect(new Set(COMPARE_ACCOUNT_KEYS).size).toBe(13);
    const all = new Set<string>(FIN_ACCOUNT_KEYS);
    for (const k of COMPARE_ACCOUNT_KEYS) expect(all.has(k), k).toBe(true);
  });

  it('net_income_secondary 는 읽지 않는다 (U1)', () => {
    expect((COMPARE_ACCOUNT_KEYS as readonly string[]).includes('net_income_secondary')).toBe(
      false,
    );
  });

  it('고정 21행이 정해진 순서다: 금액 12, 증감률 3, 비율 6', () => {
    expect(COMPARE_ROWS.map((r) => r.label)).toEqual([
      '매출액',
      '영업이익',
      '당기순이익',
      '자산총계',
      '유동자산',
      '비유동자산',
      '부채총계',
      '유동부채',
      '비유동부채',
      '자본총계',
      '자본금',
      '이익잉여금',
      '매출액 증감률',
      '영업이익 증감률',
      '당기순이익 증감률',
      '영업이익률',
      '순이익률',
      '부채비율',
      '유동비율',
      '자기자본비율',
      'ROE (기말 자본)',
    ]);
    expect(COMPARE_ROWS.filter((r) => r.kind === 'amount')).toHaveLength(12);
    expect(COMPARE_ROWS.filter((r) => r.kind === 'yoy')).toHaveLength(3);
    expect(COMPARE_ROWS.filter((r) => r.kind === 'ratio')).toHaveLength(6);
  });

  it('증감률·비율 행은 산식 문구가 있고 금액 행은 없다 (D2: UI 에 산식 표시)', () => {
    for (const r of COMPARE_ROWS) {
      if (r.kind === 'amount') expect(r.formula).toBeNull();
      else expect(r.formula && r.formula.length > 0, r.key).toBe(true);
    }
    const v = build({ facts: { [A]: { 2025: [{ v: { revenue: '1' } }] } } });
    expect(v.formulas).toHaveLength(9);
  });

  it('뷰 모델의 행 순서·그룹은 COMPARE_ROWS 와 같고 모든 행의 셀 수가 열 수와 같다', () => {
    const v = build({
      facts: {
        [A]: { 2025: [{ v: { revenue: '100' } }], 2024: [{ v: { revenue: '50' } }] },
        [B]: { 2025: [{ v: { revenue: '200' } }] },
      },
    });
    expect(v.rows.map((r) => r.key)).toEqual(COMPARE_ROWS.map((r) => r.key));
    for (const r of v.rows) expect(r.cells).toHaveLength(v.columns.length);
    expect(v.rows.map((r) => r.group)).toEqual(COMPARE_ROWS.map((r) => r.group));
  });
});

// ---------------------------------------------------------------------------
// 열 구성: 연도 우선(year-major), 차이 열, 헤더 정보
// ---------------------------------------------------------------------------

describe('열 구성 (P3-7 연도 우선 배치)', () => {
  const spec: Spec = {
    years: [2024, 2025], // 입력 순서와 무관하게 최신 순
    facts: {
      [A]: {
        2025: [{ v: { revenue: '100' }, periodEnd: '2025-12-31' }],
        2024: [{ v: { revenue: '90' }, periodEnd: '2024-12-31' }],
      },
      [B]: {
        2025: [{ v: { revenue: '200' }, periodEnd: '2025-03-31' }],
        2024: [{ v: { revenue: '150' }, periodEnd: '2024-03-31' }],
      },
    },
  };

  it('연도 최신 순 → 연도 안에서 A, B 순, 최신 연도 뒤에만 차이 열', () => {
    const v = build(spec);
    expect(v.years).toEqual([2025, 2024]);
    expect(v.columns.map((c) => c.key)).toEqual([
      `2025-${A}`,
      `2025-${B}`,
      '2025-diff',
      `2024-${A}`,
      `2024-${B}`,
    ]);
    expect(v.yearGroups).toEqual([
      { year: 2025, span: 3 },
      { year: 2024, span: 2 },
    ]);
    expect(v.showTable).toBe(true);
  });

  it('결산일 라벨·12월 아님 표시·같은 연도 결산일이 다르면 각주', () => {
    const v = build(spec);
    const cols = v.columns.filter((c): c is CompareCompanyColumn => c.kind === 'company');
    const a25 = cols.find((c) => c.corpCode === A && c.year === 2025)!;
    const b25 = cols.find((c) => c.corpCode === B && c.year === 2025)!;
    expect(a25.periodEndLabel).toBe('2025.12.31 결산');
    expect(a25.nonDecember).toBe(false);
    expect(b25.periodEndLabel).toBe('2025.03.31 결산');
    expect(b25.nonDecember).toBe(true);
    expect(v.footnotes.some((f) => f.includes('2025') && f.includes('결산일이 다릅니다'))).toBe(
      true,
    );
  });

  it('출처 링크: 저장된 공시는 /filings, 아니면 DART, 접근 가능한 이름', () => {
    const v = build({
      facts: {
        [A]: { 2025: [{ v: { revenue: '1' }, kind: 'filing', rceptNo: '20260301000001' }] },
        [B]: { 2025: [{ v: { revenue: '1' }, kind: 'dart', rceptNo: '20260301000002' }] },
      },
      years: [2025],
    });
    const cols = v.columns.filter((c): c is CompareCompanyColumn => c.kind === 'company');
    const a = cols.find((c) => c.corpCode === A)!;
    const b = cols.find((c) => c.corpCode === B)!;
    expect(a.source).toEqual({
      href: '/filings/20260301000001',
      kind: 'filing',
      external: false,
      rceptNo: '20260301000001',
      text: '보기',
      ariaLabel: '가나다 2025 사업보고서 출처',
    });
    expect(b.source).toMatchObject({
      kind: 'dart',
      external: true,
      ariaLabel: '라마바 2025 사업보고서 출처',
    });
    expect(b.source!.href).toContain('20260301000002');
  });

  it('데이터가 없는 연도 열은 기준·통화·출처가 null 이고 모든 셀이 데이터 없음', () => {
    const v = build({
      years: [2025, 2024],
      facts: {
        [A]: { 2025: [{ v: { revenue: '100' } }], 2024: [{ v: { revenue: '90' } }] },
        [B]: { 2025: [{ v: { revenue: '200' } }] },
      },
    });
    const b24 = v.columns.find(
      (c): c is CompareCompanyColumn => c.kind === 'company' && c.year === 2024 && c.slot === 'b',
    )!;
    expect(b24).toMatchObject({ fsDiv: null, basisLabel: null, currency: null, source: null });
    for (const r of v.rows) {
      const c = cell(v, r.key, 2024, B);
      expect(c.kind, r.key).toBe('empty');
      if (c.kind === 'empty') expect(c.reason, r.key).toBe('missing');
    }
  });
});

// ---------------------------------------------------------------------------
// 금액 행·단위 (P3-7)
// ---------------------------------------------------------------------------

describe('금액 행과 단위 변환 (P3-7)', () => {
  const spec: Spec = {
    years: [2025],
    facts: {
      [A]: {
        2025: [
          {
            v: {
              revenue: '333605938000000',
              total_assets: '122129876850000000', // 2^53 초과
              net_income: '-400000',
            },
          },
        ],
      },
    },
  };

  it('억원(기본): 소수 첫째 자리', () => {
    const v = build(spec, { b: null });
    expect(text(cell(v, 'revenue', 2025, A))).toBe('3,336,059.4');
    expect(text(cell(v, 'total_assets', 2025, A))).toBe('1,221,298,768.5');
    expect(text(cell(v, 'net_income', 2025, A))).toBe('0.0'); // -0 아님
    expect(v.unitLabel).toBe('억원');
  });

  it('백만원: 정수', () => {
    const v = build(spec, { b: null, unit: 'mil' });
    expect(text(cell(v, 'revenue', 2025, A))).toBe('333,605,938');
    expect(text(cell(v, 'net_income', 2025, A))).toBe('0');
    expect(v.unitLabel).toBe('백만원');
  });

  it('원: 2^53 초과 값도 정확', () => {
    const v = build(spec, { b: null, unit: 'won' });
    expect(text(cell(v, 'revenue', 2025, A))).toBe('333,605,938,000,000');
    expect(text(cell(v, 'total_assets', 2025, A))).toBe('122,129,876,850,000,000');
    expect(text(cell(v, 'net_income', 2025, A))).toBe('-400,000');
  });

  it('음수 금액은 negative=true 이고 텍스트에 - 가 있다 (색만으로 구분하지 않음)', () => {
    const v = build(spec, { b: null, unit: 'won' });
    const c = cell(v, 'net_income', 2025, A);
    expect(c).toMatchObject({ kind: 'value', negative: true });
    expect(c.text.startsWith('-')).toBe(true);
  });

  it('값 0 은 "0" 값이고 데이터 없음이 아니다 (P3-11: 없음을 0 으로 표시하지 않는다)', () => {
    const v = build(
      { years: [2025], facts: { [A]: { 2025: [{ v: { revenue: '0', total_assets: null } }] } } },
      { b: null, unit: 'won' },
    );
    expect(cell(v, 'revenue', 2025, A)).toMatchObject({ kind: 'value', text: '0' });
    const missing = cell(v, 'total_assets', 2025, A);
    expect(missing).toMatchObject({ kind: 'empty', reason: 'missing', text: '—' });
    // 계정 행 자체가 없는 경우도 같다
    expect(cell(v, 'capital_stock', 2025, A)).toMatchObject({ kind: 'empty', reason: 'missing' });
  });

  it('empty 셀의 sr 라벨은 "데이터 없음"이고 missing 은 보이는 사유가 없다', () => {
    const v = build({ years: [2025], facts: { [A]: { 2025: [{ v: {} }] } } }, { b: null });
    const c = cell(v, 'revenue', 2025, A);
    expect(c).toMatchObject({ kind: 'empty', srLabel: '데이터 없음', reasonShort: null });
  });

  it('잘못된 형식의 금액 문자열은 값 없음으로 취급한다 (NaN 이 나오지 않는다)', () => {
    const v = build(
      { years: [2025], facts: { [A]: { 2025: [{ v: { revenue: '1.5e9', net_income: 'abc' } }] } } },
      { b: null },
    );
    expect(cell(v, 'revenue', 2025, A).kind).toBe('empty');
    expect(cell(v, 'net_income', 2025, A).kind).toBe('empty');
  });

  it('외화 열은 단위 라벨에 통화가 붙는다', () => {
    const v = build(
      {
        years: [2025],
        facts: { [A]: { 2025: [{ currency: 'USD', v: { revenue: '6180000000' } }] } },
      },
      { b: null },
    );
    const col = v.columns[0] as CompareCompanyColumn;
    expect(col.unitLabel).toBe('억 USD');
    expect(col.currencyBadge).toBe('USD');
    expect(text(cell(v, 'revenue', 2025, A))).toBe('61.8');
  });
});

// ---------------------------------------------------------------------------
// 영업이익 우선순위 (U2), 당기순이익 선택 (U1)
// ---------------------------------------------------------------------------

describe('영업이익 원문 계정 선택 (U2)', () => {
  const op = (v: CompareTableView) => cell(v, 'operating_income', 2025, A);

  it('operating_income_loss 값이 있으면 그것을 쓴다 (둘 다 있을 때 loss 우선) + 각주', () => {
    const v = build(
      {
        years: [2025],
        facts: {
          [A]: {
            2025: [
              {
                v: { operating_income: '102132100000000', operating_income_loss: '39702500000000' },
              },
            ],
          },
        },
      },
      { b: null },
    );
    expect(text(op(v))).toBe('397,025.0');
    expect(v.footnotes).toEqual(["※ 가나다 2025: 원문 계정 '영업이익(손실)' 사용"]);
  });

  it('loss 만 있어도 사용하고 각주', () => {
    const v = build(
      { years: [2025], facts: { [A]: { 2025: [{ v: { operating_income_loss: '500000000' } }] } } },
      { b: null },
    );
    expect(text(op(v))).toBe('5.0');
    expect(v.footnotes).toHaveLength(1);
  });

  it('loss 가 null 금액이면 operating_income 으로 대체하고 각주는 없다', () => {
    const v = build(
      {
        years: [2025],
        facts: {
          [A]: { 2025: [{ v: { operating_income_loss: null, operating_income: '300000000' } }] },
        },
      },
      { b: null },
    );
    expect(text(op(v))).toBe('3.0');
    expect(v.footnotes).toEqual([]);
  });

  it('operating_income 만 있으면 그것을 쓰고 각주 없음', () => {
    const v = build(
      { years: [2025], facts: { [A]: { 2025: [{ v: { operating_income: '300000000' } }] } } },
      { b: null },
    );
    expect(text(op(v))).toBe('3.0');
    expect(v.footnotes).toEqual([]);
  });

  it('둘 다 null 금액이면 데이터 없음', () => {
    const v = build(
      {
        years: [2025],
        facts: {
          [A]: { 2025: [{ v: { operating_income_loss: null, operating_income: null } }] },
        },
      },
      { b: null },
    );
    expect(op(v)).toMatchObject({ kind: 'empty', reason: 'missing' });
  });

  it('각주는 회사별로 연도를 묶고 최신 순으로 적는다', () => {
    const loss = { v: { operating_income_loss: '100000000' } };
    const v = build(
      {
        years: [2025, 2024, 2023],
        facts: { [A]: { 2023: [loss], 2025: [loss], 2024: [loss] } },
      },
      { b: null },
    );
    expect(v.footnotes).toEqual(["※ 가나다 2025·2024·2023: 원문 계정 '영업이익(손실)' 사용"]);
  });

  it('영업이익률·증감률도 해석된 영업이익(loss 우선)을 쓴다', () => {
    const v = build(
      {
        years: [2025, 2024],
        facts: {
          [A]: {
            2025: [
              { v: { revenue: '1000', operating_income: '900', operating_income_loss: '100' } },
            ],
            2024: [{ v: { operating_income_loss: '50' } }],
          },
        },
      },
      { b: null, unit: 'won' },
    );
    expect(text(cell(v, 'operating_margin', 2025, A))).toBe('10.0%');
    expect(text(cell(v, 'operating_income_yoy', 2025, A))).toBe('+100.0%');
  });
});

describe('당기순이익 선택 (U1)', () => {
  it('net_income 만 쓴다: net_income_secondary 가 달라도 무시', () => {
    const v = build(
      {
        years: [2025],
        facts: {
          [A]: { 2025: [{ v: { net_income: '300000000', net_income_secondary: '999999999999' } }] },
        },
      },
      { b: null },
    );
    expect(text(cell(v, 'net_income', 2025, A))).toBe('3.0');
  });

  it('net_income 이 없으면 secondary 가 있어도 데이터 없음', () => {
    const v = build(
      { years: [2025], facts: { [A]: { 2025: [{ v: { net_income_secondary: '300000000' } }] } } },
      { b: null },
    );
    expect(cell(v, 'net_income', 2025, A)).toMatchObject({ kind: 'empty', reason: 'missing' });
  });
});

// ---------------------------------------------------------------------------
// 비율 (P3-8)
// ---------------------------------------------------------------------------

describe('비율 산식과 분모 규칙 (P3-8)', () => {
  /** 단일 회사·단일 연도 값에서 비율 셀 */
  function ratio(key: string, values: Record<string, string | null>): CompareCell {
    const v = build({ years: [2025], facts: { [A]: { 2025: [{ v: values }] } } }, { b: null });
    return cell(v, key, 2025, A);
  }

  describe('영업이익률 = 영업이익 ÷ 매출액 × 100', () => {
    it('정상 계산, 음수 영업이익은 음수 %', () => {
      expect(text(ratio('operating_margin', { operating_income: '131', revenue: '1000' }))).toBe(
        '13.1%',
      );
      expect(text(ratio('operating_margin', { operating_income: '-50', revenue: '1000' }))).toBe(
        '-5.0%',
      );
      expect(text(ratio('operating_margin', { operating_income: '0', revenue: '1000' }))).toBe(
        '0.0%',
      );
    });
    it('매출액 없음 → 데이터 없음, 0 → 분모 0, 음수 → 분모 음수', () => {
      expect(reasonOf(ratio('operating_margin', { operating_income: '1' }))).toBe('missing');
      expect(reasonOf(ratio('operating_margin', { operating_income: '1', revenue: null }))).toBe(
        'missing',
      );
      expect(reasonOf(ratio('operating_margin', { operating_income: '1', revenue: '0' }))).toBe(
        'zero_denominator',
      );
      expect(reasonOf(ratio('operating_margin', { operating_income: '1', revenue: '-5' }))).toBe(
        'negative_denominator',
      );
    });
    it('분자 없음 → 데이터 없음 (분모가 0 이어도 분자 없음이 우선)', () => {
      expect(reasonOf(ratio('operating_margin', { revenue: '1000' }))).toBe('missing');
      expect(reasonOf(ratio('operating_margin', { revenue: '0' }))).toBe('missing');
    });
  });

  describe('순이익률 = 당기순이익 ÷ 매출액 × 100', () => {
    it('정상·음수', () => {
      expect(text(ratio('net_margin', { net_income: '123', revenue: '1000' }))).toBe('12.3%');
      expect(text(ratio('net_margin', { net_income: '-1', revenue: '3' }))).toBe('-33.3%');
    });
    it('분모 규칙', () => {
      expect(reasonOf(ratio('net_margin', { net_income: '1', revenue: '0' }))).toBe(
        'zero_denominator',
      );
      expect(reasonOf(ratio('net_margin', { net_income: '1', revenue: '-1' }))).toBe(
        'negative_denominator',
      );
      expect(reasonOf(ratio('net_margin', { net_income: '1' }))).toBe('missing');
    });
  });

  describe('부채비율 = 부채총계 ÷ 자본총계 × 100', () => {
    it('정상 (100% 초과 가능)', () => {
      expect(text(ratio('debt_ratio', { total_liabilities: '299', total_equity: '1000' }))).toBe(
        '29.9%',
      );
      expect(text(ratio('debt_ratio', { total_liabilities: '7321', total_equity: '1000' }))).toBe(
        '732.1%',
      );
    });
    it('자본 0 → 분모 0, 자본 음수 → 자본잠식, 없음 → 데이터 없음', () => {
      expect(reasonOf(ratio('debt_ratio', { total_liabilities: '1', total_equity: '0' }))).toBe(
        'zero_denominator',
      );
      expect(reasonOf(ratio('debt_ratio', { total_liabilities: '1', total_equity: '-1' }))).toBe(
        'capital_impairment',
      );
      expect(reasonOf(ratio('debt_ratio', { total_liabilities: '1' }))).toBe('missing');
      expect(reasonOf(ratio('debt_ratio', { total_equity: '1' }))).toBe('missing');
    });
    it('자본잠식 셀은 짧은 사유와 스크린리더용 전체 문구가 있다', () => {
      const c = ratio('debt_ratio', { total_liabilities: '1', total_equity: '-1' });
      expect(c).toMatchObject({
        kind: 'empty',
        text: '—',
        reasonShort: '자본잠식',
      });
      if (c.kind === 'empty') expect(c.srLabel).toContain('자본잠식');
    });
  });

  describe('유동비율 = 유동자산 ÷ 유동부채 × 100', () => {
    it('정상', () => {
      expect(
        text(ratio('current_ratio', { current_assets: '2328', current_liabilities: '1000' })),
      ).toBe('232.8%');
    });
    it('유동부채 0 → 분모 0, 음수 → 분모 음수, 한쪽 없음(금융업) → 데이터 없음', () => {
      expect(
        reasonOf(ratio('current_ratio', { current_assets: '1', current_liabilities: '0' })),
      ).toBe('zero_denominator');
      expect(
        reasonOf(ratio('current_ratio', { current_assets: '1', current_liabilities: '-1' })),
      ).toBe('negative_denominator');
      expect(reasonOf(ratio('current_ratio', {}))).toBe('missing');
      expect(reasonOf(ratio('current_ratio', { current_assets: '1' }))).toBe('missing');
    });
  });

  describe('자기자본비율 = 자본총계 ÷ 자산총계 × 100', () => {
    it('정상, 음수 자본은 음수 % (분자가 음수)', () => {
      expect(text(ratio('equity_ratio', { total_equity: '700', total_assets: '1000' }))).toBe(
        '70.0%',
      );
      expect(text(ratio('equity_ratio', { total_equity: '-250', total_assets: '1000' }))).toBe(
        '-25.0%',
      );
    });
    it('자산 0 → 분모 0, 자산 음수 → 분모 음수, 없음 → 데이터 없음', () => {
      expect(reasonOf(ratio('equity_ratio', { total_equity: '1', total_assets: '0' }))).toBe(
        'zero_denominator',
      );
      expect(reasonOf(ratio('equity_ratio', { total_equity: '1', total_assets: '-1' }))).toBe(
        'negative_denominator',
      );
      expect(reasonOf(ratio('equity_ratio', { total_equity: '1' }))).toBe('missing');
    });
  });

  describe('ROE = 당기순이익 ÷ 기말 자본총계 × 100', () => {
    it('정상·음수 순이익', () => {
      expect(text(ratio('roe', { net_income: '104', total_equity: '1000' }))).toBe('10.4%');
      expect(text(ratio('roe', { net_income: '-104', total_equity: '1000' }))).toBe('-10.4%');
    });
    it('자본 0 → 분모 0, 음수 → 자본잠식, 없음 → 데이터 없음', () => {
      expect(reasonOf(ratio('roe', { net_income: '1', total_equity: '0' }))).toBe(
        'zero_denominator',
      );
      expect(reasonOf(ratio('roe', { net_income: '1', total_equity: '-1' }))).toBe(
        'capital_impairment',
      );
      expect(reasonOf(ratio('roe', { net_income: '1' }))).toBe('missing');
    });
  });

  it('반올림: 0 에서 먼 쪽 (0.05% → 0.1%, -0.05% → -0.1%)', () => {
    expect(text(ratio('net_margin', { net_income: '1', revenue: '2000' }))).toBe('0.1%');
    expect(text(ratio('net_margin', { net_income: '-1', revenue: '2000' }))).toBe('-0.1%');
    expect(text(ratio('net_margin', { net_income: '1', revenue: '4000' }))).toBe('0.0%');
    expect(text(ratio('net_margin', { net_income: '-1', revenue: '4000' }))).toBe('0.0%');
  });

  it('2^53 초과 분자·분모에서도 정확하다', () => {
    const big = '122129876850000000';
    expect(text(ratio('equity_ratio', { total_equity: big, total_assets: big }))).toBe('100.0%');
    // 정확한 BigInt: (2^53+1) / (2^54+2) = 50.0%
    expect(
      text(ratio('net_margin', { net_income: '9007199254740993', revenue: '18014398509481986' })),
    ).toBe('50.0%');
    // Number 로 계산하면 둘 다 반올림되어 달라질 수 있는 값: 1 차이를 보존
    expect(
      text(ratio('net_margin', { net_income: '9007199254740993', revenue: '9007199254740992' })),
    ).toBe('100.0%');
  });

  it('비율 셀에 NaN/Infinity/undefined 문자열이 나오지 않는다 (모든 분모 조합)', () => {
    const amounts = [null, '0', '-5', '5'] as const;
    for (const rev of amounts) {
      for (const eq of amounts) {
        for (const cl of amounts) {
          for (const ta of amounts) {
            const v = build(
              {
                years: [2025],
                facts: {
                  [A]: {
                    2025: [
                      {
                        v: {
                          revenue: rev,
                          operating_income: '3',
                          net_income: '-3',
                          total_equity: eq,
                          total_liabilities: '2',
                          current_assets: '4',
                          current_liabilities: cl,
                          total_assets: ta,
                        },
                      },
                    ],
                  },
                },
              },
              { b: null },
            );
            for (const r of v.rows) {
              const c = r.cells[0]!;
              expect(c.text).not.toMatch(/NaN|Infinity|undefined|null/);
              expect(c.text).not.toMatch(/(?<![\d.])[-−]0(?:\.0+)?(?![\d.])/);
            }
          }
        }
      }
    }
  });
});

// ---------------------------------------------------------------------------
// 증감률 (P3-9): 3×3 부호 행렬 × 3 지표
// ---------------------------------------------------------------------------

describe('증감률 3×3 부호 행렬 × 3 지표 (P3-9)', () => {
  // 전기(prev) × 당기(cur) 각각 음수·0·양수
  const NEG = '-100';
  const ZERO = '0';
  const POS = '100';
  const signs = [
    ['−', NEG],
    ['0', ZERO],
    ['+', POS],
  ] as const;

  function yoy(metricKey: string, prev: string | null, cur: string | null): CompareCell {
    const v = build(
      {
        years: [2025, 2024],
        facts: {
          [A]: {
            2025: [{ v: cur === null ? {} : { [metricKey]: cur } }],
            2024: [{ v: prev === null ? {} : { [metricKey]: prev } }],
          },
        },
      },
      { b: null },
    );
    const rowKey = `${metricKey}_yoy`;
    return cell(v, rowKey, 2025, A);
  }

  // 기대값: [전기 부호][당기 부호] → 영업이익/당기순이익, 매출액
  type Expect =
    { kind: 'transition'; text: string } | { kind: 'empty'; reason: string } | { kind: 'pct' };

  const incomeExpect: Record<string, Expect> = {
    '−−': { kind: 'transition', text: '적자지속' },
    '−0': { kind: 'empty', reason: 'not_comparable' },
    '−+': { kind: 'transition', text: '흑자전환' },
    '0−': { kind: 'empty', reason: 'not_comparable' },
    '00': { kind: 'empty', reason: 'not_comparable' },
    '0+': { kind: 'empty', reason: 'not_comparable' },
    '+−': { kind: 'transition', text: '적자전환' },
    '+0': { kind: 'empty', reason: 'not_comparable' },
    '++': { kind: 'pct' },
  };
  const revenueExpect: Record<string, Expect> = {
    '−−': { kind: 'empty', reason: 'not_comparable' },
    '−0': { kind: 'empty', reason: 'not_comparable' },
    '−+': { kind: 'empty', reason: 'not_comparable' },
    '0−': { kind: 'empty', reason: 'not_comparable' },
    '00': { kind: 'empty', reason: 'not_comparable' },
    '0+': { kind: 'empty', reason: 'not_comparable' },
    '+−': { kind: 'empty', reason: 'not_comparable' },
    '+0': { kind: 'empty', reason: 'not_comparable' },
    '++': { kind: 'pct' },
  };

  for (const metric of ['revenue', 'operating_income', 'net_income'] as const) {
    describe(`${metric}`, () => {
      const table = metric === 'revenue' ? revenueExpect : incomeExpect;
      for (const [pl, pv] of signs) {
        for (const [cl, cv] of signs) {
          const e = table[`${pl}${cl}`]!;
          it(`전기 ${pl} / 당기 ${cl} → ${e.kind === 'pct' ? '%' : e.kind === 'transition' ? e.text : '— ' + e.reason}`, () => {
            const c = yoy(metric, pv, cv);
            if (e.kind === 'pct') {
              // 100 → 100 = +0.0% (양수·양수는 항상 %)
              expect(c).toMatchObject({ kind: 'value', text: '0.0%' });
              expect(c.text).not.toMatch(/^[-−]/);
            } else if (e.kind === 'transition') {
              expect(c).toMatchObject({ kind: 'transition', text: e.text });
            } else {
              expect(c).toMatchObject({ kind: 'empty', reason: e.reason, text: '—' });
            }
          });
        }
      }

      it('값이 없으면 데이터 없음: 전기 없음, 당기 없음, 둘 다 없음', () => {
        expect(reasonOf(yoy(metric, null, POS))).toBe('missing');
        expect(reasonOf(yoy(metric, POS, null))).toBe('missing');
        expect(reasonOf(yoy(metric, null, null))).toBe('missing');
      });
    });
  }

  it('양수·양수는 부호가 있는 % (정확 계산, 0 에서 먼 쪽 반올림)', () => {
    expect(text(yoy('revenue', '1000', '1123'))).toBe('+12.3%');
    expect(text(yoy('revenue', '1000', '960'))).toBe('-4.0%');
    expect(text(yoy('revenue', '1000', '1000'))).toBe('0.0%');
    expect(text(yoy('revenue', '3', '4'))).toBe('+33.3%');
    expect(text(yoy('revenue', '3', '1'))).toBe('-66.7%');
    // 0.05% 는 0.1 로 (half away)
    expect(text(yoy('revenue', '2000', '2001'))).toBe('+0.1%');
    // -0.04% → 0.0 (부호 없음)
    expect(text(yoy('revenue', '10000', '9996'))).toBe('0.0%');
  });

  it('% 셀의 negative 는 부호와 일치', () => {
    expect(yoy('revenue', '1000', '960')).toMatchObject({ negative: true });
    expect(yoy('revenue', '1000', '1100')).toMatchObject({ negative: false });
  });

  it('전환 라벨의 negative: 적자전환·적자지속은 true, 흑자전환은 false', () => {
    expect(yoy('net_income', '100', '-100')).toMatchObject({ text: '적자전환', negative: true });
    expect(yoy('net_income', '-100', '-50')).toMatchObject({ text: '적자지속', negative: true });
    expect(yoy('net_income', '-100', '50')).toMatchObject({ text: '흑자전환', negative: false });
  });

  it('2^53 초과 값의 증감률도 정확하다 (+100.0%)', () => {
    expect(text(yoy('revenue', '60000000000000000', '120000000000000000'))).toBe('+100.0%');
    // 차이가 1 이어도 Number 라면 0 이 될 값
    expect(text(yoy('revenue', '9007199254740992', '9007199254740993'))).toBe('0.0%');
  });

  it('통화가 바뀌면 — (통화 변경): 같은 회사 KRW → USD', () => {
    const v = build(
      {
        years: [2025, 2024],
        facts: {
          [A]: {
            2025: [{ currency: 'USD', v: { revenue: '200', net_income: '-5' } }],
            2024: [{ currency: 'KRW', v: { revenue: '100', net_income: '5' } }],
          },
        },
      },
      { b: null },
    );
    expect(cell(v, 'revenue_yoy', 2025, A)).toMatchObject({
      kind: 'empty',
      reason: 'currency_changed',
      reasonShort: '통화 변경',
    });
    // 전환 라벨도 통화가 바뀌면 계산하지 않는다
    expect(cell(v, 'net_income_yoy', 2025, A)).toMatchObject({
      kind: 'empty',
      reason: 'currency_changed',
    });
  });

  it('같은 회사의 통화가 같으면 외화여도 증감률을 계산한다 (P3-12)', () => {
    const v = build(
      {
        years: [2025, 2024],
        facts: {
          [A]: {
            2025: [{ currency: 'USD', v: { revenue: '1100' } }],
            2024: [{ currency: 'USD', v: { revenue: '1000' } }],
          },
        },
      },
      { b: null },
    );
    expect(text(cell(v, 'revenue_yoy', 2025, A))).toBe('+10.0%');
  });

  it('auto 에서 기준(연결/별도)이 바뀐 해는 — (기준 변경)', () => {
    const v = build(
      {
        years: [2025, 2024],
        facts: {
          [A]: {
            2025: [{ fs: 'CFS', v: { revenue: '1100' } }],
            2024: [{ fs: 'OFS', v: { revenue: '1000' } }],
          },
        },
      },
      { b: null },
    );
    expect(cell(v, 'revenue_yoy', 2025, A)).toMatchObject({
      kind: 'empty',
      reason: 'basis_changed',
      reasonShort: '기준 변경',
    });
  });

  it('가장 오래된 열의 증감률은 전년(years 밖) 데이터를 쓴다', () => {
    const v = build(
      {
        years: [2025, 2024],
        facts: {
          [A]: {
            2025: [{ v: { revenue: '200' } }],
            2024: [{ v: { revenue: '150' } }],
            2023: [{ v: { revenue: '100' } }], // 창 밖 전년
          },
        },
      },
      { b: null },
    );
    expect(text(cell(v, 'revenue_yoy', 2024, A))).toBe('+50.0%');
    expect(text(cell(v, 'revenue_yoy', 2025, A))).toBe('+33.3%');
    // 창 밖 연도는 열로 나오지 않는다
    expect(v.columns.some((c) => c.year === 2023)).toBe(false);
  });

  it('전년 데이터가 없으면 가장 오래된 열의 증감률은 데이터 없음', () => {
    const v = build(
      { years: [2025], facts: { [A]: { 2025: [{ v: { revenue: '200' } }] } } },
      { b: null },
    );
    expect(reasonOf(cell(v, 'revenue_yoy', 2025, A))).toBe('missing');
  });
});

// ---------------------------------------------------------------------------
// 기준 (P3-10)
// ---------------------------------------------------------------------------

describe('재무제표 기준 (P3-10)', () => {
  const mixed: Spec = {
    years: [2025, 2024],
    facts: {
      [A]: {
        // 2025: CFS 와 OFS 가 모두 있음 (연결 우선)
        2025: [
          { fs: 'CFS', v: { revenue: '1000' } },
          { fs: 'OFS', v: { revenue: '700' } },
        ],
        // 2024: OFS 만
        2024: [{ fs: 'OFS', v: { revenue: '600' } }],
      },
    },
  };

  it('auto: 열마다 연결 우선, 없으면 별도. 열마다 기준 배지', () => {
    const v = build(mixed, { b: null, unit: 'won' });
    const [c25, c24] = v.columns as CompareCompanyColumn[];
    expect(c25).toMatchObject({ year: 2025, fsDiv: 'CFS', basisLabel: '연결' });
    expect(c24).toMatchObject({ year: 2024, fsDiv: 'OFS', basisLabel: '별도' });
    expect(text(cell(v, 'revenue', 2025, A))).toBe('1,000');
    expect(text(cell(v, 'revenue', 2024, A))).toBe('600');
  });

  it('auto: 연결·별도가 섞이면 basis_mixed 경고 (warning)', () => {
    const v = build(mixed, { b: null });
    const n = v.notices.find((x) => x.code === 'basis_mixed');
    expect(n).toMatchObject({ level: 'warning', field: null });
  });

  it('auto: 모든 열이 같은 기준이면 basis_mixed 없음', () => {
    const v = build(
      {
        years: [2025],
        facts: {
          [A]: { 2025: [{ fs: 'CFS', v: { revenue: '1' } }] },
          [B]: { 2025: [{ fs: 'CFS', v: { revenue: '1' } }] },
        },
      },
      {},
    );
    expect(v.notices.some((x) => x.code === 'basis_mixed')).toBe(false);
  });

  it('auto: 회사 간 기준이 다르면(A 연결, B 별도) 경고', () => {
    const v = build(
      {
        years: [2025],
        facts: {
          [A]: { 2025: [{ fs: 'CFS', v: { revenue: '1' } }] },
          [B]: { 2025: [{ fs: 'OFS', v: { revenue: '1' } }] },
        },
      },
      {},
    );
    expect(v.notices.some((x) => x.code === 'basis_mixed')).toBe(true);
  });

  it('strict cfs: CFS 만 쓰고 없는 열은 — (데이터 없음), basis_missing 안내가 회사·연도를 말한다', () => {
    const v = build(mixed, { b: null, basis: 'cfs', unit: 'won' });
    expect(text(cell(v, 'revenue', 2025, A))).toBe('1,000');
    expect(cell(v, 'revenue', 2024, A)).toMatchObject({ kind: 'empty', reason: 'missing' });
    const c24 = v.columns.find((c) => c.year === 2024) as CompareCompanyColumn;
    expect(c24.fsDiv).toBeNull();
    const n = v.notices.find((x) => x.code === 'basis_missing');
    expect(n).toMatchObject({ level: 'info' });
    expect(n!.message).toContain('가나다');
    expect(n!.message).toContain('2024');
    expect(n!.message).toContain('연결');
    // strict 에서는 basis_mixed 를 내지 않는다
    expect(v.notices.some((x) => x.code === 'basis_mixed')).toBe(false);
  });

  it('strict ofs: 별도만 쓴다 (CFS 가 있어도 무시)', () => {
    const v = build(mixed, { b: null, basis: 'ofs', unit: 'won' });
    expect(text(cell(v, 'revenue', 2025, A))).toBe('700');
    expect(text(cell(v, 'revenue', 2024, A))).toBe('600');
    expect(v.notices.some((x) => x.code === 'basis_missing')).toBe(false);
    expect(v.basisLabel).toBe('별도만');
  });

  it('strict 에서는 기준이 항상 같아 증감률의 basis_changed 가 생기지 않는다', () => {
    const v = build(mixed, { b: null, basis: 'ofs' });
    expect(cell(v, 'revenue_yoy', 2025, A)).toMatchObject({ kind: 'value', text: '+16.7%' });
  });

  it('basis 라벨', () => {
    expect(build(mixed, { basis: 'auto' }).basisLabel).toBe('자동 (연결 우선)');
    expect(build(mixed, { basis: 'cfs' }).basisLabel).toBe('연결만');
  });
});

// ---------------------------------------------------------------------------
// 통화 (P3-12)
// ---------------------------------------------------------------------------

describe('통화 (P3-12)', () => {
  const usdVsKrw: Spec = {
    years: [2025, 2024],
    facts: {
      [A]: {
        2025: [
          { currency: 'USD', v: { revenue: '6180000000', total_assets: '100', net_income: '5' } },
        ],
        2024: [{ currency: 'USD', v: { revenue: '6270000000' } }],
      },
      [B]: {
        2025: [
          { currency: 'KRW', v: { revenue: '9714667500000', total_assets: '50', net_income: '3' } },
        ],
        2024: [{ currency: 'KRW', v: { revenue: '6619296000000' } }],
      },
    },
  };

  it('외화 열은 통화 배지, 원화 열은 null', () => {
    const v = build(usdVsKrw);
    const cols = v.columns.filter((c): c is CompareCompanyColumn => c.kind === 'company');
    expect(cols.find((c) => c.corpCode === A && c.year === 2025)).toMatchObject({
      currency: 'USD',
      currencyBadge: 'USD',
    });
    expect(cols.find((c) => c.corpCode === B && c.year === 2025)).toMatchObject({
      currency: 'KRW',
      currencyBadge: null,
    });
  });

  it('차이 열은 모든 금액·비율 행이 — (통화 다름), 증감률 행은 해당 없음', () => {
    const v = build(usdVsKrw);
    for (const def of COMPARE_ROWS) {
      const c = diffCell(v, def.key);
      expect(c.kind, def.key).toBe('empty');
      if (def.kind === 'yoy') expect(reasonOf(c), def.key).toBe('not_applicable');
      else expect(reasonOf(c), def.key).toBe('currency_mismatch');
    }
  });

  it('non_krw 안내 (환산 없음, 차이 미계산 언급)', () => {
    const v = build(usdVsKrw);
    const n = v.notices.find((x) => x.code === 'non_krw');
    expect(n).toMatchObject({ level: 'info', field: null });
    expect(n!.message).toContain('환산 없음');
    expect(n!.message).toContain('차이');
  });

  it('두 회사 모두 USD 여도 원화가 아니면 차이를 계산하지 않는다 (환산 없음)', () => {
    const v = build({
      years: [2025],
      facts: {
        [A]: { 2025: [{ currency: 'USD', v: { revenue: '100' } }] },
        [B]: { 2025: [{ currency: 'USD', v: { revenue: '50' } }] },
      },
    });
    expect(reasonOf(diffCell(v, 'revenue'))).toBe('currency_mismatch');
  });

  it('같은 회사의 증감률은 USD 에서도 계산 (통화가 같을 때)', () => {
    const v = build(usdVsKrw);
    expect(text(cell(v, 'revenue_yoy', 2025, A))).toBe('-1.4%');
  });

  it('단일 회사 외화: non_krw 안내는 차이 언급 없이 환산 없음만', () => {
    const v = build(usdVsKrw, { b: null });
    const n = v.notices.find((x) => x.code === 'non_krw');
    expect(n!.message).toContain('환산 없음');
    expect(n!.message).not.toContain('차이');
  });

  it('모두 원화면 non_krw 안내가 없다', () => {
    const v = build({
      years: [2025],
      facts: { [A]: { 2025: [{ v: { revenue: '1' } }] } },
    });
    expect(v.notices.some((x) => x.code === 'non_krw')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 차이 열 (U6)
// ---------------------------------------------------------------------------

describe('차이 열 (U6)', () => {
  const base: Spec = {
    years: [2025, 2024],
    facts: {
      [A]: {
        2025: [
          {
            v: {
              revenue: '333605938000000',
              operating_income: '43601050000000',
              net_income: '1000000000',
              current_assets: '2328',
              current_liabilities: '1000',
              total_liabilities: '10',
              total_equity: '100',
              total_assets: '200',
            },
          },
        ],
        2024: [{ v: { revenue: '300870900000000' } }],
      },
      [B]: {
        2025: [
          {
            v: {
              revenue: '97146675000000',
              operating_income: '47206320000000',
              net_income: '2500000000',
              current_assets: '1858',
              current_liabilities: '1000',
              total_liabilities: '20',
              total_equity: '100',
              total_assets: '400',
            },
          },
        ],
        2024: [{ v: { revenue: '66192960000000' } }],
      },
    },
  };

  it('최신 연도에만 있고 두 회사가 있을 때만 생긴다', () => {
    const v = build(base);
    const diffs = v.columns.filter((c) => c.kind === 'diff');
    expect(diffs).toHaveLength(1);
    expect(diffs[0]).toMatchObject({ year: 2025, label: '차이 (A − B)' });
    // 단일 회사에는 없다
    expect(build(base, { b: null }).columns.some((c) => c.kind === 'diff')).toBe(false);
  });

  it('금액 행: 정확한 원 단위 차이를 선택 단위로 (A − B), 양수는 +', () => {
    const v = build(base);
    expect(text(diffCell(v, 'revenue'))).toBe('+2,364,592.6');
    expect(text(diffCell(v, 'operating_income'))).toBe('-36,052.7');
    const w = build(base, { unit: 'won' });
    expect(text(diffCell(w, 'revenue'))).toBe('+236,459,263,000,000');
  });

  it('차이 계산은 정확한 값에서 한 번만 반올림한다 (표시된 값끼리 빼지 않는다)', () => {
    // A 0.14억(=14,000,000원 → 0.1), B 0.06억(6,000,000원 → 0.1): 표시값 차이는 0.0 이지만 정확한 차이는 0.08억 → +0.1
    const v = build({
      years: [2025],
      facts: {
        [A]: { 2025: [{ v: { revenue: '14000000' } }] },
        [B]: { 2025: [{ v: { revenue: '6000000' } }] },
      },
    });
    expect(text(cell(v, 'revenue', 2025, A))).toBe('0.1');
    expect(text(cell(v, 'revenue', 2025, B))).toBe('0.1');
    expect(text(diffCell(v, 'revenue'))).toBe('+0.1');
  });

  it('금액 차이가 반올림 후 0 이면 부호 없는 0.0 (-0 금지)', () => {
    const v = build({
      years: [2025],
      facts: {
        [A]: { 2025: [{ v: { revenue: '1000000' } }] },
        [B]: { 2025: [{ v: { revenue: '2000000' } }] },
      },
    });
    expect(text(diffCell(v, 'revenue'))).toBe('0.0');
  });

  it('비율 행: %p 차이를 반올림하지 않은 값에서 계산 (+/-%p)', () => {
    const v = build(base);
    // 유동비율 232.8% − 185.8% = +47.0%p (정확한 값에서)
    expect(text(diffCell(v, 'current_ratio'))).toBe('+47.0%p');
    // 부채비율 10% − 20%
    expect(text(diffCell(v, 'debt_ratio'))).toBe('-10.0%p');
  });

  it('비율 %p 차이는 표시된 두 비율의 차와 0.1 달라질 수 있다 (정확한 값에서 한 번 반올림)', () => {
    // A = 1/3 = 33.333…% (33.3), B = 1/6 = 16.666…% (16.7). 표시 차이 16.6, 정확한 차이 16.666… → +16.7
    const v = build({
      years: [2025],
      facts: {
        [A]: { 2025: [{ v: { net_income: '1', revenue: '3' } }] },
        [B]: { 2025: [{ v: { net_income: '1', revenue: '6' } }] },
      },
    });
    expect(text(cell(v, 'net_margin', 2025, A))).toBe('33.3%');
    expect(text(cell(v, 'net_margin', 2025, B))).toBe('16.7%');
    expect(text(diffCell(v, 'net_margin'))).toBe('+16.7%p');
  });

  it('증감률 행은 — (해당 없음)', () => {
    const v = build(base);
    for (const k of ['revenue_yoy', 'operating_income_yoy', 'net_income_yoy']) {
      expect(diffCell(v, k)).toMatchObject({ kind: 'empty', reason: 'not_applicable' });
    }
  });

  it('한쪽 값이 없으면 — (데이터 없음)', () => {
    const v = build({
      years: [2025],
      facts: {
        [A]: { 2025: [{ v: { revenue: '100' } }] },
        [B]: { 2025: [{ v: { total_assets: '100' } }] },
      },
    });
    expect(reasonOf(diffCell(v, 'revenue'))).toBe('missing');
  });

  it('한쪽 회사의 최신 연도 열이 비면 모든 행 — (데이터 없음)', () => {
    const v = build({
      years: [2025, 2024],
      facts: {
        [A]: { 2025: [{ v: { revenue: '100' } }], 2024: [{ v: { revenue: '90' } }] },
        [B]: { 2024: [{ v: { revenue: '80' } }] },
      },
    });
    expect(reasonOf(diffCell(v, 'revenue'))).toBe('missing');
    expect(reasonOf(diffCell(v, 'operating_margin'))).toBe('missing');
  });

  it('기준이 다르면(auto: A 연결, B 별도) — (기준 다름)', () => {
    const v = build({
      years: [2025],
      facts: {
        [A]: { 2025: [{ fs: 'CFS', v: { revenue: '100' } }] },
        [B]: { 2025: [{ fs: 'OFS', v: { revenue: '50' } }] },
      },
    });
    expect(diffCell(v, 'revenue')).toMatchObject({ kind: 'empty', reason: 'basis_mismatch' });
  });

  it('비율 한쪽이 분모 0 등으로 — 이면 차이는 — (비교 불가), 한쪽이 데이터 없음이면 데이터 없음', () => {
    const v = build({
      years: [2025],
      facts: {
        [A]: { 2025: [{ v: { net_income: '1', revenue: '0' } }] },
        [B]: { 2025: [{ v: { net_income: '1', revenue: '10' } }] },
      },
    });
    expect(reasonOf(diffCell(v, 'net_margin'))).toBe('not_comparable');
    const w = build({
      years: [2025],
      facts: {
        [A]: { 2025: [{ v: { revenue: '10' } }] },
        [B]: { 2025: [{ v: { net_income: '1', revenue: '10' } }] },
      },
    });
    expect(reasonOf(diffCell(w, 'net_margin'))).toBe('missing');
  });

  it('2^53 초과 금액의 차이도 정확하다', () => {
    const v = build(
      {
        years: [2025],
        facts: {
          [A]: { 2025: [{ v: { total_assets: '122129876850000001' } }] },
          [B]: { 2025: [{ v: { total_assets: '122129876850000000' } }] },
        },
      },
      { unit: 'won' },
    );
    expect(text(diffCell(v, 'total_assets'))).toBe('+1');
  });
});

// ---------------------------------------------------------------------------
// 알림·빈 상태·문제 (P3-11, P3-13)
// ---------------------------------------------------------------------------

describe('알림과 빈 상태 (P3-11/13)', () => {
  it('연도가 없으면 no_years 안내이고 표가 없다', () => {
    const v = build({ years: [], facts: {} });
    expect(v.showTable).toBe(false);
    expect(v.notices.map((n) => n.code)).toContain('no_years');
    expect(v.columns).toEqual([]);
    expect(v.rows).toEqual([]);
  });

  it('적재 중이면 loading 안내', () => {
    const v = build({ loading: true, facts: { [A]: { 2025: [{ v: { revenue: '1' } }] } } });
    expect(v.notices.some((n) => n.code === 'loading' && n.level === 'info')).toBe(true);
  });

  it('아무것도 선택하지 않았고 문제도 없으면 intro 안내', () => {
    const v = build({ companies: [] }, { a: null, b: null });
    expect(v.notices.map((n) => n.code)).toContain('intro');
    expect(v.showTable).toBe(false);
  });

  it('A 만 선택하면 select_second 안내(field b)이고 표는 A 만, 차이 열 없음', () => {
    const v = build({ facts: { [A]: { 2025: [{ v: { revenue: '1' } }] } } }, { b: null });
    const n = v.notices.find((x) => x.code === 'select_second');
    expect(n).toMatchObject({ field: 'b' });
    expect(v.columns.every((c) => c.kind === 'company' && c.corpCode === A)).toBe(true);
    expect(v.columns.some((c) => c.kind === 'diff')).toBe(false);
  });

  it('DB 에 없는 회사는 unknown_company(error) 문제와 안내, 나머지 회사는 표로 표시', () => {
    const v = buildCompareTable(
      data({
        companies: [{ corpCode: A, corpName: '가나다' }],
        facts: { [A]: { 2025: [{ v: { revenue: '1' } }] } },
      }),
      query({ b: '99999999' }),
      [],
    );
    expect(v.problems).toContainEqual({
      code: 'unknown_company',
      field: 'b',
      corpCode: '99999999',
    });
    const n = v.notices.find((x) => x.code === 'unknown_company');
    expect(n).toMatchObject({ level: 'error', field: 'b' });
    expect(n!.message).toContain('99999999');
    expect(v.showTable).toBe(true);
    expect(v.slots.b).toBeNull();
    // 잘못된 B 가 있으면 select_second 안내는 내지 않는다
    expect(v.notices.some((x) => x.code === 'select_second')).toBe(false);
  });

  it('데이터가 없는 회사는 no_data(warning) 문제, 슬롯 이름은 유지, 표는 나머지 회사만', () => {
    const v = build({
      companies: [
        { corpCode: A, corpName: '가나다' },
        { corpCode: B, corpName: '라마바', hasData: false },
      ],
      facts: { [A]: { 2025: [{ v: { revenue: '1' } }] } },
    });
    expect(v.problems).toContainEqual({
      code: 'no_data',
      field: 'b',
      corpCode: B,
      corpName: '라마바',
    });
    expect(v.notices.find((x) => x.code === 'no_data')).toMatchObject({
      level: 'warning',
      field: 'b',
    });
    expect(v.slots.b).toEqual({ corpCode: B, corpName: '라마바' });
    expect(v.columns.every((c) => c.kind === 'company' && c.corpCode === A)).toBe(true);
    expect(v.columns.some((c) => c.kind === 'diff')).toBe(false);
  });

  it('두 회사 모두 데이터가 없으면 표가 없다', () => {
    const v = build({
      companies: [
        { corpCode: A, corpName: '가나다', hasData: false },
        { corpCode: B, corpName: '라마바', hasData: false },
      ],
    });
    expect(v.showTable).toBe(false);
    expect(v.notices.filter((x) => x.code === 'no_data')).toHaveLength(2);
  });

  it('파서 문제를 안내로 바꾼다: invalid_format 은 입력값을 텍스트로만 담고, same_company 는 error', () => {
    const v = buildCompareTable(
      data({ companies: [], years: [2025] }),
      query({ a: null, b: null }),
      [
        { code: 'invalid_format', field: 'a', raw: '<img src=x onerror=alert(1)>' },
        { code: 'same_company' },
      ],
    );
    const inv = v.notices.find((x) => x.code === 'invalid_format')!;
    expect(inv).toMatchObject({ level: 'error', field: 'a' });
    expect(inv.message).toContain('8자리 숫자');
    // 입력값은 메시지 문자열에 그대로 들어간다 (이스케이프는 React 텍스트 노드가 담당)
    expect(inv.message).toContain('<img src=x onerror=alert(1)>');
    expect(v.notices.find((x) => x.code === 'same_company')).toMatchObject({ level: 'error' });
    // 문제가 있으면 intro 는 숨긴다
    expect(v.notices.some((x) => x.code === 'intro')).toBe(false);
  });

  it('파서 문제 배열은 변경하지 않는다 (입력 불변)', () => {
    const problems = [{ code: 'same_company' as const }];
    const v = buildCompareTable(data({}), query({ b: null }), problems);
    expect(problems).toHaveLength(1);
    expect(v.problems.length).toBeGreaterThanOrEqual(1);
  });

  it('캡션은 선택한 회사·단위·기준을 담는다', () => {
    const v = build(
      {
        facts: {
          [A]: { 2025: [{ v: { revenue: '1' } }] },
          [B]: { 2025: [{ v: { revenue: '1' } }] },
        },
      },
      { unit: 'mil', basis: 'cfs' },
    );
    expect(v.caption).toBe('가나다 대 라마바 재무 비교 (단위: 백만원, 기준: 연결만)');
  });
});

// ---------------------------------------------------------------------------
// 링크: 빠른 선택·바꾸기·지우기
// ---------------------------------------------------------------------------

describe('빠른 선택·바꾸기·지우기 링크', () => {
  const picks = [
    { corpCode: A, corpName: '가나다' },
    { corpCode: B, corpName: '라마바' },
    { corpCode: '00000003', corpName: '사아자' },
  ];

  it('a 가 비면 a 로, 이미 있으면 b 로 채우고 unit/basis 를 보존한다', () => {
    const none = build({ companies: [], quickPicks: picks }, { a: null, b: null, unit: 'mil' });
    expect(none.quickPicks[0]!.href).toBe(`/compare?a=${A}&unit=mil`);
    const withA = build({ quickPicks: picks }, { b: null, basis: 'ofs' });
    expect(withA.quickPicks[2]!.href).toBe('/compare?a=00000001&b=00000003&basis=ofs');
  });

  it('이미 선택된 칩은 선택됨이고 href 가 없다', () => {
    const v = build({ quickPicks: picks });
    expect(v.quickPicks[0]).toMatchObject({ selected: true, href: null });
    expect(v.quickPicks[1]).toMatchObject({ selected: true, href: null });
    expect(v.quickPicks[2]).toMatchObject({ selected: false });
    expect(v.quickPicks[2]!.href).toContain('b=00000003');
  });

  it('바꾸기는 a·b 를 서로 바꾸고 옵션을 보존, 한쪽만 있으면 null', () => {
    const v = build({}, { unit: 'won', basis: 'cfs' });
    expect(v.links.swap).toBe(`/compare?a=${B}&b=${A}&unit=won&basis=cfs`);
    expect(build({}, { b: null }).links.swap).toBeNull();
  });

  it('지우기는 해당 슬롯만 비운다 (없으면 null)', () => {
    const v = build({});
    expect(v.links.clearA).toBe(`/compare?b=${B}`);
    expect(v.links.clearB).toBe(`/compare?a=${A}`);
    const only = build({}, { b: null });
    expect(only.links.clearB).toBeNull();
  });
});

describe('selectorSlotProblem (#108 슬롯 안내 → 선택기 인라인 문제)', () => {
  const n = (field: 'a' | 'b' | null, level: 'info' | 'warning' | 'error', message: string) => ({
    field,
    level,
    message,
  });

  it('해당 슬롯 안내가 없으면 message·level 이 모두 null 이다', () => {
    expect(selectorSlotProblem([], 'a')).toEqual({ message: null, level: null });
    expect(selectorSlotProblem([n('b', 'error', 'x'), n(null, 'info', 'y')], 'a')).toEqual({
      message: null,
      level: null,
    });
  });

  it('info 와 warning 은 그 수준 그대로 둔다 (오류로 올리지 않는다)', () => {
    expect(selectorSlotProblem([n('b', 'info', '두 번째 회사를 선택하세요.')], 'b')).toEqual({
      message: '두 번째 회사를 선택하세요.',
      level: 'info',
    });
    expect(selectorSlotProblem([n('a', 'warning', '주의')], 'a')).toEqual({
      message: '주의',
      level: 'warning',
    });
  });

  it('error 는 error 이고 알 수 없는 수준 값도 error 로 취급한다', () => {
    expect(selectorSlotProblem([n('a', 'error', '형식 오류')], 'a')).toEqual({
      message: '형식 오류',
      level: 'error',
    });
    expect(
      selectorSlotProblem([{ field: 'a', level: 'fatal' as never, message: 'z' }], 'a'),
    ).toEqual({ message: 'z', level: 'error' });
  });

  it('슬롯의 첫 안내만 쓰고 field null 안내는 무시한다', () => {
    expect(
      selectorSlotProblem(
        [n(null, 'error', '전역'), n('b', 'info', '첫째'), n('b', 'error', '둘째')],
        'b',
      ),
    ).toEqual({ message: '첫째', level: 'info' });
  });
});

// ---------------------------------------------------------------------------
// 불변·전체 점검
// ---------------------------------------------------------------------------

describe('뷰 모델 불변식', () => {
  it('뷰 모델에 bigint 가 없다 (RSC 경계: 문자열·불리언만 직렬화 가능)', () => {
    const v = build({
      years: [2025, 2024],
      facts: {
        [A]: {
          2025: [{ v: { revenue: '122129876850000000', total_equity: '-5', net_income: '1' } }],
          2024: [{ v: { revenue: '1' } }],
        },
        [B]: { 2025: [{ v: { revenue: '2' } }] },
      },
    });
    // JSON.stringify 는 bigint 를 만나면 TypeError
    expect(() => JSON.stringify(v)).not.toThrow();
  });

  it('어떤 셀 텍스트에도 NaN/Infinity/-0/undefined 가 없다 (풍부한 시나리오)', () => {
    const v = build({
      years: [2025, 2024, 2023],
      facts: {
        [A]: {
          2025: [
            {
              v: {
                revenue: '0',
                net_income: '-400000',
                total_equity: '-1',
                total_assets: '0',
                total_liabilities: '5',
                current_assets: '0',
                current_liabilities: '0',
                operating_income: '0',
              },
            },
          ],
          2024: [{ v: { revenue: '1', net_income: '0' } }],
          2023: [{ currency: 'USD', v: { revenue: '5' } }],
        },
        [B]: { 2025: [{ fs: 'OFS', v: { revenue: '-3', net_income: '-1' } }] },
      },
    });
    for (const r of v.rows) {
      for (const c of r.cells) {
        expect(c.text, `${r.key}`).not.toMatch(/NaN|Infinity|undefined/);
        expect(c.text, `${r.key}`).not.toMatch(/(?<![\d.])[-−]0(?:\.0+)?(?![\d.%])/);
      }
    }
  });

  it('매 empty 셀은 text="—"이고 sr 라벨이 비어 있지 않다', () => {
    const v = build({ facts: { [A]: { 2025: [{ v: {} }] } } });
    let n = 0;
    for (const r of v.rows) {
      for (const c of r.cells) {
        if (c.kind === 'empty') {
          n += 1;
          expect(c.text).toBe('—');
          expect(c.srLabel.length).toBeGreaterThan(0);
        }
      }
    }
    expect(n).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// P3-M4: 값 셀의 정확값 (exact / measure) — CSV·차트가 화면과 같은 값을 쓰는 단일 출처 (P3-20, S12)
// ---------------------------------------------------------------------------

describe('P3-M4: 값 셀의 exact / measure', () => {
  const spec: Spec = {
    years: [2025, 2024],
    facts: {
      [A]: {
        2025: [
          {
            v: {
              revenue: '333605938000000',
              operating_income: '-400000',
              net_income: '1000000000',
              total_assets: '122129876850000000', // 2^53 초과
              total_liabilities: '10',
              total_equity: '100',
              current_assets: '2328',
              current_liabilities: '1000',
            },
          },
        ],
        2024: [{ v: { revenue: '300870900000000', operating_income: '100', net_income: '-5' } }],
      },
      [B]: {
        2025: [
          {
            v: {
              revenue: '97146675000000',
              operating_income: '47206320000000',
              net_income: '2500000000',
              total_assets: '400',
              total_liabilities: '20',
              total_equity: '100',
              current_assets: '1858',
              current_liabilities: '1000',
            },
          },
        ],
        2024: [{ v: { revenue: '66192960000000', operating_income: '-3', net_income: '-5' } }],
      },
    },
  };

  const units: CompareUnit[] = ['eok', 'mil', 'won'];

  it.each(units)(
    '금액 행(unit=%s): exact 는 단위와 무관한 원 단위 정수이고 formatAmountBig(exact, unit) 가 text 와 같다',
    (unit) => {
      const v = build(spec, { unit });
      let n = 0;
      v.columns.forEach((col, i) => {
        for (const r of v.rows) {
          if (r.kind !== 'amount') continue;
          const c = r.cells[i]!;
          if (c.kind !== 'value') continue;
          n += 1;
          expect(c.measure, `${r.key}`).toBe('amount');
          expect(c.exact, `${r.key}`).toMatch(/^-?(0|[1-9][0-9]*)$/);
          // 차이 열은 '+' 부호가 붙는 화면 포맷
          expect(formatAmountBig(BigInt(c.exact), unit, col.kind === 'diff'), `${r.key}`).toBe(
            c.text,
          );
        }
      });
      expect(n).toBeGreaterThan(10);
    },
  );

  it('exact 는 화면 단위를 바꿔도 같다 (text 만 달라진다)', () => {
    const won = build(spec, { unit: 'won' });
    const eok = build(spec, { unit: 'eok' });
    const mil = build(spec, { unit: 'mil' });
    for (const [ri, r] of won.rows.entries()) {
      r.cells.forEach((c, ci) => {
        if (c.kind !== 'value') return;
        const e = eok.rows[ri]!.cells[ci]!;
        const m = mil.rows[ri]!.cells[ci]!;
        expect(e.kind).toBe('value');
        expect(m.kind).toBe('value');
        if (e.kind === 'value' && m.kind === 'value') {
          expect(e.exact, r.key).toBe(c.exact);
          expect(m.exact, r.key).toBe(c.exact);
        }
      });
    }
  });

  it('2^53 을 넘는 금액과 음수·반올림으로 0 이 되는 금액도 exact 는 그대로다', () => {
    const v = build(spec, { b: null, unit: 'eok' });
    const big = cell(v, 'total_assets', 2025, A);
    expect(big).toMatchObject({ kind: 'value', exact: '122129876850000000', measure: 'amount' });
    const loss = cell(v, 'operating_income', 2025, A);
    // 억원 화면은 소수 첫째 자리로 반올림해 '0.0' 이지만 정확값은 -400000
    expect(loss).toMatchObject({ kind: 'value', text: '0.0', exact: '-400000' });
    expect((loss as { negative: boolean }).negative).toBe(false);
  });

  it('exact 에는 그룹 구분(,)·단위·% ·+ 부호가 없다', () => {
    const v = build(spec);
    for (const r of v.rows) {
      for (const c of r.cells) {
        if (c.kind !== 'value') continue;
        expect(c.exact, r.key).toMatch(/^-?[0-9]+(\.[0-9])?$/);
        expect(c.exact, r.key).not.toMatch(/[,+%억원\s]/);
      }
    }
  });

  it('비율 행: measure=percent 이고 exact 는 화면과 같은 소수 첫째 자리 (부호 포함, % 제외)', () => {
    const v = build(spec, { b: null });
    // 부채비율 = 10 / 100 × 100 = 10.0 %
    expect(cell(v, 'debt_ratio', 2025, A)).toMatchObject({
      kind: 'value',
      text: '10.0%',
      exact: '10.0',
      measure: 'percent',
    });
    // 유동비율 = 2328 / 1000 × 100 = 232.8 %
    expect(cell(v, 'current_ratio', 2025, A)).toMatchObject({
      text: '232.8%',
      exact: '232.8',
      measure: 'percent',
    });
    for (const r of v.rows.filter((x) => x.kind === 'ratio')) {
      for (const c of r.cells) {
        if (c.kind !== 'value') continue;
        expect(c.measure).toBe('percent');
        expect(c.text).toBe(`${c.exact.startsWith('-') ? '-' : ''}${formatTenthsPlain(c.exact)}%`);
      }
    }
  });

  it('음수 비율: exact 는 -로 시작하고 -0.0 이 되지 않는다', () => {
    const v = build(
      {
        years: [2025],
        facts: {
          [A]: { 2025: [{ v: { operating_income: '-1', revenue: '1000', net_income: '-50' } }] },
        },
      },
      { b: null },
    );
    // 영업이익률 = -1/1000 × 100 = -0.1 %
    expect(cell(v, 'operating_margin', 2025, A)).toMatchObject({
      exact: '-0.1',
      measure: 'percent',
    });
    // 순이익률 = -50/1000 × 100 = -5.0 %
    expect(cell(v, 'net_margin', 2025, A)).toMatchObject({ exact: '-5.0', measure: 'percent' });
    for (const r of v.rows) {
      for (const c of r.cells) {
        if (c.kind === 'value') expect(c.exact, r.key).not.toBe('-0.0');
      }
    }
  });

  it('증감률 행: measure=percent, exact 는 + 없는 소수 첫째 자리 (text 는 +12.3% 형태)', () => {
    const v = build(spec, { b: null });
    // 매출 증감률 = (333605938000000 − 300870900000000) / 300870900000000 = 10.88...%
    const c = cell(v, 'revenue_yoy', 2025, A);
    expect(c.kind).toBe('value');
    if (c.kind === 'value') {
      expect(c.measure).toBe('percent');
      expect(c.exact).toMatch(/^-?[0-9]+\.[0-9]$/);
      expect(c.text).toBe(`${c.exact.startsWith('-') ? '' : '+'}${formatTenthsPlain(c.exact)}%`);
    }
  });

  it('차이 열: 금액은 measure=amount 의 정확한 A − B, 비율은 percent_point', () => {
    const v = build(spec);
    const rev = diffCell(v, 'revenue');
    // 333605938000000 − 97146675000000
    expect(rev).toMatchObject({ kind: 'value', exact: '236459263000000', measure: 'amount' });
    const neg = diffCell(v, 'operating_income');
    // -400000 − 47206320000000
    expect(neg).toMatchObject({ kind: 'value', exact: '-47206320400000', measure: 'amount' });
    const ratio = diffCell(v, 'debt_ratio');
    // 10.0% − 20.0% = -10.0%p
    expect(ratio).toMatchObject({ kind: 'value', exact: '-10.0', measure: 'percent_point' });
  });

  it('차이 열 2^53 초과 금액도 정확하다', () => {
    const v = build({
      years: [2025],
      facts: {
        [A]: { 2025: [{ v: { total_assets: '122129876850000001' } }] },
        [B]: { 2025: [{ v: { total_assets: '9007199254740993' } }] },
      },
    });
    expect(diffCell(v, 'total_assets')).toMatchObject({
      exact: (122129876850000001n - 9007199254740993n).toString(),
    });
  });

  it('전환 라벨과 빈 셀에는 exact/measure 가 없다', () => {
    const v = build({
      years: [2025, 2024],
      facts: {
        [A]: {
          2025: [{ v: { operating_income: '100' } }],
          2024: [{ v: { operating_income: '-100' } }],
        },
        [B]: { 2025: [{ v: { revenue: '1' } }] },
      },
    });
    const t = cell(v, 'operating_income_yoy', 2025, A);
    expect(t.kind).toBe('transition');
    expect(t).not.toHaveProperty('exact');
    expect(t).not.toHaveProperty('measure');
    const e = cell(v, 'revenue', 2025, A);
    expect(e.kind).toBe('empty');
    expect(e).not.toHaveProperty('exact');
  });

  it('JSON 직렬화가 된다 (exact 는 문자열)', () => {
    const v = build(spec);
    expect(() => JSON.stringify(v)).not.toThrow();
    for (const r of v.rows) {
      for (const c of r.cells) {
        if (c.kind === 'value') expect(typeof c.exact).toBe('string');
      }
    }
  });
});

/** 부호를 뗀 소수 문자열을 화면 형식(그룹 구분 + 소수 첫째 자리)으로 */
function formatTenthsPlain(exact: string): string {
  const abs = exact.replace('-', '');
  const [i, f] = abs.split('.');
  return `${formatInteger(BigInt(i!))}.${f}`;
}

// ---------------------------------------------------------------------------
// H19 (P3-M4, ADR-101): 차이 열은 가장 최근 연도의 A·B 열 통화로만 막힌다. non_krw 안내도 그 규칙을 말한다
// ---------------------------------------------------------------------------

describe('H19: non_krw 안내 문구가 ADR-101 규칙과 맞다', () => {
  const find = (v: CompareTableView) => v.notices.find((x) => x.code === 'non_krw')!;

  it('가장 최근 연도의 한 열이 외화면 차이 열을 계산하지 않는다고 말한다', () => {
    const v = build({
      years: [2025],
      facts: {
        [A]: { 2025: [{ currency: 'USD', v: { revenue: '100' } }] },
        [B]: { 2025: [{ currency: 'KRW', v: { revenue: '50' } }] },
      },
    });
    const m = find(v).message;
    expect(m).toContain('환산 없음');
    expect(m).toContain('가장 최근 연도의 두 회사 중 원화가 아닌 열이 있어');
    expect(m).toContain('계산하지 않습니다');
    expect(reasonOf(diffCell(v, 'revenue'))).toBe('currency_mismatch');
  });

  it('외화 열이 과거 연도뿐이고 최근 연도는 둘 다 원화면, 차이 열은 계산되고 안내도 그렇게 말한다 (거짓 안내 방지)', () => {
    const v = build({
      years: [2025, 2024],
      facts: {
        [A]: {
          2025: [{ currency: 'KRW', v: { revenue: '100' } }],
          2024: [{ currency: 'USD', v: { revenue: '90' } }],
        },
        [B]: {
          2025: [{ currency: 'KRW', v: { revenue: '50' } }],
          2024: [{ currency: 'KRW', v: { revenue: '40' } }],
        },
      },
    });
    // 차이 열은 계산된다 (이전 문구는 '통화가 다른 회사는 차이를 계산하지 않습니다' 로 이와 어긋났다)
    expect(diffCell(v, 'revenue')).toMatchObject({ kind: 'value', exact: '50' });
    const m = find(v).message;
    expect(m).toContain('환산 없음');
    expect(m).toContain('모두 원화일 때만 계산합니다');
    expect(m).not.toContain('계산하지 않습니다');
  });

  it('두 회사가 모두 최근 연도에 USD 면 차이를 계산하지 않는다는 문구', () => {
    const v = build({
      years: [2025],
      facts: {
        [A]: { 2025: [{ currency: 'USD', v: { revenue: '100' } }] },
        [B]: { 2025: [{ currency: 'USD', v: { revenue: '50' } }] },
      },
    });
    expect(find(v).message).toContain('계산하지 않습니다');
  });

  it('회사 하나뿐이면 차이 열 언급 없이 환산 없음만', () => {
    const v = build(
      { years: [2025], facts: { [A]: { 2025: [{ currency: 'USD', v: { revenue: '100' } }] } } },
      { b: null },
    );
    const m = find(v).message;
    expect(m).toBe('원화가 아닌 통화로 보고한 열이 있습니다 (환산 없음).');
  });
});

// 타입 사용(미사용 import 경고 방지)
void (undefined as unknown as CompareBasis | CompareUnit);

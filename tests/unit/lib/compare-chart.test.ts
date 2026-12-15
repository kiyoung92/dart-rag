// P3-M4 (D8, P3-21): 추세 차트 뷰 모델 — 값 없음·간격(선 끊김), 음수·0 기준선, 통화 혼합, 회사 하나, 모두 0,
// 2^53 초과 값(BigInt 기하), 비율 지표, 제목/설명/범례 텍스트, 지표 선택 목록
import { describe, expect, it } from 'vitest';
import {
  CHART_HEIGHT,
  CHART_WIDTH,
  COMPARE_CHART_MESSAGES,
  COMPARE_CHART_SERIES_STYLES,
  buildCompareChart,
  type CompareChartView,
} from '@/lib/compare-chart';
import { COMPARE_ROWS } from '@/lib/compare-metrics';
import { COMPARE_CHART_METRICS, type CompareChartMetric } from '@/lib/compare-query';
import { CA, CB, buildView, type ViewSpec } from '../../support/compare-view';

const chart = (spec: ViewSpec, q: Parameters<typeof buildView>[1] = {}): CompareChartView =>
  buildCompareChart(buildView(spec, q));

/** 계정 키 하나의 연도별 값 (null = 없음) → 사실 */
function facts(
  key: string,
  byYear: Record<number, string | null>,
  currency = 'KRW',
): Record<number, [{ currency: string; v: Record<string, string | null> }]> {
  return Object.fromEntries(
    Object.entries(byYear).map(([y, v]) => [Number(y), [{ currency, v: { [key]: v } }]]),
  );
}

const pt = (c: CompareChartView, slot: 'a' | 'b', year: number) =>
  c.series.find((s) => s.slot === slot)!.points.find((p) => p.year === year);

describe('기본: 매출액, 두 회사, 두 해', () => {
  const c = chart({
    years: [2025, 2024],
    facts: {
      [CA]: facts('revenue', { 2025: '300', 2024: '100' }),
      [CB]: facts('revenue', { 2025: '150', 2024: '50' }),
    },
  });

  it('상태 ok, 지표 revenue, 연도는 오래된 순 (왼쪽 → 오른쪽)', () => {
    expect(c.state).toBe('ok');
    expect(c.message).toBeNull();
    expect(c.metric).toBe('revenue');
    expect(c.metricLabel).toBe('매출액');
    expect(c.measure).toBe('amount');
    expect(c.years).toEqual([2024, 2025]);
    expect(c.geometry!.xTicks.map((t) => t.label)).toEqual(['2024', '2025']);
  });

  it('SVG 크기와 viewBox 가 상수와 같다', () => {
    expect(CHART_WIDTH).toBe(400);
    expect(CHART_HEIGHT).toBe(240);
    expect(c.geometry!.viewBox).toBe('0 0 400 240');
  });

  it('최댓값은 위쪽(30.0), 0 은 아래쪽(200.0) 기준선이다 (최솟값이 양수여도 0 을 포함)', () => {
    expect(pt(c, 'a', 2025)!.y).toBe('30.0');
    expect(c.geometry!.zeroY).toBe('200.0');
    // 100/300 → 200 − 170/3 = 143.3
    expect(pt(c, 'a', 2024)!.y).toBe('143.3');
    // 50/300 → 200 − 28.33 = 171.7
    expect(pt(c, 'b', 2024)!.y).toBe('171.7');
  });

  it('x 는 첫 연도 40.0, 마지막 연도 360.0', () => {
    expect(pt(c, 'a', 2024)!.x).toBe('40.0');
    expect(pt(c, 'a', 2025)!.x).toBe('360.0');
  });

  it('각 시리즈는 이어진 한 개의 path (M … L …)', () => {
    const a = c.series.find((s) => s.slot === 'a')!;
    expect(a.paths).toEqual(['M40.0 143.3 L360.0 30.0']);
  });

  it('모든 좌표 문자열은 소수 첫째 자리 숫자다 (NaN·Infinity 없음)', () => {
    const all = [
      ...c.series.flatMap((s) => s.points.flatMap((p) => [p.x, p.y])),
      ...c.geometry!.yTicks.flatMap((t) => [t.y, t.labelY]),
      ...c.geometry!.xTicks.map((t) => t.x),
      c.geometry!.zeroY,
      c.geometry!.plotLeft,
      c.geometry!.plotRight,
      c.geometry!.xLabelY,
    ];
    for (const v of all) expect(v).toMatch(/^-?\d+\.\d$/);
  });

  it('y 눈금: 0(zero)과 최댓값 두 개, 위에서 아래 순, 라벨은 화면 포매터 (300 원은 억원으로 0.0)', () => {
    const ticks = c.geometry!.yTicks;
    expect(ticks.map((t) => [t.y, t.zero, t.label])).toEqual([
      ['30.0', false, '0.0'],
      ['200.0', true, '0.0'],
    ]);
  });

  it('범례와 시리즈 모양: A 는 실선·원형, B 는 점선·사각형 (색에만 의존하지 않는다)', () => {
    expect(COMPARE_CHART_SERIES_STYLES.a).toMatchObject({ line: 'solid', marker: 'circle' });
    expect(COMPARE_CHART_SERIES_STYLES.b).toMatchObject({ line: 'dashed', marker: 'square' });
    expect(COMPARE_CHART_SERIES_STYLES.a.text).not.toBe(COMPARE_CHART_SERIES_STYLES.b.text);
    expect(c.series.map((s) => s.legend)).toEqual([
      '회사 A 가나다 — 실선·원형 표식',
      '회사 B 라마바 — 점선·사각형 표식',
    ]);
  });

  it('제목·캡션·설명은 모두 텍스트로 값을 담는다', () => {
    expect(c.title).toBe('매출액 추세 (억원)');
    expect(c.unitText).toBe('억원');
    expect(c.caption).toBe(
      '매출액 추세, 단위 억원, 기준 자동 (연결 우선). 정확한 값은 위 비교 표에 있습니다.',
    );
    expect(c.desc).toContain('매출액, 사업연도별 추세.');
    expect(c.desc).toContain('회사 A 가나다: 2024 0.0억원, 2025 0.0억원.');
    expect(c.desc).toContain('회사 B 라마바: 2024 0.0억원, 2025 0.0억원.');
    expect(c.desc).toContain('결산일 차이는 표 머리글 참조.');
  });

  it('JSON 직렬화가 된다 (bigint 가 RSC 경계를 넘지 않는다)', () => {
    expect(() => JSON.stringify(c)).not.toThrow();
  });
});

describe('단위 선택이 라벨에 반영된다', () => {
  const spec: ViewSpec = {
    years: [2025, 2024],
    facts: {
      [CA]: facts('revenue', { 2025: '300000000000', 2024: '100000000000' }),
    },
  };

  it.each([
    ['eok', '억원', '3,000.0'],
    ['mil', '백만원', '300,000'],
    ['won', '원', '300,000,000,000'],
  ] as const)('unit=%s → 단위 %s, 최댓값 눈금 %s', (unit, unitText, label) => {
    const c = chart(spec, { b: null, unit });
    expect(c.unitText).toBe(unitText);
    expect(c.title).toBe(`매출액 추세 (${unitText})`);
    expect(c.geometry!.yTicks.map((t) => t.label)).toContain(label);
  });

  it('좌표는 단위와 무관하다 (같은 값이므로)', () => {
    const e = chart(spec, { b: null, unit: 'eok' });
    const w = chart(spec, { b: null, unit: 'won' });
    expect(e.series[0]!.points).toEqual(w.series[0]!.points);
  });
});

describe('값 없음과 선 끊김', () => {
  it('중간 연도가 비면 선이 끊긴다 (별도 path, 값 하나뿐인 구간은 점만)', () => {
    const c = chart(
      {
        years: [2025, 2024, 2023, 2022, 2021],
        facts: {
          [CA]: facts('revenue', { 2025: '50', 2024: '40', 2023: null, 2022: '20', 2021: '10' }),
        },
      },
      { b: null },
    );
    const a = c.series[0]!;
    expect(a.points.map((p) => p.year)).toEqual([2021, 2022, 2024, 2025]);
    expect(a.paths).toHaveLength(2);
    expect(a.paths[0]!.startsWith('M')).toBe(true);
    expect(a.paths[0]!.match(/L/g)).toHaveLength(1);
    // 2023 은 연결선이 없다: 2022 → 2024 를 잇는 구간이 없다
    const x2022 = pt(c, 'a', 2022)!.x;
    const x2024 = pt(c, 'a', 2024)!.x;
    expect(a.paths.some((p) => p.includes(x2022) && p.includes(x2024))).toBe(false);
  });

  it('한 점뿐인 구간(양쪽이 비어 있음)은 path 가 없고 점만 남는다', () => {
    const c = chart(
      {
        years: [2025, 2024, 2023],
        facts: { [CA]: facts('revenue', { 2025: '5', 2024: null, 2023: '7' }) },
      },
      { b: null },
    );
    const a = c.series[0]!;
    expect(a.points).toHaveLength(2);
    expect(a.paths).toEqual([]);
  });

  it('desc 에 값이 없는 연도의 사유(데이터 없음)가 남는다', () => {
    const c = chart(
      {
        years: [2025, 2024],
        facts: { [CA]: facts('revenue', { 2025: '5' }) },
      },
      { b: null },
    );
    expect(c.desc).toContain('2024 데이터 없음');
    expect(c.desc).toContain('2025 ');
  });

  it('분모가 0 인 비율은 점 없이 사유 문구가 desc 에 남는다', () => {
    const c = chart(
      {
        years: [2025, 2024],
        facts: {
          [CA]: {
            2025: [{ v: { operating_income: '5', revenue: '0' } }],
            2024: [{ v: { operating_income: '5', revenue: '100' } }],
          },
        },
      },
      { b: null, metric: 'operating_margin' },
    );
    expect(pt(c, 'a', 2025)).toBeUndefined();
    expect(pt(c, 'a', 2024)).toBeDefined();
    expect(c.desc).toContain('2025 분모가 0이라 계산할 수 없음');
  });

  it('선택한 지표에 값이 하나도 없으면 no_values (그림 없음, 안내 문구)', () => {
    const c = chart(
      { years: [2025], facts: { [CA]: facts('revenue', { 2025: '5' }) } },
      { b: null, metric: 'capital_stock' },
    );
    expect(c.state).toBe('no_values');
    expect(c.message).toBe('선택한 지표의 값이 없습니다.');
    expect(c.message).toBe(COMPARE_CHART_MESSAGES.no_values);
    expect(c.geometry).toBeNull();
    expect(c.series.every((s) => s.paths.length === 0 && s.points.length === 0)).toBe(true);
  });

  it('한쪽 회사만 값이 있으면 그 회사만 그린다', () => {
    const c = chart({
      years: [2025, 2024],
      facts: {
        [CA]: facts('revenue', { 2025: '9', 2024: '3' }),
        [CB]: facts('revenue', { 2025: null, 2024: null }),
      },
    });
    expect(c.state).toBe('ok');
    expect(pt(c, 'a', 2025)).toBeDefined();
    expect(c.series.find((s) => s.slot === 'b')!.points).toEqual([]);
  });
});

describe('음수와 0 기준선', () => {
  const c = chart(
    {
      years: [2025, 2024],
      facts: { [CA]: facts('net_income', { 2025: '100', 2024: '-50' }) },
    },
    { b: null, metric: 'net_income', unit: 'won' },
  );

  it('범위는 [최솟값, 최댓값] 이고 0 은 그 안에 있다 (최댓값 30.0, 최솟값 200.0)', () => {
    expect(pt(c, 'a', 2025)!.y).toBe('30.0');
    expect(pt(c, 'a', 2024)!.y).toBe('200.0');
    // 0: 200 − 50 × 170 / 150 = 143.33 → 143.3
    expect(c.geometry!.zeroY).toBe('143.3');
  });

  it('0 눈금이 항상 있고 zero=true, 라벨은 화면 포매터의 0', () => {
    const zero = c.geometry!.yTicks.filter((t) => t.zero);
    expect(zero).toHaveLength(1);
    expect(zero[0]!.y).toBe('143.3');
    expect(zero[0]!.label).toBe('0');
  });

  it('음수 라벨은 부호를 보존한다', () => {
    expect(c.geometry!.yTicks.map((t) => t.label)).toContain('-50');
    expect(c.geometry!.yTicks.map((t) => t.label)).toContain('100');
  });

  it('모두 음수여도 0 을 포함하는 범위 (0 이 위쪽 30.0)', () => {
    const neg = chart(
      { years: [2025, 2024], facts: { [CA]: facts('net_income', { 2025: '-20', 2024: '-40' }) } },
      { b: null, metric: 'net_income', unit: 'won' },
    );
    expect(neg.geometry!.zeroY).toBe('30.0');
    expect(pt(neg, 'a', 2024)!.y).toBe('200.0');
    expect(pt(neg, 'a', 2025)!.y).toBe('115.0');
  });

  it('desc 의 음수 금액은 부호가 있다', () => {
    expect(c.desc).toContain('2024 -50원');
  });
});

describe('모두 0', () => {
  const c = chart(
    { years: [2025, 2024], facts: { [CA]: facts('revenue', { 2025: '0', 2024: '0' }) } },
    { b: null, unit: 'won' },
  );

  it('범위 0 은 1 로 두어 0 으로 나누지 않는다: 모든 점이 기준선(200.0) 위', () => {
    expect(c.state).toBe('ok');
    expect(pt(c, 'a', 2025)!.y).toBe('200.0');
    expect(pt(c, 'a', 2024)!.y).toBe('200.0');
    expect(c.geometry!.zeroY).toBe('200.0');
  });

  it('눈금은 0 하나뿐이다 (같은 위치의 눈금은 합친다)', () => {
    expect(c.geometry!.yTicks).toHaveLength(1);
    expect(c.geometry!.yTicks[0]).toMatchObject({ label: '0', zero: true, y: '200.0' });
  });

  it('모두 0 인 비율도 0.0%', () => {
    const r = chart(
      {
        years: [2025],
        facts: { [CA]: { 2025: [{ v: { operating_income: '0', revenue: '100' } }] } },
      },
      { b: null, metric: 'operating_margin' },
    );
    expect(r.state).toBe('ok');
    expect(r.geometry!.yTicks).toHaveLength(1);
    expect(r.geometry!.yTicks[0]!.label).toBe('0.0%');
  });
});

describe('2^53 을 넘는 값 (BigInt 기하)', () => {
  const big = 122129876850000001n;
  const small = 9007199254740993n; // 2^53 + 1
  const c = chart(
    {
      years: [2025, 2024],
      facts: { [CA]: facts('total_assets', { 2025: big.toString(), 2024: small.toString() }) },
    },
    { b: null, metric: 'total_assets', unit: 'won' },
  );

  it('좌표가 BigInt 정수 계산과 같다 (Number 로 변환하면 어긋나는 값)', () => {
    const tenths = (v: bigint) => {
      const n = v * 1700n;
      const q = n / big;
      const r = n % big;
      return 2000n - (2n * r >= big ? q + 1n : q);
    };
    const f = (t: bigint) => `${t / 10n}.${t % 10n}`;
    expect(pt(c, 'a', 2025)!.y).toBe(f(tenths(big)));
    expect(pt(c, 'a', 2024)!.y).toBe(f(tenths(small)));
    expect(pt(c, 'a', 2025)!.y).toBe('30.0');
  });

  it('눈금 라벨과 desc 에 정확한 정수가 쓰인다', () => {
    expect(c.geometry!.yTicks.map((t) => t.label)).toContain('122,129,876,850,000,001');
    expect(c.desc).toContain('2024 9,007,199,254,740,993원');
    expect(c.desc).toContain('2025 122,129,876,850,000,001원');
  });

  it('거의 같은 큰 값 두 개(차이 1)도 NaN 없이 그린다', () => {
    const n = chart(
      {
        years: [2025, 2024],
        facts: {
          [CA]: facts('total_assets', { 2025: '9007199254740993', 2024: '9007199254740992' }),
        },
      },
      { b: null, metric: 'total_assets' },
    );
    expect(n.state).toBe('ok');
    for (const p of n.series[0]!.points) expect(p.y).toMatch(/^\d+\.\d$/);
  });
});

describe('통화가 섞이면 금액은 그리지 않는다 (환산 없음)', () => {
  const mixed: ViewSpec = {
    years: [2025, 2024],
    facts: {
      [CA]: {
        ...facts('revenue', { 2025: '6180000000', 2024: '6270000000' }, 'USD'),
        2025: [
          {
            currency: 'USD',
            v: { revenue: '6180000000', total_liabilities: '10', total_equity: '40' },
          },
        ],
      },
      [CB]: facts('revenue', { 2025: '9714667500000', 2024: '6619296000000' }, 'KRW'),
    },
  };

  it('회사 간 통화가 다르면 currency_mixed 와 안내, 기하 없음', () => {
    const c = chart(mixed);
    expect(c.state).toBe('currency_mixed');
    expect(c.message).toBe(
      '보고 통화가 달라 금액 추세를 그리지 않습니다 (환산 없음). 비율 지표를 선택하세요.',
    );
    expect(c.geometry).toBeNull();
    expect(c.title).toBe('매출액 추세 (통화 다름)');
    expect(c.caption).toContain('통화별 상이');
  });

  it('한 회사의 연도 간 통화가 달라도 그리지 않는다', () => {
    const c = chart(
      {
        years: [2025, 2024],
        facts: {
          [CA]: {
            2025: [{ currency: 'USD', v: { revenue: '5' } }],
            2024: [{ currency: 'KRW', v: { revenue: '9' } }],
          },
        },
      },
      { b: null },
    );
    expect(c.state).toBe('currency_mixed');
  });

  it('두 회사 모두 USD 면 같은 통화이므로 그린다 (단위 라벨은 억 USD)', () => {
    const c = chart({
      years: [2025, 2024],
      facts: {
        [CA]: facts('revenue', { 2025: '30000000000', 2024: '10000000000' }, 'USD'),
        [CB]: facts('revenue', { 2025: '20000000000', 2024: '5000000000' }, 'USD'),
      },
    });
    expect(c.state).toBe('ok');
    expect(c.unitText).toBe('억 USD');
    expect(c.title).toBe('매출액 추세 (억 USD)');
    expect(c.desc).toContain('억 USD');
  });

  it('통화가 다른 열에 값이 없으면(점이 없으면) 혼합으로 보지 않는다', () => {
    const c = chart({
      years: [2025],
      facts: {
        [CA]: { 2025: [{ currency: 'USD', v: {} }] },
        [CB]: { 2025: [{ currency: 'KRW', v: { revenue: '7' } }] },
      },
    });
    expect(c.state).toBe('ok');
  });

  it('같은 데이터라도 비율 지표는 통화가 달라도 그린다', () => {
    const c = chart(
      {
        years: [2025],
        facts: {
          [CA]: { 2025: [{ currency: 'USD', v: { total_liabilities: '10', total_equity: '40' } }] },
          [CB]: { 2025: [{ currency: 'KRW', v: { total_liabilities: '30', total_equity: '40' } }] },
        },
      },
      { metric: 'debt_ratio' },
    );
    expect(c.state).toBe('ok');
    expect(c.unitText).toBe('%');
    expect(pt(c, 'a', 2025)).toBeDefined();
    expect(pt(c, 'b', 2025)).toBeDefined();
  });
});

describe('비율 지표', () => {
  const c = chart(
    {
      years: [2025, 2024],
      facts: {
        [CA]: {
          2025: [{ v: { total_liabilities: '20', total_equity: '100' } }],
          2024: [{ v: { total_liabilities: '10', total_equity: '100' } }],
        },
        [CB]: {
          2025: [{ v: { total_liabilities: '50', total_equity: '100' } }],
          2024: [{ v: { total_liabilities: '-5', total_equity: '100' } }],
        },
      },
    },
    { metric: 'debt_ratio' },
  );

  it('measure=percent, 단위 %, 값은 화면의 소수 첫째 자리 (정확값 exact) 로 계산', () => {
    expect(c.measure).toBe('percent');
    expect(c.unitText).toBe('%');
    expect(c.metricLabel).toBe('부채비율');
    expect(c.title).toBe('부채비율 추세 (%)');
    // 20.0 / 10.0 / 50.0 / -5.0 → 범위 [-5.0, 50.0]
    expect(pt(c, 'b', 2025)!.y).toBe('30.0');
    expect(pt(c, 'b', 2024)!.y).toBe('200.0');
  });

  it('눈금 라벨은 % 포맷이다 (최댓값 50.0%, 최솟값 -5.0%, 0.0%)', () => {
    const labels = c.geometry!.yTicks.map((t) => t.label);
    expect(labels).toContain('50.0%');
    expect(labels).toContain('0.0%');
  });

  it('desc 는 화면 셀 텍스트(%)를 쓴다', () => {
    expect(c.desc).toContain('2025 20.0%');
    expect(c.desc).toContain('2024 -5.0%');
    expect(c.desc).not.toContain('억원');
  });

  it('6 개 비율 지표가 모두 percent 로 그려진다', () => {
    const ratios = COMPARE_CHART_METRICS.filter(
      (m) => COMPARE_ROWS.find((r) => r.key === m)!.kind === 'ratio',
    );
    expect(ratios).toHaveLength(6);
    for (const metric of ratios) {
      const v = chart(
        {
          years: [2025],
          facts: {
            [CA]: {
              2025: [
                {
                  v: {
                    operating_income: '10',
                    net_income: '5',
                    revenue: '100',
                    total_liabilities: '20',
                    total_equity: '100',
                    current_assets: '150',
                    current_liabilities: '100',
                    total_assets: '200',
                  },
                },
              ],
            },
          },
        },
        { b: null, metric },
      );
      expect(v.measure, metric).toBe('percent');
      expect(v.state, metric).toBe('ok');
    }
  });
});

describe('회사 하나와 연도 하나', () => {
  it('회사 B 가 없으면 시리즈는 A 하나이고 범례도 하나', () => {
    const c = chart(
      { years: [2025, 2024], facts: { [CA]: facts('revenue', { 2025: '2', 2024: '1' }) } },
      { b: null },
    );
    expect(c.series.map((s) => s.slot)).toEqual(['a']);
    expect(c.series).toHaveLength(1);
    expect(c.desc).not.toContain('회사 B');
  });

  it('연도가 하나면 x 는 가운데(200.0)이고 점만 남는다', () => {
    const c = chart(
      { years: [2025], facts: { [CA]: facts('revenue', { 2025: '9' }) } },
      { b: null },
    );
    expect(pt(c, 'a', 2025)!.x).toBe('200.0');
    expect(c.geometry!.xTicks).toEqual([{ x: '200.0', label: '2025' }]);
    expect(c.series[0]!.paths).toEqual([]);
  });
});

describe('눈금 겹침 방지', () => {
  /** 라벨이 있는 눈금끼리의 간격(SVG 단위)이 모두 14 이상인지 */
  const expectLabeledGap = (c: CompareChartView): void => {
    const ys = c
      .geometry!.yTicks.filter((t) => t.label !== null)
      .map((t) => Number(t.y))
      .sort((p, q) => p - q);
    for (let i = 1; i < ys.length; i += 1) expect(ys[i]! - ys[i - 1]!).toBeGreaterThanOrEqual(14);
  };

  it('최솟값이 0 에 아주 가까우면 최솟값·최댓값 라벨이 남고 0 라벨만 빠진다 (0 기준선 눈금은 남는다)', () => {
    const c = chart(
      {
        years: [2025, 2024],
        facts: { [CA]: facts('net_income', { 2025: '1000000', 2024: '-1' }) },
      },
      { b: null, metric: 'net_income', unit: 'won' },
    );
    const ticks = c.geometry!.yTicks;
    const labels = ticks.map((t) => t.label);
    expect(labels).toContain('1,000,000');
    expect(labels).toContain('-1');
    expect(labels).not.toContain('0');
    // 0 기준선은 라벨 없는 눈금(label null)으로 남고 zeroY 와 같은 y 이다
    const zero = ticks.filter((t) => t.zero);
    expect(zero).toHaveLength(1);
    expect(zero[0]!.label).toBeNull();
    expect(zero[0]!.y).toBe(c.geometry!.zeroY);
    expect(ticks).toHaveLength(3);
    expectLabeledGap(c);
  });

  it('최댓값이 0 에 아주 가까우면(거울 사례) 최댓값·최솟값 라벨이 남고 0 기준선만 라벨 없이 남는다', () => {
    const c = chart(
      {
        years: [2025, 2024],
        facts: { [CA]: facts('net_income', { 2025: '1', 2024: '-1000000' }) },
      },
      { b: null, metric: 'net_income', unit: 'won' },
    );
    const ticks = c.geometry!.yTicks;
    const labels = ticks.map((t) => t.label);
    expect(labels).toContain('1');
    expect(labels).toContain('-1,000,000');
    expect(labels).not.toContain('0');
    const zero = ticks.filter((t) => t.zero);
    expect(zero).toHaveLength(1);
    expect(zero[0]!.label).toBeNull();
    expect(zero[0]!.y).toBe(c.geometry!.zeroY);
    expectLabeledGap(c);
  });

  it('QA 사례: −50억 대 3,000억 (억원) 은 3,000.0 과 -50.0 라벨이 모두 보이고 0 기준선이 남는다', () => {
    const c = chart(
      {
        years: [2025, 2024],
        facts: {
          [CA]: facts('operating_income', { 2025: '300000000000', 2024: '-5000000000' }),
        },
      },
      { b: null, metric: 'operating_income', unit: 'eok' },
    );
    const ticks = c.geometry!.yTicks;
    const labels = ticks.map((t) => t.label);
    expect(labels).toContain('3,000.0');
    expect(labels).toContain('-50.0');
    expect(labels).not.toContain('0.0');
    const zero = ticks.filter((t) => t.zero);
    expect(zero).toHaveLength(1);
    expect(zero[0]!.label).toBeNull();
    expect(zero[0]!.y).toBe(c.geometry!.zeroY);
    expectLabeledGap(c);
  });

  it('0 이 충분히 떨어져 있으면 세 라벨이 모두 남고 y 오름차순(위에서 아래)이다', () => {
    const c = chart(
      {
        years: [2025, 2024],
        facts: { [CA]: facts('net_income', { 2025: '100', 2024: '-50' }) },
      },
      { b: null, metric: 'net_income', unit: 'won' },
    );
    const ticks = c.geometry!.yTicks;
    expect(ticks.map((t) => t.label)).toEqual(['100', '0', '-50']);
    const ys = ticks.map((t) => Number(t.y));
    expect([...ys].sort((p, q) => p - q)).toEqual(ys);
    expectLabeledGap(c);
  });

  it('최솟값이 0 이면 0 라벨이 그대로 남는다 (라벨 null 눈금 없음)', () => {
    const c = chart(
      { years: [2025], facts: { [CA]: facts('revenue', { 2025: '300' }) } },
      { b: null },
    );
    const ticks = c.geometry!.yTicks;
    expect(ticks.every((t) => t.label !== null)).toBe(true);
    expect(ticks.filter((t) => t.zero)).toHaveLength(1);
    expect(ticks.find((t) => t.zero)!.label).toBe('0.0'); // 기본 단위는 억원
  });
});

describe('지표 선택 목록', () => {
  const c = chart({ years: [2025], facts: { [CA]: facts('revenue', { 2025: '1' }) } }, { b: null });

  it('금액 12 + 재무비율 6 두 묶음이고 순서는 표의 행 순서', () => {
    expect(c.optionGroups.map((g) => g.label)).toEqual(['금액', '재무비율']);
    expect(c.optionGroups[0]!.options).toHaveLength(12);
    expect(c.optionGroups[1]!.options).toHaveLength(6);
    const values = c.optionGroups.flatMap((g) => g.options.map((o) => o.value));
    expect(new Set(values)).toEqual(new Set(COMPARE_CHART_METRICS));
    const rowOrder = COMPARE_ROWS.map((r) => r.key as string);
    const pos = c.optionGroups[0]!.options.map((o) => rowOrder.indexOf(o.value));
    expect(pos).toEqual([...pos].sort((x, y) => x - y));
  });

  it('라벨은 표의 행 라벨과 같다 (증감률 행은 없다)', () => {
    for (const g of c.optionGroups) {
      for (const o of g.options) {
        expect(o.label).toBe(COMPARE_ROWS.find((r) => r.key === o.value)!.label);
        expect(o.label).not.toContain('증감률');
      }
    }
  });
});

describe('표와 같은 값을 그린다 (기준 해석·적대적 이름)', () => {
  it('basis=ofs 이면 별도 열의 값을 쓴다 (표의 셀 그대로)', () => {
    const c = chart(
      {
        years: [2025],
        facts: {
          [CA]: {
            2025: [
              { fs: 'CFS', v: { revenue: '900' } },
              { fs: 'OFS', v: { revenue: '100' } },
            ],
          },
        },
      },
      { b: null, basis: 'ofs', unit: 'won' },
    );
    expect(c.desc).toContain('2025 100원');
    expect(c.caption).toContain('기준 별도');
  });

  it('회사 이름은 텍스트일 뿐이다 (범례·설명에 그대로)', () => {
    const c = chart(
      {
        years: [2025],
        names: { [CA]: '<img src=x onerror=alert(1)>' },
        facts: { [CA]: facts('revenue', { 2025: '4' }) },
      },
      { b: null },
    );
    expect(c.series[0]!.legend).toContain('<img src=x onerror=alert(1)>');
    expect(c.desc).toContain('<img src=x onerror=alert(1)>');
  });

  it('결산일이 달라도 x 는 사업연도이고 설명이 표 머리글을 가리킨다', () => {
    const c = chart(
      {
        years: [2025, 2024],
        facts: {
          [CA]: {
            2025: [{ periodEnd: '2025-03-31', v: { revenue: '2' } }],
            2024: [{ periodEnd: '2024-03-31', v: { revenue: '1' } }],
          },
          [CB]: {
            2025: [{ periodEnd: '2025-12-31', v: { revenue: '2' } }],
            2024: [{ periodEnd: '2024-12-31', v: { revenue: '1' } }],
          },
        },
      },
      {},
    );
    expect(c.years).toEqual([2024, 2025]);
    expect(pt(c, 'a', 2025)!.x).toBe(pt(c, 'b', 2025)!.x);
    expect(c.desc).toContain('결산일 차이는 표 머리글 참조');
  });

  it('차이 열은 그리지 않는다 (회사 시리즈만)', () => {
    const c = chart({
      years: [2025],
      facts: {
        [CA]: facts('revenue', { 2025: '5' }),
        [CB]: facts('revenue', { 2025: '3' }),
      },
    });
    expect(c.series.map((s) => s.slot)).toEqual(['a', 'b']);
    expect(c.series.flatMap((s) => s.points)).toHaveLength(2);
  });

  it.each(COMPARE_CHART_METRICS)(
    '지표 %s 로 어떤 입력에서도 던지지 않는다',
    (metric: CompareChartMetric) => {
      expect(() =>
        chart(
          {
            years: [2025, 2024],
            facts: {
              [CA]: { 2025: [{ v: { revenue: '0', total_equity: '-1' } }], 2024: [{ v: {} }] },
            },
          },
          { metric },
        ),
      ).not.toThrow();
    },
  );
});

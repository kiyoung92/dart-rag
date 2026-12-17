// P4-M3 (P4-17, ADR-121/124): 최대주주 그룹 지분율 추세 차트 뷰 모델 (BigInt 고정소수점, 사업연도 비례 x, 한 계열)
// 좌표·라벨·desc 는 정확 문자열로 검증하고 NaN·Infinity·-0 이 어디에도 없음을 확인한다
import { describe, expect, it } from 'vitest';
import {
  buildOwnershipChart,
  OWNERSHIP_CHART_HEIGHT,
  OWNERSHIP_CHART_WIDTH,
} from '@/lib/ownership-chart';
import { formatRate } from '@/lib/ownership-format';
import {
  OWNERSHIP_TREND_COPY,
  ownershipTrendPointText,
  type OwnershipTrendPoint,
} from '@/lib/ownership-view';

/** 그리는 점 */
function plotted(year: number, rate: string, over: Partial<OwnershipTrendPoint> = {}) {
  return {
    bsnsYear: year,
    stlmDt: `${year}-12-31`,
    rate,
    rateText: formatRate(rate),
    stockKindLabel: '보통주',
    isCommonStock: true,
    gapReason: null,
    ...over,
  } satisfies OwnershipTrendPoint;
}

/** 빈 칸 점 (보고는 있지만 값이 없다) */
function gap(year: number, reason: string, over: Partial<OwnershipTrendPoint> = {}) {
  return {
    bsnsYear: year,
    stlmDt: `${year}-12-31`,
    rate: null,
    rateText: null,
    stockKindLabel: null,
    isCommonStock: false,
    gapReason: reason,
    ...over,
  } satisfies OwnershipTrendPoint;
}

const FORBIDDEN = /NaN|Infinity|undefined|\[object Object\]|(?<![\w.])-0(?![\d.]*[1-9])/;
const allStrings = (v: unknown): string[] => {
  if (typeof v === 'string') return [v];
  if (Array.isArray(v)) return v.flatMap(allStrings);
  if (v !== null && typeof v === 'object') return Object.values(v).flatMap(allStrings);
  return [];
};

describe('buildOwnershipChart: 상태와 문구', () => {
  it('점이 없으면 no_points 이고 안내 문구만 있다 (기하 없음)', () => {
    for (const trend of [[], [gap(2025, '합계 행 없음')]]) {
      const c = buildOwnershipChart(trend);
      expect(c.state).toBe('no_points');
      expect(c.message).toBe(OWNERSHIP_TREND_COPY.noPoints);
      expect(c.geometry).toBeNull();
      expect(c.paths).toEqual([]);
      expect(c.points).toEqual([]);
    }
  });

  it('빈 입력이면 desc 는 빈 문자열이고, 빈 칸만 있으면 desc 가 모든 연도와 사유를 나열한다', () => {
    expect(buildOwnershipChart([]).desc).toBe('');
    const c = buildOwnershipChart([gap(2023, '합계 행 없음'), gap(2025, '합계 행이 여러 개')]);
    expect(c.desc).toBe('2023 데이터 없음 (합계 행 없음), 2025 데이터 없음 (합계 행이 여러 개).');
    expect(c.years).toEqual([2023, 2025]);
  });

  it('제목·캡션은 공개 문구 상수이고 desc 는 보고가 있는 모든 연도를 오래된 순으로 나열한다', () => {
    const c = buildOwnershipChart([
      plotted(2025, '52.00'),
      gap(2023, '합계 행이 여러 개'),
      plotted(2021, '51.23'),
    ]);
    expect(c.title).toBe('최대주주 그룹 지분율 추세 (%)');
    expect(c.caption).toBe(
      '사업보고서 기말 기준, 출처: 최대주주 현황. 정확한 값은 위 사업연도별 합계 표에 있습니다. 수집하지 않은 사업연도는 점이 없습니다.',
    );
    expect(c.desc).toBe('2021 51.23%, 2023 데이터 없음 (합계 행이 여러 개), 2025 52.00%.');
    expect(c.years).toEqual([2021, 2023, 2025]);
  });

  it('값이 비어 있는 사유(데이터 없음)는 괄호를 덧붙이지 않는다', () => {
    const c = buildOwnershipChart([
      plotted(2024, '50'),
      gap(2025, '데이터 없음', { stockKindLabel: '보통주', rateText: null }),
    ]);
    expect(c.desc).toBe('2024 50%, 2025 데이터 없음.');
  });

  it('desc 의 값은 합계 표 기말 칸 문자열(rateText)과 같고 그리는 점의 라벨도 같다', () => {
    const trend = [plotted(2022, '10.50'), plotted(2024, '11.2'), plotted(2025, '0.00')];
    const c = buildOwnershipChart(trend);
    for (const p of trend) {
      expect(c.desc).toContain(`${p.bsnsYear} ${p.rateText}`);
      expect(ownershipTrendPointText(p)).toBe(`${p.bsnsYear} ${p.rateText}`);
    }
    expect(c.points.map((p) => p.label)).toEqual(['10.50%', '11.2%', '0.00%']);
  });

  it('입력 순서에 기대지 않고 연도 오름차순으로 만든다', () => {
    const asc = buildOwnershipChart([
      plotted(2021, '10'),
      plotted(2023, '12'),
      plotted(2025, '14'),
    ]);
    const shuffled = buildOwnershipChart([
      plotted(2025, '14'),
      plotted(2021, '10'),
      plotted(2023, '12'),
    ]);
    expect(shuffled).toEqual(asc);
  });
});

describe('buildOwnershipChart: 기하 (사업연도 비례 x)', () => {
  it('x 는 사업연도에 비례한다: 수집하지 않은 연도는 간격으로 보인다', () => {
    // 2021·2023·2024·2025: 첫 점 24+16=40, 마지막 점 384-24=360, 폭 320 을 4 구간(2021→2025)에 비례
    const c = buildOwnershipChart([
      plotted(2021, '10'),
      plotted(2023, '12'),
      plotted(2024, '13'),
      plotted(2025, '14'),
    ]);
    expect(c.points.map((p) => [p.year, p.x])).toEqual([
      [2021, '40.0'],
      [2023, '200.0'],
      [2024, '280.0'],
      [2025, '360.0'],
    ]);
    expect(c.geometry!.xTicks.map((t) => [t.label, t.x])).toEqual([
      ['2021', '40.0'],
      ['2023', '200.0'],
      ['2024', '280.0'],
      ['2025', '360.0'],
    ]);
  });

  it('연도가 하나면 가운데에 놓는다', () => {
    const c = buildOwnershipChart([plotted(2025, '52.00')]);
    expect(c.points).toHaveLength(1);
    expect(c.points[0]!.x).toBe('200.0');
    expect(c.paths).toEqual([]);
  });

  it('viewBox 는 상수와 같고 y 는 그림 영역 안(30..200)이다', () => {
    const c = buildOwnershipChart([plotted(2023, '40'), plotted(2025, '60')]);
    expect(c.geometry!.viewBox).toBe(`0 0 ${OWNERSHIP_CHART_WIDTH} ${OWNERSHIP_CHART_HEIGHT}`);
    expect(OWNERSHIP_CHART_WIDTH).toBe(400);
    expect(OWNERSHIP_CHART_HEIGHT).toBe(240);
    for (const p of c.points) {
      const y = Number(p.y);
      expect(y).toBeGreaterThanOrEqual(30);
      expect(y).toBeLessThanOrEqual(200);
    }
  });

  it('값이 클수록 위(y 가 작다)이고 y 범위는 0 을 포함한다 (최솟값이 양수여도 0 기준선은 아래)', () => {
    const c = buildOwnershipChart([plotted(2023, '40'), plotted(2025, '60')]);
    const [a, b] = c.points;
    expect(Number(b!.y)).toBeLessThan(Number(a!.y));
    // 최댓값 60 → 위 끝(30.0), 0 → 아래 끝(200.0), 40 → 200 - 40/60*170 = 86.7
    expect(b!.y).toBe('30.0');
    expect(c.geometry!.zeroY).toBe('200.0');
    expect(a!.y).toBe('86.7');
  });

  it('음수 값이 있어도 영역 안이고 0 기준선이 그 사이에 있다', () => {
    const c = buildOwnershipChart([plotted(2023, '-5'), plotted(2025, '15')]);
    const ys = c.points.map((p) => Number(p.y));
    expect(ys[0]).toBe(200);
    expect(ys[1]).toBe(30);
    const zero = Number(c.geometry!.zeroY);
    expect(zero).toBeGreaterThan(30);
    expect(zero).toBeLessThan(200);
  });

  it('모든 값이 0 이면 범위를 1 로 두어 0 으로 나누지 않고 0 기준선에 놓는다', () => {
    const c = buildOwnershipChart([plotted(2023, '0.00'), plotted(2025, '0')]);
    expect(c.state).toBe('ok');
    expect(c.points.map((p) => p.y)).toEqual(['200.0', '200.0']);
    expect(c.geometry!.zeroY).toBe('200.0');
    expect(JSON.stringify(c)).not.toMatch(FORBIDDEN);
  });
});

describe('buildOwnershipChart: 선과 빈 칸', () => {
  it('이어지는 점끼리 한 path 로 잇는다', () => {
    const c = buildOwnershipChart([plotted(2023, '40'), plotted(2024, '50'), plotted(2025, '60')]);
    expect(c.paths).toHaveLength(1);
    expect(c.paths[0]).toMatch(/^M[\d.]+ [\d.]+ L[\d.]+ [\d.]+ L[\d.]+ [\d.]+$/);
  });

  it('값이 없는 연도(빈 칸)에서 선이 끊긴다: 한 점짜리 구간은 선 없이 표식만 있다', () => {
    const c = buildOwnershipChart([
      plotted(2021, '10'),
      plotted(2022, '11'),
      gap(2023, '합계 행이 여러 개'),
      plotted(2024, '13'),
      gap(2025, '합계 행 없음'),
    ]);
    // 2021-2022 만 한 선, 2024 는 점 하나뿐이라 선이 없다
    expect(c.paths).toHaveLength(1);
    expect(c.points.map((p) => p.year)).toEqual([2021, 2022, 2024]);
    // 빈 칸 연도도 x 축 연도 라벨에는 남는다
    expect(c.geometry!.xTicks.map((t) => t.label)).toEqual([
      '2021',
      '2022',
      '2023',
      '2024',
      '2025',
    ]);
  });

  it('빈 칸으로 나뉜 두 구간은 각자 선이 된다', () => {
    const c = buildOwnershipChart([
      plotted(2020, '10'),
      plotted(2021, '11'),
      gap(2022, '데이터 없음'),
      plotted(2023, '13'),
      plotted(2024, '14'),
    ]);
    expect(c.paths).toHaveLength(2);
  });

  it('한 계열이다: 점은 한 목록에만 있고 같은 연도에 둘이 생기지 않는다', () => {
    const c = buildOwnershipChart([plotted(2023, '10'), plotted(2025, '12')]);
    expect(new Set(c.points.map((p) => p.year)).size).toBe(c.points.length);
  });
});

describe('buildOwnershipChart: 정확성 (BigInt, 소수 자릿수 섞임, 긴 소수)', () => {
  it('소수 자릿수가 섞여도 자릿수를 맞춰 정확하게 비교한다 (50.5 < 50.55)', () => {
    const c = buildOwnershipChart([plotted(2023, '50.5'), plotted(2025, '50.55')]);
    expect(Number(c.points[1]!.y)).toBeLessThan(Number(c.points[0]!.y));
    expect(c.points[1]!.y).toBe('30.0');
    // 0 에서 최댓값까지 170 중 50.5/50.55 비율: 200 - 5050*170/5055 = 30.17 → 30.2 아닌 반올림 규칙
    expect(c.points[0]!.y).toBe('30.2');
  });

  it('Number 로 구분할 수 없는 긴 소수도 점을 구분한다 (0.123456789012345678 대 …679)', () => {
    const a = '99.123456789012345678';
    const b = '99.123456789012345679';
    const c = buildOwnershipChart([plotted(2023, a), plotted(2025, b)]);
    expect(c.state).toBe('ok');
    // 라벨은 정확 문자열 그대로
    expect(c.points.map((p) => p.label)).toEqual([`${a}%`, `${b}%`]);
    expect(c.desc).toBe(`2023 ${a}%, 2025 ${b}%.`);
  });

  it('틱 라벨은 보고된 정확 문자열(formatRate)이고 0 은 "0%" 이다', () => {
    const c = buildOwnershipChart([plotted(2023, '-20.50'), plotted(2025, '52.00')]);
    const labels = c.geometry!.yTicks.map((t) => t.label);
    expect(labels).toContain('52.00%');
    expect(labels).toContain('-20.50%');
    expect(labels).toContain('0%');
    // 위에서 아래 순서: 최댓값 → 0 → 최솟값
    const ys = c.geometry!.yTicks.map((t) => Number(t.y));
    expect([...ys].sort((p, q) => p - q)).toEqual(ys);
  });

  it('0 기준선 라벨은 눈금이 너무 가까우면 빠지지만 기준선(zero 눈금)은 항상 남는다', () => {
    // 최솟값이 0 에 아주 가까워 라벨이 겹친다 (최솟값 -2.5 와 0 은 17 단위보다 가깝다)
    const c = buildOwnershipChart([plotted(2023, '-2.50'), plotted(2025, '52.00')]);
    const zero = c.geometry!.yTicks.find((t) => t.zero);
    expect(zero).toBeDefined();
    expect(zero!.label).toBeNull();
    expect(c.geometry!.zeroY).toBe(zero!.y);
  });

  it('#120: 눈금 간격이 14~17 단위면 0 라벨을 뺀다 (최소 간격 17 단위, 기준선은 남는다)', () => {
    // 최솟값 -5, 최댓값 50 → 0 과 최솟값 사이 ≈15.5 단위 (이전 최소 간격 14 에서는 라벨이 남던 경우)
    const c = buildOwnershipChart([plotted(2023, '-5.00'), plotted(2025, '50.00')]);
    const zero = c.geometry!.yTicks.find((t) => t.zero)!;
    expect(zero.label).toBeNull();
    expect(c.geometry!.yTicks.map((t) => t.label).filter((l) => l !== null)).toEqual([
      '50.00%',
      '-5.00%',
    ]);
    // 간격이 17 단위 이상이면 세 라벨이 모두 남는다 (최솟값 -10, 최댓값 50 → ≈28 단위)
    const wide = buildOwnershipChart([plotted(2023, '-10.00'), plotted(2025, '50.00')]);
    expect(wide.geometry!.yTicks.map((t) => t.label)).toEqual(['50.00%', '0%', '-10.00%']);
  });

  it('#120: 라벨이 붙은 눈금끼리는 항상 17 단위 이상 떨어져 있다 (최솟값을 바꿔 가며 확인)', () => {
    for (let neg = 1; neg <= 40; neg++) {
      const c = buildOwnershipChart([plotted(2023, `-${neg}.00`), plotted(2025, '50.00')]);
      const ys = c.geometry!.yTicks.filter((t) => t.label !== null).map((t) => Number(t.y));
      for (let i = 1; i < ys.length; i++) {
        expect(ys[i]! - ys[i - 1]!, `최솟값 -${neg}`).toBeGreaterThanOrEqual(17);
      }
    }
  });

  it('형식이 틀린 rate 점은 그리지 않는다 (NaN 을 만들지 않는다)', () => {
    const c = buildOwnershipChart([
      plotted(2022, '10'),
      { ...plotted(2023, '12'), rate: '1e3' },
      { ...plotted(2024, '12'), rate: 'abc' },
      { ...plotted(2025, '12'), rate: null },
    ]);
    expect(c.points.map((p) => p.year)).toEqual([2022]);
    expect(JSON.stringify(c)).not.toMatch(FORBIDDEN);
  });

  it('gapReason 이 있는 점은 rate 가 있어도 그리지 않는다 (한 계열 규칙)', () => {
    const c = buildOwnershipChart([
      plotted(2023, '12', { isCommonStock: false, stockKindLabel: '우선주' }),
      plotted(2025, '9', {
        rate: null,
        isCommonStock: false,
        stockKindLabel: '우선주',
        gapReason: '보통주 합계 행 아님 (우선주)',
      }),
    ]);
    expect(c.points.map((p) => p.year)).toEqual([2023]);
    expect(c.desc).toBe('2023 12%, 2025 데이터 없음 (보통주 합계 행 아님 (우선주)).');
  });
});

describe('buildOwnershipChart: NaN·Infinity·-0 이 출력 어디에도 없다 (P4-17)', () => {
  const cases: Array<[string, OwnershipTrendPoint[]]> = [
    ['0 과 양수', [plotted(2023, '0'), plotted(2025, '52.00')]],
    ['음수 0 표기', [plotted(2023, '-0'), plotted(2025, '-0.00')]],
    ['음수 섞임', [plotted(2022, '-0.50'), plotted(2024, '0.00'), plotted(2025, '3')]],
    ['단일 0', [plotted(2025, '0.00')]],
    ['긴 소수', [plotted(2024, '12.3456789012345678901234567890'), plotted(2025, '12.3')]],
    ['아주 큰 연도 간격', [plotted(1990, '1'), plotted(2025, '2')]],
    ['빈 칸 섞임', [gap(2022, '합계 행 없음'), plotted(2024, '5'), gap(2025, '데이터 없음')]],
  ];
  for (const [name, trend] of cases) {
    it(name, () => {
      const c = buildOwnershipChart(trend);
      for (const s of allStrings(c)) expect(s, s).not.toMatch(FORBIDDEN);
      // 모든 좌표는 '숫자.숫자' 형식의 비음수다
      for (const p of c.points) {
        expect(p.x).toMatch(/^\d+\.\d$/);
        expect(p.y).toMatch(/^\d+\.\d$/);
      }
      for (const d of c.paths) expect(d).toMatch(/^M\d+\.\d \d+\.\d( L\d+\.\d \d+\.\d)+$/);
    });
  }
});

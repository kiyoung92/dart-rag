// 재무 비교 추세 차트 뷰 모델 (브라우저·서버 공용, isomorphic, 순수 함수, P3-M4 D8/P3-21).
// - 입력: buildCompareTable 이 만든 표 뷰 모델. 표와 같은 행·열·셀만 읽으므로 차트는 항상 표와 같은 값을 그린다
//   (기준 해석·통화·빈 셀 사유가 표와 같다)
// - 출력: SVG 에 그대로 넣을 문자열만 (좌표는 SVG 단위의 소수 첫째 자리 문자열). bigint 는 RSC 경계를 넘지 않는다
// - 모든 좌표 계산은 BigInt 고정소수점(1/10 SVG 단위)으로 한다. 금액을 Number 로 바꾸지 않는다 (2^53 초과 값이 있다)
//
// 데이터 규칙
//   - 값이 없는 셀(빈 셀)은 점을 찍지 않고 선을 끊는다 (구간을 나눈다). 설명(desc)에는 사유를 적는다
//   - y 범위는 항상 0 을 포함한다: [min(0, 최솟값), max(0, 최댓값)]. 0 기준선을 강조한다. 범위가 0 이면 1 로 둔다
//   - y 눈금 라벨은 최댓값 → 최솟값 → 0 순으로 우선한다. 라벨끼리 너무 가까우면 뒤의 것을 뺀다.
//     0 라벨이 빠져도 0 기준선(눈금선)은 항상 그린다 (label 이 null 인 눈금)
//   - 금액 지표에서 그릴 값의 보고 통화가 둘 이상이면(회사 간 또는 한 회사의 연도 간) 차트를 그리지 않는다 (환산 없음)
//   - x 축은 사업연도 (표와 같음). 결산일이 달라도 같은 사업연도로 놓는다
//
// 서버 모듈을 import 하지 않는다.

import {
  formatAmountBig,
  formatPercentTenths,
  roundDivHalfAwayFromZero,
  unitLabel,
} from './compare-format';
import {
  COMPARE_ROWS,
  COMPARE_SLOT_LABELS,
  type CompareCompanyColumn,
  type CompareTableView,
} from './compare-metrics';
import { COMPARE_CHART_METRICS, type CompareChartMetric, type CompareSlot } from './compare-query';

// ---------------------------------------------------------------------------
// 기하 상수 (SVG 단위. 계산은 1/10 단위 BigInt)
// ---------------------------------------------------------------------------

/** viewBox 너비·높이 */
export const CHART_WIDTH = 400;
export const CHART_HEIGHT = 240;

/** 그림 영역 (1/10 SVG 단위) */
const PLOT_LEFT = 160n; // 16
const PLOT_RIGHT = 3840n; // 384
const PLOT_TOP = 300n; // 30
const PLOT_BOTTOM = 2000n; // 200
/** 첫·마지막 연도를 그림 영역 가장자리에서 띄우는 여백 */
const X_PAD = 240n; // 24
/** x 축 연도 라벨의 기준선 */
const X_LABEL_Y = 2200n; // 220
/** y 눈금 라벨을 눈금선 위로 띄우는 거리 */
const Y_LABEL_GAP = 40n; // 4
/** y 눈금 사이 최소 간격 (라벨 글자 크기 12 보다 조금 크게) */
const Y_TICK_MIN_GAP = 140n; // 14

/** 1/10 단위 정수 → SVG 좌표 문자열 (예: 1234n → '123.4', -5n → '-0.5') */
function coord(tenths: bigint): string {
  const neg = tenths < 0n;
  const abs = neg ? -tenths : tenths;
  return `${neg ? '-' : ''}${abs / 10n}.${abs % 10n}`;
}

// ---------------------------------------------------------------------------
// 뷰 모델
// ---------------------------------------------------------------------------

export type CompareChartState = 'ok' | 'currency_mixed' | 'no_values';

export const COMPARE_CHART_MESSAGES: Record<Exclude<CompareChartState, 'ok'>, string> = {
  currency_mixed:
    '보고 통화가 달라 금액 추세를 그리지 않습니다 (환산 없음). 비율 지표를 선택하세요.',
  no_values: '선택한 지표의 값이 없습니다.',
};

/** 시리즈 모양 (색에만 의존하지 않도록 선 모양·표식 모양을 다르게 한다) */
export interface CompareChartSeriesStyle {
  line: 'solid' | 'dashed';
  marker: 'circle' | 'square';
  /** 범례 문구 (예: '실선·원형 표식') */
  text: string;
}

export const COMPARE_CHART_SERIES_STYLES: Record<CompareSlot, CompareChartSeriesStyle> = {
  a: { line: 'solid', marker: 'circle', text: '실선·원형 표식' },
  b: { line: 'dashed', marker: 'square', text: '점선·사각형 표식' },
};

export interface CompareChartPoint {
  year: number;
  x: string;
  y: string;
}

export interface CompareChartSeries {
  slot: CompareSlot;
  /** '회사 A' | '회사 B' */
  slotLabel: string;
  corpName: string;
  style: CompareChartSeriesStyle;
  /** 범례 문구 (예: '회사 A 삼성전자 — 실선·원형 표식') */
  legend: string;
  /** 값이 이어지는 구간별 path d (값이 하나뿐인 구간은 선 없이 표식만 그린다) */
  paths: string[];
  points: CompareChartPoint[];
}

export interface CompareChartTick {
  /** 눈금선 y */
  y: string;
  /** 라벨 기준선 y (눈금선 바로 위) */
  labelY: string;
  /** 화면 포매터로 만든 라벨 (예: '2,796,048.0', '-4.0%'). null 이면 눈금선만 그리고 라벨은 그리지 않는다
   *  (최솟값·최댓값 라벨과 겹쳐 0 라벨을 뺀 경우. 0 기준선은 남긴다) */
  label: string | null;
  zero: boolean;
}

export interface CompareChartXTick {
  x: string;
  label: string;
}

export interface CompareChartGeometry {
  viewBox: string;
  plotLeft: string;
  plotRight: string;
  /** 연도 라벨 기준선 */
  xLabelY: string;
  /** 0 기준선 y */
  zeroY: string;
  xTicks: CompareChartXTick[];
  /** 최댓값·최솟값·0 눈금 (위에서 아래 순). 라벨은 최댓값·최솟값 우선, 0 기준선은 라벨이 없어도 항상 있다 */
  yTicks: CompareChartTick[];
}

export interface CompareChartOption {
  value: CompareChartMetric;
  label: string;
}

export interface CompareChartOptionGroup {
  label: string;
  options: CompareChartOption[];
}

export interface CompareChartView {
  metric: CompareChartMetric;
  metricLabel: string;
  /** 'amount' 이면 금액, 'percent' 이면 비율 */
  measure: 'amount' | 'percent';
  /** 단위 이름 (예: '억원', '억 USD', '%') */
  unitText: string;
  state: CompareChartState;
  /** state 가 ok 가 아닐 때 안내 문구 */
  message: string | null;
  /** SVG <title> (예: '매출액 추세 (억원)') */
  title: string;
  /** SVG <desc>: 모든 값을 텍스트로 */
  desc: string;
  /** <figcaption> */
  caption: string;
  /** 사업연도 (오래된 연도 → 최신, 왼쪽 → 오른쪽) */
  years: number[];
  series: CompareChartSeries[];
  /** state 가 ok 일 때만 */
  geometry: CompareChartGeometry | null;
  /** 지표 선택 목록 (금액·비율 묶음) */
  optionGroups: CompareChartOptionGroup[];
}

// ---------------------------------------------------------------------------
// 계산
// ---------------------------------------------------------------------------

const ROW_LABELS = new Map(COMPARE_ROWS.map((r) => [r.key, r] as const));

/** 지표 선택 목록. 순서는 표의 행 순서와 같다 */
function buildOptionGroups(): CompareChartOptionGroup[] {
  const amount: CompareChartOption[] = [];
  const ratio: CompareChartOption[] = [];
  for (const key of COMPARE_CHART_METRICS) {
    const def = ROW_LABELS.get(key);
    if (!def) continue;
    (def.kind === 'ratio' ? ratio : amount).push({ value: key, label: def.label });
  }
  return [
    { label: '금액', options: amount },
    { label: '재무비율', options: ratio },
  ];
}

/** 정확값 문자열 → 계산용 정수. 금액은 그대로, 비율은 '12.3' → 123n (1/10 %) */
function exactToBig(exact: string, measure: 'amount' | 'percent'): bigint | null {
  const re = measure === 'amount' ? /^-?[0-9]+$/ : /^-?[0-9]+\.[0-9]$/;
  if (!re.test(exact)) return null;
  return BigInt(exact.replace('.', ''));
}

interface RawPoint {
  year: number;
  v: bigint | null;
  /** desc 에 쓸 값 텍스트 (예: '2,796,048.0억원', '데이터 없음') */
  text: string;
  currency: string | null;
}

export function buildCompareChart(view: CompareTableView): CompareChartView {
  const metric = view.query.metric;
  const def = ROW_LABELS.get(metric);
  const metricLabel = def?.label ?? metric;
  const measure: 'amount' | 'percent' = def?.kind === 'ratio' ? 'percent' : 'amount';
  const unit = view.query.unit;
  const row = view.rows.find((r) => r.key === metric) ?? null;

  // 오래된 연도 → 최신
  const years = [...view.years].sort((x, y) => x - y);

  // 회사 열만 슬롯·연도별로 모은다 (차이 열 제외)
  const bySlot = new Map<CompareSlot, { corpName: string; points: RawPoint[] }>();
  view.columns.forEach((col, i) => {
    if (col.kind !== 'company') return;
    const c: CompareCompanyColumn = col;
    const cell = row?.cells[i];
    let point: RawPoint;
    if (cell && cell.kind === 'value') {
      const v = exactToBig(cell.exact, measure);
      const suffix = measure === 'amount' ? c.unitLabel : '';
      point = {
        year: c.year,
        v,
        text: v === null ? '데이터 없음' : `${cell.text}${suffix}`,
        currency: c.currency,
      };
    } else if (cell && cell.kind === 'empty') {
      point = { year: c.year, v: null, text: cell.srLabel, currency: c.currency };
    } else if (cell) {
      // 금액·비율 행에는 전환 셀이 없지만, 있으면 점 없이 문구만 남긴다
      point = { year: c.year, v: null, text: cell.text, currency: c.currency };
    } else {
      point = { year: c.year, v: null, text: '데이터 없음', currency: c.currency };
    }
    const entry = bySlot.get(c.slot) ?? { corpName: c.corpName, points: [] };
    entry.points.push(point);
    bySlot.set(c.slot, entry);
  });

  const slots = (['a', 'b'] as const).filter((s) => bySlot.has(s));
  for (const s of slots) bySlot.get(s)!.points.sort((x, y) => x.year - y.year);

  const values: bigint[] = [];
  const currencies = new Set<string>();
  for (const s of slots) {
    for (const p of bySlot.get(s)!.points) {
      if (p.v === null) continue;
      values.push(p.v);
      currencies.add(p.currency ?? 'KRW');
    }
  }

  let state: CompareChartState = 'ok';
  if (values.length === 0) state = 'no_values';
  else if (measure === 'amount' && currencies.size > 1) state = 'currency_mixed';

  const singleCurrency = currencies.size === 1 ? [...currencies][0]! : 'KRW';
  const unitText = measure === 'amount' ? unitLabel(unit, singleCurrency) : '%';
  const title = `${metricLabel} 추세 (${state === 'currency_mixed' ? '통화 다름' : unitText})`;

  // 설명: 회사별로 모든 연도의 값을 텍스트로
  const descParts = slots.map((s) => {
    const e = bySlot.get(s)!;
    const items = e.points.map((p) => `${p.year} ${p.text}`).join(', ');
    return `${COMPARE_SLOT_LABELS[s]} ${e.corpName}: ${items}.`;
  });
  const desc = [
    `${metricLabel}, 사업연도별 추세.`,
    ...descParts,
    '결산일 차이는 표 머리글 참조.',
  ].join(' ');
  const caption = `${metricLabel} 추세, 단위 ${
    state === 'currency_mixed' ? '통화별 상이' : unitText
  }, 기준 ${view.basisLabel}. 정확한 값은 위 비교 표에 있습니다.`;

  const seriesBase = slots.map((s) => {
    const e = bySlot.get(s)!;
    const style = COMPARE_CHART_SERIES_STYLES[s];
    return {
      slot: s,
      slotLabel: COMPARE_SLOT_LABELS[s],
      corpName: e.corpName,
      style,
      legend: `${COMPARE_SLOT_LABELS[s]} ${e.corpName} — ${style.text}`,
      raw: e.points,
    };
  });

  if (state !== 'ok') {
    return {
      metric,
      metricLabel,
      measure,
      unitText,
      state,
      message: COMPARE_CHART_MESSAGES[state],
      title,
      desc,
      caption,
      years,
      series: seriesBase.map((b) => ({
        slot: b.slot,
        slotLabel: b.slotLabel,
        corpName: b.corpName,
        style: b.style,
        legend: b.legend,
        paths: [],
        points: [],
      })),
      geometry: null,
      optionGroups: buildOptionGroups(),
    };
  }

  // y 범위: 0 을 항상 포함
  let min = 0n;
  let max = 0n;
  for (const v of values) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const range = max - min === 0n ? 1n : max - min;
  const plotH = PLOT_BOTTOM - PLOT_TOP;
  const yOf = (v: bigint): bigint =>
    PLOT_BOTTOM - roundDivHalfAwayFromZero((v - min) * plotH, range);

  // x: 연도 인덱스 → 좌표 (연도가 하나면 가운데)
  const n = BigInt(years.length);
  const innerLeft = PLOT_LEFT + X_PAD;
  const innerW = PLOT_RIGHT - X_PAD - innerLeft;
  const xOf = (index: number): bigint => {
    if (n <= 1n) return (PLOT_LEFT + PLOT_RIGHT) / 2n;
    return innerLeft + roundDivHalfAwayFromZero(BigInt(index) * innerW, n - 1n);
  };
  const yearIndex = new Map(years.map((y, i) => [y, i] as const));

  const series: CompareChartSeries[] = seriesBase.map(({ raw, ...rest }) => {
    const points: CompareChartPoint[] = [];
    const paths: string[] = [];
    let segment: string[] = [];
    const flush = () => {
      if (segment.length >= 2) paths.push(segment.join(' '));
      segment = [];
    };
    for (const p of raw) {
      const idx = yearIndex.get(p.year);
      if (p.v === null || idx === undefined) {
        flush();
        continue;
      }
      const x = coord(xOf(idx));
      const y = coord(yOf(p.v));
      points.push({ year: p.year, x, y });
      segment.push(`${segment.length === 0 ? 'M' : 'L'}${x} ${y}`);
    }
    flush();
    return { ...rest, paths, points };
  });

  const formatTick = (v: bigint): string =>
    measure === 'amount' ? formatAmountBig(v, unit) : formatPercentTenths(v);
  // 라벨: 최댓값 → 최솟값 → 0 순으로 우선한다 (같은 값은 한 번만).
  // 이미 라벨을 붙인 눈금과 너무 가까우면(라벨이 겹치면) 그 라벨을 뺀다.
  // min·max 는 범위 양 끝이라 둘 다 0 일 때만 겹친다. 따라서 빠질 수 있는 라벨은 0 뿐이다
  const kept: Array<{ v: bigint; y: bigint; labeled: boolean }> = [];
  for (const v of [max, min, 0n]) {
    if (kept.some((k) => k.v === v)) continue;
    const y = yOf(v);
    const tooClose = kept.some((k) => {
      const d = k.y - y;
      return (d < 0n ? -d : d) < Y_TICK_MIN_GAP;
    });
    if (!tooClose) kept.push({ v, y, labeled: true });
    // 0 기준선은 라벨이 빠져도 눈금선으로 남긴다
    else if (v === 0n) kept.push({ v, y, labeled: false });
  }
  kept.sort((p, q) => (p.y < q.y ? -1 : p.y > q.y ? 1 : 0));
  const yTicks: CompareChartTick[] = kept.map(({ v, y, labeled }) => ({
    y: coord(y),
    labelY: coord(y - Y_LABEL_GAP),
    label: labeled ? formatTick(v) : null,
    zero: v === 0n,
  }));

  return {
    metric,
    metricLabel,
    measure,
    unitText,
    state,
    message: null,
    title,
    desc,
    caption,
    years,
    series,
    geometry: {
      viewBox: `0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`,
      plotLeft: coord(PLOT_LEFT),
      plotRight: coord(PLOT_RIGHT),
      xLabelY: coord(X_LABEL_Y),
      zeroY: coord(yOf(0n)),
      xTicks: years.map((y, i) => ({ x: coord(xOf(i)), label: String(y) })),
      yTicks,
    },
    optionGroups: buildOptionGroups(),
  };
}

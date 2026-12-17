// 최대주주 그룹 지분율 추세 차트 뷰 모델 (브라우저·서버 공용, isomorphic, 순수 함수, P4-M3 P4-17).
// - 입력: buildMajorSection 이 만든 trend 점 (사업연도 오름차순). 합계 표와 같은 pickGroupTotal 결과라서
//   차트는 항상 사업연도별 합계 표의 기말 합계 지분율과 같은 값을 그린다
// - 출력: SVG 에 그대로 넣을 문자열만 (좌표는 SVG 단위의 소수 첫째 자리 문자열). bigint 는 RSC 경계를 넘지 않는다
// - 모든 계산은 BigInt 고정소수점으로 한다. 지분율을 Number 로 바꾸지 않는다 (ADR-121, P3-M4 ADR-109 방식)
//
// 데이터 규칙
//   - 계열은 하나(최대주주 그룹 기말 합계 지분율)뿐이다. 보고된 기말 값만 그리고 기초 값으로 점을 만들지 않는다 (ADR-124)
//   - 지분율 문자열은 점들 가운데 가장 긴 소수 자릿수 S 로 맞춘 정수로 바꾼다 (자릿수 맞춤은 정확하다)
//   - x 축은 사업연도에 비례한다. 수집하지 않은 사업연도는 점이 없고 간격으로 보인다. 연도가 하나면 가운데
//   - 이어진 그리는 점끼리 선으로 잇는다. 보고는 있지만 값이 없는 점(빈 칸)에서만 선을 끊는다
//   - y 범위는 항상 0 을 포함한다: [min(0, 최솟값), max(0, 최댓값)]. 0 기준선을 강조한다. 범위가 0 이면 1 로 둔다
//   - y 눈금 라벨은 최댓값 → 최솟값 → 0 순으로 우선한다. 라벨끼리 너무 가까우면 뒤의 것을 뺀다.
//     0 라벨이 빠져도 0 기준선(눈금선)은 항상 그린다. 라벨은 보고된 정확 문자열을 formatRate 로 만든다 (0 은 '0%')
//   - 좌표는 모두 그림 영역 안의 양수라서 '-0' 이 생기지 않는다. NaN·Infinity 를 만들지 않는다
//
// 서버 모듈을 import 하지 않는다.

import { roundDivHalfAwayFromZero } from './compare-format';
import {
  OWNERSHIP_TREND_COPY,
  ownershipTrendPointText,
  type OwnershipTrendPoint,
} from './ownership-view';

// ---------------------------------------------------------------------------
// 기하 상수 (SVG 단위. 계산은 1/10 단위 BigInt)
// ---------------------------------------------------------------------------

/** viewBox 너비·높이 */
export const OWNERSHIP_CHART_WIDTH = 400;
export const OWNERSHIP_CHART_HEIGHT = 240;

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
/**
 * y 눈금 사이 최소 간격. 라벨 글자 크기는 화면 너비별로 9~15 단위다(OwnershipTrendChart 의 LABEL_TEXT_CLASS).
 * 가장 큰 15 단위 글자의 높이(어센트+디센트)보다 조금 크게 둔다
 */
const Y_TICK_MIN_GAP = 170n; // 17

/**
 * 1/10 단위 정수 → SVG 좌표 문자열 (예: 1234n → '123.4').
 * 그림 영역 좌표는 항상 0 이상이다. 혹시 음수가 와도 부호를 내지 않도록 0 으로 막는다 ('-0' 금지)
 */
function coord(tenths: bigint): string {
  const t = tenths < 0n ? 0n : tenths;
  return `${t / 10n}.${t % 10n}`;
}

// ---------------------------------------------------------------------------
// 뷰 모델
// ---------------------------------------------------------------------------

export type OwnershipChartState = 'ok' | 'no_points';

export interface OwnershipChartPoint {
  year: number;
  x: string;
  y: string;
  /** 화면 문자열 (예: '52.00%') */
  label: string;
}

export interface OwnershipChartTick {
  /** 눈금선 y */
  y: string;
  /** 라벨 기준선 y (눈금선 바로 위) */
  labelY: string;
  /** formatRate 로 만든 라벨. null 이면 눈금선만 그린다 (최솟값·최댓값 라벨과 겹쳐 0 라벨을 뺀 경우) */
  label: string | null;
  zero: boolean;
}

export interface OwnershipChartXTick {
  x: string;
  label: string;
}

export interface OwnershipChartGeometry {
  viewBox: string;
  plotLeft: string;
  plotRight: string;
  /** 연도 라벨 기준선 */
  xLabelY: string;
  /** 0 기준선 y */
  zeroY: string;
  /** 보고가 있는 사업연도마다 하나 (빈 칸 연도 포함) */
  xTicks: OwnershipChartXTick[];
  /** 최댓값·최솟값·0 눈금 (위에서 아래 순) */
  yTicks: OwnershipChartTick[];
}

export interface OwnershipChartView {
  state: OwnershipChartState;
  /** state 가 no_points 일 때 안내 문구 */
  message: string | null;
  /** SVG <title> */
  title: string;
  /** SVG <desc>: 보고가 있는 모든 사업연도의 값 또는 빈 칸 사유 (예: '2021 51.23%, 2023 데이터 없음 (합계 행이 여러 개).') */
  desc: string;
  /** <figcaption> */
  caption: string;
  /** 보고가 있는 사업연도 (오래된 연도 → 최신) */
  years: number[];
  /** 값이 이어지는 구간별 path d (점이 하나뿐인 구간은 선 없이 표식만 그린다) */
  paths: string[];
  points: OwnershipChartPoint[];
  /** state 가 ok 일 때만 */
  geometry: OwnershipChartGeometry | null;
}

// ---------------------------------------------------------------------------
// 계산
// ---------------------------------------------------------------------------

/** 정확 소수 문자열 (부호 허용, 지수 표기 없음). numeric::text 형식 */
const RATE_RE = /^([+-]?)([0-9]+)(?:\.([0-9]+))?$/;

interface ParsedRate {
  negative: boolean;
  int: string;
  frac: string;
}

function parseRate(value: string | null): ParsedRate | null {
  if (value === null) return null;
  const m = RATE_RE.exec(value.trim());
  if (!m) return null;
  return { negative: m[1] === '-', int: m[2] ?? '0', frac: m[3] ?? '' };
}

/** 소수 자릿수를 scale 로 맞춘 정수 (예: '51.2', scale 2 → 5120n). -0 은 0n 이 된다 */
function scaleRate(p: ParsedRate, scale: number): bigint {
  const digits = `${p.int}${p.frac.padEnd(scale, '0')}`;
  const v = BigInt(digits);
  return p.negative ? -v : v;
}

interface PlotPoint {
  year: number;
  /** 화면 문자열 (formatRate 결과, 합계 표 기말 합계 지분율 칸과 같음) */
  label: string;
  v: bigint;
}

export function buildOwnershipChart(trend: readonly OwnershipTrendPoint[]): OwnershipChartView {
  // 오래된 연도 → 최신 (뷰 모델이 이미 정렬하지만 입력 순서에 기대지 않는다)
  const sorted = [...trend].sort((a, b) => a.bsnsYear - b.bsnsYear);
  const years = sorted.map((p) => p.bsnsYear);

  const title = OWNERSHIP_TREND_COPY.title;
  const caption = OWNERSHIP_TREND_COPY.figcaption;
  const desc = sorted.length === 0 ? '' : `${sorted.map(ownershipTrendPointText).join(', ')}.`;

  // 그리는 점: gapReason 이 없고 rate·rateText 가 형식에 맞는 점만
  const parsed = sorted.map((p) => {
    if (p.gapReason !== null || p.rateText === null || p.rate === null) return null;
    const r = parseRate(p.rate);
    return r === null ? null : { point: p, r };
  });
  let scale = 0;
  for (const e of parsed) if (e && e.r.frac.length > scale) scale = e.r.frac.length;
  // 그리는 점과 빈 칸을 연도 순서대로 (null = 빈 칸, 선을 끊는다)
  const series: Array<PlotPoint | null> = parsed.map((e) =>
    e === null
      ? null
      : {
          year: e.point.bsnsYear,
          label: e.point.rateText ?? '',
          v: scaleRate(e.r, scale),
        },
  );
  const plotted = series.filter((p): p is PlotPoint => p !== null);

  if (plotted.length === 0) {
    return {
      state: 'no_points',
      message: OWNERSHIP_TREND_COPY.noPoints,
      title,
      desc,
      caption,
      years,
      paths: [],
      points: [],
      geometry: null,
    };
  }

  // y 범위: 0 을 항상 포함
  let min = 0n;
  let max = 0n;
  for (const p of plotted) {
    if (p.v < min) min = p.v;
    if (p.v > max) max = p.v;
  }
  const range = max - min === 0n ? 1n : max - min;
  const plotH = PLOT_BOTTOM - PLOT_TOP;
  const yOf = (v: bigint): bigint =>
    PLOT_BOTTOM - roundDivHalfAwayFromZero((v - min) * plotH, range);

  // x: 사업연도에 비례 (연도가 하나면 가운데)
  const firstYear = BigInt(years[0] ?? 0);
  const yearSpan = BigInt(years[years.length - 1] ?? 0) - firstYear;
  const innerLeft = PLOT_LEFT + X_PAD;
  const innerW = PLOT_RIGHT - X_PAD - innerLeft;
  const xOf = (year: number): bigint => {
    if (yearSpan <= 0n) return (PLOT_LEFT + PLOT_RIGHT) / 2n;
    return innerLeft + roundDivHalfAwayFromZero((BigInt(year) - firstYear) * innerW, yearSpan);
  };

  const points: OwnershipChartPoint[] = [];
  const paths: string[] = [];
  let segment: string[] = [];
  const flush = () => {
    if (segment.length >= 2) paths.push(segment.join(' '));
    segment = [];
  };
  for (const p of series) {
    if (p === null) {
      flush();
      continue;
    }
    const x = coord(xOf(p.year));
    const y = coord(yOf(p.v));
    points.push({ year: p.year, x, y, label: p.label });
    segment.push(`${segment.length === 0 ? 'M' : 'L'}${x} ${y}`);
  }
  flush();

  // 눈금 라벨은 그 값을 가진 점의 화면 문자열(formatRate(정확 문자열), 합계 표와 같음)로 만든다 (0 은 '0%')
  const labelOf = (v: bigint): string => {
    if (v === 0n) return '0%';
    const hit = plotted.find((p) => p.v === v);
    return hit?.label ?? '';
  };
  // 라벨: 최댓값 → 최솟값 → 0 순으로 우선한다 (같은 값은 한 번만).
  // 이미 라벨을 붙인 눈금과 너무 가까우면 그 라벨을 뺀다. 0 기준선은 라벨이 빠져도 눈금선으로 남긴다
  const kept: Array<{ v: bigint; y: bigint; labeled: boolean }> = [];
  for (const v of [max, min, 0n]) {
    if (kept.some((k) => k.v === v)) continue;
    const y = yOf(v);
    const tooClose = kept.some((k) => {
      const d = k.y - y;
      return (d < 0n ? -d : d) < Y_TICK_MIN_GAP;
    });
    if (!tooClose) kept.push({ v, y, labeled: true });
    else if (v === 0n) kept.push({ v, y, labeled: false });
  }
  kept.sort((p, q) => (p.y < q.y ? -1 : p.y > q.y ? 1 : 0));
  const yTicks: OwnershipChartTick[] = kept.map(({ v, y, labeled }) => ({
    y: coord(y),
    labelY: coord(y - Y_LABEL_GAP),
    label: labeled ? labelOf(v) : null,
    zero: v === 0n,
  }));

  return {
    state: 'ok',
    message: null,
    title,
    desc,
    caption,
    years,
    paths,
    points,
    geometry: {
      viewBox: `0 0 ${OWNERSHIP_CHART_WIDTH} ${OWNERSHIP_CHART_HEIGHT}`,
      plotLeft: coord(PLOT_LEFT),
      plotRight: coord(PLOT_RIGHT),
      xLabelY: coord(X_LABEL_Y),
      zeroY: coord(yOf(0n)),
      xTicks: years.map((y) => ({ x: coord(xOf(y)), label: String(y) })),
      yTicks,
    },
  };
}

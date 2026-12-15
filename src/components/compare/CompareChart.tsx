// 재무 비교 추세 차트 (서버 컴포넌트, 클라이언트 JS 없음, P3-M4 D8/P3-21).
// - 뷰 모델(buildCompareChart)의 문자열만 그린다. 회사명 등 모든 값은 React 텍스트 노드다 (HTML 해석 없음).
// - 접근성: <figure> + <figcaption>, <svg role="img"> 에 <title>·<desc>(모든 값을 텍스트로). 위 비교 표가 정확한 대안이다.
// - 색에만 의존하지 않는다: 회사 A 는 실선·원형 표식, 회사 B 는 점선·사각형 표식. 범례에 글로도 적는다.
// - CSP(style-src nonce) 때문에 인라인 스타일 속성을 쓰지 않는다. SVG 표시 속성과 Tailwind stroke-*/fill-* 클래스만 쓴다.
// - 지표 선택은 JavaScript 없이 동작하는 GET 폼이다 (회사·단위·기준은 숨은 입력으로 보존).
// - 375px: viewBox 로 비율만 유지하며 고정 너비가 없다 (페이지 가로 스크롤 없음).
import type { CompareChartSeries, CompareChartView } from '@/lib/compare-chart';
import {
  DEFAULT_COMPARE_BASIS,
  DEFAULT_COMPARE_UNIT,
  type CompareBasis,
  type CompareUnit,
} from '@/lib/compare-query';
import { Notice } from '../ui/Notice';
import { buttonClassName } from '../ui/Button';

const SERIES_CLASS = {
  a: { stroke: 'stroke-brand-700', fill: 'fill-brand-700' },
  b: { stroke: 'stroke-amber-700', fill: 'fill-amber-700' },
} as const;

const DASH = '6 4';

function Marker({ series, x, y }: { series: CompareChartSeries; x: string; y: string }) {
  const cls = `${SERIES_CLASS[series.slot].fill} stroke-white`;
  if (series.style.marker === 'square') {
    // 사각형 표식: 중심 (x, y) 에 8×8. 좌표 문자열을 그대로 쓰기 위해 transform 으로 옮긴다
    return (
      <rect
        x="-4"
        y="-4"
        width="8"
        height="8"
        transform={`translate(${x} ${y})`}
        className={cls}
        strokeWidth="1"
      />
    );
  }
  return <circle cx={x} cy={y} r="4.5" className={cls} strokeWidth="1" />;
}

/** 범례용 작은 견본 (장식, 스크린리더에서 숨김) */
function Swatch({ series }: { series: CompareChartSeries }) {
  const c = SERIES_CLASS[series.slot];
  return (
    <svg aria-hidden="true" focusable="false" viewBox="0 0 32 12" className="h-3 w-8 shrink-0">
      <line
        x1="0"
        y1="6"
        x2="32"
        y2="6"
        className={c.stroke}
        strokeWidth="2"
        strokeDasharray={series.style.line === 'dashed' ? DASH : undefined}
      />
      {series.style.marker === 'square' ? (
        <rect x="12" y="2" width="8" height="8" className={c.fill} />
      ) : (
        <circle cx="16" cy="6" r="4" className={c.fill} />
      )}
    </svg>
  );
}

export function CompareChart({
  chart,
  a,
  b,
  unit,
  basis,
}: {
  chart: CompareChartView;
  a: string | null;
  b: string | null;
  unit: CompareUnit;
  basis: CompareBasis;
}) {
  const titleId = 'compare-chart-title';
  const descId = 'compare-chart-desc';
  const g = chart.geometry;

  return (
    <section
      aria-labelledby="compare-chart-heading"
      className="mb-6"
      data-testid="compare-chart"
      data-state={chart.state}
    >
      <h2 id="compare-chart-heading" className="mb-3 text-lg font-semibold">
        추세 차트
      </h2>

      {/* 뒤로 가기 시 브라우저가 제출하지 않은 선택을 복원하지 않도록 autoComplete 를 끈다 (URL 값이 기준) */}
      <form
        method="get"
        action="/compare"
        aria-label="추세 차트 지표 선택"
        autoComplete="off"
        className="mb-3 flex flex-wrap items-end gap-3"
        data-testid="compare-chart-form"
      >
        {a ? <input type="hidden" name="a" value={a} /> : null}
        {b ? <input type="hidden" name="b" value={b} /> : null}
        {unit !== DEFAULT_COMPARE_UNIT ? <input type="hidden" name="unit" value={unit} /> : null}
        {basis !== DEFAULT_COMPARE_BASIS ? (
          <input type="hidden" name="basis" value={basis} />
        ) : null}
        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor="compare-chart-metric" className="text-xs font-semibold text-slate-700">
            차트 지표
          </label>
          <select
            id="compare-chart-metric"
            name="metric"
            defaultValue={chart.metric}
            className="min-h-9 max-w-full rounded-md border border-slate-400 bg-white px-2 text-sm text-slate-900"
            data-testid="compare-chart-metric"
          >
            {chart.optionGroups.map((grp) => (
              <optgroup key={grp.label} label={grp.label}>
                {grp.options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </div>
        <div>
          <button type="submit" className={buttonClassName('primary', 'md')}>
            보기
          </button>
        </div>
      </form>

      {chart.state !== 'ok' || !g ? (
        <div data-testid="compare-chart-message">
          <Notice level="info">
            <p>{chart.message}</p>
          </Notice>
        </div>
      ) : (
        <figure
          className="rounded-lg border border-slate-200 bg-white p-3 sm:p-4"
          data-testid="compare-chart-figure"
        >
          <ul
            className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-sm"
            data-testid="compare-chart-legend"
          >
            {chart.series.map((s) => (
              <li
                key={s.slot}
                className="flex min-w-0 items-center gap-2 text-slate-800"
                data-testid={`compare-chart-legend-${s.slot}`}
              >
                <Swatch series={s} />
                <span className="min-w-0 break-words">{s.legend}</span>
              </li>
            ))}
          </ul>
          <svg
            role="img"
            aria-labelledby={`${titleId} ${descId}`}
            viewBox={g.viewBox}
            className="block h-auto w-full max-w-xl"
            data-testid="compare-chart-svg"
          >
            <title id={titleId}>{chart.title}</title>
            <desc id={descId}>{chart.desc}</desc>

            {/* 눈금선 (장식). 0 기준선은 진하게.
                0 기준선과 같은 y 에 놓인 다른 눈금은 선을 겹쳐 그리지 않는다(라벨은 아래에서 그대로 그린다).
                key: 0 눈금은 하나뿐이고 나머지(최댓값·최솟값) 눈금은 서로 y 가 다르므로 겹치지 않는다 */}
            {g.yTicks.map((t) =>
              !t.zero && t.y === g.zeroY ? null : (
                <line
                  key={t.zero ? 'grid-zero' : `grid-${t.y}`}
                  x1={g.plotLeft}
                  x2={g.plotRight}
                  y1={t.y}
                  y2={t.y}
                  className={t.zero ? 'stroke-slate-700' : 'stroke-slate-300'}
                  strokeWidth={t.zero ? '1.5' : '1'}
                  data-testid={t.zero ? 'compare-chart-zero-line' : undefined}
                />
              ),
            )}

            {/* 시리즈: 값이 이어지는 구간만 선으로 잇는다 */}
            {chart.series.map((s) => (
              <g key={s.slot} data-testid={`compare-chart-series-${s.slot}`}>
                {s.paths.map((d) => (
                  <path
                    key={d}
                    d={d}
                    fill="none"
                    className={SERIES_CLASS[s.slot].stroke}
                    strokeWidth="2"
                    strokeLinejoin="round"
                    strokeDasharray={s.style.line === 'dashed' ? DASH : undefined}
                  />
                ))}
                {s.points.map((p) => (
                  <Marker key={p.year} series={s} x={p.x} y={p.y} />
                ))}
              </g>
            ))}

            {/* y 눈금 라벨 (최댓값·최솟값 우선, 겹치지 않으면 0). 라벨이 null 인 눈금(0 기준선)은 선만 그린다.
                선 위에서도 읽히도록 흰 외곽선을 먼저 칠한다 */}
            {g.yTicks.map((t) =>
              t.label === null ? null : (
                <text
                  key={`label-${t.y}`}
                  x={g.plotLeft}
                  y={t.labelY}
                  fontSize="12"
                  className="fill-slate-700 stroke-white"
                  strokeWidth="3"
                  paintOrder="stroke"
                >
                  {t.label}
                </text>
              ),
            )}

            {/* x 축 연도 라벨 */}
            {g.xTicks.map((t) => (
              <text
                key={t.label}
                x={t.x}
                y={g.xLabelY}
                fontSize="12"
                textAnchor="middle"
                className="fill-slate-700"
              >
                {t.label}
              </text>
            ))}
          </svg>
          <figcaption className="mt-2 text-xs text-slate-700" data-testid="compare-chart-caption">
            {chart.caption}
          </figcaption>
        </figure>
      )}
    </section>
  );
}

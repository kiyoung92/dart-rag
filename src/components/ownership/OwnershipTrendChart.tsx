// 최대주주 그룹 지분율 추세 차트 (서버 컴포넌트, 클라이언트 JS 없음, P4-M3 P4-17).
// - 뷰 모델(buildOwnershipChart)의 문자열만 그린다. 모든 값은 React 텍스트 노드다 (HTML 해석 없음).
// - 접근성: <figure> + <figcaption>, <svg role="img"> 에 <title>·<desc>(보고가 있는 모든 사업연도의 값·빈 칸 사유).
//   바로 위 사업연도별 합계 표가 정확한 대안이다.
// - 계열은 하나뿐이라 범례 목록이 없다 (계열 이름은 제목에 있다). 실선과 원형 표식으로 그린다.
// - CSP(style-src nonce) 때문에 인라인 스타일 속성을 쓰지 않는다. SVG 표시 속성과 Tailwind stroke-*/fill-* 클래스만 쓴다.
// - 375px: viewBox 로 비율만 유지하며 고정 너비가 없다 (페이지 가로 스크롤 없음).
// - 크기(#120): SVG 는 카드 너비를 따라 최대 max-w-2xl(672px)까지 넓어지고 카드 가운데에 놓인다.
//   글자 크기는 화면 너비별 CSS 클래스(LABEL_TEXT_CLASS)로 정한다. SVG 안의 CSS px 는 viewBox 단위라서
//   실제 크기 = 단위 × (SVG 너비 / 400). 375px(SVG ≈317px)에서 15단위 ≈ 11.9px, 1280px(672px)에서 9단위 ≈ 15.1px.
//   CSS 클래스는 fontSize 표시 속성보다 우선하며 인라인 style 이 아니라서 CSP 에 안전하다.
import { buildOwnershipChart } from '@/lib/ownership-chart';
import type { OwnershipTrendPoint } from '@/lib/ownership-view';
import { Notice } from '../ui/Notice';

const TITLE_ID = 'ownership-chart-title';
const DESC_ID = 'ownership-chart-desc';
/**
 * 눈금·연도 라벨 글자 크기 (viewBox 단위). 가장 큰 값(15)은 ownership-chart.ts 의 Y_TICK_MIN_GAP 이 덮는다.
 * - 기본(<480px): 15 → 375px 에서 ≈11.9px
 * - 480~639px: 12 → ≈12.7~17.4px
 * - 640px 이상(sm): 9 → ≈12.6~15.1px
 */
const LABEL_TEXT_CLASS = 'text-[15px] min-[480px]:text-[12px] sm:text-[9px]';

export function OwnershipTrendChart({ trend }: { trend: readonly OwnershipTrendPoint[] }) {
  const chart = buildOwnershipChart(trend);
  const g = chart.geometry;

  if (chart.state !== 'ok' || !g) {
    return (
      <div data-testid="ownership-chart" data-state={chart.state}>
        <div data-testid="ownership-chart-empty">
          <Notice level="info">
            <p>{chart.message}</p>
          </Notice>
        </div>
      </div>
    );
  }

  return (
    <div data-testid="ownership-chart" data-state={chart.state}>
      <figure
        className="rounded-lg border border-slate-200 bg-white p-3 sm:p-4"
        data-testid="ownership-chart-figure"
      >
        <svg
          role="img"
          aria-labelledby={`${TITLE_ID} ${DESC_ID}`}
          viewBox={g.viewBox}
          className="mx-auto block h-auto w-full max-w-2xl"
          data-testid="ownership-chart-svg"
        >
          <title id={TITLE_ID}>{chart.title}</title>
          <desc id={DESC_ID}>{chart.desc}</desc>

          {/* 눈금선 (장식). 0 기준선은 진하게.
              0 기준선과 같은 y 에 놓인 다른 눈금은 선을 겹쳐 그리지 않는다(라벨은 아래에서 그대로 그린다) */}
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
                data-testid={t.zero ? 'ownership-chart-zero-line' : undefined}
              />
            ),
          )}

          {/* 계열 하나: 값이 이어지는 구간만 선으로 잇고, 그리는 점마다 원형 표식 */}
          <g data-testid="ownership-chart-series">
            {chart.paths.map((d) => (
              <path
                key={d}
                d={d}
                fill="none"
                className="stroke-brand-700"
                strokeWidth="2"
                strokeLinejoin="round"
              />
            ))}
            {chart.points.map((p) => (
              <circle
                key={`${p.year}-${p.x}`}
                cx={p.x}
                cy={p.y}
                r="4.5"
                className="fill-brand-700 stroke-white"
                strokeWidth="1"
                data-testid="ownership-chart-point"
                data-year={p.year}
              />
            ))}
          </g>

          {/* y 눈금 라벨 (최댓값·최솟값 우선, 겹치지 않으면 0). 선 위에서도 읽히도록 흰 외곽선을 먼저 칠한다 */}
          {g.yTicks.map((t) =>
            t.label === null ? null : (
              <text
                key={`label-${t.y}`}
                x={g.plotLeft}
                y={t.labelY}
                fontSize="12"
                className={`${LABEL_TEXT_CLASS} fill-slate-700 stroke-white`}
                strokeWidth="3"
                paintOrder="stroke"
              >
                {t.label}
              </text>
            ),
          )}

          {/* x 축 사업연도 라벨 (보고가 있는 연도마다) */}
          {g.xTicks.map((t, i) => (
            <text
              key={`${t.label}-${i}`}
              x={t.x}
              y={g.xLabelY}
              fontSize="12"
              textAnchor="middle"
              className={`${LABEL_TEXT_CLASS} fill-slate-700`}
            >
              {t.label}
            </text>
          ))}
        </svg>
        <figcaption className="mt-2 text-xs text-slate-700" data-testid="ownership-chart-caption">
          {chart.caption}
        </figcaption>
      </figure>
    </div>
  );
}

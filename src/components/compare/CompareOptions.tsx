// 재무 비교 표시 옵션 (P3-10, D8). JavaScript 없이 동작하는 GET 폼이며 단위·재무제표 기준은 URL 쿼리로 보존된다.
// - 선택한 회사(a, b)와 추세 차트 지표(metric, 기본값이 아닐 때)는 숨은 입력으로 함께 제출한다.
// - 파라미터 이름·값은 src/lib/compare-query.ts 규약을 따른다 (unit: eok|mil|won, basis: auto|cfs|ofs).
import { COMPARE_BASIS_LABELS, COMPARE_UNIT_LABELS } from '@/lib/compare-metrics';
import {
  COMPARE_BASES,
  COMPARE_UNITS,
  DEFAULT_COMPARE_METRIC,
  type CompareBasis,
  type CompareChartMetric,
  type CompareUnit,
} from '@/lib/compare-query';
import { buttonClassName } from '../ui/Button';

const radioClass = 'size-4 shrink-0 border-slate-400 accent-brand-700';
const optionLabel = 'flex min-h-9 items-center gap-2 text-sm text-slate-800';
const legendClass = 'mb-1 text-xs font-semibold text-slate-700';

export function CompareOptions({
  a,
  b,
  unit,
  basis,
  metric,
}: {
  a: string | null;
  b: string | null;
  unit: CompareUnit;
  basis: CompareBasis;
  metric: CompareChartMetric;
}) {
  return (
    <section
      aria-labelledby="compare-options-heading"
      className="mb-4 rounded-lg border border-slate-200 bg-white p-4 sm:p-5"
    >
      <h2 id="compare-options-heading" className="mb-3 text-lg font-semibold">
        표시 옵션
      </h2>
      {/* 뒤로 가기 시 브라우저가 제출하지 않은 선택을 복원하지 않도록 autoComplete 를 끈다 (URL 값이 기준) */}
      <form
        method="get"
        action="/compare"
        aria-label="재무 비교 표시 옵션"
        autoComplete="off"
        className="flex flex-col gap-4 sm:flex-row sm:flex-wrap sm:items-end"
      >
        {a ? <input type="hidden" name="a" value={a} /> : null}
        {b ? <input type="hidden" name="b" value={b} /> : null}
        {metric !== DEFAULT_COMPARE_METRIC ? (
          <input type="hidden" name="metric" value={metric} />
        ) : null}
        <fieldset className="min-w-0">
          <legend className={legendClass}>단위</legend>
          <div className="flex flex-wrap gap-x-4">
            {COMPARE_UNITS.map((u) => (
              <label key={u} className={optionLabel}>
                <input
                  type="radio"
                  name="unit"
                  value={u}
                  defaultChecked={u === unit}
                  className={radioClass}
                />
                {COMPARE_UNIT_LABELS[u]}
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset className="min-w-0">
          <legend className={legendClass}>재무제표 기준</legend>
          <div className="flex flex-wrap gap-x-4">
            {COMPARE_BASES.map((v) => (
              <label key={v} className={optionLabel}>
                <input
                  type="radio"
                  name="basis"
                  value={v}
                  defaultChecked={v === basis}
                  className={radioClass}
                />
                {COMPARE_BASIS_LABELS[v]}
              </label>
            ))}
          </div>
        </fieldset>
        <div>
          <button type="submit" className={buttonClassName('primary', 'md')}>
            적용
          </button>
        </div>
      </form>
    </section>
  );
}

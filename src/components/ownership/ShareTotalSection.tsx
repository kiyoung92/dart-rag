// 주식 수 이력 구획 (서버 컴포넌트, P4-M2 P4-12).
// - 한 표 안에서 사업연도별 행 묶음(scope="rowgroup": '{Y} 사업연도 · 기준일 · 공시 보기')으로 나눈다.
// - 값은 보고된 그대로의 주식 수 문자열이다 (계산·추정 없음). 빈 값은 '—' (sr '데이터 없음').
import type { OwnershipShareSectionView } from '@/lib/ownership-view';
import { Notice } from '../ui/Notice';
import {
  SourceLink,
  TableRegion,
  ValueCell,
  captionClass,
  tdNum,
  thCol,
  thColNum,
  thRow,
} from './cells';

const SHARE_COLUMNS = [
  '발행할 주식의 총수',
  '현재까지 발행한 주식의 총수',
  '현재까지 감소한 주식의 총수',
  '발행주식의 총수',
  '자기주식수',
  '유통주식수',
] as const;

export function ShareTotalSection({ section }: { section: OwnershipShareSectionView }) {
  const totalCols = SHARE_COLUMNS.length + 1;
  return (
    <section
      aria-labelledby="ownership-shares-heading"
      className="mb-8 space-y-4"
      data-testid="ownership-shares-section"
    >
      <h2 id="ownership-shares-heading" className="text-lg font-semibold text-slate-900">
        {section.title}
      </h2>
      {section.state !== 'ok' && section.emptyMessage ? (
        <div data-testid="ownership-shares-empty">
          <Notice level={section.state === 'failed' ? 'warning' : 'info'}>
            <p>{section.emptyMessage}</p>
          </Notice>
        </div>
      ) : (
        <TableRegion label={`${section.caption} 표 (가로 스크롤)`} testId="ownership-shares-region">
          <table className="w-full border-collapse text-sm" data-testid="ownership-shares-table">
            <caption className={captionClass}>{section.caption}</caption>
            <thead>
              <tr className="border-b border-slate-300 bg-slate-50">
                <th scope="col" className={thCol}>
                  구분
                </th>
                {SHARE_COLUMNS.map((c) => (
                  <th key={c} scope="col" className={thColNum}>
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            {section.groups.map((g) => (
              <tbody
                key={g.key}
                className="border-b border-slate-200"
                data-testid={`ownership-shares-group-${g.bsnsYear}`}
              >
                <tr className="bg-slate-50">
                  <th
                    scope="rowgroup"
                    colSpan={totalCols}
                    className="px-3 py-1.5 text-left text-xs font-semibold text-slate-700"
                  >
                    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span>{g.label}</span>
                      <span className="font-normal">
                        기준일 <ValueCell cell={g.baseDate} />
                      </span>
                      <SourceLink link={g.source} />
                    </span>
                  </th>
                </tr>
                {g.rows.length === 0 ? (
                  <tr className="border-t border-slate-100">
                    <td colSpan={totalCols} className="px-3 py-2 text-left text-slate-700">
                      보고된 행이 없습니다.
                    </td>
                  </tr>
                ) : (
                  g.rows.map((r) => (
                    <tr
                      key={r.key}
                      className="border-t border-slate-100"
                      data-testid={`ownership-share-row-${r.key}`}
                    >
                      <th scope="row" className={thRow}>
                        {r.se}
                      </th>
                      <td className={tdNum}>
                        <ValueCell cell={r.isuStockTotqy} />
                      </td>
                      <td className={tdNum}>
                        <ValueCell cell={r.nowToIsuStockTotqy} />
                      </td>
                      <td className={tdNum}>
                        <ValueCell cell={r.nowToDcrsStockTotqy} />
                      </td>
                      <td className={tdNum}>
                        <ValueCell cell={r.istcTotqy} />
                      </td>
                      <td className={tdNum}>
                        <ValueCell cell={r.tesstkCo} />
                      </td>
                      <td className={tdNum}>
                        <ValueCell cell={r.distbStockCo} />
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            ))}
          </table>
        </TableRegion>
      )}
    </section>
  );
}

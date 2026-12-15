// 재무 비교 표 (서버 컴포넌트, P3-7/8/9/11/12/17/21).
// - 뷰 모델(buildCompareTable)의 문자열만 그린다. 모든 값은 React 텍스트 노드다 (HTML 해석 없음).
// - 머리글은 두 줄: 사업연도 묶음(scope="colgroup") → 회사·차이 열(scope="col"). 각 행은 scope="row" 머리글을 가진다.
// - '—' 셀은 대시를 aria-hidden 으로 숨기고 sr-only 로 사유(예: '데이터 없음')를 읽게 한다. 짧은 사유는 괄호로 보인다.
// - 음수는 '-' 부호 텍스트로 표시하며 색은 보조 수단으로만 쓴다.
// - 375px 에서는 표 영역만 가로로 스크롤한다 (포커스 가능한, 이름 있는 region). 영역은 relative 로 sr-only 요소의 기준이 된다.
import Link from 'next/link';
import type {
  CompareCell,
  CompareColumn,
  CompareCompanyColumn,
  CompareTableView,
} from '@/lib/compare-metrics';
import { Badge } from '../ui/Badge';

const stickyHead = 'sticky left-0 z-10 bg-white';
const numCell = 'px-3 py-2 text-right whitespace-nowrap tabular-nums';
const linkClass = 'font-medium text-brand-800 underline underline-offset-2';

function CellContent({ cell }: { cell: CompareCell }) {
  if (cell.kind === 'empty') {
    return (
      <>
        <span aria-hidden="true" className="text-slate-500">
          {cell.text}
          {cell.reasonShort ? <span className="ml-1 text-xs">({cell.reasonShort})</span> : null}
        </span>
        <span className="sr-only">{cell.srLabel}</span>
      </>
    );
  }
  if (cell.kind === 'transition') {
    return (
      <span className={`font-medium ${cell.negative ? 'text-red-800' : 'text-emerald-800'}`}>
        {cell.text}
      </span>
    );
  }
  return <span className={cell.negative ? 'text-red-800' : undefined}>{cell.text}</span>;
}

function CompanyHeader({ column }: { column: CompareCompanyColumn }) {
  return (
    <div className="flex flex-col items-end gap-1">
      <span className="font-semibold text-slate-900">{column.corpName}</span>
      <span className="flex flex-wrap justify-end gap-1">
        {column.basisLabel ? (
          <Badge tone={column.fsDiv === 'OFS' ? 'warning' : 'neutral'}>{column.basisLabel}</Badge>
        ) : null}
        {column.currencyBadge ? (
          <Badge tone="info">
            <span className="sr-only">통화 </span>
            {column.currencyBadge}
          </Badge>
        ) : null}
      </span>
      {column.periodEndLabel ? (
        <span
          className={`text-xs ${column.nonDecember ? 'font-semibold text-amber-900' : 'text-slate-600'}`}
        >
          {column.periodEndLabel}
          {column.nonDecember ? <span className="sr-only"> (12월 결산 아님)</span> : null}
        </span>
      ) : (
        <span className="text-xs text-slate-600">
          <span aria-hidden="true">—</span>
          <span className="sr-only">결산일 없음</span>
        </span>
      )}
      {column.currencyBadge ? (
        <span className="text-xs text-slate-600">단위: {column.unitLabel}</span>
      ) : null}
    </div>
  );
}

// 접근 가능한 이름이 보이는 텍스트('보기')로 시작하도록 aria-label 대신 sr-only 설명을 링크 안에 둔다
// (axe label-content-name-mismatch 방지).
function SourceCell({ column }: { column: CompareColumn }) {
  if (column.kind === 'diff') {
    return (
      <>
        <span aria-hidden="true" className="text-slate-500">
          —
        </span>
        <span className="sr-only">해당 없음</span>
      </>
    );
  }
  const src = column.source;
  if (!src) {
    return (
      <>
        <span aria-hidden="true" className="text-slate-500">
          —
        </span>
        <span className="sr-only">데이터 없음</span>
      </>
    );
  }
  if (src.external) {
    return (
      <a href={src.href} target="_blank" rel="noopener noreferrer" className={linkClass}>
        {src.text}
        <span className="sr-only">: {src.ariaLabel} (새 창)</span>
        <span aria-hidden="true">↗</span>
      </a>
    );
  }
  return (
    <Link href={src.href} className={linkClass}>
      {src.text}
      <span className="sr-only">: {src.ariaLabel}</span>
    </Link>
  );
}

export function CompareTable({ view }: { view: CompareTableView }) {
  const { columns, rows, yearGroups } = view;
  const totalCols = columns.length + 1;

  // 행을 그룹별 tbody 로 묶는다 (고정 순서 유지)
  const groups: Array<{ key: string; label: string; rows: typeof rows }> = [];
  for (const row of rows) {
    const last = groups[groups.length - 1];
    if (last && last.key === row.group) last.rows.push(row);
    else groups.push({ key: row.group, label: row.groupLabel, rows: [row] });
  }

  return (
    <div
      // relative: 셀 안의 sr-only(absolute) 요소가 이 영역을 기준으로 배치되어 페이지 가로 스크롤을 만들지 않게 한다
      className="relative overflow-x-auto rounded-lg border border-slate-200 bg-white"
      tabIndex={0}
      role="region"
      aria-label="재무 비교 표 (가로 스크롤)"
      data-testid="compare-table-region"
    >
      <table className="w-full border-collapse text-sm" data-testid="compare-table">
        <caption className="px-3 py-2 text-left text-sm text-slate-700">{view.caption}</caption>
        <colgroup>
          <col />
        </colgroup>
        {yearGroups.map((g) => (
          <colgroup key={g.year} span={g.span} />
        ))}
        <thead>
          <tr className="border-b border-slate-200 bg-slate-50">
            <th
              scope="col"
              rowSpan={2}
              className={`${stickyHead} bg-slate-50 px-3 py-2 text-left align-bottom text-xs font-semibold text-slate-700`}
            >
              항목
            </th>
            {yearGroups.map((g) => (
              <th
                key={g.year}
                scope="colgroup"
                colSpan={g.span}
                className="border-l border-slate-200 px-3 py-2 text-center font-semibold text-slate-900 tabular-nums"
              >
                {g.year}
                <span className="sr-only">년 사업연도</span>
              </th>
            ))}
          </tr>
          <tr className="border-b border-slate-300 bg-slate-50 text-xs">
            {columns.map((col) => (
              <th
                key={col.key}
                scope="col"
                className="border-l border-slate-200 px-3 py-2 text-right align-top font-normal"
                data-testid={`compare-col-${col.key}`}
              >
                {col.kind === 'company' ? (
                  <CompanyHeader column={col} />
                ) : (
                  <span className="font-semibold whitespace-nowrap text-slate-900">
                    {col.label}
                  </span>
                )}
              </th>
            ))}
          </tr>
        </thead>
        {groups.map((g) => (
          <tbody key={g.key} className="border-b border-slate-200">
            <tr className="bg-slate-50">
              <th
                scope="rowgroup"
                colSpan={totalCols}
                className="px-3 py-1.5 text-left text-xs font-semibold text-slate-700"
              >
                {g.label}
              </th>
            </tr>
            {g.rows.map((row) => (
              <tr
                key={row.key}
                className="border-t border-slate-100"
                data-testid={`compare-row-${row.key}`}
              >
                <th
                  scope="row"
                  className={`${stickyHead} px-3 py-2 text-left font-medium whitespace-nowrap text-slate-900`}
                >
                  {row.label}
                </th>
                {row.cells.map((cell, i) => (
                  <td
                    key={columns[i]?.key ?? i}
                    className={`${numCell} border-l border-slate-100 ${
                      columns[i]?.kind === 'diff' ? 'bg-slate-50' : ''
                    }`}
                  >
                    <CellContent cell={cell} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        ))}
        <tbody>
          <tr className="border-t border-slate-300" data-testid="compare-row-source">
            <th
              scope="row"
              className={`${stickyHead} px-3 py-2 text-left font-medium whitespace-nowrap text-slate-900`}
            >
              출처 공시
            </th>
            {columns.map((col) => (
              <td key={col.key} className={`${numCell} border-l border-slate-100`}>
                <SourceCell column={col} />
              </td>
            ))}
          </tr>
        </tbody>
      </table>
    </div>
  );
}

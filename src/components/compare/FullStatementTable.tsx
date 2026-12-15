// 전체 재무제표 비교 표 (서버 컴포넌트, P3-M3 P3-16/17/21).
// - 뷰 모델(buildFullStatementView)의 문자열만 그린다. 계정명은 신뢰할 수 없는 텍스트이므로 React 텍스트 노드로만 쓴다
//   (HTML 해석 없음, dangerouslySetInnerHTML 금지).
// - 한 화면에 표 하나(선택한 재무제표 하나). <caption>, 열 머리글 scope="col", 계정명 scope="row".
// - 본문(tbody)마다 정렬 본문(표준 계정) → 회사별 "표준 계정 코드 없음" 본문 순서. 정렬하지 않은 본문은 scope="rowgroup" 머리행을 둔다.
// - 차이 열·비율 없음 (U11). 회사마다 자기 통화·단위로 표시한다.
// - '—' 셀은 대시를 aria-hidden 으로 숨기고 sr-only 로 사유('데이터 없음'/'비교 대상 아님')를 읽게 한다.
// - 음수는 '-' 부호 텍스트로 표시하며 색은 보조 수단으로만 쓴다.
// - 375px 에서는 표 영역만 가로로 스크롤한다 (포커스 가능한, 이름 있는 region). 영역은 relative 로 sr-only 요소의 기준이 된다.
//   계정명 열은 왼쪽에 고정하고 긴 이름은 줄바꿈한다.
import Link from 'next/link';
import type {
  FullStatementCell,
  FullStatementColumnView,
  FullStatementView,
} from '@/lib/full-statement-view';
import { Badge } from '../ui/Badge';

const stickyHead = 'sticky left-0 z-10 bg-white';
const labelCell = 'min-w-36 max-w-64 px-3 py-2 text-left align-top break-words sm:max-w-md';
const numCell = 'px-3 py-2 text-right align-top whitespace-nowrap tabular-nums';
const linkClass = 'font-medium text-brand-800 underline underline-offset-2';

function CellContent({ cell }: { cell: FullStatementCell }) {
  if (cell.kind === 'empty') {
    return (
      <>
        <span aria-hidden="true" className="text-slate-500">
          {cell.text}
        </span>
        <span className="sr-only">{cell.srLabel}</span>
      </>
    );
  }
  return <span className={cell.negative ? 'text-red-800' : undefined}>{cell.text}</span>;
}

// 접근 가능한 이름이 보이는 텍스트('보기')로 시작하도록 aria-label 대신 sr-only 설명을 링크 안에 둔다
// (axe label-content-name-mismatch 방지).
function SourceLink({ column }: { column: FullStatementColumnView }) {
  const src = column.source;
  if (!src) return null;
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

function ColumnHeader({ column }: { column: FullStatementColumnView }) {
  return (
    <div className="flex flex-col items-end gap-1">
      <span className="font-semibold break-words whitespace-normal text-slate-900">
        {column.corpName}
      </span>
      {column.state === 'ok' ? (
        <>
          <span className="flex flex-wrap justify-end gap-1">
            {column.basisLabel ? (
              <Badge tone={column.fsDiv === 'OFS' ? 'warning' : 'neutral'}>
                {column.basisLabel}
              </Badge>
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
          ) : null}
          <span className="text-xs text-slate-600">단위: {column.unitLabel}</span>
          {column.source ? (
            <span className="text-xs">
              <SourceLink column={column} />
            </span>
          ) : null}
        </>
      ) : (
        <span className="text-xs whitespace-normal text-slate-700">{column.stateMessage}</span>
      )}
    </div>
  );
}

export function FullStatementTable({ view }: { view: FullStatementView }) {
  const { columns, bodies } = view;
  const totalCols = columns.length + 1;

  return (
    <div
      // relative: 셀 안의 sr-only(absolute) 요소가 이 영역을 기준으로 배치되어 페이지 가로 스크롤을 만들지 않게 한다
      className="relative overflow-x-auto rounded-lg border border-slate-200 bg-white"
      tabIndex={0}
      role="region"
      aria-label="전체 재무제표 표 (가로 스크롤)"
      data-testid="full-table-region"
    >
      <table className="w-full border-collapse text-sm" data-testid="full-table">
        <caption className="px-3 py-2 text-left text-sm text-slate-700">{view.caption}</caption>
        <thead>
          <tr className="border-b border-slate-300 bg-slate-50 text-xs">
            <th
              scope="col"
              className={`${stickyHead} bg-slate-50 px-3 py-2 text-left align-bottom font-semibold text-slate-700`}
            >
              계정
            </th>
            {columns.map((col) => (
              <th
                key={col.key}
                scope="col"
                className="min-w-28 border-l border-slate-200 px-3 py-2 text-right align-top font-normal"
                data-testid={`full-col-${col.slot}`}
              >
                <ColumnHeader column={col} />
              </th>
            ))}
          </tr>
        </thead>
        {bodies.map((body) => (
          <tbody
            key={body.key}
            className="border-b border-slate-200"
            data-testid={`full-body-${body.key}`}
          >
            {body.label !== null ? (
              <tr className="bg-slate-50">
                <th
                  scope="rowgroup"
                  colSpan={totalCols}
                  className="px-3 py-1.5 text-left text-xs font-semibold break-words text-slate-700"
                >
                  {body.label}
                </th>
              </tr>
            ) : null}
            {body.rows.length === 0 ? (
              <tr className="border-t border-slate-100">
                <td colSpan={totalCols} className="px-3 py-2 text-sm text-slate-600">
                  표시할 계정이 없습니다.
                </td>
              </tr>
            ) : (
              body.rows.map((row) => (
                <tr
                  key={row.key}
                  className="border-t border-slate-100"
                  data-testid="full-row"
                  data-account-id={row.accountId}
                >
                  <th
                    scope="row"
                    className={`${stickyHead} ${labelCell} font-medium text-slate-900`}
                  >
                    {row.label}
                    {row.secondaryLabel ? (
                      <span className="block text-xs font-normal text-slate-600">
                        {row.secondaryLabel}
                      </span>
                    ) : null}
                  </th>
                  {row.cells.map((cell, i) => (
                    <td
                      key={columns[i]?.key ?? i}
                      className={`${numCell} border-l border-slate-100`}
                    >
                      <CellContent cell={cell} />
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        ))}
      </table>
    </div>
  );
}

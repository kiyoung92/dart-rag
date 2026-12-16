// 지분 현황 목록 표 (서버 컴포넌트, P4-M2 P4-11/18/25).
// - 관심 회사 표와 이전 관심 회사 표가 같은 열을 쓴다. 회사 칸은 행 머리글(th scope="row")이며 상세 화면 링크다.
// - 지분 데이터가 전혀 없는 회사는 이름 칸 + 안내 칸(colSpan) + 상태 칸으로 그린다 (갱신 중 표시는 남긴다).
// - 관리자 안내 문구(adminHint)는 뷰 모델이 관리자일 때만 채운다. 이 컴포넌트에는 관리자 컨트롤이 없다.
// - '—' 칸은 sr-only 로 사유를 읽는다. 375px 에서는 표 영역만 가로로 스크롤한다.
import Link from 'next/link';
import { OWNERSHIP_COPY, type OwnershipOverviewRowView } from '@/lib/ownership-view';
import { FormerBadge } from '../FormerBadge';
import { Badge } from '../ui/Badge';
import {
  EmptyDash,
  GroupRateCell,
  TableRegion,
  ValueCell,
  captionClass,
  ownershipLinkClass,
  tdNum,
  thCol,
  thColNum,
  thRow,
} from './cells';

/** 데이터 칸 수 (회사 칸 제외) */
const DATA_COLUMNS = 5;

function StatusCell({ row }: { row: OwnershipOverviewRowView }) {
  return (
    <td className={tdNum} data-testid={`ownership-status-${row.corpCode}`}>
      {row.statusLabel ? (
        <Badge tone="info">{row.statusLabel}</Badge>
      ) : (
        <EmptyDash srLabel="갱신 작업 없음" />
      )}
    </td>
  );
}

function OverviewRow({ row }: { row: OwnershipOverviewRowView }) {
  return (
    <tr
      className="border-t border-slate-100"
      data-testid={`ownership-row-${row.corpCode}`}
      data-former={row.isFormer ? 'true' : undefined}
    >
      <th scope="row" className={thRow}>
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Link
            href={row.href}
            className={ownershipLinkClass}
            data-testid={`ownership-link-${row.corpCode}`}
          >
            {row.corpName}
          </Link>
          {row.isFormer ? <FormerBadge /> : null}
        </span>
        {row.stockCode ? (
          <span className="mt-0.5 block text-xs font-normal text-slate-600 tabular-nums">
            <span className="sr-only">종목코드 </span>
            {row.stockCode}
          </span>
        ) : null}
      </th>
      {row.hasData ? (
        <>
          <td className={tdNum} data-testid={`ownership-group-rate-${row.corpCode}`}>
            <GroupRateCell cell={row.groupRate} />
            {row.groupRateNote ? (
              <span className="mt-0.5 block text-xs text-amber-900">{row.groupRateNote}</span>
            ) : null}
          </td>
          <td className={tdNum} data-testid={`ownership-base-date-${row.corpCode}`}>
            <ValueCell cell={row.baseDate} />
          </td>
          <td className={tdNum} data-testid={`ownership-recent-count-${row.corpCode}`}>
            <ValueCell cell={row.recentMajorCount} />
          </td>
          <td className={tdNum} data-testid={`ownership-latest-major-${row.corpCode}`}>
            <ValueCell cell={row.latestMajorDate} />
          </td>
        </>
      ) : (
        <td
          colSpan={DATA_COLUMNS - 1}
          className="px-3 py-2 text-left align-top text-slate-700"
          data-testid={`ownership-empty-row-${row.corpCode}`}
        >
          <p>{row.emptyMessage}</p>
          {row.adminHint ? (
            <p
              className="mt-0.5 text-xs text-slate-600"
              data-testid={`ownership-admin-hint-${row.corpCode}`}
            >
              {row.adminHint}
            </p>
          ) : null}
        </td>
      )}
      <StatusCell row={row} />
    </tr>
  );
}

export function OwnershipOverviewTable({
  rows,
  caption,
  regionLabel,
  testId,
}: {
  rows: OwnershipOverviewRowView[];
  caption: string;
  regionLabel: string;
  /** 'ownership-overview' 또는 'ownership-former' */
  testId: string;
}) {
  return (
    <TableRegion label={regionLabel} testId={`${testId}-region`}>
      <table className="w-full border-collapse text-sm" data-testid={`${testId}-table`}>
        <caption className={captionClass}>{caption}</caption>
        <thead>
          <tr className="border-b border-slate-300 bg-slate-50">
            <th scope="col" className={thCol}>
              {OWNERSHIP_COPY.colCompany}
            </th>
            <th scope="col" className={thColNum}>
              {OWNERSHIP_COPY.colGroupRate}
              <span className="block font-normal text-slate-600">
                <span className="sr-only">(</span>
                {OWNERSHIP_COPY.colGroupRateSub}
                <span className="sr-only">)</span>
              </span>
            </th>
            <th scope="col" className={thColNum}>
              {OWNERSHIP_COPY.colBaseDate}
            </th>
            <th scope="col" className={thColNum}>
              {OWNERSHIP_COPY.colRecentCount}
            </th>
            <th scope="col" className={thColNum}>
              {OWNERSHIP_COPY.colLatestMajorDate}
            </th>
            <th scope="col" className={thColNum}>
              {OWNERSHIP_COPY.colStatus}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <OverviewRow key={row.key} row={row} />
          ))}
        </tbody>
      </table>
    </TableRegion>
  );
}

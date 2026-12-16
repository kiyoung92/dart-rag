// 5% 대량보유 보고 구획 (서버 컴포넌트, P4-M2 P4-12/15/16).
// - (a) 보유자별 최신 보고: 저장된 보고자 키(D4-B)로 묶은 결과. 이름은 보고된 원래 표기를 ' · ' 로 잇는다.
// - (b) 보고 타임라인(최신순): 대량보유 보고(수치) + 공시 목록(수치 없음) 행. 목록 행의 수치 칸은 '—' (sr '수치 미제공').
// - 잘림·정정 대체·출처 상태 안내(notes)는 표 아래 목록으로 보인다 (조용히 숨기지 않는다).
// - 지분율 기준 라벨(RATE_LABEL_LARGE)을 표 제목에 붙여 최대주주 현황 지분율과 섞이지 않게 한다 (P4-15).
import { OWNERSHIP_COPY, type OwnershipLargeSectionView } from '@/lib/ownership-view';
import { Badge } from '../ui/Badge';
import { Notice } from '../ui/Notice';
import {
  SourceLink,
  TableRegion,
  ValueCell,
  captionClass,
  tdLabel,
  tdNum,
  tdText,
  thCol,
  thColNum,
  thRow,
} from './cells';

function GroupsTable({ section }: { section: OwnershipLargeSectionView }) {
  return (
    <TableRegion
      label={`${section.groupsCaption} 표 (가로 스크롤)`}
      testId="ownership-groups-region"
    >
      <table className="w-full border-collapse text-sm" data-testid="ownership-groups-table">
        <caption className={captionClass}>
          <span className="block font-medium text-slate-900">{section.groupsCaption}</span>
          <span className="block text-xs">{section.rateLabel}</span>
        </caption>
        <thead>
          <tr className="border-b border-slate-300 bg-slate-50">
            <th scope="col" className={thCol}>
              보유자
            </th>
            <th scope="col" className={thColNum}>
              최근 보고일
            </th>
            <th scope="col" className={thColNum}>
              보유 주식 수
            </th>
            <th scope="col" className={thColNum}>
              보유 비율
            </th>
            <th scope="col" className={thColNum}>
              보고 건수
            </th>
            <th scope="col" className={thCol}>
              출처
            </th>
          </tr>
        </thead>
        <tbody>
          {section.groups.map((g, i) => (
            <tr
              key={g.key}
              className="border-t border-slate-100"
              data-testid={`ownership-group-row-${i}`}
            >
              <th scope="row" className={thRow}>
                {g.names}
                {g.namesSrLabel ? <span className="sr-only"> ({g.namesSrLabel})</span> : null}
              </th>
              <td className={tdNum}>
                <ValueCell cell={g.latestDate} />
              </td>
              <td className={tdNum}>
                <ValueCell cell={g.shares} />
              </td>
              <td className={tdNum}>
                <ValueCell cell={g.rate} />
              </td>
              <td className={tdNum}>{g.reportCount}</td>
              <td className={tdText}>
                <SourceLink link={g.source} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableRegion>
  );
}

function TimelineTable({ section }: { section: OwnershipLargeSectionView }) {
  return (
    <TableRegion
      label={`${section.timelineCaption} 표 (가로 스크롤)`}
      testId="ownership-timeline-region"
    >
      <table className="w-full border-collapse text-sm" data-testid="ownership-timeline-table">
        <caption className={captionClass}>
          <span className="block font-medium text-slate-900">{section.timelineCaption}</span>
          <span className="block text-xs">{section.rateLabel}</span>
        </caption>
        <thead>
          <tr className="border-b border-slate-300 bg-slate-50">
            <th scope="col" className={thCol}>
              보고일
            </th>
            <th scope="col" className={thCol}>
              보고자
            </th>
            <th scope="col" className={thCol}>
              보고 구분
            </th>
            <th scope="col" className={thColNum}>
              보유 주식 수
            </th>
            <th scope="col" className={thColNum}>
              증감
            </th>
            <th scope="col" className={thColNum}>
              보유 비율
            </th>
            <th scope="col" className={thColNum}>
              증감(%p)
            </th>
            <th scope="col" className={thCol}>
              보고 사유
            </th>
            <th scope="col" className={thCol}>
              출처
            </th>
          </tr>
        </thead>
        <tbody>
          {section.timeline.map((r) => (
            <tr
              key={r.key}
              className={`border-t border-slate-100 ${r.kind === 'meta' ? 'bg-slate-50' : ''}`}
              data-testid={`ownership-timeline-row-${r.rceptNo}`}
              data-kind={r.kind}
            >
              <th scope="row" className={`${thRow} whitespace-nowrap tabular-nums`}>
                <ValueCell cell={r.date} />
              </th>
              <td className={tdLabel}>
                <ValueCell cell={r.reporter} />
              </td>
              <td className={tdLabel}>
                <ValueCell cell={r.reportKind} />
                {r.rowLabel ? (
                  <span
                    className="mt-0.5 block"
                    data-testid={`ownership-timeline-label-${r.rceptNo}`}
                  >
                    <Badge tone="neutral">{r.rowLabel}</Badge>
                  </span>
                ) : null}
              </td>
              <td className={tdNum}>
                <ValueCell cell={r.shares} />
              </td>
              <td className={tdNum}>
                <ValueCell cell={r.sharesDelta} />
              </td>
              <td className={tdNum}>
                <ValueCell cell={r.rate} />
              </td>
              <td className={tdNum}>
                <ValueCell cell={r.rateDelta} />
              </td>
              <td className={tdText}>
                <ValueCell cell={r.reason} />
              </td>
              <td className={tdText}>
                <SourceLink link={r.source} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableRegion>
  );
}

export function LargeHoldingSection({ section }: { section: OwnershipLargeSectionView }) {
  return (
    <section
      aria-labelledby="ownership-large-heading"
      className="mb-8 space-y-4"
      data-testid="ownership-large-section"
    >
      <h2 id="ownership-large-heading" className="text-lg font-semibold text-slate-900">
        {section.title}
      </h2>
      <p className="text-sm text-slate-700">{section.intro}</p>
      <p className="text-sm text-slate-800" data-testid="ownership-large-recent-count">
        {OWNERSHIP_COPY.colRecentCount}: <ValueCell cell={section.recentCount} />
      </p>
      {section.emptyMessage ? (
        <div data-testid="ownership-large-empty">
          <Notice level={section.majorstockState === 'failed' ? 'warning' : 'info'}>
            <p>{section.emptyMessage}</p>
          </Notice>
        </div>
      ) : (
        <>
          {section.groups.length > 0 ? <GroupsTable section={section} /> : null}
          {section.timeline.length > 0 ? <TimelineTable section={section} /> : null}
        </>
      )}
      {section.notes.length > 0 ? (
        <ul className="space-y-1 text-xs text-slate-700" data-testid="ownership-large-notes">
          {section.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

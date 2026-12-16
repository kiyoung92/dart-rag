// 최대주주 현황 구획 (서버 컴포넌트, P4-M2 P4-12/15).
// - (a) 사업연도별 합계 요약 표: 보고된 합계(계) 행의 기초·기말 지분율만 보인다. 행을 더해 만들지 않는다 (ADR-121).
// - (a') 그 바로 아래 기말 합계 지분율 추세 차트 (P4-M3 P4-17). 요약 표와 같은 합계 행 선택 결과(trend)를 그리고,
//   요약 표가 차트의 정확한 대안이다. 구획 상태가 ok 일 때만 그린다.
// - (b) 보고서별 최대주주 및 특수관계인 표: 보고된 순서 그대로. 합계 행은 굵게 + sr '(합계 행)'.
// - (c) 최대주주 변동 내역: 보고 연도별 행 묶음(scope="rowgroup")과 출처 링크.
// - 지분율 기준 라벨을 표 제목마다 붙여 출처별 지분율이 섞이지 않게 한다 (P4-15): 요약은 RATE_LABEL_MAJOR,
//   주주별 표는 RATE_LABEL_HOLDERS, 변동 내역은 RATE_LABEL_CHANGE.
// - 모든 값은 뷰 모델의 문자열이다. 외부 문자열(이름·비고)은 텍스트 노드로만 그린다.
import type {
  OwnershipChangeSectionView,
  OwnershipHolderReportView,
  OwnershipMajorSectionView,
} from '@/lib/ownership-view';
import { RATE_LABEL_CHANGE, RATE_LABEL_HOLDERS } from '@/lib/ownership-view';
import { Notice } from '../ui/Notice';
import { OwnershipTrendChart } from './OwnershipTrendChart';
import {
  GroupRateCell,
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

function SummaryTable({ section }: { section: OwnershipMajorSectionView }) {
  return (
    <TableRegion
      label={`${section.summaryCaption} 표 (가로 스크롤)`}
      testId="ownership-major-summary-region"
    >
      <table className="w-full border-collapse text-sm" data-testid="ownership-major-summary-table">
        <caption className={captionClass}>
          <span className="block font-medium text-slate-900">{section.summaryCaption}</span>
          <span className="block text-xs">{section.rateLabel}</span>
        </caption>
        <thead>
          <tr className="border-b border-slate-300 bg-slate-50">
            <th scope="col" className={thCol}>
              사업연도
            </th>
            <th scope="col" className={thColNum}>
              결산 기준일
            </th>
            <th scope="col" className={thColNum}>
              기초 합계 지분율
            </th>
            <th scope="col" className={thColNum}>
              기말 합계 지분율
            </th>
            <th scope="col" className={thCol}>
              주식 종류
            </th>
            <th scope="col" className={thCol}>
              출처 공시
            </th>
          </tr>
        </thead>
        <tbody>
          {section.summary.map((r) => (
            <tr
              key={r.key}
              className="border-t border-slate-100"
              data-testid={`ownership-major-summary-row-${r.bsnsYear}`}
            >
              <th scope="row" className={`${thRow} tabular-nums`}>
                {r.bsnsYear}
                <span className="sr-only">년 사업연도</span>
              </th>
              <td className={tdNum}>
                <ValueCell cell={r.baseDate} />
              </td>
              <td className={tdNum}>
                <GroupRateCell cell={r.bsisRate} />
              </td>
              <td className={tdNum}>
                <GroupRateCell cell={r.trmendRate} />
              </td>
              <td className={tdLabel}>
                <ValueCell cell={r.stockKind} />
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

function HolderReportTable({ report }: { report: OwnershipHolderReportView }) {
  return (
    <div className="space-y-2" data-testid={`ownership-holders-${report.bsnsYear}`}>
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
        <span>
          결산 기준일 <ValueCell cell={report.baseDate} />
        </span>
        <SourceLink link={report.source} />
      </p>
      <TableRegion
        label={`${report.caption} 표 (가로 스크롤)`}
        testId={`ownership-holders-region-${report.bsnsYear}`}
      >
        <table
          className="w-full border-collapse text-sm"
          data-testid={`ownership-holders-table-${report.bsnsYear}`}
        >
          <caption className={captionClass}>
            <span className="block font-medium text-slate-900">{report.caption}</span>
            <span className="block text-xs">{RATE_LABEL_HOLDERS}</span>
          </caption>
          <thead>
            <tr className="border-b border-slate-300 bg-slate-50">
              <th scope="col" className={thCol}>
                성명
              </th>
              <th scope="col" className={thCol}>
                관계
              </th>
              <th scope="col" className={thCol}>
                주식 종류
              </th>
              <th scope="col" className={thColNum}>
                기초 주식 수
              </th>
              <th scope="col" className={thColNum}>
                기초 지분율
              </th>
              <th scope="col" className={thColNum}>
                기말 주식 수
              </th>
              <th scope="col" className={thColNum}>
                기말 지분율
              </th>
              <th scope="col" className={thCol}>
                비고
              </th>
            </tr>
          </thead>
          <tbody>
            {report.rows.length === 0 ? (
              <tr className="border-t border-slate-100">
                <td colSpan={8} className="px-3 py-2 text-left text-slate-700">
                  보고된 행이 없습니다.
                </td>
              </tr>
            ) : (
              report.rows.map((r) => (
                <tr
                  key={r.key}
                  className={`border-t border-slate-100 ${r.isTotal ? 'bg-slate-50 font-semibold' : ''}`}
                  data-testid={`ownership-holder-row-${r.key}`}
                  data-total={r.isTotal ? 'true' : undefined}
                >
                  <th scope="row" className={`${thRow} ${r.isTotal ? 'font-bold' : ''}`}>
                    {r.name}
                    {r.totalSrLabel ? <span className="sr-only"> {r.totalSrLabel}</span> : null}
                  </th>
                  <td className={tdLabel}>
                    <ValueCell cell={r.relate} />
                  </td>
                  <td className={tdLabel}>
                    <ValueCell cell={r.stockKind} />
                  </td>
                  <td className={tdNum}>
                    <ValueCell cell={r.bsisCount} />
                  </td>
                  <td className={tdNum}>
                    <ValueCell cell={r.bsisRate} />
                  </td>
                  <td className={tdNum}>
                    <ValueCell cell={r.trmendCount} />
                  </td>
                  <td className={tdNum}>
                    <ValueCell cell={r.trmendRate} />
                  </td>
                  <td className={tdText}>
                    <ValueCell cell={r.rm} />
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </TableRegion>
    </div>
  );
}

function ChangeTable({ changes }: { changes: OwnershipChangeSectionView }) {
  return (
    <section aria-labelledby="ownership-changes-heading" className="space-y-3">
      <h3 id="ownership-changes-heading" className="text-base font-semibold text-slate-900">
        {changes.title}
      </h3>
      {changes.state !== 'ok' && changes.emptyMessage ? (
        <div data-testid="ownership-changes-empty">
          <Notice level={changes.state === 'failed' ? 'warning' : 'info'}>
            <p>{changes.emptyMessage}</p>
          </Notice>
        </div>
      ) : (
        <TableRegion label={`${changes.title} 표 (가로 스크롤)`} testId="ownership-changes-region">
          <table className="w-full border-collapse text-sm" data-testid="ownership-changes-table">
            <caption className={captionClass}>
              <span className="block font-medium text-slate-900">{changes.title}</span>
              <span className="block text-xs">{RATE_LABEL_CHANGE}</span>
            </caption>
            <thead>
              <tr className="border-b border-slate-300 bg-slate-50">
                <th scope="col" className={thCol}>
                  변동일
                </th>
                <th scope="col" className={thCol}>
                  최대주주
                </th>
                <th scope="col" className={thColNum}>
                  소유 주식 수
                </th>
                <th scope="col" className={thColNum}>
                  지분율
                </th>
                <th scope="col" className={thCol}>
                  변동 원인
                </th>
                <th scope="col" className={thCol}>
                  비고
                </th>
              </tr>
            </thead>
            {changes.groups.map((g) => (
              <tbody
                key={g.key}
                className="border-b border-slate-200"
                data-testid={`ownership-changes-group-${g.bsnsYear}`}
              >
                <tr className="bg-slate-50">
                  <th
                    scope="rowgroup"
                    colSpan={6}
                    className="px-3 py-1.5 text-left text-xs font-semibold text-slate-700"
                  >
                    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span>{g.label}</span>
                      <span className="font-normal">
                        결산 기준일 <ValueCell cell={g.baseDate} />
                      </span>
                      <SourceLink link={g.source} />
                    </span>
                  </th>
                </tr>
                {g.rows.length === 0 ? (
                  <tr className="border-t border-slate-100">
                    <td colSpan={6} className="px-3 py-2 text-left text-slate-700">
                      보고된 변동 내역이 없습니다.
                    </td>
                  </tr>
                ) : (
                  g.rows.map((r) => (
                    <tr
                      key={r.key}
                      className="border-t border-slate-100"
                      data-testid={`ownership-change-row-${r.key}`}
                    >
                      <th scope="row" className={`${thRow} whitespace-nowrap tabular-nums`}>
                        <ValueCell cell={r.changeOn} />
                      </th>
                      <td className={tdLabel}>
                        <ValueCell cell={r.holderName} />
                      </td>
                      <td className={tdNum}>
                        <ValueCell cell={r.count} />
                      </td>
                      <td className={tdNum}>
                        <ValueCell cell={r.rate} />
                      </td>
                      <td className={tdText}>
                        <ValueCell cell={r.cause} />
                      </td>
                      <td className={tdText}>
                        <ValueCell cell={r.rm} />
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

export function MajorHolderSection({ section }: { section: OwnershipMajorSectionView }) {
  return (
    <section
      aria-labelledby="ownership-major-heading"
      className="mb-8 space-y-4"
      data-testid="ownership-major-section"
    >
      <h2 id="ownership-major-heading" className="text-lg font-semibold text-slate-900">
        {section.title}
      </h2>
      {section.state !== 'ok' && section.emptyMessage ? (
        <div data-testid="ownership-major-empty">
          <Notice level={section.state === 'failed' ? 'warning' : 'info'}>
            <p>{section.emptyMessage}</p>
          </Notice>
        </div>
      ) : (
        <>
          <SummaryTable section={section} />
          {section.state === 'ok' ? <OwnershipTrendChart trend={section.trend} /> : null}
          {section.reports.map((r) => (
            <HolderReportTable key={r.key} report={r} />
          ))}
        </>
      )}
      <ChangeTable changes={section.changes} />
    </section>
  );
}

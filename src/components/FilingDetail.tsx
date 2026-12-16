// 공시 상세 (M4 D5, D6). 저장된 모든 공시(알림 여부 무관)에 대해 표시한다.
// - 회사·공시 구분·제목·접수일·제출인·정정 여부와 추정 원본 링크·DART 원문 링크·알림 상태를 보여 준다.
// - 읽음 상태는 관리자(isAdmin)에게만 표시한다. 방문자 데이터에는 readAt 이 항상 null 이다.
// - AI 요약 섹션은 filing_summary 행이 있을 때만 머리말과 "공시 정보" 사이에 표시한다 (M5, P3·P6). D6 을 대체한다.
// - 외부 텍스트는 React 텍스트 노드로만 렌더링한다 (HTML 해석 없음). 배지는 항상 텍스트를 포함한다.
// - 회사의 지분 현황 화면이 있으면(ownershipHref) "회사" 행 바로 아래에 "지분 현황" 행과 링크를 둔다 (P4-M3 P4-28).
import Link from 'next/link';
import type { ReactNode } from 'react';
import type { FilingDetailDTO } from '@/server/contracts';
import { READ_STATE_LABELS } from '@/server/contracts';
import { formatBusinessDate, formatKstDateTime, toIsoAttribute } from '@/lib/kst-format';
import { MarketBadge } from './CompanyMeta';
import { originalViewerUrl } from './FeedList';
import { FormerBadge } from './FormerBadge';
import { SummarySection } from './SummarySection';
import { Badge } from './ui/Badge';

const linkClass =
  'inline-flex min-h-9 items-center gap-1 rounded text-sm font-medium text-brand-700 underline underline-offset-2 hover:text-brand-800';

function NewTabHint() {
  return <span className="sr-only"> (새 탭에서 열림)</span>;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-1 border-b border-slate-100 py-3 last:border-b-0 sm:grid-cols-[9rem_1fr] sm:gap-4">
      <dt className="text-sm font-medium text-slate-600">{label}</dt>
      <dd className="min-w-0 text-sm break-words text-slate-900">{children}</dd>
    </div>
  );
}

export function FilingDetail({ detail, isAdmin }: { detail: FilingDetailDTO; isAdmin: boolean }) {
  const { filing, alert, original, summary, ownershipHref } = detail;
  const originalDartUrl = originalViewerUrl(filing);

  return (
    <article aria-labelledby="filing-title" data-testid="filing-detail">
      <div className="mb-6">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <span className="font-semibold break-words text-slate-900">{filing.corpName}</span>
          {filing.isFormer ? <FormerBadge /> : null}
          <MarketBadge corpCls={filing.corpCls} />
        </div>
        <h1
          id="filing-title"
          className="mt-2 text-2xl font-bold tracking-tight break-words text-slate-900"
        >
          {filing.reportNm}
          {filing.reportNmDetail ? (
            <span className="ml-2 text-lg font-normal text-slate-600">{filing.reportNmDetail}</span>
          ) : null}
        </h1>
        <ul aria-label="공시 구분" className="mt-3 flex flex-wrap items-center gap-1.5">
          <li>
            <Badge tone={filing.isAlertCategory ? 'info' : 'neutral'}>{filing.categoryLabel}</Badge>
          </li>
          {filing.isAmendment ? (
            <li>
              <Badge tone="warning">정정</Badge>
            </li>
          ) : null}
          {filing.isSubsidiary ? (
            <li>
              <Badge tone="neutral">종속회사</Badge>
            </li>
          ) : null}
          {filing.isBackfill ? (
            <li>
              <Badge tone="neutral">과거</Badge>
            </li>
          ) : null}
        </ul>
        <p className="mt-3">
          <a
            href={filing.dartViewerUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={linkClass}
          >
            DART 원문 보기
            <NewTabHint />
            <span aria-hidden="true">↗</span>
          </a>
        </p>
      </div>

      {summary ? (
        <SummarySection
          summary={summary}
          rceptNo={filing.rceptNo}
          dartViewerUrl={filing.dartViewerUrl}
        />
      ) : null}

      <section aria-labelledby="filing-info-heading" className="mb-6">
        <h2 id="filing-info-heading" className="mb-2 text-lg font-semibold">
          공시 정보
        </h2>
        <dl className="rounded-lg border border-slate-200 bg-white px-4">
          <Row label="회사">
            {filing.corpName}
            <span className="ml-2 text-xs text-slate-600 tabular-nums">
              고유번호 {filing.corpCode}
            </span>
          </Row>
          {ownershipHref ? (
            <Row label="지분 현황">
              <Link href={ownershipHref} className={linkClass} data-testid="filing-ownership-link">
                지분 현황 보기
              </Link>
            </Row>
          ) : null}
          <Row label="공시 구분">{filing.categoryLabel}</Row>
          <Row label="접수일">
            <time dateTime={filing.rceptDt} className="tabular-nums">
              {formatBusinessDate(filing.rceptDt)}
            </time>
          </Row>
          <Row label="제출인">{filing.flrNm ?? '정보 없음'}</Row>
          <Row label="접수번호">
            <span className="tabular-nums">{filing.rceptNo}</span>
          </Row>
          {filing.isAmendment ? (
            <Row label="추정 원본 공시">
              {filing.originalRceptNo ? (
                <div className="space-y-1">
                  {original ? (
                    <p>
                      <Link href={`/filings/${original.rceptNo}`} className={linkClass}>
                        {original.reportNm}
                        <span className="sr-only"> 상세 보기</span>
                      </Link>
                      <span className="ml-2 text-xs text-slate-600 tabular-nums">
                        접수일 {formatBusinessDate(original.rceptDt)}
                      </span>
                    </p>
                  ) : (
                    <p className="text-slate-700">
                      접수번호 <span className="tabular-nums">{filing.originalRceptNo}</span> (앱에
                      저장되지 않은 공시)
                    </p>
                  )}
                  {originalDartUrl ? (
                    <p>
                      <a
                        href={originalDartUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={linkClass}
                      >
                        원본 DART 원문
                        <span className="sr-only">: 접수번호 {filing.originalRceptNo}</span>
                        <NewTabHint />
                        <span aria-hidden="true">↗</span>
                      </a>
                    </p>
                  ) : null}
                </div>
              ) : (
                '찾지 못함'
              )}
            </Row>
          ) : null}
          <Row label="알림">
            {alert ? (
              <>
                알림 생성{' '}
                <time dateTime={toIsoAttribute(alert.createdAt)} className="tabular-nums">
                  {formatKstDateTime(alert.createdAt)}
                </time>{' '}
                (KST)
              </>
            ) : (
              '알림 대상 아님'
            )}
          </Row>
          {isAdmin && alert ? (
            <Row label="읽음 상태">
              {alert.readAt ? (
                <span data-testid="filing-read-state">
                  <Badge tone="neutral">{READ_STATE_LABELS.read}</Badge>{' '}
                  <time dateTime={toIsoAttribute(alert.readAt)} className="tabular-nums">
                    {formatKstDateTime(alert.readAt)}
                  </time>{' '}
                  (KST)
                </span>
              ) : (
                <span data-testid="filing-read-state">
                  <Badge tone="brand">{READ_STATE_LABELS.unread}</Badge>
                </span>
              )}
            </Row>
          ) : null}
        </dl>
      </section>

      <nav aria-label="목록으로 이동" className="flex flex-wrap items-center gap-x-4">
        <Link href="/" className={linkClass}>
          알림함으로
        </Link>
        <Link href="/feed" className={linkClass}>
          공시 피드로
        </Link>
      </nav>

      <p className="mt-8 border-t border-slate-200 pt-3 text-xs text-slate-600">
        출처: 금융감독원 DART
      </p>
    </article>
  );
}

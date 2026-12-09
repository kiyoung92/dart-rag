// 공시 피드 목록 (AC4, AC5, AC12, AC25).
// - 보고서명 등 외부 텍스트는 React 텍스트 노드로만 렌더링한다 (HTML 해석 없음).
// - 배지는 항상 텍스트를 포함한다 (색만으로 의미 전달 금지).
// - DART 원문 링크는 새 탭으로 열고 rel="noopener noreferrer" 를 붙인다.
// - "상세" 링크는 앱 안의 공시 상세(/filings/{rceptNo})로 이동한다 (M4 D5: 저장된 모든 공시).
import Link from 'next/link';
import type { FeedItemDTO } from '@/server/contracts';
import { formatBusinessDate } from '@/lib/kst-format';
import { MarketBadge } from './CompanyMeta';
import { FormerBadge } from './FormerBadge';
import { Badge } from './ui/Badge';

const linkClass =
  'inline-flex min-h-9 items-center gap-1 rounded text-sm font-medium text-brand-700 underline underline-offset-2 hover:text-brand-800';

/**
 * 추정 원본 공시의 DART 뷰어 URL.
 * 원본 공시가 앱에 저장되지 않았을 수 있으므로 같은 뷰어 URL 규칙으로 원본 접수번호를 연다 (피드·공시 상세 공용).
 * dartViewerUrl 은 서버가 템플릿의 {rcept_no} 자리에 접수번호를 넣어 만든 값이므로 그 부분만 바꾼다.
 */
export function originalViewerUrl(item: FeedItemDTO): string | null {
  if (!item.originalRceptNo) return null;
  const current = encodeURIComponent(item.rceptNo);
  if (!item.dartViewerUrl.includes(current)) return null;
  return item.dartViewerUrl.replace(current, encodeURIComponent(item.originalRceptNo));
}

function NewTabHint() {
  return <span className="sr-only"> (새 탭에서 열림)</span>;
}

function FeedListItem({ item }: { item: FeedItemDTO }) {
  const originalUrl = originalViewerUrl(item);
  return (
    <li
      className="rounded-lg border border-slate-200 bg-white p-4"
      data-testid="feed-item"
      data-rcept-no={item.rceptNo}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <time dateTime={item.rceptDt} className="font-medium text-slate-700 tabular-nums">
          {formatBusinessDate(item.rceptDt)}
        </time>
        <span className="font-semibold text-slate-900">{item.corpName}</span>
        {item.isFormer ? <FormerBadge /> : null}
        <MarketBadge corpCls={item.corpCls} />
      </div>

      <h3 className="mt-2 text-base font-semibold text-slate-900">
        {item.reportNm}
        {item.reportNmDetail ? (
          <span className="ml-1 font-normal text-slate-600">{item.reportNmDetail}</span>
        ) : null}
      </h3>

      <ul aria-label="공시 구분" className="mt-2 flex flex-wrap items-center gap-1.5">
        <li>
          <Badge tone={item.isAlertCategory ? 'info' : 'neutral'}>{item.categoryLabel}</Badge>
        </li>
        {item.isAmendment ? (
          <li>
            <Badge tone="warning">정정</Badge>
          </li>
        ) : null}
        {item.isSubsidiary ? (
          <li>
            <Badge tone="neutral">종속회사</Badge>
          </li>
        ) : null}
        {item.isBackfill ? (
          <li>
            <Badge tone="neutral">과거</Badge>
          </li>
        ) : null}
        {item.hasAlert ? (
          <li>
            <Badge tone="danger">알림</Badge>
          </li>
        ) : null}
      </ul>

      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
        <p className="text-xs text-slate-600">
          <span>제출인 {item.flrNm ?? '정보 없음'}</span>
          <span aria-hidden="true"> · </span>
          <span className="tabular-nums">접수번호 {item.rceptNo}</span>
        </p>
        <div className="flex flex-wrap items-center gap-x-4">
          <Link href={`/filings/${item.rceptNo}`} className={linkClass}>
            상세
            <span className="sr-only">
              : {item.corpName} {item.reportNm}
            </span>
          </Link>
          <a
            href={item.dartViewerUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={linkClass}
          >
            DART 원문
            <span className="sr-only">
              : {item.corpName} {item.reportNm}
            </span>
            <NewTabHint />
            <span aria-hidden="true">↗</span>
          </a>
          {originalUrl ? (
            <a href={originalUrl} target="_blank" rel="noopener noreferrer" className={linkClass}>
              추정 원본
              <span className="sr-only">
                : {item.corpName} 접수번호 {item.originalRceptNo} DART 원문
              </span>
              <NewTabHint />
              <span aria-hidden="true">↗</span>
            </a>
          ) : null}
        </div>
      </div>
    </li>
  );
}

export function FeedList({ items }: { items: FeedItemDTO[] }) {
  return (
    <ol aria-label="공시 목록" className="space-y-3">
      {items.map((item) => (
        <FeedListItem key={item.rceptNo} item={item} />
      ))}
    </ol>
  );
}

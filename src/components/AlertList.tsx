// 알림함 목록 (M4 D7, AC9', AC11', AC26).
// - 보고서명 등 외부 텍스트는 React 텍스트 노드로만 렌더링한다 (HTML 해석 없음).
// - 배지는 항상 텍스트를 포함한다 (색만으로 의미 전달 금지). 안 읽은 항목은 "안 읽음" 배지 + 굵은 왼쪽 테두리로 표시한다.
// - 읽음 상태 표시와 "읽음" 버튼은 관리자(isAdmin)에게만 렌더링한다. 방문자 데이터에는 readAt 이 항상 null 이다.
// - 요약 행이 있는 항목은 요약 상태 텍스트 배지를 보여 준다 (M5 P6, M5-22). 요약 본문은 상세 화면에만 있다.
// - "상세 보기"는 앱 안의 공시 상세로, DART 원문은 새 탭(rel="noopener noreferrer")으로 연다.
// - "지분 현황"은 회사의 지분 현황 화면이 있을 때(ownershipHref)만 보이는 앱 안 링크다 (P4-M3 P4-28).
//   단순 이동 링크이고 읽음 처리·분류·발송을 바꾸지 않는다.
import Link from 'next/link';
import type { AlertDTO } from '@/server/contracts';
import { READ_STATE_LABELS, SUMMARY_STATUS_LABELS } from '@/server/contracts';
import { formatBusinessDate, formatKstDateTime, toIsoAttribute } from '@/lib/kst-format';
import { FormerBadge } from './FormerBadge';
import { MarkReadButton } from './MarkReadButton';
import { Badge } from './ui/Badge';

const linkClass =
  'inline-flex min-h-9 items-center gap-1 rounded text-sm font-medium text-brand-700 underline underline-offset-2 hover:text-brand-800';

/** 항목별 상세 링크 id (읽음 처리 후 포커스 대상) */
export function alertDetailLinkId(alertId: number): string {
  return `alert-${alertId}-detail`;
}

function AlertListItem({
  item,
  isAdmin,
  focusTargetIds,
}: {
  item: AlertDTO;
  isAdmin: boolean;
  /** 읽음 처리 성공 후 포커스 후보 id (우선순위 순서) */
  focusTargetIds: readonly string[];
}) {
  const unread = isAdmin && item.readAt === null;
  const itemLabel = `${item.corpName} ${item.reportNm}`;
  return (
    <li
      className={`rounded-lg border bg-white p-4 ${
        unread ? 'border-l-4 border-slate-200 border-l-brand-700' : 'border-slate-200'
      }`}
      data-testid="alert-item"
      data-rcept-no={item.rceptNo}
      data-alert-id={item.id}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          {unread ? <Badge tone="brand">{READ_STATE_LABELS.unread}</Badge> : null}
          <span className="font-semibold break-words text-slate-900">{item.corpName}</span>
          {item.isFormer ? <FormerBadge /> : null}
        </div>
        {unread ? (
          <MarkReadButton alertId={item.id} itemLabel={itemLabel} focusTargetIds={focusTargetIds} />
        ) : null}
      </div>

      <h3
        className={`mt-2 text-base break-words text-slate-900 ${unread ? 'font-bold' : 'font-semibold'}`}
      >
        {item.reportNm}
        {item.reportNmDetail ? (
          <span className="ml-1 font-normal text-slate-600">{item.reportNmDetail}</span>
        ) : null}
      </h3>

      <ul aria-label="공시 구분" className="mt-2 flex flex-wrap items-center gap-1.5">
        <li>
          <Badge tone="info">{item.categoryLabel}</Badge>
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
        {item.summaryStatus ? (
          <li data-testid="alert-summary-status" data-summary-status={item.summaryStatus}>
            <Badge tone="neutral">{SUMMARY_STATUS_LABELS[item.summaryStatus]}</Badge>
          </li>
        ) : null}
      </ul>

      <p className="mt-2 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-slate-600">
        <span>
          접수일{' '}
          <time dateTime={item.rceptDt} className="tabular-nums">
            {formatBusinessDate(item.rceptDt)}
          </time>
        </span>
        <span>
          알림 생성{' '}
          <time dateTime={toIsoAttribute(item.createdAt)} className="tabular-nums">
            {formatKstDateTime(item.createdAt)}
          </time>{' '}
          (KST)
        </span>
        {/* 5% 대량보유 공시는 보고자(제출인)가 핵심 정보다 (AC11') */}
        {item.category === 'large_holding' ? <span>제출인 {item.flrNm ?? '정보 없음'}</span> : null}
      </p>

      <div className="mt-2 flex flex-wrap items-center gap-x-4">
        <Link
          href={`/filings/${item.rceptNo}`}
          id={alertDetailLinkId(item.id)}
          className={linkClass}
        >
          상세 보기<span className="sr-only">: {itemLabel}</span>
        </Link>
        <a
          href={item.dartViewerUrl}
          target="_blank"
          rel="noopener noreferrer"
          className={linkClass}
        >
          DART 원문
          <span className="sr-only">: {itemLabel} (새 탭에서 열림)</span>
          <span aria-hidden="true">↗</span>
        </a>
        {item.ownershipHref ? (
          <Link href={item.ownershipHref} className={linkClass} data-testid="alert-ownership-link">
            지분 현황<span className="sr-only">: {item.corpName}</span>
          </Link>
        ) : null}
      </div>
    </li>
  );
}

/**
 * 읽음 처리 후 포커스 후보 id 를 우선순위 순서로 만든다 (AC M4-18).
 * - 읽은 항목이 목록에 남는 보기(전체): 같은 항목의 "상세 보기" 링크.
 * - 읽은 항목이 목록에서 사라지는 보기("안 읽음만"): 다음 항목 링크 → 이전 항목 링크 → 목록 제목.
 *   사라질 항목에 포커스를 두면 새로고침 뒤 포커스가 body 로 떨어지기 때문이다.
 */
function focusTargetIdsFor(
  items: AlertDTO[],
  index: number,
  removeReadItems: boolean,
  fallbackFocusId: string | undefined,
): string[] {
  const current = items[index];
  if (!removeReadItems) return current ? [alertDetailLinkId(current.id)] : [];
  const ids: string[] = [];
  const next = items[index + 1];
  const prev = items[index - 1];
  if (next) ids.push(alertDetailLinkId(next.id));
  if (prev) ids.push(alertDetailLinkId(prev.id));
  if (fallbackFocusId) ids.push(fallbackFocusId);
  return ids;
}

export function AlertList({
  items,
  isAdmin,
  removeReadItems = false,
  fallbackFocusId,
}: {
  items: AlertDTO[];
  isAdmin: boolean;
  /** 읽음 처리한 항목이 새로고침 뒤 목록에서 사라지는 보기인지 ("안 읽음만" 필터) */
  removeReadItems?: boolean;
  /** 남은 항목이 없을 때 포커스를 옮길 요소 id (tabIndex=-1 인 목록 제목) */
  fallbackFocusId?: string;
}) {
  return (
    <ol aria-label="알림 목록" className="space-y-3">
      {items.map((item, index) => (
        <AlertListItem
          key={item.id}
          item={item}
          isAdmin={isAdmin}
          focusTargetIds={focusTargetIdsFor(items, index, removeReadItems, fallbackFocusId)}
        />
      ))}
    </ol>
  );
}

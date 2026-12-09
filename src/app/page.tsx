// 알림함 (M4 D3, D4, D7, AC9', AC26).
// - 모든 알림을 알림 생성 시각 최신순으로 50건씩 보여 준다. 이전 관심 회사의 알림도 포함한다.
// - 읽음 상태는 관리자에게만 보인다: "안 읽음" 표시, "안 읽음만" 필터(?unread=1), "읽음"/"모두 읽음" 버튼.
//   방문자는 서버가 readAt·unreadCount 를 null 로 내려 주며, ?unread=1 은 정규 URL('/')로 이동시킨다.
// - 빈 값·잘못된 값·순서가 다른 쿼리는 정규화된 URL(alertsHref)로 한 번 이동시킨다.
import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getSession } from '@/server/auth/session';
import { UNREAD_FILTER_LABEL } from '@/server/contracts';
import { getAlerts } from '@/server/queries/alerts';
import { alertsHref, parseAlertsQuery, serializeAlertsQuery } from '@/lib/alerts-query';
import { AlertList } from '@/components/AlertList';
import { MarkAllReadButton } from '@/components/MarkAllReadButton';
import { PageHeader } from '@/components/PageHeader';
import { Pagination } from '@/components/Pagination';
import { Notice } from '@/components/ui/Notice';

export const metadata: Metadata = { title: '알림함' };

type SearchParams = Record<string, string | string[] | undefined>;

const numberFormat = new Intl.NumberFormat('ko-KR');

const LIST_HEADING_ID = 'alerts-list-heading';

/** Next.js searchParams 객체 → 원래 순서의 쿼리 문자열 */
function rawQueryString(sp: SearchParams): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(sp)) {
    if (value === undefined) continue;
    for (const v of Array.isArray(value) ? value : [value]) params.append(key, v);
  }
  return params.toString();
}

const filterBase =
  'inline-flex min-h-9 items-center rounded-md border px-3 text-sm font-medium whitespace-nowrap';
const filterIdle = 'border-slate-300 bg-white text-slate-800 hover:bg-slate-100';
const filterCurrent = 'border-2 border-brand-700 bg-brand-50 text-brand-800';

export default async function AlertsInboxPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await searchParams;
  const session = await getSession();
  const isAdmin = session.isAdmin;
  const query = parseAlertsQuery(sp, { allowUnread: isAdmin });
  if (rawQueryString(sp) !== serializeAlertsQuery(query)) {
    redirect(alertsHref(query));
  }

  const alerts = await getAlerts(query, { includeReadState: isAdmin });
  const lastPage = Math.max(1, Math.ceil(alerts.total / alerts.pageSize));
  const start = (alerts.page - 1) * alerts.pageSize + 1;
  const end = start + alerts.items.length - 1;
  const unreadCount = isAdmin ? (alerts.unreadCount ?? 0) : null;

  return (
    <>
      <PageHeader
        title="알림함"
        description="관심 회사의 주요 공시가 감지되면 알림으로 모아 최신순으로 보여 줍니다. 관심 회사에서 제외된 회사의 알림도 함께 표시합니다."
      />

      {isAdmin ? (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <nav aria-label="알림 보기">
            <ul className="flex flex-wrap items-center gap-1.5">
              <li>
                <Link
                  href={alertsHref({ unreadOnly: false })}
                  aria-current={!query.unreadOnly ? 'page' : undefined}
                  className={`${filterBase} ${query.unreadOnly ? filterIdle : filterCurrent}`}
                >
                  전체
                </Link>
              </li>
              <li>
                <Link
                  href={alertsHref({ unreadOnly: true })}
                  aria-current={query.unreadOnly ? 'page' : undefined}
                  className={`${filterBase} ${query.unreadOnly ? filterCurrent : filterIdle}`}
                >
                  {UNREAD_FILTER_LABEL}
                </Link>
              </li>
            </ul>
          </nav>
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-sm text-slate-700 tabular-nums" data-testid="alerts-unread-count">
              안 읽은 알림 {numberFormat.format(unreadCount ?? 0)}건
            </p>
            <MarkAllReadButton
              latestAlertId={alerts.latestAlertId}
              unreadCount={unreadCount ?? 0}
              fallbackFocusId={LIST_HEADING_ID}
            />
          </div>
        </div>
      ) : null}

      <section aria-labelledby={LIST_HEADING_ID}>
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h2 id={LIST_HEADING_ID} tabIndex={-1} className="text-lg font-semibold outline-none">
            {query.unreadOnly ? '안 읽은 알림' : '알림 목록'}
          </h2>
          <p className="text-sm text-slate-600 tabular-nums" data-testid="alerts-summary">
            {alerts.items.length > 0
              ? `총 ${numberFormat.format(alerts.total)}건 중 ${numberFormat.format(start)}–${numberFormat.format(end)}번째`
              : `총 ${numberFormat.format(alerts.total)}건`}
          </p>
        </div>

        {alerts.items.length > 0 ? (
          <AlertList
            items={alerts.items}
            isAdmin={isAdmin}
            removeReadItems={query.unreadOnly}
            fallbackFocusId={LIST_HEADING_ID}
          />
        ) : alerts.total > 0 ? (
          <Notice level="info" title="이 페이지에는 알림이 없습니다.">
            <p>
              <Link
                href={alertsHref({ ...query, page: lastPage })}
                className="font-medium underline underline-offset-2"
              >
                마지막 페이지({lastPage}페이지)로 이동
              </Link>
            </p>
          </Notice>
        ) : query.unreadOnly ? (
          <Notice level="info" title="안 읽은 알림이 없습니다.">
            <p>
              <Link
                href={alertsHref({ unreadOnly: false })}
                className="font-medium underline underline-offset-2"
              >
                전체 알림 보기
              </Link>
            </p>
          </Notice>
        ) : (
          <Notice level="info" title="아직 알림이 없습니다.">
            <p>
              관심 회사의 주요 공시가 새로 감지되면 이곳에 표시됩니다. 수집된 공시 전체는{' '}
              <Link href="/feed" className="font-medium underline underline-offset-2">
                공시 피드
              </Link>
              에서 볼 수 있습니다.
            </p>
          </Notice>
        )}

        <Pagination
          page={alerts.page}
          lastPage={lastPage}
          hrefFor={(p) => alertsHref({ ...query, page: p })}
          label="알림 목록 페이지 이동"
        />
      </section>

      <p className="mt-8 border-t border-slate-200 pt-3 text-xs text-slate-600">
        출처: 금융감독원 DART
      </p>
    </>
  );
}

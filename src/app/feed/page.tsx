// 공시 피드 (AC4, AC5, AC12, AC13, AC25).
// - 필터는 URL 쿼리에 보존되며, 필터 폼은 JavaScript 없이 GET 으로 제출된다.
// - 빈 값·잘못된 값·순서가 다른 쿼리는 정규화된 URL(feedHref)로 한 번 이동시켜 주소를 깔끔하게 유지한다.
// - 정렬은 접수일 내림차순, 접수번호 내림차순이며 페이지당 50건이다 (서버 읽기 모델 기준).
import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getFeed } from '@/server/queries/feed';
import type { FeedCompanyDTO } from '@/server/contracts';
import {
  feedHref,
  parseFeedQuery,
  serializeFeedQuery,
  type FeedQueryShape,
} from '@/lib/feed-query';
import { FeedCompanyCoverage } from '@/components/FeedCompanyCoverage';
import { activeFilterCount, FeedFilters } from '@/components/FeedFilters';
import { FeedList } from '@/components/FeedList';
import { PageHeader } from '@/components/PageHeader';
import { Pagination } from '@/components/Pagination';
import { Notice } from '@/components/ui/Notice';

export const metadata: Metadata = { title: '공시 피드' };

type SearchParams = Record<string, string | string[] | undefined>;

const numberFormat = new Intl.NumberFormat('ko-KR');

/** Next.js searchParams 객체 → 원래 순서의 쿼리 문자열 */
function rawQueryString(sp: SearchParams): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(sp)) {
    if (value === undefined) continue;
    for (const v of Array.isArray(value) ? value : [value]) params.append(key, v);
  }
  return params.toString();
}

/** 안내 대상 회사: 회사·역할 필터가 있으면 그 범위로 좁힌다 */
function companiesInScope(companies: FeedCompanyDTO[], q: FeedQueryShape): FeedCompanyDTO[] {
  return companies.filter(
    (c) =>
      (q.companies.length === 0 || q.companies.includes(c.corpCode)) &&
      (q.role === null || c.role === q.role),
  );
}

export default async function FeedPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;
  const query = parseFeedQuery(sp);
  if (rawQueryString(sp) !== serializeFeedQuery(query)) {
    redirect(feedHref(query));
  }

  const feed = await getFeed(query);
  const lastPage = Math.max(1, Math.ceil(feed.total / feed.pageSize));
  const start = (feed.page - 1) * feed.pageSize + 1;
  const end = start + feed.items.length - 1;
  const filtered = activeFilterCount(query) > 0;
  const scope = companiesInScope(feed.companies, query);
  const noActiveMembers = !feed.companies.some((c) => c.role !== 'former');

  return (
    <>
      <PageHeader
        title="공시 피드"
        description="워크스페이스에 등록한 회사의 공시를 접수일 최신순으로 모아 봅니다."
      />

      {/* 클라이언트 측 이동(초기화·페이지 이동) 후 비제어 입력값이 남지 않도록 쿼리가 바뀌면 다시 마운트한다 */}
      <FeedFilters key={serializeFeedQuery(query)} query={query} companies={feed.companies} />

      <FeedCompanyCoverage companies={scope} coverageDays={feed.coverageDays} />

      <section aria-labelledby="feed-list-heading">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="feed-list-heading" className="text-lg font-semibold">
            공시 목록
          </h2>
          <p className="text-sm text-slate-600 tabular-nums" data-testid="feed-summary">
            {feed.items.length > 0
              ? `총 ${numberFormat.format(feed.total)}건 중 ${numberFormat.format(start)}–${numberFormat.format(end)}번째`
              : `총 ${numberFormat.format(feed.total)}건`}
          </p>
        </div>

        {feed.items.length > 0 ? (
          <FeedList items={feed.items} />
        ) : feed.total > 0 ? (
          <Notice level="info" title="이 페이지에는 공시가 없습니다.">
            <p>
              <Link
                href={feedHref({ ...query, page: lastPage })}
                className="font-medium underline underline-offset-2"
              >
                마지막 페이지({lastPage}페이지)로 이동
              </Link>
            </p>
          </Notice>
        ) : noActiveMembers && !filtered ? (
          <Notice level="info" title="워크스페이스에 등록된 회사가 없습니다.">
            <p>
              <Link href="/settings" className="font-medium underline underline-offset-2">
                설정
              </Link>
              에서 우리 회사와 경쟁사를 지정하면 공시를 수집해 이곳에 보여 줍니다.
            </p>
          </Notice>
        ) : filtered ? (
          <Notice level="info" title="조건에 맞는 공시가 없습니다.">
            <p>
              필터를 바꾸거나{' '}
              <Link href="/feed" className="font-medium underline underline-offset-2">
                필터를 초기화
              </Link>
              하세요.
            </p>
          </Notice>
        ) : (
          <Notice level="info" title="아직 수집된 공시가 없습니다.">
            <p>워커가 공시를 수집하면 이곳에 표시됩니다.</p>
          </Notice>
        )}

        <Pagination
          page={feed.page}
          lastPage={lastPage}
          hrefFor={(p) => feedHref({ ...query, page: p })}
          label="공시 목록 페이지 이동"
        />
      </section>

      <p className="mt-8 border-t border-slate-200 pt-3 text-xs text-slate-600">
        출처: 금융감독원 DART
      </p>
    </>
  );
}

// 공시 피드 필터 (AC25). JavaScript 없이도 동작하는 GET 폼이며, 필터는 URL 쿼리로 보존된다.
// - 파라미터 이름은 src/lib/feed-query.ts 의 규약을 따른다 (company, role, category, amend, from, to, alertOnly, former).
// - 폼을 제출하면 page 파라미터가 빠지므로 항상 1페이지부터 다시 보여 준다.
import Link from 'next/link';
import { CATEGORY_DEFS, FEED_ROLE_LABELS, type FeedCompanyDTO } from '@/server/contracts';
import type { FeedQueryShape } from '@/lib/feed-query';
import { buttonClassName } from './ui/Button';

const fieldLabel = 'mb-1 block text-xs font-semibold text-slate-700';
const inputClass =
  'block min-h-10 w-full rounded-md border border-slate-300 bg-white px-2 text-sm text-slate-900';
const checkboxClass = 'size-4 shrink-0 rounded border-slate-400 accent-brand-700';
const groupSummary =
  'flex min-h-10 cursor-pointer list-none items-center justify-between gap-2 rounded-md border border-slate-300 bg-white px-3 text-sm font-medium text-slate-800 hover:bg-slate-50';

/** 현재 적용된 필터 수 (기본값과 다른 항목 수) */
export function activeFilterCount(q: FeedQueryShape): number {
  return (
    (q.companies.length > 0 ? 1 : 0) +
    (q.role ? 1 : 0) +
    (q.categories.length > 0 ? 1 : 0) +
    (q.amend ? 1 : 0) +
    (q.from || q.to ? 1 : 0) +
    (q.alertOnly ? 1 : 0) +
    (q.former ? 1 : 0)
  );
}

export function FeedFilters({
  query,
  companies,
}: {
  query: FeedQueryShape;
  companies: FeedCompanyDTO[];
}) {
  // 선택했지만 목록에 없는 회사(예: 이전 구성원인데 '이전 경쟁사 포함'이 꺼진 경우)도 해제할 수 있게 보여 준다
  const known = new Set(companies.map((c) => c.corpCode));
  const orphanCodes = query.companies.filter((code) => !known.has(code));
  const selectedCompanies = new Set(query.companies);
  const selectedCategories = new Set<string>(query.categories);
  const hasFilters = activeFilterCount(query) > 0;

  return (
    <section
      aria-labelledby="feed-filter-heading"
      className="mb-6 rounded-lg border border-slate-200 bg-white p-4 sm:p-5"
    >
      <h2 id="feed-filter-heading" className="mb-3 text-lg font-semibold">
        필터
      </h2>
      <form method="get" action="/feed" role="search" aria-label="공시 필터">
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
          {/* 회사 (복수 선택) */}
          <details
            className="group md:col-span-1 lg:col-span-2"
            open={query.companies.length > 0 || undefined}
          >
            <summary className={groupSummary}>
              <span>
                회사
                {query.companies.length > 0 ? ` (${query.companies.length}곳 선택)` : ' (전체)'}
              </span>
              <span aria-hidden="true" className="text-slate-500 group-open:rotate-180">
                ▾
              </span>
            </summary>
            <fieldset className="mt-2 rounded-md border border-slate-200 p-3">
              <legend className="sr-only">회사 선택</legend>
              {companies.length === 0 && orphanCodes.length === 0 ? (
                <p className="text-sm text-slate-600">선택할 수 있는 회사가 없습니다.</p>
              ) : (
                <ul className="grid gap-1.5 sm:grid-cols-2">
                  {companies.map((c) => (
                    <li key={c.corpCode}>
                      <label className="flex min-h-8 items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          name="company"
                          value={c.corpCode}
                          defaultChecked={selectedCompanies.has(c.corpCode)}
                          className={checkboxClass}
                        />
                        <span className="min-w-0">
                          {c.corpName}{' '}
                          <span className="text-xs text-slate-600">
                            ({FEED_ROLE_LABELS[c.role]})
                          </span>
                        </span>
                      </label>
                    </li>
                  ))}
                  {orphanCodes.map((code) => (
                    <li key={code}>
                      <label className="flex min-h-8 items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          name="company"
                          value={code}
                          defaultChecked
                          className={checkboxClass}
                        />
                        <span className="tabular-nums">고유번호 {code}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </fieldset>
          </details>

          {/* 카테고리 (복수 선택) */}
          <details
            className="group md:col-span-1 lg:col-span-2"
            open={query.categories.length > 0 || undefined}
          >
            <summary className={groupSummary}>
              <span>
                카테고리
                {query.categories.length > 0 ? ` (${query.categories.length}개 선택)` : ' (전체)'}
              </span>
              <span aria-hidden="true" className="text-slate-500 group-open:rotate-180">
                ▾
              </span>
            </summary>
            <fieldset className="mt-2 rounded-md border border-slate-200 p-3">
              <legend className="sr-only">카테고리 선택</legend>
              <ul className="grid gap-1.5 sm:grid-cols-2">
                {CATEGORY_DEFS.map((def) => (
                  <li key={def.key}>
                    <label className="flex min-h-8 items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        name="category"
                        value={def.key}
                        defaultChecked={selectedCategories.has(def.key)}
                        className={checkboxClass}
                      />
                      <span>
                        {def.label}
                        {def.isAlert ? (
                          <span className="text-xs text-slate-600"> (알림 대상)</span>
                        ) : null}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </fieldset>
          </details>

          {/* 역할 */}
          <div>
            <label htmlFor="feed-filter-role" className={fieldLabel}>
              역할
            </label>
            <select
              id="feed-filter-role"
              name="role"
              defaultValue={query.role ?? ''}
              className={inputClass}
            >
              <option value="">전체</option>
              <option value="our">자사</option>
              <option value="peer">경쟁사</option>
            </select>
          </div>

          {/* 기간 (접수일, KST) */}
          <div>
            <label htmlFor="feed-filter-from" className={fieldLabel}>
              접수일 시작
            </label>
            <input
              id="feed-filter-from"
              type="date"
              name="from"
              defaultValue={query.from ?? ''}
              className={inputClass}
            />
          </div>
          <div>
            <label htmlFor="feed-filter-to" className={fieldLabel}>
              접수일 종료
            </label>
            <input
              id="feed-filter-to"
              type="date"
              name="to"
              defaultValue={query.to ?? ''}
              className={inputClass}
            />
          </div>

          {/* 체크 옵션 */}
          <fieldset className="space-y-1">
            <legend className={fieldLabel}>옵션</legend>
            <label className="flex min-h-8 items-center gap-2 text-sm">
              <input
                type="checkbox"
                name="amend"
                value="1"
                defaultChecked={query.amend}
                className={checkboxClass}
              />
              정정 공시만
            </label>
            <label className="flex min-h-8 items-center gap-2 text-sm">
              <input
                type="checkbox"
                name="alertOnly"
                value="1"
                defaultChecked={query.alertOnly}
                className={checkboxClass}
              />
              알림 공시만
            </label>
            <label className="flex min-h-8 items-center gap-2 text-sm">
              <input
                type="checkbox"
                name="former"
                value="1"
                defaultChecked={query.former}
                className={checkboxClass}
              />
              이전 경쟁사 포함
            </label>
          </fieldset>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button type="submit" className={buttonClassName('primary', 'md')}>
            필터 적용
          </button>
          {hasFilters ? (
            <Link href="/feed" className={buttonClassName('secondary', 'md')}>
              필터 초기화
            </Link>
          ) : null}
        </div>
      </form>
    </section>
  );
}

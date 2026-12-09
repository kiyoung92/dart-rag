// 페이지 이동 (링크 기반, JavaScript 없이 동작). 현재 페이지는 aria-current 와 굵은 테두리로 표시한다.
import Link from 'next/link';

const itemBase =
  'inline-flex min-h-10 min-w-10 items-center justify-center rounded-md border px-3 text-sm font-medium tabular-nums';
const itemIdle = 'border-slate-300 bg-white text-slate-800 hover:bg-slate-100';
const itemCurrent = 'border-brand-700 bg-brand-50 text-brand-800 border-2';
const itemDisabled = 'border-slate-200 bg-slate-50 text-slate-400';

/** 표시할 페이지 번호 목록 (처음·끝 + 현재 주변). null 은 생략 표시 */
export function pageWindow(current: number, last: number, radius = 2): Array<number | null> {
  const pages = new Set<number>([1, last]);
  for (let p = current - radius; p <= current + radius; p++) {
    if (p >= 1 && p <= last) pages.add(p);
  }
  const sorted = [...pages].sort((a, b) => a - b);
  const out: Array<number | null> = [];
  for (const p of sorted) {
    const prev = out.at(-1);
    if (typeof prev === 'number' && p - prev > 1) out.push(null);
    out.push(p);
  }
  return out;
}

export function Pagination({
  page,
  lastPage,
  hrefFor,
  label = '페이지 이동',
}: {
  page: number;
  lastPage: number;
  hrefFor: (page: number) => string;
  label?: string;
}) {
  if (lastPage <= 1 && page <= 1) return null;
  const prev = page > 1 ? Math.min(page - 1, lastPage) : null;
  const next = page < lastPage ? page + 1 : null;

  return (
    <nav aria-label={label} className="mt-6">
      <ul className="flex flex-wrap items-center gap-1.5">
        <li>
          {prev ? (
            <Link href={hrefFor(prev)} className={`${itemBase} ${itemIdle}`} rel="prev">
              이전<span className="sr-only"> 페이지</span>
            </Link>
          ) : (
            <span aria-disabled="true" className={`${itemBase} ${itemDisabled}`}>
              이전<span className="sr-only"> 페이지</span>
            </span>
          )}
        </li>
        {pageWindow(Math.min(page, lastPage), lastPage).map((p, i) =>
          p === null ? (
            <li key={`gap-${i}`} aria-hidden="true" className="px-1 text-slate-500">
              …
            </li>
          ) : (
            <li key={p}>
              {p === page ? (
                <span aria-current="page" className={`${itemBase} ${itemCurrent}`}>
                  <span className="sr-only">현재 </span>
                  {p}
                  <span className="sr-only"> 페이지</span>
                </span>
              ) : (
                <Link
                  href={hrefFor(p)}
                  className={`${itemBase} ${itemIdle}`}
                  aria-label={`${p} 페이지`}
                >
                  {p}
                </Link>
              )}
            </li>
          ),
        )}
        <li>
          {next ? (
            <Link href={hrefFor(next)} className={`${itemBase} ${itemIdle}`} rel="next">
              다음<span className="sr-only"> 페이지</span>
            </Link>
          ) : (
            <span aria-disabled="true" className={`${itemBase} ${itemDisabled}`}>
              다음<span className="sr-only"> 페이지</span>
            </span>
          )}
        </li>
      </ul>
    </nav>
  );
}

// 재무 비교 (P3-M2, P3-7~13/17/21). 공개 화면이며 DB 읽기만 한다 (P3-14).
// - URL 쿼리(a, b, unit, basis, metric)가 상태의 기준이다. 잘못된 값은 리디렉트하지 않고 연 URL 그대로 인라인 안내를 보여 준다 (S10).
// - 입력 오류로 예외를 던지지 않는다 (5xx·notFound·ResultDialog 없음).
// - 표는 서버 컴포넌트로 그린다. 클라이언트 선택기에는 문자열·null 만 넘긴다 (bigint 가 RSC 경계를 넘지 않음).
import type { Metadata } from 'next';
import Link from 'next/link';
import { CompareChart } from '@/components/compare/CompareChart';
import { CompareOptions } from '@/components/compare/CompareOptions';
import { CompareSelector } from '@/components/compare/CompareSelector';
import { CompareTable } from '@/components/compare/CompareTable';
import { PageHeader } from '@/components/PageHeader';
import { Notice } from '@/components/ui/Notice';
import { buildCompareChart } from '@/lib/compare-chart';
import { buildCompareTable, type CompareNotice } from '@/lib/compare-metrics';
import { compareExportHref, parseCompareQuery } from '@/lib/compare-query';
import { fullStatementsHref } from '@/lib/full-statement-query';
import { getSession } from '@/server/auth/session';
import { SOURCE_ATTRIBUTION } from '@/server/contracts';
import { getCompare } from '@/server/queries/compare';

export const metadata: Metadata = { title: '재무 비교' };

type SearchParams = Record<string, string | string[] | undefined>;

/** 슬롯 문제는 선택기 옆에 보여 줄 수 있는 수준만 넘긴다 */
function slotProblem(notices: CompareNotice[], slot: 'a' | 'b') {
  const n = notices.find((x) => x.field === slot);
  if (!n) return { message: null, level: null };
  // 안내(info)는 오류로 올리지 않는다 (예: select_second 는 '두 번째 회사를 선택하세요' 안내)
  const level: 'info' | 'warning' | 'error' =
    n.level === 'info' || n.level === 'warning' ? n.level : 'error';
  return { message: n.message, level };
}

export default async function ComparePage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await searchParams;
  const { query, problems } = parseCompareQuery(sp);
  const data = await getCompare(query);
  const view = buildCompareTable(data, query, problems);
  // 추세 차트는 표와 같은 뷰 모델에서 만든다 (같은 값·같은 기준)
  const chart = view.showTable ? buildCompareChart(view) : null;

  const a = slotProblem(view.notices, 'a');
  const b = slotProblem(view.notices, 'b');
  // 슬롯에 묶이지 않은 안내만 페이지 안내 영역에 보여 준다
  const pageNotices = view.notices.filter((n) => n.field === null);
  const noYears = view.notices.some((n) => n.code === 'no_years');
  const isAdmin = noYears ? (await getSession().catch(() => ({ isAdmin: false }))).isAdmin : false;
  // 전체 재무제표 화면 링크: 선택한 회사(회사 마스터에 있는 회사)가 하나라도 있을 때만 보여 준다 (P3-M3)
  const fullHref =
    view.slots.a || view.slots.b
      ? fullStatementsHref({
          a: view.slots.a?.corpCode ?? null,
          b: view.slots.b?.corpCode ?? null,
          unit: query.unit,
          basis: query.basis,
        })
      : null;

  return (
    <>
      <PageHeader
        title="재무 비교"
        description="두 회사의 사업보고서 주요 재무 지표를 최근 사업연도별로 나란히 비교합니다."
      />

      <CompareSelector
        aCode={view.slots.a?.corpCode ?? query.a}
        aName={view.slots.a?.corpName ?? null}
        bCode={view.slots.b?.corpCode ?? query.b}
        bName={view.slots.b?.corpName ?? null}
        unit={query.unit}
        basis={query.basis}
        metric={query.metric}
        swapHref={view.links.swap}
        clearAHref={view.links.clearA}
        clearBHref={view.links.clearB}
        aProblem={a.message}
        aProblemLevel={a.level}
        bProblem={b.message}
        bProblemLevel={b.level}
      />

      {view.quickPicks.length > 0 ? (
        <nav
          aria-labelledby="compare-quick-heading"
          className="mb-4"
          data-testid="compare-quick-picks"
        >
          <h2 id="compare-quick-heading" className="mb-2 text-sm font-semibold text-slate-700">
            관심 회사에서 빠르게 선택
          </h2>
          <ul className="flex flex-wrap gap-2">
            {view.quickPicks.map((p) => (
              <li key={p.corpCode}>
                {p.href ? (
                  <Link
                    href={p.href}
                    className="inline-flex min-h-9 items-center rounded-full border border-slate-300 bg-white px-3 text-sm text-slate-800 hover:bg-slate-100"
                  >
                    {p.corpName}
                  </Link>
                ) : (
                  <span className="inline-flex min-h-9 items-center gap-1 rounded-full border border-brand-700 bg-brand-50 px-3 text-sm font-medium text-brand-800">
                    {p.corpName}
                    <span className="text-xs">(선택됨)</span>
                  </span>
                )}
              </li>
            ))}
          </ul>
        </nav>
      ) : null}

      {fullHref ? (
        <p className="mb-4">
          <Link
            href={fullHref}
            className="inline-flex min-h-9 items-center rounded-md px-2 text-sm font-medium text-brand-800 underline underline-offset-2 hover:bg-slate-100"
            data-testid="compare-full-statements-link"
          >
            전체 재무제표 보기
          </Link>
        </p>
      ) : null}

      <CompareOptions
        a={query.a}
        b={query.b}
        unit={query.unit}
        basis={query.basis}
        metric={query.metric}
      />

      {pageNotices.length > 0 ? (
        <div className="mb-4 space-y-2" data-testid="compare-notices">
          {pageNotices.map((n) => (
            <div key={n.code} data-testid={`compare-notice-${n.code}`}>
              <Notice level={n.level}>
                <p>{n.message}</p>
                {n.code === 'no_years' && isAdmin ? (
                  <p className="mt-1" data-testid="compare-admin-hint">
                    <Link href="/status" className="font-medium underline underline-offset-2">
                      상태 화면에서 재무 데이터 지금 갱신
                    </Link>
                  </p>
                ) : null}
              </Notice>
            </div>
          ))}
        </div>
      ) : null}

      {view.showTable ? (
        <section aria-labelledby="compare-table-heading" className="mb-6">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <h2 id="compare-table-heading" className="text-lg font-semibold">
              비교 표
            </h2>
            {/* CSV 는 단위 선택과 무관하게 정확한 금액을 담는다 (P3-M4 D10). API 경로라 Link 가 아닌 a 를 쓴다 */}
            <a
              href={compareExportHref(query)}
              download
              className="inline-flex min-h-9 items-center rounded-md px-2 text-sm font-medium text-brand-800 underline underline-offset-2 hover:bg-slate-100"
              data-testid="compare-export-link"
            >
              CSV 내려받기 (정확한 금액)
            </a>
          </div>
          <CompareTable view={view} />
          {view.footnotes.length > 0 ? (
            <ul className="mt-3 space-y-1 text-xs text-slate-700" data-testid="compare-footnotes">
              {view.footnotes.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      {chart ? (
        <CompareChart chart={chart} a={query.a} b={query.b} unit={query.unit} basis={query.basis} />
      ) : null}

      <section aria-labelledby="compare-formula-heading" className="mb-6">
        <h2 id="compare-formula-heading" className="mb-2 text-lg font-semibold">
          지표 산식
        </h2>
        <dl
          className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]"
          data-testid="compare-formulas"
        >
          {view.formulas.map((f) => (
            <div key={f.label} className="contents">
              <dt className="font-medium text-slate-900">{f.label}</dt>
              <dd className="text-slate-700">{f.formula}</dd>
            </div>
          ))}
        </dl>
      </section>

      <p className="mt-8 border-t border-slate-200 pt-3 text-xs text-slate-600">
        {SOURCE_ATTRIBUTION}
      </p>
    </>
  );
}

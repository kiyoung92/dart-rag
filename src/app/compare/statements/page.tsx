// 전체 재무제표 비교 (P3-M3, P3-15/16/17/21). 공개 화면이며 DB 읽기만 한다 (P3-14).
// - URL 쿼리(a, b, year, sj, unit, basis)가 상태의 기준이다. 잘못된 값은 리디렉트하지 않고 상태 200 그대로
//   인라인 안내를 보여 준다 (ADR-096). 입력 오류로 예외를 던지지 않는다.
// - 회사 A·B 선택기와 표시 옵션 폼은 /compare 와 같은 컴포넌트를 쓴다 (#108). 회사를 바꾸거나 지워도 탭·단위·기준과
//   URL 이 명시한 연도는 유지된다 (뷰 모델 selection·links). 슬롯 문제는 /compare 처럼 선택기 아래에 인라인으로 보여 준다.
// - 탭(재무상태표/손익계산서(포괄손익 포함)/현금흐름표)과 사업연도는 링크라서 JavaScript 없이 동작한다.
// - 관리자 버튼은 서버 세션이 관리자일 때만 렌더링한다. 방문자 HTML/RSC 에는 관리자 컨트롤·경로·오류 분류가 없다 (ADR-047).
// - 표는 서버 컴포넌트로 그린다. 클라이언트 컴포넌트(버튼·폴러)에는 스칼라 값만 넘긴다.
import type { Metadata } from 'next';
import Link from 'next/link';
import { CompareOptions } from '@/components/compare/CompareOptions';
import { CompareSelector } from '@/components/compare/CompareSelector';
import { FullStatementFetchButton } from '@/components/compare/FullStatementFetchButton';
import { FullStatementPoller } from '@/components/compare/FullStatementPoller';
import { FullStatementTable } from '@/components/compare/FullStatementTable';
import { PageHeader } from '@/components/PageHeader';
import { Badge } from '@/components/ui/Badge';
import { Notice } from '@/components/ui/Notice';
import { selectorSlotProblem } from '@/lib/compare-metrics';
import { parseFullStatementQuery } from '@/lib/full-statement-query';
import {
  buildFullStatementView,
  type FullStatementColumnView,
  type FullStatementView,
} from '@/lib/full-statement-view';
import { getSession } from '@/server/auth/session';
import { getFullStatements } from '@/server/queries/full-statements';

export const metadata: Metadata = { title: '전체 재무제표 비교' };

type SearchParams = Record<string, string | string[] | undefined>;

const linkClass =
  'inline-flex min-h-9 items-center rounded-md px-2 text-sm font-medium text-brand-800 underline underline-offset-2 hover:bg-slate-100';

const STATE_TONES = {
  ok: 'success',
  none: 'neutral',
  no_data: 'neutral',
  failed: 'danger',
  other_basis_only: 'warning',
} as const;

const STATE_BADGES: Record<FullStatementColumnView['state'], string> = {
  ok: '불러옴',
  none: '아직 없음',
  no_data: 'DART 자료 없음',
  failed: '실패',
  other_basis_only: '다른 기준만 있음',
};

/** 회사별 조회 상태 카드 (대기·없음·자료 없음·실패 안내, 관리자 버튼) */
function CompanyStatus({ column, isAdmin }: { column: FullStatementColumnView; isAdmin: boolean }) {
  const headingId = `full-company-heading-${column.slot}`;
  return (
    <li
      className="min-w-0 rounded-lg border border-slate-200 bg-white p-4"
      data-testid={`full-company-${column.slot}`}
    >
      <h3
        id={headingId}
        tabIndex={-1}
        className="text-base font-semibold break-words text-slate-900"
      >
        {column.corpName}
      </h3>
      <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-600">
        {column.yearLabel ? <span>{column.yearLabel}</span> : null}
        <Badge tone={STATE_TONES[column.state]}>{STATE_BADGES[column.state]}</Badge>
        {column.basisLabel ? <Badge tone="neutral">{column.basisLabel}</Badge> : null}
        {column.isWatched ? <Badge tone="brand">관심 회사</Badge> : null}
      </p>
      {column.stateMessage ? (
        <p
          className="mt-2 text-sm text-slate-800"
          data-testid={`full-company-state-${column.slot}`}
        >
          {column.stateMessage}
        </p>
      ) : null}
      {column.pendingLabel && column.stateMessage !== column.pendingLabel ? (
        <p
          className="mt-2 text-sm font-medium text-sky-900"
          data-testid={`full-pending-${column.slot}`}
        >
          {column.pendingLabel}
        </p>
      ) : null}
      {column.hint ? (
        <p className="mt-1 text-xs text-slate-600" data-testid={`full-company-hint-${column.slot}`}>
          {column.hint}
        </p>
      ) : null}
      {column.fetchedAtLabel ? (
        <p className="mt-1 text-xs text-slate-600">{column.fetchedAtLabel}</p>
      ) : null}
      {isAdmin && column.adminErrorLabel ? (
        <p
          className="mt-1 text-xs font-medium text-red-800"
          data-testid={`full-admin-error-${column.slot}`}
        >
          최근 조회 오류: {column.adminErrorLabel}
        </p>
      ) : null}
      {isAdmin ? (
        <div className="mt-3">
          <FullStatementFetchButton
            corpCode={column.corpCode}
            corpName={column.corpName}
            pending={column.pending}
            fallbackFocusId={headingId}
            testId={`full-fetch-${column.slot}`}
          />
        </div>
      ) : null}
    </li>
  );
}

function Navigation({ view }: { view: FullStatementView }) {
  return (
    <div className="mb-4 space-y-3">
      <nav aria-label="재무제표 종류" data-testid="full-tabs">
        <ul className="flex flex-wrap gap-2 border-b border-slate-200 pb-2">
          {view.tabs.map((t) => (
            <li key={t.sj}>
              <Link
                href={t.href}
                aria-current={t.current ? 'page' : undefined}
                className={`inline-flex min-h-9 items-center rounded-md px-3 text-sm font-medium ${
                  t.current
                    ? 'bg-brand-700 text-white'
                    : 'border border-slate-300 bg-white text-slate-800 hover:bg-slate-100'
                }`}
              >
                {t.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      {view.years.length > 0 ? (
        <nav aria-label="사업연도" data-testid="full-years">
          <ul className="flex flex-wrap gap-2">
            {view.years.map((y) => (
              <li key={y.year}>
                <Link
                  href={y.href}
                  aria-current={y.current ? 'page' : undefined}
                  className={`inline-flex min-h-9 items-center rounded-full px-3 text-sm tabular-nums ${
                    y.current
                      ? 'border border-brand-700 bg-brand-50 font-semibold text-brand-800'
                      : 'border border-slate-300 bg-white text-slate-800 hover:bg-slate-100'
                  }`}
                >
                  {y.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      ) : null}
    </div>
  );
}

export default async function FullStatementsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const sp = await searchParams;
  const { query, problems } = parseFullStatementQuery(sp);
  // 관리자 여부는 서버 세션으로만 판단한다 (세션 오류는 방문자로 본다)
  const session = await getSession().catch(() => ({ isAdmin: false }));
  const isAdmin = session.isAdmin;
  const data = await getFullStatements(query, { includeAdminDetails: isAdmin });
  const view = buildFullStatementView(data, query, problems);

  // 슬롯에 묶인 안내(형식 오류·같은 회사·없는 회사·두 번째 회사 선택)는 선택기 아래에 인라인으로 보여 준다
  const a = selectorSlotProblem(view.notices, 'a');
  const b = selectorSlotProblem(view.notices, 'b');
  // 슬롯에 묶이지 않은 안내만 페이지 안내 영역에 보여 준다
  const pageNotices = view.notices.filter((n) => n.field === null);

  return (
    <>
      <PageHeader
        title="전체 재무제표 비교"
        description="두 회사의 사업보고서 전체 재무제표를 표준 계정 기준으로 나란히 보여 줍니다. 차이·비율은 계산하지 않습니다."
      />

      <p className="mb-4">
        <Link href={view.compareHref} className={linkClass} data-testid="full-compare-link">
          <span aria-hidden="true">←</span> 재무 비교로 돌아가기
        </Link>
      </p>

      <CompareSelector
        aCode={view.slots.a?.corpCode ?? view.query.a}
        aName={view.slots.a?.corpName ?? null}
        bCode={view.slots.b?.corpCode ?? view.query.b}
        bName={view.slots.b?.corpName ?? null}
        target={view.selection}
        swapHref={view.links.swap}
        clearAHref={view.links.clearA}
        clearBHref={view.links.clearB}
        aProblem={a.message}
        aProblemLevel={a.level}
        bProblem={b.message}
        bProblemLevel={b.level}
      />

      {/* 옵션 폼은 표시 연도·탭을 함께 제출한다 (단위·기준을 바꿔도 보고 있던 연도 유지).
          표가 없어 연도가 화면에 보이지 않으면 연도를 보내지 않는다 — 보지 않은 연도를 고정하지 않고
          회사를 고르면 새 회사 쌍 기준으로 다시 정해지게 한다 (D1-a, ADR-106) */}
      <CompareOptions
        a={view.query.a}
        b={view.query.b}
        unit={view.query.unit}
        basis={view.query.basis}
        target={{
          kind: 'statements',
          year: view.columns.length > 0 ? view.query.year : null,
          sj: view.query.sj,
        }}
      />

      {pageNotices.length > 0 ? (
        <div className="mb-4 space-y-2" data-testid="full-notices">
          {pageNotices.map((n) => (
            <div key={n.code} data-testid={`full-notice-${n.code}`}>
              <Notice level={n.level}>
                <p>{n.message}</p>
              </Notice>
            </div>
          ))}
        </div>
      ) : null}

      {view.columns.length > 0 ? (
        <>
          <section aria-labelledby="full-companies-heading" className="mb-4">
            <h2 id="full-companies-heading" className="mb-3 text-lg font-semibold">
              회사별 조회 상태
            </h2>
            <ul className="grid gap-3 md:grid-cols-2" data-testid="full-companies">
              {view.columns.map((col) => (
                <CompanyStatus key={col.key} column={col} isAdmin={isAdmin} />
              ))}
            </ul>
          </section>

          <Navigation view={view} />

          {view.showTable ? (
            <section aria-labelledby="full-table-heading" className="mb-6">
              <h2 id="full-table-heading" className="mb-3 text-lg font-semibold">
                {view.tabs.find((t) => t.current)?.label ?? '재무제표'}
              </h2>
              <FullStatementTable view={view} />
            </section>
          ) : (
            <div className="mb-6" data-testid="full-no-table">
              <Notice level="info">
                <p>
                  {view.year !== null ? `${view.year}년 사업연도에 ` : ''}표시할 전체 재무제표가
                  없습니다. 회사별 조회 상태를 확인하세요.
                </p>
              </Notice>
            </div>
          )}
        </>
      ) : null}

      <FullStatementPoller pending={view.pending} />

      <p
        className="mt-8 border-t border-slate-200 pt-3 text-xs text-slate-600"
        data-testid="full-source-note"
      >
        {view.sourceNote}
      </p>
    </>
  );
}

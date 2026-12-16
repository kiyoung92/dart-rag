// 지분 현황 목록 /ownership (P4-M2 P4-11/18/25). 공개 화면이며 DB 읽기만 한다 (P4-10).
// - 관심 회사(관심 목록 순서)와 데이터가 남아 있는 이전 관심 회사를 각각 표로 보여 준다.
// - 최대주주 그룹 지분율은 보고된 합계(계) 행만 쓴다. 대량보유 보고 비율과 섞지 않는다 (P4-15).
// - 관리자 여부는 서버 세션으로만 판단하며, 관리자에게는 데이터 없는 회사 행에 갱신 안내 문구만 더한다.
//   이 화면에는 관리자 컨트롤이 없다 (방문자 HTML/RSC 에 관리자 경로·오류 분류 없음, ADR-047).
// - 클라이언트 컴포넌트(폴러)에는 불리언만 넘긴다.
import type { Metadata } from 'next';
import { PageHeader } from '@/components/PageHeader';
import { OwnershipOverviewTable } from '@/components/ownership/OwnershipOverviewTable';
import { OwnershipPoller } from '@/components/ownership/OwnershipPoller';
import { Notice } from '@/components/ui/Notice';
import { buildOwnershipOverviewView, OWNERSHIP_COPY } from '@/lib/ownership-view';
import { getSession } from '@/server/auth/session';
import { SOURCE_ATTRIBUTION } from '@/server/contracts';
import { getOwnershipOverview } from '@/server/queries/ownership';

export const metadata: Metadata = { title: OWNERSHIP_COPY.overviewTitle };

export default async function OwnershipPage() {
  // 관리자 여부는 서버 세션으로만 판단한다 (세션 오류는 방문자로 본다)
  const session = await getSession().catch(() => ({ isAdmin: false }));
  const data = await getOwnershipOverview();
  const view = buildOwnershipOverviewView(data, { isAdmin: session.isAdmin });

  return (
    <>
      <PageHeader
        title={OWNERSHIP_COPY.overviewTitle}
        description={OWNERSHIP_COPY.overviewDescription}
      />

      {view.emptyNotice ? (
        <div className="mb-6" data-testid="ownership-empty">
          <Notice level="info">
            <p>{view.emptyNotice}</p>
          </Notice>
        </div>
      ) : null}

      {view.active.length > 0 ? (
        <section aria-labelledby="ownership-active-heading" className="mb-8">
          <h2 id="ownership-active-heading" className="mb-3 text-lg font-semibold">
            {OWNERSHIP_COPY.overviewTableCaption}
          </h2>
          <OwnershipOverviewTable
            rows={view.active}
            caption={OWNERSHIP_COPY.overviewTableCaption}
            regionLabel={OWNERSHIP_COPY.overviewTableRegionLabel}
            testId="ownership-overview"
          />
        </section>
      ) : null}

      {view.former.length > 0 ? (
        <section aria-labelledby="ownership-former-heading" className="mb-8">
          <h2 id="ownership-former-heading" className="mb-3 text-lg font-semibold">
            {OWNERSHIP_COPY.formerTableCaption}
          </h2>
          <OwnershipOverviewTable
            rows={view.former}
            caption={OWNERSHIP_COPY.formerTableCaption}
            regionLabel={OWNERSHIP_COPY.formerTableRegionLabel}
            testId="ownership-former"
          />
        </section>
      ) : null}

      <OwnershipPoller pending={view.anyPending} />

      <p className="mt-6 text-xs text-slate-700" data-testid="ownership-basis-note">
        {view.rateBasisNote}
      </p>
      <p
        className="mt-8 border-t border-slate-200 pt-3 text-xs text-slate-600"
        data-testid="ownership-source-note"
      >
        {SOURCE_ATTRIBUTION}
      </p>
    </>
  );
}

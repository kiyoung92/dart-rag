// 회사별 지분 현황 /ownership/{corpCode} (P4-M2 P4-12/13/14/15/16/25, S9~S11). 공개 화면이며 DB 읽기만 한다 (P4-10).
// - 잘못된 회사 코드·없는 회사·데이터 없는 비관심 회사는 상태 200 그대로 인라인 안내와 목록 링크를 보여 준다
//   (ADR-096 방식, 5xx·notFound·ResultDialog 없음). 입력 오류로 예외를 던지지 않는다.
// - 세 구획(최대주주 현황·5% 대량보유 보고·주식 수 이력)은 보고된 값을 그대로 보인다. 두 지분율은 라벨을 나눈다 (P4-15).
// - "지금 갱신" 버튼은 서버 세션이 관리자이고 활성 관심 회사일 때만 렌더링한다 (방문자 HTML/RSC 에 없음, ADR-047).
// - 클라이언트 컴포넌트(버튼·폴러)에는 스칼라 값만 넘긴다.
// - 내보낼 행이 있을 때만 머리말에 CSV 내려받기 링크를 둔다 (P4-M3 P4-27, S13). 같은 출처 GET 링크이고 JS 가 없다.
//   조건은 내보내기 라우트의 404 판정과 같다 (ownershipCsvRecords(dto, opts).length > 0) — 죽은 링크를 만들지 않는다.
import type { Metadata } from 'next';
import Link from 'next/link';
import { FormerBadge } from '@/components/FormerBadge';
import { PageHeader } from '@/components/PageHeader';
import { LargeHoldingSection } from '@/components/ownership/LargeHoldingSection';
import { MajorHolderSection } from '@/components/ownership/MajorHolderSection';
import { OwnershipPoller } from '@/components/ownership/OwnershipPoller';
import { OwnershipRefreshButton } from '@/components/ownership/OwnershipRefreshButton';
import { ShareTotalSection } from '@/components/ownership/ShareTotalSection';
import { Notice } from '@/components/ui/Notice';
import { ownershipExportHref } from '@/lib/ownership';
import { ownershipCsvRecords } from '@/lib/ownership-csv';
import { buildOwnershipDetailView, OWNERSHIP_COPY } from '@/lib/ownership-view';
import { getSession } from '@/server/auth/session';
import { SOURCE_ATTRIBUTION } from '@/server/contracts';
import { getOwnershipDetail } from '@/server/queries/ownership';

export const metadata: Metadata = { title: OWNERSHIP_COPY.detailTitle };

type Params = Promise<{ corpCode: string }>;

const backLinkClass =
  'inline-flex min-h-9 items-center rounded-md px-2 text-sm font-medium text-brand-800 underline underline-offset-2 hover:bg-slate-100';

const HEADING_ID = 'ownership-corp-heading';

/**
 * 내보내기 라우트가 200 을 돌려줄지 (내보낼 데이터 줄이 하나 이상인지).
 * 줄 수는 viewerUrl 과 무관하므로(출처 열의 글자만 바꾼다) 환경 값을 읽지 않는 빈 URL 함수를 넘긴다
 */
function hasOwnershipCsvRecords(data: Awaited<ReturnType<typeof getOwnershipDetail>>): boolean {
  if (data.kind !== 'found') return false;
  return ownershipCsvRecords(data, { viewerUrl: () => '' }).length > 0;
}

/** CSV 내려받기 링크 (데이터가 있을 때만). 보이는 글자가 이름이고 sr 문구로 회사를 덧붙인다 */
function CsvDownloadLink({ corpCode, corpName }: { corpCode: string; corpName: string }) {
  const href = ownershipExportHref(corpCode);
  if (href === null) return null;
  return (
    <p className="mt-3">
      <a href={href} download className={backLinkClass} data-testid="ownership-csv-link">
        CSV 내려받기<span className="sr-only">: {corpName} 지분 현황 (정확한 값)</span>
      </a>
    </p>
  );
}

function BackLink() {
  return (
    <p className="mb-4">
      <Link href="/ownership" className={backLinkClass} data-testid="ownership-back-link">
        {OWNERSHIP_COPY.backLink}
      </Link>
    </p>
  );
}

function SourceNote() {
  return (
    <p
      className="mt-8 border-t border-slate-200 pt-3 text-xs text-slate-600"
      data-testid="ownership-source-note"
    >
      {SOURCE_ATTRIBUTION}
    </p>
  );
}

export default async function OwnershipDetailPage({ params }: { params: Params }) {
  const { corpCode } = await params;
  // 관리자 여부는 서버 세션으로만 판단한다 (세션 오류는 방문자로 본다)
  const session = await getSession().catch(() => ({ isAdmin: false }));
  const data = await getOwnershipDetail(corpCode);
  const view = buildOwnershipDetailView(data, { isAdmin: session.isAdmin });

  if (view.kind !== 'ok') {
    return (
      <>
        <PageHeader
          title={view.kind === 'not_watched_no_data' ? view.corpName : OWNERSHIP_COPY.detailTitle}
        />
        <div className="mb-4" data-testid="ownership-detail-notice" data-kind={view.kind}>
          <Notice level="info">
            <p>{view.message}</p>
          </Notice>
        </div>
        <BackLink />
        <SourceNote />
      </>
    );
  }

  const { header } = view;
  const showCsvLink = hasOwnershipCsvRecords(data);
  return (
    <>
      <BackLink />

      <div className="mb-6" data-testid="ownership-header">
        <h1
          id={HEADING_ID}
          tabIndex={-1}
          className="text-2xl font-bold tracking-tight break-words text-slate-900"
        >
          {header.corpName}
        </h1>
        <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-slate-600">
          <span>{OWNERSHIP_COPY.detailTitle}</span>
          {header.stockCode ? (
            <span className="tabular-nums">종목코드 {header.stockCode}</span>
          ) : null}
          {header.isFormer ? <FormerBadge /> : null}
        </p>
        {header.lastUpdatedLabel ? (
          <p className="mt-1 text-xs text-slate-600" data-testid="ownership-last-updated">
            {header.lastUpdatedLabel}
          </p>
        ) : null}
        {header.pendingLabel ? (
          <p className="mt-2 text-sm font-medium text-sky-900" data-testid="ownership-pending">
            {header.pendingLabel}
          </p>
        ) : null}
        {header.formerNote ? (
          <p className="mt-2 text-sm text-slate-700" data-testid="ownership-former-note">
            {header.formerNote}
          </p>
        ) : null}
        {showCsvLink ? (
          <CsvDownloadLink corpCode={header.corpCode} corpName={header.corpName} />
        ) : null}
        {header.showRefreshButton ? (
          <div className="mt-3">
            <OwnershipRefreshButton
              corpCode={header.corpCode}
              corpName={header.corpName}
              pending={header.pending}
              fallbackFocusId={HEADING_ID}
            />
          </div>
        ) : null}
      </div>

      {header.noDataNotice ? (
        <div className="mb-6" data-testid="ownership-no-data">
          <Notice level="info">
            <p>{header.noDataNotice}</p>
          </Notice>
        </div>
      ) : (
        <>
          <MajorHolderSection section={view.major} />
          <LargeHoldingSection section={view.large} />
          <ShareTotalSection section={view.shares} />
        </>
      )}

      <OwnershipPoller pending={header.pending} />

      <p className="mt-6 text-xs text-slate-700" data-testid="ownership-basis-note">
        {view.rateBasisNote}
      </p>
      <SourceNote />
    </>
  );
}

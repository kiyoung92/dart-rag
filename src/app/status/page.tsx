// 상태 화면: 호출 수·중단 상태·마스터 동기화·문서·요약·사업보고서 처리 현황·시장 구분 갱신·Slack 전송·회사별 수집 상태.
// - 세션을 읽어 관리자면 진단 정보를 포함한 상태를, 그 밖(세션 조회 실패 포함)에는 방문자용 상태를 받는다.
//   방문자용 데이터는 서버(getStatus)에서 이미 비워져 있다 (M6, ADR-047). 화면에서 숨기는 것에 의존하지 않는다.
// - 관리자에게는 OpenDART 응답 메시지(dartMessage, 텍스트로만 표시)와 "관리 작업" 섹션(지금 폴링·중단 해제)을 보여 준다.
// - 관리자에게는 "관리 작업" 섹션 안에 사업보고서 색인 실패 목록과 재색인 버튼도 보여 준다 (P2-M2 PD-18).
//   방문자에게는 서버가 reportIndexFailures 를 null 로 주며, 이 목록을 렌더링하지 않는다.
// - 클라이언트 컴포넌트에는 스칼라 값만 넘긴다 (RSC 페이로드에 DTO 전체를 싣지 않는다).
// - LLM 호출 수는 용도별로 나눠 보여 준다: "오늘 요약 LLM 호출"(filing_summary)과 "오늘 Q&A 호출"(qa_answer)
//   (P2-M4 PD-42, P2-24, ADR-066). 둘 다 방문자·관리자에게 같은 공개 집계다.
// - "재무 데이터 적재 (주요계정)" 섹션(P3-M1): 사업연도별 집계·상태는 공개, 배치 실패 목록은 관리자 전용이다.
//   방문자에게는 failures 를 아예 넘기지 않는다 (서버도 null 로 준다).
// - "지분 데이터 적재" 섹션(P4-M1 P4-19): 출처별 집계·작업 수·마지막 실행(보류 사유)은 공개, 항목별 실패(오류 코드·상태 코드)는
//   관리자 전용이다 (ADR-047). 방문자에게는 failures 를 넘기지 않는다 (서버는 null 을 주고 쿼리도 실행하지 않는다).
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import {
  ADMIN_DETAILS_HIDDEN_NOTICE,
  LLM_PROVIDER_LABELS,
  OWNERSHIP_SOURCE_LABELS,
} from '@/server/contracts';
import { getSession } from '@/server/auth/session';
import { getStatus } from '@/server/queries/status';
import { formatBytes } from '@/lib/format-bytes';
import { formatKstDateTime, toIsoAttribute } from '@/lib/kst-format';
import { AdminStatusActions } from '@/components/AdminStatusActions';
import { FinBulkStatus, type FinBulkPeriodView } from '@/components/FinBulkStatus';
import {
  OwnershipStatus,
  type OwnershipFailureView,
  type OwnershipSourceView,
} from '@/components/OwnershipStatus';
import { MarketSyncInfo } from '@/components/MarketSyncInfo';
import { PageHeader } from '@/components/PageHeader';
import { PipelineStatus } from '@/components/PipelineStatus';
import { ReportIndexFailures } from '@/components/ReportIndexFailures';
import { SlackDeliveryStatus } from '@/components/SlackDeliveryStatus';
import { StatusTable } from '@/components/StatusTable';
import { Badge } from '@/components/ui/Badge';
import { Notice } from '@/components/ui/Notice';

export const metadata: Metadata = { title: '상태' };

const numberFormat = new Intl.NumberFormat('ko-KR');

function StatCard({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4">
      <dt className="text-xs font-medium text-slate-600">{label}</dt>
      <dd className="mt-1 text-lg font-semibold text-slate-900 tabular-nums">{children}</dd>
    </div>
  );
}

export default async function StatusPage() {
  const session = await getSession().catch(() => ({ isAdmin: false }));
  const isAdmin = session.isAdmin;
  const status = await getStatus({ includeAdminDetails: isAdmin });
  const halt = status.halt;
  const showDiagnostics = isAdmin && status.adminDetails;
  // 색인 실패 목록: 화면에 필요한 필드만 클라이언트 컴포넌트로 넘긴다 (접수번호·오류 코드 제외)
  const reportIndexFailures =
    isAdmin && status.reportIndexFailures
      ? status.reportIndexFailures.map((f) => ({
          reportId: f.reportId,
          corpName: f.corpName,
          fiscalPeriod: f.fiscalPeriod,
          errorLabel: f.errorLabel,
          failedAt: f.failedAt,
          retryable: f.retryable,
        }))
      : null;
  // 재무 적재 현황: 필요한 필드만 넘기고, 실패 진단은 관리자 화면일 때만 싣는다
  const finPeriods: FinBulkPeriodView[] = status.finBulk.periods.map((p) => ({
    bsnsYear: p.bsnsYear,
    reprtCode: p.reprtCode,
    status: p.status,
    stopReason: p.stopReason,
    corpCount: p.corpCount,
    lastCompletedAt: p.lastCompletedAt,
    batchesFailed: p.batchesFailed,
    failures:
      showDiagnostics && p.failures
        ? p.failures.map((f) => ({
            firstCorpCode: f.firstCorpCode,
            lastCorpCode: f.lastCorpCode,
            size: f.size,
            errorClass: f.errorClass,
            dartStatus: f.dartStatus,
            errorLabel: f.errorLabel,
            failedAt: f.failedAt,
          }))
        : null,
  }));
  // 지분 적재 현황: 공개 집계는 필요한 필드만, 항목 실패는 관리자 화면일 때만 싣는다
  const ownershipSources: OwnershipSourceView[] = status.ownership.sources.map((s) => ({
    source: s.source,
    label: s.label,
    corpsWithData: s.corpsWithData,
    lastSuccessAt: s.lastSuccessAt,
    failedItems: s.failedItems,
  }));
  const ownershipFailures: OwnershipFailureView[] | null =
    showDiagnostics && status.ownership.failures
      ? status.ownership.failures.map((f) => ({
          corpCode: f.corpCode,
          corpName: f.corpName,
          sourceLabel: OWNERSHIP_SOURCE_LABELS[f.source],
          bsnsYear: f.bsnsYear,
          errorClass: f.errorClass,
          dartStatus: f.dartStatus,
          errorLabel: f.errorLabel,
          consecutiveFailures: f.consecutiveFailures,
          attemptedAt: f.attemptedAt,
        }))
      : null;

  return (
    <>
      <PageHeader
        title="상태"
        description="OpenDART 호출량, 공시 수집, 원문·요약 처리 상태를 확인합니다."
      />

      {!showDiagnostics ? (
        <p className="mb-6 text-sm text-slate-600" data-testid="admin-details-hidden">
          {ADMIN_DETAILS_HIDDEN_NOTICE}
        </p>
      ) : null}

      {halt ? (
        <Notice level={halt.reason === 'config_error' ? 'error' : 'warning'} className="mb-6">
          <p>{halt.message}</p>
          {halt.until ? (
            <p className="text-xs">
              재개 예정:{' '}
              <time dateTime={toIsoAttribute(halt.until)}>{formatKstDateTime(halt.until)}</time>{' '}
              (KST)
            </p>
          ) : null}
          {halt.dartStatus ? <p className="text-xs">OpenDART 상태 코드 {halt.dartStatus}</p> : null}
          {showDiagnostics && halt.dartMessage ? (
            <p className="text-xs break-words" data-testid="halt-dart-message">
              OpenDART 응답 메시지: {halt.dartMessage}
            </p>
          ) : null}
        </Notice>
      ) : null}

      {isAdmin ? (
        <section
          aria-labelledby="admin-actions-heading"
          className="mb-8"
          data-testid="admin-actions"
        >
          <h2 id="admin-actions-heading" tabIndex={-1} className="mb-3 text-lg font-semibold">
            관리 작업
          </h2>
          <div className="rounded-lg border border-slate-200 bg-white p-4">
            <AdminStatusActions
              haltReason={halt?.reason ?? null}
              fallbackFocusId="admin-actions-heading"
            />
          </div>
          {reportIndexFailures ? (
            <div className="mt-4 rounded-lg border border-slate-200 bg-white p-4">
              <ReportIndexFailures
                failures={reportIndexFailures}
                headingId="report-index-failures-heading"
              />
            </div>
          ) : null}
        </section>
      ) : null}

      <section aria-labelledby="summary-heading" className="mb-8">
        <h2 id="summary-heading" className="mb-3 text-lg font-semibold">
          요약
        </h2>
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <StatCard label="오늘 OpenDART 호출 (KST)">
            {numberFormat.format(status.dartCallsToday)} / {numberFormat.format(status.softCap)}
            {status.softCapReached ? (
              <Badge tone="warning" className="ml-2 align-middle">
                소프트 상한 도달
              </Badge>
            ) : null}
          </StatCard>
          <StatCard label="수집 상태">
            {halt ? (
              <Badge tone={halt.reason === 'config_error' ? 'danger' : 'warning'}>수집 중단</Badge>
            ) : (
              <Badge tone="success">정상</Badge>
            )}
          </StatCard>
          <StatCard label="회사 마스터">
            {numberFormat.format(status.masterRowCount)}개 회사
            <span className="block text-xs font-normal text-slate-600">
              마지막 동기화:{' '}
              {status.masterLastSyncAt ? (
                <time dateTime={toIsoAttribute(status.masterLastSyncAt)}>
                  {formatKstDateTime(status.masterLastSyncAt)} (KST)
                </time>
              ) : (
                '없음'
              )}
            </span>
          </StatCard>
          <StatCard label="보관 중인 원문 ZIP">
            <span data-testid="zip-stored-bytes">
              {formatBytes(status.pipeline.zipStoredBytes)}
            </span>
            <span className="block text-xs font-normal text-slate-600">
              {numberFormat.format(status.pipeline.zipStoredCount)}개 파일
            </span>
          </StatCard>
          <StatCard label="오늘 요약 LLM 호출">
            {numberFormat.format(status.llmCallsToday)} / {numberFormat.format(status.llmDailyCap)}
            <span className="block text-xs font-normal text-slate-600">
              제공자: {LLM_PROVIDER_LABELS[status.llmProvider]}
              {status.llmProviderSource === 'env' ? ' (.env)' : ''}
            </span>
          </StatCard>
          <StatCard label="오늘 Q&A 호출">
            {numberFormat.format(status.qaCallsToday)} / {numberFormat.format(status.qaDailyCap)}
            <span className="block text-xs font-normal text-slate-600">사업보고서 Q&A (KST)</span>
          </StatCard>
        </dl>
      </section>

      <section aria-labelledby="pipeline-heading" className="mb-8">
        <h2 id="pipeline-heading" className="mb-3 text-lg font-semibold">
          문서·요약·사업보고서
        </h2>
        <PipelineStatus pipeline={status.pipeline} />
      </section>

      <section aria-labelledby="market-heading" className="mb-8">
        <h2 id="market-heading" className="mb-3 text-lg font-semibold">
          시장 구분 갱신
        </h2>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <MarketSyncInfo
            lastSyncAt={status.marketLastSyncAt}
            unknownListedCount={status.marketUnknownListedCount}
            lastRun={status.marketSync}
          />
        </div>
      </section>

      <section aria-labelledby="fin-heading" className="mb-8" data-testid="fin-bulk-status">
        <h2 id="fin-heading" className="mb-3 text-lg font-semibold">
          재무 데이터 적재 (주요계정)
        </h2>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <FinBulkStatus
            job={status.finBulk.job}
            periods={finPeriods}
            showFailures={showDiagnostics}
          />
        </div>
      </section>

      <section aria-labelledby="ownership-heading" className="mb-8" data-testid="ownership-status">
        <h2 id="ownership-heading" className="mb-3 text-lg font-semibold">
          지분 데이터 적재
        </h2>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <OwnershipStatus
            job={{ queued: status.ownership.job.queued, running: status.ownership.job.running }}
            run={
              status.ownership.run
                ? {
                    outcome: status.ownership.run.outcome,
                    stopReason: status.ownership.run.stopReason,
                    at: status.ownership.run.at,
                    deferredSince: status.ownership.run.deferredSince,
                  }
                : null
            }
            sources={ownershipSources}
            failures={ownershipFailures}
            showFailures={showDiagnostics}
          />
        </div>
      </section>

      <section aria-labelledby="slack-heading" className="mb-8">
        <h2 id="slack-heading" className="mb-3 text-lg font-semibold">
          Slack 전송
        </h2>
        <SlackDeliveryStatus slack={status.slack} adminDetails={showDiagnostics} />
      </section>

      <section aria-labelledby="companies-heading">
        <h2 id="companies-heading" className="mb-3 text-lg font-semibold">
          회사별 수집 상태
        </h2>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <StatusTable companies={status.companies} showErrors={showDiagnostics} />
        </div>
      </section>
    </>
  );
}

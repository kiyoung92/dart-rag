// 상태 화면 (최소 구현: 호출 수·중단 상태·마스터 동기화·시장 구분 갱신·Slack 전송·회사별 수집 상태). 전체 구현은 M6.
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { LLM_PROVIDER_LABELS } from '@/server/contracts';
import { getStatus } from '@/server/queries/status';
import { formatKstDateTime, toIsoAttribute } from '@/lib/kst-format';
import { MarketSyncInfo } from '@/components/MarketSyncInfo';
import { PageHeader } from '@/components/PageHeader';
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
  const status = await getStatus();
  const halt = status.halt;

  return (
    <>
      <PageHeader
        title="상태"
        description="OpenDART 호출량과 수집 상태를 확인합니다. 자세한 운영 지표는 이후 마일스톤(M6)에서 추가됩니다."
      />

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
        </Notice>
      ) : null}

      <section aria-labelledby="summary-heading" className="mb-8">
        <h2 id="summary-heading" className="mb-3 text-lg font-semibold">
          요약
        </h2>
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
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
          <StatCard label="오늘 LLM 호출">
            {numberFormat.format(status.llmCallsToday)} / {numberFormat.format(status.llmDailyCap)}
            <span className="block text-xs font-normal text-slate-600">
              제공자: {LLM_PROVIDER_LABELS[status.llmProvider]}
              {status.llmProviderSource === 'env' ? ' (.env)' : ''}
            </span>
          </StatCard>
        </dl>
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

      <section aria-labelledby="slack-heading" className="mb-8">
        <h2 id="slack-heading" className="mb-3 text-lg font-semibold">
          Slack 전송
        </h2>
        <SlackDeliveryStatus slack={status.slack} />
      </section>

      <section aria-labelledby="companies-heading">
        <h2 id="companies-heading" className="mb-3 text-lg font-semibold">
          회사별 수집 상태
        </h2>
        <div className="rounded-lg border border-slate-200 bg-white p-4">
          <StatusTable companies={status.companies} />
        </div>
      </section>
    </>
  );
}

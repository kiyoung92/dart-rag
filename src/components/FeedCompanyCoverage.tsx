// 저장된 공시가 없는 회사 안내 (AC13): "최근 N일간 공시 없음" 과 마지막 수집 성공 시각(KST).
// 아직 한 번도 수집에 성공하지 않은 회사는 "공시 없음" 으로 단정하지 않고 수집 전으로 표시한다.
import { BACKFILL_STATUS_LABELS, type FeedCompanyDTO } from '@/server/contracts';
import { formatKstDateTime, toIsoAttribute } from '@/lib/kst-format';
import { FormerBadge } from './FormerBadge';
import { Badge } from './ui/Badge';

export function FeedCompanyCoverage({
  companies,
  coverageDays,
}: {
  companies: FeedCompanyDTO[];
  coverageDays: number;
}) {
  const empty = companies.filter((c) => c.filingCount === 0);
  if (empty.length === 0) return null;

  return (
    <section
      aria-labelledby="feed-no-filings-heading"
      className="mb-6 rounded-lg border border-slate-200 bg-white p-4"
    >
      <h2 id="feed-no-filings-heading" className="mb-2 text-sm font-semibold">
        공시가 없는 회사
      </h2>
      <ul className="space-y-2">
        {empty.map((c) => (
          <li
            key={c.corpCode}
            className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm"
            data-testid="feed-empty-company"
            data-corp-code={c.corpCode}
          >
            <span className="font-medium">{c.corpName}</span>
            {c.isFormer ? <FormerBadge /> : null}
            {c.lastSuccessAt ? (
              <>
                <span>최근 {coverageDays}일간 공시 없음</span>
                <span className="text-xs text-slate-600">
                  마지막 수집 성공{' '}
                  <time dateTime={toIsoAttribute(c.lastSuccessAt)} className="tabular-nums">
                    {formatKstDateTime(c.lastSuccessAt)}
                  </time>{' '}
                  (KST)
                </span>
              </>
            ) : (
              <span className="text-slate-600">아직 수집 기록 없음</span>
            )}
            {c.backfillStatus && c.backfillStatus !== 'done' ? (
              <Badge tone="info">{BACKFILL_STATUS_LABELS[c.backfillStatus]}</Badge>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

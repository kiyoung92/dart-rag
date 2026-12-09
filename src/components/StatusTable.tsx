// 회사별 수집 상태 (상태 화면). 넓은 화면은 표, 좁은 화면(≤767px)은 카드로 표시한다.
import { BACKFILL_STATUS_LABELS, type CompanyStatusDTO } from '@/server/contracts';
import { formatKstDateTime, toIsoAttribute } from '@/lib/kst-format';
import { RoleBadge } from './RoleBadge';
import { Badge } from './ui/Badge';

function Time({ value }: { value: string | null }) {
  if (!value) return <span className="text-slate-600">기록 없음</span>;
  return <time dateTime={toIsoAttribute(value)}>{formatKstDateTime(value)}</time>;
}

function HealthBadge({ c }: { c: CompanyStatusDTO }) {
  if (c.consecutiveFailures > 0) {
    return <Badge tone="danger">연속 실패 {c.consecutiveFailures}회</Badge>;
  }
  if (!c.lastAttemptAt) return <Badge tone="neutral">수집 전</Badge>;
  return <Badge tone="success">정상</Badge>;
}

function ErrorText({ c }: { c: CompanyStatusDTO }) {
  if (!c.lastErrorClass && !c.lastDartStatus) return <span className="text-slate-600">없음</span>;
  return (
    <span>
      {c.lastErrorClass ?? ''}
      {c.lastDartStatus ? ` (상태 코드 ${c.lastDartStatus})` : ''}
    </span>
  );
}

export function StatusTable({ companies }: { companies: CompanyStatusDTO[] }) {
  if (companies.length === 0) {
    return <p className="text-sm text-slate-600">워크스페이스에 등록된 회사가 없습니다.</p>;
  }
  return (
    <>
      <div className="hidden md:block">
        <table className="w-full border-collapse text-left text-sm">
          <caption className="sr-only">회사별 공시 수집 상태</caption>
          <thead>
            <tr className="border-b border-slate-200 text-xs text-slate-600">
              <th scope="col" className="py-2 pr-3 font-semibold">
                회사
              </th>
              <th scope="col" className="py-2 pr-3 font-semibold">
                역할
              </th>
              <th scope="col" className="py-2 pr-3 font-semibold">
                상태
              </th>
              <th scope="col" className="py-2 pr-3 font-semibold">
                마지막 성공 (KST)
              </th>
              <th scope="col" className="py-2 pr-3 font-semibold">
                마지막 시도 (KST)
              </th>
              <th scope="col" className="py-2 pr-3 font-semibold">
                최근 오류
              </th>
              <th scope="col" className="py-2 font-semibold">
                백필
              </th>
            </tr>
          </thead>
          <tbody>
            {companies.map((c) => (
              <tr key={c.corpCode} className="border-b border-slate-100 align-top">
                <th scope="row" className="py-2 pr-3 font-medium">
                  {c.corpName}
                  <span className="block text-xs font-normal text-slate-600 tabular-nums">
                    고유번호 {c.corpCode}
                  </span>
                </th>
                <td className="py-2 pr-3">
                  <RoleBadge role={c.role} />
                </td>
                <td className="py-2 pr-3">
                  <HealthBadge c={c} />
                </td>
                <td className="py-2 pr-3 tabular-nums">
                  <Time value={c.lastSuccessAt} />
                </td>
                <td className="py-2 pr-3 tabular-nums">
                  <Time value={c.lastAttemptAt} />
                </td>
                <td className="py-2 pr-3">
                  <ErrorText c={c} />
                </td>
                <td className="py-2">
                  <Badge>{BACKFILL_STATUS_LABELS[c.backfillStatus]}</Badge>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="space-y-3 md:hidden">
        {companies.map((c) => (
          <li key={c.corpCode} className="rounded-md border border-slate-200 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{c.corpName}</span>
              <RoleBadge role={c.role} />
              <HealthBadge c={c} />
            </div>
            <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
              <dt className="text-slate-600">고유번호</dt>
              <dd className="tabular-nums">{c.corpCode}</dd>
              <dt className="text-slate-600">마지막 성공</dt>
              <dd className="tabular-nums">
                <Time value={c.lastSuccessAt} />
              </dd>
              <dt className="text-slate-600">마지막 시도</dt>
              <dd className="tabular-nums">
                <Time value={c.lastAttemptAt} />
              </dd>
              <dt className="text-slate-600">최근 오류</dt>
              <dd>
                <ErrorText c={c} />
              </dd>
              <dt className="text-slate-600">백필</dt>
              <dd>{BACKFILL_STATUS_LABELS[c.backfillStatus]}</dd>
            </dl>
          </li>
        ))}
      </ul>
    </>
  );
}

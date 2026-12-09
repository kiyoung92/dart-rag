// 회사별 수집 상태 (상태 화면). 넓은 화면은 표, 좁은 화면(≤767px)은 카드로 표시한다.
// - 상태 배지(연속 실패 수)·시각·백필 상태는 모두에게 보인다.
// - "최근 오류"(한국어 문구 + OpenDART 상태 코드)는 관리자 화면에서만 그린다 (M6, ADR-047).
//   방문자 데이터는 서버에서 이미 비워져 있으므로, 방문자에게는 열 자체를 그리지 않는다.
import { BACKFILL_STATUS_LABELS, pollErrorLabel, type CompanyStatusDTO } from '@/server/contracts';
import { formatKstDateTime, toIsoAttribute } from '@/lib/kst-format';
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
  // 서버가 만든 문구를 우선 쓰고, 없으면 같은 규칙으로 만든다 (모르는 코드는 원문 코드를 괄호로 표시)
  const label = c.lastErrorLabel ?? pollErrorLabel(c.lastErrorClass);
  // 문구에 이미 같은 상태 코드가 들어 있으면 (예: dart_020) 다시 붙이지 않는다
  const showStatus =
    c.lastDartStatus !== null && !(label ?? '').includes(`상태 코드 ${c.lastDartStatus}`);
  return (
    <span className="break-words" data-testid="company-error">
      {label ?? 'OpenDART 오류'}
      {showStatus ? ` (상태 코드 ${c.lastDartStatus})` : ''}
    </span>
  );
}

export function StatusTable({
  companies,
  showErrors,
}: {
  companies: CompanyStatusDTO[];
  /** 관리자 화면이면 true ("최근 오류" 열 표시) */
  showErrors: boolean;
}) {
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
                상태
              </th>
              <th scope="col" className="py-2 pr-3 font-semibold">
                마지막 성공 (KST)
              </th>
              <th scope="col" className="py-2 pr-3 font-semibold">
                마지막 시도 (KST)
              </th>
              {showErrors ? (
                <th scope="col" className="py-2 pr-3 font-semibold">
                  최근 오류
                </th>
              ) : null}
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
                  <HealthBadge c={c} />
                </td>
                <td className="py-2 pr-3 tabular-nums">
                  <Time value={c.lastSuccessAt} />
                </td>
                <td className="py-2 pr-3 tabular-nums">
                  <Time value={c.lastAttemptAt} />
                </td>
                {showErrors ? (
                  <td className="py-2 pr-3">
                    <ErrorText c={c} />
                  </td>
                ) : null}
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
              {showErrors ? (
                <>
                  <dt className="text-slate-600">최근 오류</dt>
                  <dd className="min-w-0">
                    <ErrorText c={c} />
                  </dd>
                </>
              ) : null}
              <dt className="text-slate-600">백필</dt>
              <dd>{BACKFILL_STATUS_LABELS[c.backfillStatus]}</dd>
            </dl>
          </li>
        ))}
      </ul>
    </>
  );
}

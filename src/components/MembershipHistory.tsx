// 종료된 워크스페이스 구성원 이력 (effectiveTo 내림차순)
import type { Member } from '@/server/contracts';
import { formatKstDateTime, toIsoAttribute } from '@/lib/kst-format';
import { CompanyCodes } from './CompanyMeta';
import { RoleBadge } from './RoleBadge';

export function MembershipHistory({ history }: { history: Member[] }) {
  return (
    <section
      aria-labelledby="history-heading"
      className="rounded-lg border border-slate-200 bg-white p-4 sm:p-5"
    >
      <h2 id="history-heading" className="text-lg font-semibold">
        구성 변경 이력
      </h2>
      <p className="mt-1 text-sm text-slate-600">
        제외되거나 교체된 회사입니다. 당시 역할과 기간(KST)을 표시합니다.
      </p>
      {history.length === 0 ? (
        <p className="mt-3 text-sm text-slate-600">종료된 구성원 이력이 없습니다.</p>
      ) : (
        <ul className="mt-3 divide-y divide-slate-100">
          {history.map((m) => (
            <li
              key={m.memberId}
              className="flex flex-col gap-1 py-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-medium">{m.corpName}</span>
                  <RoleBadge role={m.role} />
                </div>
                <CompanyCodes stockCode={m.stockCode} corpCode={m.corpCode} />
              </div>
              <p className="text-xs text-slate-600 tabular-nums sm:text-right">
                <time dateTime={toIsoAttribute(m.effectiveFrom)}>
                  {formatKstDateTime(m.effectiveFrom)}
                </time>
                <span aria-hidden="true"> ~ </span>
                <span className="sr-only">부터 </span>
                {m.effectiveTo ? (
                  <time dateTime={toIsoAttribute(m.effectiveTo)}>
                    {formatKstDateTime(m.effectiveTo)}
                  </time>
                ) : (
                  '현재'
                )}
                <span className="sr-only">까지</span>
              </p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

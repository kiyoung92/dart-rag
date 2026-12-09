// 워크스페이스 구성원 카드 (현재 구성원). 서버·클라이언트 컴포넌트 양쪽에서 사용한다.
import type { ReactNode } from 'react';
import { BACKFILL_STATUS_LABELS, type BackfillStatus, type Member } from '@/server/contracts';
import { formatKstDateTime, toIsoAttribute } from '@/lib/kst-format';
import { CompanyCodes, MarketBadge } from './CompanyMeta';
import { RoleBadge } from './RoleBadge';
import { Badge, type BadgeTone } from './ui/Badge';

const BACKFILL_TONES: Record<BackfillStatus, BadgeTone> = {
  pending: 'neutral',
  running: 'info',
  done: 'success',
  paused_cap: 'warning',
};

export function MemberCard({ member, actions }: { member: Member; actions?: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 rounded-md border border-slate-200 bg-white p-3 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-semibold text-slate-900">{member.corpName}</span>
          <RoleBadge role={member.role} />
          <MarketBadge corpCls={member.corpCls} />
          <Badge tone={BACKFILL_TONES[member.backfillStatus]}>
            {BACKFILL_STATUS_LABELS[member.backfillStatus]}
          </Badge>
        </div>
        <div>
          <CompanyCodes stockCode={member.stockCode} corpCode={member.corpCode} />
        </div>
        <p className="text-xs text-slate-600">
          등록{' '}
          <time dateTime={toIsoAttribute(member.effectiveFrom)}>
            {formatKstDateTime(member.effectiveFrom)}
          </time>{' '}
          (KST)
        </p>
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap gap-2">{actions}</div> : null}
    </div>
  );
}

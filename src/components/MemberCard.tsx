// 관심 회사 카드 (현재 구성원). 서버·클라이언트 컴포넌트 양쪽에서 사용한다.
// 대량보유 알림 설정은 색이 아닌 텍스트 배지로 표시하며 방문자에게도 보인다.
import type { ReactNode } from 'react';
import {
  BACKFILL_STATUS_LABELS,
  LARGE_HOLDING_ALERT_LABELS,
  type BackfillStatus,
  type Member,
} from '@/server/contracts';
import { formatKstDateTime, toIsoAttribute } from '@/lib/kst-format';
import { CompanyCodes, MarketBadge } from './CompanyMeta';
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
          <MarketBadge corpCls={member.corpCls} />
          <Badge tone={BACKFILL_TONES[member.backfillStatus]}>
            {BACKFILL_STATUS_LABELS[member.backfillStatus]}
          </Badge>
          <Badge tone={member.largeHoldingAlert ? 'brand' : 'neutral'}>
            {member.largeHoldingAlert
              ? LARGE_HOLDING_ALERT_LABELS.on
              : LARGE_HOLDING_ALERT_LABELS.off}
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

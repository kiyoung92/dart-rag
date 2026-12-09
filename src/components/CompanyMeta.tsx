// 회사 식별 정보 (시장 구분 · 종목코드 · 고유번호) 표시 — AC1
import { CORP_CLS_LABELS, type CorpCls } from '@/server/contracts';
import { Badge } from './ui/Badge';

export const UNKNOWN_MARKET_LABEL = '시장 미확인';
export const UNLISTED_LABEL = '비상장';

export function marketLabel(corpCls: CorpCls | null): string {
  return corpCls ? CORP_CLS_LABELS[corpCls] : UNKNOWN_MARKET_LABEL;
}

export function MarketBadge({ corpCls }: { corpCls: CorpCls | null }) {
  return <Badge tone={corpCls ? 'neutral' : 'warning'}>{marketLabel(corpCls)}</Badge>;
}

/** 종목코드·고유번호 한 줄 표시 */
export function CompanyCodes({
  stockCode,
  corpCode,
}: {
  stockCode: string | null;
  corpCode: string;
}) {
  return (
    <span className="text-xs text-slate-600 tabular-nums">
      <span>종목코드 {stockCode ?? UNLISTED_LABEL}</span>
      <span aria-hidden="true"> · </span>
      <span>고유번호 {corpCode}</span>
    </span>
  );
}

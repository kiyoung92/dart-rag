// 이전 관심 회사 배지 (관심 회사에서 제외된 회사의 공시·안내에 표시) — 텍스트 라벨 포함
import { FORMER_WATCH_LABEL } from '@/server/contracts';
import { Badge } from './ui/Badge';

export function FormerBadge() {
  return <Badge tone="neutral">{FORMER_WATCH_LABEL}</Badge>;
}

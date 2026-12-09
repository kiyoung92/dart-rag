// 역할 배지 (자사/경쟁사/이전 경쟁사) — 텍스트 라벨 포함
import { FEED_ROLE_LABELS, type FeedRole } from '@/server/contracts';
import { Badge, type BadgeTone } from './ui/Badge';

const ROLE_TONES: Record<FeedRole, BadgeTone> = {
  our: 'brand',
  peer: 'info',
  former: 'neutral',
};

export function RoleBadge({ role }: { role: FeedRole }) {
  return <Badge tone={ROLE_TONES[role]}>{FEED_ROLE_LABELS[role]}</Badge>;
}

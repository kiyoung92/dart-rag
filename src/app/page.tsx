// 알림함 (M3 에서 구현 예정) — 현재는 자리표시자
import type { Metadata } from 'next';
import { ComingSoon } from '@/components/ComingSoon';
import { PageHeader } from '@/components/PageHeader';

export const metadata: Metadata = { title: '알림함' };

export default function AlertsInboxPage() {
  return (
    <>
      <PageHeader
        title="알림함"
        description="자사·경쟁사의 주요 공시가 감지되면 이곳에 알림으로 표시됩니다."
      />
      <ComingSoon feature="알림함" milestone="M3" />
    </>
  );
}

// 공시 피드 (M2 에서 구현 예정) — 현재는 자리표시자
import type { Metadata } from 'next';
import { ComingSoon } from '@/components/ComingSoon';
import { PageHeader } from '@/components/PageHeader';

export const metadata: Metadata = { title: '공시 피드' };

export default function FeedPage() {
  return (
    <>
      <PageHeader
        title="공시 피드"
        description="워크스페이스에 등록한 회사의 공시를 날짜·회사·분류별로 모아 봅니다."
      />
      <ComingSoon feature="공시 피드" milestone="M2" />
    </>
  );
}

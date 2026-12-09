'use client';

// 페이지 렌더링 오류 화면. 서버 오류 상세는 노출하지 않고 식별자(digest)만 보여 준다.
import Link from 'next/link';
import { Button, buttonClassName } from '@/components/ui/Button';

export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  const digest =
    typeof error === 'object' && error !== null && 'digest' in error
      ? String((error as { digest?: unknown }).digest ?? '')
      : '';
  return (
    <div role="alert" className="mx-auto max-w-lg py-12 text-center">
      <h1 className="text-2xl font-bold tracking-tight">화면을 표시하지 못했습니다</h1>
      <p className="mt-2 text-sm text-slate-600">
        일시적인 문제일 수 있습니다. 잠시 후 다시 시도하세요. 문제가 계속되면 데이터베이스와 서버
        설정을 확인하세요.
      </p>
      {digest ? <p className="mt-2 text-xs text-slate-600">오류 식별자: {digest}</p> : null}
      <div className="mt-6 flex flex-wrap justify-center gap-2">
        <Button onClick={() => retry()}>다시 시도</Button>
        <Link href="/" className={buttonClassName('secondary')}>
          알림함으로 이동
        </Link>
      </div>
    </div>
  );
}

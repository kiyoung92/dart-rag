'use client';

// 로그아웃 버튼: POST /api/auth/logout 후 서버 데이터를 다시 불러온다.
// 실패하면 결과 대화상자로 알리고, 닫으면 로그아웃 버튼으로 포커스를 되돌린다.
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { apiRequest } from './api-client';
import { Button } from './ui/Button';
import { ResultDialog, useResultDialog } from './ui/ResultDialog';

export function LogoutButton() {
  const router = useRouter();
  const [submitting, setSubmitting] = useState(false);
  const [isPending, startTransition] = useTransition();
  const result = useResultDialog({ blocked: submitting || isPending });

  async function handleLogout() {
    if (submitting) return;
    // 버튼이 비활성화되기 전에 포커스 복원 대상을 기억한다
    result.begin();
    setSubmitting(true);
    const res = await apiRequest('/api/auth/logout', { method: 'POST' });
    setSubmitting(false);
    if (!res.ok) {
      result.show({ tone: 'error', title: '로그아웃', message: res.message });
      return;
    }
    startTransition(() => router.refresh());
  }

  return (
    <>
      <Button variant="secondary" size="sm" busy={submitting || isPending} onClick={handleLogout}>
        로그아웃
      </Button>
      <ResultDialog {...result.dialogProps} />
    </>
  );
}

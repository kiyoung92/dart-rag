'use client';

// 로그아웃 버튼: POST /api/auth/logout 후 서버 데이터를 다시 불러온다.
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { apiRequest } from './api-client';
import { Button } from './ui/Button';

export function LogoutButton() {
  const router = useRouter();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  async function handleLogout() {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    const res = await apiRequest('/api/auth/logout', { method: 'POST' });
    setSubmitting(false);
    if (!res.ok) {
      setError(res.message);
      return;
    }
    startTransition(() => router.refresh());
  }

  return (
    <span className="inline-flex flex-col items-end">
      <Button variant="secondary" size="sm" busy={submitting || isPending} onClick={handleLogout}>
        로그아웃
      </Button>
      {error ? (
        <span role="alert" className="mt-1 text-xs text-red-800">
          {error}
        </span>
      ) : null}
    </span>
  );
}

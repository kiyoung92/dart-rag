'use client';

// "모두 읽음" 버튼 (관리자 전용, M4 D3).
// - 화면을 연 시점의 가장 큰 알림 id(upToId)까지만 읽음 처리한다. 그 뒤 도착한 알림은 안 읽음으로 남는다.
// - 결과(처리 건수)와 오류는 결과 대화상자로 알린다 (ADR-029). 대화상자를 연 채로 서버 데이터를 다시 불러온다.
// - 읽지 않은 알림이 없으면 버튼을 비활성화한다. 닫은 뒤 버튼이 비활성이면 fallbackFocusId 요소로 포커스를 옮긴다.
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import type { MarkAllReadRequest, MarkAllReadResponse } from '@/server/contracts';
import { apiRequest } from './api-client';
import { notifyReadStateChanged } from './read-state-events';
import { Button } from './ui/Button';
import { ResultDialog, useResultDialog } from './ui/ResultDialog';

const numberFormat = new Intl.NumberFormat('ko-KR');

export function MarkAllReadButton({
  latestAlertId,
  unreadCount,
  fallbackFocusId,
}: {
  latestAlertId: number | null;
  unreadCount: number;
  /** 닫은 뒤 버튼을 쓸 수 없을 때 포커스를 옮길 요소 id (tabIndex=-1 인 제목 등) */
  fallbackFocusId: string;
}) {
  const router = useRouter();
  const [submitting, setSubmitting] = useState(false);
  const [isPending, startTransition] = useTransition();
  const result = useResultDialog({ blocked: submitting || isPending });
  const disabled = latestAlertId === null || unreadCount <= 0;

  async function handleClick() {
    if (submitting || isPending || latestAlertId === null) return;
    result.begin();
    setSubmitting(true);
    const body: MarkAllReadRequest = { upToId: latestAlertId };
    const res = await apiRequest<MarkAllReadResponse>('/api/admin/alerts/read-all', {
      method: 'POST',
      body,
    });
    setSubmitting(false);
    const fallback = () => document.getElementById(fallbackFocusId);
    if (!res.ok) {
      result.show({ tone: 'error', title: '모두 읽음', message: res.message }, { fallback });
      return;
    }
    const updated = typeof res.data?.updated === 'number' ? res.data.updated : 0;
    result.show(
      updated > 0
        ? {
            tone: 'success',
            title: '모두 읽음',
            message: `${numberFormat.format(updated)}건을 읽음 처리했습니다.`,
          }
        : { tone: 'info', title: '모두 읽음', message: '읽음 처리할 알림이 없습니다.' },
      { fallback },
    );
    notifyReadStateChanged();
    startTransition(() => router.refresh());
  }

  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        busy={submitting || isPending}
        disabled={disabled}
        onClick={handleClick}
      >
        모두 읽음
      </Button>
      <ResultDialog {...result.dialogProps} />
    </>
  );
}

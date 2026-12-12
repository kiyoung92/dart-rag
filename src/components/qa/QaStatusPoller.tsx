'use client';

// 대기 중 질문의 상태 변화를 화면에 반영하는 폴러 (P2-M4 PD-37, P2-17).
// - 공개 GET API 를 새로 두지 않고 router.refresh() 로 서버 컴포넌트를 다시 읽는다 (방문자도 같은 방식).
// - pending 인 동안만 QA_POLL_INTERVAL_MS(5초)마다 새로고침한다. 탭이 숨겨져 있으면 건너뛰고,
//   다시 보이면 한 번 새로고침한다. 이전 새로고침이 끝나지 않았으면 이번 차례를 건너뛴다.
// - 서버가 pending=false 를 내려 주면 effect 가 정리되어 폴링이 멈춘다. 처음부터 끝난 화면이면 폴링하지 않는다.
// - 정중한 실시간 알림 영역(role="status", aria-live="polite")을 항상 같은 위치에 두어
//   새로고침 뒤에도 DOM 노드가 유지되고 글자만 바뀌게 한다 (화면 낭독기가 변화를 읽는다).
// - props 는 불리언과 짧은 문자열만 받는다 (RSC 페이로드에 DTO 를 싣지 않는다).
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useTransition } from 'react';
import { QA_POLL_INTERVAL_MS } from './qa-text';

export function QaStatusPoller({
  pending,
  pendingText,
  doneText,
}: {
  /** 대기 중(queued·generating) 질문이 있는지 (서버 값) */
  pending: boolean;
  /** 대기 중일 때 알림 영역 문구 */
  pendingText: string;
  /** 대기 → 완료로 바뀐 뒤 알림 영역 문구 */
  doneText: string;
}) {
  const router = useRouter();
  const [isRefreshing, startTransition] = useTransition();
  const refreshingRef = useRef(false);
  // 이 화면에서 대기 상태를 본 적이 있는지 (처음부터 끝난 화면이면 완료 문구를 알리지 않는다)
  const [sawPending, setSawPending] = useState(pending);
  if (pending && !sawPending) setSawPending(true);

  useEffect(() => {
    refreshingRef.current = isRefreshing;
  }, [isRefreshing]);

  useEffect(() => {
    if (!pending) return;

    function refresh() {
      if (refreshingRef.current) return;
      refreshingRef.current = true;
      startTransition(() => router.refresh());
    }

    function onTick() {
      if (document.hidden) return;
      refresh();
    }

    function onVisibility() {
      if (!document.hidden) refresh();
    }

    const timer = window.setInterval(onTick, QA_POLL_INTERVAL_MS);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [pending, router]);

  const text = pending ? pendingText : sawPending ? doneText : '';

  return (
    <p
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className="sr-only"
      data-testid="qa-live-status"
    >
      {text}
    </p>
  );
}

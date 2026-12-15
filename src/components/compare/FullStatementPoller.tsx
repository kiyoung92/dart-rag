'use client';

// 전체 재무제표 조회 대기 상태를 화면에 반영하는 폴러 (P3-M3, ADR-072).
// - 공개 GET API 를 새로 두지 않고 router.refresh() 로 서버 컴포넌트를 다시 읽는다 (방문자도 같은 방식, DB 읽기만).
// - pending 인 동안만 FULL_STATEMENT_POLL_INTERVAL_MS(5초)마다 새로고침한다. 탭이 숨겨져 있으면 건너뛰고,
//   다시 보이면 한 번 새로고침한다. 이전 새로고침이 끝나지 않았으면 이번 차례를 건너뛴다.
// - 서버가 pending=false 를 내려 주면 effect 가 정리되어 폴링이 멈춘다. 처음부터 끝난 화면이면 폴링하지 않는다.
// - 정중한 실시간 알림 영역(role="status", aria-live="polite")을 항상 같은 위치에 두어
//   새로고침 뒤에도 DOM 노드가 유지되고 글자만 바뀌게 한다.
// - props 는 불리언만 받는다 (RSC 페이로드에 DTO 를 싣지 않는다).
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useTransition } from 'react';

export const FULL_STATEMENT_POLL_INTERVAL_MS = 5000;
export const FULL_STATEMENT_POLL_PENDING_TEXT =
  '전체 재무제표를 불러오는 중입니다. 끝나면 화면이 자동으로 바뀝니다.';
export const FULL_STATEMENT_POLL_DONE_TEXT = '전체 재무제표 조회가 끝났습니다.';

export function FullStatementPoller({
  pending,
}: {
  /** 조회 작업이 대기·실행 중인 회사가 있는지 (서버 값) */
  pending: boolean;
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

    const timer = window.setInterval(onTick, FULL_STATEMENT_POLL_INTERVAL_MS);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [pending, router]);

  const text = pending
    ? FULL_STATEMENT_POLL_PENDING_TEXT
    : sawPending
      ? FULL_STATEMENT_POLL_DONE_TEXT
      : '';

  return (
    <p
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className="sr-only"
      data-testid="full-live-status"
    >
      {text}
    </p>
  );
}

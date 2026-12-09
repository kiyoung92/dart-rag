'use client';

// 상세 화면 자동 읽음 (관리자가 안 읽은 알림의 상세를 열었을 때만 렌더링, M4 D3).
// - 마운트 시 POST 를 한 번만 보낸다. Strict Mode 의 이펙트 이중 실행은 useRef 로 막는다.
//   (보낸 알림 id 를 기억하므로 다른 알림 상세로 이동하면 그 알림에 대해 다시 한 번 보낸다)
//   요청을 중단하지 않으므로 정리 함수는 화면 갱신 여부만 정한다.
// - 서버 렌더링 중이 아니라 클라이언트 마운트 시점에 보내므로 링크 프리페치로 읽음 처리되지 않는다.
// - 실패(요청 상한 429 등)는 조용히 무시한다. 알림은 안 읽음으로 남고 다음 방문에서 다시 시도한다.
// - 화면에 아무것도 그리지 않는다.
import { useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { apiRequest } from './api-client';
import { notifyReadStateChanged } from './read-state-events';

export function MarkReadOnView({ alertId }: { alertId: number }) {
  const router = useRouter();
  const sentForRef = useRef<number | null>(null);
  const mountedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    if (sentForRef.current !== alertId) {
      sentForRef.current = alertId;
      void apiRequest(`/api/admin/alerts/${encodeURIComponent(String(alertId))}/read`, {
        method: 'POST',
      }).then((res) => {
        if (!res.ok) return;
        notifyReadStateChanged();
        if (mountedRef.current) router.refresh();
      });
    }
    return () => {
      mountedRef.current = false;
    };
  }, [alertId, router]);

  return null;
}

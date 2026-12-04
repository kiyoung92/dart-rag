'use client';

// 헤더 "알림함" 옆 읽지 않은 알림 배지 (관리자 전용, M4 D4, AC26).
// - 서버(레이아웃)가 처음 값을 내려 주고, 60초마다 GET /api/admin/alerts/unread-count 로 다시 센다.
//   GET 이므로 관리자 변경 요청 상한을 소비하지 않는다.
// - 탭이 숨겨져 있으면 폴링을 건너뛰고, 다시 보이면 즉시 한 번 센다.
// - 401/403(세션 만료·권한 없음)이면 폴링을 멈춘다. 그 밖의 일시 오류는 마지막 값을 유지한다.
// - router.refresh() 로 서버 값이 바뀌면 그 값으로 맞추고, 읽음 처리 알림을 받으면 즉시 다시 센다.
// - 0 이거나 값을 모르면 아무것도 그리지 않는다. 숫자는 텍스트로 표시하고 aria-label 로 의미를 알린다.
// - 방문자에게는 렌더링하지 않는다 (NavLinks 가 관리자일 때만 그린다).
import { useEffect, useState } from 'react';
import type { UnreadCountResponse } from '@/server/contracts';
import { apiRequest } from './api-client';
import { READ_STATE_CHANGED_EVENT } from './read-state-events';

/** 폴링 간격 (ms) */
export const UNREAD_POLL_INTERVAL_MS = 60_000;

const numberFormat = new Intl.NumberFormat('ko-KR');

export function UnreadBadge({ initialCount }: { initialCount: number | null }) {
  const [count, setCount] = useState<number | null>(initialCount);
  // 서버 값이 바뀌면(router.refresh 후) 그 값으로 맞춘다 (렌더 중 상태 조정 패턴)
  const [serverCount, setServerCount] = useState<number | null>(initialCount);
  if (initialCount !== serverCount) {
    setServerCount(initialCount);
    setCount(initialCount);
  }

  useEffect(() => {
    const controller = new AbortController();
    let stopped = false;
    let inFlight = false;

    async function refresh() {
      if (stopped || inFlight) return;
      inFlight = true;
      const res = await apiRequest<UnreadCountResponse>('/api/admin/alerts/unread-count', {
        signal: controller.signal,
      });
      inFlight = false;
      if (stopped || controller.signal.aborted) return;
      if (res.ok) {
        if (typeof res.data?.count === 'number') setCount(res.data.count);
        return;
      }
      if (res.status === 401 || res.status === 403) {
        stop();
        setCount(null);
      }
    }

    function onTick() {
      if (document.hidden) return;
      void refresh();
    }

    function onVisibility() {
      if (!document.hidden) void refresh();
    }

    function onReadStateChanged() {
      void refresh();
    }

    const timer = window.setInterval(onTick, UNREAD_POLL_INTERVAL_MS);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener(READ_STATE_CHANGED_EVENT, onReadStateChanged);

    function stop() {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener(READ_STATE_CHANGED_EVENT, onReadStateChanged);
    }

    return () => {
      stop();
      controller.abort();
    };
  }, []);

  if (count === null || count <= 0) return null;
  const label = `읽지 않은 알림 ${numberFormat.format(count)}건`;
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-testid="unread-badge"
      className="ml-1.5 inline-flex min-w-5 items-center justify-center rounded-full bg-red-700 px-1.5 py-0.5 text-xs leading-none font-semibold text-white tabular-nums"
    >
      {count > 99 ? '99+' : count}
    </span>
  );
}

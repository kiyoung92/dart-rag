// 읽음 상태 변경 알림 (클라이언트 전용, 같은 탭 안에서만).
// 읽음 처리 버튼·상세 자동 읽음이 성공하면 알리고, 헤더의 읽지 않은 알림 배지가 듣고 즉시 다시 센다.
// router.refresh() 로 내려오는 서버 값이 이전 값과 같아 배지가 갱신되지 않는 경우를 막는다.

export const READ_STATE_CHANGED_EVENT = 'dart-alerts:read-state-changed';

export function notifyReadStateChanged(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event(READ_STATE_CHANGED_EVENT));
}

'use client';

// 원문 뷰어의 인용 하이라이트로 이동 (M5-24).
// - 마운트 시(또는 인용이 바뀌면) targetId 요소(id="quote")를 화면 가운데로 스크롤하고 포커스를 옮긴다.
//   포커스를 옮겨 스크린리더가 인용 구절을 읽게 한다 (요소는 tabIndex=-1).
// - 화면에 아무것도 그리지 않는다.
import { useEffect } from 'react';

export function SourceHighlightFocus({
  targetId,
  highlightKey,
}: {
  targetId: string;
  /** 인용이 바뀌면(같은 화면에서 다른 인용으로 이동) 다시 이동하기 위한 키 */
  highlightKey: string;
}) {
  useEffect(() => {
    const el = document.getElementById(targetId);
    if (!el) return;
    el.scrollIntoView({ block: 'center' });
    el.focus({ preventScroll: true });
  }, [targetId, highlightKey]);

  return null;
}

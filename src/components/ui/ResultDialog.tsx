'use client';

// 사용자 동작 결과 알림 모달 (네이티브 <dialog> + showModal()).
// - showModal() 이 포커스를 대화상자 안에 가두고 Esc 로 닫히게 한다. 바깥 내용은 inert 가 된다.
// - 이름은 수준 라벨("완료"/"오류"/"안내") + 제목, 설명은 본문 메시지로 연결한다 (aria-labelledby/-describedby).
// - 열리면 "확인" 버튼에 포커스를 두고, 닫히면 동작을 시작한 요소로 포커스를 되돌린다 (useResultDialog).
// - 수준은 색과 함께 텍스트 라벨로도 표시한다. 메시지는 텍스트로만 렌더링한다 (HTML 해석 없음).
// - 인라인 style 을 쓰지 않으므로 CSP nonce 가 필요 없다.
// - window.alert/confirm/prompt 는 사용하지 않는다.
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { buttonClassName } from './Button';

export type ResultTone = 'success' | 'error' | 'info';

export interface ResultDialogContent {
  tone: ResultTone;
  /** 대화상자 제목 (예: '시장 구분 갱신') */
  title: string;
  /** 본문 메시지 (텍스트) */
  message: ReactNode;
}

const tones: Record<ResultTone, { label: string; badge: string; border: string }> = {
  success: { label: '완료', badge: 'bg-emerald-700', border: 'border-t-emerald-700' },
  error: { label: '오류', badge: 'bg-red-700', border: 'border-t-red-700' },
  info: { label: '안내', badge: 'bg-sky-700', border: 'border-t-sky-700' },
};

export interface ResultDialogProps {
  /** null 이면 닫힌 상태 */
  content: ResultDialogContent | null;
  /** 확인 버튼·Esc 로 닫혔을 때 호출 */
  onClose: () => void;
}

export function ResultDialog({ content, onClose }: ResultDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const baseId = useId();
  const toneId = `${baseId}-tone`;
  const titleId = `${baseId}-title`;
  const messageId = `${baseId}-message`;
  const open = content !== null;

  // 내용이 생기면 모달로 열고, 없어지면 닫는다
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      // React 의 autoFocus 는 마운트 시점에만 동작하므로 열 때마다 직접 포커스한다
      confirmRef.current?.focus();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open, content]);

  const tone = content ? tones[content.tone] : tones.info;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={`${toneId} ${titleId}`}
      aria-describedby={messageId}
      onClose={onClose}
      className={`m-auto w-[calc(100%-2rem)] max-w-md rounded-lg border border-t-4 border-slate-200 bg-white p-0 text-slate-900 shadow-xl backdrop:bg-slate-900/50 ${tone.border}`}
    >
      {content ? (
        <div className="p-5">
          <div className="flex flex-wrap items-center gap-2">
            <span
              id={toneId}
              className={`inline-flex shrink-0 items-center rounded px-1.5 py-0.5 text-xs font-semibold text-white ${tone.badge}`}
            >
              {tone.label}
            </span>
            <h2 id={titleId} className="text-base font-semibold">
              {content.title}
            </h2>
          </div>
          <div id={messageId} className="mt-3 text-sm leading-relaxed">
            {content.message}
          </div>
          {/* method="dialog": 제출하면 대화상자가 닫히고 close 이벤트가 발생한다 */}
          <form method="dialog" className="mt-5 flex justify-end">
            <button ref={confirmRef} type="submit" className={buttonClassName('primary', 'md')}>
              확인
            </button>
          </form>
        </div>
      ) : null}
    </dialog>
  );
}

/**
 * 결과 대화상자 상태와 포커스 복원을 관리한다.
 * - begin(): 클릭 핸들러에서 동기적으로 호출해 동작을 시작한 요소를 기억한다
 *   (처리 중 버튼이 비활성화되면 브라우저가 포커스를 body 로 옮기므로 미리 기억해야 한다).
 * - 닫힌 뒤 `blocked`(처리·새로고침 중)가 풀리면 기억한 요소로, 없어졌거나 비활성이면 fallback 으로 포커스를 옮긴다.
 */
export function useResultDialog({ blocked = false }: { blocked?: boolean } = {}) {
  const [content, setContent] = useState<ResultDialogContent | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const fallbackRef = useRef<(() => HTMLElement | null) | null>(null);
  const pendingFocusRef = useRef(false);

  const begin = useCallback(() => {
    const el = typeof document === 'undefined' ? null : document.activeElement;
    triggerRef.current = el instanceof HTMLElement && el !== document.body ? el : null;
  }, []);

  const show = useCallback(
    (next: ResultDialogContent, options: { fallback?: () => HTMLElement | null } = {}) => {
      fallbackRef.current = options.fallback ?? null;
      setContent(next);
    },
    [],
  );

  const close = useCallback(() => {
    pendingFocusRef.current = true;
    setContent(null);
  }, []);

  useEffect(() => {
    if (content !== null || blocked || !pendingFocusRef.current) return;
    pendingFocusRef.current = false;
    const trigger = triggerRef.current;
    const usable =
      trigger &&
      trigger.isConnected &&
      !(trigger instanceof HTMLButtonElement && trigger.disabled) &&
      trigger.getClientRects().length > 0;
    const target = usable ? trigger : (fallbackRef.current?.() ?? null);
    target?.focus();
    triggerRef.current = null;
    fallbackRef.current = null;
  }, [content, blocked]);

  return { content, begin, show, close, dialogProps: { content, onClose: close } } as const;
}

/** 컨테이너 안의 첫 번째 포커스 가능한 요소 (없으면 tabindex 가 있는 컨테이너 자신) */
export function firstFocusableIn(container: HTMLElement | null): HTMLElement | null {
  if (!container) return null;
  const el = container.querySelector<HTMLElement>(
    'input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
  );
  if (el) return el;
  return container.hasAttribute('tabindex') ? container : null;
}

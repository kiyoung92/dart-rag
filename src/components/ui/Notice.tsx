// 안내/경고/오류 상자. 수준은 색과 함께 텍스트 라벨("안내", "경고", "오류")로도 표시한다.
import type { ReactNode } from 'react';

export type NoticeLevel = 'info' | 'success' | 'warning' | 'error';

const styles: Record<NoticeLevel, { box: string; label: string; text: string }> = {
  info: { box: 'border-sky-200 bg-sky-50 text-sky-950', label: 'bg-sky-700', text: '안내' },
  success: {
    box: 'border-emerald-200 bg-emerald-50 text-emerald-950',
    label: 'bg-emerald-700',
    text: '완료',
  },
  warning: {
    box: 'border-amber-300 bg-amber-50 text-amber-950',
    label: 'bg-amber-800',
    text: '경고',
  },
  error: { box: 'border-red-300 bg-red-50 text-red-950', label: 'bg-red-700', text: '오류' },
};

export interface NoticeProps {
  level?: NoticeLevel;
  title?: ReactNode;
  children?: ReactNode;
  /** 동적으로 나타나는 메시지에만 지정 ('alert' = 즉시 알림, 'status' = 정중한 알림) */
  role?: 'alert' | 'status';
  className?: string;
}

export function Notice({ level = 'info', title, children, role, className = '' }: NoticeProps) {
  const s = styles[level];
  return (
    <div role={role} className={`rounded-md border px-4 py-3 text-sm ${s.box} ${className}`}>
      <div className="flex flex-wrap items-start gap-x-2 gap-y-1">
        <span
          className={`inline-flex shrink-0 items-center rounded px-1.5 py-0.5 text-xs font-semibold text-white ${s.label}`}
        >
          {s.text}
        </span>
        <div className="min-w-0 flex-1 space-y-1">
          {title ? <p className="font-semibold">{title}</p> : null}
          {children ? <div className="leading-relaxed">{children}</div> : null}
        </div>
      </div>
    </div>
  );
}

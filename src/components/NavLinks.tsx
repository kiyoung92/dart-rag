'use client';

// 주 메뉴 링크. 현재 위치는 aria-current 와 굵은 밑줄(색 외 표시)로 나타낸다.
// 관리자에게만 "알림함" 옆에 읽지 않은 알림 배지를 표시한다 (방문자에게는 읽음 상태를 공개하지 않음, M4 D4).
// "사업보고서 Q&A" 는 질문·답변이 공개 읽기 전용이므로 모두에게 보인다 (P2-M4 PD-38, D1). /qa/{id} 에서도 현재 위치로 표시한다.
// "재무 비교" 는 공개 화면이므로 모두에게 보인다 (P3-M2).
// "지분 현황" 도 공개 화면이므로 모두에게 보인다 (P4-M2). /ownership/{corpCode} 에서도 현재 위치로 표시한다.
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { UnreadBadge } from './UnreadBadge';

const NAV_ITEMS = [
  { href: '/', label: '알림함' },
  { href: '/feed', label: '공시 피드' },
  { href: '/qa', label: '사업보고서 Q&A' },
  { href: '/compare', label: '재무 비교' },
  { href: '/ownership', label: '지분 현황' },
  { href: '/settings', label: '설정' },
  { href: '/status', label: '상태' },
] as const;

function isActive(pathname: string, href: string): boolean {
  if (href === '/') return pathname === '/';
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function NavLinks({
  isAdmin = false,
  unreadCount = null,
}: {
  isAdmin?: boolean;
  /** 관리자의 읽지 않은 알림 수 (서버 값). 방문자이거나 조회에 실패하면 null */
  unreadCount?: number | null;
}) {
  const pathname = usePathname() ?? '';
  return (
    <ul className="flex flex-wrap items-center gap-1">
      {NAV_ITEMS.map((item) => {
        const active = isActive(pathname, item.href);
        return (
          <li key={item.href}>
            <Link
              href={item.href}
              aria-current={active ? 'page' : undefined}
              className={`inline-flex min-h-10 items-center rounded-md border-b-2 px-3 text-sm font-medium ${
                active
                  ? 'border-brand-700 bg-brand-50 text-brand-800'
                  : 'border-transparent text-slate-700 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              {item.label}
              {item.href === '/' && isAdmin ? <UnreadBadge initialCount={unreadCount} /> : null}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

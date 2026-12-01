'use client';

// 주 메뉴 링크. 현재 위치는 aria-current 와 굵은 밑줄(색 외 표시)로 나타낸다.
import Link from 'next/link';
import { usePathname } from 'next/navigation';

const NAV_ITEMS = [
  { href: '/', label: '알림함' },
  { href: '/feed', label: '공시 피드' },
  { href: '/settings', label: '설정' },
  { href: '/status', label: '상태' },
] as const;

function isActive(pathname: string, href: string): boolean {
  if (href === '/') return pathname === '/';
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function NavLinks() {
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
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

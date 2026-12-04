// 앱 헤더: 앱 이름, 주 메뉴(관리자는 읽지 않은 알림 배지 포함), 로그인 상태(관리자/방문자)
import Link from 'next/link';
import { LogoutButton } from './LogoutButton';
import { NavLinks } from './NavLinks';
import { Badge } from './ui/Badge';
import { buttonClassName } from './ui/Button';

export const APP_NAME = 'IR 공시 모니터';

export function AppHeader({
  isAdmin,
  unreadCount = null,
}: {
  isAdmin: boolean;
  /** 관리자의 읽지 않은 알림 수 (방문자이거나 조회 실패면 null) */
  unreadCount?: number | null;
}) {
  return (
    <header className="border-b border-slate-200 bg-white">
      <div className="mx-auto flex max-w-6xl flex-col gap-2 px-4 py-3 sm:px-6 md:flex-row md:items-center md:gap-6">
        <div className="flex items-center justify-between gap-3">
          <Link href="/" className="rounded text-base font-bold tracking-tight text-slate-900">
            {APP_NAME}
          </Link>
          {/* 작은 화면: 계정 영역을 앱 이름 오른쪽에 둔다 */}
          <div className="md:hidden">
            <AccountArea isAdmin={isAdmin} />
          </div>
        </div>
        <nav aria-label="주 메뉴" className="md:flex-1">
          <NavLinks isAdmin={isAdmin} unreadCount={isAdmin ? unreadCount : null} />
        </nav>
        <div className="hidden md:block">
          <AccountArea isAdmin={isAdmin} />
        </div>
      </div>
    </header>
  );
}

function AccountArea({ isAdmin }: { isAdmin: boolean }) {
  if (isAdmin) {
    return (
      <div className="flex items-center gap-2">
        <Badge tone="brand">관리자</Badge>
        <LogoutButton />
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2">
      <Badge tone="neutral">읽기 전용</Badge>
      <Link href="/login" className={buttonClassName('secondary', 'sm')}>
        관리자 로그인
      </Link>
    </div>
  );
}

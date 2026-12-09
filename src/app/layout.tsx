// 루트 레이아웃: 한국어 문서, 본문 바로가기, 헤더, 시스템 배너.
// - CSP nonce: proxy.ts 가 요청마다 nonce 를 만들고, Next 가 요청 CSP 헤더에서 읽어
//   프레임워크 스크립트에 자동으로 붙인다. 이를 위해 모든 페이지는 동적 렌더링한다 (connection()).
// - 배너는 공개 범위(BANNER_AUDIENCE)를 서버에서 적용한다. 설정 안내 배너는 관리자에게만 내려보낸다 (M6, Q2).
// - 이 레이아웃이 실패하면 전체 화면이 깨지므로, 배너/세션 조회 실패는 방문자·배너 없음으로 처리한다.
// - 읽지 않은 알림 수는 관리자에게만 조회해 헤더 배지에 넘긴다 (실패하면 null → 배지 숨김, 이후 폴링이 다시 센다).
import type { Metadata, Viewport } from 'next';
import { connection } from 'next/server';
import type { ReactNode } from 'react';
import { getSession } from '@/server/auth/session';
import type { Banner } from '@/server/contracts';
import { getUnreadCount } from '@/server/queries/alerts';
import { getBanners } from '@/server/queries/status';
import { AppHeader, APP_NAME } from '@/components/AppHeader';
import { Banners } from '@/components/Banners';
import { Notice } from '@/components/ui/Notice';
import './globals.css';

export const metadata: Metadata = {
  title: { default: APP_NAME, template: `%s | ${APP_NAME}` },
  description: 'OpenDART 기반 관심 회사 공시 모니터링',
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
};

async function loadShellData(): Promise<{
  isAdmin: boolean;
  unreadCount: number | null;
  banners: Banner[];
  bannerError: boolean;
}> {
  const session = await getSession().catch(() => ({ isAdmin: false }));
  const unreadCountPromise: Promise<number | null> = session.isAdmin
    ? getUnreadCount().catch(() => null)
    : Promise.resolve(null);
  try {
    const [banners, unreadCount] = await Promise.all([
      getBanners({ includeAdminDetails: session.isAdmin }),
      unreadCountPromise,
    ]);
    return { isAdmin: session.isAdmin, unreadCount, banners, bannerError: false };
  } catch {
    return {
      isAdmin: session.isAdmin,
      unreadCount: await unreadCountPromise,
      banners: [],
      bannerError: true,
    };
  }
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  // 요청 시점 렌더링 (CSP nonce 적용 조건)
  await connection();
  const { isAdmin, unreadCount, banners, bannerError } = await loadShellData();

  return (
    <html lang="ko">
      <body className="min-h-screen">
        <a
          href="#main"
          className="sr-only z-50 rounded-md bg-white px-4 py-2 font-medium text-brand-800 shadow focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
        >
          본문 바로가기
        </a>
        <AppHeader isAdmin={isAdmin} unreadCount={unreadCount} />
        {bannerError ? (
          <div className="border-b border-slate-200 bg-white">
            <div className="mx-auto max-w-6xl px-4 py-3 sm:px-6">
              <Notice level="warning">
                시스템 상태를 불러오지 못했습니다. 데이터베이스 연결을 확인하세요.
              </Notice>
            </div>
          </div>
        ) : (
          <Banners banners={banners} />
        )}
        <main id="main" tabIndex={-1} className="mx-auto max-w-6xl px-4 py-6 outline-none sm:px-6">
          {children}
        </main>
      </body>
    </html>
  );
}

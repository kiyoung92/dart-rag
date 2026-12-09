// 레이아웃 상단 시스템 배너 (getBanners 결과). 서버 문구는 텍스트로만 렌더링한다.
import Link from 'next/link';
import type { Banner } from '@/server/contracts';
import { Notice } from './ui/Notice';

const LINK_LABELS: Record<string, string> = {
  '/settings': '설정으로 이동',
  '/status': '상태 보기',
};

export function Banners({ banners }: { banners: Banner[] }) {
  if (banners.length === 0) return null;
  return (
    <section aria-label="시스템 알림" className="border-b border-slate-200 bg-white">
      <ul className="mx-auto flex max-w-6xl flex-col gap-2 px-4 py-3 sm:px-6">
        {banners.map((b) => (
          <li key={b.id}>
            <Notice level={b.level}>
              <p>{b.message}</p>
              {b.detail ? <p className="text-xs opacity-90">{b.detail}</p> : null}
              {b.href ? (
                <p>
                  <Link href={b.href} className="font-medium underline underline-offset-2">
                    {LINK_LABELS[b.href] ?? '자세히 보기'}
                  </Link>
                </p>
              ) : null}
            </Notice>
          </li>
        ))}
      </ul>
    </section>
  );
}

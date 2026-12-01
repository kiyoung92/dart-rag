// 404 화면
import Link from 'next/link';
import { buttonClassName } from '@/components/ui/Button';

export default function NotFound() {
  return (
    <div className="mx-auto max-w-lg py-12 text-center">
      <p className="text-sm font-semibold text-brand-700">404</p>
      <h1 className="mt-2 text-2xl font-bold tracking-tight">페이지를 찾을 수 없습니다</h1>
      <p className="mt-2 text-sm text-slate-600">주소가 바뀌었거나 존재하지 않는 페이지입니다.</p>
      <Link href="/" className={buttonClassName('primary', 'md', 'mt-6')}>
        알림함으로 이동
      </Link>
    </div>
  );
}

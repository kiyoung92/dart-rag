// 관리자 로그인 화면
import type { Metadata } from 'next';
import Link from 'next/link';
import { getSession } from '@/server/auth/session';
import { LoginForm } from '@/components/LoginForm';
import { Notice } from '@/components/ui/Notice';

export const metadata: Metadata = { title: '관리자 로그인' };

export default async function LoginPage() {
  const { isAdmin } = await getSession();
  return (
    <div className="mx-auto w-full max-w-sm">
      <h1 className="mb-1 text-2xl font-bold tracking-tight">관리자 로그인</h1>
      <p className="mb-6 text-sm text-slate-600">
        워크스페이스 설정을 바꾸려면 관리자로 로그인하세요. 로그인하지 않아도 화면은 읽기 전용으로
        볼 수 있습니다.
      </p>
      {isAdmin ? (
        <Notice level="success" title="이미 관리자로 로그인되어 있습니다.">
          <Link href="/settings" className="font-medium underline underline-offset-2">
            설정으로 이동
          </Link>
        </Notice>
      ) : (
        <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
          <LoginForm />
        </div>
      )}
    </div>
  );
}

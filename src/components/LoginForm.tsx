'use client';

// 관리자 로그인 폼. 서버 오류 메시지는 받은 그대로 표시하고, 처리 중에는 중복 제출을 막는다.
import { useRouter } from 'next/navigation';
import { useId, useRef, useState, useTransition, type FormEvent } from 'react';
import type { LoginRequest } from '@/server/contracts';
import { apiRequest } from './api-client';
import { Button } from './ui/Button';
import { Notice } from './ui/Notice';

const inputClass =
  'block w-full min-h-11 rounded-md border border-slate-400 bg-white px-3 text-base text-slate-900 placeholder:text-slate-500 focus-visible:border-brand-700';

export function LoginForm() {
  const router = useRouter();
  const usernameId = useId();
  const passwordId = useId();
  const errorId = useId();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const passwordRef = useRef<HTMLInputElement>(null);
  const busy = submitting || isPending;

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    if (!username.trim() || !password) {
      setError('아이디와 비밀번호를 모두 입력하세요.');
      return;
    }
    setSubmitting(true);
    setError(null);
    const body: LoginRequest = { username: username.trim(), password };
    const res = await apiRequest('/api/auth/login', { method: 'POST', body });
    setSubmitting(false);
    if (!res.ok) {
      setError(res.message);
      setPassword('');
      passwordRef.current?.focus();
      return;
    }
    setPassword('');
    startTransition(() => {
      router.replace('/settings');
      router.refresh();
    });
  }

  return (
    <form
      onSubmit={handleSubmit}
      noValidate
      className="space-y-4"
      aria-describedby={error ? errorId : undefined}
    >
      {error ? (
        <div id={errorId}>
          <Notice level="error" role="alert">
            {error}
          </Notice>
        </div>
      ) : null}
      <div>
        <label htmlFor={usernameId} className="mb-1 block text-sm font-medium text-slate-800">
          아이디
        </label>
        <input
          id={usernameId}
          name="username"
          type="text"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          required
          maxLength={64}
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          className={inputClass}
        />
      </div>
      <div>
        <label htmlFor={passwordId} className="mb-1 block text-sm font-medium text-slate-800">
          비밀번호
        </label>
        <input
          ref={passwordRef}
          id={passwordId}
          name="password"
          type="password"
          autoComplete="current-password"
          required
          maxLength={1024}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className={inputClass}
        />
      </div>
      <Button type="submit" busy={busy} className="w-full">
        {busy ? '로그인 중…' : '로그인'}
      </Button>
    </form>
  );
}

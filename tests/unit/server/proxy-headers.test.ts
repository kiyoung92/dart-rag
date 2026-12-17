// S5 + 보안 헤더: src/proxy.ts — HSTS 는 APP_BASE_URL 이 https 일 때만, CSP nonce 는 요청마다 새로
import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { proxy } from '@/proxy';

afterEach(() => vi.unstubAllEnvs());

const run = (path = '/settings') => proxy(new NextRequest(new URL(path, 'http://localhost:3000')));

describe('Strict-Transport-Security', () => {
  it('APP_BASE_URL 이 https 이면 max-age=1년 으로 보낸다', () => {
    vi.stubEnv('APP_BASE_URL', 'https://dart.example.com');
    expect(run().headers.get('strict-transport-security')).toBe('max-age=31536000');
  });

  it.each(['http://localhost:3000', '', 'http://dart.example.com'])(
    'APP_BASE_URL=%j 이면 보내지 않는다',
    (url) => {
      vi.stubEnv('APP_BASE_URL', url);
      expect(run().headers.get('strict-transport-security')).toBeNull();
    },
  );

  it('APP_BASE_URL 이 없으면 보내지 않는다', () => {
    vi.stubEnv('APP_BASE_URL', undefined as unknown as string);
    delete process.env.APP_BASE_URL;
    expect(run().headers.get('strict-transport-security')).toBeNull();
  });

  it('https 에서만 upgrade-insecure-requests 가 CSP 에 붙는다', () => {
    vi.stubEnv('APP_BASE_URL', 'https://dart.example.com');
    expect(run().headers.get('content-security-policy')).toContain('upgrade-insecure-requests');
    vi.stubEnv('APP_BASE_URL', 'http://localhost:3000');
    expect(run().headers.get('content-security-policy')).not.toContain('upgrade-insecure-requests');
  });
});

describe('기본 보안 헤더', () => {
  it('nosniff, Referrer-Policy, frame-ancestors none, X-Frame-Options, Permissions-Policy', () => {
    vi.stubEnv('APP_BASE_URL', 'http://localhost:3000');
    const h = run().headers;
    expect(h.get('x-content-type-options')).toBe('nosniff');
    expect(h.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(h.get('x-frame-options')).toBe('DENY');
    expect(h.get('permissions-policy')).toContain('camera=()');
    const csp = h.get('content-security-policy')!;
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).not.toContain('unsafe-eval'); // 테스트/운영 모드에서는 eval 불필요
    expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
  });

  it('CSP nonce 는 요청마다 달라지고 script-src / style-src 에 같은 값이 들어간다', () => {
    const nonces = [run(), run(), run()].map((r) => {
      const csp = r.headers.get('content-security-policy')!;
      const m = /script-src[^;]*'nonce-([^']+)'/.exec(csp);
      const m2 = /style-src[^;]*'nonce-([^']+)'/.exec(csp);
      expect(m).not.toBeNull();
      expect(m![1]).toBe(m2![1]);
      return m![1]!;
    });
    expect(new Set(nonces).size).toBe(3);
  });
});

describe('잘못된 퍼센트 인코딩 경로 (#120)', () => {
  const SECURITY = [
    'content-security-policy',
    'x-content-type-options',
    'x-frame-options',
  ] as const;

  // NextRequest 는 URL 문자열을 그대로 쓰므로 잘못된 인코딩도 만들 수 있다
  const raw = (path: string) => proxy(new NextRequest(`http://127.0.0.1:3000${path}`));

  it.each([
    '/ownership/%E0%A4%A',
    '/ownership/%ZZ',
    '/filings/%ZZ',
    '/qa/%ZZ',
    '/ownership/%E0%A4%A/extra',
    '/a/%/b',
    '/%C0%AF',
  ])('%s → 400 text/plain, no-store, 보안 헤더 포함', async (path) => {
    vi.stubEnv('APP_BASE_URL', 'http://127.0.0.1:3000');
    const res = raw(path);
    expect(res.status).toBe(400);
    expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('no-store');
    for (const h of SECURITY) expect(res.headers.get(h), h).toBeTruthy();
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(res.headers.get('permissions-policy')).toContain('camera=()');
    expect(res.headers.get('strict-transport-security')).toBeNull();
    expect(await res.text()).toBe('잘못된 주소입니다.');
  });

  it('400 응답에도 https 면 HSTS 가 붙는다', () => {
    vi.stubEnv('APP_BASE_URL', 'https://dart.example.com');
    const res = raw('/ownership/%ZZ');
    expect(res.status).toBe(400);
    expect(res.headers.get('strict-transport-security')).toBe('max-age=31536000');
  });

  it('유효한 경로는 통과한다 (정상 인코딩·한글·%25·쿼리)', () => {
    vi.stubEnv('APP_BASE_URL', 'http://127.0.0.1:3000');
    for (const path of [
      '/ownership/00126380',
      '/ownership/%ED%95%9C',
      '/ownership/%25',
      '/feed?q=%ZZ', // 쿼리 문자열은 검사하지 않는다
      '/api/ownership/export?corpCode=%ZZ',
      '/',
    ]) {
      const res = raw(path);
      // NextResponse.next() 는 상태 200 이고 x-middleware-next 헤더를 단다
      expect(res.status, path).toBe(200);
      expect(res.headers.get('x-middleware-next'), path).toBe('1');
      expect(res.headers.get('content-security-policy'), path).toBeTruthy();
    }
  });
});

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

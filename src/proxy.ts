// 보안 헤더 (Next.js 16 proxy 규약 — middleware 의 새 이름, Node.js 런타임).
// - 요청마다 새 nonce 를 만들어 CSP 에 넣는다. Next 는 요청 헤더의 CSP 에서 nonce 를 읽어
//   프레임워크 스크립트에 자동으로 붙인다 (페이지는 동적 렌더링이어야 함).
// - frame-ancestors 'none' (클릭재킹), X-Content-Type-Options: nosniff, Referrer-Policy.
// - APP_BASE_URL 이 https 이면 Strict-Transport-Security (1년). http 개발 환경에는 보내지 않는다.
// - 레이아웃이 필요하면 요청 헤더 'x-nonce' 로 nonce 를 읽을 수 있다.
// - 이 파일은 외부 호출을 하지 않으며 서버 전용 모듈(DB, env 스키마)을 import 하지 않는다.

import { NextResponse, type NextRequest } from 'next/server';

function buildCsp(nonce: string, isDev: boolean, upgradeInsecure: boolean): string {
  const directives = [
    `default-src 'self'`,
    // 개발 모드는 React 디버깅에 eval 이 필요하다 (운영에는 불필요)
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? ` 'unsafe-eval'` : ''}`,
    `style-src 'self' 'nonce-${nonce}'`,
    `img-src 'self' blob: data:`,
    `font-src 'self'`,
    // 개발 모드 HMR 웹소켓
    `connect-src 'self'${isDev ? ' ws: wss:' : ''}`,
    `object-src 'none'`,
    `base-uri 'self'`,
    `form-action 'self'`,
    `frame-ancestors 'none'`,
  ];
  if (upgradeInsecure) directives.push('upgrade-insecure-requests');
  return directives.join('; ');
}

export function proxy(request: NextRequest) {
  const nonce = btoa(crypto.randomUUID());
  const isDev = process.env.NODE_ENV === 'development';
  // https 로 서비스할 때만 (http://localhost 개발 환경에서 하위 리소스가 깨지지 않도록)
  const isHttps = (process.env.APP_BASE_URL ?? '').startsWith('https://');
  const upgradeInsecure = isHttps;
  const csp = buildCsp(nonce, isDev, upgradeInsecure);

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', csp);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('Content-Security-Policy', csp);
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  response.headers.set('X-Frame-Options', 'DENY');
  response.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (isHttps) response.headers.set('Strict-Transport-Security', 'max-age=31536000');
  return response;
}

export const config = {
  matcher: [
    {
      // 정적 자산·이미지 최적화·파비콘은 제외. API 응답에도 nosniff 등 헤더를 붙인다.
      source: '/((?!_next/static|_next/image|favicon.ico).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};

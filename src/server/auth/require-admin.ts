// 관리자 전용 Route Handler 가드 (AC27).
// - 유효한 세션이 없으면 401 unauthorized
// - 세션이 있어도 요청 출처가 동일 출처가 아니면 403 forbidden (CSRF 방어)
//   · Sec-Fetch-Site 가 있으면 'same-origin' 이어야 한다 (GET 은 주소창 직접 입력인 'none' 도 허용)
//   · Origin 이 있으면 APP_BASE_URL 또는 요청 URL 의 origin 과 같아야 한다
//   · 둘 다 없으면(브라우저가 아닌 클라이언트) 출처 검사는 통과 — 세션 쿠키가 SameSite=Strict 이므로
//     브라우저의 교차 사이트 요청에는 애초에 쿠키가 실리지 않는다.
// - 추가로 GET/HEAD 가 아닌 요청은 `X-Requested-With: fetch` 헤더가 있어야 한다 (없으면 403).
//   브라우저는 다른 출처에서 이 사용자 정의 헤더를 붙이려면 CORS 사전 요청을 거쳐야 하므로
//   (이 앱은 CORS 를 허용하지 않는다) 폼 제출·단순 요청 기반 CSRF 를 한 겹 더 막는다.
//   앱의 api-client 는 모든 요청에 이 헤더를 보낸다. curl 등으로 호출할 때도 붙여야 한다.
// - 인증·출처 검사를 통과한 GET/HEAD 가 아닌 요청은 전역 버킷 'admin.mutation' 에서 1회를 소비한다
//   (60초당 ADMIN_MUTATION_RATE_LIMIT_PER_MIN, 넘으면 429 rate_limited + Retry-After, ADR-034).
//   401/403 요청과 GET 은 세지 않는다. 허용된 뒤 실패한 요청(400/404 등)은 센다.
//   DB 오류 시 500 (fail closed). 순서: 401 → 403 → 429.

import 'server-only';
import type { NextRequest } from 'next/server';
import { HttpError, ERROR_MESSAGES } from '../http';
import { getServerDeps } from '../deps';
import { ADMIN_MUTATION_WINDOW_MS, assertRateLimit } from '../rate-limit';
import { isAdminRequest } from './session';

/** 요청 출처가 허용되는지 판정 */
export function isSameOriginRequest(req: NextRequest | Request, appBaseUrl: string): boolean {
  const method = req.method.toUpperCase();
  const fetchSite = req.headers.get('sec-fetch-site');
  if (fetchSite !== null) {
    const ok = fetchSite === 'same-origin' || (method === 'GET' && fetchSite === 'none');
    if (!ok) return false;
  }
  const origin = req.headers.get('origin');
  if (origin !== null) {
    const allowed = new Set<string>();
    try {
      allowed.add(new URL(appBaseUrl).origin);
    } catch {
      // APP_BASE_URL 은 env 에서 검증되므로 정상적으로는 도달하지 않는다
    }
    try {
      allowed.add(new URL(req.url).origin);
    } catch {
      // 무시
    }
    if (!allowed.has(origin)) return false;
  }
  return true;
}

export const CSRF_HEADER_NAME = 'x-requested-with';
export const CSRF_HEADER_VALUE = 'fetch';

/** GET/HEAD 가 아닌 요청이면 `X-Requested-With: fetch` 헤더가 있는지 확인 (GET/HEAD 는 항상 true) */
export function hasCsrfHeader(req: NextRequest | Request): boolean {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD') return true;
  return req.headers.get(CSRF_HEADER_NAME)?.trim().toLowerCase() === CSRF_HEADER_VALUE;
}

/**
 * 출처 검사 + (변경 요청이면) CSRF 헤더 검사.
 * 로그인·로그아웃처럼 세션이 없어도 되는 변경 요청에도 쓴다. 실패 시 403
 */
export function assertSameOrigin(req: NextRequest): void {
  const { commonEnv } = getServerDeps();
  if (!isSameOriginRequest(req, commonEnv().APP_BASE_URL) || !hasCsrfHeader(req)) {
    throw new HttpError(403, 'forbidden', ERROR_MESSAGES.forbidden);
  }
}

/**
 * 관리자 세션 + 동일 출처(+ 변경 요청의 CSRF 헤더)를 요구하고, 변경 요청이면 전역 요청 상한을 소비한다.
 * 실패 시 HttpError(401/403/429)
 */
export async function requireAdmin(req: NextRequest): Promise<void> {
  if (!(await isAdminRequest(req))) {
    throw new HttpError(401, 'unauthorized', ERROR_MESSAGES.unauthorized);
  }
  assertSameOrigin(req);
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD') return;
  const deps = getServerDeps();
  await assertRateLimit(
    deps,
    'admin.mutation',
    deps.webEnv().ADMIN_MUTATION_RATE_LIMIT_PER_MIN,
    ADMIN_MUTATION_WINDOW_MS,
  );
}

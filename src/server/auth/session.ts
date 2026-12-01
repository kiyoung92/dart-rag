// 관리자 세션 (DB 기반 불투명 토큰).
// - 토큰: 32바이트 난수(base64url). 쿠키에만 존재하며 DB 에는 HMAC-SHA256(SESSION_SECRET, token) 만 저장한다.
// - 쿠키: HttpOnly, SameSite=Strict, Path=/, APP_BASE_URL 이 https 이면 Secure + '__Host-' 접두.
// - 토큰 원문은 절대 로그에 남기지 않는다 (로거도 dart_session=… 패턴을 마스킹).
// - getSession() 은 RSC(페이지/레이아웃)에서 쓰고, Route Handler 는 요청 객체 기반 함수를 쓴다.

import 'server-only';
import { createHmac, randomBytes } from 'node:crypto';
import { cookies } from 'next/headers';
import type { NextRequest, NextResponse } from 'next/server';
import { and, eq, gt } from 'drizzle-orm';
import type { DbOrTx } from '@/db/client';
import { adminSession } from '@/db/schema/auth';
import type { SessionInfo } from '../contracts';
import { getServerDeps } from '../deps';

export const SESSION_COOKIE_BASE = 'dart_session';
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
/** last_seen_at 갱신 최소 간격 (쓰기 부하 감소) */
const LAST_SEEN_UPDATE_MS = 5 * 60 * 1000;

/** APP_BASE_URL 이 https 이면 Secure 쿠키 사용 */
export function isSecureBaseUrl(appBaseUrl: string): boolean {
  return appBaseUrl.startsWith('https://');
}

export function sessionCookieName(secure: boolean): string {
  return secure ? `__Host-${SESSION_COOKIE_BASE}` : SESSION_COOKIE_BASE;
}

/** 토큰 → 저장용 해시 (hex 64자) */
export function hashSessionToken(token: string, secret: string): string {
  return createHmac('sha256', secret).update(token, 'utf8').digest('hex');
}

export function isWellFormedToken(token: string | null | undefined): token is string {
  return typeof token === 'string' && TOKEN_RE.test(token);
}

export interface SessionOptions {
  now: Date;
  secret: string;
}

/** 새 세션 생성. 반환된 token 은 쿠키로만 전달한다 */
export async function createSession(
  db: DbOrTx,
  options: SessionOptions & { ttlHours: number },
): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(options.now.getTime() + options.ttlHours * 60 * 60 * 1000);
  await db.insert(adminSession).values({
    tokenHash: hashSessionToken(token, options.secret),
    createdAt: options.now,
    expiresAt,
    lastSeenAt: options.now,
  });
  return { token, expiresAt };
}

/** 토큰이 유효한 세션인지 확인 (만료 전). 유효하면 last_seen_at 을 가끔 갱신한다 */
export async function validateSessionToken(
  db: DbOrTx,
  token: string | null | undefined,
  options: SessionOptions,
): Promise<boolean> {
  if (!isWellFormedToken(token)) return false;
  const tokenHash = hashSessionToken(token, options.secret);
  const [row] = await db
    .select({ lastSeenAt: adminSession.lastSeenAt })
    .from(adminSession)
    .where(and(eq(adminSession.tokenHash, tokenHash), gt(adminSession.expiresAt, options.now)));
  if (!row) return false;
  if (options.now.getTime() - row.lastSeenAt.getTime() > LAST_SEEN_UPDATE_MS) {
    await db
      .update(adminSession)
      .set({ lastSeenAt: options.now })
      .where(eq(adminSession.tokenHash, tokenHash));
  }
  return true;
}

/** 세션 삭제 (로그아웃) */
export async function deleteSession(
  db: DbOrTx,
  token: string | null | undefined,
  secret: string,
): Promise<void> {
  if (!isWellFormedToken(token)) return;
  await db.delete(adminSession).where(eq(adminSession.tokenHash, hashSessionToken(token, secret)));
}

/** 만료된 세션 정리 (워커 스케줄러 tick 과 공유하는 구현) */
export { purgeExpiredSessions } from '@/core/auth/maintenance';

/** 요청 쿠키에서 세션 토큰을 읽는다 */
export function readSessionToken(req: NextRequest, secure: boolean): string | null {
  return req.cookies.get(sessionCookieName(secure))?.value ?? null;
}

export function setSessionCookie(
  res: NextResponse,
  token: string,
  expiresAt: Date,
  secure: boolean,
): void {
  res.cookies.set({
    name: sessionCookieName(secure),
    value: token,
    httpOnly: true,
    sameSite: 'strict',
    secure,
    path: '/',
    expires: expiresAt,
  });
}

export function clearSessionCookie(res: NextResponse, secure: boolean): void {
  res.cookies.set({
    name: sessionCookieName(secure),
    value: '',
    httpOnly: true,
    sameSite: 'strict',
    secure,
    path: '/',
    maxAge: 0,
  });
}

/** Route Handler 용: 요청이 유효한 관리자 세션을 가졌는지 */
export async function isAdminRequest(req: NextRequest): Promise<boolean> {
  const deps = getServerDeps();
  const secure = isSecureBaseUrl(deps.commonEnv().APP_BASE_URL);
  const env = deps.webEnv();
  return validateSessionToken(deps.db, readSessionToken(req, secure), {
    now: deps.clock.now(),
    secret: env.SESSION_SECRET,
  });
}

/**
 * RSC(페이지·레이아웃)용 세션 조회. 설정 오류나 DB 오류가 있으면 방문자로 취급한다 (화면은 읽기 전용).
 */
export async function getSession(): Promise<SessionInfo> {
  // cookies() 는 동적 렌더링 신호를 던질 수 있으므로 try 밖에서 호출한다 (Next 가 가로채야 함)
  const store = await cookies();
  const deps = getServerDeps();
  try {
    const secure = isSecureBaseUrl(deps.commonEnv().APP_BASE_URL);
    const token = store.get(sessionCookieName(secure))?.value ?? null;
    if (!token) return { isAdmin: false };
    const isAdmin = await validateSessionToken(deps.db, token, {
      now: deps.clock.now(),
      secret: deps.webEnv().SESSION_SECRET,
    });
    return { isAdmin };
  } catch (err) {
    deps.logger.warn('session.lookup_failed', { err });
    return { isAdmin: false };
  }
}

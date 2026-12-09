// 로그인 시도 제한: IP 해시당 15분 동안 실패 5회 → 429 (계획 §5 Auth).
// - IP 는 원문을 저장하지 않고 HMAC-SHA256(SESSION_SECRET, ip) 앞 32 hex 만 저장한다.
// - 시도는 검증 전에 실패(success=false)로 먼저 기록하고 성공 시 갱신한다.
//   (동시에 여러 요청이 와도 검증 중인 시도가 집계에 포함된다)
// - 클라이언트 IP 는 TRUSTED_PROXY_HOPS 설정에 따라서만 X-Forwarded-For 에서 읽는다 (clientIp 참고).
//   IP 별 제한은 신뢰하는 프록시로 얻은 실제 IP 에만 적용하고('direct'/'unknown' 은 제외),
//   IP 와 무관한 전역 실패 상한(15분 100회)은 항상 적용한다. 전역 상한에 걸리면 `pnpm auth:clear-throttle` 로 해제한다.

import 'server-only';
import { createHmac } from 'node:crypto';
import { isIP } from 'node:net';
import type { NextRequest } from 'next/server';
import { and, count, eq, gte } from 'drizzle-orm';
import type { DbOrTx } from '@/db/client';
import { loginAttempt } from '@/db/schema/auth';
import { LOGIN_WINDOW_MS } from '@/core/auth/maintenance';

export { LOGIN_WINDOW_MS, purgeOldLoginAttempts } from '@/core/auth/maintenance';
export const LOGIN_MAX_FAILURES_PER_IP = 5;
/** IP 위조로 우회하는 대량 시도를 막는 전역 실패 상한 (15분) */
export const LOGIN_MAX_FAILURES_GLOBAL = 100;

/** 프록시 없이 직접 접속할 때의 고정 키 (모든 클라이언트가 한 버킷을 공유) */
export const DIRECT_CLIENT_KEY = 'direct';
/** 신뢰하는 프록시 설정에서 유효한 IP 를 얻지 못했을 때의 키 */
export const UNKNOWN_CLIENT_KEY = 'unknown';

/**
 * 요청의 클라이언트 IP 키.
 * - trustedProxyHops = 0 (기본): 프록시 헤더(X-Forwarded-For, X-Real-IP)를 전혀 믿지 않고 'direct' 를 쓴다.
 *   (헤더는 클라이언트가 마음대로 위조할 수 있으므로 IP 별 버킷을 우회하는 데 쓰일 수 있다)
 * - trustedProxyHops = N ≥ 1: 앞단의 신뢰하는 프록시 N 개가 X-Forwarded-For 끝에 주소를 덧붙인다고 보고,
 *   오른쪽에서 N 번째 항목을 클라이언트 IP 로 쓴다. 그보다 왼쪽 항목은 클라이언트가 위조할 수 있다.
 *   항목이 부족하거나 IP 형식이 아니면 'unknown'.
 * - X-Real-IP 는 사용하지 않는다.
 */
export function clientIp(req: NextRequest | Request, trustedProxyHops: number): string {
  if (trustedProxyHops <= 0) return DIRECT_CLIENT_KEY;
  const xff = req.headers.get('x-forwarded-for');
  if (!xff) return UNKNOWN_CLIENT_KEY;
  const entries = xff
    .split(',')
    .map((e) => e.trim())
    .filter((e) => e !== '');
  const candidate = entries[entries.length - trustedProxyHops];
  if (candidate === undefined || isIP(candidate) === 0) return UNKNOWN_CLIENT_KEY;
  return candidate;
}

export function hashIp(ip: string, secret: string): string {
  return createHmac('sha256', secret).update(`login-ip:${ip}`, 'utf8').digest('hex').slice(0, 32);
}

export interface ThrottleStatus {
  throttled: boolean;
  /** 어떤 상한에 걸렸는지 (로그용). 걸리지 않았으면 null */
  scope: 'ip' | 'global' | null;
  /** Retry-After 헤더 값(초) */
  retryAfterSec: number;
}

/**
 * IP 별 제한을 적용할 수 있는 클라이언트 키인지.
 * 'direct'(프록시 헤더 무시)와 'unknown'(신뢰할 IP 를 얻지 못함)은 모든 클라이언트가 한 키를 공유하므로
 * IP 별 제한(5회)을 걸면 누구나 실패 5번으로 관리자를 15분간 잠글 수 있다 → 전역 상한만 적용한다.
 */
export function isPerIpThrottleKey(clientKey: string): boolean {
  return clientKey !== DIRECT_CLIENT_KEY && clientKey !== UNKNOWN_CLIENT_KEY;
}

export interface CheckLoginThrottleOptions {
  /** false 면 IP 별 제한을 건너뛰고 전역 상한만 본다 (기본 true). isPerIpThrottleKey 로 정한다 */
  perIp?: boolean;
}

/** 현재 창(15분) 안의 실패 수를 확인한다 */
export async function checkLoginThrottle(
  db: DbOrTx,
  ipHash: string,
  now: Date,
  options: CheckLoginThrottleOptions = {},
): Promise<ThrottleStatus> {
  const since = new Date(now.getTime() - LOGIN_WINDOW_MS);
  const perIpEnabled = options.perIp ?? true;
  const [perIp] = perIpEnabled
    ? await db
        .select({ n: count() })
        .from(loginAttempt)
        .where(
          and(
            eq(loginAttempt.ipHash, ipHash),
            eq(loginAttempt.success, false),
            gte(loginAttempt.attemptedAt, since),
          ),
        )
    : [{ n: 0 }];
  const [global] = await db
    .select({ n: count() })
    .from(loginAttempt)
    .where(and(eq(loginAttempt.success, false), gte(loginAttempt.attemptedAt, since)));
  const scope =
    Number(perIp?.n ?? 0) >= LOGIN_MAX_FAILURES_PER_IP
      ? 'ip'
      : Number(global?.n ?? 0) >= LOGIN_MAX_FAILURES_GLOBAL
        ? 'global'
        : null;
  return {
    throttled: scope !== null,
    scope,
    retryAfterSec: Math.ceil(LOGIN_WINDOW_MS / 1000),
  };
}

/** 검증 전에 실패로 기록한다. 반환: 시도 ID (성공 시 markLoginSucceeded 로 갱신) */
export async function recordPendingLoginAttempt(
  db: DbOrTx,
  ipHash: string,
  now: Date,
): Promise<number> {
  const [row] = await db
    .insert(loginAttempt)
    .values({ ipHash, attemptedAt: now, success: false })
    .returning({ id: loginAttempt.id });
  return row!.id;
}

export async function markLoginSucceeded(db: DbOrTx, attemptId: number): Promise<void> {
  await db.update(loginAttempt).set({ success: true }).where(eq(loginAttempt.id, attemptId));
}

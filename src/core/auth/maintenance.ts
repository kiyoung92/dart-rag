// 관리자 인증 테이블 정리 (admin_session, login_attempt).
// 웹(로그인 라우트)·워커(스케줄러 tick)·운영 스크립트(pnpm auth:clear-throttle)가 함께 쓰므로
// 'server-only' 를 import 하지 않는다 (일반 Node 에서 import 시 예외가 나기 때문).
// 토큰·IP 원문은 다루지 않는다 (DB 에는 해시만 있다).

import { and, eq, gte, lt } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client';
import { adminSession, loginAttempt } from '../../db/schema/auth';

/** 로그인 실패 집계 창 (15분) */
export const LOGIN_WINDOW_MS = 15 * 60 * 1000;
/** 로그인 시도 기록 보존 기간 (하루) */
export const LOGIN_ATTEMPT_RETENTION_MS = 24 * 60 * 60 * 1000;

/** 만료된 세션 정리. 반환: 삭제 수 */
export async function purgeExpiredSessions(db: DbOrTx, now: Date): Promise<number> {
  const res = await db.delete(adminSession).where(lt(adminSession.expiresAt, now));
  return res.rowCount ?? 0;
}

/** 보존 기간(하루)이 지난 로그인 시도 기록 정리. 반환: 삭제 수 */
export async function purgeOldLoginAttempts(db: DbOrTx, now: Date): Promise<number> {
  const res = await db
    .delete(loginAttempt)
    .where(lt(loginAttempt.attemptedAt, new Date(now.getTime() - LOGIN_ATTEMPT_RETENTION_MS)));
  return res.rowCount ?? 0;
}

export interface ClearFailedLoginAttemptsOptions {
  now: Date;
  /** true 면 창과 무관하게 모든 실패 기록을 지운다 (기본: 현재 15분 창만) */
  all?: boolean;
}

/**
 * 비상 해제: 실패한 로그인 시도 기록을 지워 IP·전역 제한을 즉시 풀어 준다.
 * 성공 기록은 남긴다. 반환: 삭제 수
 */
export async function clearFailedLoginAttempts(
  db: DbOrTx,
  options: ClearFailedLoginAttemptsOptions,
): Promise<number> {
  const failed = eq(loginAttempt.success, false);
  const where = options.all
    ? failed
    : and(failed, gte(loginAttempt.attemptedAt, new Date(options.now.getTime() - LOGIN_WINDOW_MS)));
  const res = await db.delete(loginAttempt).where(where);
  return res.rowCount ?? 0;
}

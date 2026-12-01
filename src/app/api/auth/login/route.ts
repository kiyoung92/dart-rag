// POST /api/auth/login — 관리자 로그인 (성공: 204 + 세션 쿠키)
// 오류: 400 invalid_input, 401 invalid_credentials, 403 forbidden(교차 출처 또는 X-Requested-With 누락),
//       429 too_many_attempts (신뢰 프록시로 얻은 IP 당 15분 5회 실패 또는 전역 15분 100회), 503 server_busy (동시 검증 한도)
import type { NextRequest } from 'next/server';
import { z } from 'zod';
import {
  MAX_PASSWORD_LENGTH,
  PasswordVerifierBusyError,
  verifyAdminCredentials,
  withVerifierSlot,
} from '@/server/auth/password';
import { assertSameOrigin } from '@/server/auth/require-admin';
import {
  createSession,
  isSecureBaseUrl,
  purgeExpiredSessions,
  setSessionCookie,
} from '@/server/auth/session';
import {
  checkLoginThrottle,
  clientIp,
  hashIp,
  isPerIpThrottleKey,
  markLoginSucceeded,
  purgeOldLoginAttempts,
  recordPendingLoginAttempt,
} from '@/server/auth/throttle';
import { errorResponse, noContent, parseJsonBody, runRoute } from '@/server/http';

const loginSchema = z
  .object({
    username: z.string().min(1).max(64),
    password: z.string().min(1).max(MAX_PASSWORD_LENGTH),
  })
  .strict();

export async function POST(req: NextRequest) {
  return runRoute(async ({ db, clock, logger, webEnv, commonEnv }) => {
    const env = webEnv();
    const secure = isSecureBaseUrl(commonEnv().APP_BASE_URL);
    assertSameOrigin(req);
    const body = await parseJsonBody(req, loginSchema);

    const clientKey = clientIp(req, env.TRUSTED_PROXY_HOPS);
    const ipHash = hashIp(clientKey, env.SESSION_SECRET);
    // 'direct'/'unknown' 은 모든 클라이언트가 공유하는 키이므로 IP 별 제한 없이 전역 상한만 적용한다
    const throttle = await checkLoginThrottle(db, ipHash, clock.now(), {
      perIp: isPerIpThrottleKey(clientKey),
    });
    if (throttle.throttled) {
      // scope=global 이면 IP 와 무관한 전역 상한 — 관리자는 `pnpm auth:clear-throttle` 로 해제할 수 있다
      logger.warn('auth.login_throttled', { scope: throttle.scope });
      return errorResponse(
        429,
        'too_many_attempts',
        '로그인 시도가 너무 많습니다. 15분 후 다시 시도하세요.',
        { 'Retry-After': String(throttle.retryAfterSec) },
      );
    }

    let ok: boolean;
    try {
      ok = await withVerifierSlot(async () => {
        const attemptId = await recordPendingLoginAttempt(db, ipHash, clock.now());
        const valid = await verifyAdminCredentials(env, body.username, body.password);
        if (valid) await markLoginSucceeded(db, attemptId);
        return valid;
      });
    } catch (err) {
      if (err instanceof PasswordVerifierBusyError) {
        return errorResponse(503, 'server_busy', '요청이 많습니다. 잠시 후 다시 시도하세요.', {
          'Retry-After': '5',
        });
      }
      throw err;
    }

    if (!ok) {
      logger.warn('auth.login_failed');
      return errorResponse(401, 'invalid_credentials', '아이디 또는 비밀번호가 올바르지 않습니다.');
    }

    const now = clock.now();
    const { token, expiresAt } = await createSession(db, {
      now,
      ttlHours: env.SESSION_TTL_HOURS,
      secret: env.SESSION_SECRET,
    });
    // 오래된 세션·시도 기록 정리 (실패해도 로그인은 성공)
    await Promise.all([purgeExpiredSessions(db, now), purgeOldLoginAttempts(db, now)]).catch(
      (err: unknown) => logger.warn('auth.purge_failed', { err }),
    );
    logger.info('auth.login_succeeded');
    const res = noContent();
    setSessionCookie(res, token, expiresAt, secure);
    return res;
  });
}

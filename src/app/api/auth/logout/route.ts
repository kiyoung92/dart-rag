// POST /api/auth/logout — 세션 삭제 + 쿠키 제거 (세션이 없어도 204)
import type { NextRequest } from 'next/server';
import { assertSameOrigin } from '@/server/auth/require-admin';
import {
  clearSessionCookie,
  deleteSession,
  isSecureBaseUrl,
  readSessionToken,
} from '@/server/auth/session';
import { noContent, runRoute } from '@/server/http';

export async function POST(req: NextRequest) {
  return runRoute(async ({ db, webEnv, commonEnv }) => {
    assertSameOrigin(req);
    const secure = isSecureBaseUrl(commonEnv().APP_BASE_URL);
    await deleteSession(db, readSessionToken(req, secure), webEnv().SESSION_SECRET);
    const res = noContent();
    clearSessionCookie(res, secure);
    return res;
  });
}

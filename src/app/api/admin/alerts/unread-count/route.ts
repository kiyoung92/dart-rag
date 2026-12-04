// GET /api/admin/alerts/unread-count — 읽지 않은 알림 수 (관리자 전용, M4 D4: 읽음 상태는 관리자에게만 공개)
// 응답 200 { count }. 오류: 401, 403. GET 이므로 요청 상한(admin.mutation)을 소비하지 않는다 (60초 배지 폴링)
import type { NextRequest } from 'next/server';
import { requireAdmin } from '@/server/auth/require-admin';
import type { UnreadCountResponse } from '@/server/contracts';
import { jsonResponse, runRoute } from '@/server/http';
import { getUnreadCount } from '@/server/queries/alerts';

export async function GET(req: NextRequest) {
  return runRoute(async ({ db }) => {
    await requireAdmin(req);
    const body: UnreadCountResponse = { count: await getUnreadCount(db) };
    return jsonResponse(body);
  });
}

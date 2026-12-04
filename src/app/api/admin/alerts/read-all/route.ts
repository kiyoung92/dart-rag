// POST /api/admin/alerts/read-all — 읽지 않은 알림 일괄 읽음 처리 (관리자, X-Requested-With: fetch 필요)
// 본문 생략 가능 또는 { upToId?: 양의 정수 } — upToId 를 주면 id <= upToId 만 처리 (화면을 본 뒤 도착한 알림 제외)
// 응답 200 { updated }. 오류: 400 invalid_input, 401, 403, 429 rate_limited (admin.mutation 1회 소비)
import type { NextRequest } from 'next/server';
import { markAllAlertsRead } from '@/server/alerts';
import { requireAdmin } from '@/server/auth/require-admin';
import type { MarkAllReadResponse } from '@/server/contracts';
import {
  jsonResponse,
  markAllReadBodySchema,
  parseOptionalJsonBody,
  runRoute,
} from '@/server/http';

export async function POST(req: NextRequest) {
  return runRoute(async ({ db, clock, logger }) => {
    await requireAdmin(req);
    const { upToId } = await parseOptionalJsonBody(req, markAllReadBodySchema);
    const updated = await markAllAlertsRead(db, clock.now(), upToId);
    logger.info('alerts.marked_all_read', { count: updated });
    const body: MarkAllReadResponse = { updated };
    return jsonResponse(body);
  });
}

// POST /api/admin/alerts/{id}/read — 알림 1건 읽음 처리 (관리자, X-Requested-With: fetch 필요)
// 본문 없음. 응답 204 (멱등 — 이미 읽었으면 처음 읽은 시각 유지).
// 오류: 400 invalid_input (잘못된 ID), 401, 403, 404 not_found, 429 rate_limited (admin.mutation 1회 소비)
import type { NextRequest } from 'next/server';
import { markAlertRead } from '@/server/alerts';
import { requireAdmin } from '@/server/auth/require-admin';
import { HttpError, alertIdParamSchema, noContent, runRoute } from '@/server/http';

type RouteContext = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, { params }: RouteContext) {
  return runRoute(async ({ db, clock, logger }) => {
    await requireAdmin(req);
    const parsed = alertIdParamSchema.safeParse((await params).id);
    if (!parsed.success) {
      throw new HttpError(400, 'invalid_input', '알림 ID 는 1 이상의 정수여야 합니다.');
    }
    const alertId = parsed.data;
    if (!(await markAlertRead(db, alertId, clock.now()))) {
      throw new HttpError(404, 'not_found', '알림을 찾을 수 없습니다.');
    }
    logger.info('alerts.marked_read', { alertId });
    return noContent();
  });
}

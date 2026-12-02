// POST /api/admin/workspace/companies — 관심 회사 추가 (관리자, AC3). 백필 작업이 함께 등록된다.
// 요청 { corpCode }, 응답 201 WorkspaceDTO (새 구성원의 대량보유 알림은 기본값 꺼짐)
// 오류: 400, 401, 403, 404 corp_not_found, 409 already_watched, 409 watchlist_limit_reached, 409 conflict
import type { NextRequest } from 'next/server';
import { addCompany } from '@/core/workspace/service';
import { requireAdmin } from '@/server/auth/require-admin';
import { corpCodeBodySchema, jsonResponse, parseJsonBody, runRoute } from '@/server/http';
import { getWorkspace } from '@/server/queries/workspace';

export async function POST(req: NextRequest) {
  return runRoute(async ({ db, clock, logger }) => {
    await requireAdmin(req);
    const { corpCode } = await parseJsonBody(req, corpCodeBodySchema);
    const result = await addCompany(db, corpCode, { now: clock.now(), actor: 'admin' });
    logger.info('workspace.company_added', { corpCode, memberId: result.memberId });
    return jsonResponse(await getWorkspace(db), 201);
  });
}

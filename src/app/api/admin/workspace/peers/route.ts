// POST /api/admin/workspace/peers — 경쟁사 추가 (관리자, AC3). 백필 작업이 함께 등록된다.
// 요청 { corpCode }, 응답 201 WorkspaceDTO
// 오류: 400, 401, 403, 404 corp_not_found, 409 duplicate_peer, 409 is_our_company, 409 peer_limit_reached
import type { NextRequest } from 'next/server';
import { addPeer } from '@/core/workspace/service';
import { requireAdmin } from '@/server/auth/require-admin';
import { corpCodeBodySchema, jsonResponse, parseJsonBody, runRoute } from '@/server/http';
import { getWorkspace } from '@/server/queries/workspace';

export async function POST(req: NextRequest) {
  return runRoute(async ({ db, clock, logger }) => {
    await requireAdmin(req);
    const { corpCode } = await parseJsonBody(req, corpCodeBodySchema);
    const result = await addPeer(db, corpCode, { now: clock.now(), actor: 'admin' });
    logger.info('workspace.peer_added', { corpCode, memberId: result.memberId });
    return jsonResponse(await getWorkspace(db), 201);
  });
}

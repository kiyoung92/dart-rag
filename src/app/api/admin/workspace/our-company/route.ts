// PUT /api/admin/workspace/our-company — 우리 회사 지정/교체 (관리자, AC3, AC32)
// 요청 { corpCode }, 응답 200 WorkspaceDTO
// 오류: 400, 401, 403, 404 corp_not_found, 409 is_current_peer, 409 already_our_company
import type { NextRequest } from 'next/server';
import { setOurCompany } from '@/core/workspace/service';
import { requireAdmin } from '@/server/auth/require-admin';
import { corpCodeBodySchema, jsonResponse, parseJsonBody, runRoute } from '@/server/http';
import { getWorkspace } from '@/server/queries/workspace';

export async function PUT(req: NextRequest) {
  return runRoute(async ({ db, clock, logger }) => {
    await requireAdmin(req);
    const { corpCode } = await parseJsonBody(req, corpCodeBodySchema);
    const result = await setOurCompany(db, corpCode, { now: clock.now(), actor: 'admin' });
    logger.info('workspace.our_company_set', {
      corpCode,
      memberId: result.memberId,
      endedMemberId: result.endedMemberId,
    });
    return jsonResponse(await getWorkspace(db));
  });
}

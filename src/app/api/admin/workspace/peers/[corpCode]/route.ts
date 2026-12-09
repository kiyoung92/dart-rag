// DELETE /api/admin/workspace/peers/{corpCode} — 경쟁사 제거 (관리자, 이력 보존)
// 응답 200 WorkspaceDTO. 오류: 400, 401, 403, 404 not_a_peer
import type { NextRequest } from 'next/server';
import { removePeer } from '@/core/workspace/service';
import { requireAdmin } from '@/server/auth/require-admin';
import { HttpError, corpCodeSchema, jsonResponse, runRoute } from '@/server/http';
import { getWorkspace } from '@/server/queries/workspace';

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ corpCode: string }> },
) {
  return runRoute(async ({ db, clock, logger }) => {
    await requireAdmin(req);
    const parsed = corpCodeSchema.safeParse((await params).corpCode);
    if (!parsed.success) {
      throw new HttpError(400, 'invalid_input', '회사 코드(corp_code)는 8자리 숫자여야 합니다.');
    }
    const result = await removePeer(db, parsed.data, { now: clock.now(), actor: 'admin' });
    logger.info('workspace.peer_removed', {
      corpCode: parsed.data,
      endedMemberId: result.endedMemberId,
    });
    return jsonResponse(await getWorkspace(db));
  });
}

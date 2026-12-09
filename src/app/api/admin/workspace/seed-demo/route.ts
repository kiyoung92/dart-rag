// POST /api/admin/workspace/seed-demo — 데모 워크스페이스 구성 (관리자)
// 응답 200 { workspace, resolved, unresolved }. 오류: 401, 403, 409 workspace_not_empty, 412 master_empty
import type { NextRequest } from 'next/server';
import { seedDemoWorkspace } from '@/core/workspace/demo-seed';
import { requireAdmin } from '@/server/auth/require-admin';
import type { SeedDemoResponse } from '@/server/contracts';
import { jsonResponse, runRoute } from '@/server/http';
import { getWorkspace } from '@/server/queries/workspace';

export async function POST(req: NextRequest) {
  return runRoute(async ({ db, clock, logger }) => {
    await requireAdmin(req);
    const result = await seedDemoWorkspace(db, { now: clock.now(), actor: 'admin' });
    logger.info('workspace.demo_seeded', {
      resolved: result.resolved.length,
      unresolved: result.unresolved.length,
    });
    const body: SeedDemoResponse = { workspace: await getWorkspace(db), ...result };
    return jsonResponse(body);
  });
}

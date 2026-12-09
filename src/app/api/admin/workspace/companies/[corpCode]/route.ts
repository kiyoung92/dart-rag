// /api/admin/workspace/companies/{corpCode} — 관심 회사 단건 변경 (관리자)
// DELETE: 관심 회사 제외 (이력 보존). 응답 200 WorkspaceDTO. 오류: 400, 401, 403, 404 not_watched
// PATCH : 5% 대량보유 알림 켜기/끄기. 요청 { largeHoldingAlert: boolean }, 응답 200 WorkspaceDTO (같은 값이면 쓰지 않음)
//         오류: 400, 401, 403, 404 not_watched
import type { NextRequest } from 'next/server';
import { removeCompany, setLargeHoldingAlert } from '@/core/workspace/service';
import { requireAdmin } from '@/server/auth/require-admin';
import {
  HttpError,
  corpCodeSchema,
  jsonResponse,
  largeHoldingAlertBodySchema,
  parseJsonBody,
  runRoute,
} from '@/server/http';
import { getWorkspace } from '@/server/queries/workspace';

type RouteContext = { params: Promise<{ corpCode: string }> };

async function parseCorpCodeParam(params: RouteContext['params']): Promise<string> {
  const parsed = corpCodeSchema.safeParse((await params).corpCode);
  if (!parsed.success) {
    throw new HttpError(400, 'invalid_input', '회사 코드(corp_code)는 8자리 숫자여야 합니다.');
  }
  return parsed.data;
}

export async function DELETE(req: NextRequest, { params }: RouteContext) {
  return runRoute(async ({ db, clock, logger }) => {
    await requireAdmin(req);
    const corpCode = await parseCorpCodeParam(params);
    const result = await removeCompany(db, corpCode, { now: clock.now(), actor: 'admin' });
    logger.info('workspace.company_removed', { corpCode, endedMemberId: result.endedMemberId });
    return jsonResponse(await getWorkspace(db));
  });
}

export async function PATCH(req: NextRequest, { params }: RouteContext) {
  return runRoute(async ({ db, clock, logger }) => {
    await requireAdmin(req);
    const corpCode = await parseCorpCodeParam(params);
    const { largeHoldingAlert } = await parseJsonBody(req, largeHoldingAlertBodySchema);
    const result = await setLargeHoldingAlert(db, corpCode, largeHoldingAlert, {
      now: clock.now(),
      actor: 'admin',
    });
    if (result.changed) {
      logger.info('workspace.large_holding_alert_set', {
        corpCode,
        memberId: result.memberId,
        enabled: largeHoldingAlert,
      });
    }
    return jsonResponse(await getWorkspace(db));
  });
}

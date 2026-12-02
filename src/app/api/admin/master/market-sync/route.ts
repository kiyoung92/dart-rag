// POST /api/admin/master/market-sync — 시장 구분(corp_cls) 일괄 갱신 작업 등록 (관리자, MK3).
// 웹은 작업을 등록만 하고 OpenDART 호출(list.json 시장 전체, company.json)은 워커가 한다.
// 응답 202 { jobId }. 오류: 401, 403, 409 already_running (대기/실행 중 작업 있음)
import type { NextRequest } from 'next/server';
import { enqueueJob } from '@/core/jobs/queues';
import { requireAdmin } from '@/server/auth/require-admin';
import type { JobAcceptedResponse } from '@/server/contracts';
import { HttpError, jsonResponse, runRoute } from '@/server/http';

export async function POST(req: NextRequest) {
  return runRoute(async ({ db, clock, logger }) => {
    await requireAdmin(req);
    const result = await enqueueJob(
      db,
      'master.market_sync',
      { reason: 'manual' },
      { now: clock.now() },
    );
    if (result.deduped || result.id === null) {
      throw new HttpError(
        409,
        'already_running',
        '시장 구분 갱신이 이미 대기 중이거나 실행 중입니다.',
      );
    }
    logger.info('master.market_sync_enqueued', { jobId: result.id, reason: 'manual' });
    const body: JobAcceptedResponse = { jobId: result.id };
    return jsonResponse(body, 202);
  });
}

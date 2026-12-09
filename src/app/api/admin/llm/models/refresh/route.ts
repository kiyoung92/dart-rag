// POST /api/admin/llm/models/refresh — Ollama 모델 목록 새로고침 작업 등록 (관리자, LS3)
// 웹은 작업을 등록만 하고 Ollama 호출(/api/tags, /api/show)은 워커가 env OLLAMA_BASE_URL 로 한다.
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
      'llm.models_refresh',
      { reason: 'manual' },
      { now: clock.now() },
    );
    if (result.deduped || result.id === null) {
      throw new HttpError(
        409,
        'already_running',
        '모델 목록 새로고침이 이미 대기 중이거나 실행 중입니다.',
      );
    }
    logger.info('llm.models_refresh_enqueued', { jobId: result.id });
    const body: JobAcceptedResponse = { jobId: result.id };
    return jsonResponse(body, 202);
  });
}

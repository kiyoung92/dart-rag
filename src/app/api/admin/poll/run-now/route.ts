// POST /api/admin/poll/run-now — 즉시 폴링 작업 등록 (관리자, M6, X-Requested-With: fetch 필요)
// 본문 없음 (보내도 무시). 웹은 작업을 등록만 하고 OpenDART 호출은 워커가 한다.
// 응답 202 { jobId }. 오류 순서: 401 → 403 → 429 rate_limited (admin.mutation 1회 소비)
//   → 423 dart_halted (OpenDART 호출 중단 중) → 409 already_running (폴링 대기/실행 중)
// 성공 시 감사 기록 'poll.run_now' 1행 (작업 등록과 같은 트랜잭션)
import type { NextRequest } from 'next/server';
import { requireAdmin } from '@/server/auth/require-admin';
import type { JobAcceptedResponse } from '@/server/contracts';
import { HttpError, jsonResponse, runRoute } from '@/server/http';
import { enqueueManualPoll } from '@/server/system';

export async function POST(req: NextRequest) {
  return runRoute(async ({ db, clock, logger }) => {
    await requireAdmin(req);
    const result = await enqueueManualPoll(db, clock.now(), 'admin');
    if (result === 'halted') {
      throw new HttpError(
        423,
        'dart_halted',
        'OpenDART 호출이 중단된 상태라 지금 폴링할 수 없습니다. 중단이 풀린 뒤 다시 시도하세요.',
      );
    }
    if (result === 'already_running') {
      throw new HttpError(409, 'already_running', '폴링이 이미 대기 중이거나 실행 중입니다.');
    }
    logger.info('poll.run_now_enqueued', { jobId: result.jobId });
    const body: JobAcceptedResponse = { jobId: result.jobId };
    return jsonResponse(body, 202);
  });
}

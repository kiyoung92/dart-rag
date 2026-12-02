// POST /api/admin/llm/providers/{provider}/test — 연결 테스트 작업 등록 (관리자, LS7)
// 웹은 작업을 등록만 하고 제공자 호출은 워커가 한다. 페이로드는 { provider } 뿐 (키 없음).
// 응답 202 { jobId }. 오류: 401, 403, 404 not_found (알 수 없는 제공자),
//       409 already_running (같은 제공자의 테스트가 대기/실행 중)
import type { NextRequest } from 'next/server';
import { enqueueJob } from '@/core/jobs/queues';
import { ensureProviderRow } from '@/core/llm-settings/repository';
import { isLlmProviderId } from '@/lib/llm-settings';
import { requireAdmin } from '@/server/auth/require-admin';
import type { JobAcceptedResponse } from '@/server/contracts';
import { HttpError, jsonResponse, runRoute } from '@/server/http';

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ provider: string }> },
) {
  return runRoute(async ({ db, clock, logger }) => {
    await requireAdmin(req);
    const provider = (await params).provider;
    if (!isLlmProviderId(provider)) {
      throw new HttpError(404, 'not_found', '알 수 없는 LLM 제공자입니다.');
    }
    const now = clock.now();
    // 워커가 revision 가드로 결과를 쓸 수 있도록 제공자 행을 먼저 만들고 같은 트랜잭션에서 등록한다
    const result = await db.transaction(async (tx) => {
      await ensureProviderRow(tx, provider, now);
      return enqueueJob(tx, 'llm.connection_test', { provider }, { now });
    });
    if (result.deduped || result.id === null) {
      throw new HttpError(
        409,
        'already_running',
        '이 제공자의 연결 테스트가 이미 대기 중이거나 실행 중입니다.',
      );
    }
    logger.info('llm.connection_test_enqueued', { provider, jobId: result.id });
    const body: JobAcceptedResponse = { jobId: result.id };
    return jsonResponse(body, 202);
  });
}

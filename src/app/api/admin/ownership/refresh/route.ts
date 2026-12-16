// POST /api/admin/ownership/refresh — 관심 회사 1곳의 지분·주주 데이터 갱신 작업 등록 (관리자, P4-M1).
// 웹은 작업을 등록만 하고 OpenDART 호출은 워커가 한다.
// 요청 { corpCode }. 활성 관심 회사여야 한다 (이전 관심 회사·관심 회사가 아닌 회사는 404).
// 페이로드 { corpCode, reason: 'manual', requestedAt } → 그 회사의 지분 항목 전체를 다시 조회한다.
// 응답 202 { jobId }. 오류: 401, 403, 429 → 400 invalid_input → 404 not_watched (활성 관심 회사가 아님)
// → 409 already_running (이 회사의 ownership.refresh 대기/실행 중, 두 번째 작업을 만들지 않는다).
// halt 중에도 등록한다 (423 없음, 작업이 보류로 기록되고 해제 후 스케줄러가 같은 요청 시각으로 다시 등록한다). 감사 기록 없음 (전체 재무제표 불러오기와 같은 방식, ADR-095).
import { sql } from 'drizzle-orm';
import type { NextRequest } from 'next/server';
import { enqueueJob } from '@/core/jobs/queues';
import { requireAdmin } from '@/server/auth/require-admin';
import {
  OWNERSHIP_REFRESH_ALREADY_RUNNING_MESSAGE,
  OWNERSHIP_REFRESH_NOT_WATCHED_MESSAGE,
  type JobAcceptedResponse,
} from '@/server/contracts';
import {
  corpCodeBodySchema,
  HttpError,
  jsonResponse,
  parseJsonBody,
  runRoute,
} from '@/server/http';

export async function POST(req: NextRequest) {
  return runRoute(async ({ db, clock, logger }) => {
    await requireAdmin(req);
    const { corpCode } = await parseJsonBody(req, corpCodeBodySchema);
    // 활성 관심 회사만 갱신한다 (이전 관심 회사·관심 회사가 아닌 회사는 404)
    const res = await db.execute(
      sql`SELECT EXISTS (
        SELECT 1 FROM workspace_member WHERE corp_code = ${corpCode} AND effective_to IS NULL
      ) AS present`,
    );
    if ((res.rows[0] as { present?: unknown } | undefined)?.present !== true) {
      throw new HttpError(404, 'not_watched', OWNERSHIP_REFRESH_NOT_WATCHED_MESSAGE);
    }
    // 활성 작업은 회사별 dedupe 키(부분 유니크 인덱스)로 최대 1건이다. 동시 요청·스윕과 겹쳐도 한쪽만 등록된다
    const result = await enqueueJob(
      db,
      'ownership.refresh',
      { corpCode, reason: 'manual', requestedAt: clock.now().toISOString() },
      { now: clock.now() },
    );
    if (result.deduped || result.id === null) {
      throw new HttpError(409, 'already_running', OWNERSHIP_REFRESH_ALREADY_RUNNING_MESSAGE);
    }
    logger.info('ownership.enqueued', { jobId: result.id, corpCode, reason: 'manual' });
    const body: JobAcceptedResponse = { jobId: result.id };
    return jsonResponse(body, 202);
  });
}

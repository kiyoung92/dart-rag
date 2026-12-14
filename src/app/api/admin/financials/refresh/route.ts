// POST /api/admin/financials/refresh — 재무 주요계정 일괄 적재 작업 등록 (관리자, P3-M1 "재무 데이터 지금 갱신").
// 웹은 작업을 등록만 하고 OpenDART 호출(fnlttMultiAcnt.json)은 워커가 한다.
// 페이로드 { reason: 'manual', requestedAt } → 최근 2개 회계연도와 실패 배치가 남은 연도를 바로 다시 실행하고
// 미완료·미적재 연도도 처리한다. requestedAt(요청 시각) 이후에 완료한 기간은 양보 후 재실행에서 다시 하지 않는다.
// 응답 202 { jobId }. 오류: 401, 403, 429 → 412 master_empty (상장사가 있는 회사 마스터 없음)
// → 409 already_running (fin.bulk_load 대기/실행 중, 두 번째 작업을 만들지 않는다)
import { sql } from 'drizzle-orm';
import type { NextRequest } from 'next/server';
import { enqueueJob } from '@/core/jobs/queues';
import { requireAdmin } from '@/server/auth/require-admin';
import {
  FIN_REFRESH_ALREADY_RUNNING_MESSAGE,
  FIN_REFRESH_MASTER_EMPTY_MESSAGE,
  type JobAcceptedResponse,
} from '@/server/contracts';
import { HttpError, jsonResponse, runRoute } from '@/server/http';

export async function POST(req: NextRequest) {
  return runRoute(async ({ db, clock, logger }) => {
    await requireAdmin(req);
    // 적재 대상(상장사)이 없으면 작업을 만들지 않는다
    const res = await db.execute(
      sql`SELECT EXISTS (SELECT 1 FROM corp WHERE stock_code IS NOT NULL) AS present`,
    );
    if ((res.rows[0] as { present?: unknown } | undefined)?.present !== true) {
      throw new HttpError(412, 'master_empty', FIN_REFRESH_MASTER_EMPTY_MESSAGE);
    }
    // 활성 작업은 dedupe 키(부분 유니크 인덱스)로 최대 1건이다. 동시 요청도 한쪽만 등록된다
    const result = await enqueueJob(
      db,
      'fin.bulk_load',
      { reason: 'manual', requestedAt: clock.now().toISOString() },
      { now: clock.now() },
    );
    if (result.deduped || result.id === null) {
      throw new HttpError(409, 'already_running', FIN_REFRESH_ALREADY_RUNNING_MESSAGE);
    }
    logger.info('fin_bulk.enqueued', { jobId: result.id, reason: 'manual' });
    const body: JobAcceptedResponse = { jobId: result.id };
    return jsonResponse(body, 202);
  });
}

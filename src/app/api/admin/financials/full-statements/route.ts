// POST /api/admin/financials/full-statements — 회사 1곳의 전체 재무제표 조회 작업 등록 (관리자, P3-M3 "전체 재무제표 불러오기").
// 웹은 작업을 등록만 하고 OpenDART 호출(fnlttSinglAcntAll.json)은 워커가 한다.
// 요청 { corpCode }. 관심 회사가 아니어도 상장사(stock_code 있음)면 된다.
// 페이로드 { corpCode, reason: 'manual', requestedAt } → 그 회사의 연도 창 전체(최대 10회 호출)를 다시 조회한다.
// 응답 202 { jobId }. 오류: 401, 403, 429 → 400 invalid_input → 404 corp_not_found (상장사가 아님 또는 없음)
// → 409 already_running (이 회사의 fin.fetch_full 대기/실행 중, 두 번째 작업을 만들지 않는다).
// halt 중에도 등록한다 (423 없음). 감사 기록 없음 (재무 데이터 갱신 버튼과 같은 방식, ADR-095).
import { sql } from 'drizzle-orm';
import type { NextRequest } from 'next/server';
import { enqueueJob } from '@/core/jobs/queues';
import { requireAdmin } from '@/server/auth/require-admin';
import {
  FIN_FULL_FETCH_ALREADY_RUNNING_MESSAGE,
  FIN_FULL_FETCH_NOT_FOUND_MESSAGE,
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
    // 상장사만 조회한다 (회사 마스터에 없거나 비상장이면 404)
    const res = await db.execute(
      sql`SELECT EXISTS (
        SELECT 1 FROM corp WHERE corp_code = ${corpCode} AND stock_code IS NOT NULL
      ) AS present`,
    );
    if ((res.rows[0] as { present?: unknown } | undefined)?.present !== true) {
      throw new HttpError(404, 'corp_not_found', FIN_FULL_FETCH_NOT_FOUND_MESSAGE);
    }
    // 활성 작업은 회사별 dedupe 키(부분 유니크 인덱스)로 최대 1건이다. 동시 요청도 한쪽만 등록된다
    const result = await enqueueJob(
      db,
      'fin.fetch_full',
      { corpCode, reason: 'manual', requestedAt: clock.now().toISOString() },
      { now: clock.now() },
    );
    if (result.deduped || result.id === null) {
      throw new HttpError(409, 'already_running', FIN_FULL_FETCH_ALREADY_RUNNING_MESSAGE);
    }
    logger.info('fin_full.enqueued', { jobId: result.id, corpCode, reason: 'manual' });
    const body: JobAcceptedResponse = { jobId: result.id };
    return jsonResponse(body, 202);
  });
}

// POST /api/admin/reports/{reportId}/reindex — 색인 실패 사업보고서 재색인 등록 (관리자, P2-M2·P2-19, X-Requested-With: fetch 필요)
// 본문 없음 (보내도 무시). 웹은 작업을 등록만 하고 임베딩 호출은 워커가 한다.
// 응답 202 { jobId }. 오류 순서: 401 → 403 → 429 rate_limited (admin.mutation 1회 소비)
//   → 400 invalid_input (reportId 가 양의 정수가 아님) → 404 not_found (보고서 없음)
//   → 409 already_indexing (색인 대기·진행 중) → 409 not_retryable (ready·원문 대기·대체됨·원문 미수집)
// 성공 시 감사 기록 'report.reindex' 1행 (작업 등록과 같은 트랜잭션, 대상 rcept_no)
import type { NextRequest } from 'next/server';
import { requireAdmin } from '@/server/auth/require-admin';
import type { JobAcceptedResponse } from '@/server/contracts';
import { HttpError, jsonResponse, runRoute } from '@/server/http';
import { enqueueReportReindex, reportIdParamSchema } from '@/server/reports';

type RouteContext = { params: Promise<{ reportId: string }> };

export async function POST(req: NextRequest, { params }: RouteContext) {
  return runRoute(async ({ db, clock, logger }) => {
    await requireAdmin(req);
    const parsed = reportIdParamSchema.safeParse((await params).reportId);
    if (!parsed.success) {
      throw new HttpError(400, 'invalid_input', '보고서 ID 는 1 이상의 정수여야 합니다.');
    }
    const reportId = parsed.data;
    const result = await enqueueReportReindex(db, clock.now(), 'admin', reportId);
    if (result.kind === 'not_found') {
      throw new HttpError(404, 'not_found', '사업보고서를 찾을 수 없습니다.');
    }
    if (result.kind === 'already_indexing') {
      throw new HttpError(
        409,
        'already_indexing',
        '이 사업보고서는 이미 색인 대기 중이거나 색인 중입니다.',
      );
    }
    if (result.kind === 'not_retryable') {
      throw new HttpError(
        409,
        'not_retryable',
        '색인에 실패한 현재 사업보고서만 다시 색인할 수 있습니다 (원문 수집 완료 필요).',
      );
    }
    logger.info('report.reindex_enqueued', { reportId, jobId: result.jobId });
    const body: JobAcceptedResponse = { jobId: result.jobId };
    return jsonResponse(body, 202);
  });
}

// DELETE /api/admin/qa/questions/{questionId} — 사업보고서 질문 삭제 (관리자, P2-M3·D1, X-Requested-With: fetch 필요)
// 본문 없음. 응답 204. 오류 순서: 401 → 403 → 429 rate_limited (admin.mutation 1회 소비)
//   → 400 invalid_input (questionId 가 양의 정수가 아님) → 404 not_found
//   → 409 question_pending (답변 생성 중 — generating 은 지울 수 없음)
// 질문·답변 문장·인용을 지우고 llm_call 원장 행은 남긴다. 감사 기록 'qa.question_delete' (대상 rcept_no, 질문 원문 없음).
// queued 질문도 지울 수 있다 (등록된 작업은 가져갈 행이 없어 외부 호출 없이 끝난다).
import type { NextRequest } from 'next/server';
import { requireAdmin } from '@/server/auth/require-admin';
import { HttpError, noContent, runRoute } from '@/server/http';
import { deleteQaQuestion, questionIdParamSchema } from '@/server/qa';

type RouteContext = { params: Promise<{ questionId: string }> };

export async function DELETE(req: NextRequest, { params }: RouteContext) {
  return runRoute(async ({ db, clock, logger }) => {
    await requireAdmin(req);
    const parsed = questionIdParamSchema.safeParse((await params).questionId);
    if (!parsed.success) {
      throw new HttpError(400, 'invalid_input', '질문 ID 는 1 이상의 정수여야 합니다.');
    }
    const questionId = parsed.data;
    const result = await deleteQaQuestion(db, clock.now(), 'admin', questionId);
    if (result.kind === 'not_found') {
      throw new HttpError(404, 'not_found', '질문을 찾을 수 없습니다.');
    }
    if (result.kind === 'question_pending') {
      throw new HttpError(
        409,
        'question_pending',
        '답변을 생성 중인 질문은 삭제할 수 없습니다. 완료된 뒤 삭제하세요.',
      );
    }
    logger.info('qa.question_deleted', { questionId });
    return noContent();
  });
}

// POST /api/admin/qa/questions — 사업보고서 질문 등록 (관리자, P2-M3·P2-9·P2-10·P2-11, X-Requested-With: fetch 필요)
// 본문 { reportId, question } (application/json, 16 KB 이하). 웹은 질문과 작업을 등록만 하고 임베딩·LLM 호출은 워커가 한다.
// 응답 202 { questionId }. 오류 순서: 401 → 403 → 429 rate_limited (admin.mutation 1회 소비)
//   → 400 invalid_input (본문 형식, 공백 정리 후 질문이 비었거나 500자 초과) → 404 not_found (보고서 없음)
//   → 409 report_not_ready (현재 버전·색인 완료가 아님) → 409 llm_disabled (실제 제공자 none)
//   → 409 already_pending (대기 중 질문이 있음, 동시 요청 포함)
// 성공 시 질문(queued)·qa.answer 작업·감사 기록 'qa.ask'(대상 rcept_no, 질문 원문 없음)를 한 트랜잭션으로 쓴다.
// 로그에는 ID 만 남긴다 (질문 원문 없음).
import type { NextRequest } from 'next/server';
import { requireAdmin } from '@/server/auth/require-admin';
import type { QaQuestionAcceptedResponse } from '@/server/contracts';
import { HttpError, jsonResponse, parseJsonBody, runRoute } from '@/server/http';
import { createQaQuestion, createQaQuestionBodySchema, normalizeQuestion } from '@/server/qa';

export async function POST(req: NextRequest) {
  return runRoute(async ({ db, clock, logger, commonEnv }) => {
    await requireAdmin(req);
    const body = await parseJsonBody(req, createQaQuestionBodySchema);
    const question = normalizeQuestion(body.question);
    if (question === null) {
      throw new HttpError(400, 'invalid_input', '질문은 공백을 제외하고 1~500자여야 합니다.');
    }
    const result = await createQaQuestion(
      db,
      clock.now(),
      'admin',
      { reportId: body.reportId, question },
      commonEnv().LLM_PROVIDER,
    );
    if (result.kind === 'not_found') {
      throw new HttpError(404, 'not_found', '사업보고서를 찾을 수 없습니다.');
    }
    if (result.kind === 'report_not_ready') {
      throw new HttpError(
        409,
        'report_not_ready',
        '질의 가능한(색인 완료) 현재 사업보고서가 아닙니다.',
      );
    }
    if (result.kind === 'llm_disabled') {
      throw new HttpError(
        409,
        'llm_disabled',
        'LLM 제공자가 꺼져 있어 질문할 수 없습니다. 설정에서 제공자를 선택하세요.',
      );
    }
    if (result.kind === 'already_pending') {
      throw new HttpError(
        409,
        'already_pending',
        '답변을 생성 중인 질문이 있습니다. 완료된 뒤 다시 질문하세요.',
      );
    }
    logger.info('qa.question_enqueued', {
      questionId: result.questionId,
      reportId: body.reportId,
      jobId: result.jobId,
    });
    const res: QaQuestionAcceptedResponse = { questionId: result.questionId };
    return jsonResponse(res, 202);
  });
}

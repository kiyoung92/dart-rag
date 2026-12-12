// Q&A 고정 오류 코드 (qa_question.error_class, llm_call.error_class — 워커 전용 모음).
// 제공자·임베딩 응답 문구는 절대 저장하지 않고 이 집합의 코드만 기록한다 (M5-30 규칙).
// 목록 자체는 웹도 쓰도록 src/db/schema/qa.ts 에 있다 (화면 라벨은 src/server/contracts.ts).

import {
  QA_NO_EVIDENCE_CODES,
  QA_RUN_ERROR_CODES,
  QA_VALIDATION_FAILURE_CODES,
  type QaNoEvidenceCode,
  type QaRunErrorCode,
  type QaValidationFailureCode,
} from '../../db/schema/qa';
import { LLM_ERROR_CODES, type LlmErrorCode } from '../../lib/llm-settings';

export {
  QA_NO_EVIDENCE_CODES,
  QA_RUN_ERROR_CODES,
  QA_VALIDATION_FAILURE_CODES,
  type QaNoEvidenceCode,
  type QaRunErrorCode,
  type QaValidationFailureCode,
};

/** qa_question.error_class 에 쓸 수 있는 모든 코드 */
export const QA_ERROR_CODES = [
  ...LLM_ERROR_CODES,
  ...QA_RUN_ERROR_CODES,
  ...QA_VALIDATION_FAILURE_CODES,
  ...QA_NO_EVIDENCE_CODES,
] as const;
export type QaErrorCode =
  LlmErrorCode | QaRunErrorCode | QaValidationFailureCode | QaNoEvidenceCode;

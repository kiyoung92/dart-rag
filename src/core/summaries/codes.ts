// 요약·원문 처리의 고정 오류 코드 (filing_summary.error_class, filing_document.error, llm_call.error_class).
// 제공자·OpenDART 응답 문구는 절대 저장하지 않고 이 집합의 코드만 기록한다 (M5-30).

import { LLM_ERROR_CODES } from '../../lib/llm-settings';

/** 요약 실행 자체의 코드 */
export const SUMMARY_RUN_CODES = [
  'aborted',
  'call_exists',
  'lease_expired',
  'abandoned',
  'no_paragraphs',
] as const;

/** 출력 검증 실패 코드 (validation_failed) */
export const VALIDATION_FAILURE_CODES = [
  'invalid_json',
  'schema_mismatch',
  'bullet_count',
  'bullet_length',
  'citation_count',
  'no_valid_citations',
  'refusal',
] as const;
export type ValidationFailureCode = (typeof VALIDATION_FAILURE_CODES)[number];

/** 원문 수집·추출 코드 (dart_<status> 는 OpenDART 상태 3자리) */
export const DOCUMENT_ERROR_CODES = [
  'dart_013',
  'dart_014',
  'fetch_failed',
  'invalid_response',
  'too_large',
  'zip_corrupt',
  'too_many_entries',
  'unzipped_too_large',
  'unsafe_entry_name',
  'no_entries',
  'no_paragraphs',
  'too_many_paragraphs',
  'halted',
  'soft_cap',
  'abandoned',
] as const;
export type DocumentErrorCode = (typeof DOCUMENT_ERROR_CODES)[number] | `dart_${string}`;

/** OpenDART 상태 코드에서 원문 오류 코드를 만든다 (3자리 숫자가 아니면 fetch_failed) */
export function dartStatusCode(status: string): DocumentErrorCode {
  return /^[0-9]{3}$/.test(status) ? `dart_${status}` : 'fetch_failed';
}

export const SUMMARY_ERROR_CODES = [
  ...LLM_ERROR_CODES,
  ...SUMMARY_RUN_CODES,
  ...VALIDATION_FAILURE_CODES,
  ...DOCUMENT_ERROR_CODES,
] as const;

// 사업보고서 Q&A 화면 전용 문구·상수 (P2-M4 PD-44, isomorphic).
// - 서버 계약(contracts.ts)에 없는 화면 문구만 둔다. contracts 와 Badge 의 타입만 import 한다.
// - 실패 상태 설명(QA_FAILURE_DETAIL)은 방문자에게도 보이는 고정 문장이며,
//   관리자 전용 오류 라벨(QA_ERROR_LABELS)과 같은 문구를 쓰지 않는다 (방문자 페이로드 검사가 우연히 통과·실패하지 않도록).
import type { QaQuestionStatus } from '@/server/contracts';
import type { BadgeTone } from '@/components/ui/Badge';

/** 대기 중 질문이 있을 때 화면을 다시 읽는 간격 (ms). 상태 변화가 10초 안에 보이도록 5초로 둔다 (P2-17) */
export const QA_POLL_INTERVAL_MS = 5000;

/** 대기(queued·generating) 상태 본문 안내 */
export const QA_PENDING_DETAIL =
  '답변을 생성하고 있습니다. 끝나면 이 화면이 자동으로 바뀝니다. 몇 분 걸릴 수 있습니다.';

/** 답변이 없는 실패 상태의 공개 설명 */
export type QaFailureStatus = 'validation_failed' | 'cap_exceeded' | 'failed';

export const QA_FAILURE_DETAIL: Record<QaFailureStatus, string> = {
  validation_failed: '모델 응답이 형식·인용 검증을 통과하지 못해 답변을 표시하지 않습니다.',
  cap_exceeded:
    '오늘 Q&A 호출 한도에 도달해 답변을 만들지 않았습니다. 자동으로 다시 시도하지 않습니다.',
  failed: '답변을 만들지 못했습니다. 자동으로 다시 시도하지 않으니 필요하면 새로 질문하세요.',
};

/** 상태별 배지 색 (텍스트 라벨과 함께 쓴다 — 색만으로 의미 전달 금지) */
export const QA_STATUS_TONES: Record<QaQuestionStatus, BadgeTone> = {
  queued: 'neutral',
  generating: 'neutral',
  ready: 'success',
  no_evidence: 'neutral',
  validation_failed: 'warning',
  cap_exceeded: 'warning',
  failed: 'danger',
};

/** 대기 중(답변 생성 중) 상태인지 */
export function isQaPending(status: QaQuestionStatus): boolean {
  return status === 'queued' || status === 'generating';
}

/** 질문 형식 오류 (서버 400 문구와 같다) */
export const QA_QUESTION_LENGTH_ERROR = '질문은 공백을 제외하고 1~500자여야 합니다.';

/** 질문 폼 비활성 사유 안내 */
export const QA_FORM_PENDING_NOTICE =
  '답변을 생성 중인 질문이 있습니다. 끝나거나 삭제한 뒤 새로 질문할 수 있습니다.';
export const QA_FORM_PROVIDER_DISABLED_NOTICE = 'LLM 제공자가 꺼져 있어 질문할 수 없습니다.';
export const QA_FORM_NO_REPORTS_NOTICE =
  '질문할 사업보고서가 없습니다. 관심 회사를 추가하면 최신 사업보고서를 자동으로 수집·색인합니다.';
export const QA_FORM_NO_ASKABLE_NOTICE =
  '질의 가능한(색인 완료) 사업보고서가 없습니다. 색인이 끝나면 질문할 수 있습니다.';
export const QA_FORM_CAP_WARNING =
  "오늘 Q&A 호출 한도에 도달했습니다. 지금 질문하면 답변 없이 'Q&A 일일 한도 초과'로 끝납니다.";

/** 이력 목록 실시간 알림 문구 (끝 문구는 완료·삭제 모두에 맞게 중립적으로 쓴다) */
export const QA_LIST_PENDING_TEXT = '답변을 생성 중인 질문이 있습니다';
export const QA_LIST_DONE_TEXT = '대기 중인 질문이 없습니다';
/** 상세 화면 실시간 알림 문구 */
export const QA_DETAIL_PENDING_TEXT = '답변 생성 중';

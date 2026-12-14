// 재무 주요계정 일괄 적재(fin.bulk_load) 의 상태·중단 사유 코드와 화면 라벨 (브라우저·서버 공용, isomorphic).
// 워커는 fin_load_period.status / stop_reason 에 이 집합의 값만 기록한다 (stop_reason 은 DB CHECK 없음, ADR-010 방식).
// 서버 모듈(src/core, src/db 등)을 import 하지 않는다.

/** 기간(bsns_year × reprt_code)별 적재 상태. DB CHECK(fin_load_period_status_chk)와 같아야 한다 */
export const FIN_LOAD_STATUSES = ['running', 'paused', 'completed', 'failed'] as const;
export type FinLoadStatus = (typeof FIN_LOAD_STATUSES)[number];

export const FIN_LOAD_STATUS_LABELS: Record<FinLoadStatus, string> = {
  running: '적재 중',
  paused: '일시 중단 (자동 재개)',
  completed: '완료',
  failed: '실패 (다음 일정에 이어서 재시도)',
};

/** 적재를 멈춘 사유 (공개 코드, MarketSyncDTO.error 와 같은 공개 수준) */
export const FIN_STOP_REASONS = [
  'soft_cap',
  'rate_limited',
  'maintenance',
  'config_error',
  'aborted',
  'yielded',
  'internal_error',
] as const;
export type FinStopReason = (typeof FIN_STOP_REASONS)[number];

export const FIN_STOP_REASON_LABELS: Record<FinStopReason, string> = {
  soft_cap: '일일 호출 소프트 상한 도달로 보류 (다음 KST 날짜에 자동 재개)',
  rate_limited: 'OpenDART 일일 호출 한도 초과로 중단 (해제 후 자동 재개)',
  maintenance: 'DART 점검으로 중단 (해제 후 자동 재개)',
  config_error: 'OpenDART 인증키 설정 오류로 중단',
  aborted: '워커 종료로 중단',
  yielded: '정기 폴링에 양보하여 일시 중단',
  internal_error: '내부 오류',
};

export function isFinLoadStatus(value: unknown): value is FinLoadStatus {
  return typeof value === 'string' && (FIN_LOAD_STATUSES as readonly string[]).includes(value);
}

export function isFinStopReason(value: unknown): value is FinStopReason {
  return typeof value === 'string' && (FIN_STOP_REASONS as readonly string[]).includes(value);
}

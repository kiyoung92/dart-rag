// 시장 구분 일괄 갱신(master.market_sync) 실행 기록의 오류 코드와 화면 라벨 (브라우저·서버 공용, isomorphic).
// 워커는 system_state['market_sync'].error 에 이 집합의 값만 기록한다.
// 서버 모듈(src/core, src/db 등)을 import 하지 않는다.

export const MARKET_SYNC_ERROR_CODES = [
  'soft_cap',
  'rate_limited',
  'config_error',
  'maintenance',
  'aborted',
  'yielded_to_poll',
  'call_limit_reached',
  'phase_a_failed',
  'phase_b_failed',
  'internal_error',
] as const;

export type MarketSyncErrorCode = (typeof MARKET_SYNC_ERROR_CODES)[number];

export const MARKET_SYNC_ERROR_LABELS: Record<MarketSyncErrorCode, string> = {
  soft_cap: '일일 호출 소프트 상한 도달로 보류',
  rate_limited: 'OpenDART 일일 호출 한도 초과로 중단',
  config_error: 'OpenDART 인증키 설정 오류로 중단',
  maintenance: 'DART 점검으로 중단',
  aborted: '워커 종료로 중단',
  yielded_to_poll: '정기 폴링에 양보하여 일시 중단',
  call_limit_reached: '실행당 기업개황 호출 한도 도달 (다음 실행에서 이어서 처리)',
  phase_a_failed: '시장 전체 공시 목록 조회 실패',
  phase_b_failed: '기업개황 조회가 연속으로 실패',
  internal_error: '내부 오류',
};

export function isMarketSyncErrorCode(value: unknown): value is MarketSyncErrorCode {
  return (
    typeof value === 'string' && (MARKET_SYNC_ERROR_CODES as readonly string[]).includes(value)
  );
}

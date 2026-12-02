// 수집(폴링·백필·시장 구분 갱신) 공용 오류 해석.
// - stopReasonOf: 실행 전체를 멈춰야 하는 오류인지 판단한다
//   (halt 020/800/010/011/012/901, 가드 거부, 소프트 상한, 취소). 그 외 오류는 해당 회사만 실패 처리한다 (AC17).
// - errorInfoOf: 상태 화면·이력에 남길 짧은 분류명과 OpenDART status 코드

import { classifyDartStatus } from '../opendart/status-codes';
import {
  DartAbortedError,
  DartApiStatusError,
  DartError,
  DartHaltedError,
  DartSoftCapError,
} from '../opendart/types';

export type StopReason = 'rate_limited' | 'config_error' | 'maintenance' | 'soft_cap' | 'aborted';

/** 실행 전체를 멈춰야 하는 오류면 사유를, 아니면 null 을 돌려준다 */
export function stopReasonOf(err: unknown): StopReason | null {
  if (err instanceof DartHaltedError) return err.reason;
  if (err instanceof DartSoftCapError) return 'soft_cap';
  if (err instanceof DartAbortedError) return 'aborted';
  if (err instanceof DartApiStatusError) {
    const kind = classifyDartStatus(err.dartStatus);
    if (kind === 'rate_limited' || kind === 'maintenance' || kind === 'config_error') return kind;
  }
  return null;
}

export interface ErrorInfo {
  errorClass: string;
  dartStatus: string | null;
}

/** 오류 → 상태 기록용 분류 (메시지·키는 포함하지 않는다) */
export function errorInfoOf(err: unknown): ErrorInfo {
  if (err instanceof DartApiStatusError) {
    return { errorClass: err.errorClass, dartStatus: err.dartStatus };
  }
  if (err instanceof DartError) return { errorClass: err.errorClass, dartStatus: null };
  return { errorClass: 'internal_error', dartStatus: null };
}

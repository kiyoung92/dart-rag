// OpenDART status 코드 → 처리 방식 매핑 (계획 §5 표).
//
// | 코드            | 처리                                                          |
// |-----------------|---------------------------------------------------------------|
// | 000             | 정상                                                          |
// | 013             | 정상, 데이터 없음 (AC13). 문서 조회에서는 접수번호 오류        |
// | 014             | 파일 없음 (문서)                                              |
// | 020             | rate_limited halt — 다음 초기화 시각까지 모든 호출 거부 (AC14) |
// | 800             | maintenance halt (AC15)                                       |
// | 010/011/012/901 | config_error halt — 만료 없음 (AC16)                          |
// | 021/100/101     | 재시도 불가 요청 오류                                         |
// | 900 / 5xx / 네트워크 | 재시도 가능                                              |

export type DartStatusKind =
  | 'ok'
  | 'no_data'
  | 'not_found'
  | 'rate_limited'
  | 'maintenance'
  | 'config_error'
  | 'request_error'
  | 'retryable';

interface StatusInfo {
  kind: DartStatusKind;
  /** 한국어 설명 (상태 화면 표시용) */
  label: string;
}

export const DART_STATUS_TABLE: Readonly<Record<string, StatusInfo>> = {
  '000': { kind: 'ok', label: '정상' },
  '010': { kind: 'config_error', label: '등록되지 않은 인증키' },
  '011': { kind: 'config_error', label: '사용할 수 없는 인증키' },
  '012': { kind: 'config_error', label: '접근할 수 없는 IP' },
  '013': { kind: 'no_data', label: '조회된 데이터 없음' },
  '014': { kind: 'not_found', label: '파일이 존재하지 않음' },
  '020': { kind: 'rate_limited', label: '요청 제한 초과' },
  '021': { kind: 'request_error', label: '조회 가능한 회사 개수 초과' },
  '100': { kind: 'request_error', label: '필드의 부적절한 값' },
  '101': { kind: 'request_error', label: '부적절한 접근' },
  '800': { kind: 'maintenance', label: '시스템 점검 중' },
  '900': { kind: 'retryable', label: '정의되지 않은 오류' },
  '901': { kind: 'config_error', label: '개인정보 보유기간 만료로 사용할 수 없는 키' },
};

/** status 코드 분류. 알 수 없는 코드는 재시도 불가 요청 오류로 취급한다. */
export function classifyDartStatus(code: string): DartStatusKind {
  return DART_STATUS_TABLE[code]?.kind ?? 'request_error';
}

/** status 코드의 한국어 설명 */
export function dartStatusLabel(code: string): string {
  return DART_STATUS_TABLE[code]?.label ?? '알 수 없는 오류';
}

/** halt 를 일으키는 코드인지 */
export function isHaltStatus(code: string): boolean {
  const kind = classifyDartStatus(code);
  return kind === 'rate_limited' || kind === 'maintenance' || kind === 'config_error';
}

/** 재시도 가능한 코드인지 (900) */
export function isRetryableStatus(code: string): boolean {
  return classifyDartStatus(code) === 'retryable';
}

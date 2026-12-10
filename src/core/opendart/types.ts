// OpenDART 클라이언트 공용 타입과 오류 클래스.
// 이 모듈과 src/core/opendart/** 는 워커 전용이다 (웹 프로세스는 외부 호출을 하지 않는다 — AC27).

import type { DartCallPurpose } from '../../db/schema/ops';

export type { DartCallPurpose };

/** 사용하는 OpenDART 엔드포인트 (base URL 뒤 경로) */
export type DartEndpoint = 'list.json' | 'document.xml' | 'corpCode.xml' | 'company.json';

/** 호출 1회의 맥락 (원장 기록과 가드 판단에 사용) */
export interface DartCallContext {
  purpose: DartCallPurpose;
  corpCode?: string | null;
  rceptNo?: string | null;
  /** 작업 취소 신호 (리스 상실/종료) */
  signal?: AbortSignal;
}

/** list.json 항목 (원문 그대로; 정규화는 분류 단계에서 한다) */
export interface DartListItem {
  corp_code: string;
  corp_name: string;
  stock_code: string;
  corp_cls: string;
  report_nm: string;
  rcept_no: string;
  flr_nm: string;
  rcept_dt: string;
  rm: string;
  [key: string]: unknown;
}

export interface DartListResponse {
  /** '000' 또는 '013'(데이터 없음) */
  status: string;
  message: string;
  pageNo: number;
  pageCount: number;
  totalCount: number;
  totalPage: number;
  list: DartListItem[];
}

export interface ListFilingsParams {
  /** 생략하면 시장 전체 조회 (OpenDART 제약: 조회 기간 3개월 이내) */
  corpCode?: string;
  /** 'YYYYMMDD' (KST) */
  bgnDe: string;
  /** 'YYYYMMDD' (KST) */
  endDe: string;
  pageNo: number;
  pageCount: number;
  /** 공시유형 (선택). pblntfDetailTy 와 함께 쓰면 상세유형이 무시되므로 클라이언트가 거부한다 */
  pblntfTy?: string;
  /** 공시상세유형 (선택, 예: 'A001' 사업보고서). pblntf_ty 없이 보내야 적용된다 (P2-M0) */
  pblntfDetailTy?: string;
  /** 최종보고서만 검색 여부 (선택). 'Y' 면 정정으로 대체된 원본을 뺀다 */
  lastReprtAt?: 'Y' | 'N';
}

/** company.json (기업개황) 중 사용하는 필드. 013(데이터 없음)이면 null 로 반환된다 */
export interface DartCompanyInfo {
  corpCode: string;
  corpName: string;
  /** 원문 그대로 (Y/K/N/E 외 값일 수 있으므로 저장 전에 검증) */
  corpCls: string;
  stockCode: string;
}

/** HTTP 시도 1회의 원시 결과 */
export type DartRawResult =
  | { kind: 'zip'; bytes: Uint8Array; httpStatus: number }
  | {
      kind: 'status';
      httpStatus: number;
      dartStatus: string;
      /** 마스킹된 OpenDART 메시지 */
      dartMessage: string;
      /** JSON 응답이면 파싱된 본문 */
      json: unknown;
    };

// ---------------------------------------------------------------------------
// 오류
// ---------------------------------------------------------------------------

/** OpenDART 호출 오류의 공통 부모. errorClass 는 원장·상태 화면에 기록되는 짧은 분류명 */
export abstract class DartError extends Error {
  abstract readonly errorClass: string;
  /** 같은 호출을 재시도해도 되는지 */
  readonly retryable: boolean;
  constructor(message: string, retryable: boolean, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
    this.retryable = retryable;
  }
}

/** halt 상태(rate_limited / config_error / maintenance)라 호출하지 않음 */
export class DartHaltedError extends DartError {
  readonly errorClass = 'halted';
  constructor(
    readonly reason: 'rate_limited' | 'config_error' | 'maintenance',
    readonly until: Date | null,
  ) {
    super(`OpenDART 호출 중단 상태입니다 (${reason}).`, false);
  }
}

/** 일일 소프트 상한 도달로 backfill/document 호출을 보류 */
export class DartSoftCapError extends DartError {
  readonly errorClass = 'soft_cap';
  constructor(
    readonly count: number,
    readonly cap: number,
  ) {
    super(`OpenDART 일일 소프트 상한(${cap})에 도달했습니다.`, false);
  }
}

/** OpenDART 가 000/013 이외의 status 를 반환 */
export class DartApiStatusError extends DartError {
  readonly errorClass: string;
  constructor(
    readonly dartStatus: string,
    readonly dartMessage: string,
    retryable: boolean,
  ) {
    super(`OpenDART 오류 status=${dartStatus}`, retryable);
    this.errorClass = `dart_${dartStatus}`;
  }
}

/** 014 (파일이 존재하지 않음) 또는 문서 조회 시 013 */
export class DartNotFoundError extends DartApiStatusError {
  constructor(dartStatus: string, dartMessage: string) {
    super(dartStatus, dartMessage, false);
  }
}

/** HTTP 오류 응답 (5xx 는 재시도 가능) */
export class DartHttpError extends DartError {
  readonly errorClass: string;
  constructor(readonly httpStatus: number) {
    super(`OpenDART HTTP ${httpStatus}`, httpStatus >= 500);
    this.errorClass = httpStatus >= 500 ? 'http_5xx' : 'http_4xx';
  }
}

/** 네트워크 오류 또는 타임아웃 (재시도 가능) */
export class DartNetworkError extends DartError {
  readonly errorClass: string;
  constructor(timeout: boolean, options?: { cause?: unknown }) {
    super(timeout ? 'OpenDART 요청 시간 초과' : 'OpenDART 네트워크 오류', true, options);
    this.errorClass = timeout ? 'timeout' : 'network';
  }
}

/** 예상하지 못한 응답 형식 (ZIP 기대인데 JSON 아님 등) */
export class DartInvalidResponseError extends DartError {
  readonly errorClass: string = 'invalid_response';
  constructor(message: string) {
    super(message, false);
  }
}

/** 응답 본문이 크기 상한을 넘음 (원문은 DOCUMENT_MAX_ZIP_MB). 재시도하지 않으며 본문은 풀지 않는다 */
export class DartResponseTooLargeError extends DartInvalidResponseError {
  override readonly errorClass = 'response_too_large';
  constructor() {
    super('OpenDART 응답이 너무 큽니다.');
  }
}

/** 호출자가 작업을 취소함 (재시도하지 않음) */
export class DartAbortedError extends DartError {
  readonly errorClass = 'aborted';
  constructor() {
    super('OpenDART 호출이 취소되었습니다.', false);
  }
}

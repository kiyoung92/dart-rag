// OpenDART 클라이언트 공용 타입과 오류 클래스.
// 이 모듈과 src/core/opendart/** 는 워커 전용이다 (웹 프로세스는 외부 호출을 하지 않는다 — AC27).

import type { DartCallPurpose } from '../../db/schema/ops';

export type { DartCallPurpose };

/** 사용하는 OpenDART 엔드포인트 (base URL 뒤 경로) */
export type DartEndpoint =
  | 'list.json'
  | 'document.xml'
  | 'corpCode.xml'
  | 'company.json'
  // 다중회사 주요계정 (P3-M1, 회사 최대 100개를 쉼표로 묶어 한 번에 조회)
  | 'fnlttMultiAcnt.json'
  // 단일회사 전체 재무제표 (P3-M3, 회사·연도·보고서·기준(CFS/OFS)당 1회)
  | 'fnlttSinglAcntAll.json'
  // 지분 (P4-M1): 대량보유 상황보고(DS004, 회사당 1회, 페이징 없음)
  | 'majorstock.json'
  // 지분 (P4-M1): 정기보고서 주요정보(DS002) 최대주주 현황·최대주주 변동현황·주식의 총수 (회사·연도·보고서당 1회)
  | 'hyslrSttus.json'
  | 'hyslrChgSttus.json'
  | 'stockTotqySttus.json';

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

/** 정기보고서 코드 (11011 사업보고서, 11012 반기, 11013 1분기, 11014 3분기) */
export type DartReprtCode = '11011' | '11012' | '11013' | '11014';

export interface MultiAcntParams {
  /** 8자리 corp_code 1~100개 (중복 없음) */
  corpCodes: readonly string[];
  /** 사업연도 (4자리) */
  bsnsYear: number;
  reprtCode: DartReprtCode;
}

/** fnlttMultiAcnt.json 항목 중 사용하는 필드 (원문 문자열 그대로, 해석은 적재 단계에서 한다) */
export interface DartMultiAcntRow {
  rcept_no: string;
  bsns_year: string;
  corp_code: string;
  /** 'CFS' 연결 / 'OFS' 별도 */
  fs_div: string;
  /** 'BS' 재무상태표 / 'IS' 손익계산서 */
  sj_div: string;
  account_nm: string;
  /** 'YYYY.MM.DD 현재' 또는 'YYYY.MM.DD ~ YYYY.MM.DD' */
  thstrm_dt: string;
  /** 콤마 숫자, 숫자, '-'(없음), 앞에 '-' 가 붙은 음수 */
  thstrm_amount: string;
  ord: string;
  currency: string;
  reprt_code: string;
  [key: string]: unknown;
}

/** 다중회사 주요계정 조회 결과. 013(데이터 없음)은 no_data (실패가 아님, P3-4) */
export type MultiAcntResult = { kind: 'ok'; rows: DartMultiAcntRow[] } | { kind: 'no_data' };

export interface FullStatementParams {
  /** 8자리 corp_code */
  corpCode: string;
  /** 사업연도 (4자리) */
  bsnsYear: number;
  reprtCode: DartReprtCode;
  /** 'CFS' 연결 / 'OFS' 별도 (요청에 반드시 보낸다) */
  fsDiv: 'CFS' | 'OFS';
}

/**
 * fnlttSinglAcntAll.json 항목 중 사용하는 필드 (원문 문자열 그대로, 해석은 적재 단계에서 한다).
 * 응답에는 fs_div·thstrm_dt 가 없다 (P3-M0 스파이크 §7)
 */
export interface DartFullStatementRow {
  rcept_no: string;
  reprt_code: string;
  bsns_year: string;
  corp_code: string;
  /** 'BS' | 'IS' | 'CIS' | 'CF' | 'SCE' */
  sj_div: string;
  sj_nm: string;
  /** 표준 계정 ID (ifrs-full_* / dart_*) 또는 '-표준계정코드 미사용-' */
  account_id: string;
  account_nm: string;
  /** 자본변동표의 구성요소. 그 밖의 재무제표는 '-' */
  account_detail: string;
  /** 콤마 숫자, 숫자, '-' 또는 빈 값(없음), 앞에 '-' 가 붙은 음수 */
  thstrm_amount: string;
  ord: string;
  currency: string;
  [key: string]: unknown;
}

/**
 * 단일회사 전체 재무제표 조회 결과. 013(데이터 없음)은 no_data (실패가 아님).
 * body 는 파싱된 응답 객체 전체 (원본 보관용, fin_raw_statement)
 */
export type FullStatementResult =
  { kind: 'ok'; rows: DartFullStatementRow[]; body: Record<string, unknown> } | { kind: 'no_data' };

/** majorstock.json 인자 */
export interface MajorStockParams {
  /** 8자리 corp_code */
  corpCode: string;
}

/** DS002 지분 엔드포인트(hyslrSttus·hyslrChgSttus·stockTotqySttus) 인자 */
export interface OwnershipPeriodParams {
  /** 8자리 corp_code */
  corpCode: string;
  /** 사업연도 (2000~2100) */
  bsnsYear: number;
  reprtCode: DartReprtCode;
}

/**
 * 지분 엔드포인트 조회 결과. 013(데이터 없음 또는 모르는 회사)은 no_data (실패가 아님, P4-3).
 * rows 는 원래 행 객체 그대로 (행별 검증·해석은 적재 단계 src/core/ownership/rows.ts 에서 한다)
 */
export type OwnershipRowsResult =
  { kind: 'ok'; rows: Array<Record<string, unknown>> } | { kind: 'no_data' };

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

/**
 * HTTP 오류 응답 (5xx 는 재시도 가능).
 * options 로 재시도 여부와 오류 분류를 바꿀 수 있다 (예: DS002 의 비표준 503 → 재시도 없는 dart_db_error, ADR-118).
 * 기존 호출(인자 1개)은 그대로 동작한다
 */
export class DartHttpError extends DartError {
  readonly errorClass: string;
  constructor(
    readonly httpStatus: number,
    options?: { retryable?: boolean; errorClass?: string },
  ) {
    super(`OpenDART HTTP ${httpStatus}`, options?.retryable ?? httpStatus >= 500);
    const fallback = httpStatus >= 500 ? 'http_5xx' : 'http_4xx';
    // 원장·상태 기록용 짧은 코드만 허용한다
    this.errorClass =
      options?.errorClass !== undefined && /^[a-z0-9_]{1,40}$/.test(options.errorClass)
        ? options.errorClass
        : fallback;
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

/**
 * HTTP 200 이지만 본문이 JSON(3자리 status)도 XML(<status>)도 아님 (예: HTML 오류 페이지, ADR-087).
 * 메시지와 errorClass 는 부모와 같다 (원장 어휘 유지). 크기 초과·스키마 오류와 구분하려고 클래스만 나눈다
 */
export class DartUnparseableResponseError extends DartInvalidResponseError {
  constructor() {
    super('OpenDART 응답 형식을 해석할 수 없습니다.');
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

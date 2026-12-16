// OpenDART HTTP 클라이언트 (워커 전용).
// - fetch·시계·sleep 을 주입받는다 (테스트는 가짜 fetch 사용, 실제 네트워크 호출 없음).
// - HTTP 시도마다: 가드(halt + 소프트 상한) → 요청 → 원장 1행 기록 → status 해석.
// - 020/800/010/011/012/901 은 system_state 에 halt 를 기록하고 즉시 중단한다 (재시도 없음).
// - 네트워크 오류/타임아웃/HTTP 5xx/900 은 DART_MAX_RETRIES 까지 지수 백오프로 재시도한다.
// - 인증키는 URL 쿼리(crtfc_key)에만 쓰이고, 로그·오류 메시지·원장에는 남지 않는다 (AC30).
// - ZIP 이 아닌 응답은 JSON 또는 XML(<result><status>) 상태 응답으로 해석한다 (document.xml 오류는 XML).
// - 응답 본문은 엔드포인트별 상한(DART_RESPONSE_MAX_BYTES)까지만 읽는다. 넘으면 재시도 없는 invalid_response.
//   원문(document.xml)은 documentMaxBytes(DOCUMENT_MAX_ZIP_MB)가 더 작으면 그 값을 쓰고,
//   넘으면 DartResponseTooLargeError (errorClass response_too_large, 본문은 풀지 않음).
// - HTTP 200 인데 status 를 읽을 수 없는 본문(HTML 오류 페이지 등)은 DartUnparseableResponseError (재시도 없음).
//   다중회사 주요계정 적재는 이 오류에서만 배치를 반으로 나눠 다시 요청한다 (ADR-087).
// - 지분 DS002 엔드포인트(hyslrSttus·hyslrChgSttus·stockTotqySttus)가 HTTP 5xx 와 함께 resultCode 를 담은 JSON 본문을
//   돌려주면(잘못된 인자 등에 대한 결정적 비표준 503, ADR-118) 재시도 없는 DartHttpError(errorClass dart_db_error)로 바꾼다.
//   원장에는 시도 1행만 남고 다음 시도는 적재 작업의 재시도 간격이 정한다. 그 밖의 엔드포인트·본문은 기존대로 재시도한다.

import { z } from 'zod';
import type { DbOrTx } from '../../db/client';
import type { Clock } from '../shared/clock';
import { registerSecret, type Logger } from '../shared/logger';
import type { Sleep } from '../shared/sleep';
import { assertDartCallAllowed, rateLimitHaltUntil, setDartHalt } from './guard';
import { recordDartCall } from './ledger';
import { readCappedBytes, ResponseTooLargeError } from './read-body';
import { keyFingerprint, maskDartUrl, safeDartMessage } from './mask';
import { withRetry } from './retry';
import { classifyDartStatus } from './status-codes';
import {
  DartAbortedError,
  DartApiStatusError,
  DartError,
  DartHttpError,
  DartInvalidResponseError,
  DartNetworkError,
  DartNotFoundError,
  DartResponseTooLargeError,
  DartUnparseableResponseError,
  type DartCallContext,
  type DartCompanyInfo,
  type DartEndpoint,
  type DartFullStatementRow,
  type DartListItem,
  type DartListResponse,
  type DartMultiAcntRow,
  type DartRawResult,
  type FullStatementParams,
  type FullStatementResult,
  type ListFilingsParams,
  type MajorStockParams,
  type MultiAcntParams,
  type MultiAcntResult,
  type OwnershipPeriodParams,
  type OwnershipRowsResult,
} from './types';

export interface OpenDartClientOptions {
  db: DbOrTx;
  fetch: typeof fetch;
  clock: Clock;
  sleep: Sleep;
  logger: Logger;
  apiKey: string;
  baseUrl: string;
  timeoutMs: number;
  maxRetries: number;
  retryBaseMs: number;
  softCap: number;
  quotaResetHourKst: number;
  /** 800(점검) halt 지속 시간. 기본 10분 (다음 폴링 슬롯 즈음 재확인) */
  maintenanceHaltMs?: number;
  /** 재시도 지터 난수 (테스트 고정용) */
  random?: () => number;
  /** 소요 시간 측정용 단조 시계 (ms). 기본 performance.now */
  monotonicNow?: () => number;
  /**
   * 원문(document.xml) 응답 상한 (바이트, 워커는 DOCUMENT_MAX_ZIP_MB).
   * 엔드포인트 고정 상한(100 MiB)보다 작을 때만 적용된다. 생략 시 고정 상한
   */
  documentMaxBytes?: number;
}

export interface OpenDartClient {
  /** 키 지문 (sha256 앞 8 hex) */
  readonly keyFingerprint: string;
  /** 공시 목록. 013(데이터 없음)은 빈 목록으로 반환 (AC13) */
  listFilings(params: ListFilingsParams, ctx: DartCallContext): Promise<DartListResponse>;
  /** 기업개황 (company.json). 013(데이터 없음)은 null */
  getCompany(corpCode: string, ctx: DartCallContext): Promise<DartCompanyInfo | null>;
  /** 회사 고유번호 ZIP (corpCode.xml) */
  downloadCorpCode(ctx?: Partial<DartCallContext>): Promise<Uint8Array>;
  /** 공시 원문 ZIP. 014/013 은 DartNotFoundError */
  downloadDocument(rceptNo: string, ctx: DartCallContext): Promise<Uint8Array>;
  /**
   * 다중회사 주요계정 (fnlttMultiAcnt.json, P3-M1). 회사 1~100개를 쉼표로 묶어 한 번에 조회한다.
   * 013(데이터 없음)은 no_data. 잘못된 인자는 원장 기록·네트워크 호출 전에 TypeError 로 거부한다
   */
  getMultiAccounts(params: MultiAcntParams, ctx: DartCallContext): Promise<MultiAcntResult>;
  /**
   * 단일회사 전체 재무제표 (fnlttSinglAcntAll.json, P3-M3). 회사·연도·보고서·기준(CFS/OFS)당 1회.
   * 013(데이터 없음)은 no_data. 잘못된 인자는 원장 기록·네트워크 호출 전에 TypeError 로 거부한다.
   * 원장의 corp_code 에는 이 회사를 기록한다 (단일 회사 호출)
   */
  getFullStatement(params: FullStatementParams, ctx: DartCallContext): Promise<FullStatementResult>;
  /**
   * 대량보유 상황보고 (majorstock.json, P4-M1). 쿼리는 corp_code 하나뿐이다 (페이징 인자는 무시되므로 보내지 않는다).
   * 013 은 no_data. 000 인데 list 가 객체 배열이 아니면 DartInvalidResponseError.
   * 잘못된 corpCode 는 원장 기록·네트워크 호출 전에 TypeError 로 거부한다
   */
  getMajorStock(params: MajorStockParams, ctx: DartCallContext): Promise<OwnershipRowsResult>;
  /** 최대주주 현황 (hyslrSttus.json, P4-M1). 잘못된 인자는 원장 기록·네트워크 호출 전에 TypeError */
  getMajorHolders(
    params: OwnershipPeriodParams,
    ctx: DartCallContext,
  ): Promise<OwnershipRowsResult>;
  /** 최대주주 변동현황 (hyslrChgSttus.json, P4-M1). 잘못된 인자는 원장 기록·네트워크 호출 전에 TypeError */
  getMajorHolderChanges(
    params: OwnershipPeriodParams,
    ctx: DartCallContext,
  ): Promise<OwnershipRowsResult>;
  /** 주식의 총수 (stockTotqySttus.json, P4-M1). 잘못된 인자는 원장 기록·네트워크 호출 전에 TypeError */
  getStockTotals(params: OwnershipPeriodParams, ctx: DartCallContext): Promise<OwnershipRowsResult>;
  /** 저수준 요청 (재시도·가드·원장 포함). 000/013 상태와 ZIP 만 반환한다 */
  request(
    endpoint: DartEndpoint,
    params: Record<string, string>,
    ctx: DartCallContext,
  ): Promise<DartRawResult>;
}

const DEFAULT_MAINTENANCE_HALT_MS = 10 * 60 * 1000;

const MIB = 1024 * 1024;

/**
 * 엔드포인트별 응답 본문 상한 (바이트).
 * JSON 은 10 MiB, ZIP(회사 고유번호·원문)은 100 MiB. 원문은 documentMaxBytes(DOCUMENT_MAX_ZIP_MB)가 더 작으면 그 값.
 */
export const DART_RESPONSE_MAX_BYTES: Readonly<Record<DartEndpoint, number>> = {
  'list.json': 10 * MIB,
  'company.json': 10 * MIB,
  // 회사 100개 응답 실측 약 1 MB(최대 1.24 MB, P3-M0). 상한은 올리지 않는다 (ADR-037)
  'fnlttMultiAcnt.json': 10 * MIB,
  // 회사 1곳·기준 1개 응답 실측 최대 약 115 KB (P3-M0). 상한은 올리지 않는다 (ADR-037)
  'fnlttSinglAcntAll.json': 10 * MIB,
  // 지분 엔드포인트: 회사 1곳 응답 실측 최대 약 15 KB (P4-M0). 상한은 올리지 않는다 (ADR-037)
  'majorstock.json': 10 * MIB,
  'hyslrSttus.json': 10 * MIB,
  'hyslrChgSttus.json': 10 * MIB,
  'stockTotqySttus.json': 10 * MIB,
  'corpCode.xml': 100 * MIB,
  'document.xml': 100 * MIB,
};

const CONFIG_ERROR_MESSAGE = 'OpenDART 인증키 설정 오류 — 관리자 확인 필요';

/** ZIP 로컬 파일 헤더 매직 (PK\x03\x04) */
export function isZipBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  );
}

const XML_STATUS_RE = /<status>\s*([0-9]{3})\s*<\/status>/i;
const XML_MESSAGE_RE = /<message>([\s\S]*?)<\/message>/i;

/** ZIP 이 아닌 응답 본문에서 status/message 를 읽는다 (JSON 우선, 실패 시 XML). 못 읽으면 null */
export function parseDartStatusBody(
  bytes: Uint8Array,
): { status: string; message: string; json: unknown } | null {
  const text = new TextDecoder('utf-8').decode(bytes).replace(/^﻿/, '').trim();
  if (text.startsWith('{')) {
    try {
      const json = JSON.parse(text) as Record<string, unknown>;
      const status = json.status;
      if (typeof status === 'string' && /^[0-9]{3}$/.test(status)) {
        return { status, message: safeDartMessage(json.message), json };
      }
    } catch {
      // JSON 이 아니면 XML 로 시도
    }
  }
  const sm = XML_STATUS_RE.exec(text);
  if (sm) {
    const mm = XML_MESSAGE_RE.exec(text);
    return { status: sm[1]!, message: safeDartMessage(mm?.[1] ?? ''), json: null };
  }
  return null;
}

// list.json 응답 검증 (숫자 필드는 문자열/숫자 모두 허용)
const numeric = z.union([z.number(), z.string().regex(/^\d+$/)]).transform((v) => Number(v));
const listItemSchema = z
  .object({
    corp_code: z.string(),
    corp_name: z.string(),
    stock_code: z.string().default(''),
    corp_cls: z.string().default(''),
    report_nm: z.string(),
    rcept_no: z.string(),
    flr_nm: z.string().default(''),
    rcept_dt: z.string(),
    rm: z.string().default(''),
  })
  .passthrough();
const listResponseSchema = z.object({
  status: z.string(),
  message: z.string().optional().default(''),
  page_no: numeric.optional().default(1),
  page_count: numeric.optional().default(0),
  total_count: numeric.optional().default(0),
  total_page: numeric.optional().default(0),
  list: z.array(listItemSchema).optional().default([]),
});

const companyResponseSchema = z
  .object({
    status: z.string(),
    corp_code: z.string().default(''),
    corp_name: z.string().default(''),
    corp_cls: z.string().default(''),
    stock_code: z.string().default(''),
  })
  .passthrough();

// fnlttMultiAcnt.json 응답 검증 (필요한 필드는 문자열 필수, 나머지는 통과). 000 인데 list 가 없으면 빈 목록
const multiAcntRowSchema = z
  .object({
    rcept_no: z.string(),
    bsns_year: z.string(),
    corp_code: z.string(),
    fs_div: z.string(),
    sj_div: z.string(),
    account_nm: z.string(),
    thstrm_dt: z.string(),
    thstrm_amount: z.string(),
    ord: z.string(),
    currency: z.string(),
    reprt_code: z.string(),
  })
  .passthrough();
const multiAcntResponseSchema = z.object({
  status: z.string(),
  list: z.array(multiAcntRowSchema).optional().default([]),
});

/** 한 번에 조회할 수 있는 최대 회사 수 (넘으면 OpenDART 021) */
export const MULTI_ACNT_MAX_CORPS = 100;
const MULTI_ACNT_REPRT_CODES: readonly string[] = ['11011', '11012', '11013', '11014'];
const CORP_CODE_RE = /^\d{8}$/;

/** 다중회사 주요계정 인자 검증 (위반이면 TypeError). 원장 기록·가드·네트워크 호출 전에 실행한다 */
function assertMultiAcntParams(params: MultiAcntParams): void {
  const codes = params.corpCodes;
  if (!Array.isArray(codes) || codes.length < 1 || codes.length > MULTI_ACNT_MAX_CORPS) {
    throw new TypeError(`corpCodes 는 1~${MULTI_ACNT_MAX_CORPS}개여야 합니다.`);
  }
  for (const code of codes) {
    if (typeof code !== 'string' || !CORP_CODE_RE.test(code)) {
      throw new TypeError('corpCodes 에 8자리 숫자가 아닌 값이 있습니다.');
    }
  }
  if (new Set(codes).size !== codes.length) {
    throw new TypeError('corpCodes 에 중복된 값이 있습니다.');
  }
  if (!Number.isInteger(params.bsnsYear) || params.bsnsYear < 1000 || params.bsnsYear > 9999) {
    throw new TypeError('bsnsYear 는 4자리 정수여야 합니다.');
  }
  if (!MULTI_ACNT_REPRT_CODES.includes(params.reprtCode)) {
    throw new TypeError('reprtCode 가 올바르지 않습니다.');
  }
}

// fnlttSinglAcntAll.json 응답 검증 (필요한 필드는 문자열 필수, 나머지는 통과).
// 000 인데 list 키가 없거나 배열이 아니면 형식 오류(DartInvalidResponseError)로 본다 (H3, P3-M4).
// 빈 목록으로 해석하면 수집 작업이 기존 ok 스냅숏을 no_data 로 덮어쓰기 때문이다. list: [] 는 그대로 빈 목록(no_data)
// account_detail·currency 는 방어적으로 빈 문자열 기본값 (스파이크 응답에는 항상 있었다)
const fullStatementRowSchema = z
  .object({
    rcept_no: z.string(),
    reprt_code: z.string(),
    bsns_year: z.string(),
    corp_code: z.string(),
    sj_div: z.string(),
    sj_nm: z.string(),
    account_id: z.string(),
    account_nm: z.string(),
    account_detail: z.string().default(''),
    thstrm_amount: z.string(),
    ord: z.string(),
    currency: z.string().default(''),
  })
  .passthrough();
const fullStatementResponseSchema = z
  .object({
    status: z.string(),
    list: z.array(fullStatementRowSchema),
  })
  .passthrough();

const FULL_STATEMENT_FS_DIVS: readonly string[] = ['CFS', 'OFS'];

/** 전체 재무제표 인자 검증 (위반이면 TypeError). 원장 기록·가드·네트워크 호출 전에 실행한다 */
function assertFullStatementParams(params: FullStatementParams): void {
  if (typeof params.corpCode !== 'string' || !CORP_CODE_RE.test(params.corpCode)) {
    throw new TypeError('corpCode 는 8자리 숫자여야 합니다.');
  }
  if (!Number.isInteger(params.bsnsYear) || params.bsnsYear < 2000 || params.bsnsYear > 2100) {
    throw new TypeError('bsnsYear 는 2000~2100 의 정수여야 합니다.');
  }
  if (!MULTI_ACNT_REPRT_CODES.includes(params.reprtCode)) {
    throw new TypeError('reprtCode 가 올바르지 않습니다.');
  }
  if (!FULL_STATEMENT_FS_DIVS.includes(params.fsDiv)) {
    throw new TypeError('fsDiv 는 CFS 또는 OFS 여야 합니다.');
  }
}

// 지분 엔드포인트 응답 검증 (P4-M1). 000 이면 list 가 반드시 객체 배열이어야 한다 (ADR-111 과 같은 이유:
// list 가 없는 응답을 빈 목록으로 보면 적재가 기존 데이터를 '없음'으로 볼 수 있다). 행의 필드는 적재 단계에서 검증한다
const ownershipResponseSchema = z
  .object({
    status: z.string(),
    list: z.array(z.record(z.string(), z.unknown())),
  })
  .passthrough();

/** 비표준 5xx(ADR-118)를 판별하는 DS002 지분 엔드포인트 */
const OWNERSHIP_PERIOD_ENDPOINTS: ReadonlySet<DartEndpoint> = new Set<DartEndpoint>([
  'hyslrSttus.json',
  'hyslrChgSttus.json',
  'stockTotqySttus.json',
]);

/** 본문이 resultCode 키를 가진 JSON 객체인지 (DS002 의 비표준 503 본문, ADR-118). 본문 내용은 읽지 않는다 */
function hasResultCodeBody(bytes: Uint8Array): boolean {
  const text = new TextDecoder('utf-8')
    .decode(bytes)
    .replace(/^\uFEFF/, '')
    .trim();
  if (!text.startsWith('{')) return false;
  try {
    const json: unknown = JSON.parse(text);
    return (
      typeof json === 'object' &&
      json !== null &&
      !Array.isArray(json) &&
      Object.hasOwn(json, 'resultCode')
    );
  } catch {
    return false;
  }
}

/** 지분 DS002 인자 검증 (위반이면 TypeError). 원장 기록·가드·네트워크 호출 전에 실행한다 (결정적 503 방지, ADR-118) */
function assertOwnershipPeriodParams(params: OwnershipPeriodParams): void {
  if (typeof params.corpCode !== 'string' || !CORP_CODE_RE.test(params.corpCode)) {
    throw new TypeError('corpCode 는 8자리 숫자여야 합니다.');
  }
  if (!Number.isInteger(params.bsnsYear) || params.bsnsYear < 2000 || params.bsnsYear > 2100) {
    throw new TypeError('bsnsYear 는 2000~2100 의 정수여야 합니다.');
  }
  if (!MULTI_ACNT_REPRT_CODES.includes(params.reprtCode)) {
    throw new TypeError('reprtCode 가 올바르지 않습니다.');
  }
}

function isTimeoutError(err: unknown): boolean {
  return err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
}

export function createOpenDartClient(options: OpenDartClientOptions): OpenDartClient {
  const {
    db,
    clock,
    sleep,
    logger,
    apiKey,
    timeoutMs,
    maxRetries,
    retryBaseMs,
    softCap,
    quotaResetHourKst,
  } = options;
  const maintenanceHaltMs = options.maintenanceHaltMs ?? DEFAULT_MAINTENANCE_HALT_MS;
  const monotonicNow = options.monotonicNow ?? (() => performance.now());
  /** 엔드포인트별 실제 상한 (원문은 documentMaxBytes 가 더 작으면 그 값) */
  const maxBytesFor = (endpoint: DartEndpoint): number => {
    const fixed = DART_RESPONSE_MAX_BYTES[endpoint];
    const doc = options.documentMaxBytes;
    if (endpoint === 'document.xml' && doc !== undefined && doc > 0 && doc < fixed) return doc;
    return fixed;
  };
  const baseUrl = options.baseUrl.replace(/\/+$/, '');
  const fingerprint = keyFingerprint(apiKey);
  // 어떤 경로로든 로그에 키가 섞이면 가려지도록 등록
  registerSecret(apiKey);

  const buildUrl = (endpoint: DartEndpoint, params: Record<string, string>): string => {
    const url = new URL(`${baseUrl}/${endpoint}`);
    url.searchParams.set('crtfc_key', apiKey);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    return url.toString();
  };

  /** HTTP 시도 1회 (가드 → 요청 → 원장 → 해석) */
  const attemptOnce = async (
    endpoint: DartEndpoint,
    params: Record<string, string>,
    ctx: DartCallContext,
  ): Promise<DartRawResult> => {
    if (ctx.signal?.aborted) throw new DartAbortedError();
    await assertDartCallAllowed(db, { now: clock.now(), purpose: ctx.purpose, softCap });

    const calledAt = clock.now();
    const t0 = monotonicNow();
    let httpStatus: number | null = null;
    let dartStatus: string | null = null;
    let errorClass: string | null = null;
    let result: DartRawResult | undefined;
    let failure: DartError | undefined;

    try {
      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeoutSignal]) : timeoutSignal;
      let res: Response;
      try {
        res = await options.fetch(buildUrl(endpoint, params), {
          method: 'GET',
          signal,
          headers: { accept: 'application/json, application/xml, application/zip, */*' },
        });
      } catch (err) {
        if (ctx.signal?.aborted) throw new DartAbortedError();
        throw new DartNetworkError(isTimeoutError(err), { cause: err });
      }
      httpStatus = res.status;
      let bytes: Uint8Array;
      try {
        bytes = await readCappedBytes(res, maxBytesFor(endpoint));
      } catch (err) {
        if (ctx.signal?.aborted) throw new DartAbortedError();
        // 상한 초과는 재시도해도 같으므로 재시도 없는 오류로 기록한다.
        // 원문은 response_too_large 로 구분하고, 그 밖의 엔드포인트는 기존대로 invalid_response
        if (err instanceof ResponseTooLargeError) {
          if (endpoint === 'document.xml') throw new DartResponseTooLargeError();
          throw new DartInvalidResponseError('OpenDART 응답이 너무 큽니다.');
        }
        throw new DartNetworkError(isTimeoutError(err), { cause: err });
      }
      // DS002 비표준 503 (ADR-118): 같은 요청은 다시 보내도 같은 결과라 재시도하지 않는다
      if (
        res.status >= 500 &&
        OWNERSHIP_PERIOD_ENDPOINTS.has(endpoint) &&
        hasResultCodeBody(bytes)
      ) {
        throw new DartHttpError(res.status, { retryable: false, errorClass: 'dart_db_error' });
      }
      if (res.status >= 400) throw new DartHttpError(res.status);

      if (isZipBytes(bytes)) {
        result = { kind: 'zip', bytes, httpStatus: res.status };
      } else {
        const parsed = parseDartStatusBody(bytes);
        if (!parsed) throw new DartUnparseableResponseError();
        dartStatus = parsed.status;
        result = {
          kind: 'status',
          httpStatus: res.status,
          dartStatus: parsed.status,
          dartMessage: parsed.message,
          json: parsed.json,
        };
      }
    } catch (err) {
      failure =
        err instanceof DartError
          ? err
          : new DartInvalidResponseError('OpenDART 응답 처리 중 오류가 발생했습니다.');
      errorClass = failure.errorClass;
    }

    // status 코드 해석 (원장 errorClass 에도 반영)
    if (result?.kind === 'status') {
      const kind = classifyDartStatus(result.dartStatus);
      if (kind !== 'ok' && kind !== 'no_data') errorClass = `dart_${result.dartStatus}`;
    }

    await recordDartCall(db, {
      calledAt,
      endpoint,
      purpose: ctx.purpose,
      corpCode: ctx.corpCode ?? null,
      rceptNo: ctx.rceptNo ?? null,
      httpStatus,
      dartStatus,
      durationMs: monotonicNow() - t0,
      errorClass,
    });

    if (failure) throw failure;
    if (!result) throw new DartInvalidResponseError('OpenDART 응답이 비어 있습니다.');
    if (result.kind === 'zip') return result;

    const { dartStatus: code, dartMessage } = result;
    const kind = classifyDartStatus(code);
    const now = clock.now();
    switch (kind) {
      case 'ok':
      case 'no_data':
        return result;
      case 'not_found':
        throw new DartNotFoundError(code, dartMessage);
      case 'rate_limited': {
        const until = rateLimitHaltUntil(now, quotaResetHourKst);
        await setDartHalt(db, {
          reason: 'rate_limited',
          until,
          dartStatus: code,
          dartMessage,
          keyFingerprint: fingerprint,
          now,
        });
        logger.warn('opendart.halt', { reason: 'rate_limited', dartStatus: code, until });
        throw new DartApiStatusError(code, dartMessage, false);
      }
      case 'maintenance': {
        const until = new Date(now.getTime() + maintenanceHaltMs);
        await setDartHalt(db, {
          reason: 'maintenance',
          until,
          dartStatus: code,
          dartMessage,
          keyFingerprint: fingerprint,
          now,
        });
        logger.warn('opendart.halt', { reason: 'maintenance', dartStatus: code, until });
        throw new DartApiStatusError(code, dartMessage, false);
      }
      case 'config_error': {
        await setDartHalt(db, {
          reason: 'config_error',
          until: null,
          dartStatus: code,
          // 상태 화면에 표시되는 문구. OpenDART 메시지는 마스킹 후 별도로 보존한다
          dartMessage: dartMessage || CONFIG_ERROR_MESSAGE,
          keyFingerprint: fingerprint,
          now,
        });
        logger.error('opendart.halt', { reason: 'config_error', dartStatus: code });
        throw new DartApiStatusError(code, dartMessage, false);
      }
      case 'retryable':
        throw new DartApiStatusError(code, dartMessage, true);
      case 'request_error':
      default:
        throw new DartApiStatusError(code, dartMessage, false);
    }
  };

  const request: OpenDartClient['request'] = (endpoint, params, ctx) =>
    withRetry(
      () => attemptOnce(endpoint, params, ctx),
      (err) => err instanceof DartError && err.retryable,
      {
        maxRetries,
        baseMs: retryBaseMs,
        sleep,
        random: options.random,
        signal: ctx.signal,
        onRetry: ({ attempt, delayMs, error }) =>
          logger.warn('opendart.retry', {
            endpoint,
            purpose: ctx.purpose,
            corpCode: ctx.corpCode ?? undefined,
            attempt,
            delayMs,
            errorClass: error instanceof DartError ? error.errorClass : 'unknown',
          }),
      },
    );

  /** 지분 엔드포인트 공통 해석: 013 → no_data, 000 → list(객체 배열) 필수 */
  const ownershipRows = async (
    endpoint: DartEndpoint,
    query: Record<string, string>,
    ctx: DartCallContext,
    corpCode: string,
  ): Promise<OwnershipRowsResult> => {
    // 단일 회사 호출이므로 원장의 corp_code 에 이 회사를 남긴다
    const raw = await request(endpoint, query, { ...ctx, corpCode });
    if (raw.kind !== 'status') {
      throw new DartInvalidResponseError(`${endpoint} 응답이 JSON 이 아닙니다.`);
    }
    if (raw.dartStatus === '013') return { kind: 'no_data' };
    const parsed = ownershipResponseSchema.safeParse(raw.json);
    if (!parsed.success) {
      throw new DartInvalidResponseError(`${endpoint} 응답 형식이 올바르지 않습니다.`);
    }
    return { kind: 'ok', rows: parsed.data.list };
  };

  const periodQuery = (params: OwnershipPeriodParams): Record<string, string> => ({
    corp_code: params.corpCode,
    bsns_year: String(params.bsnsYear),
    reprt_code: params.reprtCode,
  });

  return {
    keyFingerprint: fingerprint,
    request,

    async listFilings(params, ctx) {
      // pblntf_ty 와 pblntf_detail_ty 를 함께 보내면 상세유형이 무시된다 (P2-M0 실측).
      // 잘못된 조합은 원장 기록·네트워크 호출 전에 거부한다
      if (params.pblntfTy && params.pblntfDetailTy) {
        throw new TypeError('pblntfTy 와 pblntfDetailTy 는 함께 지정할 수 없습니다.');
      }
      const query: Record<string, string> = {};
      // corp_code 를 생략하면 시장 전체 조회 (시장 구분 일괄 갱신)
      if (params.corpCode) query.corp_code = params.corpCode;
      query.bgn_de = params.bgnDe;
      query.end_de = params.endDe;
      query.page_no = String(params.pageNo);
      query.page_count = String(params.pageCount);
      if (params.pblntfTy) query.pblntf_ty = params.pblntfTy;
      if (params.pblntfDetailTy) query.pblntf_detail_ty = params.pblntfDetailTy;
      if (params.lastReprtAt) query.last_reprt_at = params.lastReprtAt;
      const raw = await request('list.json', query, {
        ...ctx,
        corpCode: params.corpCode ?? ctx.corpCode ?? null,
      });
      if (raw.kind !== 'status') {
        throw new DartInvalidResponseError('list.json 응답이 JSON 이 아닙니다.');
      }
      if (raw.dartStatus === '013') {
        return {
          status: '013',
          message: raw.dartMessage,
          pageNo: params.pageNo,
          pageCount: params.pageCount,
          totalCount: 0,
          totalPage: 0,
          list: [],
        };
      }
      const parsed = listResponseSchema.safeParse(raw.json);
      if (!parsed.success) {
        throw new DartInvalidResponseError('list.json 응답 형식이 올바르지 않습니다.');
      }
      const d = parsed.data;
      return {
        status: d.status,
        message: safeDartMessage(d.message),
        pageNo: d.page_no,
        pageCount: d.page_count,
        totalCount: d.total_count,
        totalPage: d.total_page,
        list: d.list as DartListItem[],
      };
    },

    async getCompany(corpCode, ctx) {
      const raw = await request('company.json', { corp_code: corpCode }, { ...ctx, corpCode });
      if (raw.kind !== 'status') {
        throw new DartInvalidResponseError('company.json 응답이 JSON 이 아닙니다.');
      }
      if (raw.dartStatus === '013') return null;
      const parsed = companyResponseSchema.safeParse(raw.json);
      if (!parsed.success) {
        throw new DartInvalidResponseError('company.json 응답 형식이 올바르지 않습니다.');
      }
      const d = parsed.data;
      return {
        corpCode: d.corp_code || corpCode,
        corpName: d.corp_name,
        corpCls: d.corp_cls,
        stockCode: d.stock_code,
      };
    },

    async getMultiAccounts(params, ctx) {
      assertMultiAcntParams(params);
      const query: Record<string, string> = {
        // URLSearchParams 가 쉼표를 %2C 로 인코딩하며 OpenDART 는 이를 그대로 받는다 (P3-M0 실측)
        corp_code: params.corpCodes.join(','),
        bsns_year: String(params.bsnsYear),
        reprt_code: params.reprtCode,
      };
      // 여러 회사를 묶은 호출이므로 원장의 corp_code 는 비운다
      const raw = await request('fnlttMultiAcnt.json', query, { ...ctx, corpCode: null });
      if (raw.kind !== 'status') {
        throw new DartInvalidResponseError('fnlttMultiAcnt.json 응답이 JSON 이 아닙니다.');
      }
      if (raw.dartStatus === '013') return { kind: 'no_data' };
      const parsed = multiAcntResponseSchema.safeParse(raw.json);
      if (!parsed.success) {
        throw new DartInvalidResponseError('fnlttMultiAcnt.json 응답 형식이 올바르지 않습니다.');
      }
      return { kind: 'ok', rows: parsed.data.list as DartMultiAcntRow[] };
    },

    async getFullStatement(params, ctx) {
      assertFullStatementParams(params);
      const query: Record<string, string> = {
        corp_code: params.corpCode,
        bsns_year: String(params.bsnsYear),
        reprt_code: params.reprtCode,
        fs_div: params.fsDiv,
      };
      // 단일 회사 호출이므로 원장의 corp_code 에 이 회사를 남긴다
      const raw = await request('fnlttSinglAcntAll.json', query, {
        ...ctx,
        corpCode: params.corpCode,
      });
      if (raw.kind !== 'status') {
        throw new DartInvalidResponseError('fnlttSinglAcntAll.json 응답이 JSON 이 아닙니다.');
      }
      if (raw.dartStatus === '013') return { kind: 'no_data' };
      const parsed = fullStatementResponseSchema.safeParse(raw.json);
      if (!parsed.success) {
        throw new DartInvalidResponseError('fnlttSinglAcntAll.json 응답 형식이 올바르지 않습니다.');
      }
      return {
        kind: 'ok',
        rows: parsed.data.list as DartFullStatementRow[],
        // 원본 보관용: 파싱된 응답 객체 그대로 (검증 기본값이 섞이지 않도록 zod 결과가 아닌 원래 JSON)
        body: raw.json as Record<string, unknown>,
      };
    },

    async getMajorStock(params, ctx) {
      if (typeof params.corpCode !== 'string' || !CORP_CODE_RE.test(params.corpCode)) {
        throw new TypeError('corpCode 는 8자리 숫자여야 합니다.');
      }
      // 페이징 인자는 무시되므로(P4-M0) corp_code 만 보낸다
      return ownershipRows('majorstock.json', { corp_code: params.corpCode }, ctx, params.corpCode);
    },

    async getMajorHolders(params, ctx) {
      assertOwnershipPeriodParams(params);
      return ownershipRows('hyslrSttus.json', periodQuery(params), ctx, params.corpCode);
    },

    async getMajorHolderChanges(params, ctx) {
      assertOwnershipPeriodParams(params);
      return ownershipRows('hyslrChgSttus.json', periodQuery(params), ctx, params.corpCode);
    },

    async getStockTotals(params, ctx) {
      assertOwnershipPeriodParams(params);
      return ownershipRows('stockTotqySttus.json', periodQuery(params), ctx, params.corpCode);
    },

    async downloadCorpCode(ctx) {
      const raw = await request('corpCode.xml', {}, { purpose: 'master', ...ctx });
      if (raw.kind !== 'zip') {
        throw new DartInvalidResponseError('corpCode.xml 응답이 ZIP 이 아닙니다.');
      }
      return raw.bytes;
    },

    async downloadDocument(rceptNo, ctx) {
      const raw = await request('document.xml', { rcept_no: rceptNo }, { ...ctx, rceptNo });
      if (raw.kind === 'zip') return raw.bytes;
      // 문서 조회의 013 은 접수번호 오류 (스파이크 S3) → 원문 없음으로 취급
      if (raw.dartStatus === '013') throw new DartNotFoundError(raw.dartStatus, raw.dartMessage);
      throw new DartInvalidResponseError('document.xml 응답이 ZIP 이 아닙니다.');
    },
  };
}

/** 로그용: 요청 URL 을 마스킹해서 돌려준다 (테스트/디버그 보조) */
export function describeDartRequest(url: string): string {
  return maskDartUrl(url);
}

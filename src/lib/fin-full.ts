// 전체 재무제표(fnlttSinglAcntAll.json, P3-M3) 의 저장 형식·상태 코드·공용 규칙 (브라우저·서버 공용, isomorphic).
// 워커(src/core/financials/full-*.ts)가 쓰고 웹 읽기 모델(src/server/queries/full-statements.ts)이 같은 스키마로 다시 검증한다.
// - 저장 행(fin_full_statement.rows 의 원소)은 { sj, id, nm, detail, ord, amt, cur? } 이다.
//   amt 는 원 단위 정확 정수 "문자열"(^-?\d+$) 또는 null 이다. JSON 숫자로 두면 pg 드라이버의 JSON.parse 가
//   2^53 을 넘는 값을 반올림하므로 절대 숫자로 저장하지 않는다.
// - 표준 계정 ID 는 'ifrs-full_' 또는 'dart_' 로 시작한다. 그 밖('-표준계정코드 미사용-' 등)은 비표준이다 (ADR-090).
// 서버 모듈(src/core, src/db 등)을 import 하지 않는다.

import { z } from 'zod';

/** 전체 재무제표 조회 대상 보고서 (사업보고서만, D1) */
export const FIN_FULL_REPRT_CODE = '11011';

/** 재무제표 구분 (응답 sj_div). 순서는 응답 순서와 같다 */
export const FIN_FULL_SJ_DIVS = ['BS', 'IS', 'CIS', 'CF', 'SCE'] as const;
export type FinFullSjDiv = (typeof FIN_FULL_SJ_DIVS)[number];

/** 저장 행 필드 길이 상한 (넘으면 워커가 버리고 rejected_count 로 센다) */
export const FIN_FULL_ID_MAX = 300;
export const FIN_FULL_NM_MAX = 200;
export const FIN_FULL_DETAIL_MAX = 500;
/** 스냅숏 1개의 최대 행 수 (넘으면 항목 실패 too_many_rows) */
export const FIN_FULL_MAX_ROWS = 5000;

/** 금액 문자열 형식 (부호 허용 정수) */
export const FIN_FULL_AMOUNT_RE = /^-?[0-9]+$/;

/** 저장 행 1개 (jsonb) */
export const finFullStoredRowSchema = z
  .object({
    /** 재무제표 구분 */
    sj: z.enum(FIN_FULL_SJ_DIVS),
    /** 원문 account_id (표준 ID 또는 비표준 표시) */
    id: z.string().max(FIN_FULL_ID_MAX),
    /** 원문 계정명 */
    nm: z.string().min(1).max(FIN_FULL_NM_MAX),
    /** 원문 account_detail (자본변동표 구성요소, 그 밖은 '-') */
    detail: z.string().max(FIN_FULL_DETAIL_MAX),
    /** 원문 ord (해석하지 못하면 null). 표시 순서는 배열 순서다 */
    ord: z.number().int().min(0).max(99999).nullable(),
    /** 당기 금액: 원 단위 정확 정수 문자열. 값 없음('', '-')·형식 오류·int64 범위 밖은 null */
    amt: z.string().regex(FIN_FULL_AMOUNT_RE).max(20).nullable(),
    /** 스냅숏 통화와 다른 행만 그 행의 통화 */
    cur: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
  })
  .strict();
export type FinFullStoredRow = z.infer<typeof finFullStoredRowSchema>;

/**
 * jsonb rows 를 검증한다. 형식이 틀린 원소는 버리고 개수를 센다 (읽기 쪽 방어, 배열이 아니면 전부 버린 것으로 본다)
 */
export function parseFinFullRows(value: unknown): { rows: FinFullStoredRow[]; invalid: number } {
  if (!Array.isArray(value)) return { rows: [], invalid: 0 };
  const rows: FinFullStoredRow[] = [];
  let invalid = 0;
  for (const item of value) {
    const parsed = finFullStoredRowSchema.safeParse(item);
    if (parsed.success) rows.push(parsed.data);
    else invalid++;
  }
  return { rows, invalid };
}

/** 표준 계정 ID 인지 (회사 간 정렬 기준, P3-16) */
export function isStandardAccountId(id: string): boolean {
  return id.startsWith('ifrs-full_') || id.startsWith('dart_');
}

/** 주요 재무제표(비표준 비율 측정 대상, ADR-090): 재무상태표·손익계산서·포괄손익계산서·현금흐름표 */
export function isMainStatement(sj: string): boolean {
  return sj === 'BS' || sj === 'IS' || sj === 'CIS' || sj === 'CF';
}

/** 스냅숏 상태. DB CHECK(fin_full_statement_status_chk)와 같아야 한다 */
export const FIN_FULL_STATUSES = ['ok', 'no_data', 'failed'] as const;
export type FinFullStatus = (typeof FIN_FULL_STATUSES)[number];

export function isFinFullStatus(value: unknown): value is FinFullStatus {
  return typeof value === 'string' && (FIN_FULL_STATUSES as readonly string[]).includes(value);
}

/** 화면 탭 (U8·U9): 재무상태표 / 손익계산서(포괄손익 포함) / 현금흐름표. 자본변동표는 저장만 하고 표시하지 않는다 */
export const FULL_SJ_GROUPS = ['bs', 'pl', 'cf'] as const;
export type FullSjGroup = (typeof FULL_SJ_GROUPS)[number];

/** 탭별 원문 구분 (pl 은 IS 다음 CIS 를 합친다, U9) */
export const FULL_SJ_GROUP_DIVS: Record<FullSjGroup, readonly FinFullSjDiv[]> = {
  bs: ['BS'],
  pl: ['IS', 'CIS'],
  cf: ['CF'],
};

export const FULL_SJ_GROUP_LABELS: Record<FullSjGroup, string> = {
  bs: '재무상태표',
  pl: '손익계산서(포괄손익 포함)',
  cf: '현금흐름표',
};

export function isFullSjGroup(value: unknown): value is FullSjGroup {
  return typeof value === 'string' && (FULL_SJ_GROUPS as readonly string[]).includes(value);
}

/** finFetchFullDedupeKey 의 접두사 (SQL 에서 접두사 || corp_code 로 만들 때 쓴다) */
export const FIN_FETCH_FULL_DEDUPE_PREFIX = 'fin.fetch_full:';

/**
 * fin.fetch_full 의 dedupe 키 (회사당 활성 작업 최대 1건).
 * 큐 정의(src/core/jobs/queues.ts)·관리자 라우트·스케줄러 스윕·웹 읽기 모델(대기 중 표시)이 함께 쓴다
 */
export function finFetchFullDedupeKey(corpCode: string): string {
  return `${FIN_FETCH_FULL_DEDUPE_PREFIX}${corpCode}`;
}

/** 관리자 전용 오류 라벨 (errorClass 는 짧은 분류명, 메시지·본문은 저장하지 않는다) */
const FIN_FULL_ERROR_LABELS: Record<string, string> = {
  invalid_response: '응답 형식 오류',
  response_too_large: '응답이 너무 큼',
  too_many_rows: '행 수가 너무 많음',
  all_rows_rejected: '응답 행을 모두 해석하지 못함 (형식 변경 가능성)',
  unstorable_response: '응답을 저장할 수 없음 (허용되지 않는 문자)',
  http_5xx: 'OpenDART 서버 오류 (HTTP 5xx)',
  http_4xx: 'OpenDART 요청 오류 (HTTP 4xx)',
  timeout: '요청 시간 초과',
  network: '네트워크 오류',
};

/** errorClass(+ OpenDART status) → 관리자용 한국어 라벨. 없으면 null */
export function finFullErrorLabel(
  errorClass: string | null,
  dartStatus: string | null,
): string | null {
  if (!errorClass) return null;
  const dart = /^dart_([0-9]{3})$/.exec(errorClass);
  if (dart) return `OpenDART 오류 (상태 코드 ${dart[1]})`;
  const base = Object.hasOwn(FIN_FULL_ERROR_LABELS, errorClass)
    ? FIN_FULL_ERROR_LABELS[errorClass]!
    : `기타 오류 (${errorClass})`;
  return dartStatus && /^[0-9]{3}$/.test(dartStatus) ? `${base}, 상태 코드 ${dartStatus}` : base;
}

// 지분·주주 데이터 적재(P4-M1)의 공용 상수·키·실행 상태 형식 (브라우저·서버 공용, isomorphic).
// 워커(src/core/ownership/*)가 쓰고, 웹(상태 화면 읽기 모델·관리자 갱신 라우트)이 같은 정의로 읽는다.
// - 출처(source): 회사 단위 2개(majorstock 대량보유 상황보고, d001_list 이전 5% 보고 목록)와
//   기간(사업연도) 단위 3개(hyslr 최대주주 현황, hyslr_chg 최대주주 변동현황, stock_tot 주식의 총수).
// - 지분 수는 정확 정수(bigint), 지분율은 정확 소수(numeric, 문자열)로만 다룬다. Number() 로 바꾸지 않는다.
// 서버 모듈(src/core, src/db 등)을 import 하지 않는다.

import { z } from 'zod';

/** 회사 단위 출처 (own_source_state.source). DB CHECK 와 같아야 한다 */
export const OWN_CORP_SOURCES = ['majorstock', 'd001_list'] as const;
export type OwnCorpSource = (typeof OWN_CORP_SOURCES)[number];

/** 기간 단위 출처 (own_period_report.source). DB CHECK 와 같아야 한다 */
export const OWN_PERIOD_SOURCES = ['hyslr', 'hyslr_chg', 'stock_tot'] as const;
export type OwnPeriodSource = (typeof OWN_PERIOD_SOURCES)[number];

/** 모든 출처 (상태 화면 표시 순서) */
export const OWNERSHIP_SOURCES = [...OWN_CORP_SOURCES, ...OWN_PERIOD_SOURCES] as const;
export type OwnershipSource = (typeof OWNERSHIP_SOURCES)[number];

/** 출처별 한국어 이름 (상태 화면) */
export const OWNERSHIP_SOURCE_LABELS: Record<OwnershipSource, string> = {
  majorstock: '대량보유 상황보고 (최근 약 2년)',
  d001_list: '이전 5% 보고 목록 (메타데이터)',
  hyslr: '최대주주 현황',
  hyslr_chg: '최대주주 변동현황',
  stock_tot: '주식의 총수',
};

export function isOwnCorpSource(value: unknown): value is OwnCorpSource {
  return typeof value === 'string' && (OWN_CORP_SOURCES as readonly string[]).includes(value);
}

export function isOwnPeriodSource(value: unknown): value is OwnPeriodSource {
  return typeof value === 'string' && (OWN_PERIOD_SOURCES as readonly string[]).includes(value);
}

export function isOwnershipSource(value: unknown): value is OwnershipSource {
  return typeof value === 'string' && (OWNERSHIP_SOURCES as readonly string[]).includes(value);
}

/** 항목 상태. DB CHECK(own_source_state_status_chk, own_period_report_status_chk)와 같아야 한다 */
export const OWN_STATUSES = ['ok', 'no_data', 'failed'] as const;
export type OwnStatus = (typeof OWN_STATUSES)[number];

/** 대상 사업연도 수 (최신 L = KST 연도 − 1 부터 L − 4 까지) */
export const OWNERSHIP_YEARS = 5;
/** 기간 단위 출처가 조회하는 보고서 (사업보고서만) */
export const OWNERSHIP_REPRT_CODE = '11011';
/** 이전 5% 보고 목록(list.json D001) 조회 시작일 (고정, 사용자 결정) */
export const OWNERSHIP_LIST_BGN_DE = '20150101';
/** 이전 5% 보고 목록 페이지 크기 */
export const OWNERSHIP_LIST_PAGE_COUNT = 100;
/** 이전 5% 보고 목록 최대 페이지 수 (넘으면 앞 페이지만 저장하고 대체됨 표시를 건너뛴다) */
export const OWNERSHIP_LIST_MAX_PAGES = 10;
/** 응답 1건의 최대 행 수 (넘으면 항목 실패 too_many_rows. 스파이크 최대 41행) */
export const OWNERSHIP_MAX_ROWS = 500;
/** 자유 텍스트(보고 사유·비고·이름 등) 최대 길이 (코드 포인트) */
export const OWNERSHIP_TEXT_MAX = 2000;
/** 자동 갱신 주기 기본값 (일, OWNERSHIP_REFRESH_DAYS) */
export const DEFAULT_OWNERSHIP_REFRESH_DAYS = 7;

/** ownershipRefreshDedupeKey 의 접두사 (SQL 에서 접두사 || corp_code 로 만들 때 쓴다) */
export const OWNERSHIP_REFRESH_DEDUPE_PREFIX = 'ownership.refresh:';

/**
 * ownership.refresh 의 dedupe 키 (회사당 활성 작업 최대 1건).
 * 큐 정의(src/core/jobs/queues.ts)·관리자 라우트·스케줄러 스윕이 함께 쓴다
 */
export function ownershipRefreshDedupeKey(corpCode: string): string {
  return `${OWNERSHIP_REFRESH_DEDUPE_PREFIX}${corpCode}`;
}

/**
 * D4 이름 키: NFKC(㈜ → (주), 전각 → 반각 포함) → 모든 공백 제거 → '주식회사' 를 '(주)' 로.
 * 같은 주주의 표기 차이를 묶는 데 쓴다 (P4-M2 읽기 모델이 다시 쓴다)
 */
export function holderNameKey(name: string): string {
  return name
    .normalize('NFKC')
    .replace(/\s+/g, '')
    .replace(/주식회사/g, '(주)');
}

/** 실행을 멈춘 사유 (공개 코드). src/core/ingestion/errors.ts 의 StopReason 과 같아야 한다 */
export const OWNERSHIP_STOP_REASONS = [
  'rate_limited',
  'config_error',
  'maintenance',
  'soft_cap',
  'aborted',
] as const;
export type OwnershipStopReason = (typeof OWNERSHIP_STOP_REASONS)[number];

/** 마지막 실행 결과 */
export const OWNERSHIP_RUN_OUTCOMES = ['completed', 'noop', 'deferred', 'yielded'] as const;
export type OwnershipRunOutcome = (typeof OWNERSHIP_RUN_OUTCOMES)[number];

/** 상태 화면 문구 (공개) */
export const OWNERSHIP_RUN_OUTCOME_LABELS: Record<OwnershipRunOutcome, string> = {
  completed: '완료',
  noop: '할 일 없음',
  deferred: '보류 (자동 재개 예정)',
  yielded: '정기 폴링에 양보 (곧 이어서 실행)',
};

export const OWNERSHIP_STOP_REASON_LABELS: Record<OwnershipStopReason, string> = {
  rate_limited: 'OpenDART 호출 한도 초과',
  config_error: 'OpenDART 인증키 설정 오류',
  maintenance: 'OpenDART 점검',
  soft_cap: '일일 소프트 상한 도달',
  aborted: '작업 중단',
};

/**
 * system_state['ownership_run'] 값: 마지막 지분 갱신 실행 (회사 1곳).
 * deferredSince 는 연속 보류 동안 처음 보류된 시각을 유지하고 completed 에서 비운다 (P4-2 "보류 상태").
 * pendingManual: halt·소프트 상한으로 보류된 수동 갱신 요청 (회사 코드 → 요청 시각 requestedAt).
 * 스케줄러 스윕이 해제 후 같은 requestedAt 으로 수동 작업을 다시 등록하고, 그 회사의 수동 실행이 끝나면(completed·noop) 지운다.
 * 비어 있으면 키를 두지 않는다. 회사 코드가 담기므로 웹 응답(DTO)에는 넣지 않는다 (관리자 전용 정보)
 */
export const ownershipRunValueSchema = z
  .object({
    at: z.iso.datetime(),
    corpCode: z.string().regex(/^[0-9]{8}$/),
    outcome: z.enum(OWNERSHIP_RUN_OUTCOMES),
    stopReason: z.enum(OWNERSHIP_STOP_REASONS).nullable(),
    deferredSince: z.iso.datetime().nullable(),
    pendingManual: z.record(z.string().regex(/^[0-9]{8}$/), z.iso.datetime()).optional(),
  })
  .strict();
export type OwnershipRunValue = z.infer<typeof ownershipRunValueSchema>;

/** 저장된 값을 해석한다. 형식이 틀리면 null */
export function parseOwnershipRunValue(value: unknown): OwnershipRunValue | null {
  const parsed = ownershipRunValueSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** 8자리 숫자 회사 코드 (링크 경로·쿼리에 넣어도 안전한 형식만) */
const OWNERSHIP_CORP_CODE_RE = /^[0-9]{8}$/;

/** 지분 현황 상세 화면 경로 '/ownership/{corpCode}' (P4-28). 형식이 틀리면 null */
export function ownershipHref(corpCode: string | null | undefined): string | null {
  if (typeof corpCode !== 'string' || !OWNERSHIP_CORP_CODE_RE.test(corpCode)) return null;
  return `/ownership/${corpCode}`;
}

/** 지분 CSV 내려받기 경로 '/api/ownership/export?corpCode={corpCode}' (P4-27). 형식이 틀리면 null */
export function ownershipExportHref(corpCode: string | null | undefined): string | null {
  if (typeof corpCode !== 'string' || !OWNERSHIP_CORP_CODE_RE.test(corpCode)) return null;
  return `/api/ownership/export?corpCode=${corpCode}`;
}

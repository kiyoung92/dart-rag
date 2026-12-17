// Phase 1 프런트엔드 ↔ 백엔드 계약 (DTO 타입과 공용 상수).
// - Route Handler 의 요청/응답 본문과 src/server/queries/* 읽기 모델의 반환 타입을 정의한다.
// - 이 파일은 타입과 순수 상수만 담는다. 서버 전용 모듈을 import 하지 않으므로
//   클라이언트 컴포넌트에서도 import 할 수 있다.
// - 모든 날짜/시각 문자열: 시각은 ISO 8601(UTC, 예: '2026-12-02T01:23:45.000Z'),
//   영업일 날짜는 KST 기준 'YYYY-MM-DD'. 화면 표시는 src/lib/kst-format.ts 를 사용한다.
// - 공시 카테고리 표는 isomorphic 모듈 src/lib/categories.ts 에서 다시 내보낸다.

import type { CategoryKey } from '@/lib/categories';
import { LLM_ERROR_LABELS as LLM_ERROR_LABEL_MAP } from '@/lib/llm-settings';
import type {
  LlmActiveProvider,
  LlmErrorCode,
  LlmProviderId,
  OllamaExcludedReason,
} from '@/lib/llm-settings';
import type { MarketSyncErrorCode } from '@/lib/market-sync-errors';
import type { FinLoadStatus, FinStopReason } from '@/lib/fin-bulk';
import type { OwnershipRunOutcome, OwnershipSource, OwnershipStopReason } from '@/lib/ownership';

// ---------------------------------------------------------------------------
// 공통
// ---------------------------------------------------------------------------

/** 시장 구분: Y=유가증권, K=코스닥, N=코넥스, E=기타. list.json 수집 전에는 null */
export type CorpCls = 'Y' | 'K' | 'N' | 'E';
export type BackfillStatus = 'pending' | 'running' | 'done' | 'paused_cap';

/** 현재는 관심 회사가 아닌(등록이 종료된) 회사 표시 문구 */
export const FORMER_WATCH_LABEL = '이전 관심 회사';
/** 관심 회사별 5% 대량보유 알림 설정 표시 문구 */
export const LARGE_HOLDING_ALERT_LABELS = {
  on: '대량보유 알림 켜짐',
  off: '대량보유 알림 꺼짐',
} as const;
export const CORP_CLS_LABELS: Record<CorpCls, string> = {
  Y: '유가증권',
  K: '코스닥',
  N: '코넥스',
  E: '기타',
};
export const BACKFILL_STATUS_LABELS: Record<BackfillStatus, string> = {
  pending: '백필 대기',
  running: '백필 중',
  done: '백필 완료',
  paused_cap: '백필 대기(호출 한도)',
};

/**
 * 활성 관심 회사 최대 수 (추가할 때만 검사).
 * core 의 MAX_WATCHED_COMPANIES 와 같아야 한다 (core 는 server 를 import 할 수 없어 값을 따로 둔다).
 */
export const WATCHLIST_LIMIT = 11;
/** 회사 검색 최대 결과 수 */
export const COMPANY_SEARCH_MAX_LIMIT = 20;
/** 회사 검색어 길이 */
export const COMPANY_SEARCH_QUERY_MIN = 1;
export const COMPANY_SEARCH_QUERY_MAX = 50;
/** 피드·알림 페이지 크기 */
export const PAGE_SIZE = 50;

// ---------------------------------------------------------------------------
// 오류
// ---------------------------------------------------------------------------

/** 모든 Route Handler 의 오류 코드 */
export type ApiErrorCode =
  | 'invalid_input'
  | 'invalid_credentials'
  | 'too_many_attempts'
  | 'server_busy'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'corp_not_found'
  | 'already_watched'
  | 'watchlist_limit_reached'
  | 'not_watched'
  | 'workspace_not_empty'
  | 'master_empty'
  | 'already_running'
  | 'dart_halted'
  | 'not_config_error'
  | 'already_indexing'
  | 'not_retryable'
  | 'report_not_ready'
  | 'llm_disabled'
  | 'already_pending'
  | 'question_pending'
  | 'config_error'
  | 'model_not_available'
  | 'encryption_not_configured'
  | 'rate_limited'
  | 'internal_error';

/** 오류 응답 본문. message 는 한국어이며 화면에 그대로 표시할 수 있다. */
export interface ApiErrorBody {
  error: { code: ApiErrorCode; message: string };
}

// ---------------------------------------------------------------------------
// 인증
// ---------------------------------------------------------------------------

/** POST /api/auth/login 요청 (성공: 204 + Set-Cookie) */
export interface LoginRequest {
  username: string;
  password: string;
}

/** GET /api/auth/session 응답 */
export interface SessionResponse {
  authenticated: boolean;
}

/** getSession() (RSC) 반환 */
export interface SessionInfo {
  isAdmin: boolean;
}

// ---------------------------------------------------------------------------
// 회사 검색 / 워크스페이스
// ---------------------------------------------------------------------------

/** GET /api/admin/companies/search?q=&limit= 의 항목 */
export interface CompanySearchItem {
  corpCode: string;
  corpName: string;
  /** 영숫자 6자 종목코드, 비상장사는 null */
  stockCode: string | null;
  /** 시장 구분 (아직 모르면 null) */
  corpCls: CorpCls | null;
  isListed: boolean;
  /** 현재 관심 회사로 등록되어 있으면 true */
  isWatched: boolean;
}

export interface CompanySearchResponse {
  items: CompanySearchItem[];
}

/** 워크스페이스 구성원 (현재 또는 이력) */
export interface Member {
  memberId: number;
  corpCode: string;
  corpName: string;
  stockCode: string | null;
  corpCls: CorpCls | null;
  /** 이 회사의 5% 대량보유 공시를 알림으로 만들지 여부 */
  largeHoldingAlert: boolean;
  /** ISO 시각 */
  effectiveFrom: string;
  /** ISO 시각. null 이면 현재 활성 */
  effectiveTo: string | null;
  backfillStatus: BackfillStatus;
  backfillCompletedAt: string | null;
}

/** getWorkspace() 및 워크스페이스 변경 API 응답 */
export interface WorkspaceDTO {
  /** 현재 관심 회사 (등록 시각, memberId 오름차순) */
  companies: Member[];
  /** 종료된 구성원 이력 (effectiveTo 내림차순) */
  history: Member[];
  /** 관심 회사가 1곳 이상이면 true */
  isConfigured: boolean;
  /** 활성 관심 회사 최대 수 (WATCHLIST_LIMIT) */
  companyLimit: number;
}

/** POST /api/admin/workspace/companies 요청 */
export interface CorpCodeRequest {
  corpCode: string;
}

/** PATCH /api/admin/workspace/companies/{corpCode} 요청 */
export interface LargeHoldingAlertRequest {
  largeHoldingAlert: boolean;
}

export interface SeedCandidate {
  corpCode: string;
  corpName: string;
  stockCode: string | null;
}

/** POST /api/admin/workspace/seed-demo 응답 */
export interface SeedDemoResponse {
  workspace: WorkspaceDTO;
  resolved: Array<{ name: string; corpCode: string }>;
  unresolved: Array<{
    name: string;
    reason: 'not_found' | 'ambiguous';
    candidates: SeedCandidate[];
  }>;
}

/** 작업 등록 API(마스터 동기화, 시장 구분 갱신, 즉시 폴링) 202 응답 */
export interface JobAcceptedResponse {
  jobId: number;
}

// ---------------------------------------------------------------------------
// 피드 / 알림 / 공시 상세 (M2–M4 에서 구현, 계약은 지금 고정)
// ---------------------------------------------------------------------------

/**
 * 공시 카테고리 키. 키·라벨·알림 대상 여부 표는 src/lib/categories.ts (CATEGORY_DEFS),
 * 분류 규칙 표는 src/core/classify/rules.ts 에 있다.
 */
export type { CategoryKey, CategoryDef } from '@/lib/categories';
export { CATEGORY_DEFS, CATEGORY_KEYS, categoryLabel, isAlertCategory } from '@/lib/categories';
export type { MarketSyncErrorCode } from '@/lib/market-sync-errors';
export {
  MARKET_SYNC_ERROR_CODES,
  MARKET_SYNC_ERROR_LABELS,
  isMarketSyncErrorCode,
} from '@/lib/market-sync-errors';
export type { FinLoadStatus, FinStopReason } from '@/lib/fin-bulk';
export {
  FIN_LOAD_STATUSES,
  FIN_LOAD_STATUS_LABELS,
  FIN_STOP_REASONS,
  FIN_STOP_REASON_LABELS,
  isFinLoadStatus,
  isFinStopReason,
} from '@/lib/fin-bulk';

export interface FeedItemDTO {
  rceptNo: string;
  corpCode: string;
  corpName: string;
  /** 구성원 이력이 있고 현재 관심 회사가 아니면 true ("이전 관심 회사" 배지). 이력이 없는 회사는 false */
  isFormer: boolean;
  category: CategoryKey;
  categoryLabel: string;
  isAlertCategory: boolean;
  /** 정규화된 보고서명 (공백 정리, 접두 포함) */
  reportNm: string;
  /** 패딩 뒤 자유 텍스트 접미 */
  reportNmDetail: string | null;
  /** 대괄호 접두 (예: ['기재정정']) — 라벨로 표시 */
  prefixes: string[];
  isAmendment: boolean;
  /** 종속회사/자회사 주요경영사항 변형이면 true ("종속회사" 배지) */
  isSubsidiary: boolean;
  /** 정정 공시의 추정 원본 ("추정 원본" 링크). 찾지 못하면 null */
  originalRceptNo: string | null;
  /** KST 'YYYY-MM-DD' (API 의 rcept_dt 그대로, rcept_no 에서 유도하지 않음) */
  rceptDt: string;
  flrNm: string | null;
  /** 시장 구분 (회사 마스터 우선, 없으면 공시 수집 시점 값). 모르면 null → "시장 미확인" */
  corpCls: CorpCls | null;
  hasAlert: boolean;
  /** 백필(과거 공시)로 수집됨 → "과거" 라벨 */
  isBackfill: boolean;
  /** DART 원문 뷰어 URL (새 탭, rel="noopener noreferrer") */
  dartViewerUrl: string;
}

/** 피드 URL 쿼리 (src/lib/feed-query.ts 가 파싱/직렬화) */
export interface FeedQuery {
  companies: string[];
  categories: CategoryKey[];
  amend: boolean;
  /** KST 'YYYY-MM-DD' */
  from: string | null;
  to: string | null;
  alertOnly: boolean;
  former: boolean;
  /** 1부터 */
  page: number;
}

/**
 * 피드 회사 목록 항목 (필터 선택지 + 빈 피드 안내용, AC13).
 * 기본은 현재 관심 회사, former=true 이면 이전 관심 회사도 포함한다.
 */
export interface FeedCompanyDTO {
  corpCode: string;
  corpName: string;
  /** 구성원 이력이 있고 현재 관심 회사가 아니면 true (목록은 구성원 이력이 있는 회사만 담는다) */
  isFormer: boolean;
  corpCls: CorpCls | null;
  /** 마지막 성공 수집 시각 (ISO). 아직 없으면 null */
  lastSuccessAt: string | null;
  /** 이 회사의 저장된 공시 전체 건수 (필터와 무관). 0 이면 "최근 N일간 공시 없음" 안내 */
  filingCount: number;
  backfillStatus: BackfillStatus | null;
}

export interface FeedPage {
  items: FeedItemDTO[];
  /** 1부터. 요청한 page 그대로 (범위를 넘으면 items 가 빈 배열) */
  page: number;
  pageSize: number;
  /** 필터 조건에 맞는 전체 건수 */
  total: number;
  /** 필터 선택지 및 "최근 N일간 공시 없음" 안내용 회사 목록 */
  companies: FeedCompanyDTO[];
  /** 수집 범위 일수 (백필 기간, BACKFILL_DAYS). "최근 N일간 공시 없음" 의 N */
  coverageDays: number;
}

/** getFeed() 반환 (FeedPage 별칭) */
export type FeedResult = FeedPage;

export type SummaryStatus =
  | 'queued'
  | 'waiting_source'
  | 'generating'
  | 'ready'
  | 'no_source'
  | 'validation_failed'
  | 'cap_exceeded'
  | 'failed'
  | 'disabled';

/** 요약 상태별 화면 문구 */
export const SUMMARY_STATUS_LABELS: Record<SummaryStatus, string> = {
  queued: '요약 생성 중',
  waiting_source: '요약 생성 중',
  generating: '요약 생성 중',
  ready: '요약 완료',
  no_source: '원문 없음',
  validation_failed: '요약 검증 실패 — 원문 확인',
  cap_exceeded: '요약 한도 초과',
  failed: '요약 실패',
  disabled: '요약 비활성',
};

/** 모든 요약에 표시해야 하는 라벨 (AC23) */
export const AI_SUMMARY_LABEL = 'AI 생성 요약 — 원문을 확인하세요';

export interface AlertDTO {
  id: number;
  rceptNo: string;
  corpCode: string;
  corpName: string;
  /** 현재 해당 회사가 관심 회사가 아니면 true */
  isFormer: boolean;
  category: CategoryKey;
  categoryLabel: string;
  reportNm: string;
  reportNmDetail: string | null;
  prefixes: string[];
  isAmendment: boolean;
  isSubsidiary: boolean;
  originalRceptNo: string | null;
  rceptDt: string;
  flrNm: string | null;
  createdAt: string;
  readAt: string | null;
  summaryStatus: SummaryStatus | null;
  dartViewerUrl: string;
  /**
   * 지분 현황 화면 링크 '/ownership/{corpCode}' (P4-28). /ownership/{corpCode} 가 ok 화면을 그릴 때만
   * (관심 회사이거나 지분 데이터가 있는 회사), 아니면 null. 읽음·분류·전송과 무관하다
   */
  ownershipHref: string | null;
}

/**
 * 알림함 URL 쿼리 (src/lib/alerts-query.ts 가 파싱/직렬화).
 * 이전 관심 회사의 알림도 항상 포함한다 (M4 D7). unreadOnly 는 관리자에게만 적용된다.
 */
export interface AlertsQuery {
  /** 1부터 */
  page: number;
  /** "안 읽음만" 필터 (관리자 전용. 방문자는 무시하고 정규 URL 로 이동) */
  unreadOnly: boolean;
}

export interface AlertsPage {
  /** created_at DESC, id DESC */
  items: AlertDTO[];
  /** 1부터. 요청한 page 그대로 (범위를 넘으면 items 가 빈 배열) */
  page: number;
  pageSize: number;
  /** 조건(unreadOnly)에 맞는 전체 건수 */
  total: number;
  /** 읽지 않은 알림 전체 수. 방문자(읽음 상태 비공개)는 null */
  unreadCount: number | null;
  /** 전체 알림 중 가장 큰 id (읽음 상태 무관). "모두 읽음" 의 upToId 로 쓴다. 알림이 없으면 null */
  latestAlertId: number | null;
}

/** 읽음 상태 표시 문구 (관리자 전용) */
export const READ_STATE_LABELS = { unread: '안 읽음', read: '읽음' } as const;
/** 알림함 "안 읽음만" 필터 문구 (관리자 전용) */
export const UNREAD_FILTER_LABEL = '안 읽음만';

/**
 * GET /api/admin/alerts/unread-count 응답 (관리자 전용, 읽음 상태는 관리자에게만 공개 — M4 D4).
 * count 는 이전 관심 회사를 포함한 읽지 않은 알림 전체 수
 */
export interface UnreadCountResponse {
  count: number;
}

/**
 * POST /api/admin/alerts/read-all 요청 (본문 생략 가능).
 * upToId 를 주면 id <= upToId 인 알림만 읽음 처리한다 (화면을 본 뒤 도착한 알림은 남긴다)
 */
export interface MarkAllReadRequest {
  upToId?: number;
}

/** POST /api/admin/alerts/read-all 응답 */
export interface MarkAllReadResponse {
  /** 이번 요청으로 읽음 처리된 알림 수 */
  updated: number;
}

// 관리자 알림 API (모두 관리자 세션 + 동일 출처, POST 는 X-Requested-With: fetch 필요, Cache-Control: no-store)
//   GET  /api/admin/alerts/unread-count  → 200 UnreadCountResponse (GET 이라 요청 상한을 소비하지 않음)
//   POST /api/admin/alerts/{id}/read     → 204 (멱등, 처음 읽은 시각 유지). 404 not_found, 400 invalid_input
//   POST /api/admin/alerts/read-all      { upToId? } → 200 MarkAllReadResponse

export interface CitationDTO {
  id: number;
  fileName: string;
  paraId: string;
  quote: string;
}

/**
 * 공시 상세의 요약 (M5). filing_summary 행이 없으면 FilingDetailDTO.summary 는 null 이고 요약 섹션을 그리지 않는다 (P3).
 * 방문자와 관리자가 같은 내용을 본다 (P9). output_raw 원문은 담지 않는다 (M5-17).
 */
export interface SummaryDTO {
  status: SummaryStatus;
  /** SUMMARY_STATUS_LABELS[status] */
  label: string;
  /** status 가 ready 일 때만 채운다 (seq 순). 그 밖에는 빈 배열 */
  bullets: Array<{ text: string; citations: CitationDTO[] }>;
  provider: string | null;
  modelUsed: string | null;
  promptVersion: string | null;
  /** ready 일 때 completed_at (ISO), 그 밖에는 null */
  generatedAt: string | null;
  /** 원문이 길어 앞부분만 요약에 썼는지 (true 일 때 SUMMARY_TRUNCATED_NOTICE 표시, P8) */
  truncated: boolean;
  /** 인용 검증에 실패한 인용·글머리표를 버렸는지 (true 일 때 SUMMARY_PARTIAL_NOTICE 표시, P5) */
  partial: boolean;
  /** 원문 수집 상태 (filing_document 행이 없으면 null) */
  sourceStatus: SourceStatus | null;
}

/** 일부 인용·글머리표를 버린 요약에 표시하는 안내 (P5) */
export const SUMMARY_PARTIAL_NOTICE = '일부 항목은 인용 검증에 실패해 제외되었습니다';
/** 원문 앞부분만 요약한 경우의 안내 (P8) */
export const SUMMARY_TRUNCATED_NOTICE = '원문이 길어 앞부분만 요약에 사용했습니다';
/** 요약·원문 뷰어의 출처 표시 (P9) */
export const SOURCE_ATTRIBUTION = '출처: 금융감독원 DART';

export interface FilingDetailDTO {
  filing: FeedItemDTO;
  alert: { id: number; createdAt: string; readAt: string | null } | null;
  summary: SummaryDTO | null;
  original: { rceptNo: string; reportNm: string; rceptDt: string } | null;
  /** 지분 현황 화면 링크 '/ownership/{corpCode}' (P4-28). AlertDTO.ownershipHref 와 같은 규칙, 아니면 null */
  ownershipHref: string | null;
}

export type ParagraphKind = 'heading' | 'para' | 'table_row';

export type SourceStatus = 'pending' | 'fetched' | 'not_found' | 'extract_failed' | 'deferred_cap';

/** 원문 수집 상태별 화면 문구 */
export const SOURCE_STATUS_LABELS: Record<SourceStatus, string> = {
  pending: '원문 수집 대기 중',
  fetched: '원문',
  not_found: '원문 없음',
  extract_failed: '원문을 읽을 수 없음',
  deferred_cap: '원문 수집 대기 중 (일일 호출 한도)',
};

/** 원문 뷰어에서 원문이 아직 없을 때(filing_document 행 없음 포함)의 문구 */
export const SOURCE_NOT_FETCHED_LABEL = '원문이 아직 수집되지 않았습니다';

/** 원문 수집 상태 화면 표시 순서 (상태 화면 "문서·요약" 집계용) */
export const DOCUMENT_STATUS_KEYS: readonly SourceStatus[] = [
  'pending',
  'fetched',
  'not_found',
  'extract_failed',
  'deferred_cap',
];

/** 원문 수집 상태별 건수 표시 문구 (상태 화면 집계용, 상태마다 서로 다른 문구) */
export const DOCUMENT_PIPELINE_STATUS_LABELS: Record<SourceStatus, string> = {
  pending: '수집 대기',
  fetched: '수집 완료',
  not_found: '원문 없음',
  extract_failed: '추출 실패',
  deferred_cap: '호출 한도로 보류',
};

/**
 * 원문이 길어 뷰어가 인용 문단 주변만 보여 줄 때의 안내 (M6, ADR-046 P7-C).
 * 함께 DART 원문 링크(dartViewerUrl)와 표시/전체 문단 수를 보여 준다
 */
export const SOURCE_TRUNCATED_NOTICE =
  '원문이 길어 일부만 표시합니다 — 전체는 DART 원문 보기에서 확인하세요';

/**
 * 원문 뷰어 /filings/{rceptNo}/source?cite={citationId}&file={fileName} (M5, 공개 — P9).
 * 인용된 파일(또는 선택한 파일, 없으면 첫 파일)의 문단을 담는다 (P7). 파일이 둘 이상이면 files 로 전환한다.
 * M6: 파일이 길면 인용 문단(없으면 파일 첫 문단)을 중심으로 문단 수·글자 수 상한 안의 구간만 담는다
 * (paragraphWindow.truncated). 인용 문단은 항상 포함된다.
 */
export interface SourceDTO {
  rceptNo: string;
  corpName: string;
  reportNm: string;
  /** 원문 수집 상태 (filing_document 행이 없으면 null) */
  status: SourceStatus | null;
  /** 파일 전환용 목록 (seq 순). 원문이 수집되지 않았으면 빈 배열 */
  files: Array<{ fileName: string; seq: number; paragraphCount: number }>;
  /** 문단을 담은 파일 (없으면 null) */
  selectedFile: string | null;
  /** selectedFile 의 문단 (seq 순, 길면 상한 안의 연속 구간). status 가 fetched 가 아니면 빈 배열 */
  paragraphs: Array<{ paraId: string; kind: ParagraphKind; text: string }>;
  /**
   * 표시 구간 정보. truncated 이면 SOURCE_TRUNCATED_NOTICE 와 shown/total 을 보여 준다.
   * status 가 fetched 가 아니거나 파일이 없으면 { truncated: false, shown: 0, total: 0 }
   */
  paragraphWindow: { truncated: boolean; shown: number; total: number };
  /**
   * 인용 하이라이트 (문단 기준 상대 오프셋, text.slice(charStart, charEnd) 가 인용).
   * cite 가 이 공시의 요약 인용이 아니거나 범위가 맞지 않으면 null
   */
  highlight: {
    fileName: string;
    paraId: string;
    charStart: number;
    charEnd: number;
    citationId: number;
  } | null;
  dartViewerUrl: string;
}

// ---------------------------------------------------------------------------
// 상태 / 배너
// ---------------------------------------------------------------------------

export type HaltReason = 'rate_limited' | 'config_error' | 'maintenance';

export interface DartHaltDTO {
  reason: HaltReason;
  /** ISO 시각. config_error 는 null (관리자 해제 전까지) */
  until: string | null;
  dartStatus: string | null;
  /** halt 를 일으킨 OpenDART 응답 메시지 (저장 시 마스킹된 값 그대로, 인증키 미포함). 없으면 null */
  dartMessage: string | null;
  /** 한국어 설명 (인증키 미포함) */
  message: string;
}

export interface CompanyStatusDTO {
  corpCode: string;
  corpName: string;
  lastSuccessAt: string | null;
  lastAttemptAt: string | null;
  /** 마지막 오류 코드 (관리자 전용 — 방문자에게는 항상 null) */
  lastErrorClass: string | null;
  /** 마지막 OpenDART status 코드 (관리자 전용 — 방문자에게는 항상 null) */
  lastDartStatus: string | null;
  /** pollErrorLabel(lastErrorClass) (관리자 전용 — 방문자에게는 항상 null) */
  lastErrorLabel: string | null;
  /** 연속 실패 수 (공개 — 상태 배지용) */
  consecutiveFailures: number;
  backfillStatus: BackfillStatus;
}

/**
 * 회사별 수집 오류 코드(company_poll_state.last_error_class)의 화면 문구 (M6).
 * 코드 집합: src/core/opendart/types.ts 의 오류 분류 + internal_error. 모르는 코드는 원문을 괄호로 붙인다
 */
export const POLL_ERROR_LABELS = {
  http_5xx: 'OpenDART 서버 오류(5xx)',
  http_4xx: 'OpenDART 요청 오류(4xx)',
  timeout: '응답 시간 초과',
  network: '네트워크 오류',
  invalid_response: '응답 형식 오류',
  response_too_large: '응답이 너무 큼',
  halted: 'OpenDART 호출 중단 중',
  soft_cap: '일일 소프트 상한',
  aborted: '작업 중단',
  internal_error: '내부 오류',
} as const;

/** 수집 오류 코드 → 화면 문구 (예: 'dart_020' → 'OpenDART 오류 (상태 코드 020)'). null/빈 값이면 null */
export function pollErrorLabel(code: string | null): string | null {
  if (!code) return null;
  const dart = /^dart_([0-9]{3})$/.exec(code);
  if (dart) return `OpenDART 오류 (상태 코드 ${dart[1]})`;
  if (Object.hasOwn(POLL_ERROR_LABELS, code)) {
    return POLL_ERROR_LABELS[code as keyof typeof POLL_ERROR_LABELS];
  }
  return `기타 오류 (${code})`;
}

/** 지분 적재 전용 오류 코드의 화면 문구 (P4-M1). 나머지 코드는 pollErrorLabel 을 따른다 */
export const OWNERSHIP_ERROR_LABELS = {
  dart_db_error: 'OpenDART 비표준 서버 오류 (요청 거부)',
  too_many_rows: '응답 행 수가 너무 많음',
  all_rows_rejected: '응답 행을 모두 해석하지 못함 (형식 변경 가능성)',
  unstorable_response: '응답을 저장할 수 없음 (허용되지 않는 문자)',
} as const;

/** 지분 적재 오류 코드 → 화면 문구 (관리자 전용 진단). null/빈 값이면 null */
export function ownershipErrorLabel(code: string | null): string | null {
  if (!code) return null;
  if (Object.hasOwn(OWNERSHIP_ERROR_LABELS, code)) {
    return OWNERSHIP_ERROR_LABELS[code as keyof typeof OWNERSHIP_ERROR_LABELS];
  }
  return pollErrorLabel(code);
}

export type BannerLevel = 'info' | 'warning' | 'error';

export type BannerId =
  | 'master_missing'
  | 'workspace_unconfigured'
  | 'dart_config_error'
  | 'dart_rate_limited'
  | 'dart_maintenance'
  | 'soft_cap_reached'
  | 'poll_stale'
  | 'slack_disabled';

/**
 * 배너별 공개 범위 (M6, Q2). 'admin' 배너는 방문자에게 아예 내려보내지 않는다.
 * 수집 중단·지연·상한 배너는 모두에게, 설정 안내 배너는 관리자에게만 보인다
 */
export const BANNER_AUDIENCE: Record<BannerId, 'all' | 'admin'> = {
  dart_config_error: 'all',
  dart_rate_limited: 'all',
  dart_maintenance: 'all',
  soft_cap_reached: 'all',
  poll_stale: 'all',
  master_missing: 'admin',
  workspace_unconfigured: 'admin',
  slack_disabled: 'admin',
};

/** poll_stale 배너 문구 (M6) */
export const POLL_STALE_MESSAGE =
  '공시 수집이 지연되고 있습니다. 예상 수집 주기보다 오래 새 수집 결과가 없습니다.';
/** poll_stale 배너 상세: 성공한 수집이 한 번도 없을 때 */
export const POLL_STALE_NO_SUCCESS_DETAIL = '아직 성공한 수집이 없습니다';

export interface Banner {
  id: BannerId;
  level: BannerLevel;
  /** 한국어 문구 */
  message: string;
  detail: string | null;
  /** 관련 화면 경로 (예: '/settings') */
  href: string | null;
}

export type MarketSyncStatus = 'running' | 'success' | 'partial' | 'halted' | 'failed';

export const MARKET_SYNC_STATUS_LABELS: Record<MarketSyncStatus, string> = {
  running: '실행 중',
  success: '완료',
  partial: '일부 완료',
  halted: '중단됨(OpenDART 호출 중단)',
  failed: '실패',
};

/** 시장 구분 일괄 갱신(master.market_sync)의 마지막 실행 */
export interface MarketSyncDTO {
  status: MarketSyncStatus;
  /** ISO 시각 */
  startedAt: string;
  finishedAt: string | null;
  /** 이번 실행에서 corp_cls 가 바뀐 회사 수 */
  updatedCount: number;
  /** 실행 종료 시점에 시장 미확인 상장사 수 */
  remainingUnknown: number | null;
  /** 실패/중단 사유 코드 (화면 표시는 MARKET_SYNC_ERROR_LABELS). 정상이면 null */
  error: MarketSyncErrorCode | null;
}

/**
 * Slack 전송 상태 (notification_delivery.status, at-most-once 상태 기계 — AC33).
 * src/db/schema/alerts.ts 의 DELIVERY_STATUSES 와 같아야 한다 (이 파일은 db 모듈을 import 하지 않는다).
 */
export type DeliveryStatus = 'pending' | 'sending' | 'sent' | 'failed' | 'unknown' | 'skipped';

export const DELIVERY_STATUS_KEYS: readonly DeliveryStatus[] = [
  'pending',
  'sending',
  'sent',
  'failed',
  'unknown',
  'skipped',
];

export const DELIVERY_STATUS_LABELS: Record<DeliveryStatus, string> = {
  pending: '대기',
  sending: '전송 중',
  sent: '전송됨',
  failed: '실패',
  unknown: '결과 불명(재전송 안 함)',
  skipped: '건너뜀(Slack 미설정)',
};

/**
 * Slack 전송 오류 코드(notification_delivery.last_error)의 접두어별 문구.
 * 코드 형식: http_<status>[:<slack_error>], network:<CODE>, timeout, aborted, lease_expired,
 * job_exhausted, retries_exhausted, webhook_unset. URL·응답 원문은 담지 않는다.
 */
export const SLACK_ERROR_LABELS = {
  http: 'Slack 응답 오류',
  network: '네트워크 오류',
  timeout: '응답 시간 초과(전송 여부 불명)',
  aborted: '전송 중 작업 중단(전송 여부 불명)',
  lease_expired: '전송 중 워커 중단(전송 여부 불명)',
  job_exhausted: '전송 작업 재시도 소진',
  retries_exhausted: '재시도 한도 초과',
  webhook_unset: 'Slack 미설정',
  unknown: '알 수 없는 오류',
} as const;

/** last_error 코드 → 화면 문구 (예: 'http_404:no_service' → 'Slack 응답 오류 (HTTP 404, no_service)') */
export function slackErrorLabel(code: string | null): string {
  if (!code) return '';
  const http = /^http_([0-9]{3})(?::([a-z_]{1,40}))?$/.exec(code);
  if (http) {
    const detail = http[2] ? `HTTP ${http[1]}, ${http[2]}` : `HTTP ${http[1]}`;
    return `${SLACK_ERROR_LABELS.http} (${detail})`;
  }
  const network = /^network:([A-Z0-9_]{1,40})$/.exec(code);
  if (network) return `${SLACK_ERROR_LABELS.network} (${network[1]})`;
  if (Object.hasOwn(SLACK_ERROR_LABELS, code) && code !== 'http' && code !== 'network') {
    return SLACK_ERROR_LABELS[code as keyof typeof SLACK_ERROR_LABELS];
  }
  return SLACK_ERROR_LABELS.unknown;
}

/** 상태 화면의 결과 불명/실패 전송 항목 */
export interface SlackDeliveryIssueDTO {
  alertId: number;
  rceptNo: string;
  corpName: string;
  /** 정규화된 보고서명 */
  reportNm: string;
  status: 'unknown' | 'failed';
  /** 고정 오류 코드 (URL·응답 원문 없음) */
  lastError: string | null;
  /** slackErrorLabel(lastError) */
  lastErrorLabel: string;
  /** ISO 시각 */
  updatedAt: string;
}

/** 상태 화면의 Slack 전송 섹션 (M4 D8) */
export interface SlackStatusDTO {
  /** 워커가 보고한 Slack 사용 여부. 워커 보고가 없으면 null ("워커 보고 없음") */
  enabled: boolean | null;
  /** 워커 보고 시각 (ISO). 보고가 없으면 null */
  reportedAt: string | null;
  /** 상태별 전송 건수 (모든 키 포함, 없으면 0) */
  counts: Record<DeliveryStatus, number>;
  /** 결과 불명/실패 최근 항목 (최대 10건, updatedAt 내림차순) */
  recentIssues: SlackDeliveryIssueDTO[];
}

/** 요약 상태 화면 표시 순서 (상태 화면 "문서·요약" 집계용) */
export const SUMMARY_STATUS_KEYS: readonly SummaryStatus[] = [
  'queued',
  'waiting_source',
  'generating',
  'ready',
  'no_source',
  'validation_failed',
  'cap_exceeded',
  'failed',
  'disabled',
];

/** 요약 상태별 건수 표시 문구 (상태 화면 집계용, 상태마다 서로 다른 문구) */
export const SUMMARY_PIPELINE_STATUS_LABELS: Record<SummaryStatus, string> = {
  queued: '대기',
  waiting_source: '원문 대기',
  generating: '생성 중',
  ready: '완료',
  no_source: '원문 없음',
  validation_failed: '검증 실패',
  cap_exceeded: '한도 초과',
  failed: '실패',
  disabled: '비활성',
};

/**
 * 사업보고서 색인 상태 (report.index_status, 닫힌 집합 — P2-7).
 * src/db/schema/reports.ts 의 REPORT_INDEX_STATUSES 와 같아야 한다 (이 파일은 db 모듈을 import 하지 않는다).
 */
export type ReportIndexStatus = 'waiting_source' | 'queued' | 'indexing' | 'ready' | 'failed';

/** 사업보고서 색인 상태 표시 순서 (상태 화면 "사업보고서 색인" 집계용) */
export const REPORT_INDEX_STATUS_KEYS: readonly ReportIndexStatus[] = [
  'waiting_source',
  'queued',
  'indexing',
  'ready',
  'failed',
];

/** 사업보고서 색인 상태별 건수 표시 문구 (상태 화면 집계용) */
export const REPORT_INDEX_STATUS_LABELS: Record<ReportIndexStatus, string> = {
  waiting_source: '원문 대기',
  queued: '색인 대기',
  indexing: '색인 중',
  ready: '질의 가능',
  failed: '실패',
};

/** 원문·요약 처리 현황 (상태 화면, 공개 집계) */
export interface PipelineStatusDTO {
  /** 원문 수집 상태별 건수 (모든 키 포함, 없으면 0) */
  documents: Record<SourceStatus, number>;
  /** 요약 상태별 건수 (모든 키 포함, 없으면 0) */
  summaries: Record<SummaryStatus, number>;
  /** 보관 중인 원문 ZIP 총 바이트 (zip_bytes 가 있는 행의 zip_size 합계, Q6: 영구 보관) */
  zipStoredBytes: number;
  /** 보관 중인 원문 ZIP 수 */
  zipStoredCount: number;
  /** 현재 버전(is_current) 사업보고서 색인 상태별 건수 (모든 키 포함, 없으면 0) */
  reports: Record<ReportIndexStatus, number>;
  /** 정정 등으로 대체된 이전 버전 수 (is_current = false) */
  reportsSuperseded: number;
  /** 질의 가능한 청크 수: 현재 버전 ready 보고서의 chunk_count 합계 (P2-M2, P2-24) */
  reportChunks: number;
  /** 색인 중(indexing)인 현재 보고서의 임베딩 진행 (청크 수). 색인 중인 보고서가 없으면 { 0, 0 } */
  reportIndexProgress: { embedded: number; total: number };
}

/**
 * 사업보고서 색인 실패 고정 코드 (report.error_code, P2-M2).
 * src/db/schema/reports.ts 의 REPORT_INDEX_ERROR_CODES 와 같아야 한다 (이 파일은 db 모듈을 import 하지 않는다).
 * 원문 수집 실패 코드(dart_013, zip_corrupt 등)도 failed 보고서의 error_code 로 올 수 있다 (라벨 없으면 코드 그대로 표시)
 */
export type ReportIndexErrorCode =
  | 'embedding_unavailable'
  | 'embedding_model_missing'
  | 'embedding_invalid_response'
  | 'no_text'
  | 'index_interrupted';

export const REPORT_INDEX_ERROR_LABELS: Record<ReportIndexErrorCode, string> = {
  embedding_unavailable: '임베딩 서버(Ollama)에 연결할 수 없음',
  embedding_model_missing: '임베딩 모델이 설치되지 않음',
  embedding_invalid_response: '임베딩 응답 형식 오류',
  no_text: '색인할 본문이 없음',
  index_interrupted: '색인 작업이 중단됨',
};

/** 색인 실패 표시 문구. 알 수 없는 코드(원문 수집 실패 코드 등)는 코드 그대로 돌려준다 */
export function reportIndexErrorLabel(code: string): string {
  if (Object.hasOwn(REPORT_INDEX_ERROR_LABELS, code)) {
    return REPORT_INDEX_ERROR_LABELS[code as ReportIndexErrorCode];
  }
  return code;
}

/** 색인 실패 사업보고서 1건 (상태 화면, 관리자 전용 — ADR-047) */
export interface ReportIndexFailureDTO {
  reportId: number;
  rceptNo: string;
  corpName: string;
  /** 사업연도 말 (예: '2025.12') */
  fiscalPeriod: string;
  /** 고정 코드 (색인 코드 또는 원문 수집 실패 코드) */
  errorCode: string;
  /** reportIndexErrorLabel(errorCode) */
  errorLabel: string;
  /** 실패 기록 시각 (ISO, report.updated_at) */
  failedAt: string;
  /** 재색인 가능 여부 (원문이 fetched) */
  retryable: boolean;
}

// ---------------------------------------------------------------------------
// 재무 주요계정 일괄 적재 (P3-M1, /status "재무 데이터 적재 (주요계정)")
// ---------------------------------------------------------------------------

/** 배치 실패 1건 (관리자 전용 진단). 메시지·응답 본문은 담지 않는다 */
export interface FinBulkFailureDTO {
  /** 배치의 첫 corp_code */
  firstCorpCode: string;
  /** 배치의 마지막 corp_code */
  lastCorpCode: string;
  /** 배치 회사 수 */
  size: number;
  /** 오류 분류 코드 (예: invalid_response, dart_021, http_5xx) */
  errorClass: string;
  /** OpenDART status 코드 (없으면 null) */
  dartStatus: string | null;
  /** pollErrorLabel(errorClass) */
  errorLabel: string;
  /** 실패 시각 (ISO) */
  failedAt: string;
}

/** 기간(사업연도 × 보고서)별 적재 상태 */
export interface FinBulkPeriodDTO {
  bsnsYear: number;
  /** 보고서 코드 (P3-M1 은 '11011' 사업보고서) */
  reprtCode: string;
  /** 화면 표시는 FIN_LOAD_STATUS_LABELS */
  status: FinLoadStatus;
  /** 중단 사유 (공개 코드, 화면 표시는 FIN_STOP_REASON_LABELS). 없으면 null */
  stopReason: FinStopReason | null;
  /** 데이터 있는 회사 수 (공개 집계) */
  corpCount: number;
  /** 마지막으로 패스를 끝까지 마친 시각 (ISO, 화면은 KST). 없으면 null */
  lastCompletedAt: string | null;
  /** 마지막 시도 시각 (ISO) */
  lastAttemptAt: string;
  /** 이번 패스의 실패 배치 수 (공개 집계, 수만) */
  batchesFailed: number;
  /** 관리자 전용 배치별 실패 진단 (최근 순). 방문자에게는 null (쿼리에서 jsonb 열을 선택하지 않는다, ADR-047) */
  failures: FinBulkFailureDTO[] | null;
}

export interface FinBulkStatusDTO {
  /** 활성 fin.bulk_load 작업 상태 (없으면 null) — 공개 */
  job: 'queued' | 'running' | null;
  /** 사업연도 내림차순 */
  periods: FinBulkPeriodDTO[];
}

// ---------------------------------------------------------------------------
// 지분·주주 데이터 적재 (P4-M1, /status)
// ---------------------------------------------------------------------------
// 출처별 집계·작업 상태·마지막 실행은 모두에게 공개한다 (halt·상한 사유는 이미 배너로 공개).
// 항목별 실패 진단(회사·출처·연도·오류 코드·OpenDART status)은 관리자에게만 채우고, 방문자 요청은 그 쿼리를 실행하지 않는다 (ADR-047).
// 시각은 ISO 문자열이며 화면에서 KST 로 표시한다.

export type { OwnershipRunOutcome, OwnershipSource, OwnershipStopReason } from '@/lib/ownership';
export {
  OWNERSHIP_RUN_OUTCOME_LABELS,
  OWNERSHIP_SOURCE_LABELS,
  OWNERSHIP_STOP_REASON_LABELS,
} from '@/lib/ownership';

/** 출처별 공개 집계 */
export interface OwnershipSourceStatusDTO {
  source: OwnershipSource;
  /** 한국어 출처 이름 (OWNERSHIP_SOURCE_LABELS) */
  label: string;
  /** 데이터 있는 회사 수 (majorstock = own_major_holding, d001_list = own_filing_meta, 기간 단위 = own_period_report ok) */
  corpsWithData: number;
  /** 마지막 성공(ok/no_data) 시각 (ISO). 없으면 null */
  lastSuccessAt: string | null;
  /** 연속 실패 중인 항목 수 (공개 집계, 수만) */
  failedItems: number;
}

/** 마지막 지분 갱신 실행 (system_state['ownership_run']) */
export interface OwnershipRunDTO {
  outcome: OwnershipRunOutcome;
  /** 보류 사유 (공개 코드, 화면은 OWNERSHIP_STOP_REASON_LABELS). 없으면 null */
  stopReason: OwnershipStopReason | null;
  /** 실행 기록 시각 (ISO) */
  at: string;
  /** 연속 보류가 시작된 시각 (ISO). 보류가 아니거나 완료 후에는 null */
  deferredSince: string | null;
}

/** 항목별 실패 진단 (관리자 전용) */
export interface OwnershipFailureDTO {
  corpCode: string;
  /** 회사명 (마스터에 없으면 corpCode) */
  corpName: string;
  source: OwnershipSource;
  /** 기간 단위 출처의 사업연도. 회사 단위는 null */
  bsnsYear: number | null;
  /** 기간 단위 출처의 보고서 코드. 회사 단위는 null */
  reprtCode: string | null;
  errorClass: string;
  dartStatus: string | null;
  /** ownershipErrorLabel(errorClass) (모르는 코드는 원문 폴백) */
  errorLabel: string;
  consecutiveFailures: number;
  /** 마지막 시도 시각 (ISO) */
  attemptedAt: string;
}

export interface OwnershipStatusDTO {
  /** 활성 ownership.refresh 작업 수 (공개) */
  job: { queued: number; running: number };
  /** 마지막 실행. 실행한 적이 없으면 null (공개) */
  run: OwnershipRunDTO | null;
  /** 출처별 집계 (OWNERSHIP_SOURCES 순서) */
  sources: OwnershipSourceStatusDTO[];
  /** 관리자 전용 항목별 실패 (최근 시도 순 최대 50건). 방문자에게는 null (쿼리를 실행하지 않는다, ADR-047) */
  failures: OwnershipFailureDTO[] | null;
}

// ---------------------------------------------------------------------------
// 재무 비교 (P3-M2, /compare)
// ---------------------------------------------------------------------------
// 읽기 모델 DTO 와 표 뷰 모델은 isomorphic 엔진 src/lib/compare-metrics.ts 에 정의하고 여기서 다시 내보낸다
// (lib 는 server 를 import 하지 않으므로). 금액은 원 단위 정확 정수 문자열이며 bigint 는 RSC 경계를 넘지 않는다.
// 공개 회사 검색 GET /api/compare/companies/search 는 CompanySearchResponse 를 그대로 쓴다
// (사업보고서 재무 데이터가 있는 회사만, ADR-088).

export type {
  CompareCell,
  CompareColumn,
  CompareCompanyColumn,
  CompareCompanyDTO,
  CompareDataDTO,
  CompareDiffColumn,
  CompareFsDiv,
  CompareNotice,
  CompareNoticeCode,
  CompareNoticeLevel,
  ComparePeriodDTO,
  CompareQuickPickDTO,
  CompareQuickPickView,
  CompareReason,
  CompareRowView,
  CompareSlotView,
  CompareSourceLink,
  CompareTableView,
  CompareValueDTO,
  CompareYearGroup,
} from '@/lib/compare-metrics';
export type {
  CompareBasis,
  CompareQueryProblem,
  CompareQueryShape,
  CompareSlot,
  CompareUnit,
} from '@/lib/compare-query';

// ---------------------------------------------------------------------------
// 전체 재무제표 비교 (P3-M3, /compare/statements)
// ---------------------------------------------------------------------------
// 읽기 모델 DTO 와 뷰 모델은 isomorphic 엔진 src/lib/full-statement-view.ts 에 정의하고 여기서 다시 내보낸다.
// 금액은 원 단위 정확 정수 문자열이며 bigint 는 RSC 경계를 넘지 않는다. 오류 분류는 관리자에게만 채운다 (ADR-047).
// 관리자 조회 버튼은 POST /api/admin/financials/full-statements (위 관리자 운영 작업 API 참고)

export type {
  FullStatementBodyView,
  FullStatementCell,
  FullStatementColumnState,
  FullStatementColumnView,
  FullStatementCompanyDTO,
  FullStatementDataDTO,
  FullStatementNotice,
  FullStatementNoticeCode,
  FullStatementRowView,
  FullStatementRowsDTO,
  FullStatementSnapshotDTO,
  FullStatementTabLink,
  FullStatementView,
  FullStatementYearLink,
} from '@/lib/full-statement-view';
export type { FullStatementQueryShape } from '@/lib/full-statement-query';
export type { FinFullStatus, FinFullStoredRow, FullSjGroup } from '@/lib/fin-full';

/** 방문자 화면에서 관리자 전용 진단 정보를 감췄을 때의 안내 */
export const ADMIN_DETAILS_HIDDEN_NOTICE = '상세 진단 정보는 관리자에게만 표시됩니다.';

/**
 * 상태 화면 (getStatus).
 * includeAdminDetails 가 false(기본, 방문자)이면 회사별 오류 코드·문구, halt.dartMessage,
 * slack.recentIssues 를 서버에서 비운다 (ADR-047). 집계와 상태 배지는 모두에게 공개한다
 */
export interface StatusDTO {
  /** 관리자 전용 진단 정보가 들어 있는지 (false 면 ADMIN_DETAILS_HIDDEN_NOTICE 표시) */
  adminDetails: boolean;
  companies: CompanyStatusDTO[];
  /** 오늘(KST) OpenDART 호출 수 (원장 기준, 재시도 포함) */
  dartCallsToday: number;
  softCap: number;
  softCapReached: boolean;
  halt: DartHaltDTO | null;
  /** 오늘(KST) 요약(filing_summary) LLM 호출 수. P2-M3 부터 Q&A 호출은 포함하지 않는다 (LLM_DAILY_CAP 과 같은 기준) */
  llmCallsToday: number;
  /** LLM_DAILY_CAP (요약 상한) */
  llmDailyCap: number;
  /** 오늘(KST) 사업보고서 Q&A(qa_answer) LLM 호출 수 (P2-M3, 공개 집계) */
  qaCallsToday: number;
  /** QA_DAILY_CAP (Q&A 상한, P2-M3) */
  qaDailyCap: number;
  /** 실제 적용 중인 LLM 제공자 (DB 설정 우선, 없으면 env LLM_PROVIDER) */
  llmProvider: LlmActiveProvider | 'mock';
  /** llmProvider 의 출처 */
  llmProviderSource: 'db' | 'env';
  /** ISO 시각. 성공한 동기화가 없으면 null */
  masterLastSyncAt: string | null;
  /** 시장 구분(corp_cls) 일괄 갱신의 마지막 성공 시각 (ISO). 없으면 null */
  marketLastSyncAt: string | null;
  /** 상장사(stock_code 있음) 중 시장 구분을 아직 모르는 회사 수 */
  marketUnknownListedCount: number;
  /** 시장 구분 갱신의 마지막 실행 정보. 실행한 적이 없으면 null */
  marketSync: MarketSyncDTO | null;
  /** 회사 마스터 행 수 */
  masterRowCount: number;
  /** 워커가 보고한 Slack 사용 여부 (= slack.enabled). 워커가 보고하기 전에는 null */
  slackEnabled: boolean | null;
  /** Slack 전송 상태 (M4). 방문자에게는 recentIssues 가 항상 빈 배열 */
  slack: SlackStatusDTO;
  /** 원문·요약 처리 현황과 보관 중인 원문 ZIP 용량 (M6) */
  pipeline: PipelineStatusDTO;
  /**
   * 색인 실패한 현재 사업보고서 (P2-M2, 최근 실패 순 최대 50건). 관리자에게만 채우고 방문자에게는 null (빈 배열 아님)
   */
  reportIndexFailures: ReportIndexFailureDTO[] | null;
  /** 재무 주요계정 일괄 적재 현황 (P3-M1). 배치별 실패 목록(periods[].failures)은 관리자에게만 채운다 */
  finBulk: FinBulkStatusDTO;
  /** 지분·주주 데이터 적재 현황 (P4-M1). 항목별 실패(failures)는 관리자에게만 채운다 */
  ownership: OwnershipStatusDTO;
  isConfigured: boolean;
  /** 공개 범위(BANNER_AUDIENCE)를 적용한 배너 */
  banners: Banner[];
}

// 관리자 운영 작업 API (M6, 모두 관리자 세션 + 동일 출처 + X-Requested-With: fetch, Cache-Control: no-store,
// admin.mutation 요청 상한 1회 소비, 오류 순서 401 → 403 → 429 → 아래 오류)
//   POST /api/admin/poll/run-now      (본문 없음) → 202 JobAcceptedResponse
//        423 dart_halted (OpenDART 호출 중단 중) → 409 already_running (폴링이 대기/실행 중)
//        감사 기록 action 'poll.run_now'
//   POST /api/admin/system/clear-halt (본문 없음) → 204
//        config_error 중단만 해제 (감사 기록 action 'dart_halt.clear'). 중단이 없으면 204 (쓰기 없음)
//        409 not_config_error (rate_limited·maintenance 중단은 자동 해제)
//   POST /api/admin/reports/{reportId}/reindex (본문 없음, P2-M2) → 202 JobAcceptedResponse
//        400 invalid_input (reportId 가 양의 정수가 아님) → 404 not_found (보고서 없음)
//        → 409 already_indexing (색인 대기·진행 중) → 409 not_retryable (ready·원문 대기·대체됨·원문 미수집)
//        감사 기록 action 'report.reindex' (target = rcept_no)

//   POST /api/admin/qa/questions { reportId, question } (P2-M3) → 202 QaQuestionAcceptedResponse
//        400 invalid_input (본문 형식, 정규화한 질문이 비었거나 QUESTION_MAX_CHARS 초과) → 404 not_found (보고서 없음)
//        → 409 report_not_ready (현재 버전·색인 완료가 아님) → 409 llm_disabled (실제 제공자 none)
//        → 409 already_pending (대기 중 질문이 있음, 전체 1건)
//        질문(queued)·qa.answer 작업·감사 기록 action 'qa.ask'(target = rcept_no, 질문 원문 없음)를 한 트랜잭션으로
//   DELETE /api/admin/qa/questions/{questionId} (본문 없음, P2-M3) → 204
//        400 invalid_input (questionId 가 양의 정수가 아님) → 404 not_found → 409 question_pending (generating)
//        질문·답변 문장·인용을 지우고 llm_call 원장은 남긴다. 감사 기록 action 'qa.question_delete' (target = rcept_no)

//   POST /api/admin/financials/refresh (본문 없음, P3-M1) → 202 JobAcceptedResponse
//        412 master_empty (상장사가 있는 회사 마스터 없음) → 409 already_running (fin.bulk_load 대기/실행 중)
//        작업 페이로드 { reason: 'manual', requestedAt }: 최근 2개 회계연도와 실패 배치가 남은 연도를 경과 일수와 무관하게
//        다시 실행하고 미완료·미적재 연도도 처리한다. requestedAt 이후에 완료한 기간은 다시 하지 않는다.
//        halt 중에도 등록한다(423 없음, 작업이 paused 로 기록). 감사 기록 없음 (시장 구분 갱신과 같은 방식)

//   POST /api/admin/financials/full-statements { corpCode } (P3-M3) → 202 JobAcceptedResponse
//        400 invalid_input (본문 형식) → 404 corp_not_found (회사 마스터에 없거나 상장사가 아님)
//        → 409 already_running (이 회사의 fin.fetch_full 대기/실행 중, dedupe 키 'fin.fetch_full:{corpCode}')
//        작업 페이로드 { corpCode, reason: 'manual', requestedAt }: 그 회사의 연도 창(FIN_BULK_YEARS) × 연결·별도를
//        모두 다시 조회한다(최대 10회 호출). 관심 회사가 아니어도 된다. requestedAt 이후에 시도한 항목은 다시 하지 않는다.
//        halt 중에도 등록한다(423 없음). 감사 기록 없음 (재무 데이터 갱신과 같은 방식)

//   POST /api/admin/ownership/refresh { corpCode } (P4-M1) → 202 JobAcceptedResponse
//        400 invalid_input (본문 형식) → 404 not_watched (활성 관심 회사가 아님, 이전 관심 회사 포함)
//        → 409 already_running (이 회사의 ownership.refresh 대기/실행 중, dedupe 키 'ownership.refresh:{corpCode}')
//        작업 페이로드 { corpCode, reason: 'manual', requestedAt }: 그 회사의 지분 항목 전체(대량보유 상황보고, 이전 5% 보고 목록,
//        최근 5개 사업연도의 최대주주 현황·변동현황·주식의 총수)를 다시 조회한다. requestedAt 이후에 시도한 항목은 다시 하지 않는다.
//        halt 중에도 등록한다(423 없음, 작업이 보류로 기록된다). 감사 기록 없음 (전체 재무제표 불러오기와 같은 방식)

/** 즉시 폴링 성공 안내 (202) */
export const RUN_NOW_SUCCESS_MESSAGE = '폴링 작업을 등록했습니다. 워커가 곧 실행합니다.';
/** 재색인 등록 성공 안내 (202) */
export const REINDEX_SUCCESS_MESSAGE = '재색인 작업을 등록했습니다. 워커가 곧 실행합니다.';
/** 재무 데이터 갱신 등록 성공 안내 (202, P3-M1) */
export const FIN_REFRESH_SUCCESS_MESSAGE =
  '재무 데이터 갱신 작업을 등록했습니다. 워커가 곧 실행합니다.';
/** 재무 데이터 갱신 412 master_empty 문구 (P3-M1) */
export const FIN_REFRESH_MASTER_EMPTY_MESSAGE =
  '회사 마스터가 비어 있습니다. 마스터 동기화 후 다시 시도하세요.';
/** 재무 데이터 갱신 409 already_running 문구 (P3-M1) */
export const FIN_REFRESH_ALREADY_RUNNING_MESSAGE =
  '재무 데이터 적재가 이미 대기 중이거나 실행 중입니다.';
/** 전체 재무제표 불러오기 등록 성공 안내 (202, P3-M3) */
export const FIN_FULL_FETCH_SUCCESS_MESSAGE =
  '전체 재무제표 조회 작업을 등록했습니다. 워커가 곧 실행합니다.';
/** 전체 재무제표 불러오기 404 corp_not_found 문구 (P3-M3) */
export const FIN_FULL_FETCH_NOT_FOUND_MESSAGE =
  '회사를 찾을 수 없습니다. 회사 마스터에 있는 상장사만 불러올 수 있습니다.';
/** 전체 재무제표 불러오기 409 already_running 문구 (P3-M3) */
export const FIN_FULL_FETCH_ALREADY_RUNNING_MESSAGE =
  '이 회사의 전체 재무제표 조회가 이미 대기 중이거나 실행 중입니다.';
/** 지분 갱신 등록 성공 안내 (202, P4-M1) */
export const OWNERSHIP_REFRESH_SUCCESS_MESSAGE =
  '지분 데이터 갱신 작업을 등록했습니다. 워커가 곧 실행합니다.';
/** 지분 갱신 404 not_watched 문구 (P4-M1) */
export const OWNERSHIP_REFRESH_NOT_WATCHED_MESSAGE =
  '관심 회사가 아닙니다. 관심 회사로 등록된 회사만 지분 데이터를 갱신할 수 있습니다.';
/** 지분 갱신 409 already_running 문구 (P4-M1) */
export const OWNERSHIP_REFRESH_ALREADY_RUNNING_MESSAGE =
  '이 회사의 지분 데이터 갱신이 이미 대기 중이거나 실행 중입니다.';
/** 중단 해제 성공 안내 (204) */
export const CLEAR_HALT_SUCCESS_MESSAGE =
  '중단을 해제했습니다. 워커가 다음 호출 때 인증키를 다시 확인합니다.';

// ---------------------------------------------------------------------------
// LLM 설정 (M3, ADR-027)
// ---------------------------------------------------------------------------
//
// 관리자 API (모두 관리자 세션 + 동일 출처, 변경 요청은 X-Requested-With: fetch 필요, Cache-Control: no-store)
//   GET    /api/admin/llm/settings                          → 200 LlmSettingsDTO
//   PUT    /api/admin/llm/settings                          { activeProvider }   → 200 LlmSettingsDTO
//   PUT    /api/admin/llm/providers/{provider}              { model: string|null } → 200 LlmSettingsDTO
//          (409 model_not_available: Ollama 모델이 저장된 텍스트 생성 모델 목록에 없음)
//   PUT    /api/admin/llm/providers/{provider}/api-key      { apiKey }           → 200 LlmSettingsDTO
//          (412 encryption_not_configured: 서버에 APP_ENCRYPTION_KEY 없음, ollama 는 400)
//   DELETE /api/admin/llm/providers/{provider}/api-key                           → 200 LlmSettingsDTO (멱등)
//   POST   /api/admin/llm/providers/{provider}/test                              → 202 JobAcceptedResponse
//   POST   /api/admin/llm/models/refresh                                         → 202 JobAcceptedResponse
//   (작업 등록 API 는 같은 작업이 대기/실행 중이면 409 already_running)

export type { LlmActiveProvider, LlmErrorCode, LlmProviderId } from '@/lib/llm-settings';
export type { ApiKeyProviderId, OllamaExcludedReason } from '@/lib/llm-settings';
export {
  ANTHROPIC_DEFAULT_MODEL,
  API_KEY_PROVIDERS,
  API_KEY_RE,
  CLOUD_MODEL_NAME_RE,
  LLM_ACTIVE_PROVIDERS,
  LLM_ERROR_CODES,
  LLM_ERROR_LABELS,
  LLM_PROVIDER_IDS,
  LLM_PROVIDER_LABELS,
  OLLAMA_EXCLUDED_REASON_LABELS,
  OLLAMA_MODEL_NAME_RE,
  isApiKeyProvider,
  isLlmErrorCode,
  isLlmProviderId,
  isValidModelName,
} from '@/lib/llm-settings';

/** 저장된 API 키 상태. 원문은 어디에도 내보내지 않는다 (끝 4자리만) */
export interface LlmApiKeyStatusDTO {
  isSet: boolean;
  /** 저장된 키의 끝 4자리. 없으면 null */
  last4: string | null;
  /** ISO 시각 */
  updatedAt: string | null;
  /** 저장된 키를 쓸 수 없어 다시 등록해야 함 (암호화 키가 바뀌었거나 서버에 암호화 키가 없음) */
  needsReentry: boolean;
}

/** 마지막 연결 테스트 결과 */
export interface LlmTestResultDTO {
  jobId: number;
  ok: boolean;
  errorCode: LlmErrorCode | null;
  /** LLM_ERROR_LABELS[errorCode] */
  errorLabel: string | null;
  httpStatus: number | null;
  latencyMs: number | null;
  /** 테스트한 모델 (응답에 실제 모델이 있으면 그 값) */
  model: string | null;
  /** 사용한 API 키 출처. Ollama·키 없음이면 null */
  keySource: 'db' | 'env' | null;
  /** ISO 시각 */
  testedAt: string;
}

/** 대기/실행 중인 작업 */
export interface LlmActiveJobDTO {
  jobId: number;
  status: 'queued' | 'running';
}

export interface LlmProviderSettingsDTO {
  provider: LlmProviderId;
  /** DB 에 저장된 모델. null 이면 env 설정(또는 기본값)을 사용 */
  model: string | null;
  /** API 키 상태. Ollama 는 null */
  apiKey: LlmApiKeyStatusDTO | null;
  lastTest: LlmTestResultDTO | null;
  /** 대기/실행 중인 연결 테스트 작업 */
  testJob: LlmActiveJobDTO | null;
}

/** 워커가 마지막으로 읽어 온 Ollama 모델 목록 (텍스트 생성 가능 모델만 models 에 담는다) */
export interface LlmOllamaModelsDTO {
  models: Array<{ name: string; parameterSize: string | null; family: string | null }>;
  excluded: Array<{ name: string; reason: OllamaExcludedReason }>;
  /** 마지막 새로고침 결과. 한 번도 실행하지 않았으면 null */
  status: 'success' | 'failed' | null;
  error: LlmErrorCode | null;
  errorLabel: string | null;
  /** 마지막 새로고침 작업 ID */
  jobId: number | null;
  /** ISO 시각 */
  refreshedAt: string | null;
  lastSuccessAt: string | null;
  /** 대기/실행 중인 새로고침 작업 */
  refreshJob: LlmActiveJobDTO | null;
}

/** 관리자용 LLM 설정 (GET /api/admin/llm/settings 및 변경 API 응답) */
export interface LlmSettingsDTO {
  /** 실제 적용 중인 제공자 (DB 우선, 없으면 env). env 가 mock 이면 'mock' */
  activeProvider: LlmActiveProvider | 'mock';
  activeProviderSource: 'db' | 'env';
  /** 서버에 APP_ENCRYPTION_KEY 가 설정되어 API 키를 저장할 수 있는지 */
  encryptionConfigured: boolean;
  anthropicDefaultModel: string;
  providers: Record<LlmProviderId, LlmProviderSettingsDTO>;
  ollamaModels: LlmOllamaModelsDTO;
}

/** 방문자용 LLM 설정 (키·테스트 정보 없음) */
export interface LlmPublicSettingsDTO {
  activeProvider: LlmActiveProvider | 'mock';
  activeProviderSource: 'db' | 'env';
  /** 활성 제공자의 DB 저장 모델. null 이면 env 설정 사용 (또는 제공자 없음) */
  model: string | null;
}

/** PUT /api/admin/llm/settings 요청 */
export interface LlmSettingsUpdateRequest {
  activeProvider: LlmActiveProvider;
}

/** PUT /api/admin/llm/providers/{provider} 요청. null 또는 '' 이면 env 설정 사용 */
export interface LlmProviderModelRequest {
  model: string | null;
}

/** PUT /api/admin/llm/providers/{provider}/api-key 요청 */
export interface LlmApiKeyRequest {
  apiKey: string;
}

// ---------------------------------------------------------------------------
// 사업보고서 Q&A (P2-M3 백엔드 계약, 화면은 P2-M4)
// ---------------------------------------------------------------------------
//
// 질문·답변은 모두에게 공개한다 (D1). 진단 정보(오류 코드·토큰·입력 크기·버린 수)는 관리자에게만 채우고
// 방문자에게는 admin = null 이다 (ADR-047, 쿼리 단계에서 선택하지 않는다). output_raw 는 어떤 웹 쿼리도 읽지 않는다.
// 관리자 API 는 위 "관리자 운영 작업 API" 주석 참고 (POST /api/admin/qa/questions, DELETE /api/admin/qa/questions/{id}).
// 폴링용 공개 GET API 는 아직 없다 (P2-M4 가 RSC 새로고침 또는 별도 검토로 정한다).

/**
 * 질문 상태 (닫힌 집합).
 * src/db/schema/qa.ts 의 QA_QUESTION_STATUSES 와 같아야 한다 (이 파일은 db 모듈을 import 하지 않는다).
 */
export type QaQuestionStatus =
  | 'queued'
  | 'generating'
  | 'ready'
  | 'no_evidence'
  | 'validation_failed'
  | 'cap_exceeded'
  | 'failed';

export const QA_QUESTION_STATUS_KEYS: readonly QaQuestionStatus[] = [
  'queued',
  'generating',
  'ready',
  'no_evidence',
  'validation_failed',
  'cap_exceeded',
  'failed',
];

/** 질문 상태별 화면 문구 */
export const QA_STATUS_LABELS: Record<QaQuestionStatus, string> = {
  queued: '답변 생성 중',
  generating: '답변 생성 중',
  ready: '답변 완료',
  no_evidence: '근거를 찾지 못함',
  validation_failed: '답변 검증 실패',
  cap_exceeded: 'Q&A 일일 한도 초과',
  failed: '답변 실패',
};

/** 정규화(공백 정리)한 질문의 최대 글자 수. src/db/schema/qa.ts 의 QUESTION_MAX_CHARS 와 같아야 한다 */
export const QUESTION_MAX_CHARS = 500;
/** 질문 이력 페이지 크기 */
export const QA_PAGE_SIZE = 20;

/**
 * Q&A 고정 오류 코드 (qa_question.error_class). 제공자 설정·호출 코드(LlmErrorCode)도 failed 에 쓰인다.
 * src/db/schema/qa.ts 의 QA_RUN_ERROR_CODES·QA_VALIDATION_FAILURE_CODES·QA_NO_EVIDENCE_CODES 와 같아야 한다
 */
export type QaRunErrorCode =
  | 'llm_disabled'
  | 'report_not_ready'
  | 'context_budget_too_small'
  | 'embedding_unavailable'
  | 'embedding_model_missing'
  | 'embedding_invalid_response'
  | 'aborted'
  | 'lease_expired';
export type QaValidationFailureCode =
  | 'invalid_json'
  | 'schema_mismatch'
  | 'statement_count'
  | 'statement_length'
  | 'citation_count'
  | 'refusal';
export type QaNoEvidenceCode = 'model_no_evidence' | 'no_valid_citations';
export type QaErrorCode = QaRunErrorCode | QaValidationFailureCode | QaNoEvidenceCode;

export const QA_ERROR_LABELS: Record<QaErrorCode, string> = {
  llm_disabled: 'LLM 제공자가 꺼져 있음',
  report_not_ready: '질의 가능한(색인 완료) 현재 사업보고서가 아님',
  context_budget_too_small:
    '발췌를 넣을 입력 예산이 너무 작음 (LLM_MAX_INPUT_CHARS·OLLAMA_NUM_CTX·LLM_MAX_OUTPUT_TOKENS 설정 확인)',
  embedding_unavailable: '임베딩 서버(Ollama)에 연결할 수 없음',
  embedding_model_missing: '임베딩 모델이 설치되지 않음',
  embedding_invalid_response: '임베딩 응답 형식 오류',
  aborted: '작업이 취소됨',
  lease_expired: '작업이 중단됨 (워커 종료 등)',
  invalid_json: '응답이 JSON 이 아님',
  schema_mismatch: '응답 형식이 다름',
  statement_count: '답변 문장 수가 허용 범위를 벗어남',
  statement_length: '답변 문장 길이가 허용 범위를 벗어남',
  citation_count: '문장별 인용 수가 허용 범위를 벗어남',
  refusal: '모델이 답변을 거부함',
  model_no_evidence: '모델이 발췌에서 근거를 찾지 못함',
  no_valid_citations: '검증을 통과한 인용이 없음',
};

/** Q&A 오류 표시 문구. Q&A 코드 → LLM 오류 코드 → '기타 오류 (<code>)' 순서로 찾는다. null 이면 null */
export function qaErrorLabel(code: string | null): string | null {
  if (code === null) return null;
  if (Object.hasOwn(QA_ERROR_LABELS, code)) return QA_ERROR_LABELS[code as QaErrorCode];
  if (Object.hasOwn(LLM_ERROR_LABEL_MAP, code)) return LLM_ERROR_LABEL_MAP[code as LlmErrorCode];
  return `기타 오류 (${code})`;
}

/** 모든 답변에 표시해야 하는 라벨 (문구는 P2-M4 에서 다듬을 수 있다) */
export const AI_ANSWER_LABEL = 'AI 생성 답변 — 원문을 확인하세요';
/** no_evidence 질문에 표시하는 안내 */
export const QA_NO_EVIDENCE_MESSAGE = '보고서에서 근거를 찾지 못했습니다';
/** 일부 문장을 버린 답변에 표시하는 안내 */
export const QA_PARTIAL_NOTICE = '일부 문장은 인용 검증에 실패해 제외되었습니다';
/** number_warning 문장에 표시하는 경고 (D7) */
export const QA_NUMBER_WARNING_LABEL = '숫자가 인용문과 일치하지 않습니다 — 원문을 확인하세요';
/** 질문 등록 성공 안내 (202) */
export const QA_ASK_SUCCESS_MESSAGE =
  '질문을 등록했습니다. 답변을 생성하는 데 몇 분 걸릴 수 있습니다.';
/** 질문 삭제 성공 안내 (204) */
export const QA_DELETE_SUCCESS_MESSAGE = '질문을 삭제했습니다.';

/** POST /api/admin/qa/questions 요청 */
export interface CreateQaQuestionRequest {
  reportId: number;
  /** 원문 질문 (서버가 공백을 정리한 뒤 1~QUESTION_MAX_CHARS 자인지 검사한다) */
  question: string;
}

/** POST /api/admin/qa/questions 응답 (202) */
export interface QaQuestionAcceptedResponse {
  questionId: number;
}

/** 질문 목록 항목 (이력, 공개) */
export interface QaQuestionSummaryDTO {
  id: number;
  reportId: number;
  corpCode: string;
  corpName: string;
  /** 사업연도 말 (예: '2025.12') */
  fiscalPeriod: string;
  rceptNo: string;
  /** 정규화한 질문 (텍스트 노드로만 그린다) */
  question: string;
  status: QaQuestionStatus;
  /** QA_STATUS_LABELS[status] */
  label: string;
  /** ISO 시각 */
  createdAt: string;
  /** 끝난 시각 (ISO). 대기 중이면 null */
  completedAt: string | null;
}

/** 질문 이력 페이지 (id DESC, QA_PAGE_SIZE 개씩) */
export interface QaHistoryPage {
  items: QaQuestionSummaryDTO[];
  /** 1부터. 범위를 넘으면 items 가 빈 배열 */
  page: number;
  pageSize: number;
  total: number;
}

/** 답변 문장 1개 (ready 일 때만, seq 순) */
export interface QaStatementDTO {
  text: string;
  /** 문장의 숫자가 인용과 일치하지 않음 (true 일 때 QA_NUMBER_WARNING_LABEL 표시, D7) */
  numberWarning: boolean;
  /** citation id 순. 원문 링크는 /filings/{rceptNo}/source?cite={id} */
  citations: CitationDTO[];
}

/** 관리자 전용 진단 정보 (방문자에게는 null — ADR-047) */
export interface QaAdminDetailsDTO {
  errorCode: string | null;
  /** qaErrorLabel(errorCode) */
  errorLabel: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  contextChunks: number | null;
  inputChars: number | null;
  droppedCitations: number;
  droppedStatements: number;
  /** 작업이 질문을 가져간 시각 (ISO). 아직이면 null */
  startedAt: string | null;
}

/** 질문 1건 상세 */
export interface QaQuestionDTO extends QaQuestionSummaryDTO {
  /** status 가 ready 일 때만 채운다. 그 밖에는 빈 배열 */
  statements: QaStatementDTO[];
  /** ready 이고 인용·문장을 버렸으면 true (QA_PARTIAL_NOTICE 표시) */
  partial: boolean;
  /** status 가 no_evidence 인지 (QA_NO_EVIDENCE_MESSAGE 표시) */
  noEvidence: boolean;
  provider: string | null;
  modelUsed: string | null;
  promptVersion: string | null;
  /** ready 일 때 completed_at (ISO), 그 밖에는 null */
  generatedAt: string | null;
  admin: QaAdminDetailsDTO | null;
}

/** 질문 대상 보고서 선택지 (관리자 질문 화면, 현재 버전만) */
export interface QaReportOptionDTO {
  reportId: number;
  corpCode: string;
  corpName: string;
  fiscalPeriod: string;
  rceptNo: string;
  indexStatus: ReportIndexStatus;
  /** 현재 버전이고 색인 완료(ready) — 질문 가능 */
  askable: boolean;
  /** 현재는 관심 회사가 아닌 회사의 보고서 */
  isFormer: boolean;
}

/** 관리자 질문 화면 상태 (getQaAskState) */
export interface QaAskStateDTO {
  /** 회사명 → 사업연도 최신 순 */
  reports: QaReportOptionDTO[];
  /** 실제 제공자가 none 이 아님 */
  providerEnabled: boolean;
  /** 대기 중(queued·generating) 질문 id. 없으면 null */
  pendingQuestionId: number | null;
  /** 오늘(KST) Q&A 호출 수 */
  callsToday: number;
  /** QA_DAILY_CAP */
  dailyCap: number;
}

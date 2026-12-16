// 운영 테이블: 작업 큐(jobs), OpenDART 호출 원장(api_call_ledger), 시스템 상태(system_state),
// 관리자 감사 기록(admin_audit_log), 요청 상한 버킷(rate_limit_bucket).
// 클레임 프로토콜은 src/core/jobs/queue.ts 상단 주석에 SQL 수준으로 문서화되어 있다.
// 주의: drizzle-kit 이 이 파일을 직접 로드하므로 '@/...' 별칭 대신 상대 경로만 사용한다.

import { sql } from 'drizzle-orm';
import { isMarketSyncErrorCode, type MarketSyncErrorCode } from '../../lib/market-sync-errors';
import {
  bigserial,
  char,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const JOB_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'dead'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

const tz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const jobs = pgTable(
  'jobs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    /** 큐 이름 (예: 'poll.run'). TS 워커는 핸들러가 등록된 큐만 클레임한다 (ADR-090: Python 워커 없음) */
    queue: text('queue').notNull(),
    payload: jsonb('payload')
      .$type<unknown>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    status: text('status').$type<JobStatus>().notNull().default('queued'),
    /** 값이 클수록 먼저 처리 */
    priority: integer('priority').notNull().default(0),
    /** 이 시각 이후에만 클레임 가능 */
    runAfter: tz('run_after').notNull().defaultNow(),
    /** 클레임될 때마다 1 증가 (현재 시도 번호) */
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    lockedBy: text('locked_by'),
    /** 리스 만료 시각. running 상태에서만 의미가 있다. */
    lockedUntil: tz('locked_until'),
    /** queued/running 중 동일 키는 최대 1건 (부분 유니크) */
    dedupeKey: text('dedupe_key'),
    lastError: text('last_error'),
    createdAt: tz('created_at').notNull().defaultNow(),
    updatedAt: tz('updated_at').notNull().defaultNow(),
    startedAt: tz('started_at'),
    finishedAt: tz('finished_at'),
  },
  (t) => [
    check(
      'jobs_status_chk',
      sql`${t.status} in ('queued', 'running', 'succeeded', 'failed', 'dead')`,
    ),
    check('jobs_attempts_chk', sql`${t.attempts} >= 0 and ${t.maxAttempts} >= 1`),
    check(
      'jobs_running_lease_chk',
      sql`${t.status} <> 'running' or (${t.lockedBy} is not null and ${t.lockedUntil} is not null)`,
    ),
    uniqueIndex('jobs_dedupe_key_active_uq')
      .on(t.dedupeKey)
      .where(sql`${t.status} in ('queued', 'running') and ${t.dedupeKey} is not null`),
    // 클레임 쿼리(WHERE queue IN (...) AND status='queued' AND run_after <= $now
    // ORDER BY priority DESC, run_after, id)에 맞춘 부분 인덱스. DESC 의 기본 NULLS FIRST 와 일치시킨다
    index('jobs_claim_idx')
      .on(t.queue, t.priority.desc().nullsFirst(), t.runAfter, t.id)
      .where(sql`${t.status} = 'queued'`),
    index('jobs_running_lease_idx')
      .on(t.lockedUntil)
      .where(sql`${t.status} = 'running'`),
    // 백필 재개 판단(src/worker/scheduler.ts)의 최근 완료 작업 조회
    // (WHERE dedupe_key = $k AND status IN ('succeeded','failed','dead') ORDER BY id DESC LIMIT n)용 부분 인덱스 (M6, 0006).
    // 조건식은 쿼리의 status 목록과 같아야 플래너가 이 인덱스를 고른다.
    // ORDER BY id DESC 의 기본 NULLS FIRST 와 맞춰야 정렬 없이 인덱스 순서로 읽는다
    index('jobs_dedupe_key_terminal_idx')
      .on(t.dedupeKey, t.id.desc().nullsFirst())
      .where(sql`${t.status} in ('succeeded', 'failed', 'dead') and ${t.dedupeKey} is not null`),
  ],
);

export type JobRow = typeof jobs.$inferSelect;

// 용도 목록은 DB CHECK 로 닫지 않는다 (Phase 3/4 가 용도를 추가해도 마이그레이션이 필요 없도록, ADR-010).
// 대신 TS 유니언과 기록 시점의 런타임 검증(src/core/opendart/ledger.ts)으로 강제한다.
// market_sync: 시장 구분(corp_cls) 일괄 갱신 (M2, master.market_sync 작업)
// report_discovery: 사업보고서(A001) 탐색 목록 조회 (P2-M1, report.discover 작업). 보고서 원문 다운로드는 document 로 기록한다
// fin_bulk: 다중회사 주요계정(fnlttMultiAcnt.json) 일괄 적재 (P3-M1, fin.bulk_load 작업). 소프트 상한 대상이다
// fin_full: 단일회사 전체 재무제표(fnlttSinglAcntAll.json) 조회 (P3-M3, fin.fetch_full 작업). 소프트 상한 대상이다
// ownership: 지분·주주 데이터 조회 (P4-M1, ownership.refresh 작업: majorstock·hyslrSttus·hyslrChgSttus·stockTotqySttus·
//   list.json D001). 소프트 상한 대상이다
export const DART_CALL_PURPOSES = [
  'poll',
  'backfill',
  'document',
  'master',
  'market_sync',
  'spike',
  'report_discovery',
  'fin_bulk',
  'fin_full',
  'ownership',
] as const;
export type DartCallPurpose = (typeof DART_CALL_PURPOSES)[number];

export function isDartCallPurpose(value: unknown): value is DartCallPurpose {
  return typeof value === 'string' && (DART_CALL_PURPOSES as readonly string[]).includes(value);
}

/**
 * OpenDART 호출 원장. HTTP 시도 1회당 1행 (재시도 포함). 인증키는 절대 저장하지 않는다.
 * 소프트 상한(DART_DAILY_SOFT_CAP)은 kst_date 기준 전체 용도 합계로 판단한다 (AC18).
 */
export const apiCallLedger = pgTable(
  'api_call_ledger',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    calledAt: tz('called_at').notNull(),
    kstDate: date('kst_date', { mode: 'string' }).notNull(),
    /** 예: 'list.json', 'document.xml', 'corpCode.xml' */
    endpoint: text('endpoint').notNull(),
    purpose: text('purpose').$type<DartCallPurpose>().notNull(),
    corpCode: char('corp_code', { length: 8 }),
    rceptNo: char('rcept_no', { length: 14 }),
    /** 네트워크 오류로 응답이 없으면 null */
    httpStatus: integer('http_status'),
    /** OpenDART status 코드 (예: '000', '013'). ZIP 응답이면 null */
    dartStatus: text('dart_status'),
    durationMs: integer('duration_ms').notNull(),
    errorClass: text('error_class'),
  },
  (t) => [
    index('api_call_ledger_kst_date_purpose_idx').on(t.kstDate, t.purpose),
    index('api_call_ledger_called_idx').on(t.calledAt.desc()),
  ],
);

/** 키-값 시스템 상태 (예: dart_halt, soft_cap_paused_date) */
export const systemState = pgTable('system_state', {
  key: text('key').primaryKey(),
  value: jsonb('value').$type<unknown>().notNull(),
  updatedAt: tz('updated_at').notNull().defaultNow(),
});

export type ApiCallLedgerRow = typeof apiCallLedger.$inferSelect;

// ---------------------------------------------------------------------------
// system_state 키와 값 형식 (웹 상태 화면과 워커 가드가 함께 읽는다)
// ---------------------------------------------------------------------------

export const SYSTEM_STATE_KEYS = {
  /** OpenDART 호출 중단 상태 */
  dartHalt: 'dart_halt',
  /** 소프트 상한으로 백필/문서 호출을 보류한 KST 날짜 */
  softCapPausedDate: 'soft_cap_paused_date',
  /** 시장 구분(corp_cls) 일괄 갱신의 마지막 실행 (MarketSyncStateValue) */
  marketSync: 'market_sync',
  /** 워커가 읽어 온 Ollama 모델 목록 (LlmOllamaModelsStateValue, src/db/schema/llm.ts) */
  llmOllamaModels: 'llm_ollama_models',
  /** 워커가 기동 시 보고하는 Slack 전송 설정 (SlackNotifyStateValue). 웹훅 URL 은 담지 않는다 */
  slackNotify: 'slack_notify',
  /** 마지막 지분 갱신 실행 (OwnershipRunValue, src/lib/ownership.ts). P4-M1 */
  ownershipRun: 'ownership_run',
} as const;

export const DART_HALT_REASONS = ['rate_limited', 'config_error', 'maintenance'] as const;
export type DartHaltReason = (typeof DART_HALT_REASONS)[number];

/** system_state['dart_halt'] 값. 인증키 원문은 절대 담지 않는다 (지문만). */
export interface DartHaltValue {
  reason: DartHaltReason;
  /** ISO 시각. null 이면 만료 없음 (config_error) */
  until: string | null;
  /** halt 를 일으킨 OpenDART status 코드 */
  dartStatus: string | null;
  /** 마스킹된 OpenDART 메시지 */
  dartMessage: string | null;
  /** sha256(key) 앞 8 hex */
  keyFingerprint: string | null;
  /** ISO 시각 */
  setAt: string;
}

/** jsonb 값을 DartHaltValue 로 해석한다 (형식이 틀리면 null) */
export function parseDartHaltValue(value: unknown): DartHaltValue | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (!DART_HALT_REASONS.includes(v.reason as DartHaltReason)) return null;
  const str = (x: unknown) => (typeof x === 'string' ? x : null);
  const until = str(v.until);
  if (until !== null && Number.isNaN(Date.parse(until))) return null;
  return {
    reason: v.reason as DartHaltReason,
    until,
    dartStatus: str(v.dartStatus),
    dartMessage: str(v.dartMessage),
    keyFingerprint: str(v.keyFingerprint),
    setAt: str(v.setAt) ?? new Date(0).toISOString(),
  };
}

/** halt 가 now 시점에 유효한지 (until 이 없거나 미래) */
export function isDartHaltActive(halt: DartHaltValue | null, now: Date): boolean {
  if (!halt) return false;
  return halt.until === null || Date.parse(halt.until) > now.getTime();
}

// ---------------------------------------------------------------------------
// system_state['market_sync'] — 시장 구분 일괄 갱신(master.market_sync)의 마지막 실행
// ---------------------------------------------------------------------------

export const MARKET_SYNC_STATUSES = ['running', 'success', 'partial', 'halted', 'failed'] as const;
export type MarketSyncStatus = (typeof MARKET_SYNC_STATUSES)[number];

export interface MarketSyncStateValue {
  status: MarketSyncStatus;
  /** ISO 시각 */
  startedAt: string;
  /** ISO 시각. 실행 중이면 null */
  finishedAt: string | null;
  /** 이번 실행에서 corp_cls 가 바뀐 회사 수 (A + B 단계 합계) */
  updatedCount: number;
  /** 종료 시점의 시장 미확인 상장사 수 (실행 중이면 null) */
  remainingUnknown: number | null;
  /** 실패/중단 사유 코드 (src/lib/market-sync-errors.ts 의 고정 집합). 정상이면 null */
  error: MarketSyncErrorCode | null;
  /** 마지막으로 성공한 실행의 종료 시각 (ISO). 이후 실패해도 이전 값을 유지한다 */
  lastSuccessAt: string | null;
  /** 단계별 상세 (상태 화면·로그용) */
  phaseAPages?: number;
  phaseAUpdated?: number;
  phaseBCalls?: number;
  phaseBUpdated?: number;
  /** A 단계(시장 전체 list.json)를 마지막으로 끝까지 완료한 시각 (ISO). 주기 안이면 재시도 실행은 A 단계를 건너뛴다 */
  phaseACompletedAt?: string | null;
  /** B 단계 커서: 마지막으로 시도한 corp_code. 다음 실행은 이보다 큰 코드부터 (끝나면 처음으로) */
  phaseBCursor?: string | null;
}

/** jsonb 값을 MarketSyncStateValue 로 해석한다 (형식이 틀리면 null) */
export function parseMarketSyncValue(value: unknown): MarketSyncStateValue | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (!MARKET_SYNC_STATUSES.includes(v.status as MarketSyncStatus)) return null;
  const str = (x: unknown) => (typeof x === 'string' && !Number.isNaN(Date.parse(x)) ? x : null);
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
  const startedAt = str(v.startedAt);
  if (startedAt === null) return null;
  return {
    status: v.status as MarketSyncStatus,
    startedAt,
    finishedAt: str(v.finishedAt),
    updatedCount: num(v.updatedCount) ?? 0,
    remainingUnknown: num(v.remainingUnknown),
    // 알 수 없는 코드(이전 형식 등)는 internal_error 로 취급한다
    error:
      v.error === null || v.error === undefined
        ? null
        : isMarketSyncErrorCode(v.error)
          ? v.error
          : 'internal_error',
    lastSuccessAt: str(v.lastSuccessAt),
    phaseAPages: num(v.phaseAPages) ?? undefined,
    phaseAUpdated: num(v.phaseAUpdated) ?? undefined,
    phaseBCalls: num(v.phaseBCalls) ?? undefined,
    phaseBUpdated: num(v.phaseBUpdated) ?? undefined,
    phaseACompletedAt: str(v.phaseACompletedAt),
    phaseBCursor:
      typeof v.phaseBCursor === 'string' && /^[0-9]{8}$/.test(v.phaseBCursor)
        ? v.phaseBCursor
        : null,
  };
}

// ---------------------------------------------------------------------------
// system_state['slack_notify'] — 워커의 Slack 전송 설정 보고 (M4, 상태 화면 표시용)
// ---------------------------------------------------------------------------

/** system_state['slack_notify'] 값. 웹훅 URL 등 비밀값은 절대 담지 않는다 (사용 여부만) */
export interface SlackNotifyStateValue {
  /** SLACK_WEBHOOK_URL 이 설정되어 있는지 */
  enabled: boolean;
  /** SLACK_MAX_RETRIES */
  maxRetries: number;
  /** 보고 시각 (ISO) */
  reportedAt: string;
}

/** jsonb 값을 SlackNotifyStateValue 로 해석한다 (형식이 틀리면 null) */
export function parseSlackNotifyStateValue(value: unknown): SlackNotifyStateValue | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.enabled !== 'boolean') return null;
  if (typeof v.reportedAt !== 'string' || Number.isNaN(Date.parse(v.reportedAt))) return null;
  const maxRetries =
    typeof v.maxRetries === 'number' &&
    Number.isInteger(v.maxRetries) &&
    v.maxRetries >= 0 &&
    v.maxRetries <= 10
      ? v.maxRetries
      : null;
  if (maxRetries === null) return null;
  return {
    enabled: v.enabled,
    maxRetries,
    reportedAt: new Date(v.reportedAt).toISOString(),
  };
}

// ---------------------------------------------------------------------------
// admin_audit_log — 관리자 설정 변경 감사 기록 (ADR-034)
// ---------------------------------------------------------------------------

// action 은 DB CHECK 로 닫지 않는다 (api_call_ledger.purpose 와 같은 방식, ADR-019).
// 새 감사 대상이 생겨도 마이그레이션이 필요 없도록 TS 유니언으로만 강제한다.
// poll.run_now: 관리자 즉시 폴링 등록 (M6), dart_halt.clear: config_error 중단 해제 (M6),
// report.reindex: 색인 실패 사업보고서 재색인 등록 (P2-M2),
// qa.ask: 사업보고서 질문 등록, qa.question_delete: 질문 삭제 (P2-M3, 질문 원문은 기록하지 않는다)
export const ADMIN_AUDIT_ACTIONS = [
  'workspace.large_holding_alert_set',
  'poll.run_now',
  'dart_halt.clear',
  'report.reindex',
  'qa.ask',
  'qa.question_delete',
] as const;
export type AdminAuditAction = (typeof ADMIN_AUDIT_ACTIONS)[number];

/**
 * 관리자 감사 기록. 실제로 값이 바뀐 변경 1건당 1행 (같은 값 재요청은 기록하지 않는다).
 * 다른 테이블을 참조하지 않는다 (이력 정리 후에도 남도록 FK 없음). 보존 기한 없음.
 */
export const adminAuditLog = pgTable(
  'admin_audit_log',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    occurredAt: tz('occurred_at').notNull(),
    /** 변경 주체 (현재는 단일 관리자 'admin') */
    actor: text('actor').notNull(),
    action: text('action').$type<AdminAuditAction>().notNull(),
    /** 대상 식별자 (예: corp_code). 없으면 null */
    target: text('target'),
    /** 변경 상세 (예: { memberId, from, to }). 비밀값·개인정보는 넣지 않는다 */
    detail: jsonb('detail')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
  },
  (t) => [index('admin_audit_log_occurred_idx').on(t.occurredAt.desc())],
);

export type AdminAuditLogRow = typeof adminAuditLog.$inferSelect;

// ---------------------------------------------------------------------------
// rate_limit_bucket — DB 기반 고정 윈도우 요청 상한 (ADR-034)
// ---------------------------------------------------------------------------

/**
 * 버킷당 1행 (최대 4행: admin.mutation + 제공자별 연결 테스트 3개).
 * 갱신은 src/core/rate-limit/bucket.ts 의 단일 upsert 문으로만 한다.
 * IP·세션 등 개인정보는 저장하지 않는다. 만료 행은 스케줄러 tick 이 정리한다 (정리하지 않아도 다음 소비 때 제자리에서 초기화된다).
 */
export const rateLimitBucket = pgTable(
  'rate_limit_bucket',
  {
    /** 고정 키 (예: 'admin.mutation', 'llm.connection_test:anthropic') */
    bucket: text('bucket').primaryKey(),
    windowStart: tz('window_start').notNull(),
    windowEnd: tz('window_end').notNull(),
    /** 현재 윈도우의 소비 횟수 (거부 요청 포함, limit+1 에서 멈춘다) */
    count: integer('count').notNull(),
  },
  (t) => [
    check('rate_limit_bucket_count_chk', sql`${t.count} >= 1`),
    check('rate_limit_bucket_window_chk', sql`${t.windowEnd} > ${t.windowStart}`),
  ],
);

export type RateLimitBucketRow = typeof rateLimitBucket.$inferSelect;

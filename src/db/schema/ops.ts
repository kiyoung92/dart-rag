// 운영 테이블: 작업 큐(jobs), OpenDART 호출 원장(api_call_ledger), 시스템 상태(system_state).
// 클레임 프로토콜은 src/core/jobs/queue.ts 상단 주석에 SQL 수준으로 문서화되어 있다.
// 주의: drizzle-kit 이 이 파일을 직접 로드하므로 '@/...' 별칭 대신 상대 경로만 사용한다.

import { sql } from 'drizzle-orm';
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
    /** 큐 이름 (예: 'poll.run'). Phase 3 Python 워커는 'fin.*' 큐만 클레임한다. */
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
  ],
);

export type JobRow = typeof jobs.$inferSelect;

// 용도 목록은 DB CHECK 로 닫지 않는다 (Phase 3/4 가 용도를 추가해도 마이그레이션이 필요 없도록, ADR-010).
// 대신 TS 유니언과 기록 시점의 런타임 검증(src/core/opendart/ledger.ts)으로 강제한다.
export const DART_CALL_PURPOSES = ['poll', 'backfill', 'document', 'master', 'spike'] as const;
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

// Postgres 기반 작업 큐 (jobs 테이블).
//
// ============================================================================
// 클레임 프로토콜 (다른 언어의 외부 워커를 추가한다면 이 SQL 을 그대로 따른다)
// ============================================================================
//
// 상태 전이
//   queued ──클레임──▶ running ──성공──▶ succeeded
//                        │
//                        ├─재시도 가능한 실패 & attempts < max_attempts ──▶ queued (run_after = now + backoff)
//                        ├─재시도 가능한 실패 & attempts >= max_attempts ──▶ dead
//                        ├─재시도 불가 실패 ──────────────────────────────▶ failed
//                        ├─양보(yield, P2-M2) ──▶ queued (run_after 유지, max_attempts + 1)
//                        └─리스 만료(워커 사망) ──리퍼──▶ queued (attempts < max) / dead (attempts >= max)
//
// 규칙
//   - 시각($now)은 워커가 주입한 시계 값을 사용한다 (DB now() 에 의존하지 않음 → 테스트 결정성).
//     따라서 모든 소비자(워커 프로세스, 리퍼를 실행하는 프로세스)는 NTP 로 동기화된 시계를 써야 하며,
//     프로세스 간 시계 오차는 가장 짧은 리스(현재 2분)보다 훨씬 작아야 한다 (수 초 이내 권장).
//   - 워커는 자신이 담당하는 큐 이름 목록만 명시적으로 클레임한다. 다른 큐의 작업을 가져가지 않는다.
//     (TS 워커: master.sync, master.market_sync, poll.run, backfill.company, document.fetch, report.discover, notify.slack,
//      summary.generate, report.index, qa.answer, llm.models_refresh, llm.connection_test, fin.bulk_load.
//      핸들러가 등록된 큐만 클레임한다. ADR-090: Python 워커 없음)
//   - attempts 는 클레임 시점에 1 증가한다 (= 현재 시도 번호). 이 값은 "클레임 1회"를 식별하는
//     펜싱 토큰($attempt)으로도 쓰인다. 같은 프로세스의 여러 슬롯은 worker_id 를 공유하므로
//     worker_id 만으로는 리퍼 회수 후 같은 프로세스의 다른 슬롯이 재클레임한 경우를 구분할 수 없다.
//   - 리스 연장/완료/실패 갱신은 반드시
//     "id + status='running' + locked_by=자기 워커 ID + attempts=클레임 때 받은 attempts" 조건으로 한다.
//     영향받은 행이 0 이면 리스를 잃은 것이므로 결과를 버린다 (다른 워커·슬롯이 재실행 중일 수 있음).
//   - 오래 걸리는 작업은 리스 만료 전에 locked_until 을 연장(heartbeat)한다 (리스의 1/3 주기 권장).
//   - 리퍼는 시계 오차를 흡수하도록 locked_until 에 유예 시간($grace, 기본 30초)을 더해 비교한다.
//   - dedupe_key 는 queued/running 상태 안에서만 유일하다 (부분 유니크 인덱스).
//     따라서 동일 키 작업은 "대기 중 또는 실행 중"에 최대 1건이며, 완료 후에는 다시 넣을 수 있다.
//   - 핸들러는 멱등이어야 한다. 리스 만료 후 재실행될 수 있기 때문이다 (at-least-once).
//     at-most-once 가 필요한 부수효과(Slack 전송 등)는 핸들러가 자체 상태 테이블로 보장한다.
//   - 완료된 작업(succeeded/failed/dead)은 스케줄러 tick 이 보존 기간 이후 일괄 삭제한다 (7번).
//
// 1) 등록 (enqueue) — 비즈니스 쓰기와 같은 트랜잭션에서 실행 가능 (트랜잭셔널 아웃박스)
//   INSERT INTO jobs (queue, payload, priority, run_after, max_attempts, dedupe_key, created_at, updated_at)
//   VALUES ($queue, $payload::jsonb, $priority, $run_after, $max_attempts, $dedupe_key, $now, $now)
//   ON CONFLICT (dedupe_key) WHERE status IN ('queued','running') AND dedupe_key IS NOT NULL
//   DO NOTHING
//   RETURNING id;
//   -- 반환 행이 없으면 동일 dedupe_key 의 활성 작업이 이미 존재 (중복 제거됨)
//
// 2) 클레임 (claim)
//   WITH next AS (
//     SELECT id FROM jobs
//     WHERE queue IN ($queues...) AND status = 'queued' AND run_after <= $now
//     ORDER BY priority DESC, run_after ASC, id ASC
//     LIMIT $limit
//     FOR UPDATE SKIP LOCKED
//   )
//   UPDATE jobs j
//   SET status = 'running', attempts = j.attempts + 1, locked_by = $worker_id,
//       locked_until = $now + $lease, started_at = $now, updated_at = $now
//   FROM next WHERE j.id = next.id
//   RETURNING j.*;
//
// 3) 리스 연장 (heartbeat)
//   UPDATE jobs SET locked_until = $now + $lease, updated_at = $now
//   WHERE id = $id AND status = 'running' AND locked_by = $worker_id AND attempts = $attempt;
//
// 4) 성공
//   UPDATE jobs SET status = 'succeeded', locked_by = NULL, locked_until = NULL,
//       last_error = NULL, finished_at = $now, updated_at = $now
//   WHERE id = $id AND status = 'running' AND locked_by = $worker_id AND attempts = $attempt;
//
// 5) 실패
//   UPDATE jobs SET
//     status = CASE WHEN NOT $retryable THEN 'failed'
//                   WHEN attempts >= max_attempts THEN 'dead'
//                   ELSE 'queued' END,
//     run_after = CASE WHEN $retryable AND attempts < max_attempts THEN $now + $backoff ELSE run_after END,
//     finished_at = CASE WHEN $retryable AND attempts < max_attempts THEN NULL ELSE $now END,
//     locked_by = NULL, locked_until = NULL, last_error = $error, updated_at = $now
//   WHERE id = $id AND status = 'running' AND locked_by = $worker_id AND attempts = $attempt
//   RETURNING status;
//
// 5-1) 양보 (yield, P2-M2) — 긴 작업을 단위로 나눠 실행할 때 레인을 다른 작업에 넘긴다
//   UPDATE jobs SET status = 'queued', max_attempts = max_attempts + 1,
//       locked_by = NULL, locked_until = NULL, last_error = NULL, updated_at = $now
//   WHERE id = $id AND status = 'running' AND locked_by = $worker_id AND attempts = $attempt;
//   -- 작업은 계속 활성(queued)이라 dedupe 키가 중복 등록을 막는다. attempts 는 그대로라 펜싱이 유지되고,
//   -- max_attempts 를 1 올려 양보가 실패 예산을 쓰지 않게 한다. run_after 를 그대로 두므로 같은 우선순위에서는
//   -- 이 작업이 먼저 다시 클레임되고, 더 높은 우선순위 작업이 있으면 그쪽이 먼저다.
//   -- 양보 후 재클레임도 attempts 를 올리므로 attempts 로 계산한 백오프는 양보 횟수만큼 커진다.
//   -- 양보하는 핸들러는 실패 순번(failureOrdinal = attempts - (max_attempts - 등록 때 max_attempts))으로
//   -- 백오프를 계산해 RetryJobError 로 넘긴다 (report.index). 러너 기본 백오프는 attempts 기준 그대로다.
//
// 6) 만료 리스 회수 (스케줄러 tick 마다 실행; 어떤 워커가 실행해도 안전)
//   UPDATE jobs SET
//     status = CASE WHEN attempts >= max_attempts THEN 'dead' ELSE 'queued' END,
//     finished_at = CASE WHEN attempts >= max_attempts THEN $now ELSE NULL END,
//     run_after = $now, locked_by = NULL, locked_until = NULL,
//     last_error = 'lease expired', updated_at = $now
//   WHERE status = 'running' AND locked_until < $now - $grace
//   RETURNING id, queue, status;
//
// 7) 보존 기간 지난 완료 작업 삭제 (스케줄러 tick 마다; 배치 크기 제한, queued/running 은 절대 삭제 안 함)
//   DELETE FROM jobs WHERE id IN (
//     SELECT id FROM jobs
//     WHERE (status = 'succeeded' AND finished_at < $now - $succeeded_retention)
//        OR (status IN ('failed','dead') AND finished_at < $now - $failed_retention)
//     ORDER BY id LIMIT $batch
//   );
// ============================================================================

import { sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client';
import type { JobStatus } from '../../db/schema/ops';
import { isDbError, maskString, redactDbError } from '../shared/logger';

export type { JobStatus };

/** 큐에서 읽어 온 작업 (payload 는 큐별 스키마로 별도 검증) */
export interface Job {
  id: number;
  queue: string;
  payload: unknown;
  status: JobStatus;
  priority: number;
  runAfter: Date;
  attempts: number;
  maxAttempts: number;
  lockedBy: string | null;
  lockedUntil: Date | null;
  dedupeKey: string | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
}

export interface EnqueueOptions {
  /** 기준 시각 (주입 시계 값) */
  now: Date;
  /** 미지정 시 now */
  runAfter?: Date;
  /** 클수록 먼저 (기본 0) */
  priority?: number;
  /** 기본 3 */
  maxAttempts?: number;
  /** 활성(queued/running) 작업 중복 방지 키 */
  dedupeKey?: string | null;
}

export interface EnqueueResult {
  /** 새로 생성된 작업 ID, 또는 중복 제거된 경우 기존 활성 작업 ID (조회 경합 시 null) */
  id: number | null;
  /** true 이면 새로 넣지 않고 기존 활성 작업이 있었음 */
  deduped: boolean;
}

export interface ClaimOptions {
  queues: readonly string[];
  workerId: string;
  now: Date;
  leaseMs: number;
  /** 한 번에 클레임할 최대 건수 (기본 1) */
  limit?: number;
}

/** 클레임 1회를 식별하는 리스 소유 정보 (펜싱) */
export interface LeaseOwner {
  workerId: string;
  /** 클레임 시 받은 attempts 값 (펜싱 토큰) */
  attempt: number;
}

export interface FailOptions extends LeaseOwner {
  now: Date;
  error: unknown;
  /** false 면 즉시 failed (재시도 없음) */
  retryable: boolean;
  /** 재시도까지 대기 시간 (retryable 이고 시도 횟수가 남았을 때만 사용) */
  backoffMs: number;
}

export interface ReapedJob {
  id: number;
  queue: string;
  status: JobStatus;
}

const MAX_ERROR_LENGTH = 2000;

/** 리퍼가 locked_until 비교 시 더하는 유예 시간 (프로세스 간 시계 오차 흡수) */
export const DEFAULT_REAP_GRACE_MS = 30_000;

/** 보존 기간 삭제 1회당 최대 삭제 건수 */
export const DEFAULT_PURGE_BATCH_SIZE = 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

type RawRow = Record<string, unknown>;

const toDate = (v: unknown): Date => (v instanceof Date ? v : new Date(String(v)));
const toDateOrNull = (v: unknown): Date | null =>
  v === null || v === undefined ? null : toDate(v);

/** pg 원시 행(snake_case, int8=string) → Job */
function mapRow(r: RawRow): Job {
  return {
    id: Number(r.id),
    queue: String(r.queue),
    payload: r.payload,
    status: r.status as JobStatus,
    priority: Number(r.priority),
    runAfter: toDate(r.run_after),
    attempts: Number(r.attempts),
    maxAttempts: Number(r.max_attempts),
    lockedBy: (r.locked_by as string | null) ?? null,
    lockedUntil: toDateOrNull(r.locked_until),
    dedupeKey: (r.dedupe_key as string | null) ?? null,
    lastError: (r.last_error as string | null) ?? null,
    createdAt: toDate(r.created_at),
    updatedAt: toDate(r.updated_at),
    startedAt: toDateOrNull(r.started_at),
    finishedAt: toDateOrNull(r.finished_at),
  };
}

/**
 * 오류를 last_error 저장용 문자열로 변환 (비밀값 마스킹 + 길이 제한).
 * DB 오류는 쿼리·매개변수·pg 메시지를 버리고 "이름[SQLSTATE]: 고정 문구 (제약)" 만 남긴다 (P2-M5, PD-54).
 * SQLSTATE 가 없으면 "이름[-/Node 오류 코드]: 고정 문구 (원인 cause 이름)" 이다
 */
export function describeError(error: unknown): string {
  let text: string;
  if (isDbError(error)) {
    const r = redactDbError(error);
    // SQLSTATE 가 없으면 cause 의 Node 오류 코드·이름을 덧붙인다: "DrizzleQueryError[-/ECONNREFUSED]: 고정 문구 (원인 Error)"
    const code = `${r.code ?? '-'}${r.causeCode ? `/${r.causeCode}` : ''}`;
    const cause = r.causeName ? ` (원인 ${r.causeName})` : '';
    text = `${r.name}[${code}]: ${r.message}${r.constraint ? ` (${r.constraint})` : ''}${cause}`;
  } else if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    text = `${error.name}${code !== undefined ? `[${String(code)}]` : ''}: ${error.message}`;
  } else {
    text = typeof error === 'string' ? error : '알 수 없는 오류';
  }
  return maskString(text).slice(0, MAX_ERROR_LENGTH);
}

/** 펜싱 토큰 검증: 클레임된 작업의 attempts 는 항상 1 이상 정수 */
function assertLeaseOwner(owner: LeaseOwner): void {
  if (!Number.isInteger(owner.attempt) || owner.attempt < 1) {
    throw new RangeError('attempt(클레임 시 받은 attempts)는 1 이상 정수여야 합니다.');
  }
}

function assertQueueName(queue: string): void {
  if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/.test(queue)) {
    throw new RangeError(`잘못된 큐 이름: ${queue}`);
  }
}

/**
 * 작업 등록. 트랜잭션 핸들(tx)을 넘기면 비즈니스 쓰기와 원자적으로 커밋된다.
 * dedupeKey 가 같은 활성 작업이 있으면 새로 넣지 않고 기존 ID 를 돌려준다.
 */
export async function enqueue(
  db: DbOrTx,
  queue: string,
  payload: unknown,
  options: EnqueueOptions,
): Promise<EnqueueResult> {
  assertQueueName(queue);
  const { now } = options;
  const runAfter = options.runAfter ?? now;
  const priority = options.priority ?? 0;
  const maxAttempts = options.maxAttempts ?? 3;
  const dedupeKey = options.dedupeKey ?? null;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1)
    throw new RangeError('maxAttempts 는 1 이상 정수여야 합니다.');

  const inserted = await db.execute(sql`
    INSERT INTO jobs (queue, payload, priority, run_after, max_attempts, dedupe_key, created_at, updated_at)
    VALUES (${queue}, ${JSON.stringify(payload ?? {})}::jsonb, ${priority}, ${runAfter}, ${maxAttempts},
            ${dedupeKey}, ${now}, ${now})
    ON CONFLICT (dedupe_key) WHERE status IN ('queued', 'running') AND dedupe_key IS NOT NULL
    DO NOTHING
    RETURNING id
  `);
  const row = inserted.rows[0] as RawRow | undefined;
  if (row) return { id: Number(row.id), deduped: false };

  // 중복 제거됨 → 기존 활성 작업 ID 조회 (그 사이 완료되었으면 null)
  const existing = await db.execute(sql`
    SELECT id FROM jobs
    WHERE dedupe_key = ${dedupeKey} AND status IN ('queued', 'running')
    LIMIT 1
  `);
  const ex = existing.rows[0] as RawRow | undefined;
  return { id: ex ? Number(ex.id) : null, deduped: true };
}

/** 지정한 큐 목록에서 실행 가능한 작업을 클레임한다 (FOR UPDATE SKIP LOCKED). */
export async function claim(db: DbOrTx, options: ClaimOptions): Promise<Job[]> {
  const { queues, workerId, now, leaseMs } = options;
  const limit = options.limit ?? 1;
  if (queues.length === 0) return [];
  if (leaseMs <= 0) throw new RangeError('leaseMs 는 양수여야 합니다.');
  const lockedUntil = new Date(now.getTime() + leaseMs);
  const queueList = sql.join(
    queues.map((q) => sql`${q}`),
    sql`, `,
  );

  const res = await db.execute(sql`
    WITH next AS (
      SELECT id FROM jobs
      WHERE queue IN (${queueList}) AND status = 'queued' AND run_after <= ${now}
      ORDER BY priority DESC, run_after ASC, id ASC
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    UPDATE jobs j
    SET status = 'running', attempts = j.attempts + 1, locked_by = ${workerId},
        locked_until = ${lockedUntil}, started_at = ${now}, updated_at = ${now}
    FROM next
    WHERE j.id = next.id
    RETURNING j.*
  `);
  return (res.rows as RawRow[]).map(mapRow).sort((a, b) => b.priority - a.priority || a.id - b.id);
}

/** 리스 연장. false 면 리스를 잃었음 (작업 결과를 반영하면 안 됨). */
export async function extendLease(
  db: DbOrTx,
  id: number,
  options: LeaseOwner & { now: Date; leaseMs: number },
): Promise<boolean> {
  assertLeaseOwner(options);
  const lockedUntil = new Date(options.now.getTime() + options.leaseMs);
  const res = await db.execute(sql`
    UPDATE jobs SET locked_until = ${lockedUntil}, updated_at = ${options.now}
    WHERE id = ${id} AND status = 'running' AND locked_by = ${options.workerId}
      AND attempts = ${options.attempt}
  `);
  return (res.rowCount ?? 0) > 0;
}

/** 성공 처리. false 면 리스를 잃었음. */
export async function complete(
  db: DbOrTx,
  id: number,
  options: LeaseOwner & { now: Date },
): Promise<boolean> {
  assertLeaseOwner(options);
  const res = await db.execute(sql`
    UPDATE jobs SET status = 'succeeded', locked_by = NULL, locked_until = NULL,
        last_error = NULL, finished_at = ${options.now}, updated_at = ${options.now}
    WHERE id = ${id} AND status = 'running' AND locked_by = ${options.workerId}
      AND attempts = ${options.attempt}
  `);
  return (res.rowCount ?? 0) > 0;
}

/**
 * 실패 처리. 재시도 가능하고 시도 횟수가 남았으면 queued 로 되돌리고 run_after 를 미룬다.
 * 반환값: 갱신 후 상태 (리스를 잃었으면 null)
 */
export async function fail(
  db: DbOrTx,
  id: number,
  options: FailOptions,
): Promise<JobStatus | null> {
  assertLeaseOwner(options);
  const { workerId, attempt, now, retryable } = options;
  const retryAt = new Date(now.getTime() + Math.max(0, options.backoffMs));
  const lastError = describeError(options.error);
  const res = await db.execute(sql`
    UPDATE jobs SET
      status = CASE WHEN NOT ${retryable} THEN 'failed'
                    WHEN attempts >= max_attempts THEN 'dead'
                    ELSE 'queued' END,
      run_after = CASE WHEN ${retryable} AND attempts < max_attempts THEN ${retryAt}::timestamptz ELSE run_after END,
      finished_at = CASE WHEN ${retryable} AND attempts < max_attempts THEN NULL ELSE ${now}::timestamptz END,
      locked_by = NULL, locked_until = NULL, last_error = ${lastError}, updated_at = ${now}
    WHERE id = ${id} AND status = 'running' AND locked_by = ${workerId}
      AND attempts = ${attempt}
    RETURNING status
  `);
  const row = res.rows[0] as RawRow | undefined;
  return row ? (row.status as JobStatus) : null;
}

/**
 * 양보: 실행 중인 작업을 실패 예산을 쓰지 않고 queued 로 되돌린다 (run_after 유지, max_attempts + 1).
 * false 면 리스를 잃었음 (아무것도 바꾸지 않았다).
 */
export async function yieldJob(
  db: DbOrTx,
  id: number,
  options: LeaseOwner & { now: Date },
): Promise<boolean> {
  assertLeaseOwner(options);
  const res = await db.execute(sql`
    UPDATE jobs SET status = 'queued', max_attempts = max_attempts + 1,
        locked_by = NULL, locked_until = NULL, last_error = NULL, updated_at = ${options.now}
    WHERE id = ${id} AND status = 'running' AND locked_by = ${options.workerId}
      AND attempts = ${options.attempt}
  `);
  return (res.rowCount ?? 0) > 0;
}

/**
 * 만료된 리스를 회수한다. 어떤 워커가 몇 번 실행해도 안전하다.
 * locked_until + graceMs(기본 30초) 가 지난 작업만 회수해 시계 오차로 인한 조기 회수를 막는다.
 */
export async function reapExpiredLeases(
  db: DbOrTx,
  options: { now: Date; graceMs?: number },
): Promise<ReapedJob[]> {
  const { now } = options;
  const graceMs = options.graceMs ?? DEFAULT_REAP_GRACE_MS;
  if (!Number.isFinite(graceMs) || graceMs < 0)
    throw new RangeError('graceMs 는 0 이상이어야 합니다.');
  const expiredBefore = new Date(now.getTime() - graceMs);
  const res = await db.execute(sql`
    UPDATE jobs SET
      status = CASE WHEN attempts >= max_attempts THEN 'dead' ELSE 'queued' END,
      finished_at = CASE WHEN attempts >= max_attempts THEN ${now}::timestamptz ELSE NULL END,
      run_after = ${now}, locked_by = NULL, locked_until = NULL,
      last_error = 'lease expired', updated_at = ${now}
    WHERE status = 'running' AND locked_until < ${expiredBefore}
    RETURNING id, queue, status
  `);
  return (res.rows as RawRow[]).map((r) => ({
    id: Number(r.id),
    queue: String(r.queue),
    status: r.status as JobStatus,
  }));
}

export interface PurgeOptions {
  now: Date;
  /** succeeded 작업 보존 일수 */
  succeededRetentionDays: number;
  /** failed/dead 작업 보존 일수 */
  failedRetentionDays: number;
  /** 1회 최대 삭제 건수 (기본 1000) */
  batchSize?: number;
}

/**
 * 보존 기간이 지난 완료 작업(succeeded/failed/dead)을 최대 batchSize 건 삭제한다.
 * queued/running 작업은 절대 삭제하지 않는다. 반환: 삭제 건수
 */
export async function purgeFinishedJobs(db: DbOrTx, options: PurgeOptions): Promise<number> {
  const { now, succeededRetentionDays, failedRetentionDays } = options;
  const batchSize = options.batchSize ?? DEFAULT_PURGE_BATCH_SIZE;
  for (const [name, v] of [
    ['succeededRetentionDays', succeededRetentionDays],
    ['failedRetentionDays', failedRetentionDays],
  ] as const) {
    if (!Number.isInteger(v) || v < 1) throw new RangeError(`${name} 는 1 이상 정수여야 합니다.`);
  }
  if (!Number.isInteger(batchSize) || batchSize < 1)
    throw new RangeError('batchSize 는 1 이상 정수여야 합니다.');
  const succeededBefore = new Date(now.getTime() - succeededRetentionDays * DAY_MS);
  const failedBefore = new Date(now.getTime() - failedRetentionDays * DAY_MS);
  const res = await db.execute(sql`
    DELETE FROM jobs WHERE id IN (
      SELECT id FROM jobs
      WHERE (status = 'succeeded' AND finished_at < ${succeededBefore})
         OR (status IN ('failed', 'dead') AND finished_at < ${failedBefore})
      ORDER BY id
      LIMIT ${batchSize}
    )
  `);
  return res.rowCount ?? 0;
}

/** 작업 단건 조회 */
export async function getJob(db: DbOrTx, id: number): Promise<Job | null> {
  const res = await db.execute(sql`SELECT * FROM jobs WHERE id = ${id}`);
  const row = res.rows[0] as RawRow | undefined;
  return row ? mapRow(row) : null;
}

/** dedupe_key 로 활성(queued/running) 작업 조회 */
export async function findActiveByDedupeKey(db: DbOrTx, dedupeKey: string): Promise<Job | null> {
  const res = await db.execute(sql`
    SELECT * FROM jobs WHERE dedupe_key = ${dedupeKey} AND status IN ('queued', 'running') LIMIT 1
  `);
  const row = res.rows[0] as RawRow | undefined;
  return row ? mapRow(row) : null;
}

/**
 * 양보(yield)로 늘어난 클레임을 뺀 현재 실패 순번 (1부터, P2-M2).
 * 양보는 클레임 1회와 max_attempts +1 을 함께 남기므로 attempts - (maxAttempts - baseMaxAttempts) 가
 * "이번 실행을 포함한 실패 시도 수"다. baseMaxAttempts 는 등록 때의 max_attempts.
 */
export function failureOrdinal(
  job: Pick<Job, 'attempts' | 'maxAttempts'>,
  baseMaxAttempts: number,
): number {
  return Math.max(1, job.attempts - (job.maxAttempts - baseMaxAttempts));
}

/** 지수 백오프 + 상한 (attempt 는 1부터) */
export function exponentialBackoffMs(attempt: number, baseMs: number, maxMs: number): number {
  const exp = baseMs * 2 ** Math.max(0, attempt - 1);
  return Math.min(maxMs, exp);
}

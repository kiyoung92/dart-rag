// 운영 테이블: 작업 큐(jobs).
// 클레임 프로토콜은 src/core/jobs/queue.ts 상단 주석에 SQL 수준으로 문서화되어 있다.
// 주의: drizzle-kit 이 이 파일을 직접 로드하므로 '@/...' 별칭 대신 상대 경로만 사용한다.

import { sql } from 'drizzle-orm';
import {
  bigserial,
  check,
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

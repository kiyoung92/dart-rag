// 관리자 세션과 로그인 시도 기록.
// 주의: drizzle-kit 이 이 파일을 직접 로드하므로 '@/...' 별칭 대신 상대 경로만 사용한다.

import { sql } from 'drizzle-orm';
import { bigserial, boolean, char, index, pgTable, text, timestamp } from 'drizzle-orm/pg-core';

const tz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** 관리자 세션. 토큰 원문은 저장하지 않고 HMAC-SHA256(hex)만 저장한다. */
export const adminSession = pgTable(
  'admin_session',
  {
    tokenHash: char('token_hash', { length: 64 }).primaryKey(),
    createdAt: tz('created_at').notNull(),
    expiresAt: tz('expires_at').notNull(),
    lastSeenAt: tz('last_seen_at').notNull(),
  },
  (t) => [index('admin_session_expires_idx').on(t.expiresAt)],
);

/** 로그인 시도 (IP 는 HMAC 해시로만 저장) — 15분 5회 실패 제한 */
export const loginAttempt = pgTable(
  'login_attempt',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    ipHash: text('ip_hash').notNull(),
    attemptedAt: tz('attempted_at').notNull(),
    success: boolean('success').notNull(),
  },
  (t) => [
    index('login_attempt_ip_time_idx').on(t.ipHash, t.attemptedAt),
    // 전역 실패 상한 집계(success = false AND attempted_at >= 창 시작)와 비상 해제 스크립트용
    index('login_attempt_failed_time_idx')
      .on(t.attemptedAt)
      .where(sql`${t.success} = false`),
  ],
);

export type AdminSessionRow = typeof adminSession.$inferSelect;

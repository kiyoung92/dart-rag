// 알림과 외부 채널(Slack) 전송 상태.
// 주의: drizzle-kit 이 이 파일을 직접 로드하므로 '@/...' 별칭 대신 상대 경로만 사용한다.

import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  char,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { filing } from './filings';

const tz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** 알림. rcept_no 당 최대 1건 (AC7, DB 유니크로 강제) */
export const alert = pgTable(
  'alert',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    rceptNo: char('rcept_no', { length: 14 })
      .notNull()
      .references(() => filing.rceptNo),
    corpCode: char('corp_code', { length: 8 }).notNull(),
    category: text('category').notNull(),
    createdAt: tz('created_at').notNull(),
    /** 워크스페이스 단위 읽음 시각 */
    readAt: tz('read_at'),
  },
  (t) => [
    uniqueIndex('alert_rcept_no_uq').on(t.rceptNo),
    // 알림함 목록(ORDER BY created_at DESC, id DESC LIMIT 50)을 정렬 없이 인덱스 순서로 읽는다.
    // 0006 에서 alert_created_idx (created_at DESC NULLS LAST) 를 대체했다. SQL 의 DESC 기본값(NULLS FIRST)과 맞춰야
    // 플래너가 정렬 키로 쓴다 (NULLS LAST 인덱스는 ORDER BY ... DESC 에 쓰이지 않는다)
    index('alert_created_id_idx').on(t.createdAt.desc().nullsFirst(), t.id.desc().nullsFirst()),
    // 읽지 않은 알림 목록·개수용 부분 인덱스
    index('alert_unread_idx')
      .on(t.createdAt.desc())
      .where(sql`${t.readAt} is null`),
    index('alert_corp_idx').on(t.corpCode),
  ],
);

export const DELIVERY_STATUSES = [
  'pending',
  'sending',
  'sent',
  'failed',
  'unknown',
  'skipped',
] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

/** 외부 채널 전송 상태 (알림·채널당 1행, at-most-once 상태 기계 — AC33) */
export const notificationDelivery = pgTable(
  'notification_delivery',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    alertId: bigint('alert_id', { mode: 'number' })
      .notNull()
      .references(() => alert.id, { onDelete: 'cascade' }),
    channel: text('channel').notNull(),
    status: text('status').$type<DeliveryStatus>().notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    sentAt: tz('sent_at'),
    createdAt: tz('created_at').notNull().defaultNow(),
    updatedAt: tz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('notification_delivery_channel_chk', sql`${t.channel} in ('slack')`),
    check(
      'notification_delivery_status_chk',
      sql`${t.status} in ('pending', 'sending', 'sent', 'failed', 'unknown', 'skipped')`,
    ),
    uniqueIndex('notification_delivery_alert_channel_uq').on(t.alertId, t.channel),
  ],
);

export type AlertRow = typeof alert.$inferSelect;
export type NotificationDeliveryRow = typeof notificationDelivery.$inferSelect;

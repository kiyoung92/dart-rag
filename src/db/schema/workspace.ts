// 워크스페이스 구성원 = 관심 회사(활성 최대 11곳, 추가 시점에만 검사). 이력은 삭제하지 않고 effective_to 로 종료한다.
// 주의: drizzle-kit 이 이 파일을 직접 로드하므로 '@/...' 별칭 대신 상대 경로만 사용한다.

import { sql } from 'drizzle-orm';
import {
  bigserial,
  boolean,
  char,
  check,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { corp } from './master';

const tz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const BACKFILL_STATUSES = ['pending', 'running', 'done', 'paused_cap'] as const;
export type BackfillStatus = (typeof BACKFILL_STATUSES)[number];

export const workspaceMember = pgTable(
  'workspace_member',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    corpCode: char('corp_code', { length: 8 })
      .notNull()
      .references(() => corp.corpCode),
    /** 이 회사의 5% 대량보유 공시를 알림으로 만들지 여부 (관심 회사별 설정, 재등록 시 기본값으로 시작) */
    largeHoldingAlert: boolean('large_holding_alert').notNull().default(false),
    effectiveFrom: tz('effective_from').notNull(),
    /** null 이면 현재 활성 구성원 */
    effectiveTo: tz('effective_to'),
    backfillStatus: text('backfill_status').$type<BackfillStatus>().notNull().default('pending'),
    backfillCompletedAt: tz('backfill_completed_at'),
    createdBy: text('created_by').notNull(),
    createdAt: tz('created_at').notNull().defaultNow(),
  },
  (t) => [
    check(
      'workspace_member_backfill_status_chk',
      sql`${t.backfillStatus} in ('pending', 'running', 'done', 'paused_cap')`,
    ),
    // 같은 시각(주입 시계)에 추가·종료될 수 있으므로 >= 로 둔다
    check(
      'workspace_member_effective_range_chk',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    // 활성 구성원 중 같은 회사는 1건 (중복 관심 회사 금지)
    uniqueIndex('workspace_member_active_corp_uq')
      .on(t.corpCode)
      .where(sql`${t.effectiveTo} is null`),
    index('workspace_member_corp_idx').on(t.corpCode, t.effectiveFrom),
  ],
);

export type WorkspaceMemberRow = typeof workspaceMember.$inferSelect;

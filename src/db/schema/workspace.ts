// 워크스페이스 구성원(우리 회사 1 + 경쟁사 ≤10). 이력은 삭제하지 않고 effective_to 로 종료한다.
// 주의: drizzle-kit 이 이 파일을 직접 로드하므로 '@/...' 별칭 대신 상대 경로만 사용한다.

import { sql } from 'drizzle-orm';
import {
  bigserial,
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

export const MEMBER_ROLES = ['our', 'peer'] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

export const BACKFILL_STATUSES = ['pending', 'running', 'done', 'paused_cap'] as const;
export type BackfillStatus = (typeof BACKFILL_STATUSES)[number];

export const workspaceMember = pgTable(
  'workspace_member',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    corpCode: char('corp_code', { length: 8 })
      .notNull()
      .references(() => corp.corpCode),
    role: text('role').$type<MemberRole>().notNull(),
    effectiveFrom: tz('effective_from').notNull(),
    /** null 이면 현재 활성 구성원 */
    effectiveTo: tz('effective_to'),
    backfillStatus: text('backfill_status').$type<BackfillStatus>().notNull().default('pending'),
    backfillCompletedAt: tz('backfill_completed_at'),
    createdBy: text('created_by').notNull(),
    createdAt: tz('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('workspace_member_role_chk', sql`${t.role} in ('our', 'peer')`),
    check(
      'workspace_member_backfill_status_chk',
      sql`${t.backfillStatus} in ('pending', 'running', 'done', 'paused_cap')`,
    ),
    // 같은 시각(주입 시계)에 추가·종료될 수 있으므로 >= 로 둔다
    check(
      'workspace_member_effective_range_chk',
      sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`,
    ),
    // 활성 구성원 중 같은 회사는 1건 (중복 경쟁사 금지, 우리 회사가 경쟁사를 겸할 수 없음)
    uniqueIndex('workspace_member_active_corp_uq')
      .on(t.corpCode)
      .where(sql`${t.effectiveTo} is null`),
    // 활성 우리 회사는 최대 1건
    uniqueIndex('workspace_member_active_our_uq')
      .on(t.role)
      .where(sql`${t.role} = 'our' and ${t.effectiveTo} is null`),
    index('workspace_member_corp_idx').on(t.corpCode, t.effectiveFrom),
  ],
);

export type WorkspaceMemberRow = typeof workspaceMember.$inferSelect;

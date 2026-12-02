// 관리자 감사 기록(admin_audit_log) 쓰기 (ADR-034).
// - 호출부의 트랜잭션 안에서 실행해 변경과 함께 커밋·롤백되게 한다.
// - detail 에는 비밀값이나 개인정보를 넣지 않는다 (식별자와 이전/이후 값만).
// 주의: 워커·스크립트에서도 쓸 수 있도록 상대 경로만 사용하고 'server-only' 를 import 하지 않는다.

import type { DbOrTx } from '../../db/client';
import { adminAuditLog, type AdminAuditAction } from '../../db/schema/ops';

export interface AdminAuditEntry {
  occurredAt: Date;
  actor: string;
  action: AdminAuditAction;
  /** 대상 식별자 (예: corp_code). 없으면 null */
  target: string | null;
  detail: Record<string, unknown>;
}

/** 감사 기록 1행을 추가하고 id 를 돌려준다 */
export async function recordAdminAudit(db: DbOrTx, entry: AdminAuditEntry): Promise<number> {
  const [row] = await db
    .insert(adminAuditLog)
    .values({
      occurredAt: entry.occurredAt,
      actor: entry.actor,
      action: entry.action,
      target: entry.target,
      detail: entry.detail,
    })
    .returning({ id: adminAuditLog.id });
  return row!.id;
}

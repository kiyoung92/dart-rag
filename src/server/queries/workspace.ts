// 읽기 모델: 워크스페이스 구성 (설정 화면, 워크스페이스 변경 API 응답).

import 'server-only';
import { desc, eq, isNotNull, isNull } from 'drizzle-orm';
import type { DbOrTx } from '@/db/client';
import { corp } from '@/db/schema/master';
import { workspaceMember } from '@/db/schema/workspace';
import { PEER_LIMIT, type Member, type WorkspaceDTO } from '../contracts';
import { getServerDeps } from '../deps';

/** 이력 최대 표시 수 */
export const HISTORY_LIMIT = 100;

const memberColumns = {
  memberId: workspaceMember.id,
  corpCode: workspaceMember.corpCode,
  role: workspaceMember.role,
  effectiveFrom: workspaceMember.effectiveFrom,
  effectiveTo: workspaceMember.effectiveTo,
  backfillStatus: workspaceMember.backfillStatus,
  backfillCompletedAt: workspaceMember.backfillCompletedAt,
  corpName: corp.corpName,
  stockCode: corp.stockCode,
  corpCls: corp.corpCls,
};

type MemberRow = {
  memberId: number;
  corpCode: string;
  role: 'our' | 'peer';
  effectiveFrom: Date;
  effectiveTo: Date | null;
  backfillStatus: Member['backfillStatus'];
  backfillCompletedAt: Date | null;
  corpName: string;
  stockCode: string | null;
  corpCls: Member['corpCls'];
};

function toMember(r: MemberRow): Member {
  return {
    memberId: r.memberId,
    corpCode: r.corpCode,
    corpName: r.corpName,
    stockCode: r.stockCode,
    corpCls: r.corpCls ?? null,
    role: r.role,
    effectiveFrom: r.effectiveFrom.toISOString(),
    effectiveTo: r.effectiveTo ? r.effectiveTo.toISOString() : null,
    backfillStatus: r.backfillStatus,
    backfillCompletedAt: r.backfillCompletedAt ? r.backfillCompletedAt.toISOString() : null,
  };
}

/** 워크스페이스 현재 구성과 이력 */
export async function getWorkspace(db: DbOrTx = getServerDeps().db): Promise<WorkspaceDTO> {
  const active = (await db
    .select(memberColumns)
    .from(workspaceMember)
    .innerJoin(corp, eq(corp.corpCode, workspaceMember.corpCode))
    .where(isNull(workspaceMember.effectiveTo))
    .orderBy(workspaceMember.effectiveFrom, workspaceMember.id)) as MemberRow[];

  const history = (await db
    .select(memberColumns)
    .from(workspaceMember)
    .innerJoin(corp, eq(corp.corpCode, workspaceMember.corpCode))
    .where(isNotNull(workspaceMember.effectiveTo))
    .orderBy(desc(workspaceMember.effectiveTo), desc(workspaceMember.id))
    .limit(HISTORY_LIMIT)) as MemberRow[];

  const ourRow = active.find((m) => m.role === 'our');
  return {
    our: ourRow ? toMember(ourRow) : null,
    peers: active.filter((m) => m.role === 'peer').map(toMember),
    history: history.map(toMember),
    isConfigured: Boolean(ourRow),
    peerLimit: PEER_LIMIT,
  };
}

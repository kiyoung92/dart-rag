// 워크스페이스 구성 규칙 (AC3, AC32). 모든 변경은 서버에서 강제한다.
// - 모든 변경은 한 트랜잭션 안에서 pg_advisory_xact_lock(hashtext('workspace')) 를 잡고 수행한다
//   (동시 요청이 와도 "경쟁사 ≤10", "우리 회사 1곳" 규칙이 깨지지 않음).
// - 이력은 삭제하지 않는다. 제거/교체는 effective_to 를 채워 종료한다.
// - 구성원 추가(재추가 포함)는 같은 트랜잭션에서 backfill.company 작업을 등록한다
//   (dedupe 키 backfill:<memberId>; 재추가는 새 memberId 이므로 새 작업).
// - 규칙 위반 시 AppError(코드, 한국어 메시지)를 던지며 저장된 구성은 바뀌지 않는다 (롤백).

import { and, count, eq, isNull, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { corp } from '../../db/schema/master';
import { workspaceMember, type MemberRole } from '../../db/schema/workspace';
import { enqueueJob } from '../jobs/queues';
import { AppError, ConflictError, NotFoundError } from '../shared/errors';

/** 경쟁사 최대 수 */
export const MAX_PEERS = 10;

const WORKSPACE_LOCK = 'workspace';

export const WORKSPACE_ERROR_MESSAGES = {
  corp_not_found: '회사를 찾을 수 없습니다. 회사 마스터에 있는 회사인지 확인하세요.',
  is_current_peer:
    '현재 경쟁사로 등록된 회사입니다. 경쟁사에서 먼저 제거한 뒤 우리 회사로 지정하세요.',
  already_our_company: '이미 우리 회사로 지정된 회사입니다.',
  duplicate_peer: '이미 경쟁사로 등록된 회사입니다.',
  is_our_company: '우리 회사는 경쟁사로 추가할 수 없습니다.',
  peer_limit_reached: `경쟁사는 최대 ${MAX_PEERS}곳까지 등록할 수 있습니다.`,
  not_a_peer: '현재 경쟁사로 등록되어 있지 않은 회사입니다.',
  workspace_not_empty:
    '이미 워크스페이스가 구성되어 있습니다. 데모 구성은 빈 워크스페이스에서만 사용할 수 있습니다.',
  master_empty: '회사 마스터가 비어 있습니다. 먼저 마스터 동기화를 실행하세요.',
  conflict: '다른 요청과 충돌했습니다. 잠시 후 다시 시도하세요.',
} as const;

export interface WorkspaceActionContext {
  now: Date;
  /** 변경 주체 (예: 'admin') */
  actor: string;
}

export interface MemberChangeResult {
  memberId: number;
  /** 교체로 종료된 이전 우리 회사 구성원 */
  endedMemberId: number | null;
  backfillJobId: number | null;
}

interface ActiveMember {
  id: number;
  corpCode: string;
  role: MemberRole;
}

async function lockWorkspace(tx: Tx): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${WORKSPACE_LOCK}))`);
}

async function assertCorpExists(tx: Tx, corpCode: string): Promise<void> {
  const [row] = await tx
    .select({ corpCode: corp.corpCode })
    .from(corp)
    .where(eq(corp.corpCode, corpCode));
  if (!row) throw new NotFoundError('corp_not_found', WORKSPACE_ERROR_MESSAGES.corp_not_found);
}

async function findActiveByCorp(tx: Tx, corpCode: string): Promise<ActiveMember | null> {
  const [row] = await tx
    .select({
      id: workspaceMember.id,
      corpCode: workspaceMember.corpCode,
      role: workspaceMember.role,
    })
    .from(workspaceMember)
    .where(and(eq(workspaceMember.corpCode, corpCode), isNull(workspaceMember.effectiveTo)));
  return row ?? null;
}

async function findActiveOur(tx: Tx): Promise<ActiveMember | null> {
  const [row] = await tx
    .select({
      id: workspaceMember.id,
      corpCode: workspaceMember.corpCode,
      role: workspaceMember.role,
    })
    .from(workspaceMember)
    .where(and(eq(workspaceMember.role, 'our'), isNull(workspaceMember.effectiveTo)));
  return row ?? null;
}

async function countActivePeers(tx: Tx): Promise<number> {
  const [row] = await tx
    .select({ n: count() })
    .from(workspaceMember)
    .where(and(eq(workspaceMember.role, 'peer'), isNull(workspaceMember.effectiveTo)));
  return Number(row?.n ?? 0);
}

async function endMember(tx: Tx, memberId: number, now: Date): Promise<void> {
  await tx
    .update(workspaceMember)
    .set({ effectiveTo: now })
    .where(and(eq(workspaceMember.id, memberId), isNull(workspaceMember.effectiveTo)));
}

/** 구성원 추가 + 백필 작업 등록 (같은 트랜잭션) */
async function insertMember(
  tx: Tx,
  corpCode: string,
  role: MemberRole,
  ctx: WorkspaceActionContext,
): Promise<{ memberId: number; backfillJobId: number | null }> {
  const [row] = await tx
    .insert(workspaceMember)
    .values({
      corpCode,
      role,
      effectiveFrom: ctx.now,
      backfillStatus: 'pending',
      createdBy: ctx.actor,
      createdAt: ctx.now,
    })
    .returning({ id: workspaceMember.id });
  const memberId = row!.id;
  const job = await enqueueJob(tx, 'backfill.company', { corpCode, memberId }, { now: ctx.now });
  return { memberId, backfillJobId: job.id };
}

/** 부분 유니크 위반(동시성 안전망)을 409 로 변환 */
function mapUniqueViolation(err: unknown): never {
  const e = err as { code?: unknown; constraint?: unknown; cause?: { code?: unknown } };
  const code = e?.code ?? e?.cause?.code;
  if (code === '23505') {
    throw new ConflictError('conflict', WORKSPACE_ERROR_MESSAGES.conflict, { cause: err });
  }
  throw err;
}

async function inWorkspaceTx<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  try {
    return await db.transaction(async (tx) => {
      await lockWorkspace(tx);
      return fn(tx);
    });
  } catch (err) {
    if (err instanceof AppError) throw err;
    return mapUniqueViolation(err);
  }
}

/**
 * 우리 회사 지정/교체 (AC32). 기존 우리 회사 구성원은 같은 트랜잭션에서 종료된다.
 * 오류: 404 corp_not_found, 409 is_current_peer, 409 already_our_company
 */
export async function setOurCompany(
  db: Db,
  corpCode: string,
  ctx: WorkspaceActionContext,
): Promise<MemberChangeResult> {
  return inWorkspaceTx(db, async (tx) => {
    await assertCorpExists(tx, corpCode);
    const active = await findActiveByCorp(tx, corpCode);
    if (active?.role === 'our') {
      throw new ConflictError('already_our_company', WORKSPACE_ERROR_MESSAGES.already_our_company);
    }
    if (active?.role === 'peer') {
      throw new ConflictError('is_current_peer', WORKSPACE_ERROR_MESSAGES.is_current_peer);
    }
    const previous = await findActiveOur(tx);
    if (previous) await endMember(tx, previous.id, ctx.now);
    const { memberId, backfillJobId } = await insertMember(tx, corpCode, 'our', ctx);
    return { memberId, endedMemberId: previous?.id ?? null, backfillJobId };
  });
}

/**
 * 경쟁사 추가.
 * 오류: 404 corp_not_found, 409 duplicate_peer, 409 is_our_company, 409 peer_limit_reached
 */
export async function addPeer(
  db: Db,
  corpCode: string,
  ctx: WorkspaceActionContext,
): Promise<MemberChangeResult> {
  return inWorkspaceTx(db, async (tx) => {
    await assertCorpExists(tx, corpCode);
    const active = await findActiveByCorp(tx, corpCode);
    if (active?.role === 'peer') {
      throw new ConflictError('duplicate_peer', WORKSPACE_ERROR_MESSAGES.duplicate_peer);
    }
    if (active?.role === 'our') {
      throw new ConflictError('is_our_company', WORKSPACE_ERROR_MESSAGES.is_our_company);
    }
    if ((await countActivePeers(tx)) >= MAX_PEERS) {
      throw new ConflictError('peer_limit_reached', WORKSPACE_ERROR_MESSAGES.peer_limit_reached);
    }
    const { memberId, backfillJobId } = await insertMember(tx, corpCode, 'peer', ctx);
    return { memberId, endedMemberId: null, backfillJobId };
  });
}

/**
 * 경쟁사 제거 (이력 보존: effective_to 설정).
 * 오류: 404 not_a_peer
 */
export async function removePeer(
  db: Db,
  corpCode: string,
  ctx: WorkspaceActionContext,
): Promise<{ endedMemberId: number }> {
  return inWorkspaceTx(db, async (tx) => {
    const active = await findActiveByCorp(tx, corpCode);
    if (!active || active.role !== 'peer') {
      throw new NotFoundError('not_a_peer', WORKSPACE_ERROR_MESSAGES.not_a_peer);
    }
    await endMember(tx, active.id, ctx.now);
    return { endedMemberId: active.id };
  });
}

/** 구성원이 아직 활성인지 (백필 핸들러용) */
export async function isMemberActive(db: Db | Tx, memberId: number): Promise<boolean> {
  const [row] = await db
    .select({ id: workspaceMember.id })
    .from(workspaceMember)
    .where(and(eq(workspaceMember.id, memberId), isNull(workspaceMember.effectiveTo)));
  return Boolean(row);
}

// 데모 시드(demo-seed.ts)가 같은 트랜잭션 규칙을 재사용하도록 내부 헬퍼를 노출한다
export const workspaceTxHelpers = {
  inWorkspaceTx,
  insertMember,
};

/** 412 Precondition Failed (마스터 비어 있음) */
export class PreconditionFailedError extends AppError {
  constructor(code: string, message: string) {
    super(code, message, { status: 412 });
  }
}

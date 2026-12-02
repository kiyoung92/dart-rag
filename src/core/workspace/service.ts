// 워크스페이스 구성 규칙 = 관심 회사 단일 목록 (AC3, ADR-033). 모든 변경은 서버에서 강제한다.
// - 모든 변경은 한 트랜잭션 안에서 pg_advisory_xact_lock(hashtext('workspace')) 를 잡고 수행한다
//   (동시 요청이 와도 "활성 관심 회사 ≤11" 규칙이 깨지지 않음).
// - 최대 수는 추가할 때만 검사한다. 기존 행을 자동으로 줄이거나 종료하지 않는다.
// - 이력은 삭제하지 않는다. 제외는 effective_to 를 채워 종료한다.
// - 구성원 추가(재추가 포함)는 같은 트랜잭션에서 backfill.company 작업을 등록한다
//   (dedupe 키 backfill:<memberId>; 재추가는 새 memberId 이므로 새 작업, 대량보유 알림 설정도 기본값으로 시작).
// - 대량보유 알림 설정이 실제로 바뀌면 같은 트랜잭션에서 admin_audit_log 에 1행을 남긴다
//   (같은 값 재요청·404·롤백은 기록 없음, ADR-034).
// - 규칙 위반 시 AppError(코드, 한국어 메시지)를 던지며 저장된 구성은 바뀌지 않는다 (롤백).

import { and, count, eq, isNull, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { corp } from '../../db/schema/master';
import { workspaceMember } from '../../db/schema/workspace';
import { recordAdminAudit } from '../audit/admin-audit';
import { enqueueJob } from '../jobs/queues';
import { AppError, ConflictError, NotFoundError } from '../shared/errors';

/** 활성 관심 회사 최대 수 (src/server/contracts.ts 의 WATCHLIST_LIMIT 와 같아야 한다) */
export const MAX_WATCHED_COMPANIES = 11;
/** 새로 추가한 관심 회사의 5% 대량보유 알림 기본값 (꺼짐) */
export const DEFAULT_LARGE_HOLDING_ALERT = false;

const WORKSPACE_LOCK = 'workspace';

export const WORKSPACE_ERROR_MESSAGES = {
  corp_not_found: '회사를 찾을 수 없습니다. 회사 마스터에 있는 회사인지 확인하세요.',
  already_watched: '이미 관심 회사로 등록된 회사입니다.',
  watchlist_limit_reached: `관심 회사는 최대 ${MAX_WATCHED_COMPANIES}곳까지 등록할 수 있습니다.`,
  not_watched: '현재 관심 회사로 등록되어 있지 않은 회사입니다.',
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
  backfillJobId: number | null;
}

interface ActiveMember {
  id: number;
  corpCode: string;
  largeHoldingAlert: boolean;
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
      largeHoldingAlert: workspaceMember.largeHoldingAlert,
    })
    .from(workspaceMember)
    .where(and(eq(workspaceMember.corpCode, corpCode), isNull(workspaceMember.effectiveTo)));
  return row ?? null;
}

async function countActiveMembers(tx: Tx): Promise<number> {
  const [row] = await tx
    .select({ n: count() })
    .from(workspaceMember)
    .where(isNull(workspaceMember.effectiveTo));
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
  ctx: WorkspaceActionContext,
  opts: { largeHoldingAlert?: boolean } = {},
): Promise<{ memberId: number; backfillJobId: number | null }> {
  const [row] = await tx
    .insert(workspaceMember)
    .values({
      corpCode,
      largeHoldingAlert: opts.largeHoldingAlert ?? DEFAULT_LARGE_HOLDING_ALERT,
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
 * 관심 회사 추가. 검사 순서: 회사 존재 → 이미 등록됨 → 최대 수.
 * 오류: 404 corp_not_found, 409 already_watched, 409 watchlist_limit_reached
 */
export async function addCompany(
  db: Db,
  corpCode: string,
  ctx: WorkspaceActionContext,
): Promise<MemberChangeResult> {
  return inWorkspaceTx(db, async (tx) => {
    await assertCorpExists(tx, corpCode);
    if (await findActiveByCorp(tx, corpCode)) {
      throw new ConflictError('already_watched', WORKSPACE_ERROR_MESSAGES.already_watched);
    }
    if ((await countActiveMembers(tx)) >= MAX_WATCHED_COMPANIES) {
      throw new ConflictError(
        'watchlist_limit_reached',
        WORKSPACE_ERROR_MESSAGES.watchlist_limit_reached,
      );
    }
    return insertMember(tx, corpCode, ctx);
  });
}

/**
 * 관심 회사 제외 (이력 보존: effective_to 설정).
 * 오류: 404 not_watched
 */
export async function removeCompany(
  db: Db,
  corpCode: string,
  ctx: WorkspaceActionContext,
): Promise<{ endedMemberId: number }> {
  return inWorkspaceTx(db, async (tx) => {
    const active = await findActiveByCorp(tx, corpCode);
    if (!active) throw new NotFoundError('not_watched', WORKSPACE_ERROR_MESSAGES.not_watched);
    await endMember(tx, active.id, ctx.now);
    return { endedMemberId: active.id };
  });
}

/**
 * 활성 관심 회사의 5% 대량보유 알림 켜기/끄기. 같은 값이면 쓰지 않는다 (멱등).
 * 변경은 이후 처리되는 공시부터 적용되며 이미 만들어진 알림은 바꾸지 않는다.
 * 오류: 404 not_watched
 */
export async function setLargeHoldingAlert(
  db: Db,
  corpCode: string,
  enabled: boolean,
  ctx: WorkspaceActionContext,
): Promise<{ memberId: number; changed: boolean }> {
  return inWorkspaceTx(db, async (tx) => {
    const active = await findActiveByCorp(tx, corpCode);
    if (!active) throw new NotFoundError('not_watched', WORKSPACE_ERROR_MESSAGES.not_watched);
    if (active.largeHoldingAlert === enabled) return { memberId: active.id, changed: false };
    await tx
      .update(workspaceMember)
      .set({ largeHoldingAlert: enabled })
      .where(eq(workspaceMember.id, active.id));
    // 워크스페이스 잠금 안에서 기록하므로 from 은 정확하고, 실패하면 갱신과 함께 롤백된다
    await recordAdminAudit(tx, {
      occurredAt: ctx.now,
      actor: ctx.actor,
      action: 'workspace.large_holding_alert_set',
      target: corpCode,
      detail: { memberId: active.id, from: active.largeHoldingAlert, to: enabled },
    });
    return { memberId: active.id, changed: true };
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

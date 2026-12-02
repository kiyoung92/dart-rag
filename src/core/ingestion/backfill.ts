// 구성원 추가/재추가 시 과거 공시 백필 (backfill.company 작업 본체, purpose 'backfill', AC4/AC5).
// - 기간: 오늘(KST) − BACKFILL_DAYS ~ 오늘. 저장 시 is_backfill=true, 알림은 절대 만들지 않는다.
// - 이미 저장된 rcept_no 는 건드리지 않는다 → 재추가된 관심 회사도 재알림 없음 (AC5)
// - 구성원이 더 이상 활성이 아니거나 이미 done 이면 아무것도 하지 않는다 (no-op)
// - 상태 전이: pending|paused_cap|running → running → done
//   · 소프트 상한 도달: paused_cap (받은 항목은 저장). 스케줄러가 상한이 풀리면(다음 KST 날) 다시 등록한다
//   · halt: 상태를 running 으로 둔다 (되돌리지 않음). halt 해제 후 스케줄러가 다시 등록한다
//   · 그 외 실패: running 유지, 작업 재시도(큐 백오프)에 맡긴다
// - 이 회사는 백필이 done 이 될 때까지 정기 폴링 대상이 아니다

import { and, eq, inArray, isNull } from 'drizzle-orm';
import { workspaceMember } from '../../db/schema/workspace';
import type { StopReason } from './errors';
import { ingestCompany, type IngestDeps } from './ingest-company';
import { haltRunStatus } from './poll';
import { finishPollRun, startPollRun } from './run-state';

export interface BackfillConfig {
  backfillDays: number;
  pageCount: number;
}

export type BackfillOutcome =
  | 'done'
  | 'paused_cap'
  | 'halted'
  | 'failed'
  | 'skipped_inactive'
  | 'skipped_done'
  | 'skipped_mismatch';

export interface BackfillResult {
  outcome: BackfillOutcome;
  pollRunId: number | null;
  itemsNew: number;
  stopReason: StopReason | null;
  /** outcome='failed' 일 때 원래 오류 */
  error: unknown;
}

const skipped = (outcome: BackfillOutcome): BackfillResult => ({
  outcome,
  pollRunId: null,
  itemsNew: 0,
  stopReason: null,
  error: null,
});

export async function runBackfill(
  deps: IngestDeps,
  config: BackfillConfig,
  input: { corpCode: string; memberId: number },
): Promise<BackfillResult> {
  const { db, clock, logger } = deps;
  const log = logger.child({ memberId: input.memberId, corpCode: input.corpCode });

  const [member] = await db
    .select({
      id: workspaceMember.id,
      corpCode: workspaceMember.corpCode,
      effectiveTo: workspaceMember.effectiveTo,
      backfillStatus: workspaceMember.backfillStatus,
    })
    .from(workspaceMember)
    .where(eq(workspaceMember.id, input.memberId));
  if (!member || member.effectiveTo !== null) {
    log.info('backfill.skipped', { reason: 'inactive' });
    return skipped('skipped_inactive');
  }
  if (member.corpCode !== input.corpCode) {
    log.warn('backfill.skipped', { reason: 'corp_mismatch' });
    return skipped('skipped_mismatch');
  }
  if (member.backfillStatus === 'done') {
    log.info('backfill.skipped', { reason: 'already_done' });
    return skipped('skipped_done');
  }

  // running 으로 전이 (활성이고 아직 done 이 아닐 때만)
  const claimed = await db
    .update(workspaceMember)
    .set({ backfillStatus: 'running' })
    .where(
      and(
        eq(workspaceMember.id, input.memberId),
        isNull(workspaceMember.effectiveTo),
        inArray(workspaceMember.backfillStatus, ['pending', 'paused_cap', 'running']),
      ),
    )
    .returning({ id: workspaceMember.id });
  if (claimed.length === 0) {
    log.info('backfill.skipped', { reason: 'state_changed' });
    return skipped('skipped_inactive');
  }

  const pollRunId = await startPollRun(db, { kind: 'backfill', slotStart: null, now: clock.now() });
  let res;
  try {
    res = await ingestCompany(deps, {
      corpCode: input.corpCode,
      pollRunId,
      days: config.backfillDays,
      pageCount: config.pageCount,
      purpose: 'backfill',
      isBackfill: true,
    });
  } catch (err) {
    await finishPollRun(db, pollRunId, 'failed', clock.now());
    throw err;
  }

  const now = clock.now();
  if (res.status === 'success') {
    await db
      .update(workspaceMember)
      .set({ backfillStatus: 'done', backfillCompletedAt: now })
      .where(
        and(eq(workspaceMember.id, input.memberId), eq(workspaceMember.backfillStatus, 'running')),
      );
    await finishPollRun(db, pollRunId, 'success', now);
    log.info('backfill.done', { itemsNew: res.itemsNew });
    return { outcome: 'done', pollRunId, itemsNew: res.itemsNew, stopReason: null, error: null };
  }

  if (res.stopReason === 'soft_cap') {
    await db
      .update(workspaceMember)
      .set({ backfillStatus: 'paused_cap' })
      .where(
        and(eq(workspaceMember.id, input.memberId), eq(workspaceMember.backfillStatus, 'running')),
      );
    await finishPollRun(db, pollRunId, 'partial', now);
    log.warn('backfill.paused_cap', { itemsNew: res.itemsNew });
    return {
      outcome: 'paused_cap',
      pollRunId,
      itemsNew: res.itemsNew,
      stopReason: 'soft_cap',
      error: null,
    };
  }

  if (res.stopReason) {
    await finishPollRun(db, pollRunId, haltRunStatus(res.stopReason), now);
    log.warn('backfill.halted', { reason: res.stopReason, itemsNew: res.itemsNew });
    return {
      outcome: 'halted',
      pollRunId,
      itemsNew: res.itemsNew,
      stopReason: res.stopReason,
      error: res.error,
    };
  }

  await finishPollRun(db, pollRunId, 'failed', now);
  log.warn('backfill.failed', { errorClass: res.errorClass, itemsNew: res.itemsNew });
  return {
    outcome: 'failed',
    pollRunId,
    itemsNew: res.itemsNew,
    stopReason: null,
    error: res.error,
  };
}

// 구성원 추가/재추가 시 과거 공시 백필 (backfill.company 작업 본체, purpose 'backfill', AC4/AC5).
// - 기간: 오늘(KST) − BACKFILL_DAYS ~ 오늘. 저장 시 is_backfill=true, 알림은 절대 만들지 않는다.
// - 따라잡기(catch-up, ADR-034): 같은 회사의 이전 구성원(종료됨)이 백필을 done 으로 마친 뒤
//   (backfill_completed_at ≤ company_poll_state.last_success_at) 목록 조회가 성공한 적이 있으면,
//   기간을 KST(last_success_at) − catchUpOverlapDays ~ 오늘로 줄인다 (BACKFILL_DAYS 를 넘지 않음).
//   그보다 오래된 구간은 이전 백필과 폴링이 이미 가져왔다. 판단은 실행 시점에 하므로
//   이미 등록된 작업과 스케줄러 재등록도 같은 규칙을 따른다.
// - 이미 저장된 rcept_no 는 건드리지 않는다 → 재추가된 관심 회사도 재알림 없음 (AC5)
// - 구성원이 더 이상 활성이 아니거나 이미 done 이면 아무것도 하지 않는다 (no-op)
// - 상태 전이: pending|paused_cap|running → running → done
//   · 소프트 상한 도달: paused_cap (받은 항목은 저장). 스케줄러가 상한이 풀리면(다음 KST 날) 다시 등록한다
//   · halt: 상태를 running 으로 둔다 (되돌리지 않음). halt 해제 후 스케줄러가 다시 등록한다
//   · 그 외 실패: running 유지, 작업 재시도(큐 백오프)에 맡긴다
// - 이 회사는 백필이 done 이 될 때까지 정기 폴링 대상이 아니다

import { and, eq, inArray, isNotNull, isNull, lte, ne } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client';
import { companyPollState } from '../../db/schema/filings';
import { workspaceMember } from '../../db/schema/workspace';
import { kstDaysBetween, toKstDate } from '../shared/kst';
import type { StopReason } from './errors';
import { ingestCompany, type IngestDeps } from './ingest-company';
import { haltRunStatus } from './poll';
import { finishPollRun, startPollRun } from './run-state';

export interface BackfillConfig {
  backfillDays: number;
  pageCount: number;
  /** 따라잡기 기간의 겹침 일수 (정기 폴링과 같은 POLL_LOOKBACK_DAYS) */
  catchUpOverlapDays: number;
}

/** 백필 조회 기간 결정 결과 */
export interface BackfillWindow {
  days: number;
  mode: 'full' | 'catch_up';
  /** 따라잡기 판단에 쓴 마지막 목록 조회 성공 시각 (없으면 null) */
  lastSuccessAt: Date | null;
}

/**
 * 백필 조회 일수를 정한다.
 * 이전 구성원의 백필이 done 이고 그 뒤로 목록 조회가 성공한 적이 있으면 따라잡기 기간,
 * 아니면 BACKFILL_DAYS 전체.
 */
export async function resolveBackfillWindow(
  db: DbOrTx,
  config: BackfillConfig,
  input: { corpCode: string; memberId: number; now: Date },
): Promise<BackfillWindow> {
  const full: BackfillWindow = { days: config.backfillDays, mode: 'full', lastSuccessAt: null };

  const [state] = await db
    .select({ lastSuccessAt: companyPollState.lastSuccessAt })
    .from(companyPollState)
    .where(eq(companyPollState.corpCode, input.corpCode));
  const lastSuccessAt = state?.lastSuccessAt ?? null;
  if (lastSuccessAt === null) return full;

  // 마지막 성공 이전에 백필을 끝낸 종료된 이전 구성원이 있어야 한다
  const [prior] = await db
    .select({ id: workspaceMember.id })
    .from(workspaceMember)
    .where(
      and(
        eq(workspaceMember.corpCode, input.corpCode),
        ne(workspaceMember.id, input.memberId),
        isNotNull(workspaceMember.effectiveTo),
        eq(workspaceMember.backfillStatus, 'done'),
        lte(workspaceMember.backfillCompletedAt, lastSuccessAt),
      ),
    )
    .limit(1);
  if (!prior) return { ...full, lastSuccessAt };

  const gap = Math.max(0, kstDaysBetween(toKstDate(lastSuccessAt), toKstDate(input.now)));
  const catchUpDays = gap + config.catchUpOverlapDays;
  if (catchUpDays >= config.backfillDays) return { ...full, lastSuccessAt };
  return { days: catchUpDays, mode: 'catch_up', lastSuccessAt };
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

  const window = await resolveBackfillWindow(db, config, {
    corpCode: input.corpCode,
    memberId: input.memberId,
    now: clock.now(),
  });
  if (window.mode === 'catch_up') {
    log.info('backfill.catch_up', { days: window.days, lastSuccessAt: window.lastSuccessAt });
  } else {
    log.info('backfill.full', { days: window.days });
  }

  const pollRunId = await startPollRun(db, { kind: 'backfill', slotStart: null, now: clock.now() });
  let res;
  try {
    res = await ingestCompany(deps, {
      corpCode: input.corpCode,
      pollRunId,
      days: window.days,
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

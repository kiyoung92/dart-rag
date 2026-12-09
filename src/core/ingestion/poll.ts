// 정기/수동 폴링 1회 (poll.run 작업 본체, purpose 'poll').
// - 대상: 활성 구성원 중 백필이 끝난(backfill_status='done') 회사. 우리 회사 먼저, 순차 처리.
//   (백필 전 회사를 폴링하면 과거 공시가 알림으로 나갈 수 있으므로 제외 — 계획 §5)
// - 기간: 오늘(KST) − POLL_LOOKBACK_DAYS ~ 오늘, page_count = LIST_PAGE_COUNT, 전체 페이지 (AC6)
// - 회사별 실패(재시도 후에도 네트워크/5xx/900, 요청 오류)는 그 회사만 실패로 기록하고 다음 회사를 계속한다 (AC17)
// - halt(020/800/키 오류) 또는 가드 거부면 즉시 중단하고 실행 상태를 halted/maintenance 로 남긴다 (AC14–16)
// - 정기 폴링은 같은 슬롯에 이미 실행 기록이 있으면 건너뛴다 (작업 재실행 시 중복 방지)

import { and, asc, eq, gte, isNull } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { pollRun, type PollRunStatus } from '../../db/schema/filings';
import { workspaceMember } from '../../db/schema/workspace';
import type { StopReason } from './errors';
import { ingestCompany, type IngestDeps } from './ingest-company';
import { finishPollRun, startPollRun } from './run-state';

export interface PollConfig {
  lookbackDays: number;
  pageCount: number;
}

export interface RunPollInput {
  kind: 'scheduled' | 'manual';
  slotStart?: Date | null;
}

export interface RunPollResult {
  status: Exclude<PollRunStatus, 'running'> | 'skipped';
  pollRunId: number | null;
  companies: number;
  succeeded: number;
  failed: number;
  itemsNew: number;
  alerts: number;
  stopReason: StopReason | null;
}

/** 폴링 대상 회사 (활성 + 백필 완료), 우리 회사 먼저 */
export async function listPollTargets(
  db: Db,
): Promise<Array<{ corpCode: string; role: 'our' | 'peer' }>> {
  const rows = await db
    .select({ corpCode: workspaceMember.corpCode, role: workspaceMember.role })
    .from(workspaceMember)
    .where(and(isNull(workspaceMember.effectiveTo), eq(workspaceMember.backfillStatus, 'done')))
    .orderBy(
      asc(workspaceMember.role),
      asc(workspaceMember.effectiveFrom),
      asc(workspaceMember.id),
    );
  // role 정렬: 'our' < 'peer' (사전순)
  return rows;
}

/** halt 사유 → poll_run.status */
export function haltRunStatus(reason: StopReason): Exclude<PollRunStatus, 'running'> {
  if (reason === 'maintenance') return 'maintenance';
  if (reason === 'aborted') return 'failed';
  return 'halted';
}

export async function runPoll(
  deps: IngestDeps,
  config: PollConfig,
  input: RunPollInput,
): Promise<RunPollResult> {
  const { db, clock, logger } = deps;
  const slotStart = input.slotStart ?? null;

  if (input.kind === 'scheduled' && slotStart) {
    const [existing] = await db
      .select({ id: pollRun.id })
      .from(pollRun)
      // 슬롯 실행은 슬롯 시작 이후에 시작하므로 started_at 조건으로 poll_run_started_idx 를 탄다
      .where(
        and(
          gte(pollRun.startedAt, slotStart),
          eq(pollRun.kind, 'scheduled'),
          eq(pollRun.slotStart, slotStart),
        ),
      )
      .limit(1);
    if (existing) {
      logger.info('poll.slot_already_run', { slotStart, pollRunId: existing.id });
      return {
        status: 'skipped',
        pollRunId: existing.id,
        companies: 0,
        succeeded: 0,
        failed: 0,
        itemsNew: 0,
        alerts: 0,
        stopReason: null,
      };
    }
  }

  const targets = await listPollTargets(db);
  const pollRunId = await startPollRun(db, { kind: input.kind, slotStart, now: clock.now() });
  const result: RunPollResult = {
    status: 'success',
    pollRunId,
    companies: targets.length,
    succeeded: 0,
    failed: 0,
    itemsNew: 0,
    alerts: 0,
    stopReason: null,
  };

  try {
    for (const target of targets) {
      if (deps.signal?.aborted) {
        result.stopReason = 'aborted';
        break;
      }
      const res = await ingestCompany(deps, {
        corpCode: target.corpCode,
        pollRunId,
        days: config.lookbackDays,
        pageCount: config.pageCount,
        purpose: 'poll',
        isBackfill: false,
      });
      result.itemsNew += res.itemsNew;
      result.alerts += res.alerts;
      if (res.status === 'success') result.succeeded++;
      else result.failed++;
      if (res.stopReason) {
        result.stopReason = res.stopReason;
        break;
      }
    }
  } catch (err) {
    // DB 오류 등 예상하지 못한 실패: 실행 기록을 failed 로 닫고 다시 던진다
    await finishPollRun(db, pollRunId, 'failed', clock.now());
    throw err;
  }

  if (result.stopReason) result.status = haltRunStatus(result.stopReason);
  else if (result.failed > 0) result.status = result.succeeded > 0 ? 'partial' : 'failed';
  else result.status = 'success';
  await finishPollRun(db, pollRunId, result.status, clock.now());
  logger[result.status === 'success' ? 'info' : 'warn']('poll.finished', {
    pollRunId,
    kind: input.kind,
    status: result.status,
    companies: result.companies,
    succeeded: result.succeeded,
    failed: result.failed,
    itemsNew: result.itemsNew,
    alerts: result.alerts,
    stopReason: result.stopReason ?? undefined,
  });
  return result;
}

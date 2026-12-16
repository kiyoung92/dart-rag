// 지분 갱신 등록 스윕 (스케줄러, halt 가 없고 DART 소프트 상한 미만일 때만 호출된다, P4-2·P4-7·P4-26).
// 활성 관심 회사(상장 여부와 무관, D1) 중 활성 ownership.refresh 작업이 없고 최근 15분 안에 실패로 끝난 작업이 없는 회사마다
// 계획(plan.ts, scheduled)에 할 일(첫 조회·재시도·주간 갱신·새 관련 공시 이벤트)이 있으면 1건씩 등록한다
// (dedupe ownership.refresh:{corp}). 관심 회사에서 뺀 회사는 대상이 아니다 (저장된 값은 그대로 둔다, P4-25).
// 보류된 수동 요청(ownership_run.pendingManual, refresh.ts 머리 주석 5)이 있는 회사는 계획과 무관하게
// 같은 requestedAt 의 수동 작업({reason:'manual', requestedAt})으로 등록한다. halt·상한 중에는 이 스윕이 불리지 않으므로
// 보류 중 호출은 0회이고, 수동 실행이 끝나면(completed·noop) 기록이 지워져 더 등록하지 않는다 (P4-2).
// enqueuePendingManualOwnershipRefreshes 는 보류된 수동 요청만 다시 등록한다 (OWNERSHIP_ENABLED=false 여도 수동 요청은 처리한다).

import type { DbOrTx } from '../../db/client';
import { OWNERSHIP_YEARS } from '../../lib/ownership';
import { enqueueJob } from '../jobs/queues';
import type { Logger } from '../shared/logger';
import {
  listOwnershipSweepCorps,
  readOwnershipStates,
  readOwnershipTriggers,
  triggerSince,
} from './persist';
import { planOwnershipItems, targetOwnershipItems, type OwnershipItemStateLike } from './plan';
import { readPendingManualOwnership } from './run-state';

export interface OwnershipSweepConfig {
  /** OWNERSHIP_REFRESH_DAYS */
  refreshDays: number;
}

/** 반환: 새로 등록한 작업 수 */
export async function enqueueDueOwnershipRefreshes(
  db: DbOrTx,
  now: Date,
  cfg: OwnershipSweepConfig,
  logger?: Logger,
): Promise<number> {
  const corps = await listOwnershipSweepCorps(db, now);
  if (corps.length === 0) return 0;
  const pending = await readPendingManualOwnership(db);
  const years = [
    ...new Set(
      targetOwnershipItems(now, OWNERSHIP_YEARS)
        .map((i) => i.bsnsYear)
        .filter((y): y is number => y !== null),
    ),
  ];
  const allStates = await readOwnershipStates(db, corps, years);
  // 회사별로 묶는다 (회사마다 전체 목록을 거르지 않게)
  const statesByCorp = new Map<string, OwnershipItemStateLike[]>();
  for (const s of allStates) {
    const key = s.corpCode.trim();
    const list = statesByCorp.get(key);
    if (list) list.push(s);
    else statesByCorp.set(key, [s]);
  }
  let enqueued = 0;
  for (const corpCode of corps) {
    const requestedAt = pending.get(corpCode);
    if (requestedAt) {
      if (await enqueuePendingManual(db, corpCode, requestedAt, now, logger)) enqueued++;
      continue;
    }
    const states = statesByCorp.get(corpCode) ?? [];
    const since = triggerSince(states);
    const triggers = since === null ? [] : await readOwnershipTriggers(db, corpCode, since);
    const due = planOwnershipItems(
      states,
      triggers,
      now,
      { years: OWNERSHIP_YEARS, refreshDays: cfg.refreshDays },
      { reason: 'scheduled' },
    );
    if (due.length === 0) continue;
    const res = await enqueueJob(
      db,
      'ownership.refresh',
      { corpCode, reason: 'scheduled' },
      { now },
    );
    if (res.deduped) continue;
    enqueued++;
    logger?.info('scheduler.ownership_enqueued', {
      jobId: res.id,
      corpCode,
      items: due.map((d) => `${d.source}${d.bsnsYear === null ? '' : `/${d.bsnsYear}`}:${d.kind}`),
    });
  }
  return enqueued;
}

/** 보류된 수동 요청 1건을 같은 requestedAt 으로 다시 등록한다. 반환: 새로 등록했는지 */
async function enqueuePendingManual(
  db: DbOrTx,
  corpCode: string,
  requestedAt: Date,
  now: Date,
  logger?: Logger,
): Promise<boolean> {
  const res = await enqueueJob(
    db,
    'ownership.refresh',
    { corpCode, reason: 'manual', requestedAt: requestedAt.toISOString() },
    { now },
  );
  if (res.deduped) return false;
  logger?.info('scheduler.ownership_manual_resumed', { jobId: res.id, corpCode });
  return true;
}

/**
 * 보류된 수동 요청만 다시 등록한다 (스윕 대상 회사 = 활성 관심 회사, 활성 작업·최근 실패 작업 없음).
 * 자동 등록이 꺼져 있을 때(OWNERSHIP_ENABLED=false) 스케줄러가 쓴다. 반환: 새로 등록한 작업 수
 */
export async function enqueuePendingManualOwnershipRefreshes(
  db: DbOrTx,
  now: Date,
  logger?: Logger,
): Promise<number> {
  const pending = await readPendingManualOwnership(db);
  if (pending.size === 0) return 0;
  const corps = await listOwnershipSweepCorps(db, now);
  let enqueued = 0;
  for (const corpCode of corps) {
    const requestedAt = pending.get(corpCode);
    if (requestedAt && (await enqueuePendingManual(db, corpCode, requestedAt, now, logger))) {
      enqueued++;
    }
  }
  return enqueued;
}

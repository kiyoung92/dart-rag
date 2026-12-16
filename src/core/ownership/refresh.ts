// 지분 갱신 (ownership.refresh 작업 본체, purpose 'ownership', P4-M1).
// 회사 1곳의 지분 항목(plan.ts)을 하나씩 조회해 저장한다.
//
// 1. 활성 관심 회사가 아니면 호출 0회로 noop (작업이 등록된 뒤 관심 회사에서 뺀 경우, P4-25)
// 2. 상태·트리거를 읽고 계획을 세운다 (자동은 할 일만, 수동은 requestedAt 이후 시도한 항목을 뺀 전부)
// 3. 항목마다: 취소 확인, 두 번째 항목부터 대기 중인 poll.run 이 있으면 양보(yielded → 핸들러 YIELD_JOB),
//    클라이언트 호출 { purpose: 'ownership', corpCode, signal }
// 4. 항목 결과
//    · 000 + 쓸 수 있는 행 → 저장 (persist.ts, 정정 최신본 규칙 포함)
//    · 013 또는 000 + 빈 목록 → no_data. 기존 ok 는 덮지 않는다 (P4-3)
//    · 행이 OWNERSHIP_MAX_ROWS 초과 → 항목 실패 too_many_rows
//    · 행은 왔지만 모두 버림 → 항목 실패 all_rows_rejected (기존 데이터 보존)
//    · 저장 중 PostgreSQL 데이터 예외(22P05·22P02·22021) → 항목 실패 unstorable_response
//    · 그 밖의 DART 오류(HTML-200, 스키마 오류, list 없는 000, 비표준 503 dart_db_error, 재시도 소진 5xx·네트워크 등)
//      → 그 항목만 실패로 기록하고 다음 항목을 계속한다 (스케줄러가 재시도 간격 후 다시 등록)
//    · halt·소프트 상한·취소 → 실행 전체를 멈추고 항목에는 아무것도 기록하지 않는다. 실행 기록은 deferred.
//      스케줄러 스윕(halt·상한 중에는 등록 안 함)이 해제 후 남은 항목만 다시 등록한다 (끝난 항목은 할 일이 아니다, P4-2)
//    · DART 오류가 아닌 예상하지 못한 오류(DB 오류 등)는 다시 던진다 (작업 실패, last_error 는 큐가 정리한다)
// 5. 실행 기록 system_state['ownership_run'] 을 completed·noop·deferred·yielded 로 남긴다
//    수동(manual) 실행이 halt·소프트 상한으로 보류(deferred, aborted 제외)되면 그 회사의 요청 시각(requestedAt, 없으면 실행 시작 시각)을
//    pendingManual 에 남긴다. 스케줄러 스윕(halt·상한 중에는 등록 안 함)이 해제 후 같은 requestedAt 으로 수동 작업을 다시 등록하므로
//    끝난 항목은 다시 요청하지 않고 남은 항목만 이어서 받는다. 수동 실행이 completed·noop 으로 끝나면 지운다 (P4-2)
// - 이전 5% 보고 목록(d001_list)은 list.json D001(최종보고서만, OWNERSHIP_LIST_BGN_DE ~ 오늘, 100건씩, 최대 10페이지)을
//   fetchAllListPages 로 받는다. 페이징 도중 실패하면 받은 항목만 저장(대체됨 표시 없음)하고 위 오류 규칙을 따른다.
//   페이지 상한을 넘으면 앞 페이지만 저장하고 ok 로 기록하되 대체됨 표시를 건너뛴다 (로그 ownership.d001_truncated)
//   받은 항목이 하나라도 있으면 저장한다 (2페이지 이후가 013 이어도 앞 페이지 항목을 버리지 않는다, P4-3).
//   마지막 응답 status 가 000 이 아니면(목록이 도중에 줄어듦) 완전한 목록이 아니므로 대체됨 표시를 건너뛴다
// - 이 작업은 alert·notification_delivery 를 만들지 않는다 (P4-20). filing 에도 쓰지 않는다
// - 로그에는 회사 코드·출처·연도·개수·오류 분류만 남긴다. 이름·응답 본문·URL·키는 남기지 않는다 (P4-21)

import type { Db } from '../../db/client';
import {
  DEFAULT_OWNERSHIP_REFRESH_DAYS,
  OWNERSHIP_LIST_BGN_DE,
  OWNERSHIP_LIST_MAX_PAGES,
  OWNERSHIP_LIST_PAGE_COUNT,
  OWNERSHIP_MAX_ROWS,
  OWNERSHIP_REPRT_CODE,
  OWNERSHIP_YEARS,
  type OwnershipStopReason,
  type OwnPeriodSource,
} from '../../lib/ownership';
import { errorInfoOf, stopReasonOf } from '../ingestion/errors';
import { fetchAllListPages, PartialListError, type FetchListResult } from '../ingestion/fetch-list';
import { hasPendingPollJob } from '../master/market-sync';
import type { OpenDartClient } from '../opendart/client';
import { DartError, type DartReprtCode, type OwnershipRowsResult } from '../opendart/types';
import type { Clock } from '../shared/clock';
import { toCompactDate, toKstDate } from '../shared/kst';
import type { Logger } from '../shared/logger';
import { dbErrorCode } from '../summaries/generate';
import {
  isActiveOwnershipCorp,
  readOwnershipStates,
  readOwnershipTriggers,
  recordOwnershipFailure,
  saveFilingMeta,
  saveMajorStockOk,
  saveOwnershipNoData,
  savePeriodOk,
  triggerSince,
  type OwnershipFailureInfo,
  type OwnershipItemRef,
} from './persist';
import { planOwnershipItems, targetOwnershipItems, type PlannedOwnershipItem } from './plan';
import {
  normalizeFilingMetaRows,
  normalizeHolderChangeRows,
  normalizeHolderRows,
  normalizeMajorStockRows,
  normalizeShareTotalRows,
  type PeriodRowsResult,
} from './rows';
import { writeOwnershipRun } from './run-state';

/** 저장할 수 없는 응답으로 보는 PostgreSQL 데이터 예외 (SQLSTATE) */
const UNSTORABLE_SQLSTATES: ReadonlySet<string> = new Set(['22P05', '22P02', '22021']);

const OWNERSHIP_REPRT: DartReprtCode = OWNERSHIP_REPRT_CODE;

export type OwnershipClient = Pick<
  OpenDartClient,
  'getMajorStock' | 'getMajorHolders' | 'getMajorHolderChanges' | 'getStockTotals' | 'listFilings'
>;

export interface OwnershipRefreshDeps {
  db: Db;
  client: OwnershipClient;
  clock: Clock;
  logger: Logger;
  signal?: AbortSignal;
  /** true 면 항목 사이에서 멈추고 양보한다. 기본: 실행 가능한 poll.run 작업이 대기 중인지 */
  shouldYield?: () => Promise<boolean>;
}

export interface OwnershipRefreshConfig {
  corpCode: string;
  /** OWNERSHIP_REFRESH_DAYS (기본 7) */
  refreshDays?: number;
  reason: 'scheduled' | 'manual';
  /** 수동 요청 시각 (페이로드 requestedAt) */
  requestedAt?: Date;
}

export type OwnershipItemOutcome = 'ok' | 'no_data' | 'failed';

export interface OwnershipItemResult {
  source: PlannedOwnershipItem['source'];
  bsnsYear: number | null;
  kind: PlannedOwnershipItem['kind'];
  outcome: OwnershipItemOutcome;
  /** 실패면 짧은 오류 분류 */
  errorClass: string | null;
}

export interface OwnershipRefreshResult {
  outcome: 'noop' | 'completed' | 'deferred' | 'yielded';
  stopReason: OwnershipStopReason | null;
  items: OwnershipItemResult[];
}

/** 항목 1개 실행 결과 (stop 이면 실행 전체를 멈춘다) */
type ItemRun =
  | { kind: 'done'; outcome: OwnershipItemOutcome; errorClass: string | null }
  | { kind: 'stop'; reason: OwnershipStopReason };

/** 작업 본체 (규칙은 파일 머리 주석) */
export async function runOwnershipRefresh(
  deps: OwnershipRefreshDeps,
  config: OwnershipRefreshConfig,
): Promise<OwnershipRefreshResult> {
  const { db, clock, logger } = deps;
  const { corpCode } = config;
  const refreshDays = config.refreshDays ?? DEFAULT_OWNERSHIP_REFRESH_DAYS;
  const shouldYield = deps.shouldYield ?? (() => hasPendingPollJob(db, clock.now()));

  // 보류 기록용 수동 요청 시각 (페이로드에 없으면 실행 시작 시각: 이 실행에서 시도한 항목은 모두 이 시각 이후다)
  const requestedAt = config.requestedAt ?? clock.now();

  /** 보류된 수동 요청 기록 규칙 (파일 머리 주석 5) */
  const pendingManualOf = (
    result: OwnershipRefreshResult,
  ): { set: string } | 'clear' | undefined => {
    if (config.reason !== 'manual') return undefined;
    if (result.outcome === 'completed' || result.outcome === 'noop') return 'clear';
    if (result.outcome === 'deferred' && result.stopReason !== 'aborted') {
      return { set: requestedAt.toISOString() };
    }
    return undefined;
  };

  const finish = async (result: OwnershipRefreshResult): Promise<OwnershipRefreshResult> => {
    await writeOwnershipRun(
      db,
      {
        corpCode,
        outcome: result.outcome,
        stopReason: result.stopReason,
        pendingManual: pendingManualOf(result),
      },
      clock.now(),
    );
    return result;
  };

  if (!(await isActiveOwnershipCorp(db, corpCode))) {
    logger.info('ownership.not_watched', { corpCode, reason: config.reason });
    return finish({ outcome: 'noop', stopReason: null, items: [] });
  }

  const now = clock.now();
  const years = targetOwnershipItems(now, OWNERSHIP_YEARS)
    .map((i) => i.bsnsYear)
    .filter((y): y is number => y !== null);
  const states = await readOwnershipStates(db, [corpCode], [...new Set(years)]);
  const since = triggerSince(states);
  const triggers = since === null ? [] : await readOwnershipTriggers(db, corpCode, since);
  const planned = planOwnershipItems(
    states,
    triggers,
    now,
    { years: OWNERSHIP_YEARS, refreshDays },
    { reason: config.reason, requestedAt: config.requestedAt },
  );
  if (planned.length === 0) {
    logger.info('ownership.nothing_due', { corpCode, reason: config.reason });
    return finish({ outcome: 'noop', stopReason: null, items: [] });
  }

  const items: OwnershipItemResult[] = [];
  let stop: OwnershipStopReason | 'yielded' | null = null;

  for (const item of planned) {
    if (deps.signal?.aborted) {
      stop = 'aborted';
      break;
    }
    if (items.length > 0 && (await shouldYield())) {
      stop = 'yielded';
      break;
    }
    const ref: OwnershipItemRef =
      item.bsnsYear === null
        ? { corpCode, source: item.source, bsnsYear: null }
        : { corpCode, source: item.source, bsnsYear: item.bsnsYear };
    const run =
      ref.bsnsYear === null
        ? ref.source === 'majorstock'
          ? await runMajorStock(deps, ref)
          : await runD001(deps, ref)
        : await runPeriod(deps, ref);
    if (run.kind === 'stop') {
      stop = run.reason;
      break;
    }
    items.push({
      source: item.source,
      bsnsYear: item.bsnsYear,
      kind: item.kind,
      outcome: run.outcome,
      errorClass: run.errorClass,
    });
  }

  const summary = {
    corpCode,
    reason: config.reason,
    planned: planned.length,
    ok: items.filter((i) => i.outcome === 'ok').length,
    noData: items.filter((i) => i.outcome === 'no_data').length,
    failed: items.filter((i) => i.outcome === 'failed').length,
  };
  if (stop === 'yielded') {
    logger.info('ownership.yielded', summary);
    return finish({ outcome: 'yielded', stopReason: null, items });
  }
  if (stop) {
    logger.warn('ownership.deferred', { ...summary, stopReason: stop });
    return finish({ outcome: 'deferred', stopReason: stop, items });
  }
  logger.info('ownership.done', summary);
  return finish({ outcome: 'completed', stopReason: null, items });
}

// ---------------------------------------------------------------------------
// 항목 실행
// ---------------------------------------------------------------------------

/** 로그용 항목 식별 (회사 코드·출처·연도만) */
function itemLog(ref: OwnershipItemRef): Record<string, unknown> {
  return {
    corpCode: ref.corpCode,
    source: ref.source,
    ...(ref.bsnsYear === null ? {} : { bsnsYear: ref.bsnsYear }),
  };
}

async function fail(
  deps: OwnershipRefreshDeps,
  ref: OwnershipItemRef,
  info: OwnershipFailureInfo,
  extra: Record<string, unknown> = {},
): Promise<ItemRun> {
  await recordOwnershipFailure(deps.db, ref, info, deps.clock.now());
  deps.logger.warn('ownership.item_failed', {
    ...itemLog(ref),
    errorClass: info.errorClass,
    dartStatus: info.dartStatus ?? undefined,
    ...extra,
  });
  return { kind: 'done', outcome: 'failed', errorClass: info.errorClass };
}

/** 호출 오류 처리: 중단 사유면 stop, DART 오류면 항목 실패, 그 밖은 다시 던진다 */
async function handleCallError(
  deps: OwnershipRefreshDeps,
  ref: OwnershipItemRef,
  err: unknown,
): Promise<ItemRun> {
  const reason = stopReasonOf(err);
  if (reason) return { kind: 'stop', reason };
  // DART 오류가 아니면(DB 오류·인자 오류 등) 항목 실패로 덮지 않고 작업 전체 오류로 올린다
  if (!(err instanceof DartError)) throw err;
  return fail(deps, ref, errorInfoOf(err));
}

/** 저장 오류 처리: 데이터 예외만 항목 실패 unstorable_response, 그 밖은 다시 던진다 */
async function handleSaveError(
  deps: OwnershipRefreshDeps,
  ref: OwnershipItemRef,
  err: unknown,
): Promise<ItemRun> {
  const code = dbErrorCode(err);
  if (code === null || !UNSTORABLE_SQLSTATES.has(code)) throw err;
  return fail(
    deps,
    ref,
    { errorClass: 'unstorable_response', dartStatus: null },
    { sqlState: code },
  );
}

async function noData(deps: OwnershipRefreshDeps, ref: OwnershipItemRef): Promise<ItemRun> {
  const res = await saveOwnershipNoData(deps.db, ref, deps.clock.now());
  if (res === 'kept_ok') deps.logger.info('ownership.no_data_kept_ok', itemLog(ref));
  else deps.logger.debug('ownership.item', { ...itemLog(ref), outcome: 'no_data' });
  return { kind: 'done', outcome: 'no_data', errorClass: null };
}

const ctxOf = (deps: OwnershipRefreshDeps, corpCode: string) => ({
  purpose: 'ownership' as const,
  corpCode,
  signal: deps.signal,
});

async function runMajorStock(
  deps: OwnershipRefreshDeps,
  ref: Extract<OwnershipItemRef, { bsnsYear: null }>,
): Promise<ItemRun> {
  let res: OwnershipRowsResult;
  try {
    res = await deps.client.getMajorStock({ corpCode: ref.corpCode }, ctxOf(deps, ref.corpCode));
  } catch (err) {
    return handleCallError(deps, ref, err);
  }
  if (res.kind === 'no_data' || res.rows.length === 0) return noData(deps, ref);
  if (res.rows.length > OWNERSHIP_MAX_ROWS) {
    return fail(
      deps,
      ref,
      { errorClass: 'too_many_rows', dartStatus: null },
      { rows: res.rows.length },
    );
  }
  const normalized = normalizeMajorStockRows(res.rows, { corpCode: ref.corpCode });
  if (normalized.rows.length === 0) {
    return fail(
      deps,
      ref,
      { errorClass: 'all_rows_rejected', dartStatus: null },
      { responseRows: res.rows.length },
    );
  }
  try {
    const saved = await saveMajorStockOk(deps.db, ref.corpCode, normalized, deps.clock.now());
    deps.logger.debug('ownership.item', {
      ...itemLog(ref),
      outcome: 'ok',
      rows: normalized.rows.length,
      rejected: normalized.rejectedCount,
      changed: saved.changed,
      superseded: saved.superseded,
      restored: saved.restored,
      markSkipped: saved.markSkipped,
    });
  } catch (err) {
    return handleSaveError(deps, ref, err);
  }
  return { kind: 'done', outcome: 'ok', errorClass: null };
}

async function runD001(
  deps: OwnershipRefreshDeps,
  ref: Extract<OwnershipItemRef, { bsnsYear: null }>,
): Promise<ItemRun> {
  const corpCode = ref.corpCode;
  let res: FetchListResult;
  try {
    res = await fetchAllListPages({
      client: deps.client,
      corpCode,
      bgnDe: OWNERSHIP_LIST_BGN_DE,
      endDe: toCompactDate(toKstDate(deps.clock.now())),
      pageCount: OWNERSHIP_LIST_PAGE_COUNT,
      pblntfDetailTy: 'D001',
      lastReprtAt: 'Y',
      purpose: 'ownership',
      signal: deps.signal,
      maxPages: OWNERSHIP_LIST_MAX_PAGES,
    });
  } catch (err) {
    if (!(err instanceof PartialListError)) return handleCallError(deps, ref, err);
    // 받은 항목만 저장한다 (멱등 upsert, 대체됨 표시·상태 기록 없음)
    const partial = normalizeFilingMetaRows(err.partial.items, { corpCode });
    if (partial.rows.length > 0) {
      try {
        await saveFilingMeta(
          deps.db,
          corpCode,
          { rows: partial.rows, complete: false, state: null },
          deps.clock.now(),
        );
      } catch (saveErr) {
        const code = dbErrorCode(saveErr);
        if (code === null || !UNSTORABLE_SQLSTATES.has(code)) throw saveErr;
      }
    }
    deps.logger.warn('ownership.d001_partial', {
      corpCode,
      pages: err.partial.pages,
      kept: partial.rows.length,
    });
    return handleCallError(deps, ref, err.cause);
  }
  // 받은 항목이 없을 때만 no_data (2페이지 이후의 013 으로 앞 페이지 항목을 버리지 않는다, P4-3)
  if (res.items.length === 0) return noData(deps, ref);
  const normalized = normalizeFilingMetaRows(res.items, { corpCode });
  if (normalized.rows.length === 0) {
    return fail(
      deps,
      ref,
      { errorClass: 'all_rows_rejected', dartStatus: null },
      { responseRows: res.items.length },
    );
  }
  const truncated = res.totalPage > OWNERSHIP_LIST_MAX_PAGES;
  if (truncated) {
    deps.logger.warn('ownership.d001_truncated', {
      corpCode,
      totalPage: res.totalPage,
      maxPages: OWNERSHIP_LIST_MAX_PAGES,
    });
  }
  // 마지막 응답이 000 이 아니면(목록이 도중에 줄어듦) 완전한 목록이라고 볼 수 없다.
  // rcept_no 가 없어 수집 단계에서 버린 항목이 있어도 완전하지 않다 (대체됨 표시 안 함)
  const complete =
    !truncated &&
    !res.reread &&
    res.status === '000' &&
    res.droppedNoRceptNo === 0 &&
    !normalized.hadUnreadableOwnRow;
  try {
    const saved = await saveFilingMeta(
      deps.db,
      corpCode,
      {
        rows: normalized.rows,
        complete,
        state: { rowCount: normalized.rows.length, rejectedCount: normalized.rejectedCount },
      },
      deps.clock.now(),
    );
    deps.logger.debug('ownership.item', {
      ...itemLog(ref),
      outcome: 'ok',
      rows: normalized.rows.length,
      rejected: normalized.rejectedCount,
      pages: res.pages,
      complete,
      changed: saved.changed,
      superseded: saved.superseded,
      restored: saved.restored,
    });
  } catch (err) {
    return handleSaveError(deps, ref, err);
  }
  return { kind: 'done', outcome: 'ok', errorClass: null };
}

function callPeriod(
  client: OwnershipClient,
  source: OwnPeriodSource,
  params: { corpCode: string; bsnsYear: number; reprtCode: DartReprtCode },
  ctx: ReturnType<typeof ctxOf>,
): Promise<OwnershipRowsResult> {
  switch (source) {
    case 'hyslr':
      return client.getMajorHolders(params, ctx);
    case 'hyslr_chg':
      return client.getMajorHolderChanges(params, ctx);
    case 'stock_tot':
      return client.getStockTotals(params, ctx);
  }
}

function normalizePeriod(
  source: OwnPeriodSource,
  rows: ReadonlyArray<Record<string, unknown>>,
  corpCode: string,
): PeriodRowsResult {
  switch (source) {
    case 'hyslr':
      return normalizeHolderRows(rows, { corpCode });
    case 'hyslr_chg':
      return normalizeHolderChangeRows(rows, { corpCode });
    case 'stock_tot':
      return normalizeShareTotalRows(rows, { corpCode });
  }
}

async function runPeriod(
  deps: OwnershipRefreshDeps,
  ref: Extract<OwnershipItemRef, { bsnsYear: number }>,
): Promise<ItemRun> {
  let res: OwnershipRowsResult;
  try {
    res = await callPeriod(
      deps.client,
      ref.source,
      { corpCode: ref.corpCode, bsnsYear: ref.bsnsYear, reprtCode: OWNERSHIP_REPRT },
      ctxOf(deps, ref.corpCode),
    );
  } catch (err) {
    return handleCallError(deps, ref, err);
  }
  if (res.kind === 'no_data' || res.rows.length === 0) return noData(deps, ref);
  if (res.rows.length > OWNERSHIP_MAX_ROWS) {
    return fail(
      deps,
      ref,
      { errorClass: 'too_many_rows', dartStatus: null },
      { rows: res.rows.length },
    );
  }
  const normalized = normalizePeriod(ref.source, res.rows, ref.corpCode);
  if (normalized.rows.length === 0) {
    return fail(
      deps,
      ref,
      { errorClass: 'all_rows_rejected', dartStatus: null },
      { responseRows: res.rows.length },
    );
  }
  try {
    const saved = await savePeriodOk(
      deps.db,
      ref.corpCode,
      ref.bsnsYear,
      normalized,
      deps.clock.now(),
    );
    deps.logger.debug('ownership.item', {
      ...itemLog(ref),
      outcome: 'ok',
      rows: normalized.rows.length,
      rejected: normalized.header.rejectedCount,
      saved,
    });
  } catch (err) {
    return handleSaveError(deps, ref, err);
  }
  return { kind: 'done', outcome: 'ok', errorClass: null };
}

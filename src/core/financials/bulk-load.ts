// 재무 주요계정 일괄 적재 (fin.bulk_load 작업 본체, purpose 'fin_bulk', P3-M1).
// 상장사 전체를 corp_code 순 100개씩 묶어 fnlttMultiAcnt.json 으로 조회하고 fin_key_account 에 저장한다.
//
// - 대상 기간과 순서는 plan.ts (재개 → 첫 적재 → 갱신 → 실패 재실행). 수동 실행(reason 'manual')은 갱신 대상과
//   실패 배치가 남은 기간을 바로 다시 실행한다. 단 수동 요청 시각(requestedAt) 이후에 완료한 기간은 다시 하지 않는다
//   (양보 후 같은 작업이 다시 실행돼도 수동 요청 1건당 갱신 1회).
// - 기간마다 fin_load_period 1행: 새 패스는 커서·집계를 비우고 시작하고, 중단된 패스는 커서 다음부터 이어서 한다.
//   배치를 끝낼 때마다 커서를 옮기므로 재개 시 끝낸 배치를 다시 호출하지 않는다 (P3-3).
// - 배치 결과:
//   · 013 → 데이터 없음 (실패가 아니다, P3-4). 000 에 일부 회사만 있어도 정상이다.
//   · HTTP 200 + 해석할 수 없는 본문(DartUnparseableResponseError, ADR-087) → 반으로 나눠 왼쪽·오른쪽 순서로 다시 요청한다.
//     FIN_BULK_MIN_SPLIT(25) 이하에서도 실패하면 더 나누지 않는다 (100 → 50 → 25, 배치당 최대 7회 호출).
//     집계(batches_ok/no_data/failed)와 실패 목록은 원래 배치 단위로 1건씩 센다 (summarizeBatch).
//   · 그 밖의 DART 오류(크기 초과, 스키마 오류, 021/100, 재시도 소진 5xx·900·네트워크) → 실패 배치로 기록하고 계속한다.
//     실패 배치는 패스를 막지 않는다. 실패 배치가 남은 기간은 대상 창의 모든 연도에서 다음 주간 갱신 때
//     (완료 후 refreshDays 경과) 패스 전체를 다시 실행해 다시 요청된다 (plan.ts).
//   · halt(020/800/키 오류)·소프트 상한·취소 → 즉시 멈추고 paused(+사유)로 기록한다. 커서는 그대로다.
//     스케줄러가 해제 후(다음 KST 날짜, halt 만료) 다시 등록하면 커서부터 이어서 한다.
// - FIN_BULK_YIELD_EVERY 배치마다 대기 중인 poll.run 이 있으면 양보한다 (paused/yielded → 핸들러가 YIELD_JOB).
// - DART 오류가 아닌 예상하지 못한 오류(DB 등)는 기간을 failed/internal_error 로 기록하고 다시 던진다.
// - 로그에는 회사명·계정명·응답 본문·URL 을 남기지 않는다 (P3-23).

import type { Db } from '../../db/client';
import type { FinBatchFailure } from '../../db/schema/financials';
import type { FinStopReason } from '../../lib/fin-bulk';
import { errorInfoOf, stopReasonOf } from '../ingestion/errors';
import { hasPendingPollJob } from '../master/market-sync';
import type { OpenDartClient } from '../opendart/client';
import {
  DartError,
  DartHaltedError,
  DartSoftCapError,
  DartUnparseableResponseError,
} from '../opendart/types';
import type { Clock } from '../shared/clock';
import type { Logger } from '../shared/logger';
import {
  completeFinPass,
  hasListedCorp,
  listListedCorpBatch,
  persistFinRows,
  readFinPeriod,
  readFinPeriods,
  recordFinBatch,
  resumeFinPass,
  startFinPass,
  stopFinPass,
} from './persist';
import {
  DEFAULT_FIN_BULK_REFRESH_DAYS,
  DEFAULT_FIN_BULK_YEARS,
  FIN_BULK_BATCH_SIZE,
  FIN_BULK_MIN_SPLIT,
  FIN_BULK_YIELD_EVERY,
  planFinPeriods,
  type FinPeriodKey,
  type PlannedFinPeriod,
} from './plan';

export interface FinBulkDeps {
  db: Db;
  client: Pick<OpenDartClient, 'getMultiAccounts'>;
  clock: Clock;
  logger: Logger;
  signal?: AbortSignal;
  /** true 면 배치 사이에서 멈추고 양보한다. 기본: 실행 가능한 poll.run 작업이 대기 중인지 */
  shouldYield?: () => Promise<boolean>;
}

export interface FinBulkConfig {
  /** FIN_BULK_YEARS (기본 5) */
  years?: number;
  /** FIN_BULK_REFRESH_DAYS (기본 7) */
  refreshDays?: number;
  /** 'manual' 이면 갱신 대상({L, L − 1})과 실패 배치가 남은 기간을 경과 일수와 무관하게 다시 실행한다 */
  reason: 'scheduled' | 'manual';
  /** 수동 요청 시각 (페이로드 requestedAt). 이 시각 이후에 완료한 기간에는 'manual' 강제 갱신을 적용하지 않는다 */
  requestedAt?: Date;
  /** 테스트용 조정값 */
  batchSize?: number;
  minSplit?: number;
  yieldEvery?: number;
}

/** 실행 결과에서 기간 1개 요약 */
export interface FinBulkPeriodResult extends PlannedFinPeriod {
  outcome: 'completed' | 'stopped';
  batchesOk: number;
  batchesNoData: number;
  batchesFailed: number;
  /** 이번 실행에서 보낸 조회 요청 수 (분할 재시도 포함, 가드 거부 제외) */
  calls: number;
  unknownAccounts: number;
  amountRejected: number;
}

export interface FinBulkResult {
  /** noop: 상장사가 없거나 할 일이 없음 */
  outcome: 'noop' | 'completed' | 'stopped';
  stopReason: FinStopReason | null;
  periods: FinBulkPeriodResult[];
}

/** 청크(배치 또는 분할된 절반) 처리 결과 */
interface ChunkOutcome {
  ok: number;
  noData: number;
  failures: FinBatchFailure[];
  calls: number;
  unknownAccounts: number;
  amountRejected: number;
  stop: FinStopReason | null;
}

const emptyOutcome = (): ChunkOutcome => ({
  ok: 0,
  noData: 0,
  failures: [],
  calls: 0,
  unknownAccounts: 0,
  amountRejected: 0,
  stop: null,
});

function mergeOutcome(a: ChunkOutcome, b: ChunkOutcome): ChunkOutcome {
  return {
    ok: a.ok + b.ok,
    noData: a.noData + b.noData,
    failures: [...a.failures, ...b.failures],
    calls: a.calls + b.calls,
    unknownAccounts: a.unknownAccounts + b.unknownAccounts,
    amountRejected: a.amountRejected + b.amountRejected,
    stop: a.stop ?? b.stop,
  };
}

/**
 * 원래 배치(최대 100개) 1개의 결과를 집계 단위 1개로 줄인다. 분할한 절반들은 따로 세지 않는다.
 * - 실패한 청크가 하나라도 있으면 실패 배치 1건: 실패한 청크들의 첫·마지막 corp_code, 실패한 회사 수 합계,
 *   첫 실패의 오류 분류를 남긴다 (성공한 절반은 이미 저장됐다).
 * - 실패가 없고 데이터가 있는 청크가 있으면 성공 1건, 모두 013 이면 데이터 없음 1건
 */
function summarizeBatch(r: ChunkOutcome): {
  ok: number;
  noData: number;
  failures: FinBatchFailure[];
} {
  const failed = r.failures;
  if (failed.length > 0) {
    const first = failed[0]!;
    const last = failed[failed.length - 1]!;
    return {
      ok: 0,
      noData: 0,
      failures: [
        {
          first: first.first,
          last: last.last,
          size: failed.reduce((n, f) => n + f.size, 0),
          errorClass: first.errorClass,
          dartStatus: first.dartStatus,
          at: last.at,
        },
      ],
    };
  }
  if (r.ok > 0) return { ok: 1, noData: 0, failures: [] };
  return { ok: 0, noData: r.noData > 0 ? 1 : 0, failures: [] };
}

/** 작업 본체 (규칙은 파일 머리 주석) */
export async function runFinBulkLoad(
  deps: FinBulkDeps,
  config: FinBulkConfig,
): Promise<FinBulkResult> {
  const { db, clock, logger } = deps;
  const years = config.years ?? DEFAULT_FIN_BULK_YEARS;
  const refreshDays = config.refreshDays ?? DEFAULT_FIN_BULK_REFRESH_DAYS;
  const batchSize = Math.min(
    FIN_BULK_BATCH_SIZE,
    Math.max(1, config.batchSize ?? FIN_BULK_BATCH_SIZE),
  );
  const minSplit = Math.max(1, config.minSplit ?? FIN_BULK_MIN_SPLIT);
  const yieldEvery = Math.max(1, config.yieldEvery ?? FIN_BULK_YIELD_EVERY);
  const shouldYield = deps.shouldYield ?? (() => hasPendingPollJob(db, clock.now()));

  if (!(await hasListedCorp(db))) {
    logger.info('fin_bulk.no_listed_corps');
    return { outcome: 'noop', stopReason: null, periods: [] };
  }

  const planned = planFinPeriods(
    await readFinPeriods(db),
    clock.now(),
    { years, refreshDays },
    { force: config.reason === 'manual', requestedAt: config.requestedAt },
  );
  if (planned.length === 0) {
    logger.info('fin_bulk.nothing_due');
    return { outcome: 'noop', stopReason: null, periods: [] };
  }

  /** 청크 1개 요청 (HTML-200 이면 분할 재시도) */
  const processChunk = async (period: FinPeriodKey, codes: string[]): Promise<ChunkOutcome> => {
    const out = emptyOutcome();
    let res;
    try {
      out.calls++;
      res = await deps.client.getMultiAccounts(
        { corpCodes: codes, bsnsYear: period.bsnsYear, reprtCode: period.reprtCode },
        { purpose: 'fin_bulk', signal: deps.signal },
      );
    } catch (err) {
      const stop = stopReasonOf(err);
      if (stop) {
        // 가드 거부(halt·소프트 상한)·호출 전 취소는 HTTP 시도가 아니다 (원장 행 없음)
        if (err instanceof DartHaltedError || err instanceof DartSoftCapError) out.calls--;
        out.stop = stop;
        return out;
      }
      // DART 오류가 아니면(DB 오류·인자 오류 등) 배치 실패로 덮지 않고 작업 전체 오류로 올린다
      if (!(err instanceof DartError)) throw err;
      if (err instanceof DartUnparseableResponseError && codes.length > minSplit) {
        const mid = Math.ceil(codes.length / 2);
        logger.warn('fin_bulk.split', {
          bsnsYear: period.bsnsYear,
          reprtCode: period.reprtCode,
          size: codes.length,
          left: mid,
          right: codes.length - mid,
        });
        const left = await processChunk(period, codes.slice(0, mid));
        if (left.stop) return mergeOutcome(out, left);
        const right = await processChunk(period, codes.slice(mid));
        return mergeOutcome(mergeOutcome(out, left), right);
      }
      const info = errorInfoOf(err);
      out.failures.push({
        first: codes[0]!,
        last: codes[codes.length - 1]!,
        size: codes.length,
        errorClass: info.errorClass,
        dartStatus: info.dartStatus,
        at: clock.now().toISOString(),
      });
      logger.warn('fin_bulk.batch_failed', {
        bsnsYear: period.bsnsYear,
        reprtCode: period.reprtCode,
        size: codes.length,
        errorClass: info.errorClass,
        dartStatus: info.dartStatus ?? undefined,
      });
      return out;
    }
    if (res.kind === 'no_data') {
      out.noData++;
      logger.debug('fin_bulk.batch', {
        bsnsYear: period.bsnsYear,
        reprtCode: period.reprtCode,
        size: codes.length,
        outcome: 'no_data',
      });
      return out;
    }
    const saved = await persistFinRows(db, {
      period,
      codes,
      rows: res.rows,
      now: clock.now(),
    });
    out.ok++;
    out.unknownAccounts += saved.unknownAccounts;
    out.amountRejected += saved.amountRejected;
    logger.debug('fin_bulk.batch', {
      bsnsYear: period.bsnsYear,
      reprtCode: period.reprtCode,
      size: codes.length,
      outcome: 'ok',
      rows: res.rows.length,
      corps: saved.presentCorps,
      inserted: saved.inserted,
      updated: saved.updated,
      deleted: saved.deleted,
      unchanged: saved.unchanged,
      invalidRows: saved.invalidRows,
      droppedRows: saved.droppedRows,
    });
    return out;
  };

  const results: FinBulkPeriodResult[] = [];
  let batchCount = 0;
  let current: PlannedFinPeriod | null = null;

  try {
    for (const period of planned) {
      current = period;
      const now = clock.now();
      const row = await readFinPeriod(db, period);
      if (!row || row.status === 'completed') await startFinPass(db, period, now);
      else await resumeFinPass(db, period, now);
      let cursor = row && row.status !== 'completed' ? row.cursorCorpCode : null;

      const summary: FinBulkPeriodResult = {
        ...period,
        outcome: 'completed',
        batchesOk: 0,
        batchesNoData: 0,
        batchesFailed: 0,
        calls: 0,
        unknownAccounts: 0,
        amountRejected: 0,
      };
      results.push(summary);

      let stop: FinStopReason | null = null;
      for (;;) {
        if (deps.signal?.aborted) {
          stop = 'aborted';
          break;
        }
        if (batchCount > 0 && batchCount % yieldEvery === 0 && (await shouldYield())) {
          stop = 'yielded';
          break;
        }
        const codes = await listListedCorpBatch(db, cursor, batchSize);
        if (codes.length === 0) break;
        batchCount++;
        const r = await processChunk(period, codes);
        summary.calls += r.calls;
        summary.unknownAccounts += r.unknownAccounts;
        summary.amountRejected += r.amountRejected;
        if (r.stop) {
          // 일부 절반만 저장됐어도 커서는 옮기지 않는다 (재개 시 배치 전체를 다시 요청, 저장은 멱등)
          stop = r.stop;
          break;
        }
        const batch = summarizeBatch(r);
        summary.batchesOk += batch.ok;
        summary.batchesNoData += batch.noData;
        summary.batchesFailed += batch.failures.length;
        cursor = codes[codes.length - 1]!;
        await recordFinBatch(db, period, { cursor, ...batch }, clock.now());
      }

      if (stop) {
        summary.outcome = 'stopped';
        const corpCount = await stopFinPass(db, period, 'paused', stop, clock.now());
        logger.warn('fin_bulk.stopped', {
          bsnsYear: period.bsnsYear,
          reprtCode: period.reprtCode,
          reason: stop,
          corpCount,
          calls: summary.calls,
          unknownAccounts: summary.unknownAccounts,
          amountRejected: summary.amountRejected,
        });
        return { outcome: 'stopped', stopReason: stop, periods: results };
      }

      const corpCount = await completeFinPass(db, period, clock.now());
      const done = await readFinPeriod(db, period);
      logger.info('fin_bulk.period_done', {
        bsnsYear: period.bsnsYear,
        reprtCode: period.reprtCode,
        kind: period.kind,
        corpCount,
        calls: summary.calls,
        batchesOk: done?.batchesOk ?? summary.batchesOk,
        batchesNoData: done?.batchesNoData ?? summary.batchesNoData,
        batchesFailed: done?.batchesFailed ?? summary.batchesFailed,
        unknownAccounts: summary.unknownAccounts,
        amountRejected: summary.amountRejected,
      });
      if (summary.unknownAccounts > 0) {
        logger.info('fin_bulk.unknown_accounts', {
          bsnsYear: period.bsnsYear,
          reprtCode: period.reprtCode,
          count: summary.unknownAccounts,
        });
      }
    }
  } catch (err) {
    // 예상하지 못한 오류 (DB 등): 기간을 failed 로 기록하고(최선 노력) 다시 던진다. 다음 일정에 커서부터 재개한다
    if (current) {
      const failedPeriod = current;
      await stopFinPass(db, failedPeriod, 'failed', 'internal_error', clock.now()).catch(
        () => undefined,
      );
      logger.error('fin_bulk.failed', {
        bsnsYear: failedPeriod.bsnsYear,
        reprtCode: failedPeriod.reprtCode,
      });
    }
    throw err;
  }

  return { outcome: 'completed', stopReason: null, periods: results };
}

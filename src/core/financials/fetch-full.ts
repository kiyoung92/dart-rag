// 전체 재무제표 조회 (fin.fetch_full 작업 본체, purpose 'fin_full', P3-M3).
// 회사 1곳의 (사업연도 × CFS/OFS) 항목을 fnlttSinglAcntAll.json 으로 하나씩 조회해 fin_full_statement·fin_raw_statement 에 저장한다.
//
// - 대상 항목과 순서는 full-plan.ts (최대 10개, 최신 연도 먼저, CFS 다음 OFS). 항목 1개 = HTTP 시도 1회
//   (클라이언트 내부의 5xx·네트워크 재시도는 원장에 각각 기록된다).
// - 항목 결과:
//   · 000 + 형식이 맞는 행 → 스냅숏(ok)과 원본 버전을 한 트랜잭션으로 저장 (full-persist.ts saveFullOk)
//   · 013 또는 000 + 빈 목록(list: []) → no_data (실패가 아니다)
//   · 000 인데 list 가 없거나 배열이 아님 → 클라이언트 스키마 오류(DartInvalidResponseError)로 항목 실패
//     invalid_response. 기존 스냅숏·원본은 그대로 둔다 (H3)
//   · 000 인데 행을 모두 버림(형식 변경 등) → 항목 실패 all_rows_rejected. 이미 받은 행·상태는 그대로 둔다
//     (응답 형식이 바뀌었을 때 저장된 재무제표를 '없음'으로 덮지 않기 위해서)
//   · 행이 FIN_FULL_MAX_ROWS 를 넘음 → 항목 실패 too_many_rows
//   · 행 밖 필드(status·message 등)의 저장 불가 문자는 saveFullOk 가 원본 저장 전에 정리한다
//     (full-persist.ts sanitizeFullBodyEnvelope). 그래서 아래 실패는 행(list) 안의 \u0000 같은 문자나
//     그 밖의 데이터 예외일 때만 생긴다
//   · 저장 중 PostgreSQL 데이터 예외(22P05·22P02·22021, 예: 행 안의 jsonb 에 넣을 수 없는 \u0000)
//     → 항목 실패 unstorable_response. 작업은 계속한다 (같은 응답을 15분마다 다시 부르지 않도록)
//   · 그 밖의 DART 오류(HTML-200 DartUnparseableResponseError, 크기 초과, 스키마 오류, 021/100, 재시도 소진 5xx·네트워크)
//     → 그 항목만 실패로 기록하고 다음 항목을 계속한다. 회사 1곳이라 나눠서 다시 요청할 수 없다.
//     스케줄러가 연속 실패 수에 따른 간격(15분 → 1시간 → 6시간 → 24시간) 후 다시 시도한다.
//   · halt(020/800/키 오류)·소프트 상한·취소 → 작업 전체를 즉시 멈춘다. 항목에는 아무것도 기록하지 않는다.
//     스케줄러 스윕(halt·소프트 상한일 때는 등록하지 않음)이 해제 후 남은 항목을 다시 등록한다.
// - 두 번째 항목부터 항목마다 대기 중인 poll.run 이 있으면 양보한다 (stopReason 'yielded' → 핸들러가 YIELD_JOB).
//   같은 작업이 다시 실행되면 계획을 다시 세운다 (수동 실행은 requestedAt 이후에 시도한 항목을 건너뛴다).
// - DART 오류가 아닌 예상하지 못한 오류(위 데이터 예외를 뺀 DB 오류 등)는 다시 던진다 (작업 실패).
// - 로그에는 회사 코드·연도·기준·개수·오류 분류만 남긴다. 회사명·계정명·응답 본문·URL·키는 남기지 않는다 (P3-23).

import type { Db } from '../../db/client';
import { FIN_FULL_MAX_ROWS } from '../../lib/fin-full';
import { errorInfoOf, stopReasonOf, type StopReason } from '../ingestion/errors';
import { hasPendingPollJob } from '../master/market-sync';
import type { OpenDartClient } from '../opendart/client';
import { DartError } from '../opendart/types';
import type { Clock } from '../shared/clock';
import type { Logger } from '../shared/logger';
import { FIN_FULL_REPRT, planFullItems, type PlannedFullItem } from './full-plan';
import { readFullStates, recordFullFailure, saveFullNoData, saveFullOk } from './full-persist';
import { normalizeFullStatementRows } from './full-rows';
import { DEFAULT_FIN_BULK_REFRESH_DAYS, DEFAULT_FIN_BULK_YEARS, targetFinPeriods } from './plan';

/**
 * 저장할 수 없는 응답으로 보는 PostgreSQL 데이터 예외 (SQLSTATE).
 * 22P05 = jsonb 로 바꿀 수 없는 유니코드(\u0000 등), 22P02 = 잘못된 텍스트 표현, 22021 = 잘못된 문자 인코딩
 */
const UNSTORABLE_SQLSTATES: ReadonlySet<string> = new Set(['22P05', '22P02', '22021']);

/** 오류 자신 또는 cause(drizzle 래핑)에서 SQLSTATE 를 꺼낸다 */
function pgErrorCode(err: unknown): string | null {
  const pick = (v: unknown): string | null => {
    if (typeof v !== 'object' || v === null) return null;
    const code = (v as { code?: unknown }).code;
    return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : null;
  };
  return pick(err) ?? pick((err as { cause?: unknown } | null)?.cause);
}

export interface FinFetchFullDeps {
  db: Db;
  client: Pick<OpenDartClient, 'getFullStatement'>;
  clock: Clock;
  logger: Logger;
  signal?: AbortSignal;
  /** true 면 항목 사이에서 멈추고 양보한다. 기본: 실행 가능한 poll.run 작업이 대기 중인지 */
  shouldYield?: () => Promise<boolean>;
}

export interface FinFetchFullConfig {
  corpCode: string;
  /** FIN_BULK_YEARS (기본 5) */
  years?: number;
  /** FIN_BULK_REFRESH_DAYS (기본 7) */
  refreshDays?: number;
  reason: 'scheduled' | 'manual';
  /** 수동 요청 시각 (페이로드 requestedAt) */
  requestedAt?: Date;
}

export type FinFetchFullStopReason = StopReason | 'yielded';

export type FinFetchFullItemOutcome = 'ok' | 'no_data' | 'failed';

export interface FinFetchFullItemResult extends PlannedFullItem {
  outcome: FinFetchFullItemOutcome;
  /** 실패면 짧은 오류 분류 */
  errorClass: string | null;
}

export interface FinFetchFullResult {
  /** noop: 할 일이 없음 */
  outcome: 'noop' | 'completed' | 'stopped';
  stopReason: FinFetchFullStopReason | null;
  items: FinFetchFullItemResult[];
}

/** 작업 본체 (규칙은 파일 머리 주석) */
export async function runFinFetchFull(
  deps: FinFetchFullDeps,
  config: FinFetchFullConfig,
): Promise<FinFetchFullResult> {
  const { db, clock, logger } = deps;
  const { corpCode } = config;
  const years = config.years ?? DEFAULT_FIN_BULK_YEARS;
  const refreshDays = config.refreshDays ?? DEFAULT_FIN_BULK_REFRESH_DAYS;
  const shouldYield = deps.shouldYield ?? (() => hasPendingPollJob(db, clock.now()));

  const now = clock.now();
  const windowYears = targetFinPeriods(now, years).map((p) => p.bsnsYear);
  const states = await readFullStates(db, [corpCode], windowYears);
  const planned = planFullItems(
    states,
    now,
    { years, refreshDays },
    { reason: config.reason, requestedAt: config.requestedAt },
  );
  if (planned.length === 0) {
    logger.info('fin_full.nothing_due', { corpCode, reason: config.reason });
    return { outcome: 'noop', stopReason: null, items: [] };
  }

  const items: FinFetchFullItemResult[] = [];
  let stop: FinFetchFullStopReason | null = null;

  for (const item of planned) {
    if (deps.signal?.aborted) {
      stop = 'aborted';
      break;
    }
    if (items.length > 0 && (await shouldYield())) {
      stop = 'yielded';
      break;
    }
    const key = { corpCode, bsnsYear: item.bsnsYear, fsDiv: item.fsDiv };

    let res;
    try {
      res = await deps.client.getFullStatement(
        { corpCode, bsnsYear: item.bsnsYear, reprtCode: FIN_FULL_REPRT, fsDiv: item.fsDiv },
        { purpose: 'fin_full', corpCode, signal: deps.signal },
      );
    } catch (err) {
      const reason = stopReasonOf(err);
      if (reason) {
        stop = reason;
        break;
      }
      // DART 오류가 아니면(DB 오류·인자 오류 등) 항목 실패로 덮지 않고 작업 전체 오류로 올린다
      if (!(err instanceof DartError)) throw err;
      const info = errorInfoOf(err);
      await recordFullFailure(db, key, info, clock.now());
      items.push({ ...item, outcome: 'failed', errorClass: info.errorClass });
      logger.warn('fin_full.item_failed', {
        corpCode,
        bsnsYear: item.bsnsYear,
        fsDiv: item.fsDiv,
        errorClass: info.errorClass,
        dartStatus: info.dartStatus ?? undefined,
      });
      continue;
    }

    if (res.kind === 'no_data') {
      await saveFullNoData(db, key, clock.now());
      items.push({ ...item, outcome: 'no_data', errorClass: null });
      logger.debug('fin_full.item', {
        corpCode,
        bsnsYear: item.bsnsYear,
        fsDiv: item.fsDiv,
        outcome: 'no_data',
      });
      continue;
    }

    if (res.rows.length > FIN_FULL_MAX_ROWS) {
      await recordFullFailure(
        db,
        key,
        { errorClass: 'too_many_rows', dartStatus: null },
        clock.now(),
      );
      items.push({ ...item, outcome: 'failed', errorClass: 'too_many_rows' });
      logger.warn('fin_full.item_failed', {
        corpCode,
        bsnsYear: item.bsnsYear,
        fsDiv: item.fsDiv,
        errorClass: 'too_many_rows',
        rows: res.rows.length,
      });
      continue;
    }

    if (res.rows.length === 0) {
      // 000 + list: [] 이면 데이터 없음으로 본다 (원본은 저장하지 않는다).
      // list 가 없거나 배열이 아닌 응답은 여기 오지 않는다 — 클라이언트가 스키마 오류로 던져 항목 실패가 된다 (H3)
      await saveFullNoData(db, key, clock.now());
      items.push({ ...item, outcome: 'no_data', errorClass: null });
      logger.info('fin_full.item_empty', {
        corpCode,
        bsnsYear: item.bsnsYear,
        fsDiv: item.fsDiv,
        responseRows: 0,
      });
      continue;
    }

    const normalized = normalizeFullStatementRows(res.rows, { corpCode });
    const rceptNo = normalized.rceptNo;
    if (normalized.rows.length === 0 || rceptNo === null) {
      // 행은 왔지만 하나도 쓸 수 없다 → 응답 형식 변경 가능성. no_data 로 덮지 않고 항목 실패로 기록해
      // 이미 받은 행을 지키고 관리자에게 오류 분류를 남긴다 (원본은 접수번호를 알 수 없어 저장하지 않는다)
      await recordFullFailure(
        db,
        key,
        { errorClass: 'all_rows_rejected', dartStatus: null },
        clock.now(),
      );
      items.push({ ...item, outcome: 'failed', errorClass: 'all_rows_rejected' });
      logger.warn('fin_full.item_failed', {
        corpCode,
        bsnsYear: item.bsnsYear,
        fsDiv: item.fsDiv,
        errorClass: 'all_rows_rejected',
        responseRows: res.rows.length,
        rejected: normalized.rejectedCount,
      });
      continue;
    }

    let saved;
    try {
      saved = await saveFullOk(db, {
        key,
        normalized: { ...normalized, rceptNo },
        body: res.body,
        now: clock.now(),
      });
    } catch (err) {
      // 이 응답 자체를 저장할 수 없는 경우(데이터 예외)만 항목 실패로 바꾼다. 연결 오류 등은 작업 오류로 올린다
      const code = pgErrorCode(err);
      if (code === null || !UNSTORABLE_SQLSTATES.has(code)) throw err;
      await recordFullFailure(
        db,
        key,
        { errorClass: 'unstorable_response', dartStatus: null },
        clock.now(),
      );
      items.push({ ...item, outcome: 'failed', errorClass: 'unstorable_response' });
      logger.warn('fin_full.item_failed', {
        corpCode,
        bsnsYear: item.bsnsYear,
        fsDiv: item.fsDiv,
        errorClass: 'unstorable_response',
        sqlState: code,
      });
      continue;
    }
    items.push({ ...item, outcome: 'ok', errorClass: null });
    logger.debug('fin_full.item', {
      corpCode,
      bsnsYear: item.bsnsYear,
      fsDiv: item.fsDiv,
      outcome: 'ok',
      rows: normalized.rows.length,
      mainRows: normalized.mainRowCount,
      nonstandard: normalized.nonstandardCount,
      rejected: normalized.rejectedCount,
      snapshot: saved.snapshot,
      raw: saved.raw,
    });
    if (normalized.mixedRceptRows > 0) {
      logger.warn('fin_full.mixed_rcept_no', {
        corpCode,
        bsnsYear: item.bsnsYear,
        fsDiv: item.fsDiv,
        count: normalized.mixedRceptRows,
      });
    }
  }

  const summary = {
    corpCode,
    reason: config.reason,
    planned: planned.length,
    ok: items.filter((i) => i.outcome === 'ok').length,
    noData: items.filter((i) => i.outcome === 'no_data').length,
    failed: items.filter((i) => i.outcome === 'failed').length,
  };
  if (stop) {
    logger.warn('fin_full.stopped', { ...summary, stopReason: stop });
    return { outcome: 'stopped', stopReason: stop, items };
  }
  logger.info('fin_full.done', summary);
  return { outcome: 'completed', stopReason: null, items };
}

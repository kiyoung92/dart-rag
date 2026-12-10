// report.discover 작업 실행 (워커 전용, dart 레인, P2-M1).
// 1) 회사가 활성 관심 회사가 아니면 OpenDART 호출 없이 종료 (report.discover.skipped)
// 2) report_discovery_state.last_attempt_at 기록
// 3) list.json: corp_code, 기간 = KST 오늘 − lookbackDays ~ 오늘, pblntf_detail_ty=A001, last_reprt_at=Y
//    (pblntf_ty 는 보내지 않는다), 원장 용도 report_discovery (소프트 상한 대상)
// 4) 오류: 소프트 상한·halt → last_error_class 만 남기고(연속 실패 수 유지) 정상 종료, 아무것도 등록하지 않음.
//    그 밖의 DART 오류·페이징 실패 → 연속 실패 +1, 정상 종료 (스케줄러 스윕이 간격을 늘려 다시 등록).
//    취소(리스 상실·종료) → 고정 메시지 오류 (연속 실패 수 유지).
//    예상하지 못한 오류(DB 오류·제약 위반 등) → last_error_class=internal_error, 연속 실패 +1(최선 노력) 후 전파
// 5) 013(데이터 없음)은 빈 목록 = 성공
// 6) 후보 선택(select.ts) → 후보마다 공시 저장(origin=report_discovery, 백필 취급 = 알림 없음, 자체 트랜잭션)
//    → registerReport 트랜잭션(원문 행 pending + 이전 현재 버전 대체 + report 행 + document.fetch 등록)
//    공시 저장과 등록 사이에 중단되면 숨은 공시 행만 남고, 다음 탐색이 두 단계를 멱등하게 다시 수행한다
// 7) 성공 기록 (last_success_at, 연속 실패 0)
// 로그에는 ID·건수만 남긴다 (report_nm·URL 없음).

import { and, eq, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { filingDocument } from '../../db/schema/documents';
import { report, reportDiscoveryState, type ReportIndexStatus } from '../../db/schema/reports';
import { documentFetchMaxAttempts } from '../documents/fetch';
import { stopReasonOf } from '../ingestion/errors';
import { fetchAllListPages, PartialListError } from '../ingestion/fetch-list';
import { listWindow } from '../ingestion/ingest-company';
import { activeMemberAt, persistFiling, toFilingRecord } from '../ingestion/persist';
import { enqueueJob, REPORT_JOB_PRIORITY } from '../jobs/queues';
import type { OpenDartClient } from '../opendart/client';
import { DartError, type DartListItem } from '../opendart/types';
import type { Clock } from '../shared/clock';
import type { Logger } from '../shared/logger';
import { selectReportCandidates } from './select';

/** 중단된 실행이 던지는 고정 메시지 (jobs.last_error 에 외부 문구가 남지 않게) */
export const REPORT_DISCOVER_ABORTED_MESSAGE = 'aborted: worker shutdown or lease lost';
/** 사업보고서 공시상세유형 */
export const REPORT_DETAIL_TYPE = 'A001';
/** DART 오류가 아닌 예상하지 못한 실패의 last_error_class */
export const INTERNAL_ERROR_CLASS = 'internal_error';
/** 탐색 1회의 list.json 최대 페이지 수 (회사 1곳의 사업보고서는 1페이지면 충분하다) */
export const REPORT_DISCOVERY_MAX_PAGES = 10;

export interface ReportDiscoveryConfig {
  /** REPORT_DISCOVERY_LOOKBACK_DAYS */
  lookbackDays: number;
  /** LIST_PAGE_COUNT */
  pageCount: number;
  /** DOCUMENT_NOT_FOUND_RETRY_MIN (document.fetch max_attempts 계산용) */
  notFoundRetryMin: readonly number[];
}

export interface ReportDiscoveryDeps {
  db: Db;
  client: Pick<OpenDartClient, 'listFilings'>;
  clock: Clock;
  logger: Logger;
  signal?: AbortSignal;
}

export type ReportDiscoveryOutcome = 'skipped' | 'success' | 'deferred' | 'failed';

export interface ReportDiscoveryResult {
  outcome: ReportDiscoveryOutcome;
  /** 실패·보류 분류 (soft_cap, halted, partial_list, DART errorClass) */
  errorClass: string | null;
  items: number;
  candidates: number;
  registered: number;
  superseded: number;
  unparsed: number;
  pages: number;
}

function abortedError(): Error {
  return new Error(REPORT_DISCOVER_ABORTED_MESSAGE);
}

/** 탐색 시도 시각 기록 (행이 없으면 만든다) */
async function markAttempt(db: Db, corpCode: string, now: Date): Promise<void> {
  await db
    .insert(reportDiscoveryState)
    .values({ corpCode, lastAttemptAt: now })
    .onConflictDoUpdate({ target: reportDiscoveryState.corpCode, set: { lastAttemptAt: now } });
}

async function markSuccess(db: Db, corpCode: string, now: Date): Promise<void> {
  await db
    .update(reportDiscoveryState)
    .set({ lastSuccessAt: now, consecutiveFailures: 0, lastErrorClass: null })
    .where(eq(reportDiscoveryState.corpCode, corpCode));
}

/** 보류(소프트 상한·halt): 분류만 남기고 연속 실패 수는 그대로 둔다 */
async function markDeferred(db: Db, corpCode: string, errorClass: string): Promise<void> {
  await db
    .update(reportDiscoveryState)
    .set({ lastErrorClass: errorClass })
    .where(eq(reportDiscoveryState.corpCode, corpCode));
}

async function markFailure(db: Db, corpCode: string, errorClass: string): Promise<void> {
  await db
    .update(reportDiscoveryState)
    .set({
      lastErrorClass: errorClass,
      consecutiveFailures: sql`${reportDiscoveryState.consecutiveFailures} + 1`,
    })
    .where(eq(reportDiscoveryState.corpCode, corpCode));
}

/** 사업연도 → 현재 버전 rcept_no */
async function readCurrentReports(db: Db, corpCode: string): Promise<Map<string, string>> {
  const rows = await db
    .select({ fiscalPeriod: report.fiscalPeriod, rceptNo: report.rceptNo })
    .from(report)
    .where(and(eq(report.corpCode, corpCode), eq(report.isCurrent, true)));
  return new Map(rows.map((r) => [r.fiscalPeriod, r.rceptNo]));
}

export interface RegisterReportInput {
  rceptNo: string;
  corpCode: string;
  fiscalPeriod: string;
  now: Date;
  /** document.fetch 작업의 max_attempts */
  documentFetchMaxAttempts: number;
}

export interface RegisterReportResult {
  /** 대체(is_current=false)한 이전 버전 수 */
  superseded: number;
  indexStatus: ReportIndexStatus;
  /** document.fetch 를 (중복 없이) 새로 등록했는지 */
  fetchEnqueued: boolean;
}

/**
 * 보고서 버전 1개 등록 (한 트랜잭션). 공시(filing) 행이 먼저 있어야 한다.
 * 잠금 순서: filing_document → report (document.fetch 와 같은 순서)
 */
export async function registerReport(
  db: Db,
  input: RegisterReportInput,
): Promise<RegisterReportResult> {
  const { rceptNo, corpCode, fiscalPeriod, now } = input;
  return db.transaction(async (tx: Tx) => {
    await tx
      .insert(filingDocument)
      .values({ rceptNo, status: 'pending', createdAt: now, updatedAt: now })
      .onConflictDoNothing({ target: filingDocument.rceptNo });
    const lock = await tx.execute(sql`
      SELECT status, error FROM filing_document WHERE rcept_no = ${rceptNo} FOR UPDATE
    `);
    const doc = lock.rows[0] as { status: string; error: string | null } | undefined;
    const docStatus = doc?.status ?? 'pending';

    // 같은 회사·사업연도의 이전 현재 버전을 먼저 내린다 (report_current_uq 충족)
    const superseded = await tx.execute(sql`
      UPDATE report SET is_current = false, superseded_at = ${now}, updated_at = ${now}
      WHERE corp_code = ${corpCode} AND fiscal_period = ${fiscalPeriod} AND is_current
        AND rcept_no <> ${rceptNo}
      RETURNING id
    `);

    let indexStatus: ReportIndexStatus = 'waiting_source';
    let errorCode: string | null = null;
    if (docStatus === 'fetched') indexStatus = 'queued';
    else if (docStatus === 'not_found' || docStatus === 'extract_failed') {
      indexStatus = 'failed';
      errorCode = doc?.error ?? 'fetch_failed';
    }
    await tx
      .insert(report)
      .values({
        rceptNo,
        corpCode,
        fiscalPeriod,
        isCurrent: true,
        indexStatus,
        errorCode,
        discoveredAt: now,
        updatedAt: now,
      })
      // 멱등 재실행에서만 일어난다
      .onConflictDoUpdate({
        target: report.rceptNo,
        set: { isCurrent: true, supersededAt: null, updatedAt: now },
      });

    let fetchEnqueued = false;
    if (docStatus === 'pending' || docStatus === 'deferred_cap') {
      const job = await enqueueJob(
        tx,
        'document.fetch',
        { rceptNo },
        { now, maxAttempts: input.documentFetchMaxAttempts, priority: REPORT_JOB_PRIORITY },
      );
      fetchEnqueued = !job.deduped;
    }
    return { superseded: superseded.rows.length, indexStatus, fetchEnqueued };
  });
}

/** 회사 1곳의 사업보고서 탐색과 색인 대상 등록 */
export async function runReportDiscovery(
  deps: ReportDiscoveryDeps,
  cfg: ReportDiscoveryConfig,
  input: { corpCode: string },
): Promise<ReportDiscoveryResult> {
  const { db, clock, logger } = deps;
  const { corpCode } = input;
  const result: ReportDiscoveryResult = {
    outcome: 'success',
    errorClass: null,
    items: 0,
    candidates: 0,
    registered: 0,
    superseded: 0,
    unparsed: 0,
    pages: 0,
  };

  const startedAt = clock.now();
  // 제외된 회사는 데이터는 남기되 새 색인을 진행하지 않는다
  if (!(await activeMemberAt(db, corpCode, startedAt))) {
    logger.info('report.discover.skipped', { corpCode, reason: 'not_active' });
    return { ...result, outcome: 'skipped' };
  }
  await markAttempt(db, corpCode, startedAt);

  try {
    return await discoverAfterAttempt(deps, cfg, corpCode, startedAt, result);
  } catch (err) {
    // 취소는 회사 문제가 아니므로 연속 실패로 세지 않는다
    if (deps.signal?.aborted || isAbortedError(err)) throw err;
    // 예상하지 못한 오류(DB 오류·제약 위반 등)도 연속 실패로 세어 스윕 간격이 늘어나게 한다.
    // 기록은 최선 노력이며, 기록 실패가 원래 오류를 가리지 않게 한다
    try {
      await markFailure(db, corpCode, INTERNAL_ERROR_CLASS);
    } catch {
      logger.warn('report.discover.mark_failure_failed', { corpCode });
    }
    logger.warn('report.discover.failed', { corpCode, errorClass: INTERNAL_ERROR_CLASS });
    throw err;
  }
}

function isAbortedError(err: unknown): boolean {
  return err instanceof Error && err.message === REPORT_DISCOVER_ABORTED_MESSAGE;
}

/** 시도 기록 이후의 탐색 본체 (list.json → 후보 선택 → 등록 → 성공 기록) */
async function discoverAfterAttempt(
  deps: ReportDiscoveryDeps,
  cfg: ReportDiscoveryConfig,
  corpCode: string,
  startedAt: Date,
  result: ReportDiscoveryResult,
): Promise<ReportDiscoveryResult> {
  const { db, clock, logger } = deps;
  const { bgnDe, endDe } = listWindow(startedAt, cfg.lookbackDays);
  let items: DartListItem[];
  try {
    const res = await fetchAllListPages({
      client: deps.client,
      corpCode,
      bgnDe,
      endDe,
      pageCount: cfg.pageCount,
      pblntfDetailTy: REPORT_DETAIL_TYPE,
      lastReprtAt: 'Y',
      purpose: 'report_discovery',
      signal: deps.signal,
      maxPages: REPORT_DISCOVERY_MAX_PAGES,
    });
    items = res.items;
    result.pages = res.pages;
  } catch (err) {
    const cause = err instanceof PartialListError ? err.cause : err;
    if (err instanceof PartialListError) result.pages = err.partial.pages;
    const stop = stopReasonOf(cause);
    if (stop === 'aborted' || deps.signal?.aborted) throw abortedError();
    if (stop !== null) {
      // 소프트 상한·halt: 회사 문제가 아니므로 연속 실패로 세지 않는다. 해제 후 스윕이 다시 등록한다
      const errorClass = stop === 'soft_cap' ? 'soft_cap' : 'halted';
      await markDeferred(db, corpCode, errorClass);
      logger.info('report.discover.deferred', { corpCode, reason: errorClass });
      return { ...result, outcome: 'deferred', errorClass };
    }
    // DART 오류가 아닌 실패(DB 오류 등)는 전파한다 (바깥에서 internal_error 로 연속 실패 +1)
    if (!(cause instanceof DartError)) throw cause;
    // 페이징 도중 실패면 partial_list, 첫 페이지부터 실패면 DART 오류 분류
    const errorClass =
      err instanceof PartialListError && err.partial.pages > 0 ? 'partial_list' : cause.errorClass;
    await markFailure(db, corpCode, errorClass);
    logger.warn('report.discover.failed', { corpCode, errorClass, pages: result.pages });
    return { ...result, outcome: 'failed', errorClass };
  }
  if (deps.signal?.aborted) throw abortedError();

  result.items = items.length;
  const current = await readCurrentReports(db, corpCode);
  const selection = selectReportCandidates(items, corpCode, current);
  result.candidates = selection.candidates.length;
  result.unparsed = selection.unparsed;

  const maxAttempts = documentFetchMaxAttempts(cfg.notFoundRetryMin);
  for (const cand of selection.candidates) {
    if (deps.signal?.aborted) throw abortedError();
    const record = toFilingRecord(cand.item);
    if (!record) {
      result.unparsed++;
      continue;
    }
    const now = clock.now();
    // 숨은 공시로 저장 (백필 취급 = 알림 없음). 이미 있으면 그대로 둔다
    await persistFiling(db, record, {
      now,
      pollRunId: null,
      isBackfill: true,
      origin: 'report_discovery',
    });
    const reg = await registerReport(db, {
      rceptNo: cand.rceptNo,
      corpCode,
      fiscalPeriod: cand.fiscalPeriod,
      now,
      documentFetchMaxAttempts: maxAttempts,
    });
    result.registered++;
    result.superseded += reg.superseded;
  }

  await markSuccess(db, corpCode, clock.now());
  logger.info('report.discover.done', {
    corpCode,
    items: result.items,
    candidates: result.candidates,
    registered: result.registered,
    superseded: result.superseded,
    unparsed: result.unparsed,
    pages: result.pages,
  });
  return result;
}

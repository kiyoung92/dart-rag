// document.fetch 작업 실행 (워커 전용, dart 레인, ADR-042 후보).
// 1) filing_document / filing_summary / filing.rcept_dt 를 읽는다.
//    - 문서 행 없음 → 기록만 하고 종료 (스케줄러 정리가 맡는다)
//    - not_found / extract_failed → 기다리던 요약을 no_source 로 맞추고 종료 (복구)
//    - fetched → 요약이 queued 면 summary.generate 를 (중복 없이) 다시 등록하고 종료 (복구)
// 2) OpenDART document.xml 다운로드 (응답 상한 = DOCUMENT_MAX_ZIP_MB, 넘으면 풀지 않고 extract_failed/too_large)
// 3) 오류 처리 (요약 갱신은 모두 status IN ('queued','waiting_source') 조건부, 문서 갱신은 updated_at = now):
//    - 소프트 상한 → deferred_cap / 요약 waiting_source, 작업 정상 종료 (KST 날짜가 바뀌면 스케줄러가 재등록)
//    - halt(이미 걸린 halt, 또는 이번 응답이 020/800/설정 오류로 halt 를 건 경우) → pending(halted) / waiting_source, 정상 종료
//    - 013 → not_found(dart_013) / no_source
//    - 014 → 접수 후 24시간이 지나지 않았으면 DOCUMENT_NOT_FOUND_RETRY_MIN 일정대로 같은 작업을 RetryJobError 로 다시 대기,
//      일정이 끝나거나 오래된 공시면 not_found(dart_014) / no_source. 일정 기준은 filing_document.not_found_attempts
//    - 그 밖의 재시도 불가 상태 → not_found(dart_<status>) / no_source
//    - 응답 형식 오류·크기 초과 → extract_failed(invalid_response / too_large) / no_source
//    - 재시도 가능 오류(네트워크·5xx 등, 클라이언트 재시도 후) → 작업 시도가 남았으면 다시 던져 큐 백오프,
//      마지막 시도면 not_found(fetch_failed) / no_source
//    - 작업 취소(리스 상실·종료) → 아무것도 쓰지 않고 고정 메시지 오류를 던진다
// 4) 안전 해제 → 추출. 실패하면 ZIP 바이트는 보관하고(다음 추출기 버전이 다시 추출할 수 있게) extract_failed / no_source
// 5) 성공: 한 트랜잭션에서 문서 행 FOR UPDATE 후 상태 재확인(pending/deferred_cap 이 아니면 쓰지 않고
//    document.persist_skipped 로그, M6) → 기존 파일 행 삭제(문단은 연쇄 삭제) → 파일·문단(500행씩) 삽입 → fetched →
//    요약 queued → summary.generate 등록 (dedupe summary:{rceptNo})
// P2-M1 보고서 모드: report 행이 있는 공시(사업보고서)는 페이로드 변경 없이 DB 에서 모드를 정한다.
//    - 문단 상한은 reportMaxParagraphs(REPORT_MAX_PARAGRAPHS, 기본 40,000). 그 밖의 상한은 이벤트 공시와 같다
//    - 원문 확정 실패(not_found / extract_failed)는 기다리던 보고서를 failed(error_code = 고정 코드)로,
//      fetched 는 기다리던 보고서를 queued(색인 대기)로 바꾼다. 보류(소프트 상한·halt)는 waiting_source 그대로 둔다
//    - 보고서에는 filing_summary 행이 없으므로 요약 작업·알림이 생기지 않는다 (P2-3)
// P2-M2 색인 등록: 원문 저장 트랜잭션에서 기존 색인을 무효화하고(청크 삭제, indexing/ready → queued),
//    현재 버전 보고서가 queued 가 되면 같은 트랜잭션에서 report.index 를 등록한다 (dedupe report-index:{id}).
//    fetched 복구 경로도 보고서를 queued 로 바꾸면 등록한다. 대체된 보고서는 등록하지 않는다
//    - 잠금 순서: filing_document → filing_summary → report → report_chunk
// 로그에는 본문·URL 을 남기지 않는다.

import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client';
import { documentFile, documentParagraph } from '../../db/schema/documents';
import type { Job } from '../jobs/queue';
import { enqueueJob } from '../jobs/queues';
import { RetryJobError } from '../jobs/runner';
import type { OpenDartClient } from '../opendart/client';
import { isHaltStatus } from '../opendart/status-codes';
import {
  DartAbortedError,
  DartApiStatusError,
  DartError,
  DartHaltedError,
  DartInvalidResponseError,
  DartNotFoundError,
  DartResponseTooLargeError,
  DartSoftCapError,
} from '../opendart/types';
import type { Clock } from '../shared/clock';
import { addKstDays, kstDateTimeToUtc } from '../shared/kst';
import type { Logger } from '../shared/logger';
import { dartStatusCode, type DocumentErrorCode } from '../summaries/codes';
import { EXTRACTOR_VERSION, ExtractError, extractDocument } from './extract';
import { SafeUnzipError, safeUnzip } from './unzip';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;

/** 중단된 실행이 던지는 고정 메시지 (jobs.last_error 에 외부 문구가 남지 않게) */
export const DOCUMENT_JOB_ABORTED_MESSAGE = 'aborted: worker shutdown or lease lost';
/** 014 지연 재시도의 고정 메시지 */
export const DOCUMENT_014_RETRY_MESSAGE = 'document 014 retry';

/** 문서 1건의 엔트리 수 상한 기본값 */
export const DEFAULT_DOCUMENT_MAX_ENTRIES = 200;
/** 문서 1건의 문단 수 상한 기본값 */
export const DEFAULT_DOCUMENT_MAX_PARAGRAPHS = 20_000;
/** 사업보고서(report 행이 있는 공시)의 문단 수 상한 기본값 (P2-M0 실측 14.4k–15k) */
export const DEFAULT_REPORT_MAX_PARAGRAPHS = 40_000;
/** 문단 삽입 배치 크기 */
const PARAGRAPH_BATCH = 500;

export interface DocumentWorkerConfig {
  /** DOCUMENT_NOT_FOUND_RETRY_MIN (분) */
  notFoundRetryMin: readonly number[];
  /** 응답 상한 (바이트, DOCUMENT_MAX_ZIP_MB) — 클라이언트 documentMaxBytes 와 같은 값 */
  maxZipBytes: number;
  /** 해제 크기 상한 (바이트, 엔트리별이자 누적) */
  maxUnzippedBytes: number;
  maxEntries: number;
  maxParagraphs: number;
  /** 사업보고서 문단 수 상한 (REPORT_MAX_PARAGRAPHS). 생략 시 DEFAULT_REPORT_MAX_PARAGRAPHS */
  reportMaxParagraphs?: number;
}

/**
 * document.fetch 작업의 max_attempts: 014 일정(요청 schedule.length + 1회) + 네트워크·5xx 용 여유 3회.
 * 알림 훅과 스케줄러 재등록이 항상 이 값으로 등록한다
 */
export function documentFetchMaxAttempts(schedule: readonly number[]): number {
  return schedule.length + 1 + 3;
}

/**
 * 접수 24시간 미만으로 볼지 (ADR-015). rcept_dt 는 날짜뿐이고 실제 접수일보다 이르지 않으므로,
 * rcept_dt 다음 날 00:00 KST(= rcept_dt 하루의 끝)에서 24시간이 지나기 전이면 "신규"로 본다.
 */
export function isYoung(rceptDt: string, now: Date): boolean {
  const endOfDay = kstDateTimeToUtc(addKstDays(rceptDt, 1));
  return now.getTime() < endOfDay.getTime() + DAY;
}

export interface DocumentFetchContext {
  db: Db;
  client: Pick<OpenDartClient, 'downloadDocument'>;
  clock: Clock;
  logger: Logger;
  signal?: AbortSignal;
  /** 실행 중인 작업 (attempts / maxAttempts 로 마지막 시도 여부를 판단) */
  job: Pick<Job, 'attempts' | 'maxAttempts'>;
}

interface StateRow {
  doc_status: string | null;
  not_found_attempts: number | string | null;
  doc_error: string | null;
  summary_status: string | null;
  rcept_dt: string;
  /** report 행이 있으면 true (보고서 모드) */
  is_report: boolean;
}

const WAITING = sql`('queued', 'waiting_source')`;

async function setSummaryWaiting(db: DbOrTx, rceptNo: string): Promise<void> {
  await db.execute(sql`
    UPDATE filing_summary SET status = 'waiting_source'
    WHERE rcept_no = ${rceptNo} AND status IN ${WAITING}
  `);
}

/**
 * 원문 확정 실패를 기다리던 쪽에 반영한다: 요약 no_source, 원문 대기 중인 보고서 failed (P2-M1).
 * 둘 다 조건부 갱신이라 대상 행이 없으면 아무것도 바꾸지 않는다. 잠금 순서: filing_summary → report
 */
async function setWaitersNoSource(
  db: DbOrTx,
  rceptNo: string,
  code: string,
  now: Date,
): Promise<void> {
  await db.execute(sql`
    UPDATE filing_summary SET status = 'no_source', error_class = ${code}, completed_at = ${now}
    WHERE rcept_no = ${rceptNo} AND status IN ${WAITING}
  `);
  await db.execute(sql`
    UPDATE report SET index_status = 'failed', error_code = ${code}, updated_at = ${now}
    WHERE rcept_no = ${rceptNo} AND index_status = 'waiting_source'
  `);
}

/**
 * 원문이 저장된 뒤 원문 대기 중인 보고서를 색인 대기(queued)로 바꾼다 (P2-M1).
 * 반환: 바꾼 보고서의 id 와 현재 버전 여부 (바꾼 행이 없으면 null)
 */
async function markReportSourceReady(
  db: DbOrTx,
  rceptNo: string,
  now: Date,
): Promise<{ id: number; isCurrent: boolean } | null> {
  const res = await db.execute(sql`
    UPDATE report SET index_status = 'queued', error_code = NULL, updated_at = ${now}
    WHERE rcept_no = ${rceptNo} AND index_status = 'waiting_source'
    RETURNING id, is_current
  `);
  const row = res.rows[0] as { id: number | string; is_current: boolean } | undefined;
  return row ? { id: Number(row.id), isCurrent: row.is_current } : null;
}

/**
 * 원문 재추출 시 기존 색인 무효화 (P2-M2, PD-21: 색인은 현재 문단에 속한다).
 * 보고서 행을 먼저 잠그고(잠금 순서: filing_document → report → report_chunk) 청크를 가질 수 있는 모든 상태
 * (queued·indexing·ready·failed)에서 색인 메타데이터를 비운 뒤 청크를 지운다. 상태는 indexing/ready 만 queued 로 되돌리고
 * queued 는 그대로, failed 는 오류 코드와 함께 그대로 둔다 (재색인은 관리자·스윕 몫).
 * 현재는 fetched 원문을 다시 추출하는 경로가 없어 보통 대상이 없다.
 * 반환: 무효화 뒤 queued 인 현재 버전 보고서 id (색인 작업 등록 대상, 없으면 null)
 */
async function invalidateReportIndex(
  db: DbOrTx,
  rceptNo: string,
  now: Date,
): Promise<number | null> {
  const locked = await db.execute(sql`
    SELECT id, is_current, index_status FROM report WHERE rcept_no = ${rceptNo} FOR UPDATE
  `);
  const row = locked.rows[0] as
    { id: number | string; is_current: boolean; index_status: string } | undefined;
  // 보고서가 아니거나 아직 원문 대기(청크 없음)면 할 일이 없다
  if (!row || row.index_status === 'waiting_source') return null;
  const id = Number(row.id);
  const requeue = row.index_status === 'indexing' || row.index_status === 'ready';
  await db.execute(sql`
    UPDATE report
    SET chunk_count = NULL, chunker_version = NULL, embed_model = NULL, indexed_at = NULL,
        ${requeue ? sql`index_status = 'queued', error_code = NULL,` : sql``}
        updated_at = ${now}
    WHERE id = ${id}
  `);
  await db.execute(sql`DELETE FROM report_chunk WHERE report_id = ${id}`);
  return row.is_current && (requeue || row.index_status === 'queued') ? id : null;
}

/** 현재 버전 보고서의 색인 작업 등록 (활성 작업이 있으면 dedupe) */
async function enqueueReportIndex(db: DbOrTx, reportId: number, now: Date): Promise<boolean> {
  const res = await enqueueJob(db, 'report.index', { reportId }, { now });
  return !res.deduped;
}

async function setDocument(
  db: DbOrTx,
  rceptNo: string,
  status: 'pending' | 'not_found' | 'deferred_cap',
  error: string,
  now: Date,
  notFoundAttempts?: number,
): Promise<void> {
  await db.execute(sql`
    UPDATE filing_document
    SET status = ${status}, error = ${error}, updated_at = ${now}
        ${notFoundAttempts !== undefined ? sql`, not_found_attempts = ${notFoundAttempts}` : sql``}
    WHERE rcept_no = ${rceptNo}
  `);
}

/** 최종 원문 없음: 문서 not_found + 요약 no_source + 보고서 failed (한 트랜잭션) */
async function finalizeNotFound(
  ctx: DocumentFetchContext,
  rceptNo: string,
  code: DocumentErrorCode,
  notFoundAttempts?: number,
): Promise<void> {
  const now = ctx.clock.now();
  await ctx.db.transaction(async (tx) => {
    await setDocument(tx, rceptNo, 'not_found', code, now, notFoundAttempts);
    await setWaitersNoSource(tx, rceptNo, code, now);
  });
  ctx.logger.info('document.not_found', { rceptNo, code, attempts: notFoundAttempts, final: true });
}

/** 추출 실패: ZIP 바이트(있으면)를 보관하고 extract_failed + 요약 no_source + 보고서 failed */
async function finalizeExtractFailed(
  ctx: DocumentFetchContext,
  rceptNo: string,
  code: string,
  zip: Uint8Array | null,
): Promise<void> {
  const now = ctx.clock.now();
  const zipFields = zip
    ? sql`, zip_sha256 = ${sha256Hex(zip)}, zip_size = ${zip.byteLength},
          zip_bytes = ${Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength)},
          extractor_version = ${EXTRACTOR_VERSION}, fetched_at = ${now}`
    : sql``;
  await ctx.db.transaction(async (tx) => {
    await tx.execute(sql`
      UPDATE filing_document
      SET status = 'extract_failed', error = ${code}, updated_at = ${now} ${zipFields}
      WHERE rcept_no = ${rceptNo}
    `);
    await setWaitersNoSource(tx, rceptNo, code, now);
  });
  ctx.logger.warn('document.extract_failed', { rceptNo, code });
}

/** 원문을 받을 때까지 기다리는 상태 (소프트 상한·halt). 보고서는 waiting_source 그대로 둔다 */
async function deferDocument(
  ctx: DocumentFetchContext,
  rceptNo: string,
  reason: 'soft_cap' | 'halted',
): Promise<void> {
  const now = ctx.clock.now();
  await ctx.db.transaction(async (tx) => {
    await setDocument(tx, rceptNo, reason === 'soft_cap' ? 'deferred_cap' : 'pending', reason, now);
    await setSummaryWaiting(tx, rceptNo);
  });
  ctx.logger.info('document.deferred', { rceptNo, reason });
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function abortedError(): Error {
  return new Error(DOCUMENT_JOB_ABORTED_MESSAGE);
}

/** 014 처리: 일정이 남았으면 같은 작업을 지연 재시도, 아니면 최종 원문 없음 */
async function handleNotFound014(
  ctx: DocumentFetchContext,
  rceptNo: string,
  state: StateRow,
  cfg: DocumentWorkerConfig,
): Promise<void> {
  const now = ctx.clock.now();
  const n = Number(state.not_found_attempts ?? 0);
  const schedule = cfg.notFoundRetryMin;
  // 첫 014 에서 이미 24시간이 지났으면 바로 최종 처리 (ADR-015). n > 0 이면 첫 014 때 신규였다는 뜻이다
  const young = n > 0 || isYoung(state.rcept_dt, now);
  const canRetry = young && n < schedule.length && ctx.job.attempts < ctx.job.maxAttempts;
  if (!canRetry) {
    await finalizeNotFound(ctx, rceptNo, 'dart_014', n + 1);
    return;
  }
  await ctx.db.transaction(async (tx) => {
    await setDocument(tx, rceptNo, 'pending', 'dart_014', now, n + 1);
    await setSummaryWaiting(tx, rceptNo);
  });
  const delayMs = Math.max(0, schedule[n]!) * MIN;
  ctx.logger.info('document.not_found', { rceptNo, attempts: n + 1, final: false, delayMs });
  throw new RetryJobError(DOCUMENT_014_RETRY_MESSAGE, delayMs);
}

/** 다운로드 오류 처리. 작업을 다시 시도해야 하면 예외를 던진다 */
async function handleDownloadError(
  ctx: DocumentFetchContext,
  rceptNo: string,
  state: StateRow,
  cfg: DocumentWorkerConfig,
  err: unknown,
): Promise<void> {
  if (ctx.signal?.aborted || err instanceof DartAbortedError) throw abortedError();
  if (err instanceof DartSoftCapError) return deferDocument(ctx, rceptNo, 'soft_cap');
  if (err instanceof DartHaltedError) return deferDocument(ctx, rceptNo, 'halted');
  if (err instanceof DartNotFoundError) {
    if (err.dartStatus === '014') return handleNotFound014(ctx, rceptNo, state, cfg);
    return finalizeNotFound(ctx, rceptNo, dartStatusCode(err.dartStatus));
  }
  if (err instanceof DartApiStatusError) {
    // 020/800/설정 오류: 클라이언트가 이미 halt 를 걸었다 → 해제 후 스케줄러가 재등록
    if (isHaltStatus(err.dartStatus)) return deferDocument(ctx, rceptNo, 'halted');
    if (!err.retryable) return finalizeNotFound(ctx, rceptNo, dartStatusCode(err.dartStatus));
  }
  if (err instanceof DartResponseTooLargeError) {
    return finalizeExtractFailed(ctx, rceptNo, 'too_large', null);
  }
  if (err instanceof DartInvalidResponseError) {
    return finalizeExtractFailed(ctx, rceptNo, 'invalid_response', null);
  }
  if (err instanceof DartError && err.retryable) {
    // 클라이언트 재시도 후에도 실패. 작업 시도가 남았으면 큐 백오프로 다시 시도한다
    if (ctx.job.attempts < ctx.job.maxAttempts) throw err;
    return finalizeNotFound(ctx, rceptNo, 'fetch_failed');
  }
  if (err instanceof DartError) return finalizeNotFound(ctx, rceptNo, 'fetch_failed');
  // DB 오류 등 예상하지 못한 실패는 그대로 전파한다 (큐 재시도, 소진되면 스케줄러가 재등록)
  throw err;
}

/** 저장 결과. persisted=false 면 다른 실행이 먼저 끝냈거나 정리되어 아무것도 쓰지 않았다 */
interface PersistResult {
  persisted: boolean;
  summaryEnqueued: boolean;
  /** report.index 를 새로 등록했으면 true (P2-M2) */
  reportIndexEnqueued?: boolean;
  /** persisted=false 일 때 잠근 시점의 문서 상태 */
  skippedStatus?: string | null;
}

/**
 * 추출 결과를 한 트랜잭션에 저장하고 요약 작업을 등록한다.
 * 문서 행을 FOR UPDATE 로 잠근 뒤 상태가 pending/deferred_cap 이 아니면 아무것도 쓰지 않고
 * persisted=false 를 돌려준다 (호출자는 이 경로를 처리해야 한다).
 */
async function persistExtraction(
  ctx: DocumentFetchContext,
  rceptNo: string,
  zip: Uint8Array,
  files: ReturnType<typeof extractDocument>,
): Promise<PersistResult> {
  const now = ctx.clock.now();
  return ctx.db.transaction(async (tx) => {
    // M6 (DB 2): 문서 행을 먼저 잠그고 상태를 다시 확인한다. 같은 공시를 동시에 수집하거나
    // 다운로드 중에 sweep 이 포기(not_found)한 경우 덮어쓰지 않는다. 잠금 순서: filing_document → filing_summary → report
    const lock = await tx.execute(sql`
      SELECT status FROM filing_document WHERE rcept_no = ${rceptNo} FOR UPDATE
    `);
    const current = (lock.rows[0] as { status?: string | null } | undefined)?.status ?? null;
    if (current !== 'pending' && current !== 'deferred_cap') {
      return { persisted: false, summaryEnqueued: false, skippedStatus: current };
    }
    // 재실행에도 같은 결과가 되도록 기존 행을 지운다 (문단은 연쇄 삭제)
    await tx.execute(sql`DELETE FROM document_file WHERE rcept_no = ${rceptNo}`);
    if (files.length > 0) {
      await tx.insert(documentFile).values(
        files.map((f) => ({
          rceptNo,
          fileName: f.fileName,
          seq: f.seq,
          encoding: f.encoding,
          textSha256: f.textSha256,
          charCount: f.charCount,
        })),
      );
    }
    const rows = files.flatMap((f) =>
      f.paragraphs.map((p) => ({
        rceptNo,
        fileName: f.fileName,
        paraId: p.paraId,
        seq: p.seq,
        kind: p.kind,
        text: p.text,
        charStart: p.charStart,
        charEnd: p.charEnd,
      })),
    );
    for (let i = 0; i < rows.length; i += PARAGRAPH_BATCH) {
      await tx.insert(documentParagraph).values(rows.slice(i, i + PARAGRAPH_BATCH));
    }
    await tx.execute(sql`
      UPDATE filing_document
      SET status = 'fetched', zip_sha256 = ${sha256Hex(zip)}, zip_size = ${zip.byteLength},
          zip_bytes = ${Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength)},
          fetched_at = ${now}, extractor_version = ${EXTRACTOR_VERSION}, error = NULL,
          updated_at = ${now}
      WHERE rcept_no = ${rceptNo}
    `);
    // 요약 갱신을 보고서보다 먼저 한다 (잠금 순서: filing_document → filing_summary → report → report_chunk).
    // 보고서(사업보고서)에는 요약 행이 없으므로 이 갱신은 0행이고 summary.generate 를 등록하지 않는다 (P2-3)
    const queued = await tx.execute(sql`
      UPDATE filing_summary SET status = 'queued'
      WHERE rcept_no = ${rceptNo} AND status IN ${WAITING}
      RETURNING id
    `);
    const summaryEnqueued = queued.rows.length > 0;
    if (summaryEnqueued) await enqueueJob(tx, 'summary.generate', { rceptNo }, { now });
    // 보고서: 기존 색인 무효화(P2-M2) → 원문 대기 → 색인 대기 (P2-M1) → 현재 버전이면 색인 작업 등록 (P2-M2)
    const invalidated = await invalidateReportIndex(tx, rceptNo, now);
    const ready = await markReportSourceReady(tx, rceptNo, now);
    const indexTarget = ready?.isCurrent ? ready.id : invalidated;
    const reportIndexEnqueued =
      indexTarget !== null ? await enqueueReportIndex(tx, indexTarget, now) : false;
    return { persisted: true, summaryEnqueued, reportIndexEnqueued };
  });
}

export async function runDocumentFetch(
  ctx: DocumentFetchContext,
  rceptNo: string,
  cfg: DocumentWorkerConfig,
): Promise<void> {
  const { db, logger, clock } = ctx;
  const started = clock.now();
  const res = await db.execute(sql`
    SELECT d.status AS doc_status, d.not_found_attempts, d.error AS doc_error,
           s.status AS summary_status, to_char(f.rcept_dt, 'YYYY-MM-DD') AS rcept_dt,
           (r.id IS NOT NULL) AS is_report
    FROM filing f
    LEFT JOIN filing_document d ON d.rcept_no = f.rcept_no
    LEFT JOIN filing_summary s ON s.rcept_no = f.rcept_no
    LEFT JOIN report r ON r.rcept_no = f.rcept_no
    WHERE f.rcept_no = ${rceptNo}
  `);
  const state = res.rows[0] as unknown as StateRow | undefined;
  if (!state || state.doc_status === null) {
    logger.warn('document.missing', { rceptNo });
    return;
  }
  if (state.doc_status === 'not_found' || state.doc_status === 'extract_failed') {
    // 복구: 원문이 끝내 없는데 요약·보고서가 아직 기다리고 있으면 맞춘다
    await setWaitersNoSource(db, rceptNo, state.doc_error ?? 'fetch_failed', clock.now());
    return;
  }
  if (state.doc_status === 'fetched') {
    // 복구: 원문은 있는데 보고서가 아직 원문 대기면 색인 대기로 바꾸고 현재 버전이면 색인 작업을 등록한다
    // (P2-M1·P2-M2, 한 트랜잭션. 활성 작업이 있으면 dedupe)
    if (state.is_report) {
      await db.transaction(async (tx) => {
        const now = clock.now();
        const ready = await markReportSourceReady(tx, rceptNo, now);
        if (ready?.isCurrent) await enqueueReportIndex(tx, ready.id, now);
      });
    }
    // 복구: 원문은 있는데 요약 작업이 없으면 다시 등록한다 (활성 작업이 있으면 dedupe)
    if (state.summary_status === 'queued') {
      await enqueueJob(db, 'summary.generate', { rceptNo }, { now: clock.now() });
    }
    return;
  }

  let zip: Uint8Array;
  try {
    zip = await ctx.client.downloadDocument(rceptNo, {
      purpose: 'document',
      rceptNo,
      signal: ctx.signal,
    });
  } catch (err) {
    await handleDownloadError(ctx, rceptNo, state, cfg, err);
    return;
  }
  if (ctx.signal?.aborted) throw abortedError();

  let files: ReturnType<typeof extractDocument>;
  try {
    const entries = safeUnzip(zip, {
      maxUnzippedBytes: cfg.maxUnzippedBytes,
      maxEntries: cfg.maxEntries,
    });
    // 보고서 모드면 보고서 문단 상한을 쓴다 (이벤트 공시의 상한은 그대로)
    const maxParagraphs = state.is_report
      ? (cfg.reportMaxParagraphs ?? DEFAULT_REPORT_MAX_PARAGRAPHS)
      : cfg.maxParagraphs;
    files = extractDocument(entries, { maxParagraphs });
  } catch (err) {
    if (err instanceof SafeUnzipError || err instanceof ExtractError) {
      await finalizeExtractFailed(ctx, rceptNo, err.code, zip);
      return;
    }
    throw err;
  }
  if (ctx.signal?.aborted) throw abortedError();

  const persisted = await persistExtraction(ctx, rceptNo, zip, files);
  if (!persisted.persisted) {
    logger.info('document.persist_skipped', { rceptNo, status: persisted.skippedStatus ?? null });
    return;
  }
  const enqueued = persisted.summaryEnqueued;
  logger.info('document.fetched', {
    rceptNo,
    files: files.length,
    paragraphs: files.reduce((n, f) => n + f.paragraphs.length, 0),
    zipSize: zip.byteLength,
    summaryEnqueued: enqueued,
    report: state.is_report,
    reportIndexEnqueued: persisted.reportIndexEnqueued ?? false,
    durationMs: clock.now().getTime() - started.getTime(),
  });
}

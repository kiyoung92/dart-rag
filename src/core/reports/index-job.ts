// report.index 작업 1회 실행 (워커 전용, llm 레인, P2-M2).
// 한 번 실행에 최대 unitChunks(64)개 청크를 임베딩하고, 남은 청크가 있으면 YIELD_JOB 으로 양보한다.
// 같은 작업이 다시 클레임되어 다음 단위를 이어서 처리한다 (요약·응답 작업이 그 사이에 먼저 실행된다, D10).
//
// 1) 준비 (트랜잭션 A, report FOR UPDATE)
//    - 행 없음 → 기록만 하고 종료
//    - 대체됨(is_current=false) → ready 가 아니면 부분 청크를 지우고 indexing 이면 queued 로 되돌린 뒤 종료 (P2-2)
//    - 상태가 queued/indexing 이 아니면 아무것도 하지 않고 종료 (이미 ready·failed 등)
//    - 청크 메타데이터가 없거나 청커 버전이 다르거나 실제 청크 수가 chunk_count 와 다르면
//      문단을 읽어 청크를 다시 만든다 (임베딩 null).
//      청크가 0개면 failed(no_text)
//    - indexing 으로 바꾸고 embed_model 에 목표 모델을 기록한다 (진행률 표시용, ready 가 되면 마무리가 다시 기록)
// 2) 단위 선택 (잠금 없음): 현재 모델 임베딩이 없는 청크를 chunk_no 순으로 최대 unitChunks 개
// 3) 없으면 마무리 (트랜잭션 C): 다시 잠그고 모든 청크에 현재 모델 임베딩이 있음을 확인한 뒤에만 ready (P2-7)
// 4) 임베딩 (16개씩, 배치마다 작업 취소 확인)
// 5) 쓰기 (트랜잭션 B): 다시 잠그고 현재 버전·indexing 일 때만 한 UPDATE 로 기록한다
// 6) 남은 청크가 있으면 YIELD_JOB, 없으면 같은 실행에서 마무리
// 쓰기 트랜잭션에서 상태가 바뀌어 있으면: 대체됨 → 1)의 정리, queued(원문 재추출 무효화) → 양보해 다시 준비, 그 밖 → 종료.
//
// 오류 (고정 코드, 제공자 응답 본문은 저장하지 않는다):
//   - 작업 취소(리스 상실·종료) → 고정 메시지 오류. 보고서는 indexing 그대로, 러너·리퍼가 다시 대기시킨다
//   - 404 → failed(embedding_model_missing), 재시도 없음
//   - 연결·시간 초과·5xx·429 → 시도가 남았으면 고정 메시지 RetryJobError 로 큐 재시도(보고서 indexing 유지),
//     마지막 시도면 failed(embedding_unavailable). 백오프는 양보를 뺀 실패 순번으로 1 → 2 → … 분 (PD-14)
//   - 그 밖의 4xx → failed(embedding_unavailable), 응답 형식 오류 → failed(embedding_invalid_response)
//   - DB 등 예상하지 못한 오류 → 그대로 던진다 (큐 재시도, 소진되면 스윕이 index_interrupted 로 바꾼다)
// 잠금 순서: report → report_chunk (filing_document 는 잠그지 않는다).
// 로그에는 청크 본문·URL 을 남기지 않는다 (ID·건수·시간만).

import { sql } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client';
import { reportChunk, type ReportIndexErrorCode } from '../../db/schema/reports';
import { exponentialBackoffMs, failureOrdinal, type Job } from '../jobs/queue';
import { queueDefinitions } from '../jobs/queues';
import { RetryJobError, YIELD_JOB, type JobOutcome } from '../jobs/runner';
import { EMBED_BATCH_SIZE, embedOllama, type EmbedFn } from '../llm/embed-ollama';
import { classifyLlmError } from '../llm/errors';
import type { Clock } from '../shared/clock';
import type { Logger } from '../shared/logger';
import {
  CHUNKER_VERSION,
  buildEmbedText,
  chunkReport,
  type ChunkInputFile,
  type ReportChunkDraft,
} from './chunk';

/** 한 번 실행에서 임베딩할 최대 청크 수 (64개 ≈ 7–15초, 실측 기반) */
export const REPORT_INDEX_UNIT_CHUNKS = 64;
/** 청크 삽입 배치 크기 */
const CHUNK_INSERT_BATCH = 200;

/** 중단된 실행이 던지는 고정 메시지 (jobs.last_error 에 외부 문구가 남지 않게) */
export const REPORT_INDEX_ABORTED_MESSAGE = 'aborted: worker shutdown or lease lost';
/** 재시도 가능한 임베딩 실패의 고정 메시지 접두어 (뒤에 분류 코드만 붙인다) */
export const REPORT_INDEX_RETRY_MESSAGE = '임베딩 서버 호출 실패';
/** 마무리 검증 실패의 고정 메시지 (청크를 다시 만들도록 되돌린 뒤 재시도) */
export const REPORT_INDEX_VERIFY_MESSAGE = '색인 마무리 검증 실패';

/** 워커 설정 (env 에서 만든다). fetch 에는 기본값이 없다 (테스트가 실제 Ollama 에 닿지 않도록) */
export interface ReportIndexWorkerConfig {
  fetch: typeof globalThis.fetch;
  /** OLLAMA_BASE_URL */
  ollamaBaseUrl: string;
  /** OLLAMA_EMBED_MODEL (report.embed_model·report_chunk.embedding_model 과 글자 그대로 비교) */
  embedModel: string;
}

export interface ReportIndexConfig extends ReportIndexWorkerConfig {
  /** 생략 시 REPORT_INDEX_UNIT_CHUNKS */
  unitChunks?: number;
  /** 테스트용 주입 (생략 시 embedOllama) */
  embed?: EmbedFn;
}

export interface ReportIndexContext {
  db: Db;
  clock: Clock;
  logger: Logger;
  signal?: AbortSignal;
  /** 실행 중인 작업 (attempts / maxAttempts 로 마지막 시도 여부를 판단) */
  job: Pick<Job, 'attempts' | 'maxAttempts'>;
}

interface ReportLockRow {
  id: number | string;
  rcept_no: string;
  is_current: boolean;
  index_status: string;
  chunk_count: number | string | null;
  chunker_version: number | string | null;
}

interface UnitRow {
  chunk_no: number | string;
  heading_path: string[] | null;
  table_context: string | null;
  body: string;
}

function abortedError(): Error {
  return new Error(REPORT_INDEX_ABORTED_MESSAGE);
}

async function lockReport(tx: DbOrTx, reportId: number): Promise<ReportLockRow | undefined> {
  const res = await tx.execute(sql`
    SELECT id, rcept_no, is_current, index_status, chunk_count, chunker_version
    FROM report WHERE id = ${reportId} FOR UPDATE
  `);
  return res.rows[0] as unknown as ReportLockRow | undefined;
}

/**
 * 대체된 보고서 정리 (잠금 안에서): ready 가 아니면 부분 청크를 지우고 메타데이터를 비우며 indexing 이면 queued 로.
 * ready 는 이력으로 청크를 남긴다 (P2-M3 은 is_current 로 거른다)
 */
async function bailSuperseded(tx: DbOrTx, row: ReportLockRow, now: Date): Promise<void> {
  if (row.index_status === 'ready') return;
  await tx.execute(sql`DELETE FROM report_chunk WHERE report_id = ${Number(row.id)}`);
  await tx.execute(sql`
    UPDATE report
    SET chunk_count = NULL, chunker_version = NULL, embed_model = NULL, indexed_at = NULL,
        index_status = CASE WHEN index_status = 'indexing' THEN 'queued' ELSE index_status END,
        updated_at = ${now}
    WHERE id = ${Number(row.id)}
  `);
}

/** 보고서 문단을 파일·seq 순으로 읽어 청커 입력으로 묶는다 */
async function readChunkInput(tx: DbOrTx, rceptNo: string): Promise<ChunkInputFile[]> {
  const res = await tx.execute(sql`
    SELECT f.seq AS file_seq, p.file_name, p.seq, p.para_id, p.kind, p.text
    FROM document_paragraph p
    JOIN document_file f ON f.rcept_no = p.rcept_no AND f.file_name = p.file_name
    WHERE p.rcept_no = ${rceptNo}
    ORDER BY f.seq, p.seq
  `);
  const files: ChunkInputFile[] = [];
  let current: {
    fileName: string;
    fileSeq: number;
    paragraphs: ChunkInputFile['paragraphs'][number][];
  } | null = null;
  for (const r of res.rows as Array<{
    file_seq: number | string;
    file_name: string;
    seq: number | string;
    para_id: string;
    kind: string;
    text: string;
  }>) {
    if (!current || current.fileName !== r.file_name) {
      current = { fileName: r.file_name, fileSeq: Number(r.file_seq), paragraphs: [] };
      files.push(current);
    }
    current.paragraphs.push({ seq: Number(r.seq), paraId: r.para_id, kind: r.kind, text: r.text });
  }
  return files;
}

async function insertChunks(
  tx: DbOrTx,
  reportId: number,
  drafts: readonly ReportChunkDraft[],
): Promise<void> {
  for (let i = 0; i < drafts.length; i += CHUNK_INSERT_BATCH) {
    await tx.insert(reportChunk).values(
      drafts.slice(i, i + CHUNK_INSERT_BATCH).map((c) => ({
        reportId,
        chunkNo: c.chunkNo,
        fileName: c.fileName,
        startSeq: c.startSeq,
        endSeq: c.endSeq,
        headingPath: c.headingPath,
        tableContext: c.tableContext,
        body: c.body,
      })),
    );
  }
}

type PrepareResult = { kind: 'done' } | { kind: 'ready_to_embed' };

/** 1) 준비 (트랜잭션 A) */
async function prepare(
  ctx: ReportIndexContext,
  reportId: number,
  embedModel: string,
): Promise<PrepareResult> {
  const { logger } = ctx;
  const started = ctx.clock.now().getTime();
  return ctx.db.transaction(async (tx) => {
    const now = ctx.clock.now();
    const row = await lockReport(tx, reportId);
    if (!row) {
      logger.warn('report.index.missing', { reportId });
      return { kind: 'done' };
    }
    if (!row.is_current) {
      await bailSuperseded(tx, row, now);
      logger.info('report.index.superseded', { reportId, status: row.index_status });
      return { kind: 'done' };
    }
    if (row.index_status !== 'queued' && row.index_status !== 'indexing') {
      logger.info('report.index.skipped', { reportId, status: row.index_status });
      return { kind: 'done' };
    }
    let needsBuild =
      row.chunk_count === null ||
      row.chunker_version === null ||
      Number(row.chunker_version) !== CHUNKER_VERSION;
    if (!needsBuild) {
      // 메타데이터와 실제 청크 수가 어긋나면(외부에서 청크가 지워진 경우 등) 다시 만든다 (PK 앞부분 count)
      const cnt = await tx.execute(sql`
        SELECT count(*)::int AS n FROM report_chunk WHERE report_id = ${reportId}
      `);
      needsBuild = Number((cnt.rows[0] as { n: unknown }).n) !== Number(row.chunk_count);
    }
    if (needsBuild) {
      const drafts = chunkReport(await readChunkInput(tx, row.rcept_no));
      await tx.execute(sql`DELETE FROM report_chunk WHERE report_id = ${reportId}`);
      // 청크 메타데이터를 비워 두어 재색인하면 청크를 다시 만든다 (0청크 ready 방지)
      if (drafts.length === 0) {
        await tx.execute(sql`
          UPDATE report
          SET index_status = 'failed', error_code = ${'no_text' satisfies ReportIndexErrorCode},
              chunk_count = NULL, chunker_version = NULL,
              embed_model = NULL, indexed_at = NULL, updated_at = ${now}
          WHERE id = ${reportId}
        `);
        logger.warn('report.index.failed', { reportId, code: 'no_text', httpStatus: null });
        return { kind: 'done' };
      }
      await insertChunks(tx, reportId, drafts);
      await tx.execute(sql`
        UPDATE report
        SET chunk_count = ${drafts.length}, chunker_version = ${CHUNKER_VERSION},
            embed_model = NULL, indexed_at = NULL
        WHERE id = ${reportId}
      `);
      logger.info('report.index.chunked', {
        reportId,
        chunks: drafts.length,
        ms: ctx.clock.now().getTime() - started,
      });
    }
    // indexing 동안 embed_model 은 목표 모델이다 (/status 진행률이 목표 모델로 임베딩된 청크만 센다).
    // ready 로 바뀔 때 마무리가 다시 기록한다
    await tx.execute(sql`
      UPDATE report
      SET index_status = 'indexing', error_code = NULL, embed_model = ${embedModel},
          updated_at = ${now}
      WHERE id = ${reportId}
    `);
    return { kind: 'ready_to_embed' };
  });
}

/** 잠금 안에서 쓰기 가능 여부 판단: 'ok' 면 계속, 아니면 실행 결과 */
async function recheckLocked(
  tx: DbOrTx,
  ctx: ReportIndexContext,
  reportId: number,
): Promise<'ok' | 'done' | 'yield'> {
  const row = await lockReport(tx, reportId);
  if (!row) return 'done';
  if (!row.is_current) {
    await bailSuperseded(tx, row, ctx.clock.now());
    ctx.logger.info('report.index.superseded', { reportId, status: row.index_status });
    return 'done';
  }
  // 원문 재추출 무효화로 queued 가 되었으면 다시 준비해야 한다 (같은 dedupe 키의 등록은 이 작업에 막혔다)
  if (row.index_status === 'queued') return 'yield';
  if (row.index_status !== 'indexing') return 'done';
  return 'ok';
}

/** 3) 마무리 (트랜잭션 C). 모든 청크에 현재 모델 임베딩이 있을 때만 ready */
async function finalize(
  ctx: ReportIndexContext,
  cfg: ReportIndexConfig,
  reportId: number,
  startedMs: number,
): Promise<void | JobOutcome> {
  const outcome = await ctx.db.transaction(async (tx) => {
    const state = await recheckLocked(tx, ctx, reportId);
    if (state !== 'ok') return state;
    const res = await tx.execute(sql`
      SELECT r.chunk_count,
             (SELECT count(*)::int FROM report_chunk c WHERE c.report_id = r.id) AS total,
             (SELECT count(*)::int FROM report_chunk c
              WHERE c.report_id = r.id
                AND (c.embedding IS NULL OR c.embedding_model IS DISTINCT FROM ${cfg.embedModel})) AS missing
      FROM report r WHERE r.id = ${reportId}
    `);
    const v = res.rows[0] as { chunk_count: unknown; total: unknown; missing: unknown };
    const total = Number(v.total);
    const now = ctx.clock.now();
    if (v.chunk_count === null || Number(v.chunk_count) !== total || Number(v.missing) !== 0) {
      // 일어나면 안 되는 경우: 청크를 다시 만들도록 되돌리고 재시도한다 (부분 색인을 ready 로 두지 않는다)
      await tx.execute(sql`
        UPDATE report
        SET index_status = 'queued', chunk_count = NULL, chunker_version = NULL,
            embed_model = NULL, indexed_at = NULL, updated_at = ${now}
        WHERE id = ${reportId}
      `);
      return 'verify_failed' as const;
    }
    await tx.execute(sql`
      UPDATE report
      SET index_status = 'ready', embed_model = ${cfg.embedModel}, indexed_at = ${now},
          error_code = NULL, updated_at = ${now}
      WHERE id = ${reportId}
    `);
    ctx.logger.info('report.index.ready', {
      reportId,
      chunks: total,
      ms: now.getTime() - startedMs,
    });
    return 'done' as const;
  });
  if (outcome === 'verify_failed') {
    ctx.logger.error('report.index.verify_failed', { reportId });
    throw new Error(REPORT_INDEX_VERIFY_MESSAGE);
  }
  return outcome === 'yield' ? YIELD_JOB : undefined;
}

/** 실패 기록 (indexing 일 때만, 조건부 갱신). embed_model(목표 모델)은 비운다 (ready·indexing 에서만 의미가 있다) */
async function markFailed(
  ctx: ReportIndexContext,
  reportId: number,
  code: ReportIndexErrorCode,
  httpStatus: number | null,
): Promise<void> {
  const now = ctx.clock.now();
  await ctx.db.execute(sql`
    UPDATE report
    SET index_status = 'failed', error_code = ${code}, embed_model = NULL, updated_at = ${now}
    WHERE id = ${reportId} AND index_status = 'indexing'
  `);
  ctx.logger.warn('report.index.failed', { reportId, code, httpStatus });
}

const RETRYABLE_CODES = new Set(['network_error', 'timeout', 'provider_error', 'rate_limited']);

/** 임베딩 오류 처리. 큐 재시도가 필요하면 고정 메시지 오류를 던진다 */
async function handleEmbedError(
  ctx: ReportIndexContext,
  reportId: number,
  err: unknown,
): Promise<void> {
  if (ctx.signal?.aborted) throw abortedError();
  const classified = classifyLlmError(err);
  const { code, httpStatus } = classified;
  if (code === 'model_not_found') {
    return markFailed(ctx, reportId, 'embedding_model_missing', httpStatus);
  }
  if (code === 'invalid_response') {
    return markFailed(ctx, reportId, 'embedding_invalid_response', httpStatus);
  }
  if (RETRYABLE_CODES.has(code)) {
    if (ctx.job.attempts < ctx.job.maxAttempts) {
      // 양보 재클레임이 attempts 를 키우므로 실패 순번으로 백오프를 계산한다 (실패 예산 3회는 그대로)
      const def = queueDefinitions['report.index'];
      const failureNo = failureOrdinal(ctx.job, def.maxAttempts);
      const delayMs = exponentialBackoffMs(failureNo, def.backoffBaseMs, def.backoffMaxMs);
      ctx.logger.warn('report.index.embed_retry', {
        reportId,
        code,
        httpStatus,
        attempt: ctx.job.attempts,
        failureNo,
        retryInMs: delayMs,
      });
      throw new RetryJobError(`${REPORT_INDEX_RETRY_MESSAGE} (${code})`, delayMs);
    }
    return markFailed(ctx, reportId, 'embedding_unavailable', httpStatus);
  }
  if (httpStatus !== null && httpStatus >= 400 && httpStatus < 500) {
    return markFailed(ctx, reportId, 'embedding_unavailable', httpStatus);
  }
  // 예상하지 못한 오류(워커 표식 없음 등)는 그대로 전파한다
  throw err;
}

/** 사업보고서 색인 1단위 실행. 남은 청크가 있으면 YIELD_JOB 을 돌려준다 */
export async function runReportIndexUnit(
  ctx: ReportIndexContext,
  cfg: ReportIndexConfig,
  input: { reportId: number },
): Promise<void | JobOutcome> {
  const { reportId } = input;
  const startedMs = ctx.clock.now().getTime();
  const unitChunks = cfg.unitChunks ?? REPORT_INDEX_UNIT_CHUNKS;
  if (!Number.isInteger(unitChunks) || unitChunks < 1) {
    throw new RangeError('unitChunks 는 1 이상 정수여야 합니다.');
  }
  const embed = cfg.embed ?? embedOllama;

  const prepared = await prepare(ctx, reportId, cfg.embedModel);
  if (prepared.kind === 'done') return;

  // 2) 단위 선택 (잠금 없음)
  const unitRes = await ctx.db.execute(sql`
    SELECT chunk_no, heading_path, table_context, body
    FROM report_chunk
    WHERE report_id = ${reportId}
      AND (embedding IS NULL OR embedding_model IS DISTINCT FROM ${cfg.embedModel})
    ORDER BY chunk_no
    LIMIT ${unitChunks}
  `);
  const unit = unitRes.rows as unknown as UnitRow[];
  if (unit.length === 0) return finalize(ctx, cfg, reportId, startedMs);

  // 4) 임베딩 (16개씩)
  const vectors: number[][] = [];
  let batches = 0;
  try {
    for (let i = 0; i < unit.length; i += EMBED_BATCH_SIZE) {
      if (ctx.signal?.aborted) throw abortedError();
      const batch = unit.slice(i, i + EMBED_BATCH_SIZE);
      const inputs = batch.map((r) =>
        buildEmbedText({
          headingPath: r.heading_path ?? [],
          tableContext: r.table_context,
          body: r.body,
        }),
      );
      const res = await embed(
        { fetch: cfg.fetch, baseUrl: cfg.ollamaBaseUrl, model: cfg.embedModel, signal: ctx.signal },
        inputs,
      );
      batches += 1;
      vectors.push(...res.vectors);
    }
  } catch (err) {
    if (err instanceof Error && err.message === REPORT_INDEX_ABORTED_MESSAGE) throw err;
    await handleEmbedError(ctx, reportId, err);
    return;
  }
  if (ctx.signal?.aborted) throw abortedError();

  // 5) 쓰기 (트랜잭션 B)
  const written = await ctx.db.transaction(async (tx) => {
    const state = await recheckLocked(tx, ctx, reportId);
    if (state !== 'ok') return state;
    const now = ctx.clock.now();
    const values = sql.join(
      unit.map(
        (r, i) => sql`(${Number(r.chunk_no)}::int, ${`[${vectors[i]!.join(',')}]`}::vector)`,
      ),
      sql`, `,
    );
    await tx.execute(sql`
      UPDATE report_chunk c
      SET embedding = v.e, embedding_model = ${cfg.embedModel}, embedded_at = ${now}
      FROM (VALUES ${values}) AS v(chunk_no, e)
      WHERE c.report_id = ${reportId} AND c.chunk_no = v.chunk_no
    `);
    const rem = await tx.execute(sql`
      SELECT count(*)::int AS n FROM report_chunk
      WHERE report_id = ${reportId}
        AND (embedding IS NULL OR embedding_model IS DISTINCT FROM ${cfg.embedModel})
    `);
    return { remaining: Number((rem.rows[0] as { n: unknown }).n) };
  });
  if (written === 'done') return;
  if (written === 'yield') return YIELD_JOB;

  ctx.logger.info('report.index.unit', {
    reportId,
    embedded: unit.length,
    remaining: written.remaining,
    batches,
    ms: ctx.clock.now().getTime() - startedMs,
  });
  // 6) 남은 청크가 있으면 양보, 없으면 같은 실행에서 마무리
  if (written.remaining > 0) return YIELD_JOB;
  return finalize(ctx, cfg, reportId, startedMs);
}

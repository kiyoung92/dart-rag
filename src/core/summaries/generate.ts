// summary.generate 작업 실행 (워커 전용, llm 레인 동시성 1, ADR-044 후보).
// 1) 요약이 queued / waiting_source 가 아니면 아무것도 하지 않는다 (멱등). 원문이 fetched 가 아니면 종료 (스케줄러가 복구)
// 2) 생성 시점의 실제 제공자(DB > env)를 쓰고 filing_summary.provider 에 기록한다. none 이면 disabled (LLM 호출 없음)
// 3) 모델·키 결정 실패(missing_key / missing_model / key_decrypt_failed / encryption_key_missing) → failed,
//    llm_call 행 없음, 제공자 요청 없음 (M5-14)
// 4) 입력 구성 (Ollama 는 num_ctx − 출력 토큰 − 1024 글자로 더 줄인다 — Ollama 가 앞부분을 조용히 자르지 않도록)
// 5) 예약 트랜잭션 (M5-11, M5-12): advisory lock 으로 직렬화 → 오늘(KST) filing_summary 호출 수가 LLM_DAILY_CAP 이상이면
//    cap_exceeded (다음 날 재등록 없음) → llm_call(pending) 삽입 (rcept_no 당 1건 — 이미 있으면 call_exists 로 실패)
//    → 요약 generating. 커밋된 뒤에야 제공자 요청을 보낸다 (pending 행이 요청보다 먼저 존재)
// 6) 제공자 요청 1회 (재시도 없음, ADR-009). 예외 → llm_call failed + 요약 failed (고정 코드).
//    작업 취소면 가능한 만큼 기록한 뒤 고정 메시지 오류를 던진다. 응답을 받으면 llm_call succeeded (검증 실패여도)
// 7) 검증(P5) → 저장 트랜잭션: 기존 인용·글머리표 삭제 후 삽입, ready / validation_failed
// output_raw 는 우리 형식의 봉투 { v: 1, text(최대 65,536자), validation: { droppedCitations, droppedBullets, failure } }.
// 응답 원문·중단 사유는 저장 전에 sanitizeStoredText 로 U+0000 을 지우고 짝 없는 서로게이트를 U+FFFD 로 바꾼다
// (PostgreSQL jsonb·text 가 거부하는 값 — 22P05 등). 저장 트랜잭션의 DB 오류는 매개변수(답변 원문 등)를 담을 수 있으므로
// 로그에는 코드만 남기고 고정 문구 오류(PERSIST_FAILED_MESSAGE)를 던진다 (jobs.last_error 에 본문이 남지 않게).
// 제공자 오류 문구·API 키는 저장하지 않는다 (error_class 는 codes.ts 의 고정 코드만, M5-30).

import { sql } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client';
import { citation, summaryBullet } from '../../db/schema/summaries';
import { isValidModelName, type LlmProviderId } from '../../lib/llm-settings';
import { readEffectiveProvider, type EnvLlmProvider } from '../llm-settings/repository';
import { classifyLlmError, logVendorError } from '../llm/errors';
import { dispatchStructuredGenerate } from '../llm/generate';
import { LLM_JOB_ABORTED_MESSAGE } from '../llm/jobs';
import { resolveProviderConfig } from '../llm/resolve';
import type {
  GenerateProvider,
  LlmWorkerDeps,
  StructuredGenerateFn,
  StructuredGenerateResult,
} from '../llm/types';
import type { Clock } from '../shared/clock';
import { toKstDate } from '../shared/kst';
import type { Logger } from '../shared/logger';
import {
  PROMPT_VERSION,
  SUMMARY_JSON_SCHEMA,
  SYSTEM_PROMPT,
  buildSummaryInput,
  type SourceFile,
  type SourceParagraph,
} from './prompt';
import { validateSummaryOutput, type SummaryValidation } from './validate';

/** 일일 상한 예약 직렬화용 advisory lock 키 (hashtext) */
export const LLM_CAP_LOCK = 'llm_daily_cap';
/** output_raw.text 최대 글자 수 */
export const OUTPUT_RAW_MAX_CHARS = 65_536;
/** Ollama 입력 예산에서 프롬프트·라벨 몫으로 남겨 두는 토큰 수 */
const OLLAMA_PROMPT_RESERVE = 1024;
/** 저장 트랜잭션이 예상 밖 오류로 실패했을 때 던지는 고정 문구 (DB 오류 문구·매개변수를 싣지 않는다) */
export const PERSIST_FAILED_MESSAGE = 'persist failed: database error while saving LLM result';

/** 서로게이트 짝이 맞지 않는 UTF-16 코드 단위 (slice 로 잘린 경우 등) */
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * DB 에 저장할 외부 문자열 정리: U+0000 제거, 짝 없는 서로게이트 → U+FFFD (String.prototype.toWellFormed 와 같은 결과).
 * jsonb·text 컬럼이 거부하는 값을 없앤다. 길이를 자른 뒤에 호출해야 한다
 */
export function sanitizeStoredText(value: string): string {
  return value.replaceAll('\u0000', '').replace(LONE_SURROGATE_RE, '\uFFFD');
}

/** 예상 밖 DB 오류의 SQLSTATE 코드만 꺼낸다 (문구·매개변수는 버린다). drizzle 은 원래 오류를 cause 에 둔다 */
export function dbErrorCode(err: unknown): string | null {
  const pick = (e: unknown): string | null => {
    if (typeof e !== 'object' || e === null) return null;
    const code = (e as { code?: unknown }).code;
    return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : null;
  };
  return pick(err) ?? pick((err as { cause?: unknown } | null)?.cause) ?? null;
}

/**
 * 예상 밖 오류의 생성자 이름만 꺼낸다 (예: TypeError, DrizzleQueryError). 문구·매개변수는 보지 않는다.
 * err.name 은 임의 문자열일 수 있으므로 쓰지 않고, 식별자 형태(64자 이하)가 아니면 null 이다
 */
export function errorName(err: unknown): string | null {
  if (typeof err !== 'object' || err === null) return null;
  const name = (err as { constructor?: { name?: unknown } }).constructor?.name;
  return typeof name === 'string' && /^[A-Za-z_$][\w$]{0,63}$/.test(name) ? name : null;
}

/** 응답이 알려 준 모델 이름·중단 사유 최대 길이 */
const REPORTED_TEXT_MAX = 200;

export interface SummaryWorkerConfig {
  envProvider: EnvLlmProvider;
  /** LLM_DAILY_CAP */
  dailyCap: number;
  /** LLM_MAX_INPUT_CHARS */
  maxInputChars: number;
  /** LLM_MAX_OUTPUT_TOKENS */
  maxOutputTokens: number;
  /** LLM_TIMEOUT_MS */
  timeoutMs: number;
  /** OLLAMA_NUM_CTX */
  ollamaNumCtx: number;
  anthropicEffort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  anthropicServerFallbacks: boolean;
}

export interface SummaryGenerateContext {
  db: Db;
  llm: LlmWorkerDeps;
  /** 생략 시 dispatchStructuredGenerate (테스트는 가짜를 주입한다) */
  generate?: StructuredGenerateFn;
  clock: Clock;
  logger: Logger;
  signal?: AbortSignal;
  cfg: SummaryWorkerConfig;
}

const WAITING = sql`('queued', 'waiting_source')`;

/** 예약 트랜잭션에서 다른 실행이 먼저 요약을 가져간 경우 (롤백용) */
class SummaryClaimLostError extends Error {
  constructor() {
    super('summary claim lost');
    this.name = 'SummaryClaimLostError';
  }
}

/** 저장 트랜잭션 시점에 요약이 더 이상 generating 이 아닌 경우 (롤백용) */
class SummaryNotGeneratingError extends Error {
  constructor() {
    super('summary not generating');
    this.name = 'SummaryNotGeneratingError';
  }
}

/** 요약을 대기 상태에서 최종 상태로 (조건부) */
async function finishWaiting(
  db: DbOrTx,
  rceptNo: string,
  status: 'disabled' | 'failed' | 'no_source' | 'cap_exceeded',
  fields: { errorClass: string | null; provider: string | null; model: string | null; now: Date },
): Promise<void> {
  await db.execute(sql`
    UPDATE filing_summary
    SET status = ${status}, error_class = ${fields.errorClass}, provider = ${fields.provider},
        model_requested = ${fields.model}, completed_at = ${fields.now}
    WHERE rcept_no = ${rceptNo} AND status IN ${WAITING}
  `);
}

/** 외부가 알려 준 문자열(모델 이름·중단 사유)의 길이를 제한하고 저장 가능한 문자열로 정리한다 */
function clip(value: string | null | undefined): string | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  const out = sanitizeStoredText(value.slice(0, REPORTED_TEXT_MAX));
  return out.length > 0 ? out : null;
}

/** 응답 모델 이름은 외부 입력이므로 형식이 맞지 않으면 요청한 모델 이름을 쓴다 */
function sanitizeModelUsed(
  provider: GenerateProvider,
  reported: string | null,
  requested: string,
): string {
  if (
    typeof reported !== 'string' ||
    reported.length === 0 ||
    reported.length > REPORTED_TEXT_MAX
  ) {
    return requested;
  }
  if (provider === 'mock') return reported === 'mock' ? reported : requested;
  return isValidModelName(provider as LlmProviderId, reported) ? reported : requested;
}

const intOrNull = (v: number | null) =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= 2_147_483_647 ? v : null;

/**
 * 원문 파일·문단 (파일 seq → 문단 seq 순). M6 (DB 3): 요약 입력에 쓰일 수 있는 앞부분만 읽는다.
 * 앞선 문단 길이 합(before)이 maxChars 이하인 문단만 돌려준다. buildSummaryInput 의 각 줄은
 * '[라벨] ' + 텍스트 + '\n' 이고 neutralizeDelimiters 는 길이를 바꾸지 않으므로 줄 길이 ≥ 텍스트 길이 + 3 이다.
 * 따라서 포함될 수 있는 모든 문단과 처음 넘치는 문단(truncated 판정용)이 항상 결과에 들어 있어
 * buildSummaryInput 결과(user, truncated, includedParagraphs, sourceTextSha256)는 전체를 읽은 것과 같다.
 * 길이는 char_end - char_start 로 구한다 (EXTRACTOR_VERSION 1 에서는 항상 length(text) 와 같다).
 * 누적 길이는 좁은 행에서 계산하고 텍스트는 선택된 문단만 PK 로 읽는다 (M6 이월, DB LOW 2):
 * 창 함수의 정렬 입력에 text 가 실리지 않아 work_mem 초과(디스크 정렬) 위험이 없다.
 * 다만 행에 인라인으로 저장된 짧은 text 는 좁은 스캔에서도 힙 페이지째 읽히므로 이득은 정렬 폭이지 I/O 가 아니다.
 */
export async function loadSource(
  db: DbOrTx,
  rceptNo: string,
  maxChars: number,
): Promise<{ files: SourceFile[]; paragraphs: SourceParagraph[] }> {
  const filesRes = await db.execute(sql`
    SELECT file_name, seq FROM document_file WHERE rcept_no = ${rceptNo} ORDER BY seq, file_name
  `);
  const parasRes = await db.execute(sql`
    SELECT w.file_name, w.para_id,
           (SELECT p2.text FROM document_paragraph p2
            WHERE p2.rcept_no = ${rceptNo} AND p2.file_name = w.file_name AND p2.para_id = w.para_id
           ) AS text
    FROM (
      SELECT p.file_name, p.para_id, f.seq AS fseq, p.seq AS pseq,
             coalesce(sum(p.char_end - p.char_start) OVER (
               ORDER BY f.seq, f.file_name, p.seq
               ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
             ), 0) AS before
      FROM document_paragraph p
      JOIN document_file f ON f.rcept_no = p.rcept_no AND f.file_name = p.file_name
      WHERE p.rcept_no = ${rceptNo}
    ) w
    WHERE w.before <= ${Math.max(0, Math.floor(maxChars))}
    ORDER BY w.fseq, w.file_name, w.pseq
  `);
  return {
    files: (filesRes.rows as Array<{ file_name: string; seq: number | string }>).map((f) => ({
      fileName: f.file_name,
      seq: Number(f.seq),
    })),
    paragraphs: (parasRes.rows as Array<{ file_name: string; para_id: string; text: string }>).map(
      (p) => ({ fileName: p.file_name, paraId: p.para_id, text: p.text }),
    ),
  };
}

function outputEnvelope(text: string, validation: SummaryValidation) {
  return {
    v: 1,
    text: sanitizeStoredText(text.slice(0, OUTPUT_RAW_MAX_CHARS)),
    validation: {
      droppedCitations: validation.droppedCitations,
      droppedBullets: validation.droppedBullets,
      failure: validation.ok ? null : validation.code,
    },
  };
}

export type SummaryGenerateOutcome =
  | 'skipped'
  | 'disabled'
  | 'config_failed'
  | 'no_source'
  | 'cap_exceeded'
  | 'call_exists'
  | 'claim_lost'
  | 'failed'
  | 'ready'
  | 'validation_failed'
  | 'persist_skipped';

export async function runSummaryGenerate(
  ctx: SummaryGenerateContext,
  rceptNo: string,
): Promise<SummaryGenerateOutcome> {
  const { db, clock, logger, cfg } = ctx;
  const stateRes = await db.execute(sql`
    SELECT s.id, s.status, d.status AS doc_status
    FROM filing_summary s
    LEFT JOIN filing_document d ON d.rcept_no = s.rcept_no
    WHERE s.rcept_no = ${rceptNo}
  `);
  const state = stateRes.rows[0] as
    { id: number | string; status: string; doc_status: string | null } | undefined;
  if (!state || (state.status !== 'queued' && state.status !== 'waiting_source')) {
    logger.info('summary.skip', { rceptNo, status: state?.status ?? null });
    return 'skipped';
  }
  if (state.doc_status !== 'fetched') {
    logger.info('summary.skip', {
      rceptNo,
      status: state.status,
      documentStatus: state.doc_status,
    });
    return 'skipped';
  }
  const summaryId = Number(state.id);

  // 생성 시점의 실제 제공자
  const effective = await readEffectiveProvider(db, cfg.envProvider);
  const provider = effective.provider;
  if (provider === 'none') {
    await finishWaiting(db, rceptNo, 'disabled', {
      errorClass: null,
      provider: null,
      model: null,
      now: clock.now(),
    });
    logger.info('summary.disabled', { rceptNo });
    return 'disabled';
  }

  let model: string;
  let apiKey: string | null;
  if (provider === 'mock') {
    model = 'mock';
    apiKey = null;
  } else {
    const resolved = await resolveProviderConfig(db, provider, ctx.llm);
    if (!resolved.ok) {
      await finishWaiting(db, rceptNo, 'failed', {
        errorClass: resolved.code,
        provider,
        model: resolved.model,
        now: clock.now(),
      });
      logger.warn('summary.config_failed', { rceptNo, provider, errorCode: resolved.code });
      return 'config_failed';
    }
    model = resolved.model;
    apiKey = resolved.apiKey;
  }

  const maxChars =
    provider === 'ollama'
      ? Math.max(
          0,
          Math.min(
            cfg.maxInputChars,
            cfg.ollamaNumCtx - cfg.maxOutputTokens - OLLAMA_PROMPT_RESERVE,
          ),
        )
      : cfg.maxInputChars;
  const source = await loadSource(db, rceptNo, maxChars);
  const input = buildSummaryInput(source.files, source.paragraphs, maxChars);
  if (input.includedParagraphs.length === 0) {
    await finishWaiting(db, rceptNo, 'no_source', {
      errorClass: 'no_paragraphs',
      provider,
      model,
      now: clock.now(),
    });
    logger.warn('summary.no_paragraphs', { rceptNo });
    return 'no_source';
  }

  // 예약 트랜잭션: 상한 확인 → llm_call(pending) → generating
  const reservedAt = clock.now();
  let reservation: { kind: 'ok'; callId: number } | { kind: 'cap' } | { kind: 'exists' };
  try {
    reservation = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${LLM_CAP_LOCK}))`);
      const kstDate = toKstDate(reservedAt);
      const countRes = await tx.execute(sql`
        SELECT count(*)::int AS n FROM llm_call
        WHERE kst_date = ${kstDate}::date AND purpose = 'filing_summary'
      `);
      const used = Number((countRes.rows[0] as { n?: unknown } | undefined)?.n ?? 0);
      if (used >= cfg.dailyCap) {
        await finishWaiting(tx, rceptNo, 'cap_exceeded', {
          errorClass: null,
          provider,
          model,
          now: reservedAt,
        });
        return { kind: 'cap' as const };
      }
      const inserted = await tx.execute(sql`
        INSERT INTO llm_call (called_at, kst_date, purpose, rcept_no, provider, model, status)
        VALUES (${reservedAt}, ${kstDate}::date, 'filing_summary', ${rceptNo}, ${provider}, ${model}, 'pending')
        ON CONFLICT DO NOTHING
        RETURNING id
      `);
      const row = inserted.rows[0] as { id?: unknown } | undefined;
      if (!row) {
        // rcept_no 당 호출 1회 (ADR-009). 이미 호출 기록이 있으면 다시 부르지 않는다
        await finishWaiting(tx, rceptNo, 'failed', {
          errorClass: 'call_exists',
          provider,
          model,
          now: reservedAt,
        });
        return { kind: 'exists' as const };
      }
      const claimed = await tx.execute(sql`
        UPDATE filing_summary
        SET status = 'generating', provider = ${provider}, model_requested = ${model},
            prompt_version = ${PROMPT_VERSION}, input_chars = ${input.inputChars},
            truncated = ${input.truncated}, source_text_sha256 = ${input.sourceTextSha256},
            error_class = NULL
        WHERE id = ${summaryId} AND status IN ${WAITING}
        RETURNING id
      `);
      if (claimed.rows.length === 0) throw new SummaryClaimLostError();
      return { kind: 'ok' as const, callId: Number(row.id) };
    });
  } catch (err) {
    if (err instanceof SummaryClaimLostError) {
      logger.info('summary.claim_lost', { rceptNo });
      return 'claim_lost';
    }
    throw err;
  }
  if (reservation.kind === 'cap') {
    logger.warn('summary.cap_exceeded', { rceptNo, dailyCap: cfg.dailyCap });
    return 'cap_exceeded';
  }
  if (reservation.kind === 'exists') {
    logger.warn('summary.call_exists', { rceptNo });
    return 'call_exists';
  }
  const callId = reservation.callId;

  // 제공자 요청 1회
  const generate = ctx.generate ?? dispatchStructuredGenerate;
  const started = clock.now();
  let result: StructuredGenerateResult;
  try {
    result = await generate({
      provider,
      model,
      apiKey,
      system: SYSTEM_PROMPT,
      user: input.user,
      schema: SUMMARY_JSON_SCHEMA,
      maxOutputTokens: cfg.maxOutputTokens,
      timeoutMs: cfg.timeoutMs,
      signal: ctx.signal,
      fetch: ctx.llm.fetch,
      ollamaBaseUrl: ctx.llm.ollamaBaseUrl,
      ollamaNumCtx: cfg.ollamaNumCtx,
      anthropicEffort: cfg.anthropicEffort,
      anthropicServerFallbacks: cfg.anthropicServerFallbacks,
      logger,
    });
  } catch (err) {
    const aborted = ctx.signal?.aborted === true;
    const code = aborted ? 'aborted' : classifyLlmError(err).code;
    if (!aborted) logVendorError(logger, provider, classifyLlmError(err), err);
    const now = clock.now();
    try {
      await db.transaction(async (tx) => {
        await tx.execute(sql`
          UPDATE llm_call SET status = 'failed', error_class = ${code}
          WHERE id = ${callId} AND status = 'pending'
        `);
        await tx.execute(sql`
          UPDATE filing_summary SET status = 'failed', error_class = ${code}, completed_at = ${now}
          WHERE id = ${summaryId} AND status = 'generating'
        `);
      });
    } catch (writeErr) {
      // 취소 중 기록 실패는 스케줄러 정리(lease_expired)가 맡는다
      if (!aborted) throw writeErr;
      logger.warn('summary.abort_write_failed', { rceptNo, err: writeErr });
    }
    logger.warn('summary.failed', {
      rceptNo,
      provider,
      errorCode: code,
      durationMs: clock.now().getTime() - started.getTime(),
    });
    if (aborted) throw new Error(LLM_JOB_ABORTED_MESSAGE);
    return 'failed';
  }

  const inputTokens = intOrNull(result.inputTokens);
  const outputTokens = intOrNull(result.outputTokens);
  const modelUsed = sanitizeModelUsed(provider, result.modelUsed, model);
  const stopReason = clip(result.stopReason);
  // 응답을 받았으므로 호출은 성공 (검증 실패여도, ADR-020)
  await db.execute(sql`
    UPDATE llm_call
    SET status = 'succeeded', input_tokens = ${inputTokens},
        output_tokens = ${outputTokens}, error_class = NULL
    WHERE id = ${callId} AND status = 'pending'
  `);

  const validation = validateSummaryOutput(result.text, stopReason, input.includedParagraphs);
  const envelope = JSON.stringify(outputEnvelope(result.text, validation));
  const now = clock.now();
  try {
    await db.transaction(async (tx) => {
      // 기존 인용(소유자 FK 없음)을 먼저 지우고 글머리표를 지운다 (ADR-020)
      await tx.execute(sql`
        DELETE FROM citation
        WHERE owner_type = 'summary_bullet'
          AND owner_id IN (SELECT id FROM summary_bullet WHERE summary_id = ${summaryId})
      `);
      await tx.execute(sql`DELETE FROM summary_bullet WHERE summary_id = ${summaryId}`);
      if (validation.ok) {
        for (const [i, b] of validation.bullets.entries()) {
          const [bullet] = await tx
            .insert(summaryBullet)
            .values({ summaryId, seq: i + 1, text: b.text })
            .returning({ id: summaryBullet.id });
          await tx.insert(citation).values(
            b.citations.map((c) => ({
              ownerType: 'summary_bullet' as const,
              ownerId: bullet!.id,
              rceptNo,
              fileName: c.fileName,
              paraId: c.paraId,
              charStart: c.charStart,
              charEnd: c.charEnd,
              quote: c.quote,
            })),
          );
        }
      }
      const updated = await tx.execute(sql`
        UPDATE filing_summary
        SET status = ${validation.ok ? 'ready' : 'validation_failed'},
            model_used = ${modelUsed}, input_tokens = ${inputTokens}, output_tokens = ${outputTokens},
            stop_reason = ${stopReason}, output_raw = ${envelope}::jsonb,
            error_class = ${validation.ok ? null : validation.code}, completed_at = ${now}
        WHERE id = ${summaryId} AND status = 'generating'
        RETURNING id
      `);
      if (updated.rows.length === 0) throw new SummaryNotGeneratingError();
    });
  } catch (err) {
    if (err instanceof SummaryNotGeneratingError) {
      // 스케줄러가 이미 정리(lease_expired)했다. 결과는 버린다
      logger.warn('summary.persist_skipped', { rceptNo });
      return 'persist_skipped';
    }
    // DB 오류 문구에는 매개변수(글머리표·인용·응답 원문)가 실릴 수 있으므로 코드와 오류 이름만 남긴다
    logger.error('summary.persist_failed', {
      rceptNo,
      code: dbErrorCode(err),
      errName: errorName(err),
    });
    throw new Error(PERSIST_FAILED_MESSAGE);
  }

  logger.info('summary.finished', {
    rceptNo,
    provider,
    status: validation.ok ? 'ready' : 'validation_failed',
    errorCode: validation.ok ? null : validation.code,
    bullets: validation.ok ? validation.bullets.length : 0,
    droppedCitations: validation.droppedCitations,
    droppedBullets: validation.droppedBullets,
    truncated: input.truncated,
    inputChars: input.inputChars,
    durationMs: clock.now().getTime() - started.getTime(),
  });
  return validation.ok ? 'ready' : 'validation_failed';
}

// qa.answer 작업 실행 (워커 전용, llm 레인 동시성 1, P2-M3 — PD-25).
// 1) 클레임: queued → generating (조건부). 0행이면(삭제됨·이미 처리됨·재실행) 외부 호출 없이 끝낸다
// 2) 생성 시점의 실제 제공자(DB > env). none → failed(llm_disabled). 모델·키 결정 실패 → failed(<code>).
//    둘 다 llm_call 행·임베딩 호출 없음.
//    발췌 예산(contextBudget)이 QA_MIN_CONTEXT_CHARS 미만이면(작은 LLM_MAX_INPUT_CHARS·OLLAMA_NUM_CTX, 큰 LLM_MAX_OUTPUT_TOKENS 등 설정 문제)
//    failed(context_budget_too_small) — 임베딩·호출 없음. report_not_ready 와 구분한다
// 3) 보고서 확인: 현재 버전·ready·embed_model = OLLAMA_EMBED_MODEL 이 아니면 failed(report_not_ready) (임베딩·호출 없음)
// 4) 상한 사전 확인(잠금 없음): 오늘(KST) qa_answer 호출 수 ≥ QA_DAILY_CAP → cap_exceeded (임베딩·호출 없음, GPU 절약).
//    최종 판정은 7) 의 잠금 재확인이다
// 5) 질문 임베딩 1회 (Ollama /api/embed). 실패 → failed(embedding_model_missing / embedding_invalid_response /
//    embedding_unavailable), llm_call 없음. 작업 취소면 failed(aborted) 를 가능한 만큼 기록하고 고정 메시지 오류를 던진다
// 6) 검색(retrieve.ts) → 프롬프트(prompt.ts). 발췌가 0개면 — 예산 초과로 건너뛴 후보가 있으면
//    failed(context_budget_too_small), 아니면(보고서가 바뀜) failed(report_not_ready)
// 7) 예약 트랜잭션: advisory lock(qa_daily_cap, 요약과 별도 키) → 재집계 → cap_exceeded 또는
//    llm_call(qa_answer, pending) 삽입 → qa_question.llm_call_id 연결(조건부). 커밋된 뒤에야 제공자 요청을 보낸다 (P2-13)
// 8) 제공자 요청 1회 (재시도 없음, P2-18). 예외 → 한 트랜잭션에서 llm_call failed + 질문 failed (고정 코드)
// 9) 응답을 받으면 llm_call succeeded (검증 실패여도)
// 10) 검증(validate.ts) + D7 숫자 검사 → 저장 트랜잭션: 기존 인용·문장 삭제 후 삽입, ready / no_evidence / validation_failed
// output_raw 는 우리 형식의 봉투 { v: 1, text(최대 65,536자), validation, retrieval } (관리자 진단용, 웹은 읽지 않음).
// text·stop_reason 은 저장 전에 sanitizeStoredText 로 정리한다 (U+0000 제거, 짝 없는 서로게이트 → U+FFFD).
// 저장 트랜잭션의 예상 밖 DB 오류는 매개변수(문장·인용·응답 원문)를 담을 수 있으므로 {questionId, code} 만 로그하고
// 고정 문구 오류(PERSIST_FAILED_MESSAGE)를 던진다 — jobs.last_error·로그에 본문이 남지 않는다 (P2-23).
// 제공자·임베딩 오류 문구, 질문·답변 본문, URL 은 저장·로그하지 않는다 (ID·코드·건수·시간만).

import { sql } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client';
import { qaAnswer } from '../../db/schema/qa';
import { citation } from '../../db/schema/summaries';
import { isValidModelName, type LlmProviderId } from '../../lib/llm-settings';
import { readEffectiveProvider, type EnvLlmProvider } from '../llm-settings/repository';
import { embedOllama, type EmbedFn } from '../llm/embed-ollama';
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
  OUTPUT_RAW_MAX_CHARS,
  PERSIST_FAILED_MESSAGE,
  dbErrorCode,
  errorName,
  sanitizeStoredText,
} from '../summaries/generate';
import type { QaErrorCode } from './codes';
import { extractKeywords } from './keywords';
import {
  QA_JSON_SCHEMA,
  QA_PROMPT_VERSION,
  QA_SCHEMA_NAME,
  QA_SYSTEM_PROMPT,
  buildQaInput,
  buildQuestionBlock,
} from './prompt';
import {
  QA_MIN_CONTEXT_CHARS,
  contextBudget,
  retrieveContext,
  type RetrievalStats,
} from './retrieve';
import { validateQaOutput, type QaValidation } from './validate';

/** Q&A 일일 상한 예약 직렬화용 advisory lock 키 (hashtext). 요약의 llm_daily_cap 과 별도 */
export const QA_CAP_LOCK = 'qa_daily_cap';
/** Ollama 입력 예산에서 프롬프트·라벨 몫으로 남겨 두는 토큰 수 (요약과 같다) */
export const OLLAMA_PROMPT_RESERVE = 1024;
/** 응답이 알려 준 모델 이름·중단 사유 최대 길이 */
const REPORTED_TEXT_MAX = 200;

export interface QaWorkerConfig {
  envProvider: EnvLlmProvider;
  /** QA_DAILY_CAP */
  dailyCap: number;
  /** LLM_MAX_INPUT_CHARS */
  maxInputChars: number;
  /** LLM_MAX_OUTPUT_TOKENS */
  maxOutputTokens: number;
  /** LLM_TIMEOUT_MS */
  timeoutMs: number;
  /** OLLAMA_NUM_CTX (요약과 같은 값 — Ollama 가 다른 컨텍스트 크기로 모델을 다시 올리지 않도록) */
  ollamaNumCtx: number;
  anthropicEffort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  anthropicServerFallbacks: boolean;
  /** OLLAMA_EMBED_MODEL (report.embed_model 과 글자 그대로 비교) */
  embedModel: string;
}

export interface QaAnswerContext {
  db: Db;
  llm: LlmWorkerDeps;
  /** 생략 시 dispatchStructuredGenerate (테스트는 가짜를 주입한다) */
  generate?: StructuredGenerateFn;
  /** 생략 시 embedOllama (테스트는 FakeFetch 또는 가짜를 주입한다) */
  embed?: EmbedFn;
  clock: Clock;
  logger: Logger;
  signal?: AbortSignal;
  cfg: QaWorkerConfig;
}

export type QaAnswerOutcome =
  | 'skipped'
  | 'disabled'
  | 'config_failed'
  | 'context_budget_too_small'
  | 'report_not_ready'
  | 'cap_exceeded'
  | 'embedding_failed'
  | 'claim_lost'
  | 'failed'
  | 'ready'
  | 'no_evidence'
  | 'validation_failed'
  | 'persist_skipped';

/** 예약 트랜잭션에서 질문이 더 이상 generating 이 아니거나 이미 호출이 연결된 경우 (롤백용) */
class QaClaimLostError extends Error {
  constructor() {
    super('qa claim lost');
    this.name = 'QaClaimLostError';
  }
}

/** 저장 트랜잭션 시점에 질문이 더 이상 generating 이 아닌 경우 (롤백용) */
class QaNotGeneratingError extends Error {
  constructor() {
    super('qa question not generating');
    this.name = 'QaNotGeneratingError';
  }
}

/** 질문을 generating 에서 failed / cap_exceeded 로 (조건부) */
async function finishGenerating(
  db: DbOrTx,
  questionId: number,
  status: 'failed' | 'cap_exceeded',
  fields: {
    errorClass: QaErrorCode | null;
    provider: string | null;
    model: string | null;
    embedModel?: string | null;
    now: Date;
  },
): Promise<void> {
  await db.execute(sql`
    UPDATE qa_question
    SET status = ${status}, error_class = ${fields.errorClass}, provider = ${fields.provider},
        model_requested = ${fields.model}, embed_model = coalesce(${fields.embedModel ?? null}, embed_model),
        completed_at = ${fields.now}
    WHERE id = ${questionId} AND status = 'generating'
  `);
}

/** 외부가 알려 준 문자열(모델 이름·중단 사유)의 길이를 제한하고 저장 가능한 문자열로 정리한다 */
function clip(value: string | null | undefined): string | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  const out = sanitizeStoredText(value.slice(0, REPORTED_TEXT_MAX));
  return out.length > 0 ? out : null;
}

/** 응답 모델 이름은 외부 입력이므로 형식이 맞지 않으면 요청한 모델 이름을 쓴다 (요약과 같은 규칙) */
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

/** 임베딩 오류 → 고정 코드 */
function embedErrorCode(err: unknown): QaErrorCode {
  const { code } = classifyLlmError(err);
  if (code === 'model_not_found') return 'embedding_model_missing';
  if (code === 'invalid_response') return 'embedding_invalid_response';
  return 'embedding_unavailable';
}

function outputEnvelope(text: string, validation: QaValidation, retrieval: RetrievalStats) {
  return {
    v: 1,
    text: sanitizeStoredText(text.slice(0, OUTPUT_RAW_MAX_CHARS)),
    validation: {
      droppedCitations: validation.kind === 'validation_failed' ? 0 : validation.droppedCitations,
      droppedStatements: validation.kind === 'validation_failed' ? 0 : validation.droppedStatements,
      numberWarnings: validation.kind === 'ready' ? validation.numberWarnings : 0,
      failure: validation.kind === 'ready' ? null : validation.code,
    },
    retrieval: {
      used: retrieval.used,
      vector: retrieval.vector,
      keyword: retrieval.keyword,
      keywords: retrieval.keywords,
    },
  };
}

/** 오늘(KST) qa_answer 호출 수 */
async function countQaCallsToday(db: DbOrTx, now: Date): Promise<number> {
  const res = await db.execute(sql`
    SELECT count(*)::int AS n FROM llm_call
    WHERE kst_date = ${toKstDate(now)}::date AND purpose = 'qa_answer'
  `);
  return Number((res.rows[0] as { n?: unknown } | undefined)?.n ?? 0);
}

export async function runQaAnswer(
  ctx: QaAnswerContext,
  questionId: number,
): Promise<QaAnswerOutcome> {
  const { db, clock, logger, cfg } = ctx;

  // 1) 클레임
  const claimRes = await db.execute(sql`
    UPDATE qa_question
    SET status = 'generating', started_at = ${clock.now()}, error_class = NULL
    WHERE id = ${questionId} AND status = 'queued'
    RETURNING report_id, question
  `);
  const claimed = claimRes.rows[0] as { report_id: number | string; question: string } | undefined;
  if (!claimed) {
    logger.info('qa.skip', { questionId });
    return 'skipped';
  }
  const reportId = Number(claimed.report_id);
  const question = claimed.question;

  // 2) 생성 시점의 실제 제공자
  const effective = await readEffectiveProvider(db, cfg.envProvider);
  const provider = effective.provider;
  if (provider === 'none') {
    await finishGenerating(db, questionId, 'failed', {
      errorClass: 'llm_disabled',
      provider: null,
      model: null,
      now: clock.now(),
    });
    logger.info('qa.disabled', { questionId });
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
      await finishGenerating(db, questionId, 'failed', {
        errorClass: resolved.code,
        provider,
        model: resolved.model,
        now: clock.now(),
      });
      logger.warn('qa.config_failed', { questionId, provider, errorCode: resolved.code });
      return 'config_failed';
    }
    model = resolved.model;
    apiKey = resolved.apiKey;
  }

  // 2b) 발췌 예산 확인 (임베딩 전에 — 설정 문제를 report_not_ready 로 오인하지 않게)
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
  const budget = contextBudget(maxChars, buildQuestionBlock(question).length);
  if (budget < QA_MIN_CONTEXT_CHARS) {
    await finishGenerating(db, questionId, 'failed', {
      errorClass: 'context_budget_too_small',
      provider,
      model,
      now: clock.now(),
    });
    logger.warn('qa.context_budget_too_small', {
      questionId,
      provider,
      budget,
      minBudget: QA_MIN_CONTEXT_CHARS,
    });
    return 'context_budget_too_small';
  }

  // 3) 보고서 확인 (질문 이후 대체·재색인·임베딩 모델 변경 — S6, S11)
  const reportRes = await db.execute(sql`
    SELECT r.rcept_no, r.fiscal_period, r.is_current, r.index_status, r.embed_model
    FROM report r WHERE r.id = ${reportId}
  `);
  const rep = reportRes.rows[0] as
    | {
        rcept_no: string;
        fiscal_period: string;
        is_current: boolean;
        index_status: string;
        embed_model: string | null;
      }
    | undefined;
  if (
    !rep ||
    !rep.is_current ||
    rep.index_status !== 'ready' ||
    rep.embed_model !== cfg.embedModel
  ) {
    await finishGenerating(db, questionId, 'failed', {
      errorClass: 'report_not_ready',
      provider,
      model,
      now: clock.now(),
    });
    logger.warn('qa.report_not_ready', { questionId, reportId });
    return 'report_not_ready';
  }
  const rceptNo = rep.rcept_no;
  // D7 연도 검사용 사업연도 ("2025.12" → "2025")와 월·일 검사용 사업기간 ("2025.12" → 12월 31일, ADR-083)
  const fiscalYear = typeof rep.fiscal_period === 'string' ? rep.fiscal_period.slice(0, 4) : null;
  const fiscalPeriod = typeof rep.fiscal_period === 'string' ? rep.fiscal_period : null;

  // 4) 상한 사전 확인 (잠금 없음 — 임베딩 GPU 작업을 아낀다)
  if ((await countQaCallsToday(db, clock.now())) >= cfg.dailyCap) {
    await finishGenerating(db, questionId, 'cap_exceeded', {
      errorClass: null,
      provider,
      model,
      now: clock.now(),
    });
    logger.warn('qa.cap_exceeded', { questionId, dailyCap: cfg.dailyCap, stage: 'precheck' });
    return 'cap_exceeded';
  }

  // 5) 질문 임베딩 1회
  const embed = ctx.embed ?? embedOllama;
  const embedStarted = clock.now();
  let vector: number[];
  try {
    const res = await embed(
      {
        fetch: ctx.llm.fetch,
        baseUrl: ctx.llm.ollamaBaseUrl,
        model: cfg.embedModel,
        signal: ctx.signal,
      },
      [question],
    );
    const v = res.vectors[0];
    if (!v) throw new Error('임베딩 결과가 비어 있습니다.');
    vector = v;
  } catch (err) {
    const aborted = ctx.signal?.aborted === true;
    const code: QaErrorCode = aborted ? 'aborted' : embedErrorCode(err);
    try {
      await finishGenerating(db, questionId, 'failed', {
        errorClass: code,
        provider,
        model,
        embedModel: cfg.embedModel,
        now: clock.now(),
      });
    } catch (writeErr) {
      // 취소 중 기록 실패는 스케줄러 정리(lease_expired)가 맡는다
      if (!aborted) throw writeErr;
      logger.warn('qa.abort_write_failed', { questionId, err: writeErr });
    }
    const { httpStatus } = classifyLlmError(err);
    logger.warn('qa.embedding_failed', { questionId, errorCode: code, httpStatus });
    if (aborted) throw new Error(LLM_JOB_ABORTED_MESSAGE);
    return 'embedding_failed';
  }
  const embedMs = clock.now().getTime() - embedStarted.getTime();

  // 6) 검색 → 프롬프트 (예산은 2b 에서 계산했다)
  const keywords = extractKeywords(question);
  const retrieval = await retrieveContext(db, {
    reportId,
    rceptNo,
    embedModel: cfg.embedModel,
    vector,
    keywords,
    budget,
  });
  if (retrieval.excerpts.length === 0) {
    // 예산 초과로 빠진 후보가 있으면 설정 문제다 (블록 하나가 예산보다 큼 — 2b 를 통과한 중간 크기 예산)
    if (retrieval.budgetSkipped > 0) {
      await finishGenerating(db, questionId, 'failed', {
        errorClass: 'context_budget_too_small',
        provider,
        model,
        embedModel: cfg.embedModel,
        now: clock.now(),
      });
      logger.warn('qa.context_budget_too_small', {
        questionId,
        provider,
        budget,
        stage: 'retrieval',
        fused: retrieval.fused,
        budgetSkipped: retrieval.budgetSkipped,
      });
      return 'context_budget_too_small';
    }
    await finishGenerating(db, questionId, 'failed', {
      errorClass: 'report_not_ready',
      provider,
      model,
      embedModel: cfg.embedModel,
      now: clock.now(),
    });
    logger.warn('qa.report_not_ready', {
      questionId,
      reportId,
      stage: 'retrieval',
      fused: retrieval.fused,
      budgetSkipped: 0,
    });
    return 'report_not_ready';
  }
  const input = buildQaInput(question, retrieval.excerpts);

  // 7) 예약 트랜잭션: 상한 재확인 → llm_call(pending) → 질문에 연결
  const reservedAt = clock.now();
  let reservation: { kind: 'ok'; callId: number } | { kind: 'cap' };
  try {
    reservation = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${QA_CAP_LOCK}))`);
      if ((await countQaCallsToday(tx, reservedAt)) >= cfg.dailyCap) {
        await finishGenerating(tx, questionId, 'cap_exceeded', {
          errorClass: null,
          provider,
          model,
          embedModel: cfg.embedModel,
          now: reservedAt,
        });
        return { kind: 'cap' as const };
      }
      const inserted = await tx.execute(sql`
        INSERT INTO llm_call (called_at, kst_date, purpose, rcept_no, provider, model, status)
        VALUES (${reservedAt}, ${toKstDate(reservedAt)}::date, 'qa_answer', ${rceptNo}, ${provider}, ${model}, 'pending')
        RETURNING id
      `);
      const callId = Number((inserted.rows[0] as { id: number | string }).id);
      const linked = await tx.execute(sql`
        UPDATE qa_question
        SET llm_call_id = ${callId}, provider = ${provider}, model_requested = ${model},
            prompt_version = ${QA_PROMPT_VERSION}, embed_model = ${cfg.embedModel},
            input_chars = ${input.inputChars}, context_chunks = ${retrieval.excerpts.length}
        WHERE id = ${questionId} AND status = 'generating' AND llm_call_id IS NULL
        RETURNING id
      `);
      if (linked.rows.length === 0) throw new QaClaimLostError();
      return { kind: 'ok' as const, callId };
    });
  } catch (err) {
    if (err instanceof QaClaimLostError) {
      logger.info('qa.claim_lost', { questionId });
      return 'claim_lost';
    }
    throw err;
  }
  if (reservation.kind === 'cap') {
    logger.warn('qa.cap_exceeded', { questionId, dailyCap: cfg.dailyCap, stage: 'reservation' });
    return 'cap_exceeded';
  }
  const callId = reservation.callId;

  // 8) 제공자 요청 1회
  const generate = ctx.generate ?? dispatchStructuredGenerate;
  const started = clock.now();
  let result: StructuredGenerateResult;
  try {
    result = await generate({
      provider,
      model,
      apiKey,
      system: QA_SYSTEM_PROMPT,
      user: input.user,
      schema: QA_JSON_SCHEMA,
      schemaName: QA_SCHEMA_NAME,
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
    const code: QaErrorCode = aborted ? 'aborted' : classifyLlmError(err).code;
    if (!aborted) logVendorError(logger, provider, classifyLlmError(err), err);
    const now = clock.now();
    try {
      // 잠금 순서: llm_call → qa_question (스윕과 같다)
      await db.transaction(async (tx) => {
        await tx.execute(sql`
          UPDATE llm_call SET status = 'failed', error_class = ${code}
          WHERE id = ${callId} AND status = 'pending'
        `);
        await tx.execute(sql`
          UPDATE qa_question SET status = 'failed', error_class = ${code}, completed_at = ${now}
          WHERE id = ${questionId} AND status = 'generating'
        `);
      });
    } catch (writeErr) {
      if (!aborted) throw writeErr;
      logger.warn('qa.abort_write_failed', { questionId, err: writeErr });
    }
    logger.warn('qa.failed', {
      questionId,
      provider,
      errorCode: code,
      durationMs: clock.now().getTime() - started.getTime(),
    });
    if (aborted) throw new Error(LLM_JOB_ABORTED_MESSAGE);
    return 'failed';
  }

  // 9) 응답을 받았으므로 호출은 성공 (검증 실패여도)
  const inputTokens = intOrNull(result.inputTokens);
  const outputTokens = intOrNull(result.outputTokens);
  const modelUsed = sanitizeModelUsed(provider, result.modelUsed, model);
  const stopReason = clip(result.stopReason);
  await db.execute(sql`
    UPDATE llm_call
    SET status = 'succeeded', input_tokens = ${inputTokens},
        output_tokens = ${outputTokens}, error_class = NULL
    WHERE id = ${callId} AND status = 'pending'
  `);

  // 10) 검증 + D7 → 11) 저장
  const validation = validateQaOutput(result.text, stopReason, input.includedParagraphs, {
    question,
    fiscalYear,
    fiscalPeriod,
  });
  const envelope = JSON.stringify(outputEnvelope(result.text, validation, retrieval.stats));
  const status = validation.kind;
  const errorClass = validation.kind === 'ready' ? null : validation.code;
  const droppedCitations =
    validation.kind === 'validation_failed' ? 0 : validation.droppedCitations;
  const droppedStatements =
    validation.kind === 'validation_failed' ? 0 : validation.droppedStatements;
  const now = clock.now();
  try {
    await db.transaction(async (tx) => {
      // 잠금 순서: qa_question → qa_answer → citation (삭제 API 와 같다)
      const locked = await tx.execute(sql`
        SELECT id FROM qa_question WHERE id = ${questionId} FOR UPDATE
      `);
      if (locked.rows.length === 0) throw new QaNotGeneratingError();
      // 이전 문장의 인용(소유자 FK 없음)을 먼저 지우고 문장을 지운다 (방어적)
      await tx.execute(sql`
        DELETE FROM citation
        WHERE owner_type = 'qa_answer'
          AND owner_id IN (SELECT id FROM qa_answer WHERE question_id = ${questionId})
      `);
      await tx.execute(sql`DELETE FROM qa_answer WHERE question_id = ${questionId}`);
      if (validation.kind === 'ready') {
        for (const [i, s] of validation.statements.entries()) {
          const [row] = await tx
            .insert(qaAnswer)
            .values({ questionId, seq: i + 1, text: s.text, numberWarning: s.numberWarning })
            .returning({ id: qaAnswer.id });
          await tx.insert(citation).values(
            s.citations.map((c) => ({
              ownerType: 'qa_answer' as const,
              ownerId: row!.id,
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
        UPDATE qa_question
        SET status = ${status}, model_used = ${modelUsed}, input_tokens = ${inputTokens},
            output_tokens = ${outputTokens}, stop_reason = ${stopReason},
            dropped_statements = ${droppedStatements}, dropped_citations = ${droppedCitations},
            output_raw = ${envelope}::jsonb, error_class = ${errorClass}, completed_at = ${now}
        WHERE id = ${questionId} AND status = 'generating'
        RETURNING id
      `);
      if (updated.rows.length === 0) throw new QaNotGeneratingError();
    });
  } catch (err) {
    if (err instanceof QaNotGeneratingError) {
      // 스케줄러가 이미 정리(lease_expired)했다. 결과는 버린다
      logger.warn('qa.persist_skipped', { questionId });
      return 'persist_skipped';
    }
    // DB 오류 문구에는 매개변수(문장·인용·응답 원문)가 실릴 수 있으므로 코드와 오류 이름만 남기고 고정 문구로 던진다
    logger.error('qa.persist_failed', {
      questionId,
      code: dbErrorCode(err),
      errName: errorName(err),
    });
    throw new Error(PERSIST_FAILED_MESSAGE);
  }

  logger.info('qa.finished', {
    questionId,
    reportId,
    provider,
    status,
    errorCode: errorClass,
    statements: validation.kind === 'ready' ? validation.statements.length : 0,
    numberWarnings: validation.kind === 'ready' ? validation.numberWarnings : 0,
    droppedCitations,
    droppedStatements,
    contextChunks: retrieval.excerpts.length,
    contextChars: retrieval.contextChars,
    inputChars: input.inputChars,
    keywords: keywords.length,
    vectorCandidates: retrieval.stats.vector,
    keywordCandidates: retrieval.stats.keyword,
    embedMs,
    vectorMs: retrieval.stats.vectorMs,
    keywordMs: retrieval.stats.keywordMs,
    durationMs: clock.now().getTime() - started.getTime(),
  });
  return status;
}

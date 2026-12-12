// P2-M4 Q&A E2E 시드: 사업보고서·질문·답변·인용·LLM 호출 원장을 테스트 DB 에 직접 넣는다.
// E2E 에는 워커가 없으므로 상태 전이(대기 → 완료)도 SQL 로 흉내 낸다 (실제 Ollama·LLM·OpenDART 호출 없음).
// 워커 모듈(tests/support/qa.ts)은 import 하지 않는다 (별칭·FakeClock 의존). CHECK 제약을 지키지 못하면 시드가 바로 실패한다.
import { sql } from 'drizzle-orm';
import type { Db } from '../../../src/db/client';
import { citation, llmCall } from '../../../src/db/schema/summaries';
import { qaAnswer, qaQuestion, type QaQuestionStatusValue } from '../../../src/db/schema/qa';
import type { ReportIndexStatus } from '../../../src/db/schema/reports';
import { LNF, addFiling, rno } from './feed-data';
import { resetLlmData } from './llm-data';
import { seedDocument } from './summary-data';

/** XSS 시험 문자열 (질문·문장·인용문에 넣는다) */
export const QA_XSS =
  '<script>window.__xss=1</script><img src=x onerror=window.__xss=2><svg onload=window.__xss=3>';
/** 공백 없는 긴 토큰 (375px 가로 스크롤 점검용, 문장 길이 상한 300자 아래) */
export const LONG_TOKEN = 'A1B2C3D4E5'.repeat(26); // 260자
/** 관리자 전용 값 (방문자 HTML·RSC 페이로드에 나타나면 안 된다) */
export const QA_ADMIN_ERROR_CODE = 'embedding_unavailable';
export const QA_ADMIN_INPUT_TOKENS = 987_654;
export const QA_ADMIN_OUTPUT_TOKENS = 123_456;

const MAIN = (rceptNo: string) => `${rceptNo}.xml`;

/** KST 기준 오늘 날짜 'YYYY-MM-DD' (서버의 toKstDate 와 같은 달력) */
export function kstToday(now = new Date()): string {
  return new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
}

/** 질문·답변·인용·보고서·청크·LLM 설정/원장을 모두 비운다 (resetStatusData 는 보고서를 CASCADE 로 함께 비운다) */
export async function resetQaData(db: Db): Promise<void> {
  await db.execute(
    sql`TRUNCATE TABLE citation, qa_answer, qa_question, report_chunk, report, llm_call RESTART IDENTITY CASCADE`,
  );
  await resetLlmData(db);
}

export const DEFAULT_PARAGRAPHS = [
  { kind: 'heading' as const, text: 'II. 사업의 내용' },
  {
    kind: 'para' as const,
    text: '당사의 2025년 매출액은 1,234억원이며 전년 대비 12% 증가하였습니다.',
  },
  {
    kind: 'para' as const,
    text: '주요 원재료인 니켈의 가격은 톤당 1만 6천 달러 수준에서 등락하였습니다.',
  },
];

export interface SeededReport {
  reportId: number;
  rceptNo: string;
  fileName: string;
  corpCode: string;
  fiscalPeriod: string;
}

let reportSeq = 0;

/**
 * 사업보고서 1개: 공시(origin='report_discovery') + 원문(문서·파일·문단) + report 행.
 * ready 가 아니면 색인 메타데이터(chunk_count 등)를 넣지 않는다 (report_ready_chk).
 */
export async function seedQaReport(
  db: Db,
  o: {
    corpCode?: string;
    corpName?: string;
    fiscalPeriod?: string;
    indexStatus?: ReportIndexStatus;
    rceptNo?: string;
    isCurrent?: boolean;
    paragraphs?: Array<{ kind?: 'heading' | 'para' | 'table_row'; text: string }>;
  } = {},
): Promise<SeededReport> {
  const corpCode = o.corpCode ?? LNF.code;
  const fiscalPeriod = o.fiscalPeriod ?? '2025.12';
  const indexStatus = o.indexStatus ?? 'ready';
  const rceptNo = o.rceptNo ?? rno('2026-03-10', 900 + reportSeq++);
  await addFiling(db, {
    rceptNo,
    corpCode,
    corpName: o.corpName ?? LNF.name,
    reportNm: `사업보고서 (${fiscalPeriod})`,
    rceptDt: '2026-03-10',
    isBackfill: true,
  });
  await db.execute(sql`UPDATE filing SET origin = 'report_discovery' WHERE rcept_no = ${rceptNo}`);
  const fileName = MAIN(rceptNo);
  await seedDocument(db, rceptNo, 'fetched', [
    { fileName, paragraphs: o.paragraphs ?? DEFAULT_PARAGRAPHS },
  ]);
  const ready = indexStatus === 'ready';
  const res = await db.execute(sql`
    INSERT INTO report (rcept_no, corp_code, fiscal_period, is_current, index_status,
                        discovered_at, updated_at, superseded_at,
                        chunk_count, chunker_version, embed_model, indexed_at)
    VALUES (${rceptNo}, ${corpCode}, ${fiscalPeriod}, ${o.isCurrent ?? true}, ${indexStatus},
            now(), now(), ${o.isCurrent === false ? sql`now()` : sql`NULL`},
            ${ready ? 1 : null}, ${ready ? 1 : null}, ${ready ? 'bge-m3' : null},
            ${ready ? sql`now()` : sql`NULL`})
    RETURNING id`);
  const reportId = Number((res.rows[0] as { id: number | string }).id);
  return { reportId, rceptNo, fileName, corpCode, fiscalPeriod };
}

export interface SeedStatement {
  text: string;
  numberWarning?: boolean;
  /** 인용: 문단 id(p00001 …)와 그 문단 안의 인용 구절 */
  citations: Array<{ paraId: string; quote: string }>;
}

export interface SeedQuestionOptions {
  reportId: number;
  question: string;
  status: QaQuestionStatusValue;
  /** failed·validation_failed·no_evidence 의 error_class (관리자 전용 표시) */
  errorClass?: string | null;
  statements?: SeedStatement[];
  droppedStatements?: number;
  droppedCitations?: number;
  inputTokens?: number;
  outputTokens?: number;
  provider?: string;
  modelUsed?: string;
  createdAt?: Date;
  /** ready 의 생성 시각 (completed_at) */
  completedAt?: Date;
}

/** 이 상태는 제공자 응답이 있어야 하므로 llm_call 행이 반드시 있다 (qa_question_call_chk) */
const NEEDS_CALL = new Set<QaQuestionStatusValue>(['ready', 'no_evidence', 'validation_failed']);
const TERMINAL = new Set<QaQuestionStatusValue>([
  'ready',
  'no_evidence',
  'validation_failed',
  'cap_exceeded',
  'failed',
]);

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

async function reportRceptNo(d: Db | Tx, reportId: number): Promise<string> {
  const res = await d.execute(sql`SELECT rcept_no FROM report WHERE id = ${reportId}`);
  const row = res.rows[0] as { rcept_no: string } | undefined;
  if (!row) throw new Error(`보고서 ${reportId} 가 없습니다`);
  return row.rcept_no.trim();
}

/** qa_answer 행과 인용(owner_type 'qa_answer')을 넣는다. 인용 ID 를 문장 순서대로 돌려준다 */
async function writeAnswers(
  d: Db | Tx,
  questionId: number,
  rceptNo: string,
  statements: SeedStatement[],
): Promise<{ answerIds: number[]; citationIds: number[][] }> {
  const answerIds: number[] = [];
  const citationIds: number[][] = [];
  for (const [i, st] of statements.entries()) {
    const [a] = await d
      .insert(qaAnswer)
      .values({
        questionId,
        seq: i + 1,
        text: st.text,
        numberWarning: st.numberWarning ?? false,
      })
      .returning({ id: qaAnswer.id });
    answerIds.push(a!.id);
    const ids: number[] = [];
    for (const c of st.citations) {
      const para = await d.execute(sql`
        SELECT file_name, text FROM document_paragraph
        WHERE rcept_no = ${rceptNo} AND para_id = ${c.paraId}`);
      const row = para.rows[0] as { file_name: string; text: string } | undefined;
      if (!row) throw new Error(`문단 ${c.paraId} 가 없습니다`);
      const start = row.text.indexOf(c.quote);
      if (start < 0) throw new Error(`문단 ${c.paraId} 에 인용 구절이 없습니다: ${c.quote}`);
      const [cr] = await d
        .insert(citation)
        .values({
          ownerType: 'qa_answer',
          ownerId: a!.id,
          rceptNo,
          fileName: row.file_name,
          paraId: c.paraId,
          charStart: start,
          charEnd: start + c.quote.length,
          quote: c.quote,
        })
        .returning({ id: citation.id });
      ids.push(cr!.id);
    }
    citationIds.push(ids);
  }
  return { answerIds, citationIds };
}

async function insertCall(
  d: Db | Tx,
  o: { rceptNo: string; provider: string; model: string; failed?: boolean; at?: Date },
): Promise<number> {
  const at = o.at ?? new Date();
  const [row] = await d
    .insert(llmCall)
    .values({
      calledAt: at,
      kstDate: kstToday(at),
      purpose: 'qa_answer',
      rceptNo: o.rceptNo,
      provider: o.provider,
      model: o.model,
      status: o.failed ? 'failed' : 'succeeded',
      inputTokens: o.failed ? null : QA_ADMIN_INPUT_TOKENS,
      outputTokens: o.failed ? null : QA_ADMIN_OUTPUT_TOKENS,
    })
    .returning({ id: llmCall.id });
  return row!.id;
}

/**
 * 질문 1건 (모든 상태). 터미널 상태는 completed_at, 대기 이외는 started_at 을 채우고 필요한 llm_call 행을 만든다.
 * 질문 ID 와 문장별 인용 ID 를 돌려준다
 */
export async function seedQaQuestion(
  db: Db,
  o: SeedQuestionOptions,
): Promise<{ questionId: number; answerIds: number[]; citationIds: number[][] }> {
  const rceptNo = await reportRceptNo(db, o.reportId);
  const provider = o.provider ?? 'ollama';
  const modelUsed = o.modelUsed ?? 'qwen3:8b';
  const createdAt = o.createdAt ?? new Date(Date.now() - 60_000);
  const terminal = TERMINAL.has(o.status);
  const ran = o.status !== 'queued';
  return db.transaction(async (tx) => {
    const llmCallId = NEEDS_CALL.has(o.status)
      ? await insertCall(tx, { rceptNo, provider, model: modelUsed })
      : null;
    const [q] = await tx
      .insert(qaQuestion)
      .values({
        reportId: o.reportId,
        question: o.question,
        status: o.status,
        errorClass: o.errorClass ?? null,
        provider: ran && o.status !== 'cap_exceeded' ? provider : null,
        modelUsed: ran && o.status !== 'cap_exceeded' ? modelUsed : null,
        promptVersion: ran && o.status !== 'cap_exceeded' ? 'report-qa@1' : null,
        llmCallId,
        contextChunks: ran && o.status !== 'cap_exceeded' ? 6 : null,
        inputChars: ran && o.status !== 'cap_exceeded' ? 4321 : null,
        inputTokens: o.inputTokens ?? (llmCallId === null ? null : QA_ADMIN_INPUT_TOKENS),
        outputTokens: o.outputTokens ?? (llmCallId === null ? null : QA_ADMIN_OUTPUT_TOKENS),
        droppedStatements: o.droppedStatements ?? 0,
        droppedCitations: o.droppedCitations ?? 0,
        createdAt,
        startedAt: ran ? new Date(createdAt.getTime() + 1_000) : null,
        completedAt: terminal ? (o.completedAt ?? new Date(createdAt.getTime() + 30_000)) : null,
      })
      .returning({ id: qaQuestion.id });
    const written =
      o.status === 'ready' && (o.statements?.length ?? 0) > 0
        ? await writeAnswers(tx, q!.id, rceptNo, o.statements!)
        : { answerIds: [], citationIds: [] };
    return { questionId: q!.id, ...written };
  });
}

export type QaOutcome =
  | { status: 'ready'; statements: SeedStatement[]; partial?: boolean }
  | { status: 'no_evidence' }
  | { status: 'validation_failed' }
  | { status: 'failed'; errorClass?: string }
  | { status: 'cap_exceeded' };

/**
 * 대기 중 질문을 워커처럼 끝낸다 (한 트랜잭션): llm_call 삽입 → 질문 상태·완료 시각 갱신 → ready 면 문장·인용 삽입.
 * 열려 있는 화면의 폴링(router.refresh)이 이 변화를 읽는다
 */
export async function completeQaQuestion(
  db: Db,
  questionId: number,
  outcome: QaOutcome,
): Promise<{ answerIds: number[]; citationIds: number[][] }> {
  return db.transaction(async (tx) => {
    const res = await tx.execute(sql`
      SELECT q.report_id, r.rcept_no FROM qa_question q JOIN report r ON r.id = q.report_id
      WHERE q.id = ${questionId} FOR UPDATE OF q`);
    const row = res.rows[0] as { report_id: number | string; rcept_no: string } | undefined;
    if (!row) throw new Error(`질문 ${questionId} 가 없습니다`);
    const rceptNo = row.rcept_no.trim();
    const needsCall = NEEDS_CALL.has(outcome.status);
    const llmCallId = needsCall
      ? await insertCall(tx, { rceptNo, provider: 'ollama', model: 'qwen3:8b' })
      : null;
    const errorClass =
      outcome.status === 'failed'
        ? (outcome.errorClass ?? QA_ADMIN_ERROR_CODE)
        : outcome.status === 'validation_failed'
          ? 'schema_mismatch'
          : outcome.status === 'no_evidence'
            ? 'model_no_evidence'
            : null;
    await tx.execute(sql`
      UPDATE qa_question SET
        status = ${outcome.status},
        error_class = ${errorClass},
        llm_call_id = ${llmCallId},
        provider = ${outcome.status === 'cap_exceeded' ? null : 'ollama'},
        model_used = ${outcome.status === 'cap_exceeded' ? null : 'qwen3:8b'},
        prompt_version = ${outcome.status === 'cap_exceeded' ? null : 'report-qa@1'},
        started_at = coalesce(started_at, now()),
        dropped_statements = ${outcome.status === 'ready' && outcome.partial ? 1 : 0},
        completed_at = now()
      WHERE id = ${questionId}`);
    if (outcome.status !== 'ready') return { answerIds: [], citationIds: [] };
    return writeAnswers(tx, questionId, rceptNo, outcome.statements);
  });
}

/** 대기 중 질문의 상태를 queued ↔ generating 으로 바꾼다 (삭제 409 시나리오) */
export async function setQaStatus(
  db: Db,
  questionId: number,
  status: 'queued' | 'generating',
): Promise<void> {
  await db.execute(sql`
    UPDATE qa_question SET status = ${status},
      started_at = ${status === 'generating' ? sql`now()` : sql`NULL`}
    WHERE id = ${questionId}`);
}

/** 오늘(KST) Q&A 호출 원장 n 건 (일일 상한 경고 시나리오) */
export async function addQaLlmCalls(db: Db, n: number): Promise<void> {
  if (n <= 0) return;
  const day = kstToday();
  await db.execute(sql`
    INSERT INTO llm_call (called_at, kst_date, purpose, rcept_no, provider, model, status)
    SELECT now(), ${day}::date, 'qa_answer', NULL, 'ollama', 'qwen3:8b', 'succeeded'
    FROM generate_series(1, ${n})`);
}

/** 오늘(KST) 요약 호출 원장 n 건 (/status 라벨 구분 시나리오). rcept_no 는 요약 호출당 유일해야 한다 */
export async function addSummaryLlmCalls(db: Db, n: number): Promise<void> {
  const day = kstToday();
  for (let i = 0; i < n; i++) {
    await db.execute(sql`
      INSERT INTO llm_call (called_at, kst_date, purpose, rcept_no, provider, model, status)
      VALUES (now(), ${day}::date, 'filing_summary', ${rno('2026-02-20', 700 + i)}, 'ollama', 'qwen3:8b', 'succeeded')`);
  }
}

export async function qaQuestionCount(db: Db, where = sql`TRUE`): Promise<number> {
  const res = await db.execute(sql`SELECT count(*)::int AS n FROM qa_question WHERE ${where}`);
  return Number((res.rows[0] as { n: number }).n);
}

export async function qaScalar(db: Db, query: ReturnType<typeof sql>): Promise<number> {
  const res = await db.execute(query);
  return Number((res.rows[0] as { n: number | string }).n);
}

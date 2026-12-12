// 읽기 모델: 사업보고서 Q&A 질문 이력·상세·관리자 질문 화면 상태 (P2-M3 백엔드, 화면은 P2-M4).
// - 질문과 답변은 모두에게 공개한다 (D1). 이력은 최신 질문 먼저(id DESC), QA_PAGE_SIZE 개씩.
// - 진단 정보(error_class·토큰·입력 크기·발췌 수·버린 수·시작 시각)는 관리자(includeAdminDetails)에게만 채운다.
//   방문자 요청에서는 그 열을 SELECT 하지 않고 admin = null 이다 (ADR-047, 쿼리 단계에서 감춘다).
// - output_raw(모델 원시 응답 봉투)는 어떤 쿼리도 읽지 않는다. 일부 제외(partial)는 dropped_* 정수 열로 계산한다.
// - 답변 문장·인용은 ready 일 때만 읽는다 (seq 순, 인용은 id 순).
// - 웹 프로세스는 DB 만 읽는다 (외부 호출 없음). 질문·답변 텍스트는 화면에서 텍스트 노드로만 그린다.

import 'server-only';
import { sql } from 'drizzle-orm';
import { toKstDate } from '@/core/shared/kst';
import { readEffectiveProvider } from '@/core/llm-settings/repository';
import type { DbOrTx } from '@/db/client';
import {
  QA_PAGE_SIZE,
  QA_STATUS_LABELS,
  qaErrorLabel,
  type CitationDTO,
  type QaAskStateDTO,
  type QaHistoryPage,
  type QaQuestionDTO,
  type QaQuestionStatus,
  type QaQuestionSummaryDTO,
  type QaReportOptionDTO,
  type QaStatementDTO,
  type ReportIndexStatus,
} from '../contracts';
import { getServerDeps } from '../deps';
import { toIso } from './feed';
import type { AdminDetailsOptions } from './status';

const VISITOR: AdminDetailsOptions = { includeAdminDetails: false };

const QA_STATUS_SET = new Set<string>(Object.keys(QA_STATUS_LABELS));
const INDEX_STATUS_SET = new Set<string>([
  'waiting_source',
  'queued',
  'indexing',
  'ready',
  'failed',
]);

/** 알 수 없는 상태 값은 failed 로 본다 (CHECK 가 있으므로 실제로는 일어나지 않는다) */
const toQaStatus = (v: string): QaQuestionStatus =>
  QA_STATUS_SET.has(v) ? (v as QaQuestionStatus) : 'failed';

const intOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

/** 질문 목록·상세의 공개 열 (방문자·관리자 공통) */
const PUBLIC_COLUMNS = sql`
  q.id, q.report_id, q.question, q.status, q.created_at, q.completed_at,
  r.corp_code, r.fiscal_period, r.rcept_no,
  coalesce(c.corp_name, r.corp_code) AS corp_name
`;

interface PublicRow {
  id: number | string;
  report_id: number | string;
  question: string;
  status: string;
  created_at: Date | string;
  completed_at: Date | string | null;
  corp_code: string;
  fiscal_period: string;
  rcept_no: string;
  corp_name: string;
}

function toSummary(r: PublicRow): QaQuestionSummaryDTO {
  const status = toQaStatus(r.status);
  return {
    id: Number(r.id),
    reportId: Number(r.report_id),
    corpCode: r.corp_code.trim(),
    corpName: r.corp_name,
    fiscalPeriod: r.fiscal_period.trim(),
    rceptNo: r.rcept_no.trim(),
    question: r.question,
    status,
    label: QA_STATUS_LABELS[status],
    createdAt: toIso(r.created_at) ?? '',
    completedAt: toIso(r.completed_at),
  };
}

/** 질문 이력 (RSC 에서 호출). page 는 1부터, 범위를 넘으면 빈 items */
export async function getQaQuestions(
  q: { page?: number } = {},
  db?: DbOrTx,
): Promise<QaHistoryPage> {
  const d = db ?? getServerDeps().db;
  const page = Number.isInteger(q.page) && (q.page as number) >= 1 ? (q.page as number) : 1;
  const offset = (page - 1) * QA_PAGE_SIZE;
  const [rowsRes, totalRes] = await Promise.all([
    d.execute(sql`
      SELECT ${PUBLIC_COLUMNS}
      FROM qa_question q
      JOIN report r ON r.id = q.report_id
      LEFT JOIN corp c ON c.corp_code = r.corp_code
      ORDER BY q.id DESC
      LIMIT ${QA_PAGE_SIZE} OFFSET ${offset}
    `),
    d.execute(sql`SELECT count(*)::int AS n FROM qa_question`),
  ]);
  return {
    items: (rowsRes.rows as unknown as PublicRow[]).map(toSummary),
    page,
    pageSize: QA_PAGE_SIZE,
    total: Number((totalRes.rows[0] as { n?: unknown } | undefined)?.n ?? 0),
  };
}

/** ready 질문의 답변 문장(seq 순)과 인용(id 순) */
async function loadStatements(d: DbOrTx, questionId: number): Promise<QaStatementDTO[]> {
  const stRes = await d.execute(sql`
    SELECT id, text, number_warning FROM qa_answer WHERE question_id = ${questionId} ORDER BY seq
  `);
  const rows = stRes.rows as Array<{ id: number | string; text: string; number_warning: boolean }>;
  if (rows.length === 0) return [];
  const ids = rows.map((r) => Number(r.id));
  const citesRes = await d.execute(sql`
    SELECT id, owner_id, file_name, para_id, quote
    FROM citation
    WHERE owner_type = 'qa_answer'
      AND owner_id IN (${sql.join(
        ids.map((id) => sql`${id}`),
        sql`, `,
      )})
    ORDER BY owner_id, id
  `);
  const byOwner = new Map<number, CitationDTO[]>();
  for (const c of citesRes.rows as Array<{
    id: number | string;
    owner_id: number | string;
    file_name: string;
    para_id: string;
    quote: string;
  }>) {
    const owner = Number(c.owner_id);
    const list = byOwner.get(owner) ?? [];
    list.push({ id: Number(c.id), fileName: c.file_name, paraId: c.para_id, quote: c.quote });
    byOwner.set(owner, list);
  }
  return rows.map((r) => ({
    text: r.text,
    numberWarning: r.number_warning === true,
    citations: byOwner.get(Number(r.id)) ?? [],
  }));
}

interface DetailRow extends PublicRow {
  provider: string | null;
  model_used: string | null;
  prompt_version: string | null;
  partial: boolean;
}

interface AdminRow {
  error_class: string | null;
  input_tokens: number | string | null;
  output_tokens: number | string | null;
  context_chunks: number | string | null;
  input_chars: number | string | null;
  dropped_citations: number | string;
  dropped_statements: number | string;
  started_at: Date | string | null;
}

/**
 * 질문 1건 상세. id 가 양의 안전 정수가 아니거나 질문이 없으면 null.
 * 관리자 진단 열은 includeAdminDetails 일 때만 별도 문장으로 읽는다 (방문자 SQL 에는 나타나지 않는다)
 */
export async function getQaQuestion(
  id: number,
  opts: AdminDetailsOptions = VISITOR,
  db?: DbOrTx,
): Promise<QaQuestionDTO | null> {
  if (!Number.isSafeInteger(id) || id < 1) return null;
  const d = db ?? getServerDeps().db;
  const res = await d.execute(sql`
    SELECT ${PUBLIC_COLUMNS},
           q.provider, q.model_used, q.prompt_version,
           (q.status = 'ready' AND (q.dropped_citations > 0 OR q.dropped_statements > 0)) AS partial
    FROM qa_question q
    JOIN report r ON r.id = q.report_id
    LEFT JOIN corp c ON c.corp_code = r.corp_code
    WHERE q.id = ${id}
  `);
  const row = res.rows[0] as unknown as DetailRow | undefined;
  if (!row) return null;
  const summary = toSummary(row);
  const ready = summary.status === 'ready';
  const statements = ready ? await loadStatements(d, summary.id) : [];

  let admin: QaQuestionDTO['admin'] = null;
  if (opts.includeAdminDetails) {
    const adminRes = await d.execute(sql`
      SELECT error_class, input_tokens, output_tokens, context_chunks, input_chars,
             dropped_citations, dropped_statements, started_at
      FROM qa_question WHERE id = ${id}
    `);
    const a = adminRes.rows[0] as unknown as AdminRow | undefined;
    if (a) {
      admin = {
        errorCode: a.error_class,
        errorLabel: qaErrorLabel(a.error_class),
        inputTokens: intOrNull(a.input_tokens),
        outputTokens: intOrNull(a.output_tokens),
        contextChunks: intOrNull(a.context_chunks),
        inputChars: intOrNull(a.input_chars),
        droppedCitations: Number(a.dropped_citations),
        droppedStatements: Number(a.dropped_statements),
        startedAt: toIso(a.started_at),
      };
    }
  }

  return {
    ...summary,
    statements,
    partial: row.partial === true,
    noEvidence: summary.status === 'no_evidence',
    provider: row.provider,
    modelUsed: row.model_used,
    promptVersion: row.prompt_version,
    generatedAt: ready ? summary.completedAt : null,
    admin,
  };
}

/**
 * 관리자 질문 화면 상태 (관리자 페이지 전용). 현재 버전 사업보고서 목록(회사명 → 사업연도 최신 순),
 * 실제 제공자 사용 여부, 대기 중 질문 id, 오늘(KST) Q&A 호출 수와 상한
 */
export async function getQaAskState(db?: DbOrTx): Promise<QaAskStateDTO> {
  const deps = getServerDeps();
  const d = db ?? deps.db;
  const env = deps.commonEnv();
  const now = deps.clock.now();
  const [reportsRes, effective, pendingRes, callsRes] = await Promise.all([
    d.execute(sql`
      SELECT r.id, r.corp_code, r.fiscal_period, r.rcept_no, r.index_status, r.is_current,
             coalesce(c.corp_name, r.corp_code) AS corp_name,
             EXISTS (
               SELECT 1 FROM workspace_member wm
               WHERE wm.corp_code = r.corp_code AND wm.effective_from <= ${now}::timestamptz
                 AND (wm.effective_to IS NULL OR ${now}::timestamptz < wm.effective_to)
             ) AS is_active
      FROM report r
      LEFT JOIN corp c ON c.corp_code = r.corp_code
      WHERE r.is_current
      ORDER BY coalesce(c.corp_name, r.corp_code), r.fiscal_period DESC, r.id DESC
    `),
    readEffectiveProvider(d, env.LLM_PROVIDER),
    d.execute(sql`
      SELECT id FROM qa_question WHERE status IN ('queued', 'generating') ORDER BY id LIMIT 1
    `),
    d.execute(sql`
      SELECT count(*)::int AS n FROM llm_call
      WHERE kst_date = ${toKstDate(now)}::date AND purpose = 'qa_answer'
    `),
  ]);
  const reports = (
    reportsRes.rows as Array<{
      id: number | string;
      corp_code: string;
      fiscal_period: string;
      rcept_no: string;
      index_status: string;
      is_current: boolean;
      corp_name: string;
      is_active: boolean;
    }>
  ).map((r): QaReportOptionDTO => ({
    reportId: Number(r.id),
    corpCode: r.corp_code.trim(),
    corpName: r.corp_name,
    fiscalPeriod: r.fiscal_period.trim(),
    rceptNo: r.rcept_no.trim(),
    indexStatus: (INDEX_STATUS_SET.has(r.index_status)
      ? r.index_status
      : 'failed') as ReportIndexStatus,
    askable: r.is_current === true && r.index_status === 'ready',
    isFormer: r.is_active !== true,
  }));
  const pending = pendingRes.rows[0] as { id: number | string } | undefined;
  return {
    reports,
    providerEnabled: effective.provider !== 'none',
    pendingQuestionId: pending ? Number(pending.id) : null,
    callsToday: Number((callsRes.rows[0] as { n?: unknown } | undefined)?.n ?? 0),
    dailyCap: env.QA_DAILY_CAP,
  };
}

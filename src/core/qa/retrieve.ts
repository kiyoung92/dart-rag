// 사업보고서 Q&A 검색 (워커 전용, P2-M3 — PD-26).
// - 두 다리 모두 보고서 1건 범위다: c.report_id = $reportId 와 현재·ready 보고서 조인 (P2-12).
//   대체된 ready 보고서도 청크가 남아 있으므로 조인 조건이 반드시 필요하다.
//   · 벡터 다리: 정확 검색 ORDER BY embedding <=> $vec LIMIT 50 (PK 접두 스캔, ANN 인덱스 없음 — ADR-054)
//   · 키워드 다리: 키워드마다 k <% body (pg_trgm GIN, 기본 word_similarity_threshold) 로 걸러 word_similarity 합 상위 50.
//     임계값 미만 키워드는 점수에 들어가지 않는다 (스파이크의 전수 합과 조금 다름, P2-M5 에서 재평가)
// - RRF(k=60) 결합 후 상위 QA_RESOLVE_CANDIDATES 개 청크의 문단을 PK((rcept_no, file_name, para_id))로 다시 읽는다.
//   para_id = paraIdOf(seq) 이므로 seq 범위를 TS 에서 para_id 목록으로 바꾼다 (seq 인덱스·문자열 범위 불필요).
//   키는 file_name[]·para_id[] 두 배열로 묶어 unnest 로 조인한다 (문단 수와 무관하게 바인드 매개변수 수가 일정).
// - 결합 순서대로 발췌를 채운다: 앞 발췌에 들어간 문단은 빼고(조각 청크는 원래 문단 전체를 한 번만 가져온다),
//   남은 예산에 들어가면 넣고 아니면 건너뛴다. 최대 QA_TOP_K 개.
// - 로그·오류에 질문·본문을 넣지 않는다 (호출부가 건수·시간만 남긴다).

import { sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client';
import { paraIdOf } from '../documents/extract';
import {
  DOCUMENT_WRAPPER_CHARS,
  excerptBlockChars,
  type QaExcerpt,
  type QaExcerptParagraph,
} from './prompt';
import { fuseRrf } from './rrf';

/** 다리별 후보 수 */
export const QA_CANDIDATES_PER_LEG = 50;
/** 프롬프트에 넣는 최대 발췌(청크) 수 */
export const QA_TOP_K = 12;
/** 발췌 글자 예산 상한 */
export const QA_CONTEXT_MAX_CHARS = 12_000;
/** 문단을 다시 읽는 결합 상위 청크 수 (2 × QA_TOP_K) */
export const QA_RESOLVE_CANDIDATES = 24;
/**
 * 발췌 예산 최소값 (글자). 이보다 작으면 청크(약 1,000자 + 머리 줄) 하나도 들어가기 어려워
 * 모든 질문이 발췌 0개로 끝나므로, 임베딩 전에 failed(context_budget_too_small) 로 끝낸다 (answer.ts 2b).
 * 기본 설정(OLLAMA_NUM_CTX 32768, LLM_MAX_INPUT_CHARS 30000)에서는 예산이 QA_CONTEXT_MAX_CHARS 이므로 해당 없다.
 * 이 값 이상이어도 블록(머리 줄 + 원 문단 전체, 최대 약 2,300자)이 모두 예산을 넘으면 발췌 0개가 될 수 있다 —
 * 그때는 buildExcerpts 의 budgetSkipped 로 구분해 같은 코드로 끝낸다 (answer.ts 6)
 */
export const QA_MIN_CONTEXT_CHARS = 1_000;

export interface RetrievalStats {
  /** 벡터 다리 후보 수 */
  vector: number;
  /** 키워드 다리 후보 수 */
  keyword: number;
  /** 키워드 수 */
  keywords: number;
  /** 프롬프트에 들어간 chunk_no (발췌 순서) */
  used: number[];
  vectorMs: number;
  keywordMs: number;
}

export interface RetrievalResult {
  excerpts: QaExcerpt[];
  /** 발췌 블록 글자 수 합 */
  contextChars: number;
  /** 결합(RRF) 후보 수 */
  fused: number;
  /** 예산 초과로만 건너뛴 후보 수 (발췌 0개의 원인 구분용) */
  budgetSkipped: number;
  stats: RetrievalStats;
}

const vecLiteral = (v: readonly number[]) => `[${v.join(',')}]`;

/** 벡터 다리: 코사인 거리 정확 검색 상위 50 (chunk_no 순위 목록) */
export async function vectorLeg(
  db: DbOrTx,
  reportId: number,
  embedModel: string,
  vector: readonly number[],
): Promise<number[]> {
  const res = await db.execute(sql`
    SELECT c.chunk_no FROM report_chunk c
    JOIN report r ON r.id = c.report_id AND r.is_current AND r.index_status = 'ready'
    WHERE c.report_id = ${reportId} AND c.embedding IS NOT NULL AND c.embedding_model = ${embedModel}
    ORDER BY c.embedding <=> ${vecLiteral(vector)}::vector, c.chunk_no
    LIMIT ${QA_CANDIDATES_PER_LEG}
  `);
  return (res.rows as Array<{ chunk_no: number | string }>).map((r) => Number(r.chunk_no));
}

/** 키워드 다리: pg_trgm <% (GIN) 로 거른 word_similarity 합 상위 50. 키워드가 없으면 빈 목록 */
export async function keywordLeg(
  db: DbOrTx,
  reportId: number,
  keywords: readonly string[],
): Promise<number[]> {
  if (keywords.length === 0) return [];
  const kws = sql`ARRAY[${sql.join(
    keywords.map((k) => sql`${k}`),
    sql`, `,
  )}]::text[]`;
  const res = await db.execute(sql`
    SELECT c.chunk_no, sum(word_similarity(k.k, c.body)) AS s
    FROM report_chunk c
    JOIN report r ON r.id = c.report_id AND r.is_current AND r.index_status = 'ready'
    JOIN unnest(${kws}) AS k(k) ON k.k <% c.body
    WHERE c.report_id = ${reportId}
    GROUP BY c.chunk_no
    ORDER BY s DESC, c.chunk_no
    LIMIT ${QA_CANDIDATES_PER_LEG}
  `);
  return (res.rows as Array<{ chunk_no: number | string }>).map((r) => Number(r.chunk_no));
}

interface ChunkMeta {
  chunkNo: number;
  fileName: string;
  startSeq: number;
  endSeq: number;
  headingPath: string[];
  tableContext: string | null;
}

/** 청크 메타데이터와 그 문단들을 읽는다 (보고서 범위, PK 조회) */
async function loadCandidates(
  db: DbOrTx,
  reportId: number,
  rceptNo: string,
  chunkNos: readonly number[],
): Promise<{
  metas: Map<number, ChunkMeta>;
  paragraphs: Map<string, QaExcerptParagraph & { seq: number }>;
}> {
  const metas = new Map<number, ChunkMeta>();
  const paragraphs = new Map<string, QaExcerptParagraph & { seq: number }>();
  if (chunkNos.length === 0) return { metas, paragraphs };
  const metaRes = await db.execute(sql`
    SELECT chunk_no, file_name, start_seq, end_seq, heading_path, table_context
    FROM report_chunk
    WHERE report_id = ${reportId}
      AND chunk_no IN (${sql.join(
        chunkNos.map((n) => sql`${n}`),
        sql`, `,
      )})
  `);
  for (const r of metaRes.rows as Array<{
    chunk_no: number | string;
    file_name: string;
    start_seq: number | string;
    end_seq: number | string;
    heading_path: string[] | null;
    table_context: string | null;
  }>) {
    metas.set(Number(r.chunk_no), {
      chunkNo: Number(r.chunk_no),
      fileName: r.file_name,
      startSeq: Number(r.start_seq),
      endSeq: Number(r.end_seq),
      headingPath: Array.isArray(r.heading_path) ? r.heading_path : [],
      tableContext: r.table_context,
    });
  }
  const fileNames: string[] = [];
  const paraIds: string[] = [];
  const seen = new Set<string>();
  for (const m of metas.values()) {
    for (let seq = m.startSeq; seq <= m.endSeq; seq++) {
      const paraId = paraIdOf(seq);
      const key = `${m.fileName}\u0000${paraId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      fileNames.push(m.fileName);
      paraIds.push(paraId);
    }
  }
  if (fileNames.length === 0) return { metas, paragraphs };
  // 두 배열을 같은 순서로 펼친다 (unnest 다중 인자는 위치별로 짝을 맞춘다). 매개변수 3개로 고정.
  // sql.param 으로 감싸야 배열이 "(a, b, …)" 목록으로 펼쳐지지 않고 text[] 값 하나로 바인드된다
  const paraRes = await db.execute(sql`
    SELECT p.file_name, p.para_id, p.seq, p.text, f.seq AS file_seq
    FROM unnest(${sql.param(fileNames)}::text[], ${sql.param(paraIds)}::text[]) AS k(file_name, para_id)
    JOIN document_paragraph p
      ON p.rcept_no = ${rceptNo} AND p.file_name = k.file_name AND p.para_id = k.para_id
    JOIN document_file f ON f.rcept_no = p.rcept_no AND f.file_name = p.file_name
  `);
  for (const r of paraRes.rows as Array<{
    file_name: string;
    para_id: string;
    seq: number | string;
    text: string;
    file_seq: number | string;
  }>) {
    paragraphs.set(`${r.file_name}\u0000${r.para_id}`, {
      fileName: r.file_name,
      fileSeq: Number(r.file_seq),
      paraId: r.para_id,
      seq: Number(r.seq),
      text: r.text,
    });
  }
  return { metas, paragraphs };
}

/**
 * 결합 순위대로 발췌를 채운다 (순수 함수에 가까운 단계, DB 는 loadCandidates 만).
 * budget 은 발췌 블록 글자 수 합의 상한이다. budgetSkipped 는 블록이 남은 예산을 넘어서만 건너뛴 후보 수다
 * (메타·문단이 없거나 새 문단이 없어 건너뛴 후보는 세지 않는다)
 */
export async function buildExcerpts(
  db: DbOrTx,
  input: { reportId: number; rceptNo: string; fused: readonly number[]; budget: number },
): Promise<{ excerpts: QaExcerpt[]; contextChars: number; budgetSkipped: number }> {
  const candidates = input.fused.slice(0, QA_RESOLVE_CANDIDATES);
  const { metas, paragraphs } = await loadCandidates(db, input.reportId, input.rceptNo, candidates);
  const excerpts: QaExcerpt[] = [];
  const included = new Set<string>();
  let chars = 0;
  let budgetSkipped = 0;
  for (const chunkNo of candidates) {
    if (excerpts.length >= QA_TOP_K) break;
    const meta = metas.get(chunkNo);
    if (!meta) continue;
    const paras: QaExcerptParagraph[] = [];
    const keys: string[] = [];
    for (let seq = meta.startSeq; seq <= meta.endSeq; seq++) {
      const key = `${meta.fileName}\u0000${paraIdOf(seq)}`;
      if (included.has(key)) continue;
      const p = paragraphs.get(key);
      if (!p) continue;
      paras.push({ fileName: p.fileName, fileSeq: p.fileSeq, paraId: p.paraId, text: p.text });
      keys.push(key);
    }
    // 새 문단이 없으면(앞 발췌가 이미 담음 — 같은 문단의 다른 조각 등) 발췌를 만들지 않는다
    if (paras.length === 0) continue;
    const excerpt: QaExcerpt = {
      chunkNo,
      headingPath: meta.headingPath,
      tableContext: meta.tableContext,
      paragraphs: paras,
    };
    const blockChars = excerptBlockChars(excerpts.length + 1, excerpt);
    if (chars + blockChars > input.budget) {
      budgetSkipped++;
      continue;
    }
    excerpts.push(excerpt);
    for (const k of keys) included.add(k);
    chars += blockChars;
  }
  return { excerpts, contextChars: chars, budgetSkipped };
}

/**
 * 발췌 예산: min(QA_CONTEXT_MAX_CHARS, maxChars − 질문 블록 − 256 − 문서 블록 고정 글자).
 * maxChars 는 요약과 같은 식 (Ollama 는 num_ctx − 출력 토큰 − 1024 로 더 줄인다)
 */
export function contextBudget(maxChars: number, questionBlockChars: number): number {
  return Math.max(
    0,
    Math.min(QA_CONTEXT_MAX_CHARS, maxChars - questionBlockChars - 256 - DOCUMENT_WRAPPER_CHARS),
  );
}

/** 검색 전체: 두 다리 → RRF → 발췌 채우기 */
export async function retrieveContext(
  db: DbOrTx,
  input: {
    reportId: number;
    rceptNo: string;
    embedModel: string;
    vector: readonly number[];
    keywords: readonly string[];
    budget: number;
  },
  now: () => number = () => performance.now(),
): Promise<RetrievalResult> {
  const t0 = now();
  const vec = await vectorLeg(db, input.reportId, input.embedModel, input.vector);
  const t1 = now();
  const kw = await keywordLeg(db, input.reportId, input.keywords);
  const t2 = now();
  const fused = fuseRrf(vec, kw);
  const { excerpts, contextChars, budgetSkipped } = await buildExcerpts(db, {
    reportId: input.reportId,
    rceptNo: input.rceptNo,
    fused,
    budget: input.budget,
  });
  return {
    excerpts,
    contextChars,
    fused: fused.length,
    budgetSkipped,
    stats: {
      vector: vec.length,
      keyword: kw.length,
      keywords: input.keywords.length,
      used: excerpts.map((e) => e.chunkNo),
      vectorMs: Math.round(t1 - t0),
      keywordMs: Math.round(t2 - t1),
    },
  };
}

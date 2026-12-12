// 읽기 모델: 원문 뷰어 /filings/{rceptNo}/source?cite={citationId}&file={fileName} (M5, 공개 — P9, ADR-012).
// - rceptNo 가 14자리 숫자가 아니거나 공시가 없으면 null (페이지는 404)
// - 원문이 수집되었으면(fetched) 파일 목록(seq 순)과, 선택한 파일 1개의 문단을 돌려준다 (P7)
//   선택 순서: cite(이 공시의 요약·Q&A 답변 인용일 때만) → file(허용 형식 + 실제 존재) → 첫 파일
// - M6 (ADR-050, 보안 F2·DB 3): 파일이 길면 SOURCE_VIEWER_MAX_PARAGRAPHS / SOURCE_VIEWER_MAX_CHARS 안에서
//   인용 문단(없으면 첫 문단)을 포함하는 연속 구간만 읽는다. 먼저 문단 길이만 읽고(텍스트 컬럼을 읽지 않음)
//   구간을 계산한 뒤, 그 구간의 텍스트만 읽는다. 길이는 char_end - char_start 로 구한다
//   (EXTRACTOR_VERSION 1 에서는 항상 length(text) 와 같다)
// - highlight: cite 가 이 공시의 요약(summary_bullet) 또는 사업보고서 Q&A 답변(qa_answer, P2-M3) 인용이고, 그 문단이 있고, 0 ≤ char_start < char_end ≤ 문단 길이일 때만.
//   다른 공시의 인용·없는 인용이면 하이라이트 없이 보여 준다 (오류 아님, M5-25)
// - 원문이 수집되지 않았으면 상태만 (files·paragraphs 는 빈 배열)
// - 웹 프로세스는 DB 만 읽는다 (외부 호출 없음). 문단 텍스트는 화면에서 텍스트 노드로만 그린다

import 'server-only';
import { sql } from 'drizzle-orm';
import { normalizeReportName } from '@/core/classify/normalize';
import type { DbOrTx } from '@/db/client';
import { dartViewerUrl } from '@/lib/dart-viewer';
import type { ParagraphKind, SourceDTO } from '../contracts';
import { getServerDeps } from '../deps';
import { toSourceStatus } from './filing';
import { computeParagraphWindow } from './source-window';

/**
 * 뷰어 1회 응답에 담는 최대 문단 수·글자 수 (ADR-050).
 * 한글 약 3 B/글자 × (HTML + RSC 데이터) 2배 ≈ 1.5 MB + 문단당 마크업 약 0.3 KB × 1500 ≈ 0.45 MB → 약 2 MB 이하
 */
export const SOURCE_VIEWER_MAX_PARAGRAPHS = 1500;
export const SOURCE_VIEWER_MAX_CHARS = 250_000;

const RCEPT_NO_RE = /^[0-9]{14}$/;
/** 원문 파일 이름 허용 형식 (워커의 ZIP 엔트리 이름 규칙과 같다) */
export const SOURCE_FILE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
const PARAGRAPH_KINDS = new Set<string>(['heading', 'para', 'table_row']);

export interface SourceOptions {
  /** 파일 이름 (허용 형식이 아니거나 없는 파일이면 무시) */
  file?: string | null;
  /** 인용 ID (양의 정수가 아니면 무시) */
  cite?: number | null;
}

function isSafeFileName(name: string | null | undefined): name is string {
  return typeof name === 'string' && SOURCE_FILE_NAME_RE.test(name) && !name.includes('..');
}

const EMPTY_WINDOW: SourceDTO['paragraphWindow'] = { truncated: false, shown: 0, total: 0 };

/**
 * 원문 뷰어 페이지 제목용 보고서명 (generateMetadata 전용, 코드 F1).
 * 공시 1행만 읽는다. rceptNo 가 형식에 맞지 않거나 공시가 없으면 null
 */
export async function getSourceTitle(
  rceptNo: string,
  db?: DbOrTx,
): Promise<{ reportNm: string } | null> {
  if (!RCEPT_NO_RE.test(rceptNo)) return null;
  const d = db ?? getServerDeps().db;
  const res = await d.execute(sql`SELECT report_nm FROM filing WHERE rcept_no = ${rceptNo}`);
  const row = res.rows[0] as { report_nm: string } | undefined;
  return row ? { reportNm: normalizeReportName(row.report_nm).display } : null;
}

export async function getSource(
  rceptNo: string,
  opts: SourceOptions = {},
  db?: DbOrTx,
): Promise<SourceDTO | null> {
  if (!RCEPT_NO_RE.test(rceptNo)) return null;
  const deps = getServerDeps();
  const d = db ?? deps.db;
  const env = deps.commonEnv();

  const filingRes = await d.execute(sql`
    SELECT coalesce(c.corp_name, f.corp_name) AS corp_name, f.report_nm, doc.status AS document_status
    FROM filing f
    LEFT JOIN corp c ON c.corp_code = f.corp_code
    LEFT JOIN filing_document doc ON doc.rcept_no = f.rcept_no
    WHERE f.rcept_no = ${rceptNo}
  `);
  const filing = filingRes.rows[0] as
    { corp_name: string; report_nm: string; document_status: string | null } | undefined;
  if (!filing) return null;

  const status = toSourceStatus(filing.document_status);
  const base: SourceDTO = {
    rceptNo,
    corpName: filing.corp_name,
    reportNm: normalizeReportName(filing.report_nm).display,
    status,
    files: [],
    selectedFile: null,
    paragraphs: [],
    highlight: null,
    dartViewerUrl: dartViewerUrl(env.DART_VIEWER_URL_TEMPLATE, rceptNo),
    paragraphWindow: EMPTY_WINDOW,
  };
  if (status !== 'fetched') return base;

  const filesRes = await d.execute(sql`
    SELECT df.file_name, df.seq,
           (SELECT count(*)::int FROM document_paragraph p
            WHERE p.rcept_no = df.rcept_no AND p.file_name = df.file_name) AS paragraph_count
    FROM document_file df
    WHERE df.rcept_no = ${rceptNo}
    ORDER BY df.seq, df.file_name
  `);
  const files = (
    filesRes.rows as Array<{ file_name: string; seq: number | string; paragraph_count: unknown }>
  ).map((f) => ({
    fileName: f.file_name,
    seq: Number(f.seq),
    paragraphCount: Number(f.paragraph_count ?? 0),
  }));
  if (files.length === 0) return base;
  const fileNames = new Set(files.map((f) => f.fileName));

  // 인용: 이 공시(rcept_no)의 요약 인용 또는 Q&A 답변 인용일 때만 사용한다 (P2-M3)
  let cited: {
    id: number;
    fileName: string;
    paraId: string;
    charStart: number;
    charEnd: number;
  } | null = null;
  const cite = opts.cite;
  if (typeof cite === 'number' && Number.isSafeInteger(cite) && cite > 0) {
    const citeRes = await d.execute(sql`
      SELECT id, file_name, para_id, char_start, char_end
      FROM citation
      WHERE id = ${cite} AND owner_type IN ('summary_bullet', 'qa_answer') AND rcept_no = ${rceptNo}
    `);
    const c = citeRes.rows[0] as
      | {
          id: number | string;
          file_name: string;
          para_id: string;
          char_start: number | string;
          char_end: number | string;
        }
      | undefined;
    if (c && fileNames.has(c.file_name)) {
      cited = {
        id: Number(c.id),
        fileName: c.file_name,
        paraId: c.para_id,
        charStart: Number(c.char_start),
        charEnd: Number(c.char_end),
      };
    }
  }

  let selectedFile: string;
  if (cited) selectedFile = cited.fileName;
  else if (isSafeFileName(opts.file) && fileNames.has(opts.file)) selectedFile = opts.file;
  else selectedFile = files[0]!.fileName;

  // 1) 문단 길이만 읽어 표시 구간을 정한다 (텍스트 컬럼을 읽지 않음)
  const lenRes = await d.execute(sql`
    SELECT para_id, seq, (char_end - char_start) AS len
    FROM document_paragraph
    WHERE rcept_no = ${rceptNo} AND file_name = ${selectedFile}
    ORDER BY seq
  `);
  const lenRows = lenRes.rows as Array<{
    para_id: string;
    seq: number | string;
    len: number | string | null;
  }>;
  if (lenRows.length === 0) return { ...base, files, selectedFile };
  const anchor = cited ? lenRows.findIndex((r) => r.para_id === cited.paraId) : 0;
  const win = computeParagraphWindow(
    lenRows.map((r) => Number(r.len ?? 0)),
    anchor,
    { maxParagraphs: SOURCE_VIEWER_MAX_PARAGRAPHS, maxChars: SOURCE_VIEWER_MAX_CHARS },
  );
  const loSeq = Number(lenRows[win.lo]!.seq);
  const hiSeq = Number(lenRows[win.hi]!.seq);
  const total = lenRows.length;

  // 2) 구간의 텍스트만 읽는다
  const parasRes = await d.execute(sql`
    SELECT para_id, kind, text
    FROM document_paragraph
    WHERE rcept_no = ${rceptNo} AND file_name = ${selectedFile}
      AND seq BETWEEN ${loSeq} AND ${hiSeq}
    ORDER BY seq
  `);
  const shown = parasRes.rows.length;
  const paragraphs = (parasRes.rows as Array<{ para_id: string; kind: string; text: string }>)
    .filter((p) => PARAGRAPH_KINDS.has(p.kind))
    .map((p) => ({ paraId: p.para_id, kind: p.kind as ParagraphKind, text: p.text }));

  let highlight: SourceDTO['highlight'] = null;
  if (cited) {
    const target = paragraphs.find((p) => p.paraId === cited.paraId);
    if (
      target &&
      Number.isInteger(cited.charStart) &&
      Number.isInteger(cited.charEnd) &&
      cited.charStart >= 0 &&
      cited.charStart < cited.charEnd &&
      cited.charEnd <= target.text.length
    ) {
      highlight = {
        fileName: cited.fileName,
        paraId: cited.paraId,
        charStart: cited.charStart,
        charEnd: cited.charEnd,
        citationId: cited.id,
      };
    }
  }

  return {
    ...base,
    files,
    selectedFile,
    paragraphs,
    highlight,
    paragraphWindow: { truncated: shown < total, shown, total },
  };
}

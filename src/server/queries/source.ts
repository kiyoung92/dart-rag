// 읽기 모델: 원문 뷰어 /filings/{rceptNo}/source?cite={citationId}&file={fileName} (M5, 공개 — P9, ADR-012).
// - rceptNo 가 14자리 숫자가 아니거나 공시가 없으면 null (페이지는 404)
// - 원문이 수집되었으면(fetched) 파일 목록(seq 순)과, 선택한 파일 1개의 문단 전체를 돌려준다 (P7)
//   선택 순서: cite(이 공시의 요약 인용일 때만) → file(허용 형식 + 실제 존재) → 첫 파일
// - highlight: cite 가 이 공시의 요약 인용이고, 그 문단이 있고, 0 ≤ char_start < char_end ≤ 문단 길이일 때만.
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

  // 인용: 이 공시의 요약 인용일 때만 사용한다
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
      WHERE id = ${cite} AND owner_type = 'summary_bullet' AND rcept_no = ${rceptNo}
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

  const parasRes = await d.execute(sql`
    SELECT para_id, kind, text
    FROM document_paragraph
    WHERE rcept_no = ${rceptNo} AND file_name = ${selectedFile}
    ORDER BY seq
  `);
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

  return { ...base, files, selectedFile, paragraphs, highlight };
}

// 결정적 문단 추출기 v1 (워커 전용, ADR-043 후보).
// 같은 ZIP 바이트 + 같은 EXTRACTOR_VERSION 이면 항상 같은 행(para_id, 텍스트, 오프셋)을 만든다.
// - 디코딩: decodeDocumentBytes (UTF-8 우선, EUC-KR 폴백)
// - 파싱: htmlparser2 (HTML 모드, 태그 소문자화 — DART 의 대문자 태그도 같은 규칙으로 처리)
//   · 건너뛰는 하위 트리: head, style, script, meta, image, img
//     (htmlparser2 는 HTML 규칙대로 <image> 를 빈 요소 <img> 로 바꾸므로, 파싱 전에 DART 의 <IMAGE> 태그 이름을
//      dart-image 로 바꿔 하위 트리(<IMG> 파일명 등)를 통째로 건너뛴다)
//   · 블록 경계: p, div, br, li, title, cover-title, section-1..4, library, table-group, h1..h6, pgbrk
//   · 제목(heading): title, cover-title, h1..h6
//   · tr → table_row. 셀(td, th, te, tu — TE 는 TD 와 같다)을 각각 정규화하고 빈 셀은 버린 뒤 " | " 로 잇는다
//     (LLM 에 보내는 형식과 동일). 중첩 표의 행·셀은 바깥 셀의 텍스트에 이어 붙인다
//   · 그 밖의 텍스트 → para
// - 정규화: normalizeText (인용 검증기와 공유). 빈 문단은 버린다
// - 긴 문단: MAX_PARAGRAPH_CHARS 를 넘으면 한도 이하의 마지막 공백에서(없으면 한도에서) 잘라 같은 종류의 문단으로 나눈다
// - 파일 순서: 해제 크기 내림차순, 이름 오름차순 → seq 0..n (본문 우선)
// - 파일별: para_id = 'p' + 5자리 seq (0부터), 파일 텍스트 = 문단을 '\n' 으로 이은 것,
//   char_start/char_end = 파일 텍스트 안의 오프셋, char_count = 파일 텍스트 길이, text_sha256 = 파일 텍스트 해시,
//   section_path 는 v1 에서 비워 둔다

import { createHash } from 'node:crypto';
import { Parser } from 'htmlparser2';
import type { ParagraphKind } from '../../db/schema/documents';
import { decodeDocumentBytes, type DocumentEncoding } from './decode';
import { normalizeText } from './normalize';
import type { UnzippedEntry } from './unzip';

export const EXTRACTOR_VERSION = 1;

/** 문단 1개의 최대 글자 수 (넘으면 나눈다) */
export const MAX_PARAGRAPH_CHARS = 4000;

export type ExtractErrorCode = 'no_paragraphs' | 'too_many_paragraphs';

export class ExtractError extends Error {
  constructor(readonly code: ExtractErrorCode) {
    super(`원문 문단을 추출할 수 없습니다 (${code}).`);
    this.name = 'ExtractError';
  }
}

export interface ExtractedParagraph {
  paraId: string;
  seq: number;
  kind: ParagraphKind;
  text: string;
  charStart: number;
  charEnd: number;
}

export interface ExtractedFile {
  fileName: string;
  seq: number;
  encoding: DocumentEncoding;
  textSha256: string;
  charCount: number;
  paragraphs: ExtractedParagraph[];
}

export interface ExtractLimits {
  /** 문서 전체 문단 수 상한 (기본 20000) */
  maxParagraphs: number;
}

const SKIP_TAGS = new Set(['head', 'style', 'script', 'meta', 'dart-image', 'img']);
/** <IMAGE ...> / </IMAGE> 태그 이름 (대소문자 무시) */
const IMAGE_TAG_RE = /<(\/?)image(?=[\s/>])/gi;
const HEADING_TAGS = new Set(['title', 'cover-title', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const BLOCK_TAGS = new Set([
  'p',
  'div',
  'br',
  'li',
  'title',
  'cover-title',
  'section-1',
  'section-2',
  'section-3',
  'section-4',
  'library',
  'table-group',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'pgbrk',
]);
const CELL_TAGS = new Set(['td', 'th', 'te', 'tu']);

interface RawParagraph {
  kind: ParagraphKind;
  text: string;
}

/** 긴 문단을 한도 이하 조각으로 나눈다 (결정적) */
export function splitLongText(text: string, limit = MAX_PARAGRAPH_CHARS): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    const window = rest.slice(0, limit + 1);
    const space = window.lastIndexOf(' ');
    let cut: number;
    let skip: number;
    if (space > 0) {
      cut = space;
      skip = 1;
    } else {
      cut = limit;
      // 서로게이트 쌍을 가르지 않는다
      const code = rest.charCodeAt(cut - 1);
      if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
      skip = 0;
    }
    const head = rest.slice(0, cut).trim();
    if (head) parts.push(head);
    rest = rest.slice(cut + skip).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

export interface RawExtractOptions {
  /**
   * 이 파일에서 허용하는 최대 문단 수 (기본: 무제한). 넘으려는 순간 ExtractError('too_many_paragraphs') 로
   * 파싱을 멈춘다 (M6 보안 F1: 문단 배열을 끝까지 만든 뒤 검사하지 않음). 상한 이하 입력의 출력은 그대로다
   */
  maxParagraphs?: number;
}

/** 파일 1개의 텍스트에서 문단을 뽑는다 (정규화·분할 전 원시 순서) */
export function extractRawParagraphs(source: string, opts: RawExtractOptions = {}): RawParagraph[] {
  const budget = opts.maxParagraphs ?? Number.POSITIVE_INFINITY;
  const out: RawParagraph[] = [];
  const skipStack: string[] = [];
  let headingDepth = 0;
  let buf = '';
  /** 바깥 행 중첩 깊이 (1 = 최상위 행 안) */
  let rowDepth = 0;
  let cells: string[] = [];
  let cell: string | null = null;

  const push = (kind: ParagraphKind, raw: string) => {
    const text = normalizeText(raw);
    if (!text) return;
    for (const part of splitLongText(text)) {
      // htmlparser2 콜백은 동기라 여기서 던지면 parser.write 가 즉시 중단된다
      if (out.length >= budget) throw new ExtractError('too_many_paragraphs');
      out.push({ kind, text: part });
    }
  };
  const flush = () => {
    if (buf) push(headingDepth > 0 ? 'heading' : 'para', buf);
    buf = '';
  };
  const closeCell = () => {
    if (cell === null) return;
    const t = normalizeText(cell);
    if (t) cells.push(t);
    cell = null;
  };

  const parser = new Parser(
    {
      onopentag(name) {
        if (skipStack.length > 0 || SKIP_TAGS.has(name)) {
          skipStack.push(name);
          return;
        }
        if (name === 'tr') {
          if (rowDepth === 0) {
            flush();
            cells = [];
            cell = null;
          } else if (cell !== null) {
            cell += ' ';
          }
          rowDepth += 1;
          return;
        }
        if (rowDepth > 0) {
          if (rowDepth === 1 && CELL_TAGS.has(name)) {
            closeCell();
            cell = '';
          } else if (cell !== null) {
            // 셀 안의 블록·중첩 셀 경계는 공백 한 칸
            cell += ' ';
          }
          return;
        }
        if (HEADING_TAGS.has(name)) {
          flush();
          headingDepth += 1;
          return;
        }
        if (BLOCK_TAGS.has(name)) flush();
      },
      ontext(text) {
        if (skipStack.length > 0) return;
        if (rowDepth > 0) {
          cell = (cell ?? '') + text;
          return;
        }
        buf += text;
      },
      onclosetag(name) {
        if (skipStack.length > 0) {
          skipStack.pop();
          return;
        }
        if (name === 'tr') {
          if (rowDepth === 0) return;
          rowDepth -= 1;
          if (rowDepth === 0) {
            closeCell();
            const row = cells.join(' | ');
            if (row) push('table_row', row);
            cells = [];
          } else if (cell !== null) {
            cell += ' ';
          }
          return;
        }
        if (rowDepth > 0) {
          if (rowDepth === 1 && CELL_TAGS.has(name)) closeCell();
          else if (cell !== null) cell += ' ';
          return;
        }
        if (HEADING_TAGS.has(name)) {
          flush();
          if (headingDepth > 0) headingDepth -= 1;
          return;
        }
        if (BLOCK_TAGS.has(name)) flush();
      },
    },
    {
      decodeEntities: true,
      lowerCaseTags: true,
      lowerCaseAttributeNames: true,
      recognizeSelfClosing: true,
    },
  );
  parser.write(source.replace(IMAGE_TAG_RE, '<$1dart-image'));
  parser.end();
  // 닫히지 않은 행·문단 정리
  if (rowDepth > 0) {
    closeCell();
    const row = cells.join(' | ');
    if (row) push('table_row', row);
  }
  flush();
  return out;
}

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

/** para_id 형식: p + 5자리 (0부터) */
export function paraIdOf(seq: number): string {
  return `p${String(seq).padStart(5, '0')}`;
}

/** 해제된 엔트리들에서 파일·문단 행을 만든다. 문단이 하나도 없거나 상한을 넘으면 ExtractError */
export function extractDocument(
  entries: readonly UnzippedEntry[],
  limits: ExtractLimits,
): ExtractedFile[] {
  const ordered = [...entries].sort((a, b) => {
    if (b.bytes.byteLength !== a.bytes.byteLength) return b.bytes.byteLength - a.bytes.byteLength;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
  const files: ExtractedFile[] = [];
  let total = 0;
  ordered.forEach((entry, fileSeq) => {
    const decoded = decodeDocumentBytes(entry.bytes);
    // 남은 문단 예산 안에서만 추출한다 (넘으면 파싱 도중 중단). 아래 사후 검사는 방어용으로 남긴다
    const raw = extractRawParagraphs(decoded.text, {
      maxParagraphs: Math.max(0, limits.maxParagraphs - total),
    });
    total += raw.length;
    if (total > limits.maxParagraphs) throw new ExtractError('too_many_paragraphs');
    const paragraphs: ExtractedParagraph[] = [];
    let offset = 0;
    raw.forEach((p, i) => {
      if (i > 0) offset += 1; // '\n'
      paragraphs.push({
        paraId: paraIdOf(i),
        seq: i,
        kind: p.kind,
        text: p.text,
        charStart: offset,
        charEnd: offset + p.text.length,
      });
      offset += p.text.length;
    });
    const fileText = raw.map((p) => p.text).join('\n');
    files.push({
      fileName: entry.name,
      seq: fileSeq,
      encoding: decoded.encoding,
      textSha256: sha256(fileText),
      charCount: fileText.length,
      paragraphs,
    });
  });
  if (total === 0) throw new ExtractError('no_paragraphs');
  return files;
}

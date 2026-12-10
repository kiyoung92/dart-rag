// 사업보고서 청커 (P2-M2, 순수 함수·결정적, CHUNKER_VERSION = 1).
// P2-M0 스파이크(scripts/spikes/s6-report-qa.ts)의 문단 정렬 청크를 바탕으로 제목만 있는 청크를 줄이는 병합 규칙을 더했다.
// - 청크는 파일 1개 안의 연속된 문단 seq 범위다 (P2-4). 입력의 모든 문단은 정확히 1개 청크에 들어간다.
//   예외: CHUNK_MAX_CHARS 를 넘는 긴 문단은 조각으로 나뉘어 연속된 여러 청크에 들어간다 (조각 청크).
// - chunk_no 는 0부터 파일 순서(document_file.seq)를 따라 보고서 전체에서 이어진다.
// - 수준 1~3 제목(절 제목)은 새 청크를 시작한다. 단, 버퍼가 절 제목만 담고 있고 목표 안에 들어가면
//   이어지는 제목을 같은 버퍼에 붙이고(병합) 제목 경로를 현재 스택으로 갱신한다.
// - 절 제목만 담은 버퍼는 다음 본문 문단을 목표를 넘더라도 받는다 (제목만 있는 청크 방지).
//   합친 본문이 CHUNK_MAX_CHARS 를 넘으면 그 문단을 나눠 첫 조각만 제목과 합친다 (아래 긴 문단 규칙).
//   제목 버퍼가 너무 길어 첫 조각 여유가 CHUNK_TARGET_CHARS 보다 작으면 제목을 먼저 따로 내보낸다.
// - 긴 문단 규칙: 본문 문단(CHUNK_MAX_CHARS 를 넘는 절 제목도 본문으로 본다)이 들어갈 여유보다 길면
//   문장 경계(".", "?", "!" 뒤 공백, 줄바꿈)를 우선해 나누고, 없으면 공백, 그래도 없으면 글자 수로 자른다.
//   조각을 이으면 원래 문단과 글자 하나 다르지 않다. 조각마다 청크 1개이고 start_seq = end_seq = 그 문단 seq 다
//   (첫 조각은 앞의 제목 버퍼와 합쳐질 수 있다). 조각 청크 뒤에는 다른 문단을 붙이지 않는다.
// - 남을 수 있는 제목만 있는 청크: 목표를 넘는 제목 연속(목차 등), 파일 끝의 제목.
// - 크기 불변식: 모든 청크 body.length ≤ CHUNK_MAX_CHARS. 또 body.length ≤ CHUNK_TARGET_CHARS 이거나,
//   절 제목이 아닌 문단(또는 긴 문단의 조각)이 정확히 1개이고 그 앞에 병합된 절 제목만 있는 청크다.
//   매우 긴 절 제목(≤ CHUNK_MAX_CHARS) 1개만 담은 청크는 예외로 남을 수 있다.
//   buildEmbedText 길이 ≤ CHUNK_MAX_CHARS + 머리말(제목 경로 3×60자 + 괄호·구분자 8자, 표 맥락 80자 + 5자, 줄바꿈 2자) = 2,275자.
// - 알려진 한계: 주석 번호 제목("1. 일반적 사항")이 수준 2와 겹친다 (스파이크 §3).
// 이 모듈은 DB·외부 호출이 없다.

/** 청커 버전. 규칙을 바꾸면 올린다 (report.chunker_version 이 다르면 청크를 다시 만든다) */
export const CHUNKER_VERSION = 1;
/** 청크 본문 목표 글자 수 */
export const CHUNK_TARGET_CHARS = 1000;
/**
 * 청크 본문 최대 글자 수 (긴 문단은 이 길이 이하 조각으로 나눈다).
 * 실측(P2-M2 라이브 검증, Ollama 0.40.18 기본값): /api/embed 의 입력 1개당 실제 한도는 num_batch 2,048 토큰이고
 * 실제 보고서 1,153개 입력의 최대 토큰/글자 비는 0.756 이다 → 2,048 / 0.756 ≈ 2,700자.
 * 2,000자로 두면 제목 경로·표 맥락 머리말(최대 약 275자)을 붙여도 한도 안에 들어간다.
 */
export const CHUNK_MAX_CHARS = 2000;
/** 제목 경로 항목 1개의 최대 글자 수 */
export const HEADING_PATH_ITEM_MAX = 60;
/** 표 맥락(표 직전 일반 문단)의 최대 글자 수 */
export const TABLE_CONTEXT_MAX = 80;

export type ChunkParagraphKind = 'heading' | 'para' | 'table_row';

export interface ChunkInputParagraph {
  seq: number;
  paraId: string;
  kind: ChunkParagraphKind | string;
  text: string;
}

/** 청커 입력 파일 1개. 파일은 fileSeq 순서, 문단은 seq 순서로 정렬되어 있어야 한다 */
export interface ChunkInputFile {
  fileName: string;
  fileSeq: number;
  paragraphs: readonly ChunkInputParagraph[];
}

/** 저장 전 청크 (report_chunk 1행, 임베딩 제외) */
export interface ReportChunkDraft {
  chunkNo: number;
  fileName: string;
  startSeq: number;
  endSeq: number;
  headingPath: string[];
  tableContext: string | null;
  body: string;
}

/**
 * 제목 수준 추정 (스파이크와 같은 규칙).
 * - 1: "I. 회사의 개요" 처럼 로마 숫자 (DART 목차 1단계)
 * - 2: "1. 사업의 개요" 처럼 아라비아 숫자 + 마침표
 * - 3: "가. ..." 한글 자모 + 마침표
 * - 4: "(1) ...", "1) ..." 괄호 숫자
 * 추출기가 heading 으로 표시한 문단은 패턴이 없으면 수준 2로 본다.
 * 일반 문단(para)은 짧고(≤ 60자) 패턴이 맞을 때만 제목 후보로 본다. 표 행은 제목이 아니다.
 */
export function headingLevel(kind: string, text: string): number | null {
  if (kind === 'table_row') return null;
  const t = text.trim();
  let level: number | null = null;
  if (/^(?:[IVX]{1,5}|[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ]{1,2})\.\s*\S/.test(t)) level = 1;
  else if (/^\d{1,2}\.\s*\S/.test(t) && !/^\d{1,2}\.\d/.test(t)) level = 2;
  else if (/^[가-하]\.\s*\S/.test(t)) level = 3;
  else if (/^\(?\d{1,2}\)\s*\S/.test(t)) level = 4;
  if (kind === 'heading') return level ?? 2;
  if (level !== null && t.length <= 60 && !/[다요음]\.?$/.test(t)) return level;
  return null;
}

/** 수준 1~3 제목(절 제목)이면 그 수준, 아니면 null. CHUNK_MAX_CHARS 를 넘는 문단은 본문으로 본다 */
function sectionLevel(p: ChunkInputParagraph): number | null {
  if (p.text.length > CHUNK_MAX_CHARS) return null;
  const level = headingLevel(p.kind, p.text);
  return level !== null && level <= 3 ? level : null;
}

/** 문장 경계: 문장 끝 부호 뒤의 공백, 또는 줄바꿈 (경계는 공백·줄바꿈 바로 뒤) */
const SENTENCE_BOUNDARY = /[.?!。][^\S\n]+|\n+/g;
/** 공백 경계 (경계는 공백 바로 뒤) */
const SPACE_BOUNDARY = /\s+/g;

/** text 안에서 (min, max] 범위에 있는 마지막 경계 위치 (없으면 null) */
function lastBoundary(text: string, re: RegExp, min: number, max: number): number | null {
  let found: number | null = null;
  re.lastIndex = 0;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    const end = m.index + m[0].length;
    if (end > max) break;
    if (end > min) found = end;
  }
  return found;
}

/**
 * 긴 문단을 조각으로 나눈다. 첫 조각 ≤ firstMax, 나머지 조각 ≤ CHUNK_MAX_CHARS.
 * 자를 위치는 한도의 절반을 넘는 마지막 문장 경계 → 마지막 공백 경계 → 한도 위치 순서로 고른다.
 * 조각은 비어 있지 않고, 이으면 원문과 같다 (글자를 버리거나 더하지 않는다).
 */
export function splitLongText(text: string, firstMax = CHUNK_MAX_CHARS): string[] {
  const pieces: string[] = [];
  let rest = text;
  let limit = Math.max(1, Math.min(firstMax, CHUNK_MAX_CHARS));
  while (rest.length > limit) {
    const window = rest.slice(0, limit + 1);
    const half = Math.floor(limit / 2);
    let cut =
      lastBoundary(window, SENTENCE_BOUNDARY, half, limit) ??
      lastBoundary(window, SPACE_BOUNDARY, half, limit) ??
      limit;
    // 서로게이트 쌍 가운데를 자르지 않는다
    if (cut === limit && cut > 1 && /[\uD800-\uDBFF]/.test(rest.charAt(cut - 1))) cut -= 1;
    pieces.push(rest.slice(0, cut));
    rest = rest.slice(cut);
    limit = CHUNK_MAX_CHARS;
  }
  if (rest.length > 0) pieces.push(rest);
  return pieces;
}

interface Buffer {
  paras: ChunkInputParagraph[];
  chars: number;
  /** 절 제목이 아닌 문단 수 (0 이고 paras 가 있으면 제목만 있는 버퍼) */
  nonHeading: number;
  path: string[];
  ctx: string | null;
}

const emptyBuffer = (): Buffer => ({ paras: [], chars: 0, nonHeading: 0, path: [], ctx: null });

/** 버퍼가 비어 있지 않고 모든 문단이 절 제목인지 */
const headingOnly = (b: Buffer) => b.paras.length > 0 && b.nonHeading === 0;

/** 보고서 문단을 청크로 나눈다. 같은 입력이면 항상 같은 결과다 */
export function chunkReport(files: readonly ChunkInputFile[]): ReportChunkDraft[] {
  const chunks: ReportChunkDraft[] = [];
  for (const file of files) {
    const stack: Array<{ level: number; text: string }> = [];
    let lastPara: string | null = null;
    let cur = emptyBuffer();
    const snapshot = () => stack.map((s) => s.text);
    const flush = () => {
      if (cur.paras.length === 0) return;
      chunks.push({
        chunkNo: chunks.length,
        fileName: file.fileName,
        startSeq: cur.paras[0]!.seq,
        endSeq: cur.paras.at(-1)!.seq,
        headingPath: cur.path,
        tableContext: cur.ctx,
        body: cur.paras.map((p) => p.text).join('\n'),
      });
      cur = emptyBuffer();
    };
    /** 문단(또는 조각)을 버퍼에 붙인다 */
    const append = (p: ChunkInputParagraph, isHeading: boolean) => {
      if (cur.paras.length === 0) {
        cur.path = snapshot();
        cur.ctx =
          p.kind === 'table_row' && lastPara !== null ? lastPara.slice(0, TABLE_CONTEXT_MAX) : null;
      }
      cur.paras.push(p);
      cur.chars += (cur.chars > 0 ? 1 : 0) + p.text.length;
      if (!isHeading) cur.nonHeading += 1;
    };

    for (const p of file.paragraphs) {
      const level = sectionLevel(p);
      const len = p.text.length;
      if (level !== null) {
        // 병합 규칙: 제목만 있는 버퍼에 이어지는 제목이 목표 안에 들어가면 같은 청크로 둔다
        const merge = headingOnly(cur) && cur.chars + 1 + len <= CHUNK_TARGET_CHARS;
        if (!merge) flush();
        while (stack.length > 0 && stack.at(-1)!.level >= level) stack.pop();
        stack.push({ level, text: p.text.slice(0, HEADING_PATH_ITEM_MAX) });
        if (merge) cur.path = snapshot();
        append(p, true);
      } else {
        // 이 문단(첫 조각)이 쓸 수 있는 글자 수
        let budget = CHUNK_MAX_CHARS;
        if (headingOnly(cur)) {
          // 제목만 있는 버퍼는 목표를 넘는 본문도 받는다 (제목만 있는 청크 방지).
          // 단, 첫 조각 여유가 목표보다 작을 만큼 제목이 길면 제목을 먼저 내보낸다
          budget = CHUNK_MAX_CHARS - cur.chars - 1;
          if (budget < CHUNK_TARGET_CHARS) {
            flush();
            budget = CHUNK_MAX_CHARS;
          }
        } else if (cur.chars > 0 && cur.chars + 1 + len > CHUNK_TARGET_CHARS) {
          flush();
        }
        if (len <= budget) {
          append(p, false);
        } else {
          // 긴 문단: 조각마다 청크 1개 (첫 조각은 제목 버퍼와 합쳐질 수 있다). 여기서 cur 는 비었거나 제목만 있다
          for (const piece of splitLongText(p.text, budget)) {
            append({ ...p, text: piece }, false);
            flush();
          }
        }
      }
      if (p.kind !== 'table_row') lastPara = p.text;
    }
    flush();
  }
  return chunks;
}

/**
 * 임베딩 입력 문장: "[제목 > 경로]" + "\n(표: 맥락)" + "\n" + 본문 (빈 부분은 생략).
 * 스파이크의 batch32WithContext 변형과 같은 형식이다 (ADR-054)
 */
export function buildEmbedText(
  chunk: Pick<ReportChunkDraft, 'headingPath' | 'tableContext' | 'body'>,
): string {
  const header = [
    chunk.headingPath.length > 0 ? `[${chunk.headingPath.join(' > ')}]` : null,
    chunk.tableContext ? `(표: ${chunk.tableContext})` : null,
  ]
    .filter((v): v is string => v !== null)
    .join('\n');
  return header ? `${header}\n${chunk.body}` : chunk.body;
}

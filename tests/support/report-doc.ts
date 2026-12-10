// P2-M2 사업보고서 합성 원문 빌더 (순수 함수, DB·네트워크 없음). 실제 공시 본문이 아닌 합성 데이터만 쓴다.
// DART 형식 XML: <SECTION-n><TITLE> 제목 + <P> 문단 + <TABLE>. 추출기(extractDocument)가 TITLE 을 heading 으로, TR 을 table_row 로 만든다.
import { extractDocument } from '@/core/documents/extract';
import type { ChunkInputFile } from '@/core/reports/chunk';
import { makeZip, type Bytes } from './document-zip';

export interface ReportDocOptions {
  /** 대분류(I.) 개수 */
  parts?: number;
  /** 대분류마다 절(1.) 개수 */
  sectionsPerPart?: number;
  /** 절마다 본문 문단 수 */
  parasPerSection?: number;
  /** 본문 문단 글자 수(대략) */
  paraChars?: number;
  /** 절마다 표 행 수 (0 이면 표 없음) */
  tableRows?: number;
  /** 문단 접두어 (여러 파일을 구분할 때) */
  prefix?: string;
}

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];

/** 한 문단 본문 (고유한 내용, 마침이 '다.' 라 제목 후보가 아니다) */
function sentence(tag: string, n: number, chars: number): string {
  const base = `${tag} 문단 ${n} 의 합성 본문 내용을 서술합니다. `;
  let out = '';
  while (out.length < chars) out += base;
  return `${out.slice(0, Math.max(chars - 3, 1)).trimEnd()}임다.`;
}

/** 합성 보고서 XML 한 파일 */
export function reportDocXml(o: ReportDocOptions = {}): string {
  const parts = o.parts ?? 2;
  const sections = o.sectionsPerPart ?? 2;
  const paras = o.parasPerSection ?? 3;
  const chars = o.paraChars ?? 200;
  const rows = o.tableRows ?? 0;
  const tag = o.prefix ?? '본문';
  const out: string[] = ['<DOCUMENT><BODY>'];
  let n = 0;
  for (let p = 0; p < parts; p++) {
    out.push(`<SECTION-1><TITLE>${ROMAN[p % ROMAN.length]}. ${tag} 대분류 ${p + 1}</TITLE>`);
    for (let s = 0; s < sections; s++) {
      out.push(`<SECTION-2><TITLE>${s + 1}. ${tag} 절 ${p + 1}-${s + 1}</TITLE>`);
      for (let i = 0; i < paras; i++) out.push(`<P>${sentence(tag, n++, chars)}</P>`);
      if (rows > 0) {
        out.push('<TABLE>');
        for (let r = 0; r < rows; r++) {
          out.push(
            `<TR><TE>항목 ${r}</TE><TE>${(r + 1) * 1000}</TE><TE>${tag} ${p}-${s}</TE></TR>`,
          );
        }
        out.push('</TABLE>');
      }
      out.push('</SECTION-2>');
    }
    out.push('</SECTION-1>');
  }
  out.push('</BODY></DOCUMENT>');
  return out.join('\n');
}

const enc = (s: string) => new TextEncoder().encode(s);

/** 합성 보고서 파일들 → 추출기 → 청커 입력 (파일 순서는 추출기 규칙: 큰 파일 먼저) */
export function extractedChunkInput(files: Record<string, ReportDocOptions>): ChunkInputFile[] {
  const entries = Object.entries(files).map(([name, o]) => ({
    name,
    bytes: enc(reportDocXml(o)),
  }));
  return extractDocument(entries, { maxParagraphs: 200_000 }).map((f) => ({
    fileName: f.fileName,
    fileSeq: f.seq,
    paragraphs: f.paragraphs.map((p) => ({
      seq: p.seq,
      paraId: p.paraId,
      kind: p.kind,
      text: p.text,
    })),
  }));
}

/** 합성 보고서 원문 ZIP (document.xml 응답용) */
export function reportZip(files: Record<string, ReportDocOptions>): Bytes {
  return makeZip(Object.fromEntries(Object.entries(files).map(([n, o]) => [n, reportDocXml(o)])));
}

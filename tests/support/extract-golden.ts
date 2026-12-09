// T7 골든 해시용 추출기 입력 모음 (M6, 보안 F1): 스트리밍 문단 상한을 넣어도 상한 이하 입력의 출력이
// 변하지 않음을 증명한다. 해시는 M6 변경 전(HEAD 70dd943)의 extractDocument 출력에서 계산해 고정했다.
import { createHash } from 'node:crypto';
import { safeUnzip } from '@/core/documents/unzip';
import {
  DART_XML,
  EUCKR_HTML_BYTES,
  HTML_DECLARES_EUCKR,
  INJECTION_XML,
  paragraphsXml,
  twoEntryZip,
  validZip,
} from './document-zip';

const enc = (s: string) => new TextEncoder().encode(s);

export interface GoldenInput {
  name: string;
  entries: Array<{ name: string; bytes: Uint8Array }>;
}

const unzip = (zip: Uint8Array) => safeUnzip(zip, { maxUnzippedBytes: 5_000_000, maxEntries: 200 });

const longWords = Array.from({ length: 2400 }, (_, i) => `단어${i}`).join(' ');

/** 기존 문서 픽스처 + 경계/변형 입력 (모두 문단 수 상한 20,000 이하) */
export const GOLDEN_INPUTS: GoldenInput[] = [
  { name: 'dart-xml', entries: [{ name: 'a.xml', bytes: enc(DART_XML) }] },
  { name: 'valid-zip', entries: unzip(validZip()) },
  { name: 'two-entry-zip', entries: unzip(twoEntryZip()) },
  { name: 'html-declares-euckr', entries: [{ name: 'a.html', bytes: enc(HTML_DECLARES_EUCKR) }] },
  { name: 'euckr-bytes', entries: [{ name: 'a.html', bytes: EUCKR_HTML_BYTES }] },
  { name: 'injection', entries: [{ name: 'a.xml', bytes: enc(INJECTION_XML) }] },
  { name: 'paragraphs-50', entries: [{ name: 'a.xml', bytes: enc(paragraphsXml(50)) }] },
  { name: 'paragraphs-500', entries: [{ name: 'a.xml', bytes: enc(paragraphsXml(500, '항목')) }] },
  {
    name: 'two-files-paragraphs',
    entries: [
      { name: 'a.xml', bytes: enc(paragraphsXml(30, '가')) },
      { name: 'b.xml', bytes: enc(paragraphsXml(20, '나')) },
    ],
  },
  {
    name: 'long-paragraph-split',
    entries: [{ name: 'a.html', bytes: enc(`<p>${longWords}</p>`) }],
  },
  {
    name: 'long-no-space',
    entries: [{ name: 'a.html', bytes: enc(`<p>${'가'.repeat(9000)}</p><p>끝</p>`) }],
  },
  {
    name: 'blocks-and-tables',
    entries: [
      {
        name: 'a.html',
        bytes: enc(
          '<div>가나다<br>라마바</div><p>사아자</p><script>var x=1;</script>' +
            '<table><tr><td>바깥1</td><td>앞 <table><tr><td>안1</td><td>안2</td></tr></table> 뒤</td></tr></table>' +
            '<p>A&amp;B &lt;C&gt; &nbsp;  D</p><p>  </p><table><tr><td> </td><td></td></tr></table>' +
            '<table><tr><td>가</td><td>나',
        ),
      },
    ],
  },
  {
    name: 'headings',
    entries: [
      {
        name: 'a.xml',
        bytes: enc(
          '<DOCUMENT><BODY><SECTION-1><TITLE>1. 제목</TITLE><P>본문</P><SECTION-2><TITLE>1-1. 소제목</TITLE>' +
            '<P>내용 하나</P><P>내용 둘</P></SECTION-2></SECTION-1></BODY></DOCUMENT>',
        ),
      },
    ],
  },
];

/** extractDocument 출력(파일 순서, 문단 종류·텍스트·offset·sha 전부)의 JSON → sha256 */
export function goldenHash(output: unknown): string {
  return createHash('sha256').update(JSON.stringify(output)).digest('hex');
}

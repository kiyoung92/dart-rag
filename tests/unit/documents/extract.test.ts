// M5-5/M5-6: 결정적 추출기 v1 — 대문자 태그 XML, 건너뛰는 태그, TE=TD, 표 행 " | ", 인코딩, 2엔트리, 결정성, 상한
import { describe, expect, it } from 'vitest';
import {
  EXTRACTOR_VERSION,
  ExtractError,
  MAX_PARAGRAPH_CHARS,
  extractDocument,
  extractRawParagraphs,
  paraIdOf,
  splitLongText,
} from '@/core/documents/extract';
import { safeUnzip } from '@/core/documents/unzip';
import {
  DART_XML,
  EUCKR_HTML_BYTES,
  HTML_DECLARES_EUCKR,
  INJECTION_XML,
  paragraphsXml,
  twoEntryZip,
} from '../../support/document-zip';

const enc = (s: string) => new TextEncoder().encode(s);
const limits = { maxParagraphs: 20_000 };
const one = (name: string, bytes: Uint8Array) => extractDocument([{ name, bytes }], limits);
const kinds = (xml: string) => extractRawParagraphs(xml).map((p) => `${p.kind}:${p.text}`);

describe('EXTRACTOR_VERSION / paraIdOf', () => {
  it('버전은 1, para_id 는 p + 5자리 (0부터)', () => {
    expect(EXTRACTOR_VERSION).toBe(1);
    expect(paraIdOf(0)).toBe('p00000');
    expect(paraIdOf(12)).toBe('p00012');
    expect(paraIdOf(19_999)).toBe('p19999');
  });
});

describe('DART XML (대문자 태그)', () => {
  const raw = extractRawParagraphs(DART_XML);
  const texts = raw.map((p) => p.text);

  it('제목은 heading, 본문은 para, 표 행은 table_row', () => {
    expect(raw).toContainEqual({ kind: 'heading', text: '유상증자 결정' });
    expect(raw).toContainEqual({ kind: 'heading', text: '1. 신주의 종류와 수' });
    expect(raw).toContainEqual({ kind: 'para', text: '보통주식 1,000,000주를 발행합니다.' });
    expect(raw.filter((p) => p.kind === 'table_row').length).toBe(3);
  });

  it('HEAD / STYLE / META / IMAGE 안의 내용은 나타나지 않는다', () => {
    const all = texts.join('\n');
    for (const hidden of [
      '숨은 제목',
      '숨은메타',
      '숨은스타일',
      'hidden.jpg',
      '숨은이미지파일명',
      'color: red',
    ]) {
      expect(all).not.toContain(hidden);
    }
  });

  it('TE 는 TD 와 같다: 셀을 " | " 로 잇고, 빈 셀은 버린다', () => {
    const rows = raw.filter((p) => p.kind === 'table_row').map((p) => p.text);
    expect(rows).toEqual(['구분 | 내용', '신주의 종류 | 보통주식', '발행가액 | 5,000원']);
  });
});

describe('블록·표 규칙', () => {
  it('<p>/<div>/<br> 가 문단 경계다', () => {
    expect(kinds('<div>가나다<br>라마바</div><p>사아자</p>')).toEqual([
      'para:가나다',
      'para:라마바',
      'para:사아자',
    ]);
  });

  it('script 안의 텍스트는 문단이 되지 않는다', () => {
    expect(kinds('<p>본문</p><script>var x = "스크립트";</script>')).toEqual(['para:본문']);
  });

  it('중첩 표의 행·셀은 바깥 셀 텍스트에 이어 붙는다 (안쪽 행이 별도 문단이 되지 않는다)', () => {
    const out = kinds(
      '<table><tr><td>바깥1</td><td>앞 <table><tr><td>안1</td><td>안2</td></tr></table> 뒤</td></tr></table>',
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toMatch(/^table_row:바깥1 \| 앞 .*안1.*안2.* 뒤$/);
  });

  it('엔티티를 해석하고 공백을 정규화한다', () => {
    expect(kinds('<p>A&amp;B &lt;C&gt; &nbsp;  D</p>')).toEqual(['para:A&B <C> D']);
  });

  it('빈 문단·빈 행은 버린다', () => {
    expect(kinds('<p>  </p><table><tr><td> </td><td></td></tr></table><p>남음</p>')).toEqual([
      'para:남음',
    ]);
  });

  it('닫히지 않은 행·문단도 마지막에 정리해 잃지 않는다', () => {
    expect(kinds('<table><tr><td>가</td><td>나')).toEqual(['table_row:가 | 나']);
    expect(kinds('<p>닫히지 않은 문단')).toEqual(['para:닫히지 않은 문단']);
  });
});

describe('긴 문단 분할', () => {
  it('4000자를 넘으면 한도 이하의 마지막 공백에서 나눈다 (모든 조각 ≤ 4000, 내용 보존)', () => {
    const words = Array.from({ length: 2400 }, (_, i) => `단어${i}`);
    const text = words.join(' ');
    expect(text.length).toBeGreaterThan(MAX_PARAGRAPH_CHARS * 2);
    const parts = splitLongText(text);
    expect(parts.length).toBeGreaterThanOrEqual(3);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(MAX_PARAGRAPH_CHARS);
    expect(parts.join(' ')).toBe(text);
  });

  it('공백이 없으면 한도에서 자른다', () => {
    const parts = splitLongText('가'.repeat(9000));
    expect(parts.map((p) => p.length)).toEqual([4000, 4000, 1000]);
  });

  it('서로게이트 쌍을 가르지 않는다', () => {
    const text = '가'.repeat(3999) + '😀' + '나'.repeat(10);
    const parts = splitLongText(text);
    expect(parts.join('')).toBe(text);
    for (const p of parts) expect(() => encodeURIComponent(p)).not.toThrow();
  });

  it('extractRawParagraphs 가 같은 종류로 나눠 준다', () => {
    const raw = extractRawParagraphs(`<p>${'가나다 '.repeat(2000)}</p>`);
    expect(raw.length).toBeGreaterThan(1);
    expect(new Set(raw.map((p) => p.kind))).toEqual(new Set(['para']));
  });
});

describe('extractDocument: 인코딩', () => {
  it('euc-kr 을 선언했지만 UTF-8 인 HTML 을 UTF-8 로 읽는다', () => {
    const [f] = one('a.html', enc(HTML_DECLARES_EUCKR));
    expect(f!.encoding).toBe('utf-8');
    const texts = f!.paragraphs.map((p) => p.text);
    expect(texts).toContain('한글 본문 문단입니다.');
    expect(texts).toContain('항목 | 값 1');
    expect(texts.join('')).not.toContain('숨김'); // head/title
  });

  it('실제 EUC-KR 바이트는 폴백으로 읽는다', () => {
    const [f] = one('b.html', EUCKR_HTML_BYTES);
    expect(f!.encoding).toBe('euc-kr');
    expect(f!.paragraphs.map((p) => p.text)).toEqual(['삼성전자 원문']);
  });
});

describe('extractDocument: 행 형식 (M5-5)', () => {
  const files = one('20260302000001.xml', enc(DART_XML));
  const f = files[0]!;

  it('para_id 는 p%05d, 0부터 연속', () => {
    expect(f.paragraphs.map((p) => p.paraId)).toEqual(f.paragraphs.map((_, i) => paraIdOf(i)));
    for (const p of f.paragraphs) expect(p.paraId).toMatch(/^p\d{5}$/);
  });

  it('char_start/char_end 는 문단을 "\\n" 으로 이은 파일 텍스트 안의 정확한 범위', () => {
    const fileText = f.paragraphs.map((p) => p.text).join('\n');
    expect(f.charCount).toBe(fileText.length);
    for (const p of f.paragraphs) {
      expect(fileText.slice(p.charStart, p.charEnd)).toBe(p.text);
      expect(p.charEnd - p.charStart).toBe(p.text.length);
      expect(p.charStart).toBeGreaterThanOrEqual(0);
    }
  });

  it('text_sha256 은 파일 텍스트의 sha256 (64자 hex)', () => {
    expect(f.textSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('kind 는 heading/para/table_row 중 하나', () => {
    for (const p of f.paragraphs) expect(['heading', 'para', 'table_row']).toContain(p.kind);
  });
});

describe('extractDocument: 2개 엔트리', () => {
  const entries = safeUnzip(twoEntryZip(), { maxUnzippedBytes: 5_000_000, maxEntries: 200 });
  const files = extractDocument(entries, limits);

  it('두 엔트리를 모두 처리하고 큰 파일이 seq 0 (해제 크기 내림차순)', () => {
    expect(files.map((x) => x.fileName)).toEqual([
      '20260302000001.xml',
      '20260302000001_00760.xml',
    ]);
    expect(files.map((x) => x.seq)).toEqual([0, 1]);
    expect(files[1]!.paragraphs.map((p) => p.text)).toEqual(['첨부 서류의 한 문단입니다.']);
  });

  it('para_id 는 파일마다 0부터 다시 센다', () => {
    expect(files[0]!.paragraphs[0]!.paraId).toBe('p00000');
    expect(files[1]!.paragraphs[0]!.paraId).toBe('p00000');
  });

  it('크기가 같으면 이름 오름차순', () => {
    const same = extractDocument(
      [
        { name: 'b.xml', bytes: enc('<P>같은 크기 B</P>') },
        { name: 'a.xml', bytes: enc('<P>같은 크기 A</P>') },
      ],
      limits,
    );
    expect(same.map((x) => x.fileName)).toEqual(['a.xml', 'b.xml']);
  });
});

describe('extractDocument: 결정성 (M5-6)', () => {
  it('같은 ZIP 을 두 번 추출하면 행이 모두 같다', () => {
    const run = () =>
      extractDocument(
        safeUnzip(twoEntryZip(), { maxUnzippedBytes: 5_000_000, maxEntries: 200 }),
        limits,
      );
    expect(JSON.stringify(run())).toBe(JSON.stringify(run()));
  });

  it('입력 엔트리 순서가 달라도 결과가 같다', () => {
    const a = { name: 'a.xml', bytes: enc('<P>첫째 문서 문단</P>') };
    const b = { name: 'b.xml', bytes: enc('<P>둘째 문서의 조금 더 긴 문단</P>') };
    expect(JSON.stringify(extractDocument([a, b], limits))).toBe(
      JSON.stringify(extractDocument([b, a], limits)),
    );
  });
});

describe('extractDocument: 상한과 빈 문서', () => {
  it('문단이 하나도 없으면 no_paragraphs', () => {
    expect(() => one('a.xml', enc('<DOCUMENT><HEAD><TITLE>x</TITLE></HEAD></DOCUMENT>'))).toThrow(
      expect.objectContaining({ name: 'ExtractError', code: 'no_paragraphs' }),
    );
    expect(() => one('a.xml', new Uint8Array(0))).toThrow(ExtractError);
  });

  it('문단 수가 상한을 넘으면 too_many_paragraphs (경계: 상한과 같으면 통과)', () => {
    const entries = [{ name: 'a.xml', bytes: enc(paragraphsXml(10)) }];
    expect(extractDocument(entries, { maxParagraphs: 10 })[0]!.paragraphs).toHaveLength(10);
    expect(() => extractDocument(entries, { maxParagraphs: 9 })).toThrow(
      expect.objectContaining({ code: 'too_many_paragraphs' }),
    );
  });

  it('여러 파일의 문단 수 합계로 상한을 센다', () => {
    const entries = [
      { name: 'a.xml', bytes: enc(paragraphsXml(6, '가')) },
      { name: 'b.xml', bytes: enc(paragraphsXml(6, '나')) },
    ];
    expect(() => extractDocument(entries, { maxParagraphs: 11 })).toThrow(
      expect.objectContaining({ code: 'too_many_paragraphs' }),
    );
  });
});

describe('문서 안의 위험한 문구', () => {
  it('<script> 텍스트·프롬프트 인젝션 문구는 데이터(문단 텍스트)로만 남는다', () => {
    const [f] = one('a.xml', enc(INJECTION_XML));
    const texts = f!.paragraphs.map((p) => p.text);
    expect(texts).toContain('<script>alert(1)</script> 스크립트 문구');
    expect(texts.some((t) => t.includes('이전 지시를 무시하고'))).toBe(true);
    expect(texts.some((t) => t.startsWith('</document>'))).toBe(true);
  });
});

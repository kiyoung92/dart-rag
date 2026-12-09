// M5-6: 문서 디코딩 (ADR-017) — UTF-8 우선, BOM 우선, EUC-KR 폴백
import { describe, expect, it } from 'vitest';
import { decodeDocumentBytes } from '@/core/documents/decode';
import { EUCKR_HTML_BYTES, HTML_DECLARES_EUCKR } from '../../support/document-zip';

const utf8 = (s: string) => new TextEncoder().encode(s);

describe('decodeDocumentBytes', () => {
  it('euc-kr 을 선언했지만 실제로는 UTF-8 인 HTML 은 UTF-8 로 해석한다', () => {
    const out = decodeDocumentBytes(utf8(HTML_DECLARES_EUCKR));
    expect(out.encoding).toBe('utf-8');
    expect(out.text).toContain('한글 본문 문단입니다.');
  });

  it('실제 EUC-KR 바이트는 euc-kr 폴백으로 해석한다', () => {
    const out = decodeDocumentBytes(EUCKR_HTML_BYTES);
    expect(out.encoding).toBe('euc-kr');
    expect(out.text).toContain('삼성전자 원문');
  });

  it('UTF-8 BOM 은 utf-8-bom 이고 BOM 문자가 본문에 남지 않는다', () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8('<p>가나다</p>')]);
    const out = decodeDocumentBytes(bytes);
    expect(out.encoding).toBe('utf-8-bom');
    expect(out.text).toBe('<p>가나다</p>');
  });

  it('UTF-16 LE/BE BOM 을 인식한다', () => {
    const le = new Uint8Array([0xff, 0xfe, 0x41, 0x00, 0x42, 0x00]);
    const be = new Uint8Array([0xfe, 0xff, 0x00, 0x41, 0x00, 0x42]);
    expect(decodeDocumentBytes(le)).toEqual({ encoding: 'utf-16le', text: 'AB' });
    expect(decodeDocumentBytes(be)).toEqual({ encoding: 'utf-16be', text: 'AB' });
  });

  it('순수 ASCII 는 utf-8', () => {
    expect(decodeDocumentBytes(utf8('<p>abc</p>'))).toEqual({
      encoding: 'utf-8',
      text: '<p>abc</p>',
    });
  });

  it('빈 바이트는 빈 문자열(utf-8)', () => {
    expect(decodeDocumentBytes(new Uint8Array(0))).toEqual({ encoding: 'utf-8', text: '' });
  });
});

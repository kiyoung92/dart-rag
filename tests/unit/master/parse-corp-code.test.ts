// corpCode.xml 파서 (AC1/AC2 기반): 영숫자 종목코드, 공백 → null, 정규화, 오류 처리
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  CorpCodeParseError,
  decodeXmlBytes,
  normalizeStockCode,
  parseCorpCodeXml,
  parseCorpCodeZip,
} from '@/core/master/parse-corp-code';
import { buildCorpCodeXml, buildCorpCodeZip } from '../../support/corp-zip';

describe('normalizeStockCode', () => {
  it.each([
    ['005930', '005930'],
    ['0001A0', '0001A0'],
    ['0001a0', '0001A0'],
    [' 0001A0 ', '0001A0'],
    ['9999A9', '9999A9'],
  ])('%j → %j', (input, expected) => {
    expect(normalizeStockCode(input)).toBe(expected);
  });

  it.each([' ', '', '   ', '12345', '1234567', '00-001', '00 001', '한글한글한글'])(
    '%j → null (공백/형식 오류)',
    (input) => {
      expect(normalizeStockCode(input)).toBeNull();
    },
  );

  it('null/undefined → null', () => {
    expect(normalizeStockCode(null)).toBeNull();
    expect(normalizeStockCode(undefined)).toBeNull();
  });
});

describe('parseCorpCodeXml', () => {
  it('필드를 정규화한다 (stock_code 공백 → null, modify_date → YYYY-MM-DD, 이름 NFC·공백 정리)', () => {
    const xml = buildCorpCodeXml([
      {
        corpCode: '00126380',
        corpName: '삼성전자',
        corpEngName: 'SAMSUNG ELECTRONICS CO,.LTD',
        stockCode: '005930',
        modifyDate: '20250101',
      },
      { corpCode: '00000001', corpName: '  비상장   회사  ', stockCode: ' ' },
      { corpCode: '00000002', corpName: '한진칼', stockCode: '0001A0' },
      { corpCode: '00000003', corpName: '소문자코드', stockCode: '0001a1' },
    ]);
    const { records, skipped } = parseCorpCodeXml(xml);
    expect(skipped).toBe(0);
    const by = Object.fromEntries(records.map((r) => [r.corpCode, r]));
    expect(by['00126380']).toEqual({
      corpCode: '00126380',
      corpName: '삼성전자',
      corpNameEng: 'SAMSUNG ELECTRONICS CO,.LTD',
      stockCode: '005930',
      modifyDate: '2025-01-01',
    });
    expect(by['00000001']).toMatchObject({
      corpName: '비상장 회사',
      stockCode: null,
      corpNameEng: null,
    });
    expect(by['00000002']!.stockCode).toBe('0001A0');
    expect(by['00000003']!.stockCode).toBe('0001A1');
  });

  it('형식이 잘못된 행은 건너뛰고 개수를 센다', () => {
    const xml = buildCorpCodeXml([
      { corpCode: '1234567', corpName: '7자리' },
      { corpCode: 'ABCDEFGH', corpName: '문자코드' },
      { corpCode: '00000009', corpName: '' },
      { corpCode: '00000010', corpName: '정상' },
    ]);
    const { records, skipped } = parseCorpCodeXml(xml);
    expect(skipped).toBe(3);
    expect(records.map((r) => r.corpCode)).toEqual(['00000010']);
  });

  it('같은 corp_code 가 반복되면 마지막 행을 사용한다', () => {
    const { records } = parseCorpCodeXml(
      buildCorpCodeXml([
        { corpCode: '00000001', corpName: '이전 이름' },
        { corpCode: '00000001', corpName: '나중 이름' },
      ]),
    );
    expect(records).toHaveLength(1);
    expect(records[0]!.corpName).toBe('나중 이름');
  });

  it('XML 엔티티를 해석하고 존재하지 않는 날짜는 null', () => {
    const { records } = parseCorpCodeXml(
      buildCorpCodeXml([{ corpCode: '00000001', corpName: 'A&B <주>', modifyDate: '20260231' }]),
    );
    expect(records[0]!.corpName).toBe('A&B <주>');
    expect(records[0]!.modifyDate).toBeNull();
  });

  it('외부 엔티티는 확장하지 않는다 (XXE 방어)', () => {
    const xml = `<?xml version="1.0"?><!DOCTYPE r [<!ENTITY x SYSTEM "file:///etc/passwd">]><result><list><corp_code>00000001</corp_code><corp_name>&x;</corp_name><corp_eng_name/><stock_code> </stock_code><modify_date>20240101</modify_date></list></result>`;
    const { records } = parseCorpCodeXml(xml);
    for (const r of records) expect(r.corpName).not.toContain('root:');
  });
});

describe('parseCorpCodeZip', () => {
  it('CORPCODE.xml 엔트리를 해제해 읽는다', () => {
    const zip = buildCorpCodeZip([{ corpCode: '00000001', corpName: '가' }]);
    const r = parseCorpCodeZip(zip);
    expect(r.entryName).toBe('CORPCODE.xml');
    expect(r.records).toHaveLength(1);
  });

  it('엔트리 이름이 달라도 XML 이면 읽는다', () => {
    const r = parseCorpCodeZip(
      buildCorpCodeZip([{ corpCode: '00000001', corpName: '가' }], { entryName: 'other.xml' }),
    );
    expect(r.entryName).toBe('other.xml');
  });

  it('ZIP 이 아니면 CorpCodeParseError', () => {
    expect(() => parseCorpCodeZip(strToU8('이건 ZIP 이 아닙니다'))).toThrow(CorpCodeParseError);
  });

  it('XML 엔트리가 없으면 CorpCodeParseError', () => {
    const zip = zipSync({ 'readme.txt': strToU8('hello') });
    expect(() => parseCorpCodeZip(zip)).toThrow(CorpCodeParseError);
  });

  it('회사 행이 0개면 CorpCodeParseError', () => {
    const zip = zipSync({ 'CORPCODE.xml': strToU8('<result></result>') });
    expect(() => parseCorpCodeZip(zip)).toThrow(CorpCodeParseError);
  });
});

describe('decodeXmlBytes', () => {
  it('UTF-8 (BOM 포함) 을 해석하고, 유효하지 않으면 EUC-KR 로 폴백한다', () => {
    expect(decodeXmlBytes(new Uint8Array([0xef, 0xbb, 0xbf, ...strToU8('가나')]))).toBe('가나');
    // EUC-KR '가' = B0 A1
    expect(decodeXmlBytes(new Uint8Array([0xb0, 0xa1]))).toBe('가');
  });
});

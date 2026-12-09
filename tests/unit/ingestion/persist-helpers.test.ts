// 수집 보조 순수 함수: 항목 검증(toFilingRecord), 종목코드 정규화, 저장 순서, corp_cls 선택
import { describe, expect, it } from 'vitest';
import { latestCorpClsByCorp, normalizeCorpCls } from '@/core/master/corp-cls';
import {
  normalizeStockCode,
  sortForPersist,
  toFilingRecord,
  type FilingRecord,
} from '@/core/ingestion/persist';
import { listWindow } from '@/core/ingestion/ingest-company';
import { stopReasonOf } from '@/core/ingestion/errors';
import {
  DartAbortedError,
  DartApiStatusError,
  DartHaltedError,
  DartSoftCapError,
  DartHttpError,
} from '@/core/opendart/types';

const item = (over: Record<string, unknown> = {}) => ({
  corp_code: '00126380',
  corp_name: '삼성전자',
  stock_code: '005930',
  corp_cls: 'Y',
  report_nm: '주요사항보고서(자기주식취득결정)',
  rcept_no: '20260302000001',
  flr_nm: '삼성전자',
  rcept_dt: '20260302',
  rm: '',
  ...over,
});

describe('normalizeStockCode', () => {
  it('공백·빈 값은 null (ADR-019)', () => {
    expect(normalizeStockCode(' ')).toBeNull();
    expect(normalizeStockCode('')).toBeNull();
    expect(normalizeStockCode(undefined)).toBeNull();
    expect(normalizeStockCode(null)).toBeNull();
    expect(normalizeStockCode(123456)).toBeNull();
  });
  it('영숫자 6자는 대문자로 정규화, 형식이 틀리면 null', () => {
    expect(normalizeStockCode(' 005930 ')).toBe('005930');
    expect(normalizeStockCode('0001a0')).toBe('0001A0');
    expect(normalizeStockCode('12345')).toBeNull();
    expect(normalizeStockCode('1234567')).toBeNull();
    expect(normalizeStockCode('12-456')).toBeNull();
  });
});

describe('toFilingRecord', () => {
  it('정상 항목: rcept_dt 는 API 값 그대로 KST 날짜로 변환하고 rcept_no 에서 유도하지 않는다', () => {
    // 접수번호 날짜(20261201)와 rcept_dt(20261202)가 다른 실제 사례 (스파이크 S2)
    const r = toFilingRecord(item({ rcept_no: '20261201000440', rcept_dt: '20261202' }))!;
    expect(r.rceptDt).toBe('2026-12-02');
    expect(r.rceptNo).toBe('20261201000440');
  });

  it('빈 stock_code 는 null, 빈 flr_nm/rm 도 null', () => {
    const r = toFilingRecord(item({ stock_code: ' ', flr_nm: '  ', rm: '' }))!;
    expect(r.stockCode).toBeNull();
    expect(r.flrNm).toBeNull();
    expect(r.rm).toBeNull();
  });

  it('원문 report_nm(패딩 포함)과 raw 를 보존한다', () => {
    const padded = '기업설명회(IR)개최              ';
    const r = toFilingRecord(item({ report_nm: padded }))!;
    expect(r.reportNm).toBe(padded);
    expect(r.raw).toMatchObject({ report_nm: padded, rcept_no: '20260302000001' });
  });

  it('corp_cls 는 허용 값만 (Y/K/N/E), 그 외는 null', () => {
    expect(toFilingRecord(item({ corp_cls: 'K' }))!.corpCls).toBe('K');
    expect(toFilingRecord(item({ corp_cls: 'X' }))!.corpCls).toBeNull();
    expect(toFilingRecord(item({ corp_cls: '' }))!.corpCls).toBeNull();
  });

  it.each([
    ['rcept_no 형식 오류', { rcept_no: '2026030200001' }],
    ['rcept_no 누락', { rcept_no: undefined }],
    ['corp_code 형식 오류', { corp_code: '123' }],
    ['rcept_dt 형식 오류', { rcept_dt: '2026-03-02' }],
    ['rcept_dt 존재하지 않는 날짜', { rcept_dt: '20260230' }],
    ['report_nm 비어 있음', { report_nm: '   ' }],
  ])('필수 값 오류는 버린다: %s', (_label, over) => {
    expect(toFilingRecord(item(over))).toBeNull();
  });
});

describe('sortForPersist', () => {
  it('(rcept_dt, rcept_no) 오름차순 — 원본이 정정보다 먼저 저장된다', () => {
    const mk = (rceptNo: string, rceptDt: string) => ({ rceptNo, rceptDt }) as FilingRecord;
    const sorted = sortForPersist([
      mk('20260303000002', '2026-03-03'),
      mk('20260302000009', '2026-03-02'),
      mk('20260303000001', '2026-03-03'),
    ]);
    expect(sorted.map((r) => r.rceptNo)).toEqual([
      '20260302000009',
      '20260303000001',
      '20260303000002',
    ]);
  });
  it('입력 배열을 변경하지 않는다', () => {
    const input = [
      { rceptNo: '2', rceptDt: '2026-03-02' },
      { rceptNo: '1', rceptDt: '2026-03-01' },
    ] as FilingRecord[];
    sortForPersist(input);
    expect(input.map((r) => r.rceptNo)).toEqual(['2', '1']);
  });
});

describe('corp_cls 선택', () => {
  it('normalizeCorpCls: 공백·소문자 정규화, 허용 값 외 null', () => {
    expect(normalizeCorpCls(' k ')).toBe('K');
    expect(normalizeCorpCls('Y')).toBe('Y');
    expect(normalizeCorpCls('Z')).toBeNull();
    expect(normalizeCorpCls(undefined)).toBeNull();
    expect(normalizeCorpCls(1)).toBeNull();
  });

  it('latestCorpClsByCorp: 회사별로 (rcept_dt, rcept_no) 가 가장 큰 공시의 값을 고른다', () => {
    const m = latestCorpClsByCorp([
      { corp_code: '00000001', corp_cls: 'Y', rcept_dt: '20260101', rcept_no: '20260101000001' },
      { corp_code: '00000001', corp_cls: 'K', rcept_dt: '20260201', rcept_no: '20260201000001' },
      { corp_code: '00000001', corp_cls: 'N', rcept_dt: '20260115', rcept_no: '20260115000001' },
      { corp_code: '00000002', corp_cls: 'E', rcept_dt: '20260101', rcept_no: '20260101000009' },
      { corp_code: '00000002', corp_cls: 'Y', rcept_dt: '20260101', rcept_no: '20260101000010' },
    ]);
    expect(Object.fromEntries(m)).toEqual({ '00000001': 'K', '00000002': 'Y' });
  });

  it('latestCorpClsByCorp: 잘못된 corp_code/corp_cls 항목은 건너뛴다', () => {
    const m = latestCorpClsByCorp([
      { corp_code: 'abc', corp_cls: 'Y', rcept_dt: '20260101', rcept_no: '1' },
      { corp_code: '00000001', corp_cls: '', rcept_dt: '20260101', rcept_no: '1' },
      { corp_code: '00000003', corp_cls: 'K', rcept_dt: '20260101', rcept_no: '1' },
    ]);
    expect([...m.keys()]).toEqual(['00000003']);
  });
});

describe('listWindow', () => {
  it('AC6: bgn_de = 오늘(KST) − 일수, end_de = 오늘(KST)', () => {
    // 2026-03-02T16:00Z = KST 2026-03-03 01:00 (UTC 날짜와 KST 날짜가 다른 시각)
    expect(listWindow(new Date('2026-03-02T16:00:00Z'), 7)).toEqual({
      bgnDe: '20260224',
      endDe: '20260303',
    });
    expect(listWindow(new Date('2026-03-02T00:00:00Z'), 90)).toEqual({
      bgnDe: '20251202',
      endDe: '20260302',
    });
  });
});

describe('stopReasonOf (AC14-16, AC17, AC18 오류 해석)', () => {
  it('halt 계열(020/800/010/011/012/901)은 실행 전체를 멈춘다', () => {
    expect(stopReasonOf(new DartApiStatusError('020', '한도 초과', false))).toBe('rate_limited');
    expect(stopReasonOf(new DartApiStatusError('800', '점검', false))).toBe('maintenance');
    for (const code of ['010', '011', '012', '901']) {
      expect(stopReasonOf(new DartApiStatusError(code, '키 오류', false)), code).toBe(
        'config_error',
      );
    }
  });
  it('가드 거부/소프트 상한/취소는 사유가 있다', () => {
    expect(stopReasonOf(new DartSoftCapError(10, 10))).toBe('soft_cap');
    expect(stopReasonOf(new DartAbortedError())).toBe('aborted');
    expect(stopReasonOf(new DartHaltedError('rate_limited', null))).toBe('rate_limited');
  });
  it('900 / 네트워크 / 5xx 및 일반 오류는 회사 단위 실패이므로 null', () => {
    expect(stopReasonOf(new DartApiStatusError('900', '정의되지 않은 오류', true))).toBeNull();
    expect(stopReasonOf(new DartHttpError(500))).toBeNull();
    expect(stopReasonOf(new Error('boom'))).toBeNull();
    expect(stopReasonOf(null)).toBeNull();
  });
});

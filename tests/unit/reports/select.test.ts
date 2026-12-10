// P2-M1 M1-3: 사업보고서 후보 선택 (순수 함수)
// - 사업연도 해석(접두·공백·괄호), 다른 회사·다른 보고서 종류 제외
// - 사업연도별 rcept_no 최댓값, 최신 사업연도만 신규 등록(D2), 현재 버전이 있는 연도의 정정, 되돌림 금지
import { describe, expect, it } from 'vitest';
import type { DartListItem } from '@/core/opendart/types';
import { parseFiscalPeriod, selectReportCandidates } from '@/core/reports/select';

const CORP = '00126380';
const item = (reportNm: string, rceptNo: string, corpCode = CORP): DartListItem => ({
  corp_code: corpCode,
  corp_name: '삼성전자',
  stock_code: '005930',
  corp_cls: 'Y',
  report_nm: reportNm,
  rcept_no: rceptNo,
  flr_nm: '삼성전자',
  rcept_dt: rceptNo.slice(0, 8),
  rm: '',
});
const none = new Map<string, string>();
const rcepts = (items: DartListItem[], current: Map<string, string> = none) =>
  selectReportCandidates(items, CORP, current).candidates.map((c) => [c.fiscalPeriod, c.rceptNo]);

describe('parseFiscalPeriod', () => {
  it.each([
    ['사업보고서 (2024.12)', '2024.12'],
    ['사업보고서(2024.12)', '2024.12'],
    ['사업보고서 (2025.03)', '2025.03'],
    ['[기재정정]사업보고서 (2024.12)', '2024.12'],
    ['[첨부추가]사업보고서 (2024.12)', '2024.12'],
    ['[첨부정정]사업보고서 (2024.12)', '2024.12'],
    ['[기재정정][첨부추가]사업보고서 (2023.12)', '2023.12'],
  ])('%j → %s', (name, expected) => {
    expect(parseFiscalPeriod(name)).toBe(expected);
  });

  it.each([
    '반기보고서 (2024.06)',
    '분기보고서 (2024.09)',
    '사업보고서',
    '사업보고서 (2024)',
    '사업보고서 (2024.13)',
    '사업보고서 (2024.00)',
    '사업보고서 (24.12)',
    '주요사항보고서(유상증자결정)',
    '감사보고서 (2024.12)',
    '',
  ])('해석하지 못하는 이름 %j → null', (name) => {
    expect(parseFiscalPeriod(name)).toBeNull();
  });
});

describe('selectReportCandidates', () => {
  it('원본·정정·직전 연도·반기보고서·다른 회사 행: 최신 연도의 rcept_no 최댓값(정정) 하나만 고른다 (D2)', () => {
    const items = [
      item('사업보고서 (2024.12)', '20250310000001'),
      item('[기재정정]사업보고서 (2024.12)', '20250420000002'),
      item('사업보고서 (2023.12)', '20240312000003'),
      item('반기보고서 (2024.06)', '20240814000004'),
      item('사업보고서 (2024.12)', '20250311000005', '00999999'),
    ];
    const sel = selectReportCandidates(items, CORP, none);
    expect(sel.candidates.map((c) => [c.fiscalPeriod, c.rceptNo])).toEqual([
      ['2024.12', '20250420000002'],
    ]);
    // 반기보고서 1건은 기간을 해석하지 못해 센다 (다른 회사 행은 세지 않는다)
    expect(sel.unparsed).toBe(1);
  });

  it('입력 순서와 무관하다 (max rcept_no)', () => {
    const a = item('사업보고서 (2024.12)', '20250310000001');
    const b = item('[기재정정]사업보고서 (2024.12)', '20250420000002');
    expect(rcepts([a, b])).toEqual(rcepts([b, a]));
    expect(rcepts([b, a])).toEqual([['2024.12', '20250420000002']]);
  });

  it('후보 항목에 원래 list.json 항목을 그대로 담는다', () => {
    const b = item('[기재정정]사업보고서 (2024.12)', '20250420000002');
    const sel = selectReportCandidates([b], CORP, none);
    expect(sel.candidates[0]!.item).toBe(b);
  });

  it('현재 버전이 없는 이전 연도는 등록하지 않는다 (최신 1건만, D2)', () => {
    expect(
      rcepts([
        item('사업보고서 (2022.12)', '20230310000001'),
        item('사업보고서 (2023.12)', '20240312000002'),
        item('사업보고서 (2024.12)', '20250310000003'),
      ]),
    ).toEqual([['2024.12', '20250310000003']]);
  });

  it('이미 현재 버전과 같은 rcept_no 면 등록하지 않는다 (멱등 재실행)', () => {
    const items = [item('사업보고서 (2024.12)', '20250310000001')];
    expect(rcepts(items, new Map([['2024.12', '20250310000001']]))).toEqual([]);
  });

  it('현재 버전보다 rcept_no 가 큰 정정은 등록한다 (S11)', () => {
    const items = [
      item('사업보고서 (2024.12)', '20250310000001'),
      item('[기재정정]사업보고서 (2024.12)', '20250420000002'),
    ];
    expect(rcepts(items, new Map([['2024.12', '20250310000001']]))).toEqual([
      ['2024.12', '20250420000002'],
    ]);
  });

  it('현재 버전보다 rcept_no 가 작은 후보는 절대 등록하지 않는다 (되돌림 금지)', () => {
    const items = [item('사업보고서 (2024.12)', '20250310000001')];
    expect(rcepts(items, new Map([['2024.12', '20250420000002']]))).toEqual([]);
  });

  it('현재 버전이 있는 이전 연도의 정정도 등록하고, 최신 연도 신규 등록과 함께 오름차순으로 돌려준다', () => {
    const items = [
      item('사업보고서 (2023.12)', '20240312000001'),
      item('[기재정정]사업보고서 (2023.12)', '20240620000009'),
      item('사업보고서 (2024.12)', '20250310000003'),
    ];
    expect(rcepts(items, new Map([['2023.12', '20240312000001']]))).toEqual([
      ['2023.12', '20240620000009'],
      ['2024.12', '20250310000003'],
    ]);
  });

  it('첨부추가·첨부정정 접두 행도 후보가 된다 (현재 동작: 접두를 구분하지 않고 rcept_no 최댓값)', () => {
    const items = [
      item('사업보고서 (2024.12)', '20250310000001'),
      item('[첨부추가]사업보고서 (2024.12)', '20250315000002'),
    ];
    expect(rcepts(items)).toEqual([['2024.12', '20250315000002']]);
  });

  it('rcept_no 가 14자리 숫자가 아닌 행은 버리고 unparsed 로 센다', () => {
    const items = [
      item('사업보고서 (2024.12)', '2025031000001'),
      item('사업보고서 (2024.12)', 'abcdefghijklmn'),
      item('사업보고서 (2024.12)', '20250310000001'),
    ];
    const sel = selectReportCandidates(items, CORP, none);
    expect(sel.candidates.map((c) => c.rceptNo)).toEqual(['20250310000001']);
    expect(sel.unparsed).toBe(2);
  });

  it('corp_code 가 없거나 문자열이 아닌 행은 무시한다 (오류 없음)', () => {
    const bad = { ...item('사업보고서 (2024.12)', '20250310000001') } as Record<string, unknown>;
    delete bad.corp_code;
    expect(selectReportCandidates([bad as unknown as DartListItem], CORP, none).candidates).toEqual(
      [],
    );
  });

  it('빈 목록(013)이면 후보도 unparsed 도 0', () => {
    expect(selectReportCandidates([], CORP, none)).toEqual({ candidates: [], unparsed: 0 });
  });

  it('선택된 후보는 모두 사업보고서 기간을 가진다 (알림 비대상 periodic_report 불변식)', () => {
    const sel = selectReportCandidates(
      [
        item('사업보고서 (2024.12)', '20250310000001'),
        item('주요사항보고서(유상증자결정)', '20250311000002'),
        item('분기보고서 (2025.03)', '20250515000003'),
      ],
      CORP,
      none,
    );
    for (const c of sel.candidates) expect(c.item.report_nm).toMatch(/사업보고서/);
    expect(sel.candidates).toHaveLength(1);
  });
});

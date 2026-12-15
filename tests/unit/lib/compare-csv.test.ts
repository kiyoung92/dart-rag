// P3-M4 (P3-20, S12, D10): 재무 비교 CSV 작성기 — 수식 주입 방지(= + - @ TAB CR), 숫자 셀 무가공(음수 포함),
// RFC 4180 따옴표, UTF-8 BOM, CRLF, 행 종류별 값 의미(금액 정확값·비율·전환·빈 셀·차이), 파일 이름
import { describe, expect, it } from 'vitest';
import {
  COMPARE_CSV_HEADER,
  CSV_BOM,
  CSV_EOL,
  buildCompareCsv,
  compareCsvFilename,
  csvField,
  csvLine,
  escapeCsvText,
} from '@/lib/compare-csv';
import { COMPARE_ROWS, COMPARE_REASON_LABELS } from '@/lib/compare-metrics';
import { formatAmountBig } from '@/lib/compare-format';
import { DEFAULT_COMPARE_QUERY } from '@/lib/compare-query';
import { parseCsv } from '../../support/csv';
import { CA, CB, buildView, type ViewSpec } from '../../support/compare-view';

// 파서는 작성기와 독립적인 테스트용 RFC 4180 구현이다 (tests/support/csv.ts)
const URL_OF = (rceptNo: string) => `https://dart.example/dsaf001/main.do?rcpNo=${rceptNo}`;
const csvOf = (spec: ViewSpec, q = {}) =>
  buildCompareCsv(buildView(spec, q), { viewerUrl: URL_OF });
const rowsOf = (spec: ViewSpec, q = {}) => parseCsv(csvOf(spec, q).slice(1)).slice(1);

const COL = Object.fromEntries(COMPARE_CSV_HEADER.map((h, i) => [h, i])) as Record<
  (typeof COMPARE_CSV_HEADER)[number],
  number
>;

/** 지표 이름 + 구분 + 사업연도로 한 줄 */
function find(rows: string[][], label: string, slot: string, year: number): string[] {
  const r = rows.find(
    (x) =>
      x[COL['지표']] === label && x[COL['구분']] === slot && x[COL['사업연도']] === String(year),
  );
  expect(r, `줄 없음: ${label}/${slot}/${year}`).toBeDefined();
  return r!;
}

// ---------------------------------------------------------------------------
// 수식 주입 방지 (P3-20)
// ---------------------------------------------------------------------------

describe('escapeCsvText: 수식으로 읽힐 수 있는 첫 글자 (P3-20)', () => {
  it.each([
    ['=', '=1+1', "'=1+1"],
    ['+', '+1', "'+1"],
    ['-', '-x', "'-x"],
    ['@', '@SUM(A1)', "'@SUM(A1)"],
    ['TAB', '\tabc', "'\tabc"],
  ])('첫 글자 %s 는 앞에 작은따옴표를 붙인다', (_n, input, expected) => {
    expect(escapeCsvText(input)).toBe(expected);
  });

  it('첫 글자 CR 은 작은따옴표를 붙이고, CR 이 있으니 따옴표로도 감싼다', () => {
    expect(escapeCsvText('\rabc')).toBe(`"'\rabc"`);
  });

  it('접두어를 붙인 뒤 RFC 4180 따옴표를 적용한다 (순서)', () => {
    expect(escapeCsvText('=HYPERLINK("http://x","go")')).toBe(`"'=HYPERLINK(""http://x"",""go"")"`);
    expect(escapeCsvText('-a,b')).toBe(`"'-a,b"`);
  });

  it('첫 글자가 아니면 건드리지 않는다 (중간·끝의 = + - @)', () => {
    for (const v of ['a=1', 'a+b', '삼성-전자', 'x@y', '1-2', '가나다=']) {
      expect(escapeCsvText(v), v).toBe(v);
    }
  });

  it('앞 공백·전각 문자·이미 작은따옴표로 시작하는 값은 P3-20 목록 밖이라 그대로다', () => {
    expect(escapeCsvText(' =1')).toBe(' =1');
    expect(escapeCsvText('＝1')).toBe('＝1');
    expect(escapeCsvText("'=1")).toBe("'=1");
  });

  it('빈 문자열은 빈 문자열', () => {
    expect(escapeCsvText('')).toBe('');
  });

  it('LF 로 시작하면 P3-20 접두어는 없지만 따옴표로 감싼다 (줄 구분 보호)', () => {
    expect(escapeCsvText('\nabc')).toBe('"\nabc"');
  });

  it('쉼표·큰따옴표·CR·LF 는 따옴표로 감싸고 큰따옴표는 두 번 쓴다', () => {
    expect(escapeCsvText('a,b')).toBe('"a,b"');
    expect(escapeCsvText('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsvText('a\nb')).toBe('"a\nb"');
    expect(escapeCsvText('a\r\nb')).toBe('"a\r\nb"');
    expect(escapeCsvText('plain')).toBe('plain');
  });

  it('쓴 결과를 파서가 원래 텍스트(접두어 제외)로 되돌린다', () => {
    const samples = ['a,b', 'say "hi"', 'a\nb', '한글, "인용"\r\n줄바꿈', '=1,2', '"="'];
    for (const s of samples) {
      const written = escapeCsvText(s);
      const back = parseCsv(`${written}\r\n`)[0]![0]!;
      const expected = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
      expect(back, s).toBe(expected);
    }
  });
});

describe('csvField / csvLine: 숫자 셀은 그대로 (음수 포함)', () => {
  it.each(['0', '123', '-123', '-4.0', '12.3', '-0.1', '122129876850000000', '236459263000000'])(
    '숫자 셀 %s 는 접두어 없이 그대로 쓴다',
    (v) => {
      expect(csvField({ t: 'num', v })).toBe(v);
    },
  );

  it('같은 문자열도 텍스트 셀이면 음수는 접두어가 붙는다 (숫자와 텍스트의 차이)', () => {
    expect(csvField({ t: 'text', v: '-4.0' })).toBe("'-4.0");
    expect(csvField({ t: 'text', v: '12.3' })).toBe('12.3');
  });

  it.each([
    ['=1+1', "'=1+1"],
    ['+5', "'+5"],
    ['-', "'-"],
    ['1e5', '1e5'],
    ['007', '007'],
    ['1,5', '"1,5"'],
    ['', ''],
    ['1.', '1.'],
    ['@1', "'@1"],
    ['-007', "'-007"],
    ['--1', "'--1"],
  ])('숫자 형식이 아닌 숫자 셀 %j 는 텍스트로 낮춰 같은 규칙을 적용한다 (방어)', (v, expected) => {
    expect(csvField({ t: 'num', v })).toBe(expected);
  });

  it('csvLine 은 쉼표로 잇고 줄바꿈은 붙이지 않는다', () => {
    expect(
      csvLine([
        { t: 'num', v: '2025' },
        { t: 'text', v: '삼성,전자' },
        { t: 'num', v: '-5' },
        { t: 'text', v: '=x' },
      ]),
    ).toBe(`2025,"삼성,전자",-5,'=x`);
  });
});

// ---------------------------------------------------------------------------
// 형식: BOM, CRLF, 머리글
// ---------------------------------------------------------------------------

const SPEC: ViewSpec = {
  years: [2025, 2024],
  facts: {
    [CA]: {
      2025: [
        {
          rceptNo: '20260310000001',
          v: {
            revenue: '333605938000000',
            operating_income: '-400000',
            net_income: '1000000000',
            total_assets: '122129876850000000',
            total_liabilities: '10',
            total_equity: '100',
            current_assets: '2328',
            current_liabilities: '1000',
          },
        },
      ],
      2024: [
        {
          rceptNo: '20250310000001',
          v: { revenue: '300870900000000', operating_income: '100', net_income: '-5' },
        },
      ],
    },
    [CB]: {
      2025: [
        {
          rceptNo: '20260310000002',
          v: {
            revenue: '97146675000000',
            operating_income: '47206320000000',
            net_income: '2500000000',
            total_assets: '400',
            total_liabilities: '20',
            total_equity: '100',
            current_assets: '1858',
            current_liabilities: '1000',
          },
        },
      ],
      2024: [{ v: { revenue: '66192960000000', operating_income: '-3', net_income: '-5' } }],
    },
  },
};

describe('buildCompareCsv: 인코딩과 형식 (S12)', () => {
  const out = csvOf(SPEC);

  it('UTF-8 BOM(U+FEFF)으로 시작하고 UTF-8 바이트로는 EF BB BF 다', () => {
    expect(CSV_BOM).toBe('﻿');
    expect(out.startsWith('﻿')).toBe(true);
    const bytes = new TextEncoder().encode(out);
    expect([bytes[0], bytes[1], bytes[2]]).toEqual([0xef, 0xbb, 0xbf]);
    // BOM 은 한 번뿐이다
    expect(out.indexOf('﻿', 1)).toBe(-1);
  });

  it('줄바꿈은 CRLF 뿐이고 마지막 줄도 CRLF 로 끝난다 (인용된 필드 밖에 단독 LF/CR 없음)', () => {
    expect(CSV_EOL).toBe('\r\n');
    expect(out.endsWith('\r\n')).toBe(true);
    const body = out.slice(1).replace(/"(?:[^"]|"")*"/g, '""');
    expect(body.replace(/\r\n/g, '')).not.toMatch(/[\r\n]/);
  });

  it('첫 줄은 12열 머리글이다', () => {
    const first = out.slice(1).split('\r\n')[0];
    expect(first).toBe('사업연도,구분,회사,기준,결산일,통화,지표 그룹,지표,값,단위,비고,출처');
    expect(COMPARE_CSV_HEADER).toHaveLength(12);
  });

  it('모든 줄이 12열이다', () => {
    for (const r of parseCsv(out.slice(1))) expect(r).toHaveLength(12);
  });

  it('한글이 깨지지 않고 UTF-8 로 왕복된다', () => {
    const decoded = new TextDecoder('utf-8', { ignoreBOM: true }).decode(
      new TextEncoder().encode(out),
    );
    expect(decoded).toBe(out);
    expect(out).toContain('가나다');
    expect(out).toContain('매출액');
    expect(out).toContain('차이 (A − B)');
  });

  it('데이터 줄 수 = 21 행 × 열 수 (회사 열 4 + 차이 열 1)', () => {
    const view = buildView(SPEC);
    expect(COMPARE_ROWS).toHaveLength(21);
    expect(view.columns).toHaveLength(5);
    expect(parseCsv(out.slice(1)).length - 1).toBe(21 * 5);
  });

  it('행 순서: 고정 21행 순서대로, 각 행 안에서는 최신 연도 A, B, 차이, 이전 연도 A, B', () => {
    const rows = rowsOf(SPEC);
    const labels = [...new Set(rows.map((r) => r[COL['지표']]))];
    expect(labels).toEqual(COMPARE_ROWS.map((r) => r.label));
    const rev = rows.filter((r) => r[COL['지표']] === '매출액');
    expect(rev.map((r) => `${r[COL['사업연도']]}/${r[COL['구분']]}`)).toEqual([
      '2025/회사 A',
      '2025/회사 B',
      '2025/차이 (A − B)',
      '2024/회사 A',
      '2024/회사 B',
    ]);
  });

  it('corp_code·rcept_no 열이 없다 (엑셀이 앞자리 0 을 지운다)', () => {
    for (const h of COMPARE_CSV_HEADER) expect(h).not.toMatch(/corp|rcept|회사 코드|접수/i);
  });
});

// ---------------------------------------------------------------------------
// 값의 의미 (행 종류별)
// ---------------------------------------------------------------------------

describe('buildCompareCsv: 금액은 화면 단위와 무관한 정확한 원 단위 정수 (P3-20)', () => {
  it.each(['eok', 'mil', 'won'] as const)('unit=%s 여도 값은 같다', (unit) => {
    const rows = rowsOf(SPEC, { unit });
    expect(find(rows, '매출액', '회사 A', 2025)[COL['값']]).toBe('333605938000000');
    expect(find(rows, '매출액', '회사 A', 2025)[COL['단위']]).toBe('원');
    expect(find(rows, '자산총계', '회사 A', 2025)[COL['값']]).toBe('122129876850000000'); // 2^53 초과
  });

  it('음수 금액은 접두어 없이 그대로 숫자다 (수식 주입 방지가 숫자를 망가뜨리지 않는다)', () => {
    const r = find(rowsOf(SPEC), '영업이익', '회사 A', 2025);
    expect(r[COL['값']]).toBe('-400000');
    expect(csvOf(SPEC)).toContain(',-400000,원,');
    expect(csvOf(SPEC)).not.toContain("'-400000");
  });

  it('억원 화면에서 0.0 으로 보이는 값도 CSV 에는 정확값이 있다', () => {
    const view = buildView(SPEC, { unit: 'eok' });
    const i = view.columns.findIndex(
      (c) => c.kind === 'company' && c.slot === 'a' && c.year === 2025,
    );
    const cell = view.rows.find((r) => r.key === 'operating_income')!.cells[i]!;
    expect(cell.text).toBe('0.0');
    expect(find(rowsOf(SPEC), '영업이익', '회사 A', 2025)[COL['값']]).toBe('-400000');
  });

  it('모든 금액 값 줄에서 formatAmountBig(값, 화면 단위) 가 화면 셀 text 와 같다 (화면 값과 정확히 같은 값)', () => {
    for (const unit of ['eok', 'mil', 'won'] as const) {
      const view = buildView(SPEC, { unit });
      const csv = parseCsv(buildCompareCsv(view, { viewerUrl: URL_OF }).slice(1)).slice(1);
      let k = 0;
      let checked = 0;
      for (const r of view.rows) {
        for (const [ci, col] of view.columns.entries()) {
          const line = csv[k]!;
          k += 1;
          const cell = r.cells[ci]!;
          if (cell.kind !== 'value' || r.kind !== 'amount') continue;
          expect(line[COL['단위']]).toBe('원');
          expect(formatAmountBig(BigInt(line[COL['값']]!), unit, col.kind === 'diff')).toBe(
            cell.text,
          );
          checked += 1;
        }
      }
      expect(k).toBe(csv.length);
      expect(checked).toBeGreaterThan(10);
    }
  });

  it('차이 열: 정확한 A − B, 단위 원, 통화 KRW, 회사 이름 쌍, 출처 없음', () => {
    const rows = rowsOf(SPEC);
    const d = find(rows, '매출액', '차이 (A − B)', 2025);
    expect(d[COL['값']]).toBe('236459263000000');
    expect(d[COL['단위']]).toBe('원');
    expect(d[COL['통화']]).toBe('KRW');
    expect(d[COL['회사']]).toBe('가나다 − 라마바');
    expect(d[COL['기준']]).toBe('연결');
    expect(d[COL['결산일']]).toBe('');
    expect(d[COL['출처']]).toBe('');
    expect(find(rows, '영업이익', '차이 (A − B)', 2025)[COL['값']]).toBe('-47206320400000');
  });

  it('회사 열: 연도, 회사 이름, 기준, 결산일(YYYY.MM.DD), 통화, 지표 그룹, 출처 URL', () => {
    const r = find(rowsOf(SPEC), '매출액', '회사 A', 2025);
    expect(r[COL['회사']]).toBe('가나다');
    expect(r[COL['기준']]).toBe('연결');
    expect(r[COL['결산일']]).toBe('2025.12.31');
    expect(r[COL['통화']]).toBe('KRW');
    expect(r[COL['지표 그룹']]).toBe('손익계산서');
    expect(r[COL['비고']]).toBe('');
    expect(r[COL['출처']]).toBe(URL_OF('20260310000001'));
    expect(r[COL['출처']]).toMatch(/^https:\/\//); // 항상 절대 URL
  });
});

describe('buildCompareCsv: 비율·증감률·전환·빈 셀', () => {
  const rows = rowsOf(SPEC);

  it('비율은 화면과 같은 소수 첫째 자리 값, 단위 %, 숫자 셀', () => {
    const r = find(rows, '부채비율', '회사 A', 2025);
    expect(r[COL['값']]).toBe('10.0');
    expect(r[COL['단위']]).toBe('%');
    expect(find(rows, '유동비율', '회사 A', 2025)[COL['값']]).toBe('232.8');
  });

  it('비율 차이는 %p 이고 음수는 접두어 없이 숫자다', () => {
    const r = find(rows, '부채비율', '차이 (A − B)', 2025);
    expect(r[COL['값']]).toBe('-10.0');
    expect(r[COL['단위']]).toBe('%p');
    expect(r[COL['통화']]).toBe('KRW');
    expect(csvOf(SPEC)).toContain(',-10.0,%p,');
  });

  it('증감률은 + 부호 없이 소수 첫째 자리, 단위 %', () => {
    const r = find(rows, '매출액 증감률', '회사 A', 2025);
    expect(r[COL['값']]).toMatch(/^-?[0-9]+\.[0-9]$/);
    expect(r[COL['값']]).not.toContain('+');
    expect(r[COL['값']]).not.toContain('%');
    expect(r[COL['단위']]).toBe('%');
  });

  it('전환 라벨: 값·단위는 비고, 사유는 비고에 (흑자전환 / 적자전환 / 적자지속)', () => {
    const t = (a24: string, a25: string) =>
      rowsOf({
        years: [2025, 2024],
        facts: {
          [CA]: {
            2025: [{ v: { operating_income: a25 } }],
            2024: [{ v: { operating_income: a24 } }],
          },
        },
      }).find(
        (r) =>
          r[COL['지표']] === '영업이익 증감률' &&
          r[COL['구분']] === '회사 A' &&
          r[COL['사업연도']] === '2025',
      )!;
    for (const [a24, a25, label] of [
      ['-100', '100', '흑자전환'],
      ['100', '-100', '적자전환'],
      ['-100', '-50', '적자지속'],
    ] as const) {
      const r = t(a24, a25);
      expect(r[COL['값']], label).toBe('');
      expect(r[COL['단위']], label).toBe('');
      expect(r[COL['비고']], label).toBe(label);
    }
  });

  it('빈 셀: 값·단위는 비고에 사유 전체 문구', () => {
    const r = find(rows, '자본금', '회사 A', 2025);
    expect(r[COL['값']]).toBe('');
    expect(r[COL['단위']]).toBe('');
    expect(r[COL['비고']]).toBe(COMPARE_REASON_LABELS.missing.full);
    const cap = find(rows, '자본금', '차이 (A − B)', 2025);
    expect(cap[COL['값']]).toBe('');
    expect(cap[COL['통화']]).toBe(''); // 값이 없으면 통화도 비운다
    expect(cap[COL['비고']]).not.toBe('');
  });

  it('분모가 0 인 비율은 사유 문구', () => {
    const r = rowsOf({
      years: [2025],
      facts: { [CA]: { 2025: [{ v: { operating_income: '5', revenue: '0' } }] } },
    }).find((x) => x[COL['지표']] === '영업이익률' && x[COL['구분']] === '회사 A')!;
    expect(r[COL['값']]).toBe('');
    expect(r[COL['비고']]).toBe(COMPARE_REASON_LABELS.zero_denominator.full);
  });
});

describe('buildCompareCsv: 외화·기준·열 구성', () => {
  const usd: ViewSpec = {
    years: [2025],
    facts: {
      [CA]: { 2025: [{ currency: 'USD', v: { revenue: '6180000000', total_assets: '123' } }] },
      [CB]: { 2025: [{ currency: 'KRW', v: { revenue: '9714667500000' } }] },
    },
  };

  it('외화 열의 금액 단위는 통화 코드이고 값은 그 통화의 정확한 정수다', () => {
    const r = find(rowsOf(usd), '매출액', '회사 A', 2025);
    expect(r[COL['통화']]).toBe('USD');
    expect(r[COL['값']]).toBe('6180000000');
    expect(r[COL['단위']]).toBe('USD');
  });

  it('통화가 다르면 차이 열은 값이 없고 사유가 비고에 있다', () => {
    const r = find(rowsOf(usd), '매출액', '차이 (A − B)', 2025);
    expect(r[COL['값']]).toBe('');
    expect(r[COL['비고']]).toBe(COMPARE_REASON_LABELS.currency_mismatch.full);
  });

  it('외화여도 비율은 %', () => {
    const rows = rowsOf({
      years: [2025],
      facts: {
        [CA]: { 2025: [{ currency: 'USD', v: { total_liabilities: '10', total_equity: '40' } }] },
      },
    });
    const r = find(rows, '부채비율', '회사 A', 2025);
    expect(r[COL['값']]).toBe('25.0');
    expect(r[COL['단위']]).toBe('%');
  });

  it('회사 하나뿐이면 차이 열과 회사 B 줄이 없다', () => {
    const rows = rowsOf(SPEC, { b: null });
    expect(rows.some((r) => r[COL['구분']] === '차이 (A − B)')).toBe(false);
    expect(rows.some((r) => r[COL['구분']] === '회사 B')).toBe(false);
    expect(rows.length).toBe(21 * 2);
  });

  it('데이터 없는 열은 기준·결산일·출처가 비어 있다', () => {
    const rows = rowsOf(
      {
        years: [2025, 2024],
        facts: { [CA]: { 2025: [{ v: { revenue: '1' } }] } },
      },
      { b: null },
    );
    const r = find(rows, '매출액', '회사 A', 2024);
    expect(r[COL['기준']]).toBe('');
    expect(r[COL['결산일']]).toBe('');
    expect(r[COL['출처']]).toBe('');
    expect(r[COL['비고']]).toBe(COMPARE_REASON_LABELS.missing.full);
  });

  it('basis=ofs 이면 별도 기준 라벨', () => {
    const rows = rowsOf(
      { years: [2025], facts: { [CA]: { 2025: [{ fs: 'OFS', v: { revenue: '1' } }] } } },
      { b: null, basis: 'ofs' },
    );
    expect(find(rows, '매출액', '회사 A', 2025)[COL['기준']]).toBe('별도');
  });
});

// ---------------------------------------------------------------------------
// 적대적 회사 이름 (수식 주입, 따옴표, 줄바꿈)
// ---------------------------------------------------------------------------

describe('buildCompareCsv: 적대적 회사 이름', () => {
  const hostile = (name: string) =>
    ({
      years: [2025],
      names: { [CA]: name },
      facts: { [CA]: { 2025: [{ v: { revenue: '5' } }] } },
    }) satisfies ViewSpec;

  it.each([
    ['=HYPERLINK("http://evil","x")', `'=HYPERLINK("http://evil","x")`],
    ['+cmd|calc', "'+cmd|calc"],
    ['-2+3', "'-2+3"],
    ['@SUM(1)', "'@SUM(1)"],
    ['\t=1', "'\t=1"],
  ])('회사 이름 %j 는 접두어로 무력화되고 파서가 되돌린다', (name, expectedCell) => {
    const out = csvOf(hostile(name), { b: null });
    const rows = parseCsv(out.slice(1)).slice(1);
    const r = find(rows, '매출액', '회사 A', 2025);
    expect(r[COL['회사']]).toBe(expectedCell);
    // 수식 첫 글자로 시작하는 필드가 하나도 없다
    for (const line of rows) {
      for (const f of line) expect(f, name).not.toMatch(/^[=+@\t\r]/);
    }
  });

  it('쉼표·큰따옴표·줄바꿈이 있어도 열 수가 어긋나지 않는다', () => {
    const name = '가"나,다\n라';
    const rows = parseCsv(csvOf(hostile(name), { b: null }).slice(1));
    for (const r of rows) expect(r).toHaveLength(12);
    expect(find(rows.slice(1), '매출액', '회사 A', 2025)[COL['회사']]).toBe(name);
  });

  it('스크립트 문자열은 텍스트로 그대로 (CSV 는 HTML 이 아니다)', () => {
    const name = '<script>alert(1)</script>';
    const rows = rowsOf(hostile(name), { b: null });
    expect(find(rows, '매출액', '회사 A', 2025)[COL['회사']]).toBe(name);
  });

  it('차이 열의 회사 이름 쌍도 첫 글자는 A 의 이름이므로 수식 이름이 무력화된다', () => {
    const rows = rowsOf(
      {
        years: [2025],
        names: { [CA]: '=EVIL()' },
        facts: {
          [CA]: { 2025: [{ v: { revenue: '5' } }] },
          [CB]: { 2025: [{ v: { revenue: '3' } }] },
        },
      },
      {},
    );
    const d = find(rows, '매출액', '차이 (A − B)', 2025);
    expect(d[COL['회사']]).toBe("'=EVIL() − 라마바");
    expect(d[COL['값']]).toBe('2');
  });
});

// ---------------------------------------------------------------------------
// 파일 이름
// ---------------------------------------------------------------------------

describe('compareCsvFilename: ASCII, 헤더 주입 불가 (결정 4)', () => {
  it('compare-{a}-{b}-{basis}.csv', () => {
    expect(
      compareCsvFilename({ ...DEFAULT_COMPARE_QUERY, a: '00126380', b: '00164779', basis: 'cfs' }),
    ).toBe('compare-00126380-00164779-cfs.csv');
  });

  it('기본 basis 는 auto, b 가 없으면 생략', () => {
    expect(compareCsvFilename({ a: '00126380' })).toBe('compare-00126380-auto.csv');
    expect(compareCsvFilename({})).toBe('compare-auto.csv');
  });

  it('같은 회사는 한 번만, 형식이 아닌 코드는 버린다', () => {
    expect(compareCsvFilename({ a: '00126380', b: '00126380', basis: 'ofs' })).toBe(
      'compare-00126380-ofs.csv',
    );
    expect(compareCsvFilename({ a: 'abc"\r\nX: y', b: '00164779' })).toBe(
      'compare-00164779-auto.csv',
    );
  });

  it('잘못된 basis 는 auto 로 (사용자 입력이 파일 이름에 새지 않는다)', () => {
    expect(compareCsvFilename({ a: '00126380', basis: 'x"; filename="evil' as never })).toBe(
      'compare-00126380-auto.csv',
    );
  });

  it('결과는 ASCII 안전 문자뿐이다', () => {
    for (const q of [
      { a: '00126380', b: '00164779', basis: 'cfs' as const },
      { a: '한글', b: '"', basis: 'ofs' as const },
      {},
    ]) {
      expect(compareCsvFilename(q)).toMatch(/^compare(-[0-9a-z]+)+\.csv$/);
    }
  });
});

// ---------------------------------------------------------------------------
// 정적 성질
// ---------------------------------------------------------------------------

describe('buildCompareCsv: 입력을 바꾸지 않는다', () => {
  it('같은 입력은 같은 출력 (순수)', () => {
    const view = buildView(SPEC);
    const before = JSON.stringify(view);
    expect(buildCompareCsv(view, { viewerUrl: URL_OF })).toBe(
      buildCompareCsv(view, { viewerUrl: URL_OF }),
    );
    expect(JSON.stringify(view)).toBe(before);
  });
});

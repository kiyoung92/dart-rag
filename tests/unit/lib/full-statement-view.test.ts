// P3-M3 (P3-16, P3-17, P3-5 analog): 전체 재무제표 뷰 모델 — 표준 account_id 정렬, IS+CIS 합치기, 중복·비표준 행 분리,
// 앵커 병합 순서, 기준(basis)·연도·통화 규칙, 금액 BigInt 정확성(2^53+1), 열 상태, 관리자 필드 노출 규칙
import { describe, expect, it } from 'vitest';
import {
  FULL_STATEMENT_CURRENCY_MISMATCH_MESSAGE,
  FULL_STATEMENT_FRACTION_REJECTED_MESSAGE,
  FULL_STATEMENT_PENDING_LABEL,
  FULL_STATEMENT_SOURCE_NOTE,
  FULL_STATEMENT_STATE_MESSAGES,
  FULL_STATEMENT_UNWATCHED_HINT,
  FULL_STATEMENT_WATCH_HINT,
  buildFullStatementView,
  mergeAnchorOrder,
  resolveFullFsDiv,
  resolveFullStatementYear,
  type FullStatementCompanyDTO,
  type FullStatementDataDTO,
  type FullStatementRowsDTO,
  type FullStatementSnapshotDTO,
  type FullStatementView,
} from '@/lib/full-statement-view';
import { parseFullStatementQuery, type FullStatementQueryShape } from '@/lib/full-statement-query';
import type { FinFullStoredRow } from '@/lib/fin-full';

const A = '00000001';
const B = '00000002';
const YEARS = [2025, 2024, 2023, 2022, 2021];

const row = (
  sj: FinFullStoredRow['sj'],
  id: string,
  nm: string,
  amt: string | null,
  extra: Partial<FinFullStoredRow> = {},
): FinFullStoredRow => ({ sj, id, nm, detail: '-', ord: 1, amt, ...extra });

const company = (
  code: string,
  name: string,
  over: Partial<FullStatementCompanyDTO> = {},
): FullStatementCompanyDTO => ({
  corpCode: code,
  corpName: name,
  stockCode: '100001',
  isWatched: false,
  pending: false,
  ...over,
});

const snap = (
  corp: string,
  year: number,
  fsDiv: 'CFS' | 'OFS',
  over: Partial<FullStatementSnapshotDTO> = {},
): FullStatementSnapshotDTO => ({
  corpCode: corp,
  bsnsYear: year,
  fsDiv,
  status: 'ok',
  rceptNo: `${year + 1}0301000${corp.slice(-2)}1`,
  currency: 'KRW',
  fetchedAt: '2026-12-15T03:00:00.000Z',
  rowCount: 5,
  rejectedCount: 0,
  periodEnd: `${year}-12-31`,
  sourceHref: `/filings/${year + 1}0301000${corp.slice(-2)}1`,
  sourceKind: 'filing',
  errorClass: null,
  dartStatus: null,
  consecutiveFailures: null,
  ...over,
});

const stmt = (
  corp: string,
  year: number,
  fsDiv: 'CFS' | 'OFS',
  rows: FinFullStoredRow[],
  invalidRows = 0,
): FullStatementRowsDTO => ({ corpCode: corp, bsnsYear: year, fsDiv, rows, invalidRows });

const data = (over: Partial<FullStatementDataDTO> = {}): FullStatementDataDTO => ({
  years: YEARS,
  year: 2025,
  adminDetails: false,
  companies: [company(A, '가나다'), company(B, '라마바')],
  snapshots: [],
  statements: [],
  ...over,
});

const query = (over: Partial<FullStatementQueryShape> = {}): FullStatementQueryShape => ({
  a: A,
  b: B,
  unit: 'eok',
  basis: 'auto',
  metric: 'revenue',
  year: null,
  sj: 'bs',
  ...over,
});

const build = (d: FullStatementDataDTO, q = query(), problems = [] as never[]) =>
  buildFullStatementView(d, q, problems);

/** 두 표(IS + CIS) 회사 A 와 CIS 만 있는 회사 B 의 손익 행 */
const aPl = [
  row('IS', 'ifrs-full_Revenue', '매출액', '1000000000'),
  row('IS', 'ifrs-full_ProfitLoss', '당기순이익(손실)', '100000000'),
  row('CIS', 'ifrs-full_ProfitLoss', '당기순이익(손실)', '100000000'),
  row('CIS', 'ifrs-full_ComprehensiveIncome', '총포괄손익', '120000000'),
];
const bPl = [
  row('CIS', 'ifrs-full_Revenue', '수익(매출액)', '2000000000'),
  row('CIS', 'ifrs-full_ProfitLoss', '당기순이익(손실)', '200000000'),
  row('CIS', 'ifrs-full_ComprehensiveIncome', '총포괄손익', '210000000'),
];

const okData = (aRows: FinFullStoredRow[], bRows: FinFullStoredRow[], over = {}) =>
  data({
    snapshots: [snap(A, 2025, 'CFS'), snap(B, 2025, 'CFS')],
    statements: [stmt(A, 2025, 'CFS', aRows), stmt(B, 2025, 'CFS', bRows)],
    ...over,
  });

const textsOf = (v: FullStatementView) =>
  v.bodies.flatMap((b) => b.rows.flatMap((r) => r.cells.map((c) => c.text)));
const aligned = (v: FullStatementView) => v.bodies.find((b) => b.kind === 'aligned')!;
const unaligned = (v: FullStatementView, slot: 'a' | 'b') =>
  v.bodies.find((b) => b.kind === 'unaligned' && b.slot === slot);

describe('mergeAnchorOrder (정렬 규칙 2)', () => {
  it('B 에만 있는 앵커는 B 순서에서 바로 앞의 이미 놓인 B 앵커 다음에 넣는다', () => {
    expect(mergeAnchorOrder(['x', 'y', 'z'], ['x', 'n', 'z'])).toEqual(['x', 'n', 'y', 'z']);
    expect(mergeAnchorOrder(['x', 'y', 'z'], ['y', 'n', 'z'])).toEqual(['x', 'y', 'n', 'z']);
  });

  it('앞에 놓인 B 앵커가 없으면 맨 위에 넣고, B 에만 있는 앵커끼리는 B 순서를 지킨다', () => {
    expect(mergeAnchorOrder(['x', 'y'], ['n1', 'n2', 'x'])).toEqual(['n1', 'n2', 'x', 'y']);
    expect(mergeAnchorOrder(['x', 'y'], ['x', 'n1', 'n2'])).toEqual(['x', 'n1', 'n2', 'y']);
  });

  it('A 가 비어 있으면 B 순서 그대로, B 가 비어 있으면 A 순서 그대로', () => {
    expect(mergeAnchorOrder([], ['p', 'q'])).toEqual(['p', 'q']);
    expect(mergeAnchorOrder(['p', 'q'], [])).toEqual(['p', 'q']);
    expect(mergeAnchorOrder([], [])).toEqual([]);
  });

  it('두 회사의 상대 순서를 모두 보존하고 결정적이다 (같은 입력 → 같은 출력, 입력 불변)', () => {
    const a = ['a1', 'c', 'a2', 'e'];
    const b = ['b0', 'a1', 'b1', 'c', 'b2', 'e', 'b3'];
    const m = mergeAnchorOrder(a, b);
    expect(mergeAnchorOrder(a, b)).toEqual(m);
    expect(a).toEqual(['a1', 'c', 'a2', 'e']);
    const pos = (id: string) => m.indexOf(id);
    for (const order of [a, b]) {
      for (let i = 1; i < order.length; i++)
        expect(pos(order[i - 1]!)).toBeLessThan(pos(order[i]!));
    }
    expect(new Set(m).size).toBe(m.length);
    expect(m).toHaveLength(new Set([...a, ...b]).size);
  });
});

describe('P3-16b: 표준 account_id 정렬과 비표준 행 분리', () => {
  const bsA = [
    row('BS', 'ifrs-full_Assets', '자산총계', '5000000000'),
    row('BS', '-표준계정코드 미사용-', 'A사 전용 자산', '300'),
    row('BS', 'ifrs-full_Liabilities', '부채총계', '2000000000'),
  ];
  const bsB = [
    row('BS', 'ifrs-full_Assets', '자산 총계', '9000000000'),
    row('BS', 'dart_OtherThing', '기타(dart)', '7'),
    row('BS', '-표준계정코드 미사용-', 'B사 전용 자산', '400'),
    row('BS', 'ifrs-full_Liabilities', '부채총계', '3000000000'),
  ];

  it('같은 표준 ID 만 한 행에 나란히 놓고, B 의 계정명이 다르면 둘째 줄에 B 이름을 붙인다', () => {
    const v = build(okData(bsA, bsB));
    const rows = aligned(v).rows;
    expect(rows.map((r) => r.accountId)).toEqual([
      'ifrs-full_Assets',
      'dart_OtherThing',
      'ifrs-full_Liabilities',
    ]);
    expect(rows[0]).toMatchObject({
      label: '자산총계',
      secondaryLabel: '(라마바: 자산 총계)',
    });
    expect(rows[0]!.cells.map((c) => c.text)).toEqual(['50.0', '90.0']);
    expect(rows[2]!.secondaryLabel).toBeNull(); // 이름이 같으면 둘째 줄 없음
  });

  it('한쪽에만 있는 표준 계정은 반대쪽 칸이 "—"(데이터 없음) 이다', () => {
    const v = build(okData(bsA, bsB));
    const only = aligned(v).rows.find((r) => r.accountId === 'dart_OtherThing')!;
    expect(only.label).toBe('기타(dart)');
    expect(only.cells[0]).toEqual({ kind: 'empty', text: '—', srLabel: '데이터 없음' });
    expect(only.cells[1]).toMatchObject({ kind: 'value' });
  });

  it('비표준 행은 회사별 "표준 계정 코드 없음" 본문에 따로 두고 반대쪽 칸은 "비교 대상 아님"이다', () => {
    const v = build(okData(bsA, bsB));
    const ua = unaligned(v, 'a')!;
    const ub = unaligned(v, 'b')!;
    expect(ua.label).toBe('가나다 — 표준 계정 코드 없음');
    expect(ub.label).toBe('라마바 — 표준 계정 코드 없음');
    expect(ua.rows.map((r) => r.label)).toEqual(['A사 전용 자산']);
    expect(ua.rows[0]!.cells[0]).toMatchObject({ kind: 'value', text: '0.0' });
    expect(ua.rows[0]!.cells[1]).toEqual({ kind: 'empty', text: '—', srLabel: '비교 대상 아님' });
    expect(ub.rows[0]!.cells[0]).toEqual({ kind: 'empty', text: '—', srLabel: '비교 대상 아님' });
    // 같은 이름이라도 비표준 행끼리는 절대 한 행으로 합치지 않는다
    expect(aligned(v).rows.some((r) => r.accountId === '-표준계정코드 미사용-')).toBe(false);
  });

  it('정렬 본문이 먼저, 그다음 A, 그다음 B 의 정렬하지 않은 본문 순서이다', () => {
    const v = build(okData(bsA, bsB));
    expect(v.bodies.map((b) => b.key)).toEqual(['aligned', 'unaligned-a', 'unaligned-b']);
    expect(aligned(v).label).toBeNull();
  });

  it('정렬하지 않은 행이 없으면 그 회사의 본문을 만들지 않는다', () => {
    const v = build(
      okData(
        [row('BS', 'ifrs-full_Assets', '자산총계', '1')],
        [row('BS', 'ifrs-full_Assets', '자산총계', '2')],
      ),
    );
    expect(v.bodies.map((b) => b.key)).toEqual(['aligned']);
  });

  it('B 에만 있는 표준 계정을 A 의 순서를 깨지 않고 B 순서 위치에 끼워 넣는다', () => {
    const v = build(
      okData(
        [row('BS', 'ifrs-full_Assets', '자산', '1'), row('BS', 'ifrs-full_Equity', '자본', '2')],
        [
          row('BS', 'ifrs-full_Assets', '자산', '1'),
          row('BS', 'ifrs-full_Liabilities', '부채', '3'),
          row('BS', 'ifrs-full_Equity', '자본', '2'),
        ],
      ),
    );
    expect(aligned(v).rows.map((r) => r.accountId)).toEqual([
      'ifrs-full_Assets',
      'ifrs-full_Liabilities',
      'ifrs-full_Equity',
    ]);
  });

  it('행 라벨은 A 이름, A 에 없으면 B 이름이다', () => {
    const v = build(
      okData(
        [row('BS', 'ifrs-full_Assets', 'A자산', '1')],
        [
          row('BS', 'ifrs-full_Liabilities', 'B부채', '3'),
          row('BS', 'ifrs-full_Assets', 'B자산', '2'),
        ],
      ),
    );
    const byId = Object.fromEntries(aligned(v).rows.map((r) => [r.accountId, r]));
    expect(byId['ifrs-full_Liabilities']!.label).toBe('B부채');
    expect(byId['ifrs-full_Liabilities']!.secondaryLabel).toBeNull(); // 한쪽에만 있으면 둘째 줄 없음
    expect(byId['ifrs-full_Assets']!.secondaryLabel).toBe('(라마바: B자산)');
  });
});

describe('P3-16a/b: 손익계산서 탭은 IS 다음 CIS 를 합친다 (두 표 회사 vs 한 표 회사)', () => {
  const v = build(okData(aPl, bPl), query({ sj: 'pl' }));

  it('두 표(IS+CIS) 회사의 매출액과 CIS 만 보고한 회사의 매출액이 같은 표준 ID 로 한 행에 정렬된다', () => {
    const rev = aligned(v).rows.find((r) => r.accountId === 'ifrs-full_Revenue')!;
    expect(rev.cells.map((c) => c.text)).toEqual(['10.0', '20.0']);
    expect(rev.secondaryLabel).toBe('(라마바: 수익(매출액))');
  });

  it('IS·CIS 에 모두 있는 ifrs-full_ProfitLoss 는 첫 행만 정렬하고 두 번째는 숨기지 않고 정렬하지 않은 행으로 둔다', () => {
    const profit = aligned(v).rows.filter((r) => r.accountId === 'ifrs-full_ProfitLoss');
    expect(profit).toHaveLength(1);
    const ua = unaligned(v, 'a')!;
    expect(ua.rows.map((r) => r.accountId)).toEqual(['ifrs-full_ProfitLoss']);
    expect(ua.rows[0]!.cells[0]).toMatchObject({ kind: 'value', text: '1.0' });
    expect(unaligned(v, 'b')).toBeUndefined();
  });

  it('A 의 모든 값이 화면 어딘가에 있다 (값을 숨기지 않는다: 저장 행 수 = 정렬된 A 칸 + 정렬하지 않은 A 행)', () => {
    const aValueCells =
      aligned(v).rows.filter((r) => r.cells[0]!.kind === 'value').length +
      (unaligned(v, 'a')?.rows.length ?? 0);
    expect(aValueCells).toBe(aPl.length);
  });

  it('손익 탭에는 BS·CF·SCE 행이 들어오지 않는다', () => {
    const mixed = [
      ...aPl,
      row('BS', 'ifrs-full_Assets', '자산총계', '1'),
      row('CF', 'ifrs-full_CashFlowsFromUsedInOperatingActivities', '영업현금', '1'),
      row('SCE', 'ifrs-full_Equity', '자본', '1'),
    ];
    const view = build(okData(mixed, bPl), query({ sj: 'pl' }));
    const ids = view.bodies.flatMap((b) => b.rows.map((r) => r.accountId));
    expect(ids).not.toContain('ifrs-full_Assets');
    expect(ids).not.toContain('ifrs-full_CashFlowsFromUsedInOperatingActivities');
    expect(ids).not.toContain('ifrs-full_Equity');
  });

  it('현금흐름표 탭은 CF 행만, 재무상태표 탭은 BS 행만 보여 준다 (자본변동표는 표시하지 않는다)', () => {
    const all = [
      ...aPl,
      row('BS', 'ifrs-full_Assets', '자산총계', '1'),
      row('CF', 'ifrs-full_CashFlowsFromUsedInOperatingActivities', '영업현금', '1'),
      row('SCE', 'ifrs-full_Equity', '자본', '1', { detail: 'x|y' }),
    ];
    const cf = build(okData(all, all), query({ sj: 'cf' }));
    expect(aligned(cf).rows.map((r) => r.accountId)).toEqual([
      'ifrs-full_CashFlowsFromUsedInOperatingActivities',
    ]);
    const bs = build(okData(all, all), query({ sj: 'bs' }));
    expect(aligned(bs).rows.map((r) => r.accountId)).toEqual(['ifrs-full_Assets']);
    const everyId = [cf, bs, v].flatMap((x) => x.bodies.flatMap((b) => b.rows.map((r) => r.key)));
    expect(everyId.join('|')).not.toContain('SCE');
  });
});

describe('P3-5 analog: 금액은 BigInt 로만 계산·표시한다', () => {
  const huge = [row('BS', 'ifrs-full_Assets', '자산총계', '9007199254740993')];

  it('2^53 + 1 을 원 단위로 정확히 표시한다 (Number 로 바꾸면 ...992 가 된다)', () => {
    const v = build(okData(huge, huge), query({ unit: 'won' }));
    expect(aligned(v).rows[0]!.cells.map((c) => c.text)).toEqual([
      '9,007,199,254,740,993',
      '9,007,199,254,740,993',
    ]);
  });

  it('단위별 표시와 0 에서 먼 쪽 반올림: 억(소수 1자리)·백만(정수)·원', () => {
    const rows = [
      row('BS', 'ifrs-full_Assets', '자산', '1234567890'),
      row('BS', 'ifrs-full_Liabilities', '부채', '-1234567890'),
    ];
    const text = (unit: 'eok' | 'mil' | 'won') =>
      aligned(build(okData(rows, rows), query({ unit }))).rows.map((r) => r.cells[0]!.text);
    expect(text('eok')).toEqual(['12.3', '-12.3']);
    expect(text('mil')).toEqual(['1,235', '-1,235']);
    expect(text('won')).toEqual(['1,234,567,890', '-1,234,567,890']);
  });

  it('음수 셀은 negative 이고 ASCII 마이너스를 쓴다. 0 은 negative 가 아니며 "-0" 이 나오지 않는다', () => {
    const rows = [
      row('BS', 'ifrs-full_Assets', '자산', '-500000000'),
      row('BS', 'ifrs-full_Liabilities', '부채', '0'),
      row('BS', 'ifrs-full_Equity', '자본', '-1'), // 억 단위로 반올림하면 0
    ];
    const v = build(okData(rows, rows));
    const cells = aligned(v).rows.map((r) => r.cells[0]!);
    expect(cells[0]).toEqual({ kind: 'value', text: '-5.0', negative: true });
    expect(cells[1]).toEqual({ kind: 'value', text: '0.0', negative: false });
    expect(cells[2]).toMatchObject({ kind: 'value', negative: false });
    expect((cells[2] as { text: string }).text).not.toMatch(/^-/);
    for (const t of textsOf(v)) expect(t).not.toMatch(/−|–/); // 유니코드 마이너스·엔대시 금지
  });

  it('값이 null 인 행은 0 이 아니라 "—"(데이터 없음) 이다', () => {
    const rows = [row('BS', 'ifrs-full_Assets', '자산', null)];
    const v = build(okData(rows, rows));
    expect(aligned(v).rows[0]!.cells).toEqual([
      { kind: 'empty', text: '—', srLabel: '데이터 없음' },
      { kind: 'empty', text: '—', srLabel: '데이터 없음' },
    ]);
  });

  it('화면 문자열에 NaN·Infinity·undefined·null·[object 이 없다', () => {
    const rows = [
      row('BS', 'ifrs-full_Assets', '자산', '9223372036854775807'),
      row('BS', 'ifrs-full_Liabilities', '부채', '-9223372036854775808'),
      row('BS', 'ifrs-full_Equity', '자본', null),
    ];
    const v = build(okData(rows, rows), query({ unit: 'mil' }));
    for (const t of textsOf(v)) expect(t).not.toMatch(/NaN|Infinity|undefined|null|\[object/);
    expect(JSON.stringify(v)).not.toMatch(/NaN|Infinity|\[object/);
  });

  it('뷰 모델은 문자열·불리언·숫자·null 만 담는다 (bigint 가 RSC 경계를 넘지 않는다)', () => {
    const rows = [row('BS', 'ifrs-full_Assets', '자산', '9007199254740993')];
    const v = build(okData(rows, rows));
    expect(() => JSON.stringify(v)).not.toThrow();
    const walk = (x: unknown): void => {
      expect(typeof x).not.toBe('bigint');
      if (Array.isArray(x)) x.forEach(walk);
      else if (x && typeof x === 'object') Object.values(x).forEach(walk);
    };
    walk(v);
  });

  it('차이 열·비율이 없다: 모든 행의 셀 수 = 열 수', () => {
    const rows = [row('BS', 'ifrs-full_Assets', '자산', '1000000000')];
    const v = build(okData(rows, rows));
    for (const b of v.bodies)
      for (const r of b.rows) expect(r.cells).toHaveLength(v.columns.length);
    expect(textsOf(v).join(' ')).not.toMatch(/%|\+/);
  });

  it('스냅숏 통화와 다른 행은 값 뒤에 그 행의 통화를 붙인다 (환산 없음)', () => {
    const rows = [row('BS', 'ifrs-full_Assets', '자산', '1000000000', { cur: 'USD' })];
    const v = build(okData(rows, rows));
    expect(aligned(v).rows[0]!.cells[0]).toMatchObject({ text: '10.0 USD' });
  });
});

describe('기준(basis)·연도 결정', () => {
  const both = (over: Partial<FullStatementDataDTO> = {}) =>
    data({
      snapshots: [
        snap(A, 2025, 'CFS'),
        snap(A, 2025, 'OFS'),
        snap(B, 2025, 'OFS'),
        snap(B, 2025, 'CFS', { status: 'no_data', rceptNo: null, currency: null, rowCount: 0 }),
      ],
      statements: [
        stmt(A, 2025, 'CFS', [row('BS', 'ifrs-full_Assets', '연결자산', '1000000000')]),
        stmt(A, 2025, 'OFS', [row('BS', 'ifrs-full_Assets', '별도자산', '2000000000')]),
        stmt(B, 2025, 'OFS', [row('BS', 'ifrs-full_Assets', '별도자산', '3000000000')]),
      ],
      ...over,
    });

  it('auto 는 연결(CFS)이 ok 면 연결, 아니면 별도(OFS) 를 쓰고 두 기준이 다르면 basis_mixed 안내를 낸다', () => {
    const v = build(both());
    expect(v.columns.map((c) => [c.fsDiv, c.basisLabel])).toEqual([
      ['CFS', '연결'],
      ['OFS', '별도'],
    ]);
    expect(v.notices.map((n) => n.code)).toContain('basis_mixed');
    expect(aligned(v).rows[0]!.cells.map((c) => c.text)).toEqual(['10.0', '30.0']);
  });

  it('cfs 는 엄격하다: 연결이 없는 회사는 other_basis_only 이고 값을 별도로 대체하지 않는다', () => {
    const v = build(both(), query({ basis: 'cfs' }));
    expect(v.columns[1]).toMatchObject({ state: 'other_basis_only', fsDiv: null });
    expect(v.columns[1]!.stateMessage).toContain('연결');
    expect(aligned(v).rows[0]!.cells[1]).toMatchObject({ kind: 'empty' });
    expect(v.columns[0]!.fsDiv).toBe('CFS');
  });

  it('ofs 는 별도만 쓴다 (A 도 별도 값)', () => {
    const v = build(both(), query({ basis: 'ofs' }));
    expect(v.columns.map((c) => c.fsDiv)).toEqual(['OFS', 'OFS']);
    expect(aligned(v).rows[0]!.cells.map((c) => c.text)).toEqual(['20.0', '30.0']);
    expect(v.notices.map((n) => n.code)).not.toContain('basis_mixed');
  });

  it('resolveFullFsDiv: ok 이지만 rowCount 가 0 이면 쓰지 않는다', () => {
    const m = new Map([[`${A}|2025|CFS`, snap(A, 2025, 'CFS', { rowCount: 0 })]]);
    expect(resolveFullFsDiv(m, A, 2025, 'auto')).toBeNull();
    expect(resolveFullFsDiv(m, A, 2025, 'cfs')).toBeNull();
  });

  it('요청 연도가 창 안이면 그 연도, 창 밖이면 가장 최근 ok 연도, 아무것도 없으면 창의 최신 연도', () => {
    const snaps = [snap(A, 2023, 'CFS'), snap(B, 2022, 'OFS')];
    expect(resolveFullStatementYear(YEARS, snaps, [A, B], 2022, 'auto')).toBe(2022);
    expect(resolveFullStatementYear(YEARS, snaps, [A, B], 1999, 'auto')).toBe(2023);
    expect(resolveFullStatementYear(YEARS, snaps, [A, B], null, 'auto')).toBe(2023);
    expect(resolveFullStatementYear(YEARS, snaps, [A, B], null, 'cfs')).toBe(2023);
    expect(resolveFullStatementYear(YEARS, [], [A, B], null, 'auto')).toBe(2025);
    expect(resolveFullStatementYear([], [], [A], null, 'auto')).toBeNull();
    // 창 순서와 무관하게 최신 연도를 고른다
    expect(resolveFullStatementYear([2021, 2025, 2023], [], [A], null, 'auto')).toBe(2025);
  });

  it('선택한 두 회사 중 한 곳만 데이터가 있어도 그 연도를 기본으로 쓴다', () => {
    const d = data({ year: null, snapshots: [snap(B, 2024, 'CFS')] });
    const v = build(d);
    expect(v.year).toBe(2024);
  });

  it('연도 링크: 최신 순, 현재 연도에 current, href 는 같은 a/b/sj/unit/basis 를 유지한다', () => {
    const v = build(okData([], []), query({ sj: 'cf', unit: 'won', basis: 'ofs' }));
    expect(v.years.map((y) => y.year)).toEqual(YEARS);
    expect(v.years.filter((y) => y.current).map((y) => y.year)).toEqual([2025]);
    expect(v.years[1]!.href).toBe(
      `/compare/statements?a=${A}&b=${B}&year=2024&sj=cf&unit=won&basis=ofs`,
    );
    expect(v.years[0]!.label).toBe('2025년');
  });

  it('탭 링크: 세 개 (재무상태표 / 손익계산서(포괄손익 포함) / 현금흐름표), 현재 탭에 current', () => {
    const v = build(okData([], []), query({ sj: 'pl' }));
    expect(v.tabs.map((t) => [t.sj, t.label, t.current])).toEqual([
      ['bs', '재무상태표', false],
      ['pl', '손익계산서(포괄손익 포함)', true],
      ['cf', '현금흐름표', false],
    ]);
    expect(v.tabs[0]!.href).toBe(`/compare/statements?a=${A}&b=${B}&year=2025`);
  });
});

describe('열 상태와 안내', () => {
  const only = (snaps: FullStatementSnapshotDTO[], over: Partial<FullStatementDataDTO> = {}) =>
    data({ snapshots: snaps, ...over });

  it('스냅숏이 없으면 none: 아직 불러오지 않았다는 안내 + 관심 회사가 아니면 "추가하면 자동으로" 힌트, 표는 없다', () => {
    const v = build(only([]));
    expect(v.showTable).toBe(false);
    expect(v.bodies).toEqual([]);
    for (const c of v.columns) {
      expect(c.state).toBe('none');
      expect(c.stateMessage).toBe(FULL_STATEMENT_STATE_MESSAGES.none);
      expect(c.hint).toBe(FULL_STATEMENT_UNWATCHED_HINT);
      expect(c.pendingLabel).toBeNull();
    }
  });

  it('none 의 힌트는 관심 회사 여부로 갈린다: 관심 회사 = 자동 조회 문구, 아니면 추가 안내 문구, 대기 중이면 없음', () => {
    expect(FULL_STATEMENT_WATCH_HINT).toBe('관심 회사는 자동으로 불러옵니다');
    expect(FULL_STATEMENT_UNWATCHED_HINT).toBe('관심 회사로 추가하면 자동으로 불러옵니다');
    const v = build(
      only([], {
        companies: [company(A, '가나다', { isWatched: true }), company(B, '라마바')],
      }),
    );
    expect(v.columns.map((c) => [c.state, c.hint])).toEqual([
      ['none', FULL_STATEMENT_WATCH_HINT],
      ['none', FULL_STATEMENT_UNWATCHED_HINT],
    ]);
    // 대기 중이면 관심 회사 여부와 관계없이 힌트가 없다
    const p = build(
      only([], {
        companies: [
          company(A, '가나다', { isWatched: true, pending: true }),
          company(B, '라마바', { pending: true }),
        ],
      }),
    );
    expect(p.columns.every((c) => c.hint === null && c.pendingLabel !== null)).toBe(true);
  });

  it('종목코드가 없는 회사(비상장·상장폐지 등)는 none 이어도 관심 회사 안내 힌트가 없다 (관심 회사 여부와 무관)', () => {
    const v = build(
      only([], {
        companies: [
          company(A, '가나다', { stockCode: null, isWatched: true }),
          company(B, '라마바', { stockCode: null }),
        ],
      }),
    );
    for (const c of v.columns) {
      expect(c.state).toBe('none');
      expect(c.stateMessage).toBe(FULL_STATEMENT_STATE_MESSAGES.none);
      expect(c.hint).toBeNull();
    }
  });

  it('종목코드가 있는 회사와 없는 회사가 섞이면 있는 쪽만 힌트가 보인다', () => {
    const v = build(
      only([], {
        companies: [
          company(A, '가나다', { stockCode: '100001', isWatched: true }),
          company(B, '라마바', { stockCode: null, isWatched: true }),
        ],
      }),
    );
    expect(v.columns.map((c) => c.hint)).toEqual([FULL_STATEMENT_WATCH_HINT, null]);
  });

  it('no_data 는 DART 에 없다는 안내이고 failed 는 불러오지 못했다는 안내이다', () => {
    const v = build(
      only([
        snap(A, 2025, 'CFS', { status: 'no_data', rceptNo: null, currency: null, rowCount: 0 }),
        snap(A, 2025, 'OFS', { status: 'no_data', rceptNo: null, currency: null, rowCount: 0 }),
        snap(B, 2025, 'CFS', { status: 'failed', rceptNo: null, currency: null, rowCount: 0 }),
        snap(B, 2025, 'OFS', { status: 'failed', rceptNo: null, currency: null, rowCount: 0 }),
      ]),
    );
    expect(v.columns.map((c) => [c.state, c.stateMessage])).toEqual([
      ['no_data', 'DART에 이 연도의 전체 재무제표가 없습니다'],
      ['failed', '불러오지 못했습니다'],
    ]);
    expect(v.columns.every((c) => c.hint === null)).toBe(true);
  });

  it('조회 작업이 대기·실행 중이면 pending: 안내가 불러오는 중 문구로 바뀌고 힌트는 없다. 뷰 전체 pending=true', () => {
    const v = build(
      only([], { companies: [company(A, '가나다', { pending: true }), company(B, '라마바')] }),
    );
    expect(v.pending).toBe(true);
    expect(v.columns[0]).toMatchObject({
      pending: true,
      pendingLabel: FULL_STATEMENT_PENDING_LABEL,
      stateMessage: FULL_STATEMENT_PENDING_LABEL,
      hint: null,
    });
    expect(v.columns[1]!.pending).toBe(false);
    expect(build(only([])).pending).toBe(false);
  });

  it('ok 인데 갱신 중이면 pendingLabel 만 있고 stateMessage 는 null 이다 (표는 그대로)', () => {
    const rows = [row('BS', 'ifrs-full_Assets', '자산', '1')];
    const v = build(
      okData(rows, rows, {
        companies: [company(A, '가나다', { pending: true }), company(B, '라마바')],
      }),
    );
    expect(v.showTable).toBe(true);
    expect(v.columns[0]).toMatchObject({
      state: 'ok',
      stateMessage: null,
      pendingLabel: FULL_STATEMENT_PENDING_LABEL,
    });
  });

  it('한 회사만 ok 이면 표는 보이고 다른 회사 칸은 "—" 이며 상태 안내는 그 회사 열에 있다', () => {
    const rows = [row('BS', 'ifrs-full_Assets', '자산', '1000000000')];
    const v = build(
      data({
        snapshots: [snap(A, 2025, 'CFS')],
        statements: [stmt(A, 2025, 'CFS', rows)],
      }),
    );
    expect(v.showTable).toBe(true);
    expect(v.columns.map((c) => c.state)).toEqual(['ok', 'none']);
    expect(aligned(v).rows[0]!.cells[1]).toMatchObject({ kind: 'empty', srLabel: '데이터 없음' });
  });

  it('관심 회사 여부(isWatched)를 열에 싣는다', () => {
    const v = build(
      data({ companies: [company(A, '가나다', { isWatched: true }), company(B, '라마바')] }),
    );
    expect(v.columns.map((c) => c.isWatched)).toEqual([true, false]);
  });

  it('통화가 다른 두 회사는 currency_mismatch 경고(값을 그대로 비교할 수 없습니다)를, 열마다 자기 통화 단위 라벨을 쓴다', () => {
    const rows = [row('BS', 'ifrs-full_Assets', '자산', '1000000000')];
    const v = build(
      data({
        snapshots: [snap(A, 2025, 'CFS'), snap(B, 2025, 'CFS', { currency: 'USD' })],
        statements: [stmt(A, 2025, 'CFS', rows), stmt(B, 2025, 'CFS', rows)],
      }),
    );
    const n = v.notices.find((x) => x.code === 'currency_mismatch')!;
    expect(n.level).toBe('warning');
    expect(n.message.startsWith(FULL_STATEMENT_CURRENCY_MISMATCH_MESSAGE)).toBe(true);
    expect(v.columns.map((c) => c.unitLabel)).toEqual(['억원', '억 USD']);
    expect(v.columns.map((c) => c.currencyBadge)).toEqual([null, 'USD']);
  });

  it('원화가 아닌 통화 한 곳뿐이면 non_krw 안내(환산 없음)이다', () => {
    const rows = [row('BS', 'ifrs-full_Assets', '자산', '1')];
    const v = build(
      data({
        companies: [company(A, '가나다')],
        snapshots: [snap(A, 2025, 'CFS', { currency: 'JPY' })],
        statements: [stmt(A, 2025, 'CFS', rows)],
      }),
      query({ b: null }),
    );
    expect(v.notices.map((n) => n.code)).toContain('non_krw');
    expect(v.notices.map((n) => n.code)).not.toContain('currency_mismatch');
  });

  // H7 (P3-M4): 소수 금액을 저장하지 않은 원화가 아닌 열이 있으면 '—' 의 이유를 안내한다
  describe('H7: fraction_rejected 안내', () => {
    const rows = [row('BS', 'ifrs-full_Assets', '자산', '1000000000')];
    const one = (over: Partial<FullStatementSnapshotDTO>, q = query({ b: null })) =>
      build(
        data({
          companies: [company(A, '가나다')],
          snapshots: [snap(A, 2025, 'CFS', over)],
          statements: [stmt(A, 2025, 'CFS', rows)],
        }),
        q,
      );

    it('원화가 아닌 ok 열에 rejectedCount > 0 이면 info 안내가 통화와 함께 붙는다', () => {
      const n = one({ currency: 'USD', rejectedCount: 3 }).notices.find(
        (x) => x.code === 'fraction_rejected',
      )!;
      expect(n.level).toBe('info');
      expect(n.field).toBeNull();
      expect(n.message).toBe(`${FULL_STATEMENT_FRACTION_REJECTED_MESSAGE} (USD).`);
      expect(n.message).toContain('저장하지 않은 금액·행이 있습니다(예: 소수 단위 주당이익)');
      expect(n.message).toContain("표에 없거나 '—'로 표시됩니다");
    });

    it('버려진 행에서 온 rejectedCount 도 같은 안내(금액·행)로 나온다', () => {
      // 금액이 아니라 행이 버려진 경우에도 문구가 "금액·행" 을 함께 말한다
      const n = one({ currency: 'USD', rejectedCount: 2 }).notices.find(
        (x) => x.code === 'fraction_rejected',
      )!;
      expect(n.level).toBe('info');
      expect(n.message).toContain('금액·행');
      expect(n.message.endsWith('(USD).')).toBe(true);
      expect(n.message).not.toContain('주당이익 등)은 저장하지 않아');
    });

    it('rejectedCount 가 0 이면 안내가 없다', () => {
      const codes = one({ currency: 'USD', rejectedCount: 0 }).notices.map((x) => x.code);
      expect(codes).not.toContain('fraction_rejected');
      expect(codes).toContain('non_krw');
    });

    it('원화 열은 rejectedCount 가 있어도 안내하지 않는다', () => {
      const codes = one({ currency: 'KRW', rejectedCount: 7 }).notices.map((x) => x.code);
      expect(codes).not.toContain('fraction_rejected');
    });

    it('통화 정보가 없는(null) 열은 안내하지 않는다', () => {
      const codes = one({ currency: null, rejectedCount: 2 }).notices.map((x) => x.code);
      expect(codes).not.toContain('fraction_rejected');
    });

    it('ok 가 아닌 스냅숏(no_data)의 rejectedCount 는 세지 않는다', () => {
      const v = build(
        data({
          companies: [company(A, '가나다')],
          snapshots: [
            snap(A, 2025, 'CFS', { status: 'no_data', currency: 'USD', rejectedCount: 5 }),
          ],
          statements: [],
        }),
        query({ b: null }),
      );
      expect(v.notices.map((x) => x.code)).not.toContain('fraction_rejected');
    });

    it('표시되지 않는 기준(basis=cfs 인데 OFS 스냅숏)의 rejectedCount 는 세지 않는다', () => {
      const v = build(
        data({
          companies: [company(A, '가나다')],
          snapshots: [
            snap(A, 2025, 'CFS', { currency: 'KRW', rejectedCount: 0 }),
            snap(A, 2025, 'OFS', { currency: 'USD', rejectedCount: 4 }),
          ],
          statements: [stmt(A, 2025, 'CFS', rows), stmt(A, 2025, 'OFS', rows)],
        }),
        query({ b: null, basis: 'cfs' }),
      );
      expect(v.notices.map((x) => x.code)).not.toContain('fraction_rejected');
    });

    it('두 통화가 모두 해당하면 정렬해 쉼표로 잇는다 (한 개의 안내)', () => {
      const v = build(
        data({
          snapshots: [
            snap(A, 2025, 'CFS', { currency: 'USD', rejectedCount: 1 }),
            snap(B, 2025, 'CFS', { currency: 'JPY', rejectedCount: 2 }),
          ],
          statements: [stmt(A, 2025, 'CFS', rows), stmt(B, 2025, 'CFS', rows)],
        }),
      );
      const all = v.notices.filter((x) => x.code === 'fraction_rejected');
      expect(all).toHaveLength(1);
      expect(all[0]!.message).toBe(`${FULL_STATEMENT_FRACTION_REJECTED_MESSAGE} (JPY, USD).`);
    });

    it('같은 통화 두 열이면 통화는 한 번만 쓴다', () => {
      const v = build(
        data({
          snapshots: [
            snap(A, 2025, 'CFS', { currency: 'USD', rejectedCount: 1 }),
            snap(B, 2025, 'CFS', { currency: 'USD', rejectedCount: 2 }),
          ],
          statements: [stmt(A, 2025, 'CFS', rows), stmt(B, 2025, 'CFS', rows)],
        }),
      );
      const n = v.notices.find((x) => x.code === 'fraction_rejected')!;
      expect(n.message).toBe(`${FULL_STATEMENT_FRACTION_REJECTED_MESSAGE} (USD).`);
    });
  });

  it('형식이 틀려 버린 저장 행이 있으면 invalid_rows 안내에 개수를 쓴다', () => {
    const rows = [row('BS', 'ifrs-full_Assets', '자산', '1')];
    const d = data({
      snapshots: [snap(A, 2025, 'CFS'), snap(B, 2025, 'CFS')],
      statements: [stmt(A, 2025, 'CFS', rows, 2), stmt(B, 2025, 'CFS', rows, 1)],
    });
    const n = build(d).notices.find((x) => x.code === 'invalid_rows')!;
    expect(n.message).toContain('3개');
  });

  it('동일 통화·동일 기준이면 경고 안내가 없다', () => {
    const rows = [row('BS', 'ifrs-full_Assets', '자산', '1')];
    expect(build(okData(rows, rows)).notices).toEqual([]);
  });
});

describe('열 머리 정보 (P3-17, 결산일, 마지막 조회)', () => {
  const rows = [row('BS', 'ifrs-full_Assets', '자산', '1')];

  it('출처 링크: 저장된 공시는 내부 /filings/{rceptNo}, 아니면 DART 뷰어(외부), 접근 가능한 이름 포함', () => {
    const v = build(
      data({
        snapshots: [
          snap(A, 2025, 'CFS'),
          snap(B, 2025, 'CFS', {
            sourceKind: 'dart',
            sourceHref: 'https://dart.example/viewer?rcpNo=20260301000021',
            rceptNo: '20260301000021',
          }),
        ],
        statements: [stmt(A, 2025, 'CFS', rows), stmt(B, 2025, 'CFS', rows)],
      }),
    );
    expect(v.columns[0]!.source).toMatchObject({
      kind: 'filing',
      external: false,
      href: '/filings/20260301000011',
      text: '보기',
      ariaLabel: '가나다 2025 사업보고서 출처',
    });
    expect(v.columns[1]!.source).toMatchObject({
      kind: 'dart',
      external: true,
      href: 'https://dart.example/viewer?rcpNo=20260301000021',
      rceptNo: '20260301000021',
    });
    expect(v.sourceNote).toBe(FULL_STATEMENT_SOURCE_NOTE);
    expect(FULL_STATEMENT_SOURCE_NOTE).toBe('출처: 금융감독원 DART');
  });

  it('ok 가 아닌 열에는 출처·결산일·기준 라벨이 없다', () => {
    const v = build(data());
    for (const c of v.columns) {
      expect(c.source).toBeNull();
      expect(c.periodEndLabel).toBeNull();
      expect(c.basisLabel).toBeNull();
      expect(c.fsDiv).toBeNull();
    }
  });

  it('결산일은 YYYY.MM.DD, 없으면 "결산일 정보 없음", 12월 31일이 아니면 nonDecember', () => {
    const v = build(
      data({
        snapshots: [
          snap(A, 2025, 'CFS', { periodEnd: '2025-12-31' }),
          snap(B, 2025, 'CFS', { periodEnd: '2025-03-31' }),
        ],
        statements: [stmt(A, 2025, 'CFS', rows), stmt(B, 2025, 'CFS', rows)],
      }),
    );
    expect(v.columns.map((c) => [c.periodEndLabel, c.nonDecember])).toEqual([
      ['결산일 2025.12.31', false],
      ['결산일 2025.03.31', true],
    ]);
    const none = build(
      data({
        snapshots: [snap(A, 2025, 'CFS', { periodEnd: null }), snap(B, 2025, 'CFS')],
        statements: [stmt(A, 2025, 'CFS', rows), stmt(B, 2025, 'CFS', rows)],
      }),
    );
    expect(none.columns[0]).toMatchObject({
      periodEndLabel: '결산일 정보 없음',
      nonDecember: false,
    });
  });

  it('마지막 조회 시각을 KST 로 표시한다 (2026-12-15T03:00Z → 12:00)', () => {
    const v = build(okData(rows, rows));
    expect(v.columns[0]!.fetchedAtLabel).toBe('마지막 조회 2026-12-15 12:00');
  });

  it('연도 라벨과 단위 라벨, 표 캡션', () => {
    const v = build(okData(rows, rows), query({ unit: 'mil', sj: 'cf' }));
    expect(v.columns[0]).toMatchObject({ yearLabel: '2025년 사업연도', unitLabel: '백만원' });
    expect(v.caption).toBe(
      '가나다 대 라마바 2025년 현금흐름표 (단위: 백만원, 기준: 자동 (연결 우선))',
    );
    expect(v.unitLabel).toBe('백만원');
  });
});

describe('ADR-047: 관리자 전용 오류 라벨', () => {
  const failed = (over: Partial<FullStatementSnapshotDTO> = {}) =>
    snap(A, 2025, 'CFS', {
      status: 'failed',
      rceptNo: null,
      currency: null,
      rowCount: 0,
      errorClass: 'invalid_response',
      dartStatus: null,
      consecutiveFailures: 2,
      ...over,
    });

  it('관리자 데이터(adminDetails)면 실패 열에 한국어 오류 라벨이 있다', () => {
    const v = build(
      data({
        adminDetails: true,
        snapshots: [failed(), failed({ fsDiv: 'OFS' })],
      }),
    );
    expect(v.adminDetails).toBe(true);
    expect(v.columns[0]!.adminErrorLabel).toBe('응답 형식 오류');
  });

  it('방문자 데이터면 같은 스냅숏이어도 adminErrorLabel 이 항상 null 이다', () => {
    const v = build(data({ adminDetails: false, snapshots: [failed(), failed({ fsDiv: 'OFS' })] }));
    expect(v.columns.every((c) => c.adminErrorLabel === null)).toBe(true);
    expect(JSON.stringify(v)).not.toContain('invalid_response');
    expect(JSON.stringify(v)).not.toContain('응답 형식 오류');
  });

  it('OpenDART 상태 코드가 있으면 라벨에 붙는다', () => {
    const v = build(
      data({
        adminDetails: true,
        snapshots: [
          failed({ errorClass: 'dart_021', dartStatus: '021' }),
          failed({ fsDiv: 'OFS', errorClass: 'dart_021', dartStatus: '021' }),
        ],
      }),
    );
    expect(v.columns[0]!.adminErrorLabel).toBe('OpenDART 오류 (상태 코드 021)');
  });
});

describe('입력 문제와 선택 안내', () => {
  it('회사를 선택하지 않고 문제도 없으면 intro 안내만 있고 열·표가 없다', () => {
    const v = build(data({ companies: [] }), query({ a: null, b: null }));
    expect(v.notices.map((n) => n.code)).toEqual(['intro']);
    expect(v.columns).toEqual([]);
    expect(v.showTable).toBe(false);
    expect(v.caption).toBe('전체 재무제표 비교');
  });

  it('한 회사만 선택하면 select_second 안내이고 반대 슬롯을 가리킨다', () => {
    const v = build(data({ companies: [company(A, '가나다')] }), query({ b: null }));
    const n = v.notices.find((x) => x.code === 'select_second')!;
    expect(n).toMatchObject({ level: 'info', field: 'b' });
    expect(v.columns).toHaveLength(1);
  });

  it('corp 에 없는 코드는 unknown_company 오류 안내이고 그 열은 만들지 않는다', () => {
    const v = build(data({ companies: [company(A, '가나다')] }));
    const n = v.notices.find((x) => x.code === 'unknown_company')!;
    expect(n).toMatchObject({ level: 'error', field: 'b' });
    expect(n.message).toContain(B);
    expect(v.columns.map((c) => c.corpCode)).toEqual([A]);
    expect(v.slots).toEqual({ a: { corpCode: A, corpName: '가나다' }, b: null });
    expect(v.problems).toContainEqual({ code: 'unknown_company', field: 'b', corpCode: B });
  });

  it('파서 문제(형식 오류·같은 회사)를 오류 안내로 바꾼다', () => {
    const bad = parseFullStatementQuery(new URLSearchParams('a=abc&b=00000002'));
    const v = buildFullStatementView(
      data({ companies: [company(B, '라마바')] }),
      bad.query,
      bad.problems,
    );
    expect(v.notices.find((n) => n.code === 'invalid_format')).toMatchObject({
      level: 'error',
      field: 'a',
    });
    expect(v.notices.find((n) => n.code === 'invalid_format')!.message).toContain('abc');
    const same = parseFullStatementQuery(new URLSearchParams(`a=${A}&b=${A}`));
    const v2 = buildFullStatementView(
      data({ companies: [company(A, '가나다')] }),
      same.query,
      same.problems,
    );
    expect(v2.notices.map((n) => n.code)).toContain('same_company');
  });

  it('compareHref 는 같은 a/b/unit/basis 로 /compare 를 가리킨다', () => {
    const v = build(data(), query({ unit: 'won', basis: 'cfs' }));
    expect(v.compareHref).toBe(`/compare?a=${A}&b=${B}&unit=won&basis=cfs`);
    expect(build(data({ companies: [] }), query({ a: null, b: null })).compareHref).toBe(
      '/compare',
    );
  });

  it('창이 비어 있어도 던지지 않는다 (year null)', () => {
    const v = build(
      data({ years: [], year: null, companies: [company(A, '가나다')] }),
      query({ b: null }),
    );
    expect(v.year).toBeNull();
    expect(v.years).toEqual([]);
    expect(v.columns[0]).toMatchObject({ state: 'none', yearLabel: '' });
  });
});

describe('회사 선택기 대상(selection)과 바꾸기·지우기 링크 (#108, D1-a)', () => {
  it('URL 이 명시한 창 안 연도·탭·단위·기준을 유지한다 (a/b 는 선택기가 채운다)', () => {
    const v = build(data(), query({ year: 2024, sj: 'pl', unit: 'won', basis: 'cfs' }));
    expect(v.selection).toEqual({
      path: '/compare/statements',
      preserved: 'year=2024&sj=pl&unit=won&basis=cfs',
    });
  });

  it('연도가 URL 에 없으면 표시(기본) 연도를 넣지 않는다: 새 회사 조합이 기본 연도를 다시 고른다', () => {
    const v = build(okData(aPl, bPl, { year: 2025 }), query({ year: null, sj: 'pl' }));
    expect(v.year).toBe(2025);
    expect(v.selection.preserved).toBe('sj=pl');
    expect(v.links.swap).toBe(`/compare/statements?a=${B}&b=${A}&sj=pl`);
    expect(v.links.clearA).toBe(`/compare/statements?b=${B}&sj=pl`);
    expect(v.links.clearB).toBe(`/compare/statements?a=${A}&sj=pl`);
  });

  it('창 밖 연도는 버린다 (표시 연도가 대체되어도 선택·바꾸기·지우기에 들어가지 않는다)', () => {
    const v = build(data(), query({ year: 2010, sj: 'cf' }));
    expect(v.selection.preserved).toBe('sj=cf');
    expect(v.links.swap).not.toContain('year=');
    expect(v.links.clearA).not.toContain('year=');
    expect(v.links.clearB).not.toContain('year=');
  });

  it('창 안 연도는 창의 가장자리 연도(최신·가장 오래된)도 유지한다', () => {
    expect(build(data(), query({ year: 2025 })).selection.preserved).toBe('year=2025');
    expect(build(data(), query({ year: 2021 })).selection.preserved).toBe('year=2021');
    expect(build(data(), query({ year: 2020 })).selection.preserved).toBe('');
  });

  it('창이 비어 있으면 연도를 유지하지 않는다', () => {
    const v = build(data({ years: [], year: null }), query({ year: 2024 }));
    expect(v.selection.preserved).toBe('');
  });

  it('바꾸기는 두 회사가 모두 있을 때만, 연도·탭·단위·기준을 유지한다', () => {
    const v = build(data(), query({ year: 2023, sj: 'cf', unit: 'mil', basis: 'ofs' }));
    expect(v.links.swap).toBe(
      `/compare/statements?a=${B}&b=${A}&year=2023&sj=cf&unit=mil&basis=ofs`,
    );
    expect(build(data(), query({ b: null })).links.swap).toBeNull();
    expect(build(data(), query({ a: null })).links.swap).toBeNull();
    expect(build(data({ companies: [] }), query({ a: null, b: null })).links.swap).toBeNull();
  });

  it('지우기는 해당 슬롯이 있을 때만 그 슬롯만 비우고 나머지 상태를 유지한다', () => {
    const v = build(data(), query({ year: 2023, sj: 'pl', unit: 'won' }));
    expect(v.links.clearA).toBe(`/compare/statements?b=${B}&year=2023&sj=pl&unit=won`);
    expect(v.links.clearB).toBe(`/compare/statements?a=${A}&year=2023&sj=pl&unit=won`);
    const onlyA = build(data({ companies: [company(A, '가나다')] }), query({ b: null }));
    expect(onlyA.links.clearA).toBe('/compare/statements');
    expect(onlyA.links.clearB).toBeNull();
    const none = build(data({ companies: [] }), query({ a: null, b: null }));
    expect(none.links).toEqual({ swap: null, clearA: null, clearB: null });
  });

  it('corp 에 없는 코드(unknown_company)라도 URL 의 슬롯이면 지우기·바꾸기가 가능하다', () => {
    const v = build(data({ companies: [company(A, '가나다')] }));
    expect(v.slots.b).toBeNull();
    expect(v.links.clearB).toBe(`/compare/statements?a=${A}`);
    expect(v.links.swap).toBe(`/compare/statements?a=${B}&b=${A}`);
  });

  it('탭·연도 링크는 표시 연도를 URL 에 쓴다 (기존 동작: 한 번 누르면 연도가 명시된다)', () => {
    const v = build(okData(aPl, bPl), query({ year: null }));
    expect(v.tabs.every((t) => t.href.includes('year=2025'))).toBe(true);
  });

  it('selection·links 는 문자열·null 뿐이라 RSC 경계를 넘길 수 있다 (bigint·함수 없음)', () => {
    const v = build(okData(aPl, bPl), query({ year: 2024, sj: 'pl' }));
    for (const val of [v.selection.path, v.selection.preserved, ...Object.values(v.links)]) {
      expect(val === null || typeof val === 'string').toBe(true);
    }
    expect(() => JSON.stringify({ selection: v.selection, links: v.links })).not.toThrow();
  });

  it('compareHref(뒤로 가기 링크)는 연도·탭을 버리고 a/b/단위/기준만 가진다 (변경 없음)', () => {
    const v = build(data(), query({ year: 2024, sj: 'pl', unit: 'won', basis: 'cfs' }));
    expect(v.compareHref).toBe(`/compare?a=${A}&b=${B}&unit=won&basis=cfs`);
  });
});

// P4-M2 (P4-11/12/13/14/15/16, ADR-120/121/122): 지분 현황 뷰 모델 규칙
// 그룹 합계 선택(더하지 않음), D4-B 묶음(키가 다르면 합치지 않음), 타임라인 합치기·잘림·대체 안내, D001 메타데이터 행,
// 구획 상태, 빈 칸 사유, 라벨 상수, 관리자/방문자 차이
import { describe, expect, it } from 'vitest';
import {
  buildOwnershipDetailView,
  buildOwnershipOverviewView,
  groupHolders,
  isCommonStockKind,
  isPreferredStockKind,
  okPeriodReports,
  OWNERSHIP_COPY,
  OWNERSHIP_TIMELINE_LIMIT,
  OWNERSHIP_TREND_COPY,
  ownershipMetaRowLabel,
  ownershipSectionState,
  ownershipTimelineEntries,
  ownershipTrendPointText,
  pickGroupTotal,
  RATE_BASIS_NOTE,
  RATE_LABEL_LARGE,
  RATE_LABEL_MAJOR,
  supersededNote,
  type OwnershipCell,
  type OwnershipCorpDTO,
  type OwnershipDetailDTO,
  type OwnershipMajorRowDTO,
  type OwnershipMetaRowDTO,
  type OwnershipOverviewCompanyDTO,
  type OwnershipOverviewDTO,
  type OwnershipSourceRefDTO,
} from '@/lib/ownership-view';

// ─── 시드 헬퍼 ───────────────────────────────────────────────────────────

const dartRef = (rceptNo: string): OwnershipSourceRefDTO => ({
  rceptNo,
  href: `https://dart.example/view?rcpNo=${rceptNo}`,
  kind: 'dart',
});
const filingRef = (rceptNo: string): OwnershipSourceRefDTO => ({
  rceptNo,
  href: `/filings/${rceptNo}`,
  kind: 'filing',
});

function company(over: Partial<OwnershipOverviewCompanyDTO> = {}): OwnershipOverviewCompanyDTO {
  return {
    corpCode: '00000001',
    corpName: '가나다',
    stockCode: '100001',
    isWatched: true,
    pending: false,
    hasAnyData: true,
    majorstockStatus: 'ok',
    latestHyslr: {
      bsnsYear: 2025,
      stlmDt: '2025-12-31',
      link: dartRef('20260315000001'),
      totals: [{ stockKnd: '보통주', bsisRate: '10.50', trmendRate: '11.25' }],
    },
    recentMajorCount: 2,
    latestMajorDt: '2026-03-12',
    ...over,
  };
}

function overview(
  active: OwnershipOverviewCompanyDTO[],
  former: OwnershipOverviewCompanyDTO[] = [],
): OwnershipOverviewDTO {
  return { asOfDate: '2026-12-17', recentCutoff: '2025-12-17', active, former };
}

const text = (c: OwnershipCell) => (c.kind === 'value' ? c.text : `EMPTY(${c.srLabel})`);

function major(rceptNo: string, rceptDt: string, over: Partial<OwnershipMajorRowDTO> = {}) {
  return {
    rceptNo,
    rceptDt,
    reportTp: '일반',
    repror: '합성보고자',
    reprorKey: '합성보고자',
    stkqy: '1234567',
    stkqyIrds: '10000',
    stkrt: '5.25',
    stkrtIrds: '0.10',
    reportResn: '단순 투자 목적',
    link: dartRef(rceptNo),
    ...over,
  } satisfies OwnershipMajorRowDTO;
}

function meta(rceptNo: string, rceptDt: string, over: Partial<OwnershipMetaRowDTO> = {}) {
  return {
    rceptNo,
    rceptDt,
    reportNm: '주식등의대량보유상황보고서(일반)',
    flrNm: '합성제출인',
    isAmendment: false,
    link: dartRef(rceptNo),
    ...over,
  } satisfies OwnershipMetaRowDTO;
}

type Found = Extract<OwnershipDetailDTO, { kind: 'found' }>;

function found(over: Partial<Found> = {}): Found {
  const corp: OwnershipCorpDTO = {
    corpCode: '00000001',
    corpName: '가나다',
    stockCode: '100001',
    isWatched: true,
    wasWatched: true,
  };
  return {
    kind: 'found',
    asOfDate: '2026-12-17',
    recentCutoff: '2025-12-17',
    corp,
    pending: false,
    sourceStates: [
      { source: 'majorstock', status: 'ok', fetchedAt: '2026-12-16T03:30:00.000Z' },
      { source: 'd001_list', status: 'ok', fetchedAt: '2026-12-16T03:31:00.000Z' },
    ],
    periodReports: [],
    holders: [],
    changes: [],
    shareTotals: [],
    majors: [],
    majorStats: { supersededCount: 0, windowStart: null, recentCount: 0 },
    metas: [],
    ...over,
  };
}

const okView = (dto: OwnershipDetailDTO, isAdmin = false) => {
  const v = buildOwnershipDetailView(dto, { isAdmin });
  if (v.kind !== 'ok') throw new Error(`ok 가 아니다: ${v.kind}`);
  return v;
};

// ─── 구획 상태 ───────────────────────────────────────────────────────────

describe('ownershipSectionState', () => {
  it('행 없음 / 모두 no_data / ok 없이 실패 / ok 하나 이상', () => {
    expect(ownershipSectionState([])).toBe('not_loaded');
    expect(ownershipSectionState(['no_data', 'no_data'])).toBe('no_data');
    expect(ownershipSectionState(['failed'])).toBe('failed');
    expect(ownershipSectionState(['no_data', 'failed'])).toBe('failed');
    expect(ownershipSectionState(['ok'])).toBe('ok');
    expect(ownershipSectionState(['failed', 'ok', 'no_data'])).toBe('ok');
  });
});

// ─── 그룹 합계 선택 (P4-11/15) ───────────────────────────────────────────

describe('isCommonStockKind', () => {
  it('보통주·보통주식(공백·전각 차이 포함)만 보통주다', () => {
    expect(isCommonStockKind('보통주')).toBe(true);
    expect(isCommonStockKind('보통주식')).toBe(true);
    expect(isCommonStockKind(' 보통 주 ')).toBe(true);
    expect(isCommonStockKind('보통주\n')).toBe(true);
    expect(isCommonStockKind('보통주')).toBe(true);
    expect(isCommonStockKind('우선주')).toBe(false);
    expect(isCommonStockKind('의결권 없는\n우선주')).toBe(false);
    expect(isCommonStockKind('보통주 외')).toBe(false);
    expect(isCommonStockKind('')).toBe(false);
    expect(isCommonStockKind(null)).toBe(false);
    expect(isCommonStockKind(undefined)).toBe(false);
  });
});

describe('isCommonStockKind: 의결권 있는 보통주 (결정 9, ADR-124)', () => {
  it('NFKC·공백 제거 후 의결권있는보통주 는 보통주다 (줄바꿈·전각 공백·전각 문자 포함)', () => {
    expect(isCommonStockKind('의결권 있는 보통주')).toBe(true);
    expect(isCommonStockKind('의결권있는보통주')).toBe(true);
    expect(isCommonStockKind(' 의결권  있는\t보통주 ')).toBe(true);
    expect(isCommonStockKind('의결권\n있는\n보통주')).toBe(true);
    expect(isCommonStockKind('의결권\u3000있는\u3000보통주')).toBe(true);
    expect(isCommonStockKind('의결권\u00a0있는\u00a0보통주')).toBe(true);
  });

  it('그 밖의 변형은 보통주가 아니다 (의결권 없는 우선주, 보통주 외, 짝이 맞지 않는 수식어)', () => {
    for (const k of [
      '의결권 있는 우선주',
      '의결권 없는 우선주',
      '의결권 없는 보통주',
      '의결권 있는',
      '의결권',
      '보통주 외',
      '의결권 있는 보통주 외',
      '무의결권 보통주',
      '의결권 있는 종류주식',
    ]) {
      expect(isCommonStockKind(k), k).toBe(false);
    }
  });
});

describe('isPreferredStockKind (결정 9, ADR-124)', () => {
  it('우선주·우선주식·의결권 없는 우선주(공백·줄바꿈·전각 차이 포함)만 우선주다', () => {
    expect(isPreferredStockKind('우선주')).toBe(true);
    expect(isPreferredStockKind('우선주식')).toBe(true);
    expect(isPreferredStockKind(' 우선 주 ')).toBe(true);
    expect(isPreferredStockKind('우선주\n')).toBe(true);
    expect(isPreferredStockKind('의결권 없는 우선주')).toBe(true);
    expect(isPreferredStockKind('의결권없는우선주')).toBe(true);
    expect(isPreferredStockKind('의결권 없는\n우선주')).toBe(true);
    expect(isPreferredStockKind('의결권\u3000없는\u3000우선주')).toBe(true);
  });

  it('보통주 계열·짝이 맞지 않는 수식어·그 밖의 라벨·비어 있는 값은 우선주가 아니다', () => {
    for (const k of [
      '보통주',
      '보통주식',
      '의결권 있는 보통주',
      '의결권 있는 우선주',
      '의결권 없는 보통주',
      '우선주 외',
      '의결권 없는 우선주 외',
      '종류주식',
      '',
      '  ',
    ]) {
      expect(isPreferredStockKind(k), k).toBe(false);
    }
    expect(isPreferredStockKind(null)).toBe(false);
    expect(isPreferredStockKind(undefined)).toBe(false);
  });

  it('보통주와 우선주 판정은 서로 겹치지 않는다', () => {
    for (const k of [
      '보통주',
      '보통주식',
      '의결권 있는 보통주',
      '우선주',
      '우선주식',
      '의결권 없는 우선주',
    ]) {
      expect(isCommonStockKind(k) && isPreferredStockKind(k), k).toBe(false);
      expect(isCommonStockKind(k) || isPreferredStockKind(k), k).toBe(true);
    }
  });
});

describe('pickGroupTotal: 보고된 합계(계) 행 하나만 고르고 더하지 않는다', () => {
  const t = (
    stockKnd: string | null,
    trmendRate: string | null,
    bsisRate: string | null = '1',
  ) => ({
    stockKnd,
    bsisRate,
    trmendRate,
  });

  it('보통주 합계 행이 하나면 우선주 합계 행이 있어도 그 행을 쓴다', () => {
    const p = pickGroupTotal([t('우선주', '3.00'), t('보통주', '20.25')]);
    expect(p).toMatchObject({ picked: true, rate: '20.25', isCommonStock: true });
    if (p.picked) expect(p.stockKindLabel).toBe('보통주');
  });

  it('합계 행이 하나뿐이면 보통주가 아니어도 그 행을 쓰고 주식 종류를 함께 돌려준다', () => {
    const p = pickGroupTotal([t('우선주', '7.5')]);
    expect(p).toMatchObject({ picked: true, rate: '7.5', isCommonStock: false });
    if (p.picked) expect(p.stockKindLabel).toBe('우선주');
  });

  it('주식 종류가 비어 있으면 "주식 종류 미기재" 라벨이다', () => {
    for (const k of [null, '', '  ']) {
      const p = pickGroupTotal([t(k, '5')]);
      expect(p.picked).toBe(true);
      if (p.picked) expect(p.stockKindLabel).toBe('주식 종류 미기재');
    }
  });

  it('합계 행이 없으면 no_total — 행을 더해 만들지 않는다 (rate null)', () => {
    const p = pickGroupTotal([]);
    expect(p).toEqual({
      picked: false,
      rate: null,
      reason: 'no_total',
      reasonLabel: '합계 행 없음',
    });
  });

  it('보통주 합계 행이 둘이거나 보통주 없는 합계 행이 여럿이면 ambiguous (rate null)', () => {
    const twoCommon = pickGroupTotal([t('보통주', '10'), t('보통주식', '12')]);
    expect(twoCommon).toMatchObject({ picked: false, rate: null, reason: 'ambiguous' });
    if (!twoCommon.picked) expect(twoCommon.reasonLabel).toBe('합계 행이 여러 개');
    const twoOther = pickGroupTotal([t('우선주', '1'), t('종류주', '2')]);
    expect(twoOther).toMatchObject({ picked: false, rate: null, reason: 'ambiguous' });
  });

  it('의결권 있는 보통주 + 의결권 없는 우선주 합계 행이면 보통주 행을 고른다 (결정 9, 신한지주 형태)', () => {
    const p = pickGroupTotal([t('의결권 있는 보통주', '12.34'), t('의결권 없는 우선주', '0.56')]);
    expect(p).toMatchObject({ picked: true, rate: '12.34', isCommonStock: true });
    if (p.picked) expect(p.stockKindLabel).toBe('의결권 있는 보통주'); // 화면에는 보고된 문자열 그대로
    // 순서와 줄바꿈·전각 차이가 있어도 같다
    const q = pickGroupTotal([
      t('의결권 없는\n우선주', '0.56'),
      t('의결권\u3000있는 보통주', '12.34'),
    ]);
    expect(q).toMatchObject({ picked: true, rate: '12.34', isCommonStock: true });
    expect(JSON.stringify(p)).not.toContain('12.9'); // 합산하지 않는다
  });

  it('의결권 있는 보통주 합계 행 하나만 있어도 보통주로 표시한다', () => {
    const p = pickGroupTotal([t('의결권 있는 보통주', '7')]);
    expect(p).toMatchObject({ picked: true, rate: '7', isCommonStock: true });
  });

  it('보통주와 의결권 있는 보통주 합계 행이 함께 있으면 둘 다 보통주라 ambiguous 이다', () => {
    const p = pickGroupTotal([t('보통주', '10'), t('의결권 있는 보통주', '12')]);
    expect(p).toMatchObject({ picked: false, rate: null, reason: 'ambiguous' });
  });

  it('의결권 있는 우선주 + 의결권 없는 보통주 같은 짝 없는 수식어는 보통주로 보지 않아 ambiguous 이다', () => {
    const p = pickGroupTotal([t('의결권 있는 우선주', '3'), t('의결권 없는 보통주', '4')]);
    expect(p).toMatchObject({ picked: false, rate: null, reason: 'ambiguous' });
  });

  it('고른 행의 기말 지분율이 null 이면 그대로 null 이다 (0 으로 바꾸지 않는다)', () => {
    const p = pickGroupTotal([t('보통주', null)]);
    expect(p).toMatchObject({ picked: true, rate: null });
  });

  it('입력 행을 합산한 값이 어디에도 나오지 않는다', () => {
    const p = pickGroupTotal([t('보통주', '10.5'), t('우선주', '4.5')]);
    expect(p.picked && p.rate).toBe('10.5');
    expect(JSON.stringify(p)).not.toContain('15');
  });
});

// ─── 보유자 묶음 D4-B (P4-16) ────────────────────────────────────────────

describe('groupHolders (D4-B)', () => {
  const r = (repror: string, reprorKey: string, rceptNo: string, rceptDt: string) => ({
    repror,
    reprorKey,
    rceptNo,
    rceptDt,
  });

  it('저장된 키가 같은 표기들은 한 묶음이고 원래 이름을 최근 순으로 모두 보인다', () => {
    const rows = [
      r('주식회사 가나', '(주)가나', '20260101000001', '2026-01-01'),
      r('(주)가나', '(주)가나', '20260301000001', '2026-03-01'),
      r('㈜가나', '(주)가나', '20260201000001', '2026-02-01'),
    ];
    const g = groupHolders(rows);
    expect(g).toHaveLength(1);
    expect(g[0]!.count).toBe(3);
    expect(g[0]!.names).toEqual(['(주)가나', '㈜가나', '주식회사 가나']);
    expect(g[0]!.latest.rceptNo).toBe('20260301000001');
  });

  it('키가 다른 이름은 이름이 비슷해도 합치지 않는다 (가나 vs 가나다)', () => {
    const g = groupHolders([
      r('가나', '가나', '20260101000001', '2026-01-01'),
      r('가나다', '가나다', '20260102000001', '2026-01-02'),
    ]);
    expect(g.map((x) => x.key).sort()).toEqual(['가나', '가나다']);
    expect(g.every((x) => x.count === 1 && x.names.length === 1)).toBe(true);
  });

  it('저장된 키가 비어 있으면 holderNameKey 로 다시 계산해 묶는다 (전각·공백·주식회사)', () => {
    const g = groupHolders([
      r('주식회사 가나', '', '20260101000001', '2026-01-01'),
      r('（주）가나', '', '20260102000001', '2026-01-02'),
      r('(주) 가 나', '  ', '20260103000001', '2026-01-03'),
      r('가나다', '', '20260104000001', '2026-01-04'),
    ]);
    expect(g).toHaveLength(2);
    const grp = g.find((x) => x.key === '(주)가나')!;
    expect(grp.count).toBe(3);
    expect(grp.names).toHaveLength(3);
  });

  it('저장된 키가 있으면 이름이 같아 보여도 그 키만 따른다 (다른 기준으로 합치지 않는다)', () => {
    const g = groupHolders([
      r('가나', 'key-a', '20260101000001', '2026-01-01'),
      r('가나', 'key-b', '20260102000001', '2026-01-02'),
    ]);
    expect(g).toHaveLength(2);
  });

  it('같은 접수일이면 접수번호 내림차순으로 최신을 정한다 (ADR-016)', () => {
    const g = groupHolders([
      r('가', 'k', '20260301000001', '2026-03-01'),
      r('나', 'k', '20260301000009', '2026-03-01'),
    ]);
    expect(g[0]!.latest.rceptNo).toBe('20260301000009');
    expect(g[0]!.names).toEqual(['나', '가']);
  });

  it('입력 배열을 바꾸지 않고 묶음은 최근 보고 순이다', () => {
    const rows = [
      r('오래', 'a', '20250101000001', '2025-01-01'),
      r('최근', 'b', '20260101000001', '2026-01-01'),
    ];
    const copy = structuredClone(rows);
    const g = groupHolders(rows);
    expect(rows).toEqual(copy);
    expect(g.map((x) => x.key)).toEqual(['b', 'a']);
  });
});

// ─── 목록 뷰 (P4-11, P4-14, P4-25) ───────────────────────────────────────

describe('buildOwnershipOverviewView', () => {
  it('값이 있는 회사: 그룹 지분율·기준일·최근 건수·최근 보고일을 정확한 문자열로 보인다', () => {
    const v = buildOwnershipOverviewView(overview([company()]), { isAdmin: false });
    const row = v.active[0]!;
    expect(row).toMatchObject({
      corpCode: '00000001',
      href: '/ownership/00000001',
      isFormer: false,
      pending: false,
      statusLabel: null,
      hasData: true,
      emptyMessage: null,
      adminHint: null,
      groupRateNote: null,
    });
    expect(text(row.groupRate)).toBe('11.25%'); // 기말 합계 (기초 10.50 아님)
    expect(text(row.baseDate)).toBe('2025.12.31');
    expect(text(row.recentMajorCount)).toBe('2건');
    expect(text(row.latestMajorDate)).toBe('2026.03.12');
    expect(v.emptyNotice).toBeNull();
    expect(v.rateBasisNote).toBe(RATE_BASIS_NOTE);
  });

  it('관심 목록 순서(입력 순서)를 그대로 지킨다', () => {
    const v = buildOwnershipOverviewView(
      overview([
        company({ corpCode: '00000003', corpName: '다' }),
        company({ corpCode: '00000001', corpName: '가' }),
        company({ corpCode: '00000002', corpName: '나' }),
      ]),
      { isAdmin: false },
    );
    expect(v.active.map((r) => r.corpCode)).toEqual(['00000003', '00000001', '00000002']);
  });

  it('데이터가 전혀 없는 회사: 안내 문구 한 칸, 방문자에게는 관리자 안내가 없다', () => {
    const c = company({
      hasAnyData: false,
      majorstockStatus: null,
      latestHyslr: null,
      recentMajorCount: 0,
      latestMajorDt: null,
    });
    const visitor = buildOwnershipOverviewView(overview([c]), { isAdmin: false }).active[0]!;
    expect(visitor.hasData).toBe(false);
    expect(visitor.emptyMessage).toBe('지분 데이터를 아직 불러오지 않았습니다.');
    expect(visitor.adminHint).toBeNull();
    const admin = buildOwnershipOverviewView(overview([c]), { isAdmin: true }).active[0]!;
    expect(admin.adminHint).toBe('상세 화면에서 지금 갱신할 수 있습니다.');
  });

  it('관리자 안내는 이전 관심 회사에는 붙지 않는다', () => {
    const c = company({ hasAnyData: false, isWatched: false });
    const v = buildOwnershipOverviewView(overview([], [c]), { isAdmin: true });
    expect(v.former[0]!.adminHint).toBeNull();
  });

  it('최근 5% 건수: ok·no_data 면 0 도 "0건", 없음·실패뿐이면 "—" (데이터 없음)', () => {
    const cell = (status: OwnershipOverviewCompanyDTO['majorstockStatus'], n: number) =>
      text(
        buildOwnershipOverviewView(
          overview([company({ majorstockStatus: status, recentMajorCount: n })]),
          { isAdmin: false },
        ).active[0]!.recentMajorCount,
      );
    expect(cell('ok', 0)).toBe('0건');
    expect(cell('no_data', 0)).toBe('0건');
    expect(cell('ok', 12)).toBe('12건');
    expect(cell('failed', 0)).toBe('EMPTY(데이터 없음)');
    expect(cell(null, 0)).toBe('EMPTY(데이터 없음)');
  });

  it('최근 5% 보고일이 없으면 빈 칸이다 (0 이 아니다)', () => {
    const r = buildOwnershipOverviewView(overview([company({ latestMajorDt: null })]), {
      isAdmin: false,
    }).active[0]!;
    expect(text(r.latestMajorDate)).toBe('EMPTY(데이터 없음)');
  });

  it('최대주주 현황이 없으면 지분율·기준일 모두 빈 칸 (데이터 없음)', () => {
    const r = buildOwnershipOverviewView(overview([company({ latestHyslr: null })]), {
      isAdmin: false,
    }).active[0]!;
    expect(text(r.groupRate)).toBe('EMPTY(데이터 없음)');
    expect(text(r.baseDate)).toBe('EMPTY(데이터 없음)');
  });

  it('합계 행이 없으면 지분율 칸에 사유가 붙고, 기준일은 보인다 (더해서 만들지 않는다)', () => {
    const base = company().latestHyslr!;
    const none = buildOwnershipOverviewView(
      overview([company({ latestHyslr: { ...base, totals: [] } })]),
      { isAdmin: false },
    ).active[0]!;
    expect(text(none.groupRate)).toBe('EMPTY(합계 행 없음)');
    expect(text(none.baseDate)).toBe('2025.12.31');
    const amb = buildOwnershipOverviewView(
      overview([
        company({
          latestHyslr: {
            ...base,
            totals: [
              { stockKnd: '보통주', bsisRate: '1', trmendRate: '10' },
              { stockKnd: '보통주', bsisRate: '1', trmendRate: '12' },
            ],
          },
        }),
      ]),
      { isAdmin: false },
    ).active[0]!;
    expect(text(amb.groupRate)).toBe('EMPTY(합계 행이 여러 개)');
  });

  it('보통주가 아닌 합계 행을 썼으면 주식 종류를 함께 보인다', () => {
    const base = company().latestHyslr!;
    const r = buildOwnershipOverviewView(
      overview([
        company({
          latestHyslr: {
            ...base,
            totals: [{ stockKnd: '우선주', bsisRate: '1', trmendRate: '7.50' }],
          },
        }),
      ]),
      { isAdmin: false },
    ).active[0]!;
    expect(text(r.groupRate)).toBe('7.50%');
    expect(r.groupRateNote).toBe('우선주');
  });

  it('결산 기준일이 없으면 "{Y} 사업연도" 로 보인다', () => {
    const base = company().latestHyslr!;
    const r = buildOwnershipOverviewView(
      overview([company({ latestHyslr: { ...base, stlmDt: null } })]),
      { isAdmin: false },
    ).active[0]!;
    expect(text(r.baseDate)).toBe('2025 사업연도');
  });

  it('지분율이 형식이 틀리면 NaN 이 아니라 빈 칸이다', () => {
    const base = company().latestHyslr!;
    const r = buildOwnershipOverviewView(
      overview([
        company({
          latestHyslr: {
            ...base,
            totals: [{ stockKnd: '보통주', bsisRate: '1', trmendRate: 'NaN' }],
          },
        }),
      ]),
      { isAdmin: false },
    ).active[0]!;
    expect(text(r.groupRate)).toBe('EMPTY(데이터 없음)');
    expect(JSON.stringify(r)).not.toMatch(/NaN%|Infinity/);
  });

  it('지분율이 0.00 이면 "0.00%" 값이다 (빈 칸과 구분)', () => {
    const base = company().latestHyslr!;
    const r = buildOwnershipOverviewView(
      overview([
        company({
          latestHyslr: {
            ...base,
            totals: [{ stockKnd: '보통주', bsisRate: '0', trmendRate: '-0.00' }],
          },
        }),
      ]),
      { isAdmin: false },
    ).active[0]!;
    expect(r.groupRate).toEqual({ kind: 'value', text: '0.00%' });
  });

  it('이전 관심 회사 표지와 갱신 중 상태, anyPending', () => {
    const v = buildOwnershipOverviewView(
      overview([company()], [company({ corpCode: '00000009', isWatched: false, pending: true })]),
      { isAdmin: false },
    );
    expect(v.former[0]).toMatchObject({ isFormer: true, pending: true, statusLabel: '갱신 중' });
    expect(v.active[0]!.isFormer).toBe(false);
    expect(v.anyPending).toBe(true);
    expect(buildOwnershipOverviewView(overview([company()]), { isAdmin: false }).anyPending).toBe(
      false,
    );
  });

  it('관심 회사도 이전 관심 회사도 없으면 안내 문구가 있다', () => {
    const v = buildOwnershipOverviewView(overview([], []), { isAdmin: false });
    expect(v.emptyNotice).toBe(OWNERSHIP_COPY.overviewEmpty);
    expect(v.emptyNotice).toContain('관심 회사가 없습니다');
    expect(
      buildOwnershipOverviewView(overview([], [company({ isWatched: false })]), { isAdmin: false })
        .emptyNotice,
    ).toBeNull();
  });

  it('방문자 뷰 모델 어디에도 관리자 전용 문구가 없다', () => {
    const v = buildOwnershipOverviewView(overview([company({ hasAnyData: false })]), {
      isAdmin: false,
    });
    const json = JSON.stringify(v);
    expect(json).not.toContain('지금 갱신');
    expect(json).not.toContain('/api/admin');
  });
});

// ─── 상세 뷰: 상태 분기 (P4-14) ──────────────────────────────────────────

describe('buildOwnershipDetailView: 입력 오류·없는 회사·데이터 없는 비관심 회사', () => {
  it('invalid / unknown 은 각자 안내 문구를 돌려준다', () => {
    expect(buildOwnershipDetailView({ kind: 'invalid' }, { isAdmin: false })).toEqual({
      kind: 'invalid',
      message: '회사 코드는 8자리 숫자여야 합니다.',
    });
    expect(
      buildOwnershipDetailView({ kind: 'unknown', corpCode: '99999999' }, { isAdmin: true }),
    ).toEqual({ kind: 'unknown', message: '회사를 찾을 수 없습니다.' });
  });

  it('관심 회사가 아니고 지분 데이터도 없으면 not_watched_no_data', () => {
    const v = buildOwnershipDetailView(
      found({
        corp: { ...found().corp, isWatched: false, wasWatched: false },
        sourceStates: [],
        periodReports: [],
      }),
      { isAdmin: true },
    );
    expect(v).toEqual({
      kind: 'not_watched_no_data',
      corpCode: '00000001',
      corpName: '가나다',
      message: '관심 회사가 아니어서 지분 데이터가 없습니다. 지분 데이터는 관심 회사만 수집합니다.',
    });
  });

  it('관심 회사가 아니어도 데이터가 있으면 ok 이고, 이전 관심 회사였다면 표지가 붙는다', () => {
    const former = okView(found({ corp: { ...found().corp, isWatched: false, wasWatched: true } }));
    expect(former.header.isFormer).toBe(true);
    expect(former.header.formerNote).toBe('이전 관심 회사라 더 이상 자동으로 갱신하지 않습니다.');
    const never = okView(found({ corp: { ...found().corp, isWatched: false, wasWatched: false } }));
    expect(never.header.isFormer).toBe(false);
    expect(never.header.formerNote).toBeNull();
  });

  it('관심 회사인데 데이터가 없으면 ok 이고 noDataNotice 가 있다 (구획 대신 안내)', () => {
    const v = okView(found({ sourceStates: [], periodReports: [] }));
    expect(v.header.noDataNotice).toBe('지분 데이터를 아직 불러오지 않았습니다.');
    expect(v.header.lastUpdatedLabel).toBeNull();
  });
});

describe('상세 헤더: 새로고침 버튼 노출 규칙 (P4-9, P4-25)', () => {
  it('관리자이고 관심 회사일 때만 showRefreshButton', () => {
    expect(okView(found(), true).header.showRefreshButton).toBe(true);
    expect(okView(found(), false).header.showRefreshButton).toBe(false);
    const former = found({ corp: { ...found().corp, isWatched: false, wasWatched: true } });
    expect(okView(former, true).header.showRefreshButton).toBe(false);
  });

  it('갱신 대기 중이면 안내 문구와 pending 이 켜진다', () => {
    const v = okView(found({ pending: true }));
    expect(v.header.pending).toBe(true);
    expect(v.header.pendingLabel).toBe('지분 데이터를 갱신하는 중입니다.');
    expect(okView(found()).header.pendingLabel).toBeNull();
  });

  it('마지막 갱신은 모든 출처의 가장 늦은 성공 시각을 KST 로 보인다', () => {
    const v = okView(
      found({
        sourceStates: [
          { source: 'majorstock', status: 'ok', fetchedAt: '2026-12-16T03:30:00.000Z' },
        ],
        periodReports: [
          {
            source: 'hyslr',
            bsnsYear: 2025,
            status: 'ok',
            rceptNo: '20260315000001',
            stlmDt: '2025-12-31',
            fetchedAt: '2026-12-16T14:59:00.000Z', // KST 23:59
            link: dartRef('20260315000001'),
          },
        ],
      }),
    );
    expect(v.header.lastUpdatedLabel).toBe('마지막 갱신 2026-12-16 23:59');
  });

  it('성공 시각이 하나도 없으면(실패만) 마지막 갱신이 없다', () => {
    const v = okView(
      found({
        sourceStates: [{ source: 'majorstock', status: 'failed', fetchedAt: null }],
      }),
    );
    expect(v.header.lastUpdatedLabel).toBeNull();
  });
});

// ─── 상세 뷰: 최대주주 현황 (P4-12, P4-15) ───────────────────────────────

describe('최대주주 현황 구획', () => {
  const period = (year: number, status: 'ok' | 'no_data' | 'failed' = 'ok', source = 'hyslr') =>
    ({
      source,
      bsnsYear: year,
      status,
      rceptNo: status === 'ok' ? `${year + 1}0315000001` : null,
      stlmDt: `${year}-12-31`,
      fetchedAt: '2026-12-16T03:30:00.000Z',
      link: status === 'ok' ? filingRef(`${year + 1}0315000001`) : null,
    }) as Found['periodReports'][number];
  const holder = (year: number, seq: number, over: Partial<Found['holders'][number]> = {}) => ({
    bsnsYear: year,
    seq,
    nm: `주주${seq}`,
    nmKey: `주주${seq}`,
    relate: '본인',
    stockKnd: '보통주',
    isTotal: false,
    bsisCount: '1000000',
    bsisRate: '10.50',
    trmendCount: '9007199254740993',
    trmendRate: '11.25',
    rm: '-',
    ...over,
  });

  it('보고서마다 요약 한 행 + 표 하나, 보고된 순서 그대로이고 합계 행에 sr 표시가 있다', () => {
    const v = okView(
      found({
        periodReports: [period(2025), period(2023)],
        holders: [
          holder(2025, 0),
          holder(2025, 1, { nm: '합계', isTotal: true, trmendRate: '20.25' }),
          holder(2023, 0, { trmendCount: null, trmendRate: null }),
        ],
      }),
    );
    expect(v.major.state).toBe('ok');
    expect(v.major.emptyMessage).toBeNull();
    expect(v.major.rateLabel).toBe(RATE_LABEL_MAJOR);
    expect(v.major.summary.map((s) => s.bsnsYear)).toEqual(['2025', '2023']);
    const s25 = v.major.summary[0]!;
    expect(text(s25.baseDate)).toBe('2025.12.31');
    expect(text(s25.trmendRate)).toBe('20.25%');
    expect(text(s25.stockKind)).toBe('보통주');
    expect(s25.source).toMatchObject({ href: '/filings/20260315000001', external: false });
    // 2023 은 합계 행이 없다 → 사유가 붙은 빈 칸 (행을 더하지 않는다)
    const s23 = v.major.summary[1]!;
    expect(text(s23.trmendRate)).toBe('EMPTY(합계 행 없음)');
    expect(text(s23.bsisRate)).toBe('EMPTY(합계 행 없음)');

    const rep = v.major.reports[0]!;
    expect(rep.caption).toBe('2025 사업보고서 기준 최대주주 및 특수관계인');
    expect(rep.rows.map((r) => r.name)).toEqual(['주주0', '합계']);
    expect(rep.rows[1]).toMatchObject({ isTotal: true, totalSrLabel: '(합계 행)' });
    expect(rep.rows[0]!.totalSrLabel).toBeNull();
    expect(text(rep.rows[0]!.trmendCount)).toBe('9,007,199,254,740,993');
    expect(text(rep.rows[0]!.bsisRate)).toBe('10.50%');
    expect(text(rep.rows[0]!.rm)).toBe('-');
    // 값이 null 이면 0 이 아니라 빈 칸
    const empty = v.major.reports[1]!.rows[0]!;
    expect(text(empty.trmendCount)).toBe('EMPTY(데이터 없음)');
    expect(text(empty.trmendRate)).toBe('EMPTY(데이터 없음)');
  });

  it('실제 0 은 "0" 값이다 (빈 칸이 아니다)', () => {
    const v = okView(
      found({
        periodReports: [period(2025)],
        holders: [holder(2025, 0, { bsisCount: '0', bsisRate: '0.00', trmendCount: '0' })],
      }),
    );
    const r = v.major.reports[0]!.rows[0]!;
    expect(text(r.bsisCount)).toBe('0');
    expect(text(r.bsisRate)).toBe('0.00%');
    expect(text(r.trmendCount)).toBe('0');
  });

  it('상태별 빈 안내: 없음 / no_data / 실패', () => {
    const msg = (periods: Found['periodReports']) =>
      okView(found({ periodReports: periods })).major.emptyMessage;
    expect(msg([])).toBe('최대주주 현황 자료를 아직 불러오지 않았습니다.');
    expect(msg([period(2025, 'no_data')])).toBe('DART에 최대주주 현황 자료가 없습니다.');
    expect(msg([period(2025, 'failed')])).toBe('최대주주 현황 자료를 불러오지 못했습니다.');
    expect(okView(found({ periodReports: [period(2025, 'failed')] })).major.state).toBe('failed');
  });

  it('최대주주 변동 내역: ok 연도만 묶음으로 보이고 변동일·수치는 정확한 형식이다', () => {
    const v = okView(
      found({
        periodReports: [period(2025, 'ok', 'hyslr_chg'), period(2024, 'no_data', 'hyslr_chg')],
        changes: [
          {
            bsnsYear: 2025,
            seq: 0,
            changeOn: '2025-06-01',
            holderName: '합성대주주',
            count: '2000000',
            rate: '12.5',
            cause: '장내매수',
            rm: null,
          },
        ],
      }),
    );
    expect(v.major.changes.state).toBe('ok');
    expect(v.major.changes.groups).toHaveLength(1);
    const g = v.major.changes.groups[0]!;
    expect(g.label).toBe('2025 사업보고서');
    const row = g.rows[0]!;
    expect(text(row.changeOn)).toBe('2025.06.01');
    expect(text(row.count)).toBe('2,000,000');
    expect(text(row.rate)).toBe('12.5%');
    expect(text(row.rm)).toBe('EMPTY(데이터 없음)');
  });

  it('변동 내역 상태 안내: 없음 / no_data / 실패', () => {
    const m = (p: Found['periodReports']) =>
      okView(found({ periodReports: p })).major.changes.emptyMessage;
    expect(m([])).toBe('최대주주 변동 자료를 아직 불러오지 않았습니다.');
    expect(m([period(2025, 'no_data', 'hyslr_chg')])).toBe('DART에 최대주주 변동 자료가 없습니다.');
    expect(m([period(2025, 'failed', 'hyslr_chg')])).toBe(
      '최대주주 변동 자료를 불러오지 못했습니다.',
    );
  });
});

// ─── 상세 뷰: 5% 대량보유 보고 (P4-12/13/15/16) ──────────────────────────

describe('5% 대량보유 보고 구획: 타임라인', () => {
  it('수치 행과 D001 목록 행을 접수일·접수번호 내림차순으로 합친다', () => {
    const v = okView(
      found({
        majors: [
          major('20260310000002', '2026-03-10'),
          major('20260310000005', '2026-03-10'),
          major('20250101000001', '2025-01-01'),
        ],
        majorStats: { supersededCount: 0, windowStart: '2025-01-01', recentCount: 2 },
        metas: [meta('20260311000001', '2026-03-11'), meta('20190305000001', '2019-03-05')],
      }),
    );
    expect(v.large.timeline.map((r) => r.rceptNo)).toEqual([
      '20260311000001',
      '20260310000005',
      '20260310000002',
      '20250101000001',
      '20190305000001',
    ]);
    expect(v.large.timeline.map((r) => r.kind)).toEqual([
      'meta',
      'figure',
      'figure',
      'figure',
      'meta',
    ]);
  });

  it('수치 행은 값 그대로: 보유 주식 수·증감 부호·비율·증감(%p)·사유, -0 은 부호 없음', () => {
    const v = okView(
      found({
        majors: [
          major('20260310000001', '2026-03-10', {
            stkqy: '9007199254740993',
            stkqyIrds: '-10000',
            stkrt: '5.250',
            stkrtIrds: '-0.00',
            reportResn: '단순 투자 목적',
          }),
          major('20260309000001', '2026-03-09', { stkqyIrds: '0', stkrtIrds: '0.30' }),
          major('20260308000001', '2026-03-08', {
            stkqy: null,
            stkqyIrds: null,
            stkrt: null,
            stkrtIrds: null,
            reportResn: null,
            reportTp: null,
          }),
        ],
      }),
    );
    const [a, b, c] = v.large.timeline;
    expect(text(a!.date)).toBe('2026.03.10');
    expect(text(a!.shares)).toBe('9,007,199,254,740,993');
    expect(a!.sharesDelta).toEqual({ kind: 'value', text: '-10,000', negative: true });
    expect(text(a!.rate)).toBe('5.250%');
    expect(text(a!.rateDelta)).toBe('0.00%p');
    expect(text(a!.reportKind)).toBe('일반');
    expect(a!.rowLabel).toBeNull();
    expect(text(b!.sharesDelta)).toBe('0');
    expect(text(b!.rateDelta)).toBe('+0.30%p');
    // null 은 0 이 아니라 '데이터 없음' 빈 칸
    for (const cell of [
      c!.shares,
      c!.sharesDelta,
      c!.rate,
      c!.rateDelta,
      c!.reason,
      c!.reportKind,
    ]) {
      expect(cell).toEqual({ kind: 'empty', text: '—', srLabel: '데이터 없음' });
    }
  });

  it('D001 메타데이터 행: 수치 칸은 모두 "수치 미제공" 빈 칸이고 보고서명·제출인만 보인다', () => {
    const v = okView(
      found({
        majors: [major('20260310000001', '2026-03-10')],
        majorStats: { supersededCount: 0, windowStart: '2025-01-01', recentCount: 1 },
        metas: [
          meta('20190305000001', '2019-03-05', {
            reportNm: '주식등의대량보유상황보고서(일반)',
            flrNm: '합성제출인',
          }),
          meta('20260311000001', '2026-03-11'),
        ],
      }),
    );
    const old = v.large.timeline.find((r) => r.rceptNo === '20190305000001')!;
    expect(old.kind).toBe('meta');
    expect(text(old.reporter)).toBe('합성제출인');
    expect(text(old.reportKind)).toBe('주식등의대량보유상황보고서(일반)');
    for (const cell of [old.shares, old.sharesDelta, old.rate, old.rateDelta, old.reason]) {
      expect(cell).toEqual({ kind: 'empty', text: '—', srLabel: '수치 미제공' });
    }
    // 창 시작보다 이전이면 "2년 이전 보고", 아니면 "수치 자료 없음"
    expect(old.rowLabel).toBe('2년 이전 보고 (수치 미제공)');
    const recent = v.large.timeline.find((r) => r.rceptNo === '20260311000001')!;
    expect(recent.rowLabel).toBe('수치 자료 없음');
    expect(recent.date).toEqual({ kind: 'value', text: '2026.03.11' });
  });

  it('수치 행이 하나도 없으면(창 시작 모름) 메타데이터 행은 모두 "수치 자료 없음"', () => {
    const v = okView(
      found({
        majors: [],
        majorStats: { supersededCount: 0, windowStart: null, recentCount: 0 },
        metas: [meta('20190305000001', '2019-03-05')],
      }),
    );
    expect(v.large.timeline[0]!.rowLabel).toBe('수치 자료 없음');
    // 수치 행이 없으니 보유자별 묶음 표도 없다
    expect(v.large.groups).toEqual([]);
    expect(v.large.emptyMessage).toBeNull();
  });

  it('정정으로 대체된 보고는 숨기고 건수를 안내 문구로 보인다', () => {
    const v = okView(
      found({
        majors: [major('20260310000001', '2026-03-10')],
        majorStats: { supersededCount: 3, windowStart: '2026-03-10', recentCount: 1 },
      }),
    );
    expect(v.large.notes).toContain('정정으로 대체된 보고 3건은 표시하지 않습니다');
    expect(supersededNote(3)).toBe('정정으로 대체된 보고 3건은 표시하지 않습니다');
    expect(v.large.timeline).toHaveLength(1);
    // 0건이면 안내가 없다
    expect(
      okView(found({ majors: [major('20260310000001', '2026-03-10')] })).large.notes.some((n) =>
        n.includes('정정으로 대체'),
      ),
    ).toBe(false);
  });

  it('300건에서 자르고 안내 문구를 붙인다 (301번째 행은 보이지 않는다)', () => {
    const rows = Array.from({ length: OWNERSHIP_TIMELINE_LIMIT + 1 }, (_, i) => {
      const d = String(31 - Math.floor(i / 20)).padStart(2, '0');
      return major(`202603${d}${String(900 - i).padStart(6, '0')}`, `2026-03-${d}`, {
        repror: `보고자${i}`,
        reprorKey: `보고자${i}`,
      });
    });
    // 접수일·접수번호 내림차순으로 이미 정렬된 입력
    const sorted = [...rows].sort((a, b) =>
      a.rceptDt === b.rceptDt ? (a.rceptNo < b.rceptNo ? 1 : -1) : a.rceptDt < b.rceptDt ? 1 : -1,
    );
    const v = okView(found({ majors: sorted }));
    expect(OWNERSHIP_TIMELINE_LIMIT).toBe(300);
    expect(v.large.timeline).toHaveLength(300);
    expect(v.large.timeline.map((r) => r.rceptNo)).not.toContain(sorted[300]!.rceptNo);
    expect(v.large.notes).toContain('가장 최근 300건만 표시합니다');
    expect(v.large.notes.some((n) => n.includes('보유자별 최신 보고는'))).toBe(true);
    // 정확히 300건이면 안내가 없다
    const exact = okView(found({ majors: sorted.slice(0, 300) }));
    expect(exact.large.notes).not.toContain('가장 최근 300건만 표시합니다');
  });

  it('수치·목록 행을 합쳐 300건을 넘으면 오래된 쪽부터 잘린다', () => {
    const majors = Array.from({ length: 200 }, (_, i) =>
      major(`2026${String(1000 + i).padStart(10, '0')}`, '2026-03-10'),
    );
    const metas = Array.from({ length: 101 }, (_, i) =>
      meta(`2019${String(1000 + i).padStart(10, '0')}`, '2019-03-05'),
    );
    const v = okView(
      found({
        majors: majors.reverse(),
        metas: metas.reverse(),
        majorStats: { supersededCount: 0, windowStart: '2026-03-10', recentCount: 200 },
      }),
    );
    expect(v.large.timeline).toHaveLength(300);
    expect(v.large.timeline.filter((r) => r.kind === 'figure')).toHaveLength(200);
    expect(v.large.timeline.filter((r) => r.kind === 'meta')).toHaveLength(100);
    expect(v.large.notes).toContain('가장 최근 300건만 표시합니다');
  });

  it('출처 링크: 저장된 공시는 내부, 아니면 DART 외부이며 접근 가능한 이름 문구가 있다', () => {
    const v = okView(
      found({
        majors: [
          major('20260310000001', '2026-03-10', { link: filingRef('20260310000001') }),
          major('20260309000001', '2026-03-09'),
        ],
        metas: [meta('20190305000001', '2019-03-05', { reportNm: '보고서명' })],
      }),
    );
    const [stored, ext, listed] = v.large.timeline;
    expect(stored!.source).toEqual({
      href: '/filings/20260310000001',
      kind: 'filing',
      external: false,
      rceptNo: '20260310000001',
      text: '공시 보기',
      ariaLabel: '2026.03.10 대량보유 상황보고',
    });
    expect(ext!.source).toMatchObject({ kind: 'dart', external: true });
    expect(ext!.source!.href).toContain('20260309000001');
    expect(listed!.source!.ariaLabel).toBe('2019.03.05 보고서명');
  });
});

describe('5% 대량보유 보고 구획: 보유자별 묶음과 상태', () => {
  it('보유자별 최신 보고: 같은 키는 한 줄(표기 n개), 최신 값, 보고 건수', () => {
    const v = okView(
      found({
        majors: [
          major('20260301000001', '2026-03-01', {
            repror: '주식회사 가나',
            reprorKey: '(주)가나',
            stkqy: '500',
            stkrt: '6.0',
          }),
          major('20260201000001', '2026-02-01', {
            repror: '(주)가나',
            reprorKey: '(주)가나',
            stkqy: '400',
            stkrt: '5.0',
          }),
          major('20260101000001', '2026-01-01', { repror: '가나다', reprorKey: '가나다' }),
        ],
      }),
    );
    expect(v.large.groups).toHaveLength(2);
    const g = v.large.groups[0]!;
    expect(g.names).toBe('주식회사 가나 · (주)가나');
    expect(g.namesSrLabel).toBe('표기 2개');
    expect(text(g.latestDate)).toBe('2026.03.01');
    expect(text(g.shares)).toBe('500');
    expect(text(g.rate)).toBe('6.0%');
    expect(g.reportCount).toBe('2건');
    // 비슷한 이름(가나다)은 합쳐지지 않는다
    expect(v.large.groups[1]).toMatchObject({
      names: '가나다',
      namesSrLabel: null,
      reportCount: '1건',
    });
    // 타임라인은 원래 이름 그대로
    expect(v.large.timeline.map((r) => text(r.reporter))).toEqual([
      '주식회사 가나',
      '(주)가나',
      '가나다',
    ]);
  });

  it('두 지분율 라벨과 기준 안내가 분리되어 있다 (P4-15)', () => {
    const v = okView(found());
    expect(v.large.rateLabel).toBe(RATE_LABEL_LARGE);
    expect(v.rateBasisNote).toBe(RATE_BASIS_NOTE);
    expect(RATE_LABEL_LARGE).not.toBe(RATE_LABEL_MAJOR);
    expect(RATE_LABEL_MAJOR).toContain('사업보고서 기말');
    expect(RATE_LABEL_LARGE).toContain('대량보유 보고');
    expect(RATE_BASIS_NOTE).toContain('비교하거나 합산하지 않습니다');
  });

  it('최근 1년 건수: 대량보유 출처가 ok·no_data 일 때만 숫자 (0 포함)', () => {
    const cell = (status: 'ok' | 'no_data' | 'failed' | null, recent: number) =>
      text(
        okView(
          found({
            sourceStates:
              status === null
                ? [{ source: 'd001_list', status: 'ok', fetchedAt: null }]
                : [{ source: 'majorstock', status, fetchedAt: null }],
            majorStats: { supersededCount: 0, windowStart: null, recentCount: recent },
          }),
        ).large.recentCount,
      );
    expect(cell('ok', 0)).toBe('0건');
    expect(cell('no_data', 0)).toBe('0건');
    expect(cell('ok', 3)).toBe('3건');
    expect(cell('failed', 0)).toBe('EMPTY(데이터 없음)');
    expect(cell(null, 0)).toBe('EMPTY(데이터 없음)');
  });

  it('빈 타임라인 안내는 대량보유 출처 상태별이다 (ok → 보고 없음, 없음 → 아직 안 불러옴, 실패)', () => {
    const msg = (status: 'ok' | 'no_data' | 'failed' | null) =>
      okView(
        found({
          sourceStates:
            status === null
              ? [{ source: 'd001_list', status: 'ok', fetchedAt: null }]
              : [{ source: 'majorstock', status, fetchedAt: null }],
        }),
      ).large.emptyMessage;
    expect(msg('ok')).toBe('최근 약 2년 동안 대량보유 보고가 없습니다.');
    expect(msg('no_data')).toBe('최근 약 2년 동안 대량보유 보고가 없습니다.');
    expect(msg(null)).toBe('대량보유 보고 자료를 아직 불러오지 않았습니다.');
    expect(msg('failed')).toBe('대량보유 보고 자료를 불러오지 못했습니다.');
  });

  it('수치 출처가 ok 가 아닌데 목록 행이 있으면 안내가 note 로 붙는다 (목록은 그대로 보인다)', () => {
    const v = okView(
      found({
        sourceStates: [
          { source: 'majorstock', status: 'failed', fetchedAt: null },
          { source: 'd001_list', status: 'ok', fetchedAt: null },
        ],
        metas: [meta('20190305000001', '2019-03-05')],
      }),
    );
    expect(v.large.emptyMessage).toBeNull();
    expect(v.large.timeline).toHaveLength(1);
    expect(v.large.notes).toContain('대량보유 보고 자료를 불러오지 못했습니다.');
  });
});

// ─── 상세 뷰: 주식 수 이력 (P4-12) ───────────────────────────────────────

describe('주식 수 이력 구획', () => {
  const period = (year: number, status: 'ok' | 'no_data' | 'failed') =>
    ({
      source: 'stock_tot',
      bsnsYear: year,
      status,
      rceptNo: status === 'ok' ? `${year + 1}0315000002` : null,
      stlmDt: `${year}-12-31`,
      fetchedAt: null,
      link: status === 'ok' ? dartRef(`${year + 1}0315000002`) : null,
    }) as Found['periodReports'][number];
  const share = (
    year: number,
    seq: number,
    se: string,
    over: Partial<Found['shareTotals'][number]> = {},
  ) => ({
    bsnsYear: year,
    seq,
    se,
    isuStockTotqy: '100000000',
    nowToIsuStockTotqy: '10000000',
    nowToDcrsStockTotqy: null,
    redc: null,
    profitIncnr: null,
    rdmstkRepy: null,
    etc: null,
    istcTotqy: '9007199254740993',
    tesstkCo: '0',
    distbStockCo: '9500000',
    ...over,
  });

  it('연도 묶음별로 구분·6개 값이 정확하고 null 은 빈 칸, 0 은 값이다', () => {
    const v = okView(
      found({
        periodReports: [period(2025, 'ok'), period(2024, 'no_data')],
        shareTotals: [share(2025, 0, '보통주'), share(2025, 1, '합계')],
      }),
    );
    expect(v.shares.state).toBe('ok');
    expect(v.shares.emptyMessage).toBeNull();
    expect(v.shares.groups).toHaveLength(1);
    const g = v.shares.groups[0]!;
    expect(g.label).toBe('2025 사업연도');
    expect(text(g.baseDate)).toBe('2025.12.31');
    expect(g.source).toMatchObject({ external: true, text: '공시 보기' });
    const r = g.rows[0]!;
    expect(r.se).toBe('보통주');
    expect(text(r.isuStockTotqy)).toBe('100,000,000');
    expect(text(r.istcTotqy)).toBe('9,007,199,254,740,993');
    expect(text(r.nowToDcrsStockTotqy)).toBe('EMPTY(데이터 없음)');
    expect(text(r.tesstkCo)).toBe('0');
  });

  it('상태별 빈 안내', () => {
    const msg = (p: Found['periodReports']) =>
      okView(found({ periodReports: p })).shares.emptyMessage;
    expect(msg([])).toBe('주식 수 자료가 없습니다.');
    expect(msg([period(2025, 'no_data')])).toBe('주식 수 자료가 없습니다.');
    expect(msg([period(2025, 'failed')])).toBe('주식 수 자료를 불러오지 못했습니다.');
  });
});

// ─── 공개 뷰 모델에는 관리자 진단이 없다 (P4-9) ──────────────────────────

describe('뷰 모델에 관리자 진단·내부 값이 없다 (P4-9)', () => {
  it('방문자·관리자 상세 뷰 모델의 JSON 에 오류 분류·DART 상태·실패 횟수 문구가 없다', () => {
    const dto = found({
      sourceStates: [{ source: 'majorstock', status: 'failed', fetchedAt: null }],
      periodReports: [
        {
          source: 'hyslr',
          bsnsYear: 2025,
          status: 'failed',
          rceptNo: null,
          stlmDt: null,
          fetchedAt: null,
          link: null,
        },
      ],
    });
    for (const isAdmin of [false, true]) {
      const json = JSON.stringify(buildOwnershipDetailView(dto, { isAdmin }));
      expect(json).not.toMatch(/errorClass|error_class|dartStatus|dart_status|consecutive/i);
      expect(json).not.toMatch(/NaN|Infinity|undefined/);
    }
  });

  it('방문자 상세 뷰 모델에는 갱신 버튼 노출 플래그가 꺼져 있다', () => {
    expect(okView(found(), false).header.showRefreshButton).toBe(false);
  });
});

// ─── P4-M3 추세 차트 점 (P4-17): 합계 표와 같은 pickGroupTotal 결과 ──────────────

describe('추세 차트 점 trend (P4-17)', () => {
  const period = (year: number, status: 'ok' | 'no_data' | 'failed' = 'ok') =>
    ({
      source: 'hyslr',
      bsnsYear: year,
      status,
      rceptNo: status === 'ok' ? `${year + 1}0315000001` : null,
      stlmDt: `${year}-12-31`,
      fetchedAt: '2026-12-16T03:30:00.000Z',
      link: status === 'ok' ? filingRef(`${year + 1}0315000001`) : null,
    }) as Found['periodReports'][number];
  const total = (year: number, seq: number, over: Partial<Found['holders'][number]> = {}) => ({
    bsnsYear: year,
    seq,
    nm: '계',
    nmKey: '계',
    relate: null,
    stockKnd: '보통주',
    isTotal: true,
    bsisCount: '100',
    bsisRate: '50.00',
    trmendCount: '100',
    trmendRate: '52.00',
    rm: null,
    ...over,
  });
  const trendOf = (dto: Found) => okView(dto).major.trend;

  it('ok 인 사업보고서마다 점이 하나이고 사업연도 오름차순이다 (no_data·failed 보고는 점이 없다)', () => {
    const t = trendOf(
      found({
        periodReports: [
          period(2025),
          period(2024, 'no_data'),
          period(2023),
          period(2022, 'failed'),
        ],
        holders: [total(2025, 0), total(2023, 0, { trmendRate: '51.23' })],
      }),
    );
    expect(t.map((p) => p.bsnsYear)).toEqual([2023, 2025]);
    expect(t.map((p) => p.stlmDt)).toEqual(['2023-12-31', '2025-12-31']);
  });

  it('그리는 점의 rate 는 합계 표 기말 칸의 정확 문자열이고 rateText 는 표 칸 문자열과 같다', () => {
    const v = okView(
      found({
        periodReports: [period(2025), period(2023)],
        holders: [total(2025, 0, { trmendRate: '52.00' }), total(2023, 0, { trmendRate: '51.2' })],
      }),
    );
    for (const row of v.major.summary) {
      const p = v.major.trend.find((x) => String(x.bsnsYear) === row.bsnsYear)!;
      expect(p.rateText).toBe(text(row.trmendRate));
      expect(p.gapReason).toBeNull();
    }
    expect(v.major.trend.map((p) => p.rate)).toEqual(['51.2', '52.00']);
    expect(v.major.trend.map((p) => p.rateText)).toEqual(['51.2%', '52.00%']);
    expect(v.major.trend.every((p) => p.isCommonStock && p.stockKindLabel === '보통주')).toBe(true);
  });

  it('기초 지분율로는 점을 만들지 않는다 (기말 값만, ADR-124)', () => {
    const t = trendOf(
      found({
        periodReports: [period(2025)],
        holders: [total(2025, 0, { bsisRate: '49.10', trmendRate: '52.00' })],
      }),
    );
    expect(t).toHaveLength(1);
    expect(JSON.stringify(t)).not.toContain('49.10');
  });

  it('합계 행이 없으면 빈 칸(합계 행 없음), 여러 개면 빈 칸(합계 행이 여러 개) 이고 합계 표와 같은 사유다', () => {
    const v = okView(
      found({
        periodReports: [period(2025), period(2024), period(2023)],
        holders: [
          total(2025, 0, { isTotal: false, nm: '개인' }),
          total(2024, 0, { stockKnd: '보통주', trmendRate: '10' }),
          total(2024, 1, { stockKnd: '보통주식', trmendRate: '12' }),
          total(2023, 0),
        ],
      }),
    );
    const byYear = new Map(v.major.trend.map((p) => [p.bsnsYear, p]));
    expect(byYear.get(2025)).toMatchObject({
      rate: null,
      rateText: null,
      stockKindLabel: null,
      isCommonStock: false,
      gapReason: '합계 행 없음',
    });
    expect(byYear.get(2024)).toMatchObject({ rate: null, gapReason: '합계 행이 여러 개' });
    expect(byYear.get(2023)).toMatchObject({ rate: '52.00', gapReason: null });
    // 합계를 더해 만들지 않는다 (2024 의 두 합계 행 10 + 12 = 22 가 어디에도 없다)
    expect(v.major.trend.map((p) => p.rate)).toEqual(['52.00', null, null]);
    for (const row of v.major.summary) {
      const p = byYear.get(Number(row.bsnsYear))!;
      if (p.gapReason !== null) expect(text(row.trmendRate)).toBe(`EMPTY(${p.gapReason})`);
    }
  });

  it('고른 합계 행의 기말 지분율이 비어 있으면 빈 칸(데이터 없음)이다 (0 으로 바꾸지 않는다)', () => {
    const t = trendOf(
      found({ periodReports: [period(2025)], holders: [total(2025, 0, { trmendRate: null })] }),
    );
    expect(t[0]).toMatchObject({ rate: null, rateText: null, gapReason: '데이터 없음' });
  });

  it('기말 지분율 형식이 틀려도 빈 칸(데이터 없음)이다 (NaN 이 아니다)', () => {
    const t = trendOf(
      found({ periodReports: [period(2025)], holders: [total(2025, 0, { trmendRate: 'abc' })] }),
    );
    expect(t[0]).toMatchObject({ rate: null, gapReason: '데이터 없음' });
  });

  it('한 계열: 보통주가 아닌 합계 행은 점들의 주식 종류가 둘 이상이면 빈 칸이다', () => {
    const t = trendOf(
      found({
        periodReports: [period(2025), period(2024)],
        holders: [
          total(2025, 0, { stockKnd: '보통주', trmendRate: '20' }),
          total(2024, 0, { stockKnd: '우선주', trmendRate: '3' }),
        ],
      }),
    );
    const p24 = t.find((p) => p.bsnsYear === 2024)!;
    expect(p24).toMatchObject({
      rate: null,
      stockKindLabel: '우선주',
      isCommonStock: false,
      gapReason: '보통주 합계 행 아님 (우선주)',
    });
    // 합계 표 칸 문자열은 그대로 남는다
    expect(p24.rateText).toBe('3%');
    expect(t.find((p) => p.bsnsYear === 2025)).toMatchObject({ rate: '20', gapReason: null });
  });

  it('모든 점이 같은 비보통주 종류면 그 계열 하나로 그린다', () => {
    const t = trendOf(
      found({
        periodReports: [period(2025), period(2024)],
        holders: [
          total(2025, 0, { stockKnd: '우선주', trmendRate: '5' }),
          total(2024, 0, { stockKnd: '우선주', trmendRate: '4' }),
        ],
      }),
    );
    expect(t.map((p) => p.gapReason)).toEqual([null, null]);
    expect(t.map((p) => p.stockKindLabel)).toEqual(['우선주', '우선주']);
  });

  it('보통주·우선주 합계 행이 함께 있으면 보통주 행만 쓴다', () => {
    const t = trendOf(
      found({
        periodReports: [period(2025)],
        holders: [
          total(2025, 0, { stockKnd: '우선주', trmendRate: '3.00' }),
          total(2025, 1, { stockKnd: '보통주', trmendRate: '20.25' }),
        ],
      }),
    );
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ rate: '20.25', stockKindLabel: '보통주', isCommonStock: true });
  });

  it('최대주주 현황 자료가 없으면 trend 는 비어 있다', () => {
    expect(trendOf(found({ periodReports: [] }))).toEqual([]);
  });

  it('점 목록에 관리자 진단·bigint 가 없고 JSON 으로 직렬화된다 (RSC 경계)', () => {
    const t = trendOf(found({ periodReports: [period(2025)], holders: [total(2025, 0)] }));
    expect(() => JSON.stringify(t)).not.toThrow();
    expect(JSON.stringify(t)).not.toMatch(/errorClass|dartStatus|consecutive|NaN|Infinity/);
  });
});

describe('추세 점 문구 ownershipTrendPointText', () => {
  const base = {
    stlmDt: '2025-12-31',
    stockKindLabel: '보통주',
    isCommonStock: true,
  };
  it('그리는 점은 "연도 값", 빈 칸은 "연도 데이터 없음 (사유)", 사유가 데이터 없음이면 괄호가 없다', () => {
    expect(
      ownershipTrendPointText({
        ...base,
        bsnsYear: 2025,
        rate: '52.00',
        rateText: '52.00%',
        gapReason: null,
      }),
    ).toBe('2025 52.00%');
    expect(
      ownershipTrendPointText({
        ...base,
        bsnsYear: 2023,
        rate: null,
        rateText: null,
        gapReason: '합계 행이 여러 개',
      }),
    ).toBe('2023 데이터 없음 (합계 행이 여러 개)');
    expect(
      ownershipTrendPointText({
        ...base,
        bsnsYear: 2023,
        rate: null,
        rateText: null,
        gapReason: '데이터 없음',
      }),
    ).toBe('2023 데이터 없음');
  });

  it('공개 문구 상수', () => {
    expect(OWNERSHIP_TREND_COPY.title).toBe('최대주주 그룹 지분율 추세 (%)');
    expect(OWNERSHIP_TREND_COPY.noPoints).toBe(
      '그릴 수 있는 합계 지분율이 없습니다. 사유는 위 표를 참고하세요.',
    );
    expect(OWNERSHIP_TREND_COPY.gapText).toBe('데이터 없음');
  });
});

// ─── 화면과 CSV 가 함께 쓰는 export 헬퍼: 동작이 화면과 같다 ──────────────────

describe('공유 헬퍼 okPeriodReports / ownershipTimelineEntries / ownershipMetaRowLabel (P4-27)', () => {
  const rep = (source: string, year: number, status: string) =>
    ({
      source,
      bsnsYear: year,
      status,
      rceptNo: `${year + 1}0315000001`,
      stlmDt: `${year}-12-31`,
      fetchedAt: null,
      link: null,
    }) as Found['periodReports'][number];

  it('okPeriodReports: 출처가 같고 ok 인 보고만 사업연도 내림차순이다', () => {
    const dto = found({
      periodReports: [
        rep('hyslr', 2023, 'ok'),
        rep('hyslr', 2025, 'ok'),
        rep('hyslr', 2024, 'failed'),
        rep('stock_tot', 2025, 'ok'),
        rep('hyslr_chg', 2024, 'no_data'),
      ],
    });
    expect(okPeriodReports(dto, 'hyslr').map((p) => p.bsnsYear)).toEqual([2025, 2023]);
    expect(okPeriodReports(dto, 'stock_tot').map((p) => p.bsnsYear)).toEqual([2025]);
    expect(okPeriodReports(dto, 'hyslr_chg')).toEqual([]);
  });

  it('ownershipTimelineEntries: 화면 타임라인과 같은 순서이고 한도에서 자른다', () => {
    const dto = found({
      majors: [
        major('20260310000002', '2026-03-10'),
        major('20260310000005', '2026-03-10'),
        major('20250101000001', '2025-01-01'),
      ],
      metas: [meta('20260311000001', '2026-03-11'), meta('20190305000001', '2019-03-05')],
    });
    const { entries, truncated } = ownershipTimelineEntries(dto);
    expect(truncated).toBe(false);
    expect(entries.map((e) => e.rceptNo)).toEqual(okView(dto).large.timeline.map((r) => r.rceptNo));
    expect(entries.map((e) => ('major' in e ? 'major' : 'meta'))).toEqual([
      'meta',
      'major',
      'major',
      'major',
      'meta',
    ]);
  });

  it('ownershipTimelineEntries: 한도(300) 초과는 자르고 truncated 가 true 이다', () => {
    const majors = Array.from({ length: OWNERSHIP_TIMELINE_LIMIT + 1 }, (_, i) =>
      major(`2026${String(1000000 - i).padStart(10, '0')}`, '2026-03-10'),
    );
    const { entries, truncated } = ownershipTimelineEntries(found({ majors }));
    expect(entries).toHaveLength(OWNERSHIP_TIMELINE_LIMIT);
    expect(truncated).toBe(true);
  });

  it('ownershipMetaRowLabel: 창 시작보다 이전이면 2년 이전, 아니면 수치 자료 없음', () => {
    const m = meta('20190305000001', '2019-03-05');
    expect(ownershipMetaRowLabel(m, '2025-01-01')).toBe(OWNERSHIP_COPY.metaOldLabel);
    expect(ownershipMetaRowLabel(m, null)).toBe(OWNERSHIP_COPY.metaNoFigureLabel);
    expect(ownershipMetaRowLabel(m, '2019-03-05')).toBe(OWNERSHIP_COPY.metaNoFigureLabel);
    expect(OWNERSHIP_COPY.metaOldLabel).toBe('2년 이전 보고 (수치 미제공)');
  });
});

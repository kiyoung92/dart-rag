// P4-M2 (P4-14, P4-18, P4-9, P4-25, XSS): 지분 현황 서버 컴포넌트의 정적 렌더 마크업
// th scope(col/row/rowgroup), 가로 스크롤 영역(role=region + 이름 + tabindex), '—' 는 aria-hidden + sr-only 사유,
// 외부 링크 rel/target, NaN·Infinity·-0 이 HTML 에 없음, 이름·사유는 텍스트(이스케이프), 방문자 마크업에 관리자 문구 없음
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LargeHoldingSection } from '@/components/ownership/LargeHoldingSection';
import { MajorHolderSection } from '@/components/ownership/MajorHolderSection';
import { OwnershipTrendChart } from '@/components/ownership/OwnershipTrendChart';
import { OwnershipOverviewTable } from '@/components/ownership/OwnershipOverviewTable';
import { ShareTotalSection } from '@/components/ownership/ShareTotalSection';
import {
  buildOwnershipDetailView,
  buildOwnershipOverviewView,
  OWNERSHIP_COPY,
  RATE_LABEL_LARGE,
  RATE_LABEL_CHANGE,
  RATE_LABEL_HOLDERS,
  RATE_LABEL_MAJOR,
  type OwnershipDetailDTO,
  type OwnershipOverviewCompanyDTO,
  type OwnershipSourceRefDTO,
} from '@/lib/ownership-view';

const html = (el: ReactElement) => renderToStaticMarkup(el);
const plain = (h: string) =>
  h
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const XSS = '<script>window.__xss=1</script><img src=x onerror=window.__xss=2>';
const XSS_ESCAPED = '&lt;script&gt;window.__xss=1&lt;/script&gt;';

const dart = (no: string): OwnershipSourceRefDTO => ({
  rceptNo: no,
  href: `https://dart.example/view?rcpNo=${no}`,
  kind: 'dart',
});
const stored = (no: string): OwnershipSourceRefDTO => ({
  rceptNo: no,
  href: `/filings/${no}`,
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
      link: dart('20260315000001'),
      totals: [{ stockKnd: '보통주', bsisRate: '10.50', trmendRate: '11.25' }],
    },
    recentMajorCount: 2,
    latestMajorDt: '2026-03-12',
    ...over,
  };
}

function overviewHtml(
  active: OwnershipOverviewCompanyDTO[],
  opts: { isAdmin?: boolean; former?: OwnershipOverviewCompanyDTO[] } = {},
): string {
  const v = buildOwnershipOverviewView(
    { asOfDate: '2026-12-17', recentCutoff: '2025-12-17', active, former: opts.former ?? [] },
    { isAdmin: opts.isAdmin ?? false },
  );
  return (
    html(
      createElement(OwnershipOverviewTable, {
        rows: v.active,
        caption: OWNERSHIP_COPY.overviewTableCaption,
        regionLabel: OWNERSHIP_COPY.overviewTableRegionLabel,
        testId: 'ownership-overview',
      }),
    ) +
    (v.former.length > 0
      ? html(
          createElement(OwnershipOverviewTable, {
            rows: v.former,
            caption: OWNERSHIP_COPY.formerTableCaption,
            regionLabel: OWNERSHIP_COPY.formerTableRegionLabel,
            testId: 'ownership-former',
          }),
        )
      : '')
  );
}

type Found = Extract<OwnershipDetailDTO, { kind: 'found' }>;

function foundDto(over: Partial<Found> = {}): Found {
  return {
    kind: 'found',
    asOfDate: '2026-12-17',
    recentCutoff: '2025-12-17',
    corp: {
      corpCode: '00000001',
      corpName: '가나다',
      stockCode: '100001',
      isWatched: true,
      wasWatched: true,
    },
    pending: false,
    sourceStates: [
      { source: 'majorstock', status: 'ok', fetchedAt: '2026-12-16T03:30:00.000Z' },
      { source: 'd001_list', status: 'ok', fetchedAt: '2026-12-16T03:31:00.000Z' },
    ],
    periodReports: [
      {
        source: 'hyslr',
        bsnsYear: 2025,
        status: 'ok',
        rceptNo: '20260315000001',
        stlmDt: '2025-12-31',
        fetchedAt: null,
        link: stored('20260315000001'),
      },
      {
        source: 'hyslr_chg',
        bsnsYear: 2025,
        status: 'ok',
        rceptNo: '20260315000001',
        stlmDt: '2025-12-31',
        fetchedAt: null,
        link: dart('20260315000001'),
      },
      {
        source: 'stock_tot',
        bsnsYear: 2025,
        status: 'ok',
        rceptNo: '20260315000002',
        stlmDt: '2025-12-31',
        fetchedAt: null,
        link: dart('20260315000002'),
      },
    ],
    holders: [
      {
        bsnsYear: 2025,
        seq: 0,
        nm: XSS,
        nmKey: XSS,
        relate: '본인',
        stockKnd: '보통주',
        isTotal: false,
        bsisCount: '9007199254740993',
        bsisRate: '10.50',
        trmendCount: null,
        trmendRate: '-0.00',
        rm: XSS,
      },
      {
        bsnsYear: 2025,
        seq: 1,
        nm: '계',
        nmKey: '계',
        relate: null,
        stockKnd: '보통주',
        isTotal: true,
        bsisCount: '0',
        bsisRate: '10.50',
        trmendCount: '9007199254740993',
        trmendRate: '11.25',
        rm: null,
      },
    ],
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
    shareTotals: [
      {
        bsnsYear: 2025,
        seq: 0,
        se: '보통주',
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
      },
    ],
    majors: [
      {
        rceptNo: '20260310000002',
        rceptDt: '2026-03-10',
        reportTp: '일반',
        repror: XSS,
        reprorKey: 'k1',
        stkqy: '1234567',
        stkqyIrds: '-10000',
        stkrt: '5.25',
        stkrtIrds: '-0.00',
        reportResn: XSS,
        link: stored('20260310000002'),
      },
      {
        rceptNo: '20260309000001',
        rceptDt: '2026-03-09',
        reportTp: null,
        repror: '합성보고자',
        reprorKey: 'k2',
        stkqy: null,
        stkqyIrds: null,
        stkrt: null,
        stkrtIrds: null,
        reportResn: null,
        link: dart('20260309000001'),
      },
    ],
    majorStats: { supersededCount: 2, windowStart: '2026-03-09', recentCount: 2 },
    metas: [
      {
        rceptNo: '20190305000001',
        rceptDt: '2019-03-05',
        reportNm: '주식등의대량보유상황보고서(일반)',
        flrNm: '합성제출인',
        isAmendment: false,
        link: dart('20190305000001'),
      },
    ],
    ...over,
  };
}

function detailHtml(dto: OwnershipDetailDTO, isAdmin = false): string {
  const v = buildOwnershipDetailView(dto, { isAdmin });
  if (v.kind !== 'ok') throw new Error(v.kind);
  return (
    html(createElement(MajorHolderSection, { section: v.major })) +
    html(createElement(LargeHoldingSection, { section: v.large })) +
    html(createElement(ShareTotalSection, { section: v.shares }))
  );
}

/** 모든 th 의 scope 속성 값을 모은다 (scope 가 없는 th 는 'MISSING') */
function thScopes(h: string): string[] {
  return [...h.matchAll(/<th\b([^>]*)>/g)].map(
    (m) => /scope="([^"]*)"/.exec(m[1]!)?.[1] ?? 'MISSING',
  );
}

const forbidden = /NaN|Infinity|undefined|\[object Object\]|>-0(?:\.0+)?%|>-0<|-0\.00%/;

describe('목록 표 (P4-11, P4-14, P4-18)', () => {
  it('표 머리글은 scope=col 이고 회사 칸은 scope=row, 영역은 이름 있는 포커스 가능한 region 이다', () => {
    const h = overviewHtml([company()]);
    expect(thScopes(h)).toEqual(['col', 'col', 'col', 'col', 'col', 'col', 'row']);
    expect(h).toContain('role="region"');
    expect(h).toContain('aria-label="관심 회사 지분 현황 표 (가로 스크롤)"');
    expect(h).toContain('tabindex="0"');
    expect(h).toContain('overflow-x-auto');
    expect(h).toContain('<caption');
    for (const label of [
      '회사',
      '최대주주 그룹 지분율',
      '기준일',
      '최근 1년 5% 보고',
      '최근 5% 보고일',
      '상태',
    ]) {
      expect(plain(h), label).toContain(label);
    }
  });

  it('값이 정확한 문자열로 보이고 상세 화면으로 링크된다', () => {
    const h = overviewHtml([company()]);
    expect(h).toContain('href="/ownership/00000001"');
    const rate = /data-testid="ownership-group-rate-00000001"[^>]*>([\s\S]*?)<\/td>/.exec(h)![1]!;
    expect(plain(rate)).toBe('11.25%');
    expect(plain(/ownership-base-date-00000001"[^>]*>([\s\S]*?)<\/td>/.exec(h)![1]!)).toBe(
      '2025.12.31',
    );
    expect(plain(/ownership-recent-count-00000001"[^>]*>([\s\S]*?)<\/td>/.exec(h)![1]!)).toBe(
      '2건',
    );
    expect(plain(/ownership-latest-major-00000001"[^>]*>([\s\S]*?)<\/td>/.exec(h)![1]!)).toBe(
      '2026.03.12',
    );
    expect(h).not.toMatch(forbidden);
  });

  it("빈 칸은 '—' 를 aria-hidden 으로 숨기고 sr-only 사유를 읽게 한다 (0 으로 보이지 않는다)", () => {
    const base = company().latestHyslr!;
    const h = overviewHtml([
      company({
        latestHyslr: { ...base, totals: [] },
        majorstockStatus: null,
        latestMajorDt: null,
      }),
    ]);
    expect(h).toContain('<span aria-hidden="true" class="text-slate-500">—</span>');
    expect(h).toContain('<span class="sr-only">합계 행 없음</span>');
    expect(h).toContain('<span class="sr-only">데이터 없음</span>');
    expect(
      plain(/ownership-recent-count-00000001"[^>]*>([\s\S]*?)<\/td>/.exec(h)![1]!),
    ).not.toMatch(/^0/);
  });

  it("합계 행을 고를 수 없으면 '—' 옆에 사유가 화면에도 보이고(aria-hidden) sr-only 사유는 그대로다", () => {
    const base = company().latestHyslr!;
    const cases: Array<[string, OwnershipOverviewCompanyDTO['latestHyslr']]> = [
      ['합계 행 없음', { ...base, totals: [] }],
      [
        '합계 행이 여러 개',
        {
          ...base,
          totals: [
            { stockKnd: '우선주', bsisRate: '1', trmendRate: '2' },
            { stockKnd: '기타', bsisRate: '3', trmendRate: '4' },
          ],
        },
      ],
    ];
    for (const [reason, latestHyslr] of cases) {
      const h = overviewHtml([company({ latestHyslr })]);
      const cell = /data-testid="ownership-group-rate-00000001"[^>]*>([\s\S]*?)<\/td>/.exec(h)![1]!;
      // 스크린리더용 사유는 그대로 한 번, 눈에 보이는 사유는 aria-hidden 으로 한 번 (중복 낭독 방지)
      expect(
        cell.match(new RegExp(`<span class="sr-only">${reason}</span>`, 'g'))?.length,
        reason,
      ).toBe(1);
      expect(cell, reason).toContain('<span aria-hidden="true" class="text-slate-500">—</span>');
      expect(cell, reason).toMatch(
        new RegExp(`<span aria-hidden="true" class="[^"]*">${reason}</span>`),
      );
      // 합계를 계산해 만들지 않는다
      expect(plain(cell)).not.toMatch(/\d/);
    }
  });

  it("'데이터 없음' 사유와 값이 있는 칸에는 보이는 사유 줄이 없다", () => {
    const base = company().latestHyslr!;
    const noRate = overviewHtml([
      company({
        latestHyslr: {
          ...base,
          totals: [{ stockKnd: '보통주', bsisRate: null, trmendRate: null }],
        },
      }),
    ]);
    const noRateCell = /ownership-group-rate-00000001"[^>]*>([\s\S]*?)<\/td>/.exec(noRate)![1]!;
    expect(noRateCell).toContain('<span class="sr-only">데이터 없음</span>');
    expect(noRateCell).not.toMatch(/<span aria-hidden="true" class="block/);
    const ok = overviewHtml([company({ latestHyslr: base })]);
    const okCell = /ownership-group-rate-00000001"[^>]*>([\s\S]*?)<\/td>/.exec(ok)![1]!;
    expect(okCell).not.toMatch(/<span aria-hidden="true" class="block/);
    expect(plain(okCell)).toBe('11.25%');
  });

  it('회사 이름(행 머리글) 칸은 한 글자씩 줄바꿈되지 않는 클래스를 가진다 (375px)', () => {
    const h = overviewHtml([company()]);
    const th = /<th scope="row"([^>]*)>/.exec(h)!;
    expect(th[1]).toContain('min-w-[7rem]');
    expect(th[1]).toContain('break-keep');
  });

  it('최근 5% 보고가 0건이면 "0건" 이다 (— 가 아니다)', () => {
    const h = overviewHtml([company({ recentMajorCount: 0, latestMajorDt: null })]);
    expect(plain(/ownership-recent-count-00000001"[^>]*>([\s\S]*?)<\/td>/.exec(h)![1]!)).toBe(
      '0건',
    );
  });

  it('데이터 없는 회사는 안내 칸(colSpan) 한 개와 상태 칸이고, 방문자 마크업에 관리자 문구가 없다 (P4-9)', () => {
    const c = company({
      hasAnyData: false,
      majorstockStatus: null,
      latestHyslr: null,
      recentMajorCount: 0,
      latestMajorDt: null,
    });
    const visitor = overviewHtml([c], { isAdmin: false });
    expect(visitor).toContain('colSpan="4"');
    expect(plain(visitor)).toContain('지분 데이터를 아직 불러오지 않았습니다.');
    expect(visitor).not.toContain('지금 갱신');
    expect(visitor).not.toContain('ownership-admin-hint');
    expect(visitor).not.toContain('/api/admin');
    expect(visitor).not.toContain('<button');
    const admin = overviewHtml([c], { isAdmin: true });
    expect(plain(admin)).toContain('상세 화면에서 지금 갱신할 수 있습니다.');
    expect(admin).toContain('data-testid="ownership-admin-hint-00000001"');
    // 관리자여도 목록에는 버튼이 없다 (버튼은 상세 화면에만)
    expect(admin).not.toContain('<button');
    expect(admin).not.toContain('ownership-refresh');
  });

  it('이전 관심 회사 표: 라벨 "이전 관심 회사" 와 data-former, 갱신 중 배지', () => {
    const h = overviewHtml([], {
      former: [company({ corpCode: '00000009', isWatched: false, pending: true })],
    });
    expect(h).toContain('이전 관심 회사');
    expect(h).toContain('data-former="true"');
    expect(h).toContain('aria-label="이전 관심 회사 지분 현황 표 (가로 스크롤)"');
    expect(plain(/ownership-status-00000009"[^>]*>([\s\S]*?)<\/td>/.exec(h)![1]!)).toContain(
      '갱신 중',
    );
    // 관심 회사 표에는 표지가 없다
    expect(overviewHtml([company()])).not.toContain('이전 관심 회사');
  });

  it('보통주가 아닌 합계 행이면 주식 종류를 함께 보인다', () => {
    const base = company().latestHyslr!;
    const h = overviewHtml([
      company({
        latestHyslr: {
          ...base,
          totals: [{ stockKnd: '우선주', bsisRate: '1', trmendRate: '7.50' }],
        },
      }),
    ]);
    const cell = plain(/ownership-group-rate-00000001"[^>]*>([\s\S]*?)<\/td>/.exec(h)![1]!);
    expect(cell).toBe('7.50% 우선주');
  });

  it('회사 이름의 태그는 이스케이프된다 (HTML 해석 없음)', () => {
    const h = overviewHtml([company({ corpName: XSS })]);
    expect(h).toContain(XSS_ESCAPED);
    expect(h).not.toContain('<script>');
    expect(h).not.toContain('<img src=x');
  });
});

describe('상세 구획 마크업 (P4-12/13/14/15/18)', () => {
  const h = detailHtml(foundDto());

  it('모든 th 가 scope 를 가진다 (col / row / rowgroup 만)', () => {
    const scopes = thScopes(h);
    expect(scopes).not.toContain('MISSING');
    expect(new Set(scopes)).toEqual(new Set(['col', 'row', 'rowgroup']));
  });

  it('변동 내역·주식 수 표는 연도 묶음을 rowgroup 으로 나눈다', () => {
    const changes = /data-testid="ownership-changes-table"[\s\S]*?<\/table>/.exec(h)![0];
    expect(thScopes(changes)).toContain('rowgroup');
    const shares = /data-testid="ownership-shares-table"[\s\S]*?<\/table>/.exec(h)![0];
    expect(thScopes(shares)).toContain('rowgroup');
    expect(plain(shares)).toContain('2025 사업연도');
  });

  it('표마다 가로 스크롤 영역이 이름 있는 포커스 가능한 region 이다', () => {
    const regions = [...h.matchAll(/<div[^>]*role="region"[^>]*>/g)].map((m) => m[0]);
    expect(regions.length).toBeGreaterThanOrEqual(6);
    for (const r of regions) {
      expect(r).toMatch(/aria-label="[^"]+ 표 \(가로 스크롤\)"/);
      expect(r).toContain('tabindex="0"');
    }
    // 표는 모두 caption 이 있다
    const tables = h.match(/<table/g)?.length ?? 0;
    expect(h.match(/<caption/g)?.length).toBe(tables);
  });

  it('합계 행은 굵게 + sr "(합계 행)" 이고 일반 행에는 없다', () => {
    const total = /data-testid="ownership-holder-row-2025-1"[^>]*>([\s\S]*?)<\/tr>/.exec(h)!;
    expect(total[0]).toContain('data-total="true"');
    expect(total[1]).toContain('font-bold');
    expect(total[1]).toContain('<span class="sr-only"> (합계 행)</span>');
    const normal = /data-testid="ownership-holder-row-2025-0"[^>]*>([\s\S]*?)<\/tr>/.exec(h)!;
    expect(normal[0]).not.toContain('data-total');
    expect(normal[1]).not.toContain('(합계 행)');
  });

  it("최대주주 요약 표: 합계 행이 없는 연도는 '—' 옆에 사유가 보이고 sr-only 사유가 그대로다", () => {
    const base = foundDto();
    const dto = foundDto({
      periodReports: [
        ...base.periodReports,
        {
          source: 'hyslr',
          bsnsYear: 2024,
          status: 'ok',
          rceptNo: '20250315000001',
          stlmDt: '2024-12-31',
          fetchedAt: null,
          link: dart('20250315000001'),
        },
      ],
      holders: [
        ...base.holders,
        {
          bsnsYear: 2024,
          seq: 0,
          nm: '홍길동',
          nmKey: '홍길동',
          relate: '본인',
          stockKnd: '보통주',
          isTotal: false,
          bsisCount: '1',
          bsisRate: '1.00',
          trmendCount: '2',
          trmendRate: '2.00',
          rm: null,
        },
      ],
    });
    const out = detailHtml(dto);
    const summary = /data-testid="ownership-major-summary-table"[\s\S]*?<\/table>/.exec(out)![0];
    const row2024 = /data-testid="ownership-major-summary-row-2024"[\s\S]*?<\/tr>/.exec(
      summary,
    )![0];
    expect(
      row2024.match(/<span class="sr-only">합계 행 없음<\/span>/g)?.length,
    ).toBeGreaterThanOrEqual(2);
    expect(row2024).toMatch(/<span aria-hidden="true" class="[^"]*">합계 행 없음<\/span>/);
    // 합계 행이 있는 연도에는 보이는 사유 줄이 없다
    const row2025 = /data-testid="ownership-major-summary-row-2025"[\s\S]*?<\/tr>/.exec(
      summary,
    )![0];
    expect(row2025).not.toMatch(/<span aria-hidden="true" class="block/);
    expect(plain(row2025)).toContain('11.25%');
  });

  it('이름·라벨 열은 한 글자씩 줄바꿈되지 않는 클래스(break-keep + 최소 폭)를 가진다 (375px)', () => {
    // 행 머리글(보유자·회사·사업연도 등)은 min-w-[7rem] + break-keep
    const rowThs = [...h.matchAll(/<th scope="row"([^>]*)>/g)].map((m) => m[1]!);
    expect(rowThs.length).toBeGreaterThan(3);
    for (const attrs of rowThs) {
      expect(attrs).toContain('min-w-[7rem]');
      expect(attrs).toContain('break-keep');
    }
    // 관계·주식 종류·최대주주·보고자·보고 구분 같은 라벨 칸은 min-w-[5rem] + break-keep
    const labelTds = [...h.matchAll(/<td class="([^"]*min-w-\[5rem\][^"]*)"/g)].map((m) => m[1]!);
    expect(labelTds.length).toBeGreaterThan(3);
    for (const c of labelTds) expect(c).toContain('break-keep');
    // 글자 단위 줄바꿈(break-all)은 쓰지 않는다
    expect(h).not.toContain('break-all');
  });

  it('2^53 초과 주식 수가 정확하게 그려진다', () => {
    expect(h).toContain('9,007,199,254,740,993');
    expect(h).not.toContain('9,007,199,254,740,992');
    expect(h).not.toContain('9.007');
    expect(h).not.toContain('e+');
  });

  it('NaN·Infinity·-0·undefined 가 HTML 어디에도 없다 (-0.00 은 0.00% 로 보인다)', () => {
    expect(h).not.toMatch(forbidden);
    expect(plain(h)).toContain('0.00%');
    expect(plain(h)).toContain('0.00%p');
  });

  it('null 값은 sr-only "데이터 없음", 목록 행의 수치는 sr-only "수치 미제공" 이다', () => {
    const row = /data-testid="ownership-holder-row-2025-0"[^>]*>([\s\S]*?)<\/tr>/.exec(h)![1]!;
    expect(row).toContain('<span class="sr-only">데이터 없음</span>');
    const meta = /data-testid="ownership-timeline-row-20190305000001"[^>]*>([\s\S]*?)<\/tr>/.exec(
      h,
    )!;
    expect(meta[0]).toContain('data-kind="meta"');
    expect(meta[1]!.match(/<span class="sr-only">수치 미제공<\/span>/g)?.length).toBe(5);
    expect(plain(meta[1]!)).toContain('2년 이전 보고 (수치 미제공)');
  });

  it('출처 링크: 저장된 공시는 내부 링크, DART 는 새 창 + rel=noopener noreferrer, 보이는 텍스트는 "공시 보기"', () => {
    const internal = /<a [^>]*href="\/filings\/20260310000002"[^>]*>([\s\S]*?)<\/a>/.exec(h)!;
    expect(internal[0]).not.toContain('target=');
    expect(internal[1]).toMatch(
      /^공시 보기<span class="sr-only">: 2026\.03\.10 대량보유 상황보고<\/span>$/,
    );
    const ext =
      /<a href="https:\/\/dart\.example\/view\?rcpNo=20260309000001"[^>]*>([\s\S]*?)<\/a>/.exec(h)!;
    expect(ext[0]).toContain('target="_blank"');
    expect(ext[0]).toContain('rel="noopener noreferrer"');
    expect(ext[1]).toContain('(새 창)');
    expect(ext[1]).toContain('<span aria-hidden="true">↗</span>');
    // 링크에 aria-label 이 없다 (보이는 텍스트로 이름이 시작한다)
    expect(h).not.toMatch(/<a [^>]*aria-label=/);
    // 외부 링크는 모두 rel 을 가진다
    for (const m of h.matchAll(/<a [^>]*target="_blank"[^>]*>/g)) {
      expect(m[0]).toContain('rel="noopener noreferrer"');
    }
  });

  it('두 지분율 라벨이 서로 다른 표 제목에 있고 섞이지 않는다 (P4-15)', () => {
    const summary = /data-testid="ownership-major-summary-table"[\s\S]*?<\/caption>/.exec(h)![0];
    expect(summary).toContain(RATE_LABEL_MAJOR);
    expect(summary).not.toContain(RATE_LABEL_LARGE);
    // 주주별 표와 변동 내역 표는 각자의 기준 라벨을 단다 (합계·기말 라벨을 재사용하지 않는다)
    const major = /data-testid="ownership-holders-table-2025"[\s\S]*?<\/caption>/.exec(h)![0];
    expect(major).toContain(RATE_LABEL_HOLDERS);
    expect(major).not.toContain(RATE_LABEL_MAJOR);
    expect(major).not.toContain(RATE_LABEL_LARGE);
    const change = /data-testid="ownership-changes-table"[\s\S]*?<\/caption>/.exec(h)![0];
    expect(change).toContain(RATE_LABEL_CHANGE);
    expect(change).not.toContain(RATE_LABEL_MAJOR);
    expect(change).not.toContain(RATE_LABEL_LARGE);
    const groups = /data-testid="ownership-groups-table"[\s\S]*?<\/caption>/.exec(h)![0];
    const timeline = /data-testid="ownership-timeline-table"[\s\S]*?<\/caption>/.exec(h)![0];
    for (const c of [groups, timeline]) {
      expect(c).toContain(RATE_LABEL_LARGE);
      expect(c).not.toContain(RATE_LABEL_MAJOR);
    }
  });

  it('잘림·정정 대체 안내가 목록으로 보인다', () => {
    expect(plain(/data-testid="ownership-large-notes"[\s\S]*?<\/ul>/.exec(h)![0])).toContain(
      '정정으로 대체된 보고 2건은 표시하지 않습니다',
    );
  });

  it('보고자·주주 이름·사유·비고의 태그는 이스케이프되어 요소가 되지 않는다 (XSS)', () => {
    expect(h).toContain(XSS_ESCAPED);
    expect(h).not.toContain('<script>');
    expect(h).not.toContain('<img src=x');
    // 이스케이프된 텍스트가 아니라 실제 태그 속성으로는 어디에도 없다
    expect(h).not.toMatch(/<[a-z][^>]*\sonerror=/i);
  });

  it('방문자·관리자 구획 마크업 모두 관리자 경로·오류 분류·갱신 버튼이 없다 (P4-9)', () => {
    const failed = foundDto({
      sourceStates: [{ source: 'majorstock', status: 'failed', fetchedAt: null }],
    });
    for (const isAdmin of [false, true]) {
      const out = detailHtml(failed, isAdmin);
      expect(out).not.toContain('/api/admin');
      expect(out).not.toContain('ownership-refresh');
      expect(out).not.toContain('지금 갱신');
      expect(out).not.toMatch(/own_e2e_sentinel|dart_\d{3}|consecutive/i);
      expect(out).not.toContain('<button');
    }
  });
});

describe('빈 상태 마크업 (P4-14)', () => {
  it('자료가 없으면 구획마다 안내 Notice 만 보이고 표가 없다', () => {
    const out = detailHtml(
      foundDto({
        sourceStates: [{ source: 'majorstock', status: 'no_data', fetchedAt: null }],
        periodReports: [
          {
            source: 'hyslr',
            bsnsYear: 2025,
            status: 'no_data',
            rceptNo: null,
            stlmDt: null,
            fetchedAt: null,
            link: null,
          },
          {
            source: 'stock_tot',
            bsnsYear: 2025,
            status: 'failed',
            rceptNo: null,
            stlmDt: null,
            fetchedAt: null,
            link: null,
          },
        ],
        holders: [],
        changes: [],
        shareTotals: [],
        majors: [],
        metas: [],
        majorStats: { supersededCount: 0, windowStart: null, recentCount: 0 },
      }),
    );
    expect(out).not.toContain('<table');
    const p = plain(out);
    expect(p).toContain('DART에 최대주주 현황 자료가 없습니다.');
    expect(p).toContain('최대주주 변동 자료를 아직 불러오지 않았습니다.');
    expect(p).toContain('최근 약 2년 동안 대량보유 보고가 없습니다.');
    expect(p).toContain('주식 수 자료를 불러오지 못했습니다.');
    // 0건은 값이다 (no_data 출처의 건수)
    expect(
      plain(/data-testid="ownership-large-recent-count"[\s\S]*?<\/p>/.exec(out)![0]),
    ).toContain('0건');
    // 실패는 경고 수준, 없음은 안내 수준
    expect(out).toContain('경고');
    expect(out).not.toMatch(forbidden);
  });
});

// ─── P4-M3 추세 차트 (P4-17) ────────────────────────────────────────────────

describe('추세 차트 마크업 (P4-17)', () => {
  const rep = (year: number) => ({
    source: 'hyslr' as const,
    bsnsYear: year,
    status: 'ok' as const,
    rceptNo: `${year + 1}0315000001`,
    stlmDt: `${year}-12-31`,
    fetchedAt: null,
    link: stored(`${year + 1}0315000001`),
  });
  const total = (year: number, seq: number, trmendRate: string | null, stockKnd = '보통주') => ({
    bsnsYear: year,
    seq,
    nm: '계',
    nmKey: '계',
    relate: null,
    stockKnd,
    isTotal: true,
    bsisCount: '0',
    bsisRate: '1.00',
    trmendCount: '0',
    trmendRate,
    rm: null,
  });

  /** 2021 51.23 / 2023 합계 행 둘(모호) / 2025 52.00 */
  const threeYears = () =>
    foundDto({
      periodReports: [rep(2025), rep(2023), rep(2021)],
      holders: [
        total(2025, 0, '52.00'),
        total(2023, 0, '10', '보통주'),
        total(2023, 1, '12', '보통주식'),
        total(2021, 0, '51.23'),
      ],
    });

  const chartHtml = (dto: OwnershipDetailDTO) => {
    const v = buildOwnershipDetailView(dto, { isAdmin: false });
    if (v.kind !== 'ok') throw new Error(v.kind);
    return html(createElement(OwnershipTrendChart, { trend: v.major.trend }));
  };

  it('figure + svg(role=img, aria-labelledby=제목·설명 id) + title + desc + figcaption 구조다', () => {
    const h = chartHtml(threeYears());
    expect(h).toContain('<figure');
    expect(h).toContain('role="img"');
    expect(h).toContain('aria-labelledby="ownership-chart-title ownership-chart-desc"');
    expect(h).toContain('<title id="ownership-chart-title">최대주주 그룹 지분율 추세 (%)</title>');
    expect(h).toMatch(/<desc id="ownership-chart-desc">[^<]+<\/desc>/);
    expect(h).toContain('<figcaption');
    expect(plain(/<figcaption[\s\S]*?<\/figcaption>/.exec(h)![0])).toBe(
      '사업보고서 기말 기준, 출처: 최대주주 현황. 정확한 값은 위 사업연도별 합계 표에 있습니다. 수집하지 않은 사업연도는 점이 없습니다.',
    );
    // 제목·설명 id 는 한 번씩만 있다
    expect(h.match(/id="ownership-chart-title"/g)).toHaveLength(1);
    expect(h.match(/id="ownership-chart-desc"/g)).toHaveLength(1);
  });

  it('desc 가 보고가 있는 모든 사업연도의 값 또는 빈 칸 사유를 나열한다', () => {
    const h = chartHtml(threeYears());
    const desc = plain(/<desc[^>]*>([\s\S]*?)<\/desc>/.exec(h)![1]!);
    expect(desc).toBe('2021 51.23%, 2023 데이터 없음 (합계 행이 여러 개), 2025 52.00%.');
  });

  it('계열은 정확히 하나이고 점은 그리는 연도 수와 같다 (빈 칸 연도는 점이 없다)', () => {
    const h = chartHtml(threeYears());
    expect(h.match(/data-testid="ownership-chart-series"/g)).toHaveLength(1);
    const points = [...h.matchAll(/data-testid="ownership-chart-point" data-year="(\d+)"/g)].map(
      (m) => m[1],
    );
    expect(points).toEqual(['2021', '2025']);
    // 2021 과 2025 사이에 빈 칸이 있어 선이 없다 (점 사이를 잇지 않는다)
    expect(h).not.toContain('<path');
  });

  it('이어지는 연도가 있으면 선(path)이 계열 안에 하나 있다', () => {
    const dto = foundDto({
      periodReports: [rep(2025), rep(2024), rep(2023)],
      holders: [total(2025, 0, '52.00'), total(2024, 0, '51.5'), total(2023, 0, '50')],
    });
    const h = chartHtml(dto);
    const series = /data-testid="ownership-chart-series">([\s\S]*?)<\/g>/.exec(h)![1]!;
    expect(series.match(/<path/g)).toHaveLength(1);
    expect(series.match(/<circle/g)).toHaveLength(3);
    expect(h).not.toContain('style=');
  });

  it('연도가 하나이거나 값이 0 이어도 NaN·Infinity·-0 이 HTML 어디에도 없다', () => {
    const cases = [
      threeYears(),
      foundDto({ periodReports: [rep(2025)], holders: [total(2025, 0, '0.00')] }),
      foundDto({ periodReports: [rep(2025)], holders: [total(2025, 0, '-0.00')] }),
      foundDto({
        periodReports: [rep(2025), rep(2024)],
        holders: [total(2025, 0, '-3.5'), total(2024, 0, '4')],
      }),
    ];
    for (const dto of cases) {
      const h = chartHtml(dto);
      expect(h).not.toMatch(/NaN|Infinity|undefined|\[object Object\]/);
      // 숫자 속성(좌표)은 모두 비음수 소수 한 자리다
      for (const m of h.matchAll(/\b(?:cx|cy|x|y|x1|x2|y1|y2)="([^"]*)"/g)) {
        expect(m[1], m[0]).toMatch(/^\d+\.\d$/);
      }
      for (const m of h.matchAll(/\sd="([^"]*)"/g)) {
        expect(m[1], m[0]).toMatch(/^M\d+\.\d \d+\.\d( L\d+\.\d \d+\.\d)+$/);
      }
      // 보이는 글자에 -0 이 없다 (음수 0 은 0 으로 보인다)
      expect(plain(h)).not.toMatch(/(?<![\w.])-0(?:\.0+)?%/);
    }
  });

  it('인라인 style 속성·<style>·스크립트가 없다 (CSP)', () => {
    const h = chartHtml(threeYears());
    expect(h).not.toMatch(/\sstyle=|<style|<script|onerror=|onclick=/);
  });

  it('점이 없으면 svg 없이 안내 Notice 만 보인다 (no_points)', () => {
    const dto = foundDto({
      periodReports: [rep(2025)],
      holders: [{ ...total(2025, 0, '52.00'), isTotal: false }],
    });
    const h = chartHtml(dto);
    expect(h).toContain('data-testid="ownership-chart"');
    expect(h).toContain('data-state="no_points"');
    expect(h).not.toContain('<svg');
    expect(plain(h)).toContain('그릴 수 있는 합계 지분율이 없습니다. 사유는 위 표를 참고하세요.');
  });

  it('구획은 ok 일 때만 차트를 그리고 합계 표 바로 뒤에 놓인다 (표가 정확한 대안)', () => {
    const v = buildOwnershipDetailView(threeYears(), { isAdmin: false });
    if (v.kind !== 'ok') throw new Error(v.kind);
    const h = html(createElement(MajorHolderSection, { section: v.major }));
    const table = h.indexOf('data-testid="ownership-major-summary-table"');
    const chart = h.indexOf('data-testid="ownership-chart"');
    const firstReport = h.indexOf('data-testid="ownership-holders-');
    expect(table).toBeGreaterThan(-1);
    expect(chart).toBeGreaterThan(table);
    expect(firstReport).toBeGreaterThan(-1);
    expect(chart).toBeLessThan(firstReport);
    // 자료가 없는 구획은 차트도 없다
    const empty = buildOwnershipDetailView(foundDto({ periodReports: [], holders: [] }), {
      isAdmin: false,
    });
    if (empty.kind !== 'ok') throw new Error(empty.kind);
    expect(html(createElement(MajorHolderSection, { section: empty.major }))).not.toContain(
      'ownership-chart',
    );
  });

  it('desc 의 값은 합계 표 기말 칸의 화면 문자열과 같다', () => {
    const dto = threeYears();
    const v = buildOwnershipDetailView(dto, { isAdmin: false });
    if (v.kind !== 'ok') throw new Error(v.kind);
    const h = html(createElement(MajorHolderSection, { section: v.major }));
    for (const row of v.major.summary) {
      if (row.trmendRate.kind !== 'value') continue;
      expect(plain(/<desc[^>]*>([\s\S]*?)<\/desc>/.exec(h)![1]!)).toContain(
        `${row.bsnsYear} ${row.trmendRate.text}`,
      );
    }
  });

  it('외부 텍스트(주식 종류 라벨)는 desc 에서도 이스케이프된다 (XSS)', () => {
    const dto = foundDto({
      periodReports: [rep(2025), rep(2024)],
      holders: [total(2025, 0, '20', '보통주'), total(2024, 0, '3', XSS)],
    });
    const h = chartHtml(dto);
    expect(h).not.toContain('<script>');
    expect(h).not.toContain('<img');
    expect(h).toContain(XSS_ESCAPED.slice(0, 20));
  });
});

// ─── H-b: 목록 표의 합계 행 없음 사유가 서버 렌더에 보인다 ───────────────────

describe('목록 표 H-b: 합계 행 없음(no_total) 사유 렌더', () => {
  it('값이 있는 회사 옆의 no_total 회사만 보이는 사유 줄과 sr-only 사유를 가진다', () => {
    const base = company().latestHyslr!;
    const h = overviewHtml([
      company({ corpCode: '00000001' }),
      company({ corpCode: '00000002', latestHyslr: { ...base, totals: [] } }),
    ]);
    const ok = /ownership-group-rate-00000001"[^>]*>([\s\S]*?)<\/td>/.exec(h)![1]!;
    const none = /ownership-group-rate-00000002"[^>]*>([\s\S]*?)<\/td>/.exec(h)![1]!;
    expect(plain(ok)).toBe('11.25%');
    expect(ok).not.toContain('합계 행 없음');
    expect(none).toContain('<span class="sr-only">합계 행 없음</span>');
    expect(none).toMatch(/<span aria-hidden="true" class="[^"]*">합계 행 없음<\/span>/);
    expect(plain(none)).not.toMatch(/\d/);
  });
});

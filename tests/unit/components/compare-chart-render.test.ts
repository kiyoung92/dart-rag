// P3-M4 (D8, P3-21, XSS): CompareChart 서버 컴포넌트의 정적 렌더 마크업 — 접근성 요소, 인라인 style 없음, 이스케이프,
// 지표 폼의 숨은 입력(URL 상태 보존), 통화 혼합·값 없음 안내
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { buildCompareChart } from '@/lib/compare-chart';
import { CompareChart } from '@/components/compare/CompareChart';
import type { CompareBasis, CompareUnit } from '@/lib/compare-query';
import { CA, CB, buildView, type ViewSpec } from '../../support/compare-view';

function render(
  spec: ViewSpec,
  q: Parameters<typeof buildView>[1] = {},
  props: { unit?: CompareUnit; basis?: CompareBasis } = {},
): string {
  const view = buildView(spec, q);
  return renderToStaticMarkup(
    createElement(CompareChart, {
      chart: buildCompareChart(view),
      a: view.query.a,
      b: view.query.b,
      unit: props.unit ?? view.query.unit,
      basis: props.basis ?? view.query.basis,
    }),
  );
}

const TWO: ViewSpec = {
  years: [2025, 2024],
  facts: {
    [CA]: { 2025: [{ v: { revenue: '300' } }], 2024: [{ v: { revenue: '100' } }] },
    [CB]: { 2025: [{ v: { revenue: '150' } }], 2024: [{ v: { revenue: '50' } }] },
  },
};

describe('CompareChart 마크업: 0 라벨이 빠지는 경우 (눈금 겹침)', () => {
  // 최솟값 -1 이 0 에 아주 가까워 0 라벨은 빠지고 최댓값·최솟값 라벨이 남는다. 0 기준선은 그대로 그린다
  const NEAR_ZERO: ViewSpec = {
    years: [2025, 2024],
    facts: {
      [CA]: {
        2025: [{ v: { net_income: '1000000' } }],
        2024: [{ v: { net_income: '-1' } }],
      },
    },
  };
  const html = render(NEAR_ZERO, { b: null, metric: 'net_income', unit: 'won' });
  const texts = [...html.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);

  it('0 기준선(compare-chart-zero-line)은 라벨이 없어도 강조해 그린다', () => {
    expect(html).toContain('data-testid="compare-chart-zero-line"');
    expect(html).toContain('stroke-slate-700');
  });

  it('최댓값·최솟값 라벨 <text> 가 있고 0 라벨 <text> 는 없다', () => {
    expect(texts).toContain('1,000,000');
    expect(texts).toContain('-1');
    expect(texts).not.toContain('0');
    expect(texts).not.toContain('null');
  });

  it('y 눈금 라벨 <text> 는 2개뿐이고 0 기준선 <line> 은 하나다', () => {
    expect((html.match(/data-testid="compare-chart-zero-line"/g) ?? []).length).toBe(1);
    // x 축 연도 라벨을 뺀 숫자 라벨 = 최댓값, 최솟값
    const yLabels = texts.filter((t) => /^-?[\d,]+$/.test(t ?? '') && !/^20\d\d$/.test(t ?? ''));
    expect(yLabels).toEqual(['1,000,000', '-1']);
  });

  it('눈금선 <line> 은 y 마다 하나뿐이고 0 기준선 y 에는 진한 선 하나만 그린다 (키 중복 회귀)', () => {
    // SSR 은 React key 중복을 검증하지 않으므로, 같은 y 에 선이 겹쳐 그려지지 않는지 마크업으로 확인한다
    const grid = (html.match(/<line [^>]*x1="16\.0"[^>]*>/g) ?? []).map((tag) => ({
      y: /y1="([^"]+)"/.exec(tag)?.[1],
      zero: tag.includes('data-testid="compare-chart-zero-line"'),
      dark: tag.includes('stroke-slate-700'),
    }));
    const ys = grid.map((l) => l.y);
    // 최댓값 눈금선(y=30.0) 하나와 0 기준선(y=200.0) 하나, 최솟값 눈금선은 0 기준선과 같은 y 라 그리지 않는다
    expect(ys).toEqual(['30.0', '200.0']);
    expect(new Set(ys).size).toBe(ys.length);
    const atZero = grid.filter((l) => l.y === '200.0');
    expect(atZero).toHaveLength(1);
    expect(atZero[0]).toMatchObject({ zero: true, dark: true });
    // 0 기준선이 아닌 눈금선에는 진한 선이 없다
    expect(grid.filter((l) => !l.zero && l.dark)).toHaveLength(0);
  });
});

describe('CompareChart 마크업 (ok)', () => {
  const html = render(TWO);

  it('제목 h2, figure, figcaption, role=img 의 title/desc 연결', () => {
    expect(html).toContain('<h2 id="compare-chart-heading"');
    expect(html).toContain('추세 차트');
    expect(html).toContain('<figure');
    expect(html).toContain('<figcaption');
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-labelledby="compare-chart-title compare-chart-desc"');
    expect(html).toContain('<title id="compare-chart-title">매출액 추세 (억원)</title>');
    expect(html).toMatch(/<desc id="compare-chart-desc">매출액, 사업연도별 추세\./);
    expect(html).toContain('viewBox="0 0 400 240"');
    expect(html).toContain('정확한 값은 위 비교 표에 있습니다.');
  });

  it('인라인 style 속성이 없다 (CSP) — 표시 속성과 클래스만', () => {
    expect(html).not.toMatch(/\sstyle=/);
    expect(html).not.toContain('<style');
    expect(html).not.toContain('<script');
  });

  it('회사 A 는 실선·원형, 회사 B 는 점선·사각형 (색에만 의존하지 않는다)', () => {
    const a = html.slice(
      html.indexOf('data-testid="compare-chart-series-a"'),
      html.indexOf('data-testid="compare-chart-series-b"'),
    );
    const b = html.slice(html.indexOf('data-testid="compare-chart-series-b"'));
    expect(a).toContain('<circle');
    expect(a).not.toContain('<rect');
    expect(a).not.toContain('stroke-dasharray');
    expect(b).toContain('<rect');
    expect(b).toContain('stroke-dasharray="6 4"');
    expect(a).toContain('stroke-brand-700');
    expect(b).toContain('stroke-amber-700');
  });

  it('범례는 글로도 모양을 설명하고 견본 SVG 는 스크린리더에서 숨긴다', () => {
    expect(html).toContain('회사 A 가나다 — 실선·원형 표식');
    expect(html).toContain('회사 B 라마바 — 점선·사각형 표식');
    expect(html).toMatch(/<svg aria-hidden="true" focusable="false"/);
  });

  it('0 기준선이 강조된다', () => {
    expect(html).toContain('data-testid="compare-chart-zero-line"');
    expect(html).toContain('stroke-slate-700');
  });

  it('지표 폼: GET /compare, 라벨, select 18개 옵션(optgroup 2), 현재 지표 선택, 보기 버튼', () => {
    const form = /<form[^>]*>/.exec(html)![0];
    expect(form).toContain('method="get"');
    expect(form).toContain('action="/compare"');
    expect(html).toContain('<label for="compare-chart-metric"');
    expect(html).toContain('name="metric"');
    expect((html.match(/<option /g) ?? []).length).toBe(18);
    expect((html.match(/<optgroup /g) ?? []).length).toBe(2);
    expect(html).toMatch(/<option value="revenue" selected/);
    expect(html).toContain('>보기</button>');
  });

  it('숨은 입력: a, b 는 있으면, unit·basis 는 기본값이 아닐 때만 (URL 을 정규형으로 유지)', () => {
    expect(html).toContain('<input type="hidden" name="a" value="00000001"');
    expect(html).toContain('<input type="hidden" name="b" value="00000002"');
    expect(html).not.toContain('name="unit"');
    expect(html).not.toContain('name="basis"');
    const custom = render(TWO, { unit: 'won', basis: 'cfs' });
    expect(custom).toContain('name="unit" value="won"');
    expect(custom).toContain('name="basis" value="cfs"');
    const noB = render(TWO, { b: null });
    expect(noB).not.toContain('name="b"');
  });

  it('metric 선택을 반영한다 (debt_ratio selected)', () => {
    const r = render(
      {
        years: [2025],
        facts: { [CA]: { 2025: [{ v: { total_liabilities: '1', total_equity: '2' } }] } },
      },
      { b: null, metric: 'debt_ratio' },
    );
    expect(r).toMatch(/<option value="debt_ratio" selected/);
    expect(r).not.toMatch(/<option value="revenue" selected/);
    expect(r).toContain('<title id="compare-chart-title">부채비율 추세 (%)</title>');
  });
});

describe('CompareChart 마크업: 상태 안내', () => {
  it('통화 혼합이면 안내(안내 라벨)와 폼은 남고 figure/svg 는 없다', () => {
    const html = render({
      years: [2025],
      facts: {
        [CA]: { 2025: [{ currency: 'USD', v: { revenue: '5' } }] },
        [CB]: { 2025: [{ currency: 'KRW', v: { revenue: '5' } }] },
      },
    });
    expect(html).toContain('data-state="currency_mixed"');
    expect(html).toContain('data-testid="compare-chart-message"');
    expect(html).toContain(
      '보고 통화가 달라 금액 추세를 그리지 않습니다 (환산 없음). 비율 지표를 선택하세요.',
    );
    expect(html).toContain('안내');
    expect(html).not.toContain('<figure');
    expect(html).not.toContain('<svg');
    expect(html).toContain('name="metric"');
  });

  it('값이 없으면 no_values 안내', () => {
    const html = render(
      { years: [2025], facts: { [CA]: { 2025: [{ v: { revenue: '5' } }] } } },
      { b: null, metric: 'capital_stock' },
    );
    expect(html).toContain('data-state="no_values"');
    expect(html).toContain('선택한 지표의 값이 없습니다.');
    expect(html).not.toContain('<svg');
  });
});

describe('CompareChart: 적대적 회사 이름은 텍스트로만 (XSS)', () => {
  const evil = '<img src=x onerror=alert(1)>';
  const html = render(
    {
      years: [2025],
      names: { [CA]: evil },
      facts: { [CA]: { 2025: [{ v: { revenue: '5' } }] } },
    },
    { b: null },
  );

  it('title/desc/범례에서 이스케이프되어 태그가 생기지 않는다', () => {
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('모든 마크업에서 이벤트 핸들러 속성이 없다', () => {
    // 시작 태그 안(속성)에만 해당한다. 이스케이프된 본문 텍스트의 'onerror=' 는 태그가 아니다
    const tags = [...html.matchAll(/<[a-zA-Z][^>]*>/g)].map((m) => m[0]);
    expect(tags.length).toBeGreaterThan(10);
    for (const t of tags) expect(t).not.toMatch(/\son[a-z]+=/i);
    expect(tags.some((t) => t.startsWith('<img'))).toBe(false);
  });
});

// #108 (단위): CompareOptions 서버 컴포넌트의 정적 렌더 마크업 — /compare 와 /compare/statements 가 같은 폼을 쓰되
// 화면별 action·aria-label·제목 id·testid·숨은 입력(URL 상태 보존)이 맞는다
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CompareOptions, type CompareOptionsTarget } from '@/components/compare/CompareOptions';
import type { CompareBasis, CompareUnit } from '@/lib/compare-query';

const A = '00126380';
const B = '00164779';

function render(
  target: CompareOptionsTarget,
  props: { a?: string | null; b?: string | null; unit?: CompareUnit; basis?: CompareBasis } = {},
): string {
  return renderToStaticMarkup(
    createElement(CompareOptions, {
      a: props.a === undefined ? A : props.a,
      b: props.b === undefined ? B : props.b,
      unit: props.unit ?? 'eok',
      basis: props.basis ?? 'auto',
      target,
    }),
  );
}

/** 숨은 입력을 name → value 로 모은다 */
function hiddenInputs(html: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of html.matchAll(/<input[^>]*type="hidden"[^>]*>/g)) {
    const name = /name="([^"]*)"/.exec(m[0])?.[1];
    const value = /value="([^"]*)"/.exec(m[0])?.[1];
    if (name !== undefined && value !== undefined) out[name] = value;
  }
  return out;
}

/** 선택된(checked) 라디오의 name → value */
function checkedRadios(html: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of html.matchAll(/<input[^>]*type="radio"[^>]*>/g)) {
    if (!/\bchecked(=|\s|>|\/)/.test(m[0])) continue;
    const name = /name="([^"]*)"/.exec(m[0])?.[1];
    const value = /value="([^"]*)"/.exec(m[0])?.[1];
    if (name && value) out[name] = value;
  }
  return out;
}

describe('CompareOptions kind=compare', () => {
  const html = render({ kind: 'compare', metric: 'revenue' });

  it('/compare 로 GET 제출하고 화면 식별자(aria-label, 제목 id, testid)가 맞다', () => {
    expect(html).toContain('action="/compare"');
    expect(html).toContain('method="get"');
    expect(html).toContain('aria-label="재무 비교 표시 옵션"');
    expect(html).toContain('aria-labelledby="compare-options-heading"');
    expect(html).toContain('id="compare-options-heading"');
    expect(html).toContain('data-testid="compare-options"');
    expect(html).not.toContain('full-options');
  });

  it('기본 지표(revenue)는 metric 을 보내지 않고, 다른 지표는 숨은 입력으로 보낸다', () => {
    expect(hiddenInputs(html)).toEqual({ a: A, b: B });
    expect(hiddenInputs(render({ kind: 'compare', metric: 'debt_ratio' }))).toEqual({
      a: A,
      b: B,
      metric: 'debt_ratio',
    });
  });

  it('year·sj 숨은 입력을 만들지 않는다', () => {
    const h = hiddenInputs(render({ kind: 'compare', metric: 'roe' }));
    expect(h).not.toHaveProperty('year');
    expect(h).not.toHaveProperty('sj');
  });
});

describe('CompareOptions kind=statements', () => {
  it('/compare/statements 로 GET 제출하고 화면 식별자가 전체 재무제표용이다', () => {
    const html = render({ kind: 'statements', year: null, sj: 'bs' });
    expect(html).toContain('action="/compare/statements"');
    expect(html).toContain('method="get"');
    expect(html).toContain('aria-label="전체 재무제표 표시 옵션"');
    expect(html).toContain('aria-labelledby="full-options-heading"');
    expect(html).toContain('id="full-options-heading"');
    expect(html).toContain('data-testid="full-options"');
    expect(html).not.toContain('compare-options');
  });

  it('연도가 없고 sj 가 기본(bs)이면 a, b 만 보낸다', () => {
    expect(hiddenInputs(render({ kind: 'statements', year: null, sj: 'bs' }))).toEqual({
      a: A,
      b: B,
    });
  });

  it('연도가 있으면 year, 기본이 아닌 sj 는 sj 를 보낸다', () => {
    expect(hiddenInputs(render({ kind: 'statements', year: 2024, sj: 'bs' }))).toEqual({
      a: A,
      b: B,
      year: '2024',
    });
    expect(hiddenInputs(render({ kind: 'statements', year: null, sj: 'pl' }))).toEqual({
      a: A,
      b: B,
      sj: 'pl',
    });
    expect(hiddenInputs(render({ kind: 'statements', year: 2023, sj: 'cf' }))).toEqual({
      a: A,
      b: B,
      year: '2023',
      sj: 'cf',
    });
  });

  it('metric 숨은 입력을 만들지 않는다', () => {
    expect(hiddenInputs(render({ kind: 'statements', year: 2024, sj: 'pl' }))).not.toHaveProperty(
      'metric',
    );
  });
});

describe('CompareOptions 공통', () => {
  const targets: CompareOptionsTarget[] = [
    { kind: 'compare', metric: 'revenue' },
    { kind: 'statements', year: 2024, sj: 'pl' },
  ];

  it('a/b 가 없으면 숨은 입력을 만들지 않는다 (한쪽만 있으면 그쪽만)', () => {
    for (const t of targets) {
      const none = hiddenInputs(render(t, { a: null, b: null }));
      expect(none).not.toHaveProperty('a');
      expect(none).not.toHaveProperty('b');
      const onlyB = hiddenInputs(render(t, { a: null }));
      expect(onlyB).toMatchObject({ b: B });
      expect(onlyB).not.toHaveProperty('a');
    }
  });

  it('단위·기준 라디오는 현재 값이 선택되어 있고 두 화면 모두 같은 값 집합이다', () => {
    for (const t of targets) {
      const html = render(t, { unit: 'won', basis: 'cfs' });
      expect(checkedRadios(html)).toEqual({ unit: 'won', basis: 'cfs' });
      const values = [
        ...html.matchAll(/type="radio"[^>]*value="([^"]*)"|value="([^"]*)"[^>]*type="radio"/g),
      ]
        .map((m) => m[1] ?? m[2])
        .sort();
      expect(values).toEqual(['auto', 'cfs', 'eok', 'mil', 'ofs', 'won'].sort());
    }
  });

  it('기본 선택(eok, auto)과 적용 버튼, autoComplete 끄기를 유지한다', () => {
    for (const t of targets) {
      const html = render(t);
      expect(checkedRadios(html)).toEqual({ unit: 'eok', basis: 'auto' });
      expect(html).toContain('autoComplete="off"');
      expect(html).toMatch(/<button[^>]*type="submit"[^>]*>적용<\/button>/);
      expect(html).toContain('표시 옵션');
    }
  });
});

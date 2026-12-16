// P3-13 (단위): 재무 비교 URL 쿼리 파싱/직렬화 — 형식 오류·같은 회사는 problems 로, unit/basis 는 조용히 기본값
import { describe, expect, it } from 'vitest';
import {
  COMPARE_CHART_METRICS,
  COMPARE_EXPORT_PATH,
  COMPARE_RAW_MAX,
  DEFAULT_COMPARE_METRIC,
  DEFAULT_COMPARE_QUERY,
  compareExportHref,
  compareHref,
  compareSelectionHref,
  compareSelectionTarget,
  isCompareBasis,
  isCompareChartMetric,
  isCompareUnit,
  isCorpCode,
  parseCompareQuery,
  serializeCompareQuery,
} from '@/lib/compare-query';
import { COMPARE_ROWS } from '@/lib/compare-metrics';

const sp = (s: string) => new URLSearchParams(s);

describe('parseCompareQuery', () => {
  it('빈 입력은 기본값이고 문제가 없다 (null/undefined/객체 포함)', () => {
    for (const input of [sp(''), null, undefined, {}]) {
      expect(parseCompareQuery(input)).toEqual({ query: DEFAULT_COMPARE_QUERY, problems: [] });
    }
  });

  it('a, b, unit, basis 를 모두 읽는다', () => {
    const r = parseCompareQuery(sp('a=00126380&b=00164779&unit=mil&basis=cfs'));
    // P3-M4: metric 은 기본값(revenue)으로 채워진다
    expect(r.query).toEqual({
      a: '00126380',
      b: '00164779',
      unit: 'mil',
      basis: 'cfs',
      metric: 'revenue',
    });
    expect(r.problems).toEqual([]);
  });

  it('Next searchParams 객체 형태(문자열 배열)도 첫 값만 읽는다', () => {
    const r = parseCompareQuery({ a: ['00126380', '00164779'], unit: ['won', 'eok'] });
    expect(r.query).toMatchObject({ a: '00126380', unit: 'won' });
  });

  it('앞뒤 공백은 제거한다', () => {
    const r = parseCompareQuery(sp('a=%2000126380%20'));
    expect(r.query.a).toBe('00126380');
    expect(r.problems).toEqual([]);
  });

  it('빈 값(a=)은 선택하지 않은 것으로 보고 문제도 없다', () => {
    const r = parseCompareQuery(sp('a=&b=%20'));
    expect(r.query).toMatchObject({ a: null, b: null });
    expect(r.problems).toEqual([]);
  });

  it.each([
    ['abc'],
    ['1234567'], // 7자리
    ['123456789'], // 9자리
    ['0012638O'], // 문자 O
    ['0012 380'],
    ['-0126380'],
    ['１２３４５６７８'], // 전각 숫자
  ])('형식이 아닌 a=%s 는 null 과 invalid_format 문제', (raw) => {
    const r = parseCompareQuery(sp(`a=${encodeURIComponent(raw)}`));
    expect(r.query.a).toBeNull();
    expect(r.problems).toEqual([{ code: 'invalid_format', field: 'a', raw }]);
  });

  it('개행·탭이 앞뒤에 붙은 유효 코드는 trim 되어 받아들인다', () => {
    const r = parseCompareQuery(sp(`a=${encodeURIComponent('\n00126380\t')}`));
    expect(r.query.a).toBe('00126380');
    expect(r.problems).toEqual([]);
  });

  it('b 의 형식 오류는 field 가 b 이고 a 는 영향받지 않는다', () => {
    const r = parseCompareQuery(sp('a=00126380&b=xyz'));
    expect(r.query).toMatchObject({ a: '00126380', b: null });
    expect(r.problems).toEqual([{ code: 'invalid_format', field: 'b', raw: 'xyz' }]);
  });

  it(`raw 는 최대 ${COMPARE_RAW_MAX}자로 자른다 (긴 입력·스크립트 문자열도 문자열로만 보존)`, () => {
    const long = '<script>alert(1)</script>'.repeat(10);
    const r = parseCompareQuery(sp(`a=${encodeURIComponent(long)}`));
    const p = r.problems[0]!;
    expect(p.code).toBe('invalid_format');
    if (p.code === 'invalid_format') {
      expect(p.raw).toHaveLength(COMPARE_RAW_MAX);
      expect(p.raw).toBe(long.slice(0, COMPARE_RAW_MAX));
    }
  });

  it('a 와 b 가 같으면 a 만 남기고 same_company 문제', () => {
    const r = parseCompareQuery(sp('a=00126380&b=00126380&unit=won'));
    expect(r.query).toEqual({
      a: '00126380',
      b: null,
      unit: 'won',
      basis: 'auto',
      metric: 'revenue',
    });
    expect(r.problems).toEqual([{ code: 'same_company' }]);
  });

  it('a 가 잘못되고 b 가 유효하면 b 는 유지되고 same_company 는 없다', () => {
    const r = parseCompareQuery(sp('a=bad&b=00126380'));
    expect(r.query).toMatchObject({ a: null, b: '00126380' });
    expect(r.problems.map((p) => p.code)).toEqual(['invalid_format']);
  });

  it('a, b 둘 다 잘못되면 문제가 둘이다', () => {
    const r = parseCompareQuery(sp('a=1&b=2'));
    expect(r.problems.map((p) => p.code)).toEqual(['invalid_format', 'invalid_format']);
    expect(r.problems.map((p) => ('field' in p ? p.field : null))).toEqual(['a', 'b']);
  });

  it.each([['kor'], ['EOK'], [''], ['1'], ['million']])(
    '알 수 없는 unit=%s 는 조용히 기본값(eok)이고 문제가 없다',
    (v) => {
      const r = parseCompareQuery(sp(`unit=${v}`));
      expect(r.query.unit).toBe('eok');
      expect(r.problems).toEqual([]);
    },
  );

  it.each([['both'], ['CFS'], [''], ['consolidated']])(
    '알 수 없는 basis=%s 는 조용히 기본값(auto)이고 문제가 없다',
    (v) => {
      const r = parseCompareQuery(sp(`basis=${v}`));
      expect(r.query.basis).toBe('auto');
      expect(r.problems).toEqual([]);
    },
  );

  it('폼이 보낸 기본값 파라미터(unit=eok&basis=auto)도 받는다', () => {
    const r = parseCompareQuery(sp('a=00126380&unit=eok&basis=auto'));
    expect(r.query).toMatchObject({ unit: 'eok', basis: 'auto' });
    expect(r.problems).toEqual([]);
  });

  it('오류를 던지지 않는다 (비정상 입력 일괄)', () => {
    const weird = ['a=%00', 'a=%E0%A4%A', 'a[]=1', 'a=1&a=2&a=3', `b=${'9'.repeat(5000)}`];
    for (const s of weird) {
      expect(() => parseCompareQuery(sp(s))).not.toThrow();
    }
  });
});

describe('serializeCompareQuery / compareHref', () => {
  it('순서는 a, b, unit, basis 로 고정하고 기본값은 생략한다', () => {
    expect(serializeCompareQuery({ basis: 'ofs', unit: 'mil', b: '00000002', a: '00000001' })).toBe(
      'a=00000001&b=00000002&unit=mil&basis=ofs',
    );
    expect(serializeCompareQuery({ a: '00000001', unit: 'eok', basis: 'auto' })).toBe('a=00000001');
    expect(serializeCompareQuery({})).toBe('');
    expect(serializeCompareQuery(DEFAULT_COMPARE_QUERY)).toBe('');
  });

  it('형식이 아닌 코드, null, 같은 회사 b 는 직렬화하지 않는다', () => {
    expect(serializeCompareQuery({ a: 'abc', b: null })).toBe('');
    expect(serializeCompareQuery({ a: '00000001', b: '00000001' })).toBe('a=00000001');
    expect(serializeCompareQuery({ b: '00000002' })).toBe('b=00000002');
  });

  it('compareHref: 쿼리가 없으면 /compare, 있으면 ?쿼리, 기준 경로 변경 가능', () => {
    expect(compareHref({})).toBe('/compare');
    expect(compareHref({ a: '00000001', b: '00000002' })).toBe('/compare?a=00000001&b=00000002');
    expect(compareHref({ a: '00000001' }, '/x')).toBe('/x?a=00000001');
  });

  it('왕복: parse(serialize(q)) 는 q 를 복원한다 (정규형)', () => {
    const cases = [
      { a: '00126380', b: '00164779', unit: 'won', basis: 'ofs', metric: 'revenue' },
      { a: '00126380', b: null, unit: 'eok', basis: 'cfs', metric: 'debt_ratio' },
      { a: null, b: '00164779', unit: 'mil', basis: 'auto', metric: 'total_assets' },
      { a: null, b: null, unit: 'eok', basis: 'auto', metric: 'revenue' },
    ] as const;
    for (const q of cases) {
      const r = parseCompareQuery(sp(serializeCompareQuery(q)));
      expect(r.query).toEqual(q);
      expect(r.problems).toEqual([]);
    }
  });

  it('정규형 직렬화는 재직렬화해도 같다 (멱등)', () => {
    const s = serializeCompareQuery({ a: '00126380', b: '00164779', unit: 'mil', basis: 'cfs' });
    expect(serializeCompareQuery(parseCompareQuery(sp(s)).query)).toBe(s);
  });
});

describe('타입 가드', () => {
  it('isCorpCode: 정확히 숫자 8자리', () => {
    expect(isCorpCode('00126380')).toBe(true);
    expect(isCorpCode('0012638')).toBe(false);
    expect(isCorpCode('001263800')).toBe(false);
    expect(isCorpCode('0012638a')).toBe(false);
    expect(isCorpCode('00126380\n')).toBe(false);
    expect(isCorpCode(null)).toBe(false);
    expect(isCorpCode(126380)).toBe(false);
  });

  it('isCompareUnit / isCompareBasis', () => {
    for (const u of ['eok', 'mil', 'won']) expect(isCompareUnit(u)).toBe(true);
    for (const b of ['auto', 'cfs', 'ofs']) expect(isCompareBasis(b)).toBe(true);
    expect(isCompareUnit('EOK')).toBe(false);
    expect(isCompareBasis(undefined)).toBe(false);
  });
});

// P3-M4 D8: 추세 차트 지표 (metric) URL 상태
describe('metric (추세 차트 지표)', () => {
  it('기본값은 revenue 이고 DEFAULT_COMPARE_QUERY 에 들어 있다', () => {
    expect(DEFAULT_COMPARE_METRIC).toBe('revenue');
    expect(DEFAULT_COMPARE_QUERY.metric).toBe('revenue');
    expect(parseCompareQuery(sp('')).query.metric).toBe('revenue');
  });

  it('선택 가능한 지표는 정확히 18개: 금액 12 + 비율 6, 증감률·전환은 없다', () => {
    expect(COMPARE_CHART_METRICS).toHaveLength(18);
    expect(new Set(COMPARE_CHART_METRICS).size).toBe(18);
    const byKey = new Map(COMPARE_ROWS.map((r) => [r.key, r.kind] as const));
    const kinds = COMPARE_CHART_METRICS.map((k) => byKey.get(k));
    expect(kinds.filter((k) => k === 'amount')).toHaveLength(12);
    expect(kinds.filter((k) => k === 'ratio')).toHaveLength(6);
    expect(kinds.every((k) => k === 'amount' || k === 'ratio')).toBe(true);
  });

  it('차트 지표는 모두 표의 행 키이고 순서는 표의 행 순서와 같다', () => {
    const rowKeys: string[] = COMPARE_ROWS.map((r) => r.key);
    for (const m of COMPARE_CHART_METRICS) expect(rowKeys).toContain(m);
    const positions = COMPARE_CHART_METRICS.map((m) => rowKeys.indexOf(m));
    expect(positions).toEqual([...positions].sort((x, y) => x - y));
  });

  it.each(COMPARE_CHART_METRICS)('metric=%s 를 읽는다', (m) => {
    const r = parseCompareQuery(sp(`a=00126380&metric=${m}`));
    expect(r.query.metric).toBe(m);
    expect(r.problems).toEqual([]);
  });

  it.each([['kor'], ['REVENUE'], [''], ['revenue_yoy'], ['operating_income_yoy'], ['%20'], ['1']])(
    '알 수 없는 metric=%s 는 조용히 기본값(revenue)이고 문제가 없다 (ADR-096)',
    (v) => {
      const r = parseCompareQuery(sp(`metric=${v}`));
      expect(r.query.metric).toBe('revenue');
      expect(r.problems).toEqual([]);
    },
  );

  it('Next searchParams 객체 형태(문자열 배열)도 첫 값만 읽는다', () => {
    expect(parseCompareQuery({ metric: ['roe', 'revenue'] }).query.metric).toBe('roe');
  });

  it('직렬화: 순서는 a, b, unit, basis, metric 이고 기본값 metric 은 생략한다', () => {
    expect(
      serializeCompareQuery({
        metric: 'debt_ratio',
        basis: 'ofs',
        unit: 'mil',
        b: '00000002',
        a: '00000001',
      }),
    ).toBe('a=00000001&b=00000002&unit=mil&basis=ofs&metric=debt_ratio');
    expect(serializeCompareQuery({ a: '00000001', metric: 'revenue' })).toBe('a=00000001');
    expect(serializeCompareQuery({ metric: 'roe' })).toBe('metric=roe');
  });

  it('잘못된 metric 은 직렬화하지 않는다', () => {
    expect(serializeCompareQuery({ a: '00000001', metric: 'xx' as never })).toBe('a=00000001');
    expect(serializeCompareQuery({ metric: 'revenue_yoy' as never })).toBe('');
  });

  it('compareHref 는 metric 을 유지한다', () => {
    expect(compareHref({ a: '00000001', b: '00000002', metric: 'net_margin' })).toBe(
      '/compare?a=00000001&b=00000002&metric=net_margin',
    );
  });

  it('isCompareChartMetric: 18개만 true', () => {
    for (const m of COMPARE_CHART_METRICS) expect(isCompareChartMetric(m)).toBe(true);
    expect(isCompareChartMetric('revenue_yoy')).toBe(false);
    expect(isCompareChartMetric('Revenue')).toBe(false);
    expect(isCompareChartMetric(null)).toBe(false);
    expect(isCompareChartMetric(1)).toBe(false);
  });
});

describe('compareExportHref (CSV 링크)', () => {
  it('경로는 /api/compare/export 이고 a, b, basis 만 담는다', () => {
    expect(COMPARE_EXPORT_PATH).toBe('/api/compare/export');
    expect(compareExportHref({ a: '00126380', b: '00164779', basis: 'cfs' })).toBe(
      '/api/compare/export?a=00126380&b=00164779&basis=cfs',
    );
  });

  it('unit 과 metric 은 넘기지 않고, 기본 basis(auto)는 생략한다', () => {
    expect(
      compareExportHref({
        a: '00126380',
        b: '00164779',
        unit: 'won',
        basis: 'auto',
        metric: 'roe',
      }),
    ).toBe('/api/compare/export?a=00126380&b=00164779');
  });

  it('회사 하나만 있어도, 아무것도 없어도 경로를 돌려준다', () => {
    expect(compareExportHref({ a: '00126380' })).toBe('/api/compare/export?a=00126380');
    expect(compareExportHref({})).toBe('/api/compare/export');
  });
});

describe('compareSelectionTarget / compareSelectionHref (#108 회사 선택기 대상)', () => {
  const A = '00126380';
  const B = '00164779';

  it('/compare 대상은 단위·기준·지표를 정규형으로 보존하고 a/b 는 넣지 않는다', () => {
    expect(compareSelectionTarget({ unit: 'eok', basis: 'auto', metric: 'revenue' })).toEqual({
      path: '/compare',
      preserved: '',
    });
    expect(compareSelectionTarget({ unit: 'mil', basis: 'cfs', metric: 'debt_ratio' })).toEqual({
      path: '/compare',
      preserved: 'unit=mil&basis=cfs&metric=debt_ratio',
    });
  });

  it('보존할 쿼리가 없고 a/b 도 없으면 경로만 돌려준다', () => {
    expect(compareSelectionHref({ path: '/compare', preserved: '' }, { a: null, b: null })).toBe(
      '/compare',
    );
    expect(
      compareSelectionHref({ path: '/compare/statements', preserved: '' }, { a: null, b: null }),
    ).toBe('/compare/statements');
  });

  it('a/b 가 먼저 오고 보존 쿼리가 뒤따른다 (한쪽만 있어도 동작)', () => {
    const t = { path: '/compare', preserved: 'unit=mil' } as const;
    expect(compareSelectionHref(t, { a: A, b: null })).toBe(`/compare?a=${A}&unit=mil`);
    expect(compareSelectionHref(t, { a: null, b: B })).toBe(`/compare?b=${B}&unit=mil`);
    expect(compareSelectionHref(t, { a: A, b: B })).toBe(`/compare?a=${A}&b=${B}&unit=mil`);
    expect(compareSelectionHref(t, { a: null, b: null })).toBe('/compare?unit=mil');
  });

  it('선택기 URL 은 /compare 에서 compareHref 와 모든 조합에서 같다 (a/b/unit/basis/metric)', () => {
    const codes = [null, A, B];
    for (const unit of ['eok', 'mil', 'won'] as const) {
      for (const basis of ['auto', 'cfs', 'ofs'] as const) {
        for (const metric of COMPARE_CHART_METRICS) {
          const target = compareSelectionTarget({ unit, basis, metric });
          for (const a of codes) {
            for (const b of codes) {
              expect(compareSelectionHref(target, { a, b })).toBe(
                compareHref({ a, b, unit, basis, metric }),
              );
            }
          }
        }
      }
    }
  });

  it('같은 회사 b 와 형식 오류 코드는 직렬화 규칙대로 생략되어 compareHref 와 같다', () => {
    const target = compareSelectionTarget({ unit: 'won', basis: 'ofs', metric: 'revenue' });
    expect(compareSelectionHref(target, { a: A, b: A })).toBe(
      compareHref({ a: A, b: A, unit: 'won', basis: 'ofs' }),
    );
    expect(compareSelectionHref(target, { a: A, b: A })).toBe(`/compare?a=${A}&unit=won&basis=ofs`);
    expect(compareSelectionHref(target, { a: 'abc', b: B })).toBe(
      `/compare?b=${B}&unit=won&basis=ofs`,
    );
  });

  it('결과를 다시 파싱하면 선택한 상태가 복원된다 (왕복)', () => {
    const target = compareSelectionTarget({ unit: 'mil', basis: 'cfs', metric: 'roe' });
    const href = compareSelectionHref(target, { a: A, b: B });
    const r = parseCompareQuery(new URLSearchParams(href.split('?')[1]));
    expect(r.query).toEqual({ a: A, b: B, unit: 'mil', basis: 'cfs', metric: 'roe' });
    expect(r.problems).toEqual([]);
  });
});

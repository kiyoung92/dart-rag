// P3-M3 (ADR-096 방식): 전체 재무제표 URL 쿼리 파싱/직렬화 — 던지지 않고, 잘못된 year/sj 는 조용히 기본값, a/b 문제는 problems 로
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FULL_SJ,
  FULL_STATEMENTS_PATH,
  fullStatementsHref,
  isFullYear,
  parseFullStatementQuery,
  serializeFullStatementQuery,
} from '@/lib/full-statement-query';

const sp = (s: string) => new URLSearchParams(s);

describe('parseFullStatementQuery', () => {
  it('빈 입력은 기본값이고 문제가 없다 (null/undefined/객체 포함)', () => {
    for (const input of [sp(''), null, undefined, {}]) {
      expect(parseFullStatementQuery(input)).toEqual({
        // P3-M4: CompareQueryShape 를 상속하므로 metric 기본값이 함께 들어 있다 (직렬화는 무시한다)
        query: {
          a: null,
          b: null,
          unit: 'eok',
          basis: 'auto',
          metric: 'revenue',
          year: null,
          sj: 'bs',
        },
        problems: [],
      });
    }
  });

  it('a, b, year, sj, unit, basis 를 모두 읽는다', () => {
    const r = parseFullStatementQuery(
      sp('a=00126380&b=00164779&year=2024&sj=pl&unit=won&basis=ofs'),
    );
    expect(r.query).toEqual({
      a: '00126380',
      b: '00164779',
      year: 2024,
      sj: 'pl',
      unit: 'won',
      basis: 'ofs',
      metric: 'revenue',
    });
    expect(r.problems).toEqual([]);
  });

  it('Next searchParams 객체 형태(문자열 배열)도 첫 값만 읽는다', () => {
    const r = parseFullStatementQuery({ year: ['2023', '2024'], sj: ['cf', 'bs'] });
    expect(r.query).toMatchObject({ year: 2023, sj: 'cf' });
  });

  it('a/b 문제는 /compare 와 같다: 형식 오류는 null + invalid_format, 같은 회사는 same_company', () => {
    const bad = parseFullStatementQuery(sp('a=abc'));
    expect(bad.query.a).toBeNull();
    expect(bad.problems).toEqual([{ code: 'invalid_format', field: 'a', raw: 'abc' }]);
    const same = parseFullStatementQuery(sp('a=00126380&b=00126380'));
    expect(same.problems.map((p) => p.code)).toContain('same_company');
  });

  it.each([
    ['year=abc'],
    ['year='],
    ['year=202'], // 3자리
    ['year=20255'], // 5자리
    ['year=1999'], // 범위 아래
    ['year=2101'], // 범위 위
    ['year=2024.5'],
    ['year=-2024'],
    ['year=%202024x'],
    ['year=０２０２４'], // 전각
    ['year=0000'],
  ])('잘못된 %s 는 조용히 null (기본 연도)이고 문제로 보고하지 않는다', (qs) => {
    const r = parseFullStatementQuery(sp(qs));
    expect(r.query.year).toBeNull();
    expect(r.problems).toEqual([]);
  });

  it('year 경계 2000 과 2100 은 받아들인다 (DB CHECK 와 같은 범위)', () => {
    expect(parseFullStatementQuery(sp('year=2000')).query.year).toBe(2000);
    expect(parseFullStatementQuery(sp('year=2100')).query.year).toBe(2100);
  });

  it('앞뒤 공백이 있는 year 는 trim 해서 읽는다', () => {
    expect(parseFullStatementQuery(sp('year=%202024%20')).query.year).toBe(2024);
  });

  it.each([['sj=xx'], ['sj=BS'], ['sj=sce'], ['sj='], ['sj=bs,pl'], ['sj=%20']])(
    '알 수 없는 %s 는 조용히 기본값 bs 다 (SCE 탭은 없다)',
    (qs) => {
      const r = parseFullStatementQuery(sp(qs));
      expect(r.query.sj).toBe(DEFAULT_FULL_SJ);
      expect(r.problems).toEqual([]);
    },
  );

  it('던지지 않는다: 이상한 입력 모음', () => {
    const inputs = [
      sp('a=%00&b=%FF&year=%E0%A4%A&sj=%00'),
      { a: undefined, year: [], sj: [''] },
      { year: ['\n'], sj: ['pl\n'] },
    ];
    for (const input of inputs) {
      expect(() => parseFullStatementQuery(input as never)).not.toThrow();
    }
  });
});

describe('serializeFullStatementQuery / fullStatementsHref', () => {
  it('순서는 a, b, year, sj, unit, basis 이고 기본값·null 은 생략한다', () => {
    expect(
      serializeFullStatementQuery({
        a: '00126380',
        b: '00164779',
        year: 2024,
        sj: 'pl',
        unit: 'won',
        basis: 'cfs',
      }),
    ).toBe('a=00126380&b=00164779&year=2024&sj=pl&unit=won&basis=cfs');
    expect(
      serializeFullStatementQuery({
        a: '00126380',
        year: null,
        sj: 'bs',
        unit: 'eok',
        basis: 'auto',
      }),
    ).toBe('a=00126380');
    expect(serializeFullStatementQuery({})).toBe('');
  });

  it('잘못된 값은 직렬화하지 않고, b 가 a 와 같으면 b 를 생략한다', () => {
    expect(
      serializeFullStatementQuery({
        a: 'abc',
        b: '00126380',
        year: 1999,
        sj: 'xx' as never,
        unit: 'zz' as never,
      }),
    ).toBe('b=00126380');
    expect(serializeFullStatementQuery({ a: '00126380', b: '00126380' })).toBe('a=00126380');
  });

  it('fullStatementsHref 는 경로 + 쿼리, 쿼리가 없으면 경로만이다', () => {
    expect(FULL_STATEMENTS_PATH).toBe('/compare/statements');
    expect(fullStatementsHref({})).toBe('/compare/statements');
    expect(fullStatementsHref({ a: '00126380', b: '00164779', sj: 'cf' })).toBe(
      '/compare/statements?a=00126380&b=00164779&sj=cf',
    );
  });

  it('파싱 → 직렬화 왕복이 정규형으로 돌아온다', () => {
    const qs = 'a=00126380&b=00164779&year=2023&sj=pl&unit=mil&basis=ofs';
    expect(serializeFullStatementQuery(parseFullStatementQuery(sp(qs)).query)).toBe(qs);
  });

  it('metric 은 파싱되지만(상속) 직렬화하지 않는다: 전체 재무제표로 갈 때 사라진다 (P3-M4 ADR)', () => {
    const r = parseFullStatementQuery(sp('a=00126380&metric=roe&sj=pl'));
    expect(r.query.metric).toBe('roe');
    expect(serializeFullStatementQuery(r.query)).toBe('a=00126380&sj=pl');
    expect(fullStatementsHref({ ...r.query })).toBe('/compare/statements?a=00126380&sj=pl');
  });

  it('알 수 없는 metric 은 조용히 기본값이다 (상속)', () => {
    const r = parseFullStatementQuery(sp('metric=nope'));
    expect(r.query.metric).toBe('revenue');
    expect(r.problems).toEqual([]);
  });

  it('직렬화 결과에 사용자 입력이 그대로 새지 않는다 (잘못된 입력은 사라진다)', () => {
    const r = parseFullStatementQuery(sp('a=<script>&year=<x>&sj=<y>'));
    expect(serializeFullStatementQuery(r.query)).toBe('');
  });
});

describe('isFullYear', () => {
  it('정수이고 2000~2100 이면 true', () => {
    expect(isFullYear(2025)).toBe(true);
    expect(isFullYear(2000)).toBe(true);
    expect(isFullYear(2100)).toBe(true);
    for (const v of [1999, 2101, 2025.5, NaN, Infinity, '2025', null, undefined]) {
      expect(isFullYear(v)).toBe(false);
    }
  });
});

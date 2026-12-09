// AC25 (단위): 피드 URL 쿼리 파싱/직렬화 — 필터는 URL 에 보존된다
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FEED_QUERY,
  FEED_MAX_COMPANIES,
  FEED_MAX_PAGE,
  feedHref,
  isValidDateParam,
  parseFeedQuery,
  serializeFeedQuery,
  type FeedQueryShape,
} from '@/lib/feed-query';

const sp = (s: string) => new URLSearchParams(s);

describe('parseFeedQuery', () => {
  it('빈 입력은 기본값', () => {
    expect(parseFeedQuery(sp(''))).toEqual(DEFAULT_FEED_QUERY);
    expect(parseFeedQuery(null)).toEqual(DEFAULT_FEED_QUERY);
    expect(parseFeedQuery(undefined)).toEqual(DEFAULT_FEED_QUERY);
    expect(parseFeedQuery({})).toEqual(DEFAULT_FEED_QUERY);
  });

  it('모든 필터를 읽는다', () => {
    const q = parseFeedQuery(
      sp(
        'company=00000002&company=00000001&category=merger&category=split&amend=1&from=2026-02-01&to=2026-03-01&alertOnly=1&former=1&page=3',
      ),
    );
    expect(q).toEqual({
      companies: ['00000001', '00000002'],
      categories: ['merger', 'split'],
      amend: true,
      from: '2026-02-01',
      to: '2026-03-01',
      alertOnly: true,
      former: true,
      page: 3,
    });
  });

  it('Next.js searchParams 객체(문자열/배열)도 읽는다', () => {
    const q = parseFeedQuery({
      company: ['00000001', '00000002'],
      category: 'merger',
      page: '2',
    });
    expect(q.companies).toEqual(['00000001', '00000002']);
    expect(q.categories).toEqual(['merger']);
    expect(q.page).toBe(2);
  });

  it('잘못된 값은 버리고 예외를 던지지 않는다', () => {
    const q = parseFeedQuery(
      sp(
        'company=abc&company=123&company=00000001&category=bogus&category=merger&from=2026-02-30&to=nope&page=abc&amend=0&alertOnly=yes',
      ),
    );
    expect(q.companies).toEqual(['00000001']);
    expect(q.categories).toEqual(['merger']);
    expect(q.from).toBeNull();
    expect(q.to).toBeNull();
    expect(q.page).toBe(1);
    expect(q.amend).toBe(false);
    expect(q.alertOnly).toBe(false);
  });

  it('예전 role 파라미터는 값과 상관없이 무시한다 (WL10: 역할 필터 제거, former=1 은 별도 스위치)', () => {
    for (const v of ['peer', 'our', 'former', 'admin', '']) {
      const q = parseFeedQuery(sp(`role=${v}`));
      expect(q).toEqual(DEFAULT_FEED_QUERY);
      expect('role' in q).toBe(false);
    }
    // 다른 필터와 함께 와도 나머지 필터만 남는다
    expect(parseFeedQuery(sp('role=peer&category=merger&former=1'))).toEqual({
      ...DEFAULT_FEED_QUERY,
      categories: ['merger'],
      former: true,
    });
    expect(parseFeedQuery({ role: 'our' })).toEqual(DEFAULT_FEED_QUERY);
  });

  it('쉼표 구분 값도 펼치고 중복을 제거한다', () => {
    const q = parseFeedQuery(sp('company=00000002,00000001,00000001&category=split,merger,split'));
    expect(q.companies).toEqual(['00000001', '00000002']);
    expect(q.categories).toEqual(['merger', 'split']);
  });

  it('from 이 to 보다 늦으면 서로 바꾼다', () => {
    const q = parseFeedQuery(sp('from=2026-03-10&to=2026-03-01'));
    expect([q.from, q.to]).toEqual(['2026-03-01', '2026-03-10']);
  });

  it('page 는 1 이상, 상한 이하로 보정한다', () => {
    expect(parseFeedQuery(sp('page=0')).page).toBe(1);
    expect(parseFeedQuery(sp('page=-4')).page).toBe(1);
    expect(parseFeedQuery(sp('page=1.5')).page).toBe(1);
    expect(parseFeedQuery(sp('page=999999')).page).toBe(FEED_MAX_PAGE);
    expect(parseFeedQuery(sp('page=12345678')).page).toBe(1);
  });

  it('회사 필터는 최대 개수로 자른다', () => {
    const many = Array.from({ length: 50 }, (_, i) => `company=${String(i).padStart(8, '0')}`);
    expect(parseFeedQuery(sp(many.join('&'))).companies).toHaveLength(FEED_MAX_COMPANIES);
  });

  it('amend/alertOnly/former 는 1 또는 true 만 켠다', () => {
    expect(parseFeedQuery(sp('amend=true&alertOnly=1&former=1')).amend).toBe(true);
    expect(parseFeedQuery(sp('amend=TRUE')).amend).toBe(false);
  });
});

describe('isValidDateParam', () => {
  it('실재하는 날짜만 허용', () => {
    expect(isValidDateParam('2026-02-28')).toBe(true);
    expect(isValidDateParam('2028-02-29')).toBe(true);
    expect(isValidDateParam('2026-02-29')).toBe(false);
    expect(isValidDateParam('2026-13-01')).toBe(false);
    expect(isValidDateParam('2026-2-1')).toBe(false);
    expect(isValidDateParam('20260201')).toBe(false);
  });
});

describe('serializeFeedQuery / feedHref', () => {
  it('기본값은 생략하고 순서는 고정한다', () => {
    expect(serializeFeedQuery(DEFAULT_FEED_QUERY)).toBe('');
    expect(
      serializeFeedQuery({
        companies: ['00000002', '00000001'],
        categories: ['split', 'merger'],
        amend: true,
        from: '2026-02-01',
        to: '2026-03-01',
        alertOnly: true,
        former: true,
        page: 2,
      }),
    ).toBe(
      'company=00000001&company=00000002&category=merger&category=split&amend=1&from=2026-02-01&to=2026-03-01&alertOnly=1&former=1&page=2',
    );
  });

  it('page 1 은 생략하고 잘못된 값은 직렬화하지 않는다', () => {
    expect(serializeFeedQuery({ page: 1 })).toBe('');
    expect(
      serializeFeedQuery({
        companies: ['bad'],
        from: '2026-02-30',
        categories: ['bogus' as never],
      }),
    ).toBe('');
  });

  it('role 이 섞여 들어와도 직렬화하지 않는다 (WL10)', () => {
    expect(
      serializeFeedQuery({ role: 'peer', page: 2 } as unknown as Partial<FeedQueryShape>),
    ).toBe('page=2');
    expect(feedHref({ role: 'our' } as unknown as Partial<FeedQueryShape>)).toBe('/feed');
  });

  it('feedHref: 쿼리가 없으면 경로만, 있으면 ? 로 붙인다', () => {
    expect(feedHref({})).toBe('/feed');
    expect(feedHref({ former: true, page: 2 })).toBe('/feed?former=1&page=2');
    expect(feedHref({ amend: true }, '/alerts')).toBe('/alerts?amend=1');
  });

  it('왕복: parse(serialize(q)) == q (정규화된 입력)', () => {
    const cases: FeedQueryShape[] = [
      DEFAULT_FEED_QUERY,
      { ...DEFAULT_FEED_QUERY, former: true },
      { ...DEFAULT_FEED_QUERY, companies: ['00000001', '00000009'], categories: ['merger'] },
      { ...DEFAULT_FEED_QUERY, amend: true, alertOnly: true, former: true, page: 7 },
      { ...DEFAULT_FEED_QUERY, from: '2026-01-01', to: '2026-12-31' },
    ];
    for (const q of cases) {
      expect(parseFeedQuery(sp(serializeFeedQuery(q)))).toEqual(q);
    }
  });

  it('왕복: serialize(parse(s)) 는 비정규 입력을 정규형으로 만들고 재파싱해도 변하지 않는다', () => {
    const s =
      'category=merger&company=00000002&company=00000001&page=2&role=peer&amend=true&from=2026-02-30';
    const canonical = serializeFeedQuery(parseFeedQuery(sp(s)));
    // 예전 role 파라미터는 정규형에서 사라진다 (피드 페이지가 정규 URL 로 리디렉션)
    expect(canonical).toBe('company=00000001&company=00000002&category=merger&amend=1&page=2');
    expect(serializeFeedQuery(parseFeedQuery(sp(canonical)))).toBe(canonical);
  });
});

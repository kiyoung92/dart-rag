// P2-M4 (PD-36): Q&A 이력 URL 쿼리 파싱/직렬화 — 잘못된 값은 정규 URL 로 정리된다
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_QA_QUERY,
  QA_MAX_PAGE,
  parseQaQuery,
  qaHref,
  serializeQaQuery,
} from '@/lib/qa-query';

const sp = (s: string) => new URLSearchParams(s);

describe('parseQaQuery', () => {
  it('빈 입력은 기본값 (page 1)', () => {
    expect(parseQaQuery(sp(''))).toEqual(DEFAULT_QA_QUERY);
    expect(parseQaQuery(null)).toEqual(DEFAULT_QA_QUERY);
    expect(parseQaQuery(undefined)).toEqual(DEFAULT_QA_QUERY);
    expect(parseQaQuery({})).toEqual(DEFAULT_QA_QUERY);
  });

  it('page 를 읽는다', () => {
    expect(parseQaQuery(sp('page=3'))).toEqual({ page: 3 });
    expect(parseQaQuery({ page: '7' })).toEqual({ page: 7 });
  });

  it('잘못된 값은 버리고 기본값을 쓴다 (오류를 던지지 않음)', () => {
    for (const s of [
      'page=0',
      'page=-1',
      'page=abc',
      'page=1.5',
      'page=',
      'page=1234567',
      'page=%20',
      'page=1e3',
      'page=0x10',
      'page=%EF%BC%92', // 전각 숫자
    ]) {
      expect(parseQaQuery(sp(s)), s).toEqual(DEFAULT_QA_QUERY);
    }
  });

  it('page 는 상한(QA_MAX_PAGE)으로 자른다', () => {
    expect(QA_MAX_PAGE).toBe(10_000);
    expect(parseQaQuery(sp(`page=${QA_MAX_PAGE}`)).page).toBe(QA_MAX_PAGE);
    expect(parseQaQuery(sp('page=999999')).page).toBe(QA_MAX_PAGE);
    expect(parseQaQuery(sp(`page=${QA_MAX_PAGE + 1}`)).page).toBe(QA_MAX_PAGE);
  });

  it('알 수 없는 파라미터는 무시한다', () => {
    expect(parseQaQuery(sp('foo=1&unread=1&status=ready'))).toEqual(DEFAULT_QA_QUERY);
    expect(parseQaQuery(sp('foo=1&page=2'))).toEqual({ page: 2 });
  });

  it('여러 값은 첫 값을, 객체 입력(searchParams)도 같은 규칙으로 읽는다', () => {
    expect(parseQaQuery(sp('page=2&page=5'))).toEqual({ page: 2 });
    expect(parseQaQuery({ page: ['4', '9'] })).toEqual({ page: 4 });
    expect(parseQaQuery({ page: undefined })).toEqual(DEFAULT_QA_QUERY);
    expect(parseQaQuery({ page: [] })).toEqual(DEFAULT_QA_QUERY);
  });

  it('값 앞뒤 공백은 다듬는다', () => {
    expect(parseQaQuery({ page: ' 2 ' })).toEqual({ page: 2 });
  });

  it('DEFAULT_QA_QUERY 는 변경할 수 없다', () => {
    expect(Object.isFrozen(DEFAULT_QA_QUERY)).toBe(true);
  });
});

describe('serializeQaQuery / qaHref (정규 URL)', () => {
  it('기본값(1페이지)은 생략한다', () => {
    expect(serializeQaQuery({})).toBe('');
    expect(serializeQaQuery({ page: 1 })).toBe('');
    expect(serializeQaQuery({ page: 2 })).toBe('page=2');
  });

  it('유효하지 않은 page(0, 음수, 소수)는 직렬화하지 않고, 상한을 넘으면 상한으로 자른다', () => {
    expect(serializeQaQuery({ page: 0 })).toBe('');
    expect(serializeQaQuery({ page: -3 })).toBe('');
    expect(serializeQaQuery({ page: 2.5 })).toBe('');
    expect(serializeQaQuery({ page: Number.NaN })).toBe('');
    expect(serializeQaQuery({ page: QA_MAX_PAGE + 5 })).toBe(`page=${QA_MAX_PAGE}`);
  });

  it('qaHref: 1페이지는 "/qa", 그 밖에는 "/qa?page=N"', () => {
    expect(qaHref({})).toBe('/qa');
    expect(qaHref({ page: 1 })).toBe('/qa');
    expect(qaHref({ page: 3 })).toBe('/qa?page=3');
  });

  it('왕복: parse(serialize(q)) 는 같은 값이고 직렬화는 멱등이다', () => {
    for (const page of [1, 2, 9, 10, 9999, QA_MAX_PAGE]) {
      const qs = serializeQaQuery({ page });
      const q = parseQaQuery(sp(qs));
      expect(q.page).toBe(page);
      expect(serializeQaQuery(q)).toBe(qs);
    }
  });

  it('정규 URL 판정: 정규가 아닌 쿼리는 직렬화 결과와 달라 이동 대상이 된다', () => {
    // src/app/qa/page.tsx 는 rawQuery !== serializeQaQuery(parse(raw)) 이면 redirect 한다
    const canonical = (raw: string) => serializeQaQuery(parseQaQuery(sp(raw))) === raw;
    expect(canonical('')).toBe(true);
    expect(canonical('page=2')).toBe(true);
    expect(canonical('page=abc')).toBe(false);
    expect(canonical('page=1')).toBe(false);
    expect(canonical('page=2&foo=1')).toBe(false);
    expect(canonical('page=0002')).toBe(false);
  });
});

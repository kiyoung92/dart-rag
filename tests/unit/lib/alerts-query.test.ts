// M4-11 (AC26): 알림함 URL 쿼리 파싱/직렬화 — 방문자는 unread 필터가 꺼지고 정규 URL 로 이동한다
import { describe, expect, it } from 'vitest';
import {
  ALERTS_MAX_PAGE,
  DEFAULT_ALERTS_QUERY,
  alertsHref,
  parseAlertsQuery,
  serializeAlertsQuery,
} from '@/lib/alerts-query';

const sp = (s: string) => new URLSearchParams(s);

describe('parseAlertsQuery', () => {
  it('빈 입력은 기본값 (page 1, 전체)', () => {
    expect(parseAlertsQuery(sp(''))).toEqual(DEFAULT_ALERTS_QUERY);
    expect(parseAlertsQuery(null)).toEqual(DEFAULT_ALERTS_QUERY);
    expect(parseAlertsQuery(undefined)).toEqual(DEFAULT_ALERTS_QUERY);
    expect(parseAlertsQuery({})).toEqual(DEFAULT_ALERTS_QUERY);
  });

  it('unread=1 / true 와 page 를 읽는다', () => {
    expect(parseAlertsQuery(sp('unread=1&page=3'))).toEqual({ page: 3, unreadOnly: true });
    expect(parseAlertsQuery(sp('unread=true'))).toEqual({ page: 1, unreadOnly: true });
  });

  it('방문자(allowUnread=false)에게는 unread 필터를 항상 끈다', () => {
    expect(parseAlertsQuery(sp('unread=1&page=2'), { allowUnread: false })).toEqual({
      page: 2,
      unreadOnly: false,
    });
    expect(parseAlertsQuery(sp('unread=true'), { allowUnread: false }).unreadOnly).toBe(false);
  });

  it('allowUnread 를 생략하면 허용 (관리자 기본)', () => {
    expect(parseAlertsQuery(sp('unread=1')).unreadOnly).toBe(true);
  });

  it('잘못된 값은 버리고 기본값을 쓴다 (오류를 던지지 않음)', () => {
    for (const s of [
      'page=0',
      'page=-1',
      'page=abc',
      'page=1.5',
      'page=',
      'page=1234567',
      'unread=0',
      'unread=yes',
      'unread=',
    ]) {
      const q = parseAlertsQuery(sp(s));
      expect(q, s).toEqual(DEFAULT_ALERTS_QUERY);
    }
  });

  it('page 는 상한(ALERTS_MAX_PAGE)으로 자른다', () => {
    expect(parseAlertsQuery(sp(`page=${ALERTS_MAX_PAGE}`)).page).toBe(ALERTS_MAX_PAGE);
    expect(parseAlertsQuery(sp('page=999999')).page).toBe(ALERTS_MAX_PAGE);
  });

  it('알 수 없는 파라미터는 무시한다', () => {
    expect(parseAlertsQuery(sp('foo=1&former=1&unread=1'))).toEqual({ page: 1, unreadOnly: true });
  });

  it('여러 값은 첫 값을, 객체 입력(searchParams)도 같은 규칙으로 읽는다', () => {
    expect(parseAlertsQuery(sp('page=2&page=5'))).toEqual({ page: 2, unreadOnly: false });
    expect(parseAlertsQuery({ page: ['4', '9'], unread: '1' })).toEqual({
      page: 4,
      unreadOnly: true,
    });
    expect(parseAlertsQuery({ page: undefined, unread: undefined })).toEqual(DEFAULT_ALERTS_QUERY);
  });

  it('값 앞뒤 공백은 다듬는다', () => {
    expect(parseAlertsQuery({ page: ' 2 ', unread: ' 1 ' })).toEqual({ page: 2, unreadOnly: true });
  });
});

describe('serializeAlertsQuery / alertsHref (정규 URL)', () => {
  it('기본값은 생략하고 순서는 unread, page 로 고정한다', () => {
    expect(serializeAlertsQuery({})).toBe('');
    expect(serializeAlertsQuery({ page: 1, unreadOnly: false })).toBe('');
    expect(serializeAlertsQuery({ page: 2 })).toBe('page=2');
    expect(serializeAlertsQuery({ unreadOnly: true })).toBe('unread=1');
    expect(serializeAlertsQuery({ page: 2, unreadOnly: true })).toBe('unread=1&page=2');
  });

  it('유효하지 않은 page(0, 음수, 소수)는 직렬화하지 않고, 상한을 넘으면 상한으로 자른다', () => {
    expect(serializeAlertsQuery({ page: 0 })).toBe('');
    expect(serializeAlertsQuery({ page: -3 })).toBe('');
    expect(serializeAlertsQuery({ page: 2.5 })).toBe('');
    expect(serializeAlertsQuery({ page: ALERTS_MAX_PAGE + 5 })).toBe(`page=${ALERTS_MAX_PAGE}`);
  });

  it('alertsHref: 쿼리가 없으면 "/", 있으면 "/?…", basePath 지정 가능', () => {
    expect(alertsHref({})).toBe('/');
    expect(alertsHref({ unreadOnly: true })).toBe('/?unread=1');
    expect(alertsHref({ unreadOnly: true, page: 3 })).toBe('/?unread=1&page=3');
    expect(alertsHref({ page: 2 }, '/inbox')).toBe('/inbox?page=2');
  });

  it('파싱 → 직렬화 왕복이 안정적이다 (정규화: 순서·기본값·true → 1)', () => {
    const q = parseAlertsQuery(sp('page=2&unread=true&junk=1'));
    expect(serializeAlertsQuery(q)).toBe('unread=1&page=2');
    expect(parseAlertsQuery(sp(serializeAlertsQuery(q)))).toEqual(q);
  });

  it('방문자가 unread=1 로 들어오면 파싱 결과의 직렬화가 정규 URL("/")이 된다 (서버가 이동시키는 대상)', () => {
    const q = parseAlertsQuery(sp('unread=1'), { allowUnread: false });
    expect(alertsHref(q)).toBe('/');
  });
});

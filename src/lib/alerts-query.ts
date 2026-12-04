// 알림함 URL 쿼리 파싱/직렬화 (브라우저·서버 공용, isomorphic). feed-query.ts 와 같은 방식이다.
//
// URL 파라미터
//   unread=1  "안 읽음만" 필터 (관리자 전용. 방문자에게는 버리고 정규 URL 로 이동한다)
//   page      1부터
//
// 파싱은 관대하다: 형식이 틀린 값·알 수 없는 파라미터는 버리고 기본값을 쓴다 (오류를 던지지 않음).
// 서버 모듈을 import 하지 않는다.

import type { SearchParamsInput } from './feed-query';

/** src/server/contracts.ts 의 AlertsQuery 와 같은 형태 (lib 는 server 를 import 하지 않으므로 구조적으로 정의) */
export interface AlertsQueryShape {
  page: number;
  unreadOnly: boolean;
}

/** 페이지 번호 상한 (과도한 OFFSET 방지) */
export const ALERTS_MAX_PAGE = 10_000;

export const DEFAULT_ALERTS_QUERY: Readonly<AlertsQueryShape> = Object.freeze({
  page: 1,
  unreadOnly: false,
});

function getFirst(input: SearchParamsInput, key: string): string | null {
  if (!input) return null;
  if (input instanceof URLSearchParams) {
    const v = input.get(key);
    return v === null ? null : v.trim();
  }
  const v = input[key];
  if (v === undefined) return null;
  const first = Array.isArray(v) ? v[0] : v;
  return first === undefined ? null : first.trim();
}

const isOn = (v: string | null) => v === '1' || v === 'true';

/**
 * URL 쿼리 → AlertsQuery. 잘못된 값은 무시한다.
 * allowUnread=false(방문자)이면 unread 필터를 항상 끈다.
 */
export function parseAlertsQuery(
  input: SearchParamsInput,
  options: { allowUnread?: boolean } = {},
): AlertsQueryShape {
  const allowUnread = options.allowUnread ?? true;
  const pageRaw = getFirst(input, 'page');
  let page = 1;
  if (pageRaw !== null && /^\d{1,6}$/.test(pageRaw)) {
    page = Math.min(Math.max(1, Number(pageRaw)), ALERTS_MAX_PAGE);
  }
  return {
    page,
    unreadOnly: allowUnread && isOn(getFirst(input, 'unread')),
  };
}

/**
 * AlertsQuery → URL 쿼리 문자열 ('?' 제외). 기본값은 생략하고 순서는 고정한다.
 * 예: serializeAlertsQuery({ unreadOnly: true, page: 2 }) → 'unread=1&page=2'
 */
export function serializeAlertsQuery(q: Partial<AlertsQueryShape>): string {
  const params = new URLSearchParams();
  if (q.unreadOnly) params.set('unread', '1');
  if (q.page !== undefined && Number.isInteger(q.page) && q.page > 1) {
    params.set('page', String(Math.min(q.page, ALERTS_MAX_PAGE)));
  }
  return params.toString();
}

/** 알림함 경로 + 쿼리 (예: '/?unread=1'). 쿼리가 없으면 '/' */
export function alertsHref(q: Partial<AlertsQueryShape>, basePath = '/'): string {
  const qs = serializeAlertsQuery(q);
  return qs ? `${basePath}?${qs}` : basePath;
}

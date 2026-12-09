// 피드 URL 쿼리 파싱/직렬화 (브라우저·서버 공용, isomorphic). 필터는 URL 에 보존된다 (AC25).
//
// URL 파라미터
//   company   반복 가능, 8자리 corp_code
//   role      'our' | 'peer'
//   category  반복 가능, src/lib/categories.ts 의 키
//   amend=1   정정 공시만
//   from, to  KST 'YYYY-MM-DD' (rcept_dt 기준, 양 끝 포함)
//   alertOnly=1  알림이 생성된 공시만
//   former=1  이전 구성원(종료된 경쟁사·우리 회사)의 공시 포함
//   page      1부터
//
// 파싱은 관대하다: 형식이 틀린 값은 버리고 기본값을 쓴다 (오류를 던지지 않음).
// 서버 모듈을 import 하지 않는다.

import { isCategoryKey, type CategoryKey } from './categories';

/** src/server/contracts.ts 의 FeedQuery 와 같은 형태 (lib 는 server 를 import 하지 않으므로 구조적으로 정의) */
export interface FeedQueryShape {
  companies: string[];
  role: 'our' | 'peer' | null;
  categories: CategoryKey[];
  amend: boolean;
  from: string | null;
  to: string | null;
  alertOnly: boolean;
  former: boolean;
  page: number;
}

/** 회사 필터 최대 개수 (우리 회사 1 + 경쟁사 10 + 이전 구성원 여유) */
export const FEED_MAX_COMPANIES = 30;
/** 페이지 번호 상한 (과도한 OFFSET 방지) */
export const FEED_MAX_PAGE = 10_000;

export const DEFAULT_FEED_QUERY: Readonly<FeedQueryShape> = Object.freeze({
  companies: [],
  role: null,
  categories: [],
  amend: false,
  from: null,
  to: null,
  alertOnly: false,
  former: false,
  page: 1,
});

/** Next.js 페이지의 searchParams 객체 또는 URLSearchParams */
export type SearchParamsInput =
  URLSearchParams | Record<string, string | string[] | undefined> | null | undefined;

const CORP_CODE_RE = /^[0-9]{8}$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 'YYYY-MM-DD' 형식이고 실재하는 날짜인지 */
export function isValidDateParam(value: string): boolean {
  const m = DATE_RE.exec(value);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

function getAll(input: SearchParamsInput, key: string): string[] {
  if (!input) return [];
  if (input instanceof URLSearchParams) return input.getAll(key);
  const v = input[key];
  if (v === undefined) return [];
  return Array.isArray(v) ? v : [v];
}

function getFirst(input: SearchParamsInput, key: string): string | null {
  const all = getAll(input, key);
  return all.length > 0 ? all[0]!.trim() : null;
}

const isOn = (v: string | null) => v === '1' || v === 'true';

/** 반복 파라미터를 쉼표 구분도 허용하며 펼친다 (예: company=a,b) */
function getList(input: SearchParamsInput, key: string): string[] {
  return getAll(input, key)
    .flatMap((v) => v.split(','))
    .map((v) => v.trim())
    .filter((v) => v !== '');
}

/** URL 쿼리 → FeedQuery. 잘못된 값은 무시한다 */
export function parseFeedQuery(input: SearchParamsInput): FeedQueryShape {
  const companies = [...new Set(getList(input, 'company').filter((c) => CORP_CODE_RE.test(c)))]
    .sort()
    .slice(0, FEED_MAX_COMPANIES);

  const roleRaw = getFirst(input, 'role');
  const role = roleRaw === 'our' || roleRaw === 'peer' ? roleRaw : null;

  const categories = [...new Set(getList(input, 'category').filter(isCategoryKey))].sort();

  let from = getFirst(input, 'from');
  let to = getFirst(input, 'to');
  if (from !== null && !isValidDateParam(from)) from = null;
  if (to !== null && !isValidDateParam(to)) to = null;
  // 시작이 끝보다 늦으면 서로 바꾼다 (사용자 입력 실수 보정)
  if (from !== null && to !== null && from > to) [from, to] = [to, from];

  const pageRaw = getFirst(input, 'page');
  let page = 1;
  if (pageRaw !== null && /^\d{1,6}$/.test(pageRaw)) {
    page = Math.min(Math.max(1, Number(pageRaw)), FEED_MAX_PAGE);
  }

  return {
    companies,
    role,
    categories,
    amend: isOn(getFirst(input, 'amend')),
    from,
    to,
    alertOnly: isOn(getFirst(input, 'alertOnly')),
    former: isOn(getFirst(input, 'former')),
    page,
  };
}

/**
 * FeedQuery → URL 쿼리 문자열 ('?' 제외). 기본값은 생략하고 순서는 고정한다.
 * 예: serializeFeedQuery({...q, page: 2}) → 'company=00126380&amend=1&page=2'
 */
export function serializeFeedQuery(q: Partial<FeedQueryShape>): string {
  const params = new URLSearchParams();
  for (const c of [...new Set(q.companies ?? [])].sort()) {
    if (CORP_CODE_RE.test(c)) params.append('company', c);
  }
  if (q.role === 'our' || q.role === 'peer') params.set('role', q.role);
  for (const c of [...new Set(q.categories ?? [])].sort()) {
    if (isCategoryKey(c)) params.append('category', c);
  }
  if (q.amend) params.set('amend', '1');
  if (q.from && isValidDateParam(q.from)) params.set('from', q.from);
  if (q.to && isValidDateParam(q.to)) params.set('to', q.to);
  if (q.alertOnly) params.set('alertOnly', '1');
  if (q.former) params.set('former', '1');
  if (q.page !== undefined && Number.isInteger(q.page) && q.page > 1) {
    params.set('page', String(Math.min(q.page, FEED_MAX_PAGE)));
  }
  return params.toString();
}

/** 피드 경로 + 쿼리 (예: '/feed?role=peer'). 쿼리가 없으면 '/feed' */
export function feedHref(q: Partial<FeedQueryShape>, basePath = '/feed'): string {
  const qs = serializeFeedQuery(q);
  return qs ? `${basePath}?${qs}` : basePath;
}

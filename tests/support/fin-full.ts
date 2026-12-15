// P3-M3 전체 재무제표 테스트 공용 헬퍼: 가짜 fnlttSinglAcntAll.json 하네스, 합성 응답 행 생성기, 시드·조회 도우미.
// 실제 OpenDART 는 호출하지 않는다 (가짜 fetch 만 사용). 응답은 모두 합성 값이다 (실제 회사 데이터 없음).
import { asc } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { finFullStatement, finRawStatement } from '@/db/schema/financials';
import type { RecordedCall } from './fake-fetch';
import { jsonResponse } from './fake-fetch';
import {
  createDartHarness,
  statusJson,
  type DartHarness,
  type HarnessOptions,
} from './dart-client';
import { FIN_START, FIN_YEAR } from './fin-bulk';
import { code } from './ingestion';

export { FIN_START, FIN_YEAR, HTML_SENTINEL, htmlResponse, markMasterSynced } from './fin-bulk';

const ROUTE = '/fnlttSinglAcntAll.json';

export interface FullQuery {
  corpCode: string;
  bsnsYear: number;
  reprtCode: string;
  fsDiv: string;
}

/** 호출 URL 의 질의를 해석한다 */
export function parseFullQuery(rawUrl: string): FullQuery {
  const p = new URL(rawUrl).searchParams;
  return {
    corpCode: p.get('corp_code') ?? '',
    bsnsYear: Number(p.get('bsns_year')),
    reprtCode: p.get('reprt_code') ?? '',
    fsDiv: p.get('fs_div') ?? '',
  };
}

/** 회사 n 의 사업보고서 접수번호 (14자리). serial 을 바꾸면 정정 공시 */
export const fullRceptNo = (n: number, year = FIN_YEAR, serial = 1) =>
  `${year + 1}0301${String(n * 10 + serial).padStart(6, '0')}`;

/** 비표준 계정 ID 표시 (실제 응답과 같은 문자열) */
export const NON_STANDARD_ID = '-표준계정코드 미사용-';

export interface FullRowOpts {
  year?: number;
  rceptNo?: string;
  currency?: string;
  /** IS+CIS 두 표(two) 또는 CIS 만(one) */
  style?: 'two' | 'one';
  /** account_id → thstrm_amount 문자열 덮어쓰기 */
  amounts?: Record<string, string>;
  /** account_id → 계정명 덮어쓰기 */
  names?: Record<string, string>;
  /** 모든 행 뒤에 이 행들을 덧붙인다 (원문 필드 그대로) */
  extra?: Array<Record<string, string>>;
  /** 계정명 앞에 붙여 회사 간 표시를 구분한다 (기본 없음) */
  namePrefix?: string;
}

type Spec = [sj: string, id: string, nm: string, detail?: string];

const SJ_NM: Record<string, string> = {
  BS: '재무상태표',
  IS: '손익계산서',
  CIS: '포괄손익계산서',
  CF: '현금흐름표',
  SCE: '자본변동표',
};

const BS: Spec[] = [
  ['BS', 'ifrs-full_Assets', '자산총계'],
  ['BS', NON_STANDARD_ID, '기타자산(비표준)'],
  ['BS', 'ifrs-full_Liabilities', '부채총계'],
  ['BS', 'ifrs-full_Equity', '자본총계'],
];
const CF: Spec[] = [['CF', 'ifrs-full_CashFlowsFromUsedInOperatingActivities', '영업활동현금흐름']];
const SCE: Spec[] = [
  ['SCE', 'ifrs-full_Equity', '기초자본', 'ifrs-full_IssuedCapitalMember|자본금'],
  ['SCE', 'ifrs-full_Equity', '기초자본', 'ifrs-full_RetainedEarningsMember|이익잉여금'],
];
const TWO: Spec[] = [
  ['IS', 'ifrs-full_Revenue', '매출액'],
  ['IS', 'ifrs-full_ProfitLoss', '당기순이익(손실)'],
  ['CIS', 'ifrs-full_ProfitLoss', '당기순이익(손실)'],
  ['CIS', 'ifrs-full_ComprehensiveIncome', '총포괄손익'],
];
const ONE: Spec[] = [
  ['CIS', 'ifrs-full_Revenue', '수익(매출액)'],
  ['CIS', 'ifrs-full_ProfitLoss', '당기순이익(손실)'],
  ['CIS', 'ifrs-full_ComprehensiveIncome', '총포괄손익'],
];

const withCommas = (n: number) => n.toLocaleString('en-US');

/**
 * 회사 n 의 응답 행 (한 연도·한 기준 응답 전체). 응답 순서는 BS > IS > CIS > CF > SCE 이고 ord 는 구분별로 증가한다.
 * 금액 기본값은 (회사, 연도, 계정 순번) 에서 계산한 콤마 숫자 문자열
 */
export function fullRowsFor(n: number, opts: FullRowOpts = {}): Array<Record<string, string>> {
  const year = opts.year ?? FIN_YEAR;
  const rcept = opts.rceptNo ?? fullRceptNo(n, year);
  const currency = opts.currency ?? 'KRW';
  const style = opts.style ?? 'two';
  const specs: Spec[] = [...BS, ...(style === 'two' ? TWO : ONE), ...CF, ...SCE];
  const ordBySj = new Map<string, number>();
  return specs.map(([sj, id, nm, detail], i) => {
    const ord = (ordBySj.get(sj) ?? 0) + 1;
    ordBySj.set(sj, ord);
    return {
      rcept_no: rcept,
      reprt_code: '11011',
      bsns_year: String(year),
      corp_code: code(n),
      sj_div: sj,
      sj_nm: SJ_NM[sj]!,
      account_id: id,
      account_nm: `${opts.namePrefix ?? ''}${opts.names?.[id] ?? nm}`,
      account_detail: detail ?? '-',
      thstrm_nm: `제 ${year - 1975} 기`,
      thstrm_amount:
        opts.amounts?.[id] ?? withCommas((n * 1000 + (year % 100)) * 1_000_000 + i + 1),
      frmtrm_nm: `제 ${year - 1976} 기`,
      frmtrm_amount: '1',
      ord: String(ord),
      currency,
    };
  });
}

export type FullRowsFn = (q: FullQuery) => Array<Record<string, string>> | null;

export interface FullHarness extends DartHarness {
  /** 응답 정책 교체: 질의 → 행 (null/빈 배열이면 013) */
  setRows(fn: FullRowsFn): void;
  /** 질의를 보고 응답 전체를 직접 정한다 (undefined 면 기본 응답) */
  onCall(fn: (q: FullQuery, index: number) => Response | undefined): void;
  queries(): FullQuery[];
}

/** fnlttSinglAcntAll.json 을 합성 응답으로 라우팅하는 하네스 (기본: 회사 번호 = Number(corp_code)) */
export function createFullHarness(opts: Omit<HarnessOptions, 'routes'>): FullHarness {
  let rowsFn: FullRowsFn = (q) =>
    fullRowsFor(Number(q.corpCode), { year: q.bsnsYear, currency: 'KRW' });
  let callFn: (q: FullQuery, index: number) => Response | undefined = () => undefined;
  let index = 0;
  const h = createDartHarness({
    start: FIN_START,
    ...opts,
    routes: [
      {
        match: ROUTE,
        respond: (c: RecordedCall) => {
          const q = parseFullQuery(c.url);
          const custom = callFn(q, index++);
          if (custom) return custom;
          const list = rowsFn(q) ?? [];
          if (list.length === 0) return statusJson('013', '조회된 데이터가 없습니다.');
          return jsonResponse({ status: '000', message: '정상', list });
        },
      },
    ],
  });
  return {
    ...h,
    setRows(fn) {
      rowsFn = fn;
    },
    onCall(fn) {
      callFn = fn;
    },
    queries: () =>
      h.fetch.calls.filter((c) => c.url.includes(ROUTE)).map((c) => parseFullQuery(c.url)),
  };
}

export const fullStatements = (db: Db) =>
  db
    .select()
    .from(finFullStatement)
    .orderBy(
      asc(finFullStatement.corpCode),
      asc(finFullStatement.bsnsYear),
      asc(finFullStatement.fsDiv),
    );

export const rawStatements = (db: Db) =>
  db
    .select()
    .from(finRawStatement)
    .orderBy(
      asc(finRawStatement.corpCode),
      asc(finRawStatement.bsnsYear),
      asc(finRawStatement.fsDiv),
      asc(finRawStatement.rceptNo),
    );

/** 스냅숏 행을 직접 시드한다 (읽기 모델·E2E 용). rows 는 저장 형식 { sj, id, nm, detail, ord, amt } */
export interface StoredRowSeed {
  sj: 'BS' | 'IS' | 'CIS' | 'CF' | 'SCE';
  id: string;
  nm: string;
  detail?: string;
  ord?: number | null;
  amt: string | null;
  cur?: string;
}

export function storedRows(rows: StoredRowSeed[]) {
  return rows.map((r, i) => ({
    sj: r.sj,
    id: r.id,
    nm: r.nm,
    detail: r.detail ?? '-',
    ord: r.ord === undefined ? i + 1 : r.ord,
    amt: r.amt,
    ...(r.cur ? { cur: r.cur } : {}),
  }));
}

export interface SnapshotSeed {
  corp: string;
  year: number;
  fs?: 'CFS' | 'OFS';
  status?: 'ok' | 'no_data' | 'failed';
  rceptNo?: string | null;
  currency?: string | null;
  rows?: StoredRowSeed[];
  fetchedAt?: Date | null;
  attemptedAt?: Date;
  consecutiveFailures?: number;
  lastErrorClass?: string | null;
  lastDartStatus?: string | null;
  /** 저장하지 않은 금액·행 수 (P3-M4 H7, 기본 0) */
  rejectedCount?: number;
}

/** fin_full_statement 에 스냅숏 1행을 넣는다 */
export async function seedSnapshot(db: Db, s: SnapshotSeed, at = new Date(FIN_START)) {
  const status = s.status ?? 'ok';
  const rows = storedRows(s.rows ?? []);
  const rceptNo =
    s.rceptNo === undefined
      ? status === 'ok'
        ? fullRceptNo(Number(s.corp), s.year)
        : null
      : s.rceptNo;
  await db.insert(finFullStatement).values({
    corpCode: s.corp,
    bsnsYear: s.year,
    reprtCode: '11011',
    fsDiv: s.fs ?? 'CFS',
    status,
    rceptNo,
    currency: s.currency === undefined ? (status === 'ok' ? 'KRW' : null) : s.currency,
    rows,
    rowCount: rows.length,
    mainRowCount: rows.length,
    nonstandardCount: 0,
    rejectedCount: s.rejectedCount ?? 0,
    fetchedAt: s.fetchedAt === undefined ? (status === 'failed' ? null : at) : s.fetchedAt,
    attemptedAt: s.attemptedAt ?? at,
    consecutiveFailures: s.consecutiveFailures ?? 0,
    lastErrorClass: s.lastErrorClass ?? null,
    lastDartStatus: s.lastDartStatus ?? null,
    updatedAt: at,
  });
}

// P3-M1 재무 일괄 적재 테스트 공용 헬퍼: 가짜 fnlttMultiAcnt.json(모의 모집단), 행 생성기, 시드.
// 실제 OpenDART 는 호출하지 않는다 (가짜 fetch 만 사용).
import { asc } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { corpMasterSync } from '@/db/schema/master';
import { finKeyAccount, finLoadPeriod } from '@/db/schema/financials';
import type { RecordedCall } from './fake-fetch';
import { jsonResponse, textResponse } from './fake-fetch';
import {
  createDartHarness,
  statusJson,
  type DartHarness,
  type HarnessOptions,
} from './dart-client';
import { code, seedCorps } from './ingestion';

/** 2026-12-15 12:00 KST → L(최신 대상 회계연도) = 2025 */
export const FIN_START = '2026-12-15T03:00:00.000Z';
export const FIN_YEAR = 2025;

/** 응답에 섞는 HTML 오류 페이지의 표식 (로그·last_error 에 새면 안 된다) */
export const HTML_SENTINEL = 'SENTINEL_HTML_BODY_9f3a';

export interface MultiQuery {
  codes: string[];
  bsnsYear: number;
  reprtCode: string;
}

/** 호출 URL 의 질의를 해석한다 (corp_code 는 디코딩된 쉼표 목록) */
export function parseMultiQuery(rawUrl: string): MultiQuery {
  const p = new URL(rawUrl).searchParams;
  const raw = p.get('corp_code') ?? '';
  return {
    codes: raw === '' ? [] : raw.split(','),
    bsnsYear: Number(p.get('bsns_year')),
    reprtCode: p.get('reprt_code') ?? '',
  };
}

const withCommas = (n: number) => n.toLocaleString('en-US');

/** 회사 n 의 2025 사업보고서 접수번호 (14자리) */
export const rceptNoOf = (n: number, year = FIN_YEAR, serial = 1) =>
  `${year + 1}0301${String(n * 10 + serial).padStart(6, '0')}`;

export interface RowOpts {
  year?: number;
  rceptNo?: string;
  /** thstrm_amount 를 이 값으로 덮어쓴다 (기본: 회사·연도·계정에서 계산) */
  amounts?: Partial<Record<'assets' | 'revenue' | 'netIncome1' | 'netIncome2', string>>;
  fsDivs?: Array<'CFS' | 'OFS'>;
  /** 모르는 계정명 행 추가 */
  withUnknown?: boolean;
  /** 자산총계를 뺀다 (정정으로 계정이 사라지는 경우) */
  omitAssets?: boolean;
}

/** 회사 n 의 응답 행: 기준(CFS/OFS)마다 자산총계(BS), 매출액(IS), 당기순이익(손실) 두 번(IS) */
export function finRowsFor(n: number, opts: RowOpts = {}): Array<Record<string, string>> {
  const year = opts.year ?? FIN_YEAR;
  const rcept = opts.rceptNo ?? rceptNoOf(n, year);
  const base = (n * 1000 + (year % 100)) * 1_000_000;
  const rows: Array<Record<string, string>> = [];
  const fsDivs = opts.fsDivs ?? ['CFS', 'OFS'];
  fsDivs.forEach((fs, k) => {
    const mk = (
      sj: string,
      nm: string,
      ord: number,
      amount: string,
      dt?: string,
    ): Record<string, string> => ({
      rcept_no: rcept,
      reprt_code: '11011',
      bsns_year: String(year),
      corp_code: code(n),
      sj_div: sj,
      sj_nm: sj === 'BS' ? '재무상태표' : '손익계산서',
      account_id: '',
      account_nm: nm,
      account_detail: '-',
      thstrm_nm: `제 ${year - 1975} 기`,
      thstrm_dt: dt ?? (sj === 'BS' ? `${year}.12.31 현재` : `${year}.01.01 ~ ${year}.12.31`),
      thstrm_amount: amount,
      ord: String(ord),
      currency: 'KRW',
      fs_div: fs,
      fs_nm: fs === 'CFS' ? '연결재무제표' : '재무제표',
    });
    if (!opts.omitAssets) {
      rows.push(mk('BS', '자산총계', 10 + k, opts.amounts?.assets ?? withCommas(base + 1)));
    }
    rows.push(mk('IS', '매출액', 28 + k, opts.amounts?.revenue ?? withCommas(base + 2)));
    rows.push(
      mk('IS', '당기순이익(손실)', 29 + k, opts.amounts?.netIncome1 ?? withCommas(base + 3)),
    );
    rows.push(
      mk('IS', '당기순이익(손실)', 61 + k, opts.amounts?.netIncome2 ?? withCommas(base + 4)),
    );
    if (opts.withUnknown) rows.push(mk('IS', '알 수 없는 계정 XYZ', 90 + k, '1,000'));
  });
  return rows;
}

export type RowsFor = (n: number, q: MultiQuery) => Array<Record<string, string>> | null;

export interface FinHarness extends DartHarness {
  /** 응답 정책 교체: 회사 번호 n → 행 (null/빈 배열이면 그 회사는 응답에 없음) */
  setRows(fn: RowsFor): void;
  /** 질의를 보고 응답 전체를 직접 정한다 (undefined 를 돌려주면 기본 응답) */
  onCall(fn: (q: MultiQuery, index: number) => Response | undefined): void;
  queries(): MultiQuery[];
}

const toN = (c: string) => Number(c);

/** fnlttMultiAcnt.json 을 모의 모집단으로 라우팅하는 하네스 */
export function createFinHarness(opts: Omit<HarnessOptions, 'routes'>): FinHarness {
  let rowsFn: RowsFor = (n, q) => finRowsFor(n, { year: q.bsnsYear });
  let callFn: (q: MultiQuery, index: number) => Response | undefined = () => undefined;
  let index = 0;
  const h = createDartHarness({
    start: FIN_START,
    ...opts,
    routes: [
      {
        match: '/fnlttMultiAcnt.json',
        respond: (c: RecordedCall) => {
          const q = parseMultiQuery(c.url);
          const custom = callFn(q, index++);
          if (custom) return custom;
          const list = q.codes.flatMap((cd) => rowsFn(toN(cd), q) ?? []);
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
      h.fetch.calls
        .filter((c) => c.url.includes('/fnlttMultiAcnt.json'))
        .map((c) => parseMultiQuery(c.url)),
  };
}

/** HTML 오류 페이지 (HTTP 200, DART 상태 없음 → DartUnparseableResponseError) */
export const htmlResponse = () =>
  textResponse(`<html><body>${HTML_SENTINEL} error page</body></html>`, {
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });

/** 상장사 n 곳 시드 (corp_code 00000001…) */
export async function seedListed(db: Db, n: number) {
  await seedCorps(db, n);
}

/** 마스터 동기화가 성공한 것으로 만든다 */
export async function markMasterSynced(db: Db, now: Date) {
  await db.insert(corpMasterSync).values({ startedAt: now, finishedAt: now, status: 'success' });
}

export const finRows = (db: Db) =>
  db
    .select()
    .from(finKeyAccount)
    .orderBy(
      asc(finKeyAccount.corpCode),
      asc(finKeyAccount.bsnsYear),
      asc(finKeyAccount.fsDiv),
      asc(finKeyAccount.accountKey),
    );

export const finPeriods = (db: Db) =>
  db.select().from(finLoadPeriod).orderBy(asc(finLoadPeriod.bsnsYear));

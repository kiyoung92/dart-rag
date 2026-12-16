// P4-M1 지분 적재 테스트 공용 헬퍼: 가짜 majorstock/DS002/list.json D001 하네스, 합성 응답 행 생성기, 시드·조회 도우미.
// 실제 OpenDART 는 호출하지 않는다 (가짜 fetch 만 사용). 응답은 모두 합성 값이다 (실제 회사·주주 데이터 없음).
import { asc, sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import {
  ownFilingMeta,
  ownHolder,
  ownHolderChange,
  ownMajorHolding,
  ownPeriodReport,
  ownShareTotal,
  ownSourceState,
} from '@/db/schema/ownership';
import type { RecordedCall } from './fake-fetch';
import { jsonResponse } from './fake-fetch';
import {
  createDartHarness,
  statusJson,
  type DartHarness,
  type HarnessOptions,
} from './dart-client';
import { FIN_START } from './fin-bulk';
import { code } from './ingestion';

export { FIN_START, markMasterSynced } from './fin-bulk';
export { code } from './ingestion';

/** 2026-12-15 12:00 KST → L(최신 대상 사업연도) = 2025. 대상 연도 창 2025…2021 */
export const OWN_START = FIN_START;
export const OWN_L = 2025;

export const MAJOR = '/majorstock.json';
export const HOLDER = '/hyslrSttus.json';
export const CHANGE = '/hyslrChgSttus.json';
export const TOTAL = '/stockTotqySttus.json';
export const LIST = '/list.json';

export type OwnEndpoint = 'majorstock' | 'hyslr' | 'hyslr_chg' | 'stock_tot' | 'd001';

export interface OwnQuery {
  endpoint: OwnEndpoint;
  url: URL;
  keys: string[];
  corpCode: string;
  bsnsYear: number | null;
  reprtCode: string | null;
  pageNo: number | null;
}

/** 호출 URL 의 엔드포인트와 질의를 해석한다 (인증키 값은 보관하지 않는다) */
export function parseOwnQuery(rawUrl: string): OwnQuery {
  const url = new URL(rawUrl);
  const p = url.searchParams;
  const endpoint: OwnEndpoint = url.pathname.endsWith('/majorstock.json')
    ? 'majorstock'
    : url.pathname.endsWith('/hyslrSttus.json')
      ? 'hyslr'
      : url.pathname.endsWith('/hyslrChgSttus.json')
        ? 'hyslr_chg'
        : url.pathname.endsWith('/stockTotqySttus.json')
          ? 'stock_tot'
          : 'd001';
  return {
    endpoint,
    url,
    keys: [...p.keys()].sort(),
    corpCode: p.get('corp_code') ?? '',
    bsnsYear: p.get('bsns_year') === null ? null : Number(p.get('bsns_year')),
    reprtCode: p.get('reprt_code'),
    pageNo: p.get('page_no') === null ? null : Number(p.get('page_no')),
  };
}

/** 회사 n 의 접수번호 (14자리). kind·serial 로 서로 다른 접수번호를 만든다 */
export const ownRceptNo = (n: number, serial: number, date = '20260310') =>
  `${date}${String(n * 100 + serial).padStart(6, '0')}`;

export interface MajorRowOpts {
  rceptNo?: string;
  rceptDt?: string;
  repror?: string;
  stkqy?: string;
  stkqyIrds?: string;
  stkrt?: string;
  stkrtIrds?: string;
  reportTp?: string;
  reportResn?: string;
  extra?: Record<string, string>;
}

/** 대량보유 상황보고 행 (합성). 기본 값은 콤마 숫자·% 없는 소수 문자열이다 */
export function majorRow(n: number, serial: number, o: MajorRowOpts = {}): Record<string, string> {
  return {
    rcept_no: o.rceptNo ?? ownRceptNo(n, serial),
    rcept_dt: o.rceptDt ?? '2026-03-10',
    corp_code: code(n),
    corp_name: `회사${n}`,
    report_tp: o.reportTp ?? '일반',
    repror: o.repror ?? `합성보고자${serial}`,
    stkqy: o.stkqy ?? '1,234,567',
    stkqy_irds: o.stkqyIrds ?? '+10,000',
    stkrt: o.stkrt ?? '5.25',
    stkrt_irds: o.stkrtIrds ?? '0.10',
    ctr_stkqy: '-',
    ctr_stkrt: '-',
    report_resn: o.reportResn ?? '단순 투자 목적',
    ...o.extra,
  };
}

export interface HolderRowOpts {
  rceptNo?: string;
  nm?: string;
  co?: string;
  rt?: string;
  extra?: Record<string, string>;
}

/** 최대주주 현황 행 */
export function holderRow(n: number, year: number, i: number, o: HolderRowOpts = {}) {
  return {
    rcept_no: o.rceptNo ?? ownRceptNo(n, 50 + (year % 10), `${year + 1}0315`),
    corp_cls: 'Y',
    corp_code: code(n),
    corp_name: `회사${n}`,
    nm: o.nm ?? `합성주주${i}`,
    relate: '본인',
    stock_knd: '보통주',
    bsis_posesn_stock_co: o.co ?? '1,000,000',
    bsis_posesn_stock_qota_rt: o.rt ?? '10.50',
    trmend_posesn_stock_co: o.co ?? '1,100,000',
    trmend_posesn_stock_qota_rt: o.rt ?? '11.25',
    rm: '-',
    stlm_dt: `${year}-12-31`,
    ...o.extra,
  };
}

/** 최대주주 변동현황 행 */
export function changeRow(n: number, year: number, i: number, over: Record<string, string> = {}) {
  return {
    rcept_no: ownRceptNo(n, 60 + (year % 10), `${year + 1}0315`),
    corp_cls: 'Y',
    corp_code: code(n),
    corp_name: `회사${n}`,
    change_on: `${year}.06.0${(i % 8) + 1}`.replace(/\./g, '-'),
    mxmm_shrholdr_nm: `합성대주주${i}`,
    posesn_stock_co: '2,000,000',
    qota_rt: '12.5',
    change_cause: '장내매수',
    rm: '-',
    stlm_dt: `${year}-12-31`,
    ...over,
  };
}

/** 주식의 총수 행 */
export function totalRow(n: number, year: number, se: string, over: Record<string, string> = {}) {
  return {
    rcept_no: ownRceptNo(n, 70 + (year % 10), `${year + 1}0315`),
    corp_cls: 'Y',
    corp_code: code(n),
    corp_name: `회사${n}`,
    se,
    isu_stock_totqy: '10,000,000',
    now_to_isu_stock_totqy: '10,000,000',
    now_to_dcrs_stock_totqy: '-',
    redc: '-',
    profit_incnr: '-',
    rdmstk_repy: '-',
    etc: '-',
    istc_totqy: '9,500,000',
    tesstk_co: '500,000',
    distb_stock_co: '9,500,000',
    stlm_dt: `${year}-12-31`,
    ...over,
  };
}

/** list.json D001 항목 (이전 5% 보고 메타데이터) */
export function d001Item(n: number, serial: number, over: Record<string, string> = {}) {
  return {
    corp_code: code(n),
    corp_name: `회사${n}`,
    stock_code: String(100_000 + n),
    corp_cls: 'Y',
    report_nm: '주식등의대량보유상황보고서(일반)',
    rcept_no: ownRceptNo(n, serial, '20190305'),
    flr_nm: `합성제출인${serial}`,
    rcept_dt: '20190305',
    rm: '',
    ...over,
  };
}

export interface OwnPolicy {
  /** majorstock 행 (null/빈 배열이면 013) */
  major?: (q: OwnQuery) => Array<Record<string, string>> | null;
  holder?: (q: OwnQuery) => Array<Record<string, string>> | null;
  change?: (q: OwnQuery) => Array<Record<string, string>> | null;
  total?: (q: OwnQuery) => Array<Record<string, string>> | null;
  /** D001 목록: 페이지 배열 (null 이면 013) */
  d001?: (q: OwnQuery) => Array<Array<Record<string, string>>> | null;
}

/** 회사 번호 = Number(corp_code) 로 보는 기본 응답 (대량보유 2건, 최대주주 2행, 변동 1행, 총수 2행, D001 1건 1페이지) */
export function defaultPolicy(): Required<OwnPolicy> {
  const n = (q: OwnQuery) => Number(q.corpCode);
  return {
    major: (q) => [
      majorRow(n(q), 1),
      majorRow(n(q), 2, { rceptDt: '2026-03-12', stkqy: '2,000,000' }),
    ],
    holder: (q) => [holderRow(n(q), q.bsnsYear!, 1), holderRow(n(q), q.bsnsYear!, 2)],
    change: (q) => [changeRow(n(q), q.bsnsYear!, 1)],
    total: (q) => [totalRow(n(q), q.bsnsYear!, '보통주'), totalRow(n(q), q.bsnsYear!, '합계')],
    d001: (q) => [[d001Item(n(q), 1)]],
  };
}

export interface OwnHarness extends DartHarness {
  /** 응답 정책 일부 교체 */
  policy(p: OwnPolicy): void;
  /** 호출 인덱스·질의를 보고 응답 전체를 직접 정한다 (undefined 면 정책 응답) */
  onCall(fn: (q: OwnQuery, index: number) => Response | undefined): void;
  /** 지분 엔드포인트 호출 목록 (list.json 은 pblntf_detail_ty=D001 만) */
  queries(): OwnQuery[];
}

const OWN_PATHS = [MAJOR, HOLDER, CHANGE, TOTAL];

/** majorstock·DS002·list.json(D001) 을 합성 응답으로 라우팅하는 하네스 */
export function createOwnHarness(opts: Omit<HarnessOptions, 'routes'>): OwnHarness {
  let pol: Required<OwnPolicy> = defaultPolicy();
  let callFn: (q: OwnQuery, index: number) => Response | undefined = () => undefined;
  let index = 0;
  const rowsResponse = (list: Array<Record<string, string>> | null) =>
    list === null || list.length === 0
      ? statusJson('013', '조회된 데이터가 없습니다.')
      : jsonResponse({ status: '000', message: '정상', list });
  const respond = (c: RecordedCall): Response => {
    const q = parseOwnQuery(c.url);
    const custom = callFn(q, index++);
    if (custom) return custom;
    switch (q.endpoint) {
      case 'majorstock':
        return rowsResponse(pol.major(q));
      case 'hyslr':
        return rowsResponse(pol.holder(q));
      case 'hyslr_chg':
        return rowsResponse(pol.change(q));
      case 'stock_tot':
        return rowsResponse(pol.total(q));
      case 'd001': {
        const pages = pol.d001(q);
        if (pages === null || pages.length === 0)
          return statusJson('013', '조회된 데이터가 없습니다.');
        const total = pages.reduce((s, p) => s + p.length, 0);
        const pageNo = q.pageNo ?? 1;
        return jsonResponse({
          status: '000',
          message: '정상',
          page_no: pageNo,
          page_count: 100,
          total_count: total,
          total_page: pages.length,
          list: pages[pageNo - 1] ?? [],
        });
      }
    }
  };
  const h = createDartHarness({
    start: OWN_START,
    ...opts,
    routes: [...OWN_PATHS.map((m) => ({ match: m, respond })), { match: LIST, respond }],
  });
  return {
    ...h,
    policy(p) {
      pol = { ...pol, ...p };
    },
    onCall(fn) {
      callFn = fn;
    },
    queries: () =>
      h.fetch.calls
        .filter((c) => OWN_PATHS.some((p) => c.url.includes(p)) || c.url.includes(LIST))
        .map((c) => parseOwnQuery(c.url)),
  };
}

/** 회사 코드·연도 요약 키 (호출 순서 비교용) */
export const callKey = (q: OwnQuery) =>
  q.bsnsYear === null
    ? q.endpoint === 'd001'
      ? `d001#${q.pageNo ?? 1}`
      : q.endpoint
    : `${q.endpoint}/${q.bsnsYear}`;

/** 한 회사의 첫 조회 호출 순서 (P = D001 페이지 수) */
export function expectedFirstOrder(pages = 1): string[] {
  const out = ['majorstock'];
  for (let p = 1; p <= pages; p++) out.push(`d001#${p}`);
  for (let y = OWN_L; y >= OWN_L - 4; y--) {
    if ((OWN_L - y) % 2 === 0) out.push(`hyslr/${y}`);
    out.push(`hyslr_chg/${y}`, `stock_tot/${y}`);
  }
  return out;
}

export const ownSourceStates = (db: Db) =>
  db
    .select()
    .from(ownSourceState)
    .orderBy(asc(ownSourceState.corpCode), asc(ownSourceState.source));
export const ownPeriods = (db: Db) =>
  db
    .select()
    .from(ownPeriodReport)
    .orderBy(
      asc(ownPeriodReport.corpCode),
      asc(ownPeriodReport.source),
      asc(ownPeriodReport.bsnsYear),
    );
export const ownMajors = (db: Db) =>
  db
    .select()
    .from(ownMajorHolding)
    .orderBy(asc(ownMajorHolding.corpCode), asc(ownMajorHolding.rceptNo));
export const ownMetas = (db: Db) =>
  db.select().from(ownFilingMeta).orderBy(asc(ownFilingMeta.corpCode), asc(ownFilingMeta.rceptNo));
export const ownHolders = (db: Db) =>
  db
    .select()
    .from(ownHolder)
    .orderBy(asc(ownHolder.corpCode), asc(ownHolder.bsnsYear), asc(ownHolder.seq));
export const ownChanges = (db: Db) =>
  db
    .select()
    .from(ownHolderChange)
    .orderBy(
      asc(ownHolderChange.corpCode),
      asc(ownHolderChange.bsnsYear),
      asc(ownHolderChange.seq),
    );
export const ownTotals = (db: Db) =>
  db
    .select()
    .from(ownShareTotal)
    .orderBy(asc(ownShareTotal.corpCode), asc(ownShareTotal.bsnsYear), asc(ownShareTotal.seq));

/** 지분 테이블 7개의 모든 행과 PostgreSQL xmin (갱신된 튜플을 찾는 용도). 행 순서는 PK 순이다 */
export async function ownSnapshot(db: Db): Promise<Record<string, unknown[]>> {
  const tables: Array<[string, string]> = [
    ['own_source_state', 'corp_code, source'],
    ['own_major_holding', 'corp_code, rcept_no'],
    ['own_filing_meta', 'corp_code, rcept_no'],
    ['own_period_report', 'corp_code, source, bsns_year, reprt_code'],
    ['own_holder', 'corp_code, bsns_year, reprt_code, seq'],
    ['own_holder_change', 'corp_code, bsns_year, reprt_code, seq'],
    ['own_share_total', 'corp_code, bsns_year, reprt_code, seq'],
  ];
  const out: Record<string, unknown[]> = {};
  for (const [t, order] of tables) {
    const res = await db.execute(
      sql.raw(`SELECT t.*, t.xmin::text AS _xmin FROM ${t} t ORDER BY ${order}`),
    );
    out[t] = res.rows;
  }
  return out;
}

/** xmin 과 시도 기록 열을 뺀 내용 스냅숏 (내용·updated_at 만 비교) */
export function contentOnly(snap: Record<string, unknown[]>): Record<string, unknown[]> {
  const drop = new Set(['_xmin', 'fetched_at', 'attempted_at']);
  return Object.fromEntries(
    Object.entries(snap).map(([t, rows]) => [
      t,
      (rows as Array<Record<string, unknown>>).map((r) =>
        Object.fromEntries(Object.entries(r).filter(([k]) => !drop.has(k))),
      ),
    ]),
  );
}

/** 지분 갱신 호출 원장 행 수 (purpose ownership) */
export async function ownershipLedgerCount(db: Db): Promise<number> {
  const res = await db.execute(
    sql`SELECT count(*)::int AS n FROM api_call_ledger WHERE purpose = 'ownership'`,
  );
  return (res.rows[0] as { n: number }).n;
}

/** 대량보유·사업보고서 공시 시드 (이벤트 트리거 입력). origin 기본 'list' */
export async function seedFilingRow(
  db: Db,
  o: {
    n: number;
    serial: number;
    category: 'large_holding' | 'periodic_report' | 'merger';
    rceptDt: string; // 'YYYY-MM-DD'
    firstSeenAt: Date;
    origin?: 'list' | 'report_discovery';
    isBackfill?: boolean;
  },
): Promise<string> {
  const rceptNo = `${o.rceptDt.replace(/-/g, '')}${String(900000 + o.n * 100 + o.serial).padStart(6, '0')}`;
  const reportNm =
    o.category === 'large_holding'
      ? '주식등의대량보유상황보고서(일반)'
      : o.category === 'periodic_report'
        ? '사업보고서 (2025.12)'
        : '주요사항보고서(회사합병결정)';
  await db.execute(sql`
    INSERT INTO filing (rcept_no, corp_code, corp_name, report_nm, base_report_nm, category, classifier_version,
                        rcept_dt, first_seen_at, raw, origin, is_backfill)
    VALUES (${rceptNo}, ${code(o.n)}, ${`회사${o.n}`}, ${reportNm}, ${reportNm.replace(/ \(.*$/, '')},
            ${o.category}, 1, ${o.rceptDt}, ${o.firstSeenAt}, '{}'::jsonb, ${o.origin ?? 'list'}, ${o.isBackfill ?? false})
  `);
  return rceptNo;
}

/** 알림·알림 전달 행 수 (P4-20: 지분 작업은 만들지 않는다) */
export async function alertCounts(db: Db): Promise<{ alerts: number; deliveries: number }> {
  const res = await db.execute(sql`
    SELECT (SELECT count(*)::int FROM alert) AS alerts,
           (SELECT count(*)::int FROM notification_delivery) AS deliveries
  `);
  return res.rows[0] as { alerts: number; deliveries: number };
}

/** DART 상태 코드만 담은 JSON 응답 (예: '021') */
export const statusJsonFor = (status: string) => statusJson(status, '합성 상태 메시지');

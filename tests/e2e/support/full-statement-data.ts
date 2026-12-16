// P3-M3 E2E 시드: 전체 재무제표 비교(/compare/statements) 화면용 스냅숏·조회 작업을 테스트 DB 에 직접 넣는다.
// 실제 OpenDART 호출 없음(워커도 띄우지 않는다). 마스터 회사(global-setup 의 데모 6곳 + 후보회사 14곳)를 재사용한다.
// 모든 금액은 원 단위 정확 정수 "문자열"이다 (JSON 숫자 금지). 표시 연도 L 은 서버와 같은 규칙(KST 연도 - 1)으로 계산한다.
import { sql } from 'drizzle-orm';
import type { Db } from '../../../src/db/client';
import { C, rceptOf } from './compare-data';
import { addFiling } from './feed-data';
import { latestFullYear } from './years';

// 서버와 같은 최신 사업연도 L = KST 연도 - 1 (P3-M4 H1: 계산은 support/years.ts 한 곳에 둔다)
export { latestFullYear };
export const L = latestFullYear();

export const NON_STD = '-표준계정코드 미사용-';
export const FULL_API = '/api/admin/financials/full-statements';
export const dedupeOf = (corpCode: string) => `fin.fetch_full:${corpCode}`;

/** 시나리오별 회사 (compare-data 의 C 를 그대로 쓴다) */
export const F = {
  A: C.LNF, // 연결(CFS) L, L-1 / 저장된 공시 (출처 = 앱 안)
  B: C.POSCO, // 연결(CFS) L / DART 뷰어 출처
  ECO: C.ECO_BM, // 별도(OFS)만 (연결은 자료 없음)
  USD: C.USD, // USD 보고 연결
  NODATA: C.NODATA, // 연결·별도 모두 자료 없음
  FAILED: C.NEG, // 연결 조회 실패 (관리자 전용 오류 분류 있음)
  NONE: C.IPO, // 스냅숏 없음 (아직 불러오지 않음)
  NONE2: C.MAR, // 스냅숏 없음 (S11 에서 두 번째 회사)
  XSS: C.SWING, // 계정명에 태그가 든 연결
} as const;

export type Amt = string | null;
export interface RowSeed {
  sj: 'BS' | 'IS' | 'CIS' | 'CF' | 'SCE';
  id: string;
  nm: string;
  amt: Amt;
  detail?: string;
  cur?: string;
}

const row = (sj: RowSeed['sj'], id: string, nm: string, amt: Amt, extra: Partial<RowSeed> = {}) =>
  ({ sj, id, nm, amt, ...extra }) satisfies RowSeed;

export const XSS_NAME = '<script>window.__xss=1</script><img src=x onerror=window.__xss=2>';

/** 회사 A(엘앤에프) L 연도 연결 행 */
export function rowsA(): RowSeed[] {
  return [
    row('BS', 'ifrs-full_Assets', '자산총계', '5000000000000'),
    row('BS', 'ifrs-full_CurrentAssets', '유동자산', '1500000000000'),
    row('BS', 'dart_OnlyAlpha', '엘앤에프 전용 항목', '123456789'),
    row('BS', 'ifrs-full_Liabilities', '부채총계', '9007199254740993'), // 2^53 + 1
    row('BS', 'ifrs-full_Equity', '자본총계', '3000000000000'),
    row('BS', NON_STD, '엘앤에프 고유 계정', '777000000'),
    row('BS', 'ifrs-full_Assets', '자산총계(재작성)', '1'), // 같은 표준 ID 의 두 번째 행 → 정렬하지 않은 본문
    row('IS', 'ifrs-full_Revenue', '매출액', '2500000000000'),
    row('IS', 'ifrs-full_ProfitLoss', '당기순이익(손실)', '200000000000'),
    row('CIS', 'ifrs-full_ComprehensiveIncome', '총포괄손익', '190000000000'),
    row(
      'CF',
      'ifrs-full_CashFlowsFromUsedInOperatingActivities',
      '영업활동현금흐름',
      '300000000000',
    ),
    row('SCE', 'ifrs-full_Equity', '자본', '3000000000000', { detail: '자본금 [member]' }),
  ];
}

/** 회사 B(포스코퓨처엠) L 연도 연결 행: 계정명이 달라 보조 라벨이 붙고, B 에만 있는 표준 계정·음수·값 없음이 있다 */
export function rowsB(): RowSeed[] {
  return [
    row('BS', 'ifrs-full_Assets', '자산 총계', '2000000000000'),
    row('BS', 'ifrs-full_CurrentAssets', '유동자산', '600000000000'),
    row('BS', 'dart_OnlyBeta', '포스코퓨처엠 전용 항목', '42000000'),
    row('BS', 'ifrs-full_Liabilities', '부채총계', '1000000000000'),
    row('BS', 'ifrs-full_Equity', '자본총계', '1000000000000'),
    row('BS', NON_STD, '포스코퓨처엠 고유 계정', '-50000000'),
    row('IS', 'ifrs-full_Revenue', '매출액', '1000000000000'),
    row('IS', 'ifrs-full_ProfitLoss', '당기순이익(손실)', null),
    row(
      'CF',
      'ifrs-full_CashFlowsFromUsedInOperatingActivities',
      '영업활동현금흐름',
      '-50000000000',
    ),
  ];
}

/** A 의 L-1 연도 행 (연도 전환 점검용, 값이 L 과 다르다) */
export function rowsAPrev(): RowSeed[] {
  return [
    row('BS', 'ifrs-full_Assets', '자산총계', '4000000000000'),
    row('BS', 'ifrs-full_Equity', '자본총계', '2500000000000'),
    row('IS', 'ifrs-full_Revenue', '매출액', '2000000000000'),
  ];
}

export interface SnapshotSeed {
  corp: string;
  year: number;
  fs: 'CFS' | 'OFS';
  status?: 'ok' | 'no_data' | 'failed';
  rows?: RowSeed[];
  currency?: string | null;
  rcept?: string | null;
  failures?: number;
  errorClass?: string | null;
  dartStatus?: string | null;
}

/** fin_full_statement 에 한 행을 넣는다 (rows 는 저장 형식 { sj, id, nm, detail, ord, amt, cur? }) */
export async function seedSnapshot(db: Db, s: SnapshotSeed): Promise<void> {
  const status = s.status ?? 'ok';
  const rows = (s.rows ?? []).map((r, i) => ({
    sj: r.sj,
    id: r.id,
    nm: r.nm,
    detail: r.detail ?? '-',
    ord: i + 1,
    amt: r.amt,
    ...(r.cur ? { cur: r.cur } : {}),
  }));
  const rcept = status === 'ok' ? (s.rcept ?? rceptOf(s.corp, s.year)) : null;
  const currency = status === 'ok' ? (s.currency ?? 'KRW') : null;
  const now = new Date().toISOString();
  await db.execute(sql`
    INSERT INTO fin_full_statement
      (corp_code, bsns_year, reprt_code, fs_div, status, rcept_no, currency, rows, row_count, main_row_count,
       nonstandard_count, rejected_count, fetched_at, attempted_at, consecutive_failures, last_error_class,
       last_dart_status, updated_at)
    VALUES (${s.corp}, ${s.year}, '11011', ${s.fs}, ${status}, ${rcept}, ${currency},
            ${JSON.stringify(rows)}::jsonb, ${rows.length}, ${rows.filter((r) => r.sj !== 'SCE').length},
            ${rows.filter((r) => r.id === NON_STD).length}, 0,
            ${status === 'ok' ? now : null}::timestamptz, ${now}::timestamptz, ${s.failures ?? 0},
            ${s.errorClass ?? null}, ${s.dartStatus ?? null}, ${now}::timestamptz)
    ON CONFLICT (corp_code, bsns_year, reprt_code, fs_div) DO UPDATE SET
      status = EXCLUDED.status, rcept_no = EXCLUDED.rcept_no, currency = EXCLUDED.currency, rows = EXCLUDED.rows,
      row_count = EXCLUDED.row_count, main_row_count = EXCLUDED.main_row_count,
      nonstandard_count = EXCLUDED.nonstandard_count, fetched_at = EXCLUDED.fetched_at,
      attempted_at = EXCLUDED.attempted_at, consecutive_failures = EXCLUDED.consecutive_failures,
      last_error_class = EXCLUDED.last_error_class, last_dart_status = EXCLUDED.last_dart_status,
      updated_at = EXCLUDED.updated_at
  `);
}

/** 결산일 출처용 주요계정 1행 (fin_key_account.period_end 만 화면에 쓰인다) */
async function seedPeriodEnd(
  db: Db,
  corp: string,
  year: number,
  fs: 'CFS' | 'OFS',
  periodEnd: string,
) {
  await db.execute(sql`
    INSERT INTO fin_key_account (corp_code, bsns_year, reprt_code, fs_div, account_key, sj_div, account_nm, ord,
                                 currency, rcept_no, thstrm_dt, period_end, thstrm_amount, updated_at)
    VALUES (${corp}, ${year}, '11011', ${fs}, 'total_assets', 'BS', '자산총계', 1, 'KRW', ${rceptOf(corp, year)},
            ${`${year}.12.31 현재`}, ${periodEnd}::date, 1, now())
    ON CONFLICT (corp_code, bsns_year, reprt_code, fs_div, account_key) DO NOTHING
  `);
}

/** 전체 재무제표 시드 (모든 시나리오). 호출 전에 resetStatusData 로 fin 테이블을 비운다 */
export async function seedFullStatements(db: Db, opts: { filing?: boolean } = {}): Promise<void> {
  // A: 연결 L, L-1 / B: 연결 L
  await seedSnapshot(db, { corp: F.A.code, year: L, fs: 'CFS', rows: rowsA() });
  await seedSnapshot(db, { corp: F.A.code, year: L - 1, fs: 'CFS', rows: rowsAPrev() });
  await seedSnapshot(db, { corp: F.B.code, year: L, fs: 'CFS', rows: rowsB() });
  // ECO: 연결은 DART 자료 없음, 별도는 있다 (기준 자동 → 별도로 표시)
  await seedSnapshot(db, { corp: F.ECO.code, year: L, fs: 'CFS', status: 'no_data' });
  await seedSnapshot(db, {
    corp: F.ECO.code,
    year: L,
    fs: 'OFS',
    rows: [
      row('BS', 'ifrs-full_Assets', '자산총계', '800000000000'),
      row('BS', 'ifrs-full_Equity', '자본총계', '500000000000'),
      row('IS', 'ifrs-full_Revenue', '매출액', '600000000000'),
    ],
  });
  // USD: 외화 연결 (통화 불일치 안내)
  await seedSnapshot(db, {
    corp: F.USD.code,
    year: L,
    fs: 'CFS',
    currency: 'USD',
    rows: [
      row('BS', 'ifrs-full_Assets', 'Total assets', '12000000000'),
      row('IS', 'ifrs-full_Revenue', 'Revenue', '6180000000'),
    ],
  });
  // NODATA: 연결·별도 모두 DART 에 자료 없음
  await seedSnapshot(db, { corp: F.NODATA.code, year: L, fs: 'CFS', status: 'no_data' });
  await seedSnapshot(db, { corp: F.NODATA.code, year: L, fs: 'OFS', status: 'no_data' });
  // FAILED: 연결 조회 실패 (관리자 전용 오류 분류), 별도는 없다
  await seedSnapshot(db, {
    corp: F.FAILED.code,
    year: L,
    fs: 'CFS',
    status: 'failed',
    failures: 3,
    errorClass: 'dart_020',
    dartStatus: '020',
  });
  // 결산일: A 는 12월 결산, B 는 값 없음(결산일 정보 없음)
  await seedPeriodEnd(db, F.A.code, L, 'CFS', `${L}-12-31`);
  // 엘앤에프 L 사업보고서는 공시 목록에 저장된 것으로 한다 (출처 링크 → /filings/{rceptNo}).
  // seedCompareData 가 같은 공시를 이미 넣는 화면 교차 시드(matrix)에서는 filing: false 로 건너뛴다
  if (opts.filing === false) return;
  await addFiling(db, {
    rceptNo: rceptOf(F.A.code, L),
    corpCode: F.A.code,
    corpName: F.A.name,
    reportNm: `사업보고서 (${L}.12)`,
    rceptDt: `${L + 1}-03-01`,
  });
}

/**
 * 회사 선택기 검색 대상으로 만든다 (#108). 검색은 fin_key_account 행이 있는 회사만 돌려준다 (ADR-088).
 * period_end 는 비워 두므로 전체 재무제표 화면의 결산일 표시("결산일 정보 없음")는 바뀌지 않는다.
 * seedFullStatements 에 넣지 않는 이유: 다른 스펙·매트릭스의 시드 상태를 바꾸지 않기 위해 선택기 시나리오에서만 부른다
 */
export async function seedSelectorSearchable(db: Db, corps: readonly string[]): Promise<void> {
  for (const corp of corps) {
    await db.execute(sql`
      INSERT INTO fin_key_account (corp_code, bsns_year, reprt_code, fs_div, account_key, sj_div, account_nm, ord,
                                   currency, rcept_no, thstrm_dt, period_end, thstrm_amount, updated_at)
      VALUES (${corp}, ${L}, '11011', 'CFS', 'total_assets', 'BS', '자산총계', 1, 'KRW', ${rceptOf(corp, L)},
              ${`${L}.12.31 현재`}, NULL, 1, now())
      ON CONFLICT (corp_code, bsns_year, reprt_code, fs_div, account_key) DO NOTHING
    `);
  }
}

/** 비신뢰 계정명(XSS) 스냅숏: XSS 회사(연결) 와 A 를 나란히 본다 */
export async function seedFullStatementXss(db: Db): Promise<void> {
  await seedSnapshot(db, {
    corp: F.XSS.code,
    year: L,
    fs: 'CFS',
    rows: [
      row('BS', 'ifrs-full_Assets', XSS_NAME, '1000000'),
      row('BS', NON_STD, `고유 ${XSS_NAME}`, '2000000'),
      row('BS', 'dart_Injected', XSS_NAME, '3000000'),
    ],
  });
  await seedSnapshot(db, { corp: F.A.code, year: L, fs: 'CFS', rows: rowsA() });
}

/** 조회 작업을 대기 상태로 넣는다 (이미 불러오는 중인 회사 점검용) */
export async function seedPendingJob(
  db: Db,
  corp: string,
  status: 'queued' | 'running' = 'queued',
) {
  if (status === 'running') {
    await db.execute(sql`
      INSERT INTO jobs (queue, status, dedupe_key, payload, locked_by, locked_until, attempts)
      VALUES ('fin.fetch_full', 'running', ${dedupeOf(corp)}, ${JSON.stringify({ corpCode: corp, reason: 'manual' })}::jsonb,
              'e2e-worker', now() + interval '10 minutes', 1)`);
    return;
  }
  await db.execute(sql`
    INSERT INTO jobs (queue, status, dedupe_key, payload)
    VALUES ('fin.fetch_full', 'queued', ${dedupeOf(corp)}, ${JSON.stringify({ corpCode: corp, reason: 'manual' })}::jsonb)`);
}

/** 조회 작업을 완료로 바꾼다 (워커가 끝난 상태 흉내) */
export async function finishJob(db: Db, corp: string): Promise<void> {
  await db.execute(sql`
    UPDATE jobs SET status = 'succeeded', locked_by = NULL, locked_until = NULL, finished_at = now()
    WHERE dedupe_key = ${dedupeOf(corp)} AND status IN ('queued', 'running')`);
}

export async function fullJobs(
  db: Db,
  corp?: string,
): Promise<Array<{ status: string; dedupe_key: string }>> {
  const r = await db.execute(
    corp
      ? sql`SELECT status, dedupe_key FROM jobs WHERE queue = 'fin.fetch_full' AND dedupe_key = ${dedupeOf(corp)} ORDER BY id`
      : sql`SELECT status, dedupe_key FROM jobs WHERE queue = 'fin.fetch_full' ORDER BY id`,
  );
  return r.rows as Array<{ status: string; dedupe_key: string }>;
}

export async function fullLedgerCount(db: Db): Promise<number> {
  const r = await db.execute(
    sql`SELECT count(*)::int AS n FROM api_call_ledger WHERE purpose = 'fin_full'`,
  );
  return Number((r.rows[0] as { n: number }).n);
}

/** 부수 효과 점검용: 전체 재무제표 테이블·작업·원장·감사 행 수 */
export async function fullSideEffectCounts(db: Db): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of [
    'jobs',
    'api_call_ledger',
    'llm_call',
    'admin_audit_log',
    'rate_limit_bucket',
    'fin_full_statement',
    'fin_raw_statement',
  ]) {
    const r = await db.execute(sql.raw(`SELECT count(*)::int AS n FROM ${t}`));
    out[t] = (r.rows[0] as { n: number }).n;
  }
  return out;
}

/** 방문자 HTML/RSC 에 나오면 안 되는 관리자 전용 문자열 (ADR-047) */
export const FULL_ADMIN_ONLY_STRINGS = [
  FULL_API,
  'full-fetch-',
  'full-admin-error',
  '최근 조회 오류',
  '전체 재무제표 불러오기',
  'dart_020',
  'OpenDART 오류 (상태 코드 020)',
] as const;

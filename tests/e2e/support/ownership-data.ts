// P4-M2 E2E 시드: 지분 현황(/ownership, /ownership/{corpCode}) 화면용 지분 데이터·관심 회사·공시·작업을 테스트 DB 에 직접 넣는다.
// 실제 OpenDART 호출 없음(워커도 띄우지 않는다). 마스터 회사(global-setup 의 데모 6곳 + 후보회사 14곳)를 재사용한다.
// 모든 수치는 정확 문자열로 시드한다 (보유 주식 수 2^53 초과 포함). 날짜는 서버와 같은 시스템 시계(KST)에서 상대값으로 만든다.
import { sql } from 'drizzle-orm';
import type { Db } from '../../../src/db/client';
import { C } from './compare-data';
import { CAND, FORMER, LNF, OUTSIDER, addFiling } from './feed-data';
import { OWN_ADMIN_ONLY, resetStatusData } from './status-data';
import { latestFullYear } from './years';

export const L = latestFullYear();
export const REFRESH_API = '/api/admin/ownership/refresh';
export const refreshDedupeOf = (corp: string) => `ownership.refresh:${corp}`;

/** 시나리오별 회사 (모두 global-setup 마스터에 있는 회사) */
export const O = {
  /** 관심 회사 1: 모든 구획에 데이터 (대량보유·정정 대체·D001·최대주주 현황·변동·주식 수·실패 항목) */
  FULL: { code: LNF.code, name: LNF.name },
  /** 관심 회사 2: 대량보유·최대주주 모두 no_data → "0건" */
  NODATA: { code: C.ECO_BM.code, name: C.ECO_BM.name },
  /** 관심 회사 3: 지분 데이터가 전혀 없음 → 안내 행, 관리자는 갱신 버튼 */
  EMPTY: { code: C.POSCO.code, name: C.POSCO.name },
  /** 관심 회사 4: 실패뿐 (관리자 전용 오류 분류 포함) → 최근 건수 "—" */
  FAILED: { code: C.NEG.code, name: C.NEG.name },
  /** 이전 관심 회사 + 지분 데이터 있음 → 이전 관심 회사 표에 나온다 */
  FORMER: { code: FORMER.code, name: FORMER.name },
  /** 이전 관심 회사 + 지분 데이터 없음 → 표에서 빠진다 */
  FORMER_EMPTY: { code: C.IPO.code, name: C.IPO.name },
  /** 한 번도 관심 회사가 아니었고 지분 데이터도 없음 */
  OUTSIDER: { code: OUTSIDER.code, name: OUTSIDER.name },
  /** P4-M3 차트: 한 번도 관심 회사가 아니지만 지분 데이터가 있다(화면·링크 대상). L-2·L 두 점과 L-1 모호(빈 칸) + 수식 문자 이름 */
  CHART: { code: CAND(10).code, name: CAND(10).name },
  /** P4-M3 차트: 한 해뿐이고 합계 지분율이 0 (한 점, 0 기준선) */
  SINGLE: { code: CAND(11).code, name: CAND(11).name },
  /** P4-M3 차트: 보고는 있지만 합계 행이 없어 그릴 점이 없다 (no_points) */
  NOPOINTS: { code: CAND(12).code, name: CAND(12).name },
} as const;

/** 수식으로 해석될 수 있는 보유자 이름·관계·비고 (CSV 중화 점검, ADR-108) */
export const HOSTILE = {
  name: '=HYPERLINK("http://evil.example","x")',
  relate: '@SUM(1)',
  rm: '+cmd|calc',
} as const;

/** CHART 회사의 추세 값 (정확 문자열, 보고된 자릿수 그대로). 사업연도 → 기말 합계 지분율 */
export const CHART_RATES = { oldest: '51.230', latest: '52.000' } as const;

/** 서버와 같은 KST 기준 'YYYY-MM-DD' (오늘 + offset 일) */
export function kstDay(offsetDays = 0): string {
  return new Date(Date.now() + 9 * 3_600_000 + offsetDays * 86_400_000).toISOString().slice(0, 10);
}
/** 'YYYY-MM-DD' → 화면 표기 'YYYY.MM.DD' */
export const dotted = (d: string) => d.replaceAll('-', '.');
const compact = (d: string) => d.replaceAll('-', '');

/** 대량보유 접수번호 (날짜 + 일련번호 6자리) */
export const majorNo = (day: string, serial: number) =>
  `${compact(day)}${String(900_000 + serial).padStart(6, '0')}`;

export const XSS =
  '<script>window.__xss=1</script><img src=x onerror=window.__xss=2><svg onload=window.__xss=3>';

/** 방문자 화면(HTML·RSC)에 나오면 안 되는 관리자 전용 문자열 (P4-9, ADR-047) */
export const OWN_VISITOR_FORBIDDEN: string[] = [
  REFRESH_API,
  'OwnershipRefreshButton',
  'ownership-refresh',
  '지금 갱신',
  'ownership-admin-hint',
  '상세 화면에서 지금 갱신할 수 있습니다',
  OWN_ADMIN_ONLY.errorClassA,
  OWN_ADMIN_ONLY.errorClassB,
  '실패 항목 (관리자 전용)',
  'ownership-failures',
];

const FETCHED_AT = () => new Date(Date.now() - 3_600_000).toISOString();

async function member(db: Db, corp: string, fromDaysAgo: number, toDaysAgo: number | null) {
  const now = Date.now();
  await db.execute(sql`
    INSERT INTO workspace_member (corp_code, effective_from, effective_to, backfill_status, created_by)
    VALUES (${corp}, ${new Date(now - fromDaysAgo * 86_400_000).toISOString()},
            ${toDaysAgo === null ? null : new Date(now - toDaysAgo * 86_400_000).toISOString()}, 'done', 'e2e')`);
}

async function sourceState(
  db: Db,
  corp: string,
  source: 'majorstock' | 'd001_list',
  status: 'ok' | 'no_data' | 'failed',
  admin: { errorClass?: string; dartStatus?: string; failures?: number } = {},
) {
  const at = FETCHED_AT();
  await db.execute(sql`
    INSERT INTO own_source_state (corp_code, source, status, row_count, fetched_at, attempted_at,
                                  consecutive_failures, last_error_class, last_dart_status, updated_at)
    VALUES (${corp}, ${source}, ${status}, 0, ${status === 'failed' ? null : at}, ${at},
            ${admin.failures ?? 0}, ${admin.errorClass ?? null}, ${admin.dartStatus ?? null}, ${at})`);
}

async function period(
  db: Db,
  o: {
    corp: string;
    source: 'hyslr' | 'hyslr_chg' | 'stock_tot';
    year: number;
    status?: 'ok' | 'no_data' | 'failed';
    errorClass?: string;
    dartStatus?: string;
  },
): Promise<string | null> {
  const status = o.status ?? 'ok';
  const at = FETCHED_AT();
  const rceptNo =
    status === 'ok'
      ? `${o.year + 1}0315${String(Number(o.corp) % 1_000_000).padStart(6, '0')}`
      : null;
  await db.execute(sql`
    INSERT INTO own_period_report (corp_code, source, bsns_year, reprt_code, status, rcept_no, stlm_dt, row_count,
                                   content_sha256, fetched_at, attempted_at, consecutive_failures,
                                   last_error_class, last_dart_status, updated_at)
    VALUES (${o.corp}, ${o.source}, ${o.year}, '11011', ${status}, ${rceptNo},
            ${status === 'ok' ? `${o.year}-12-31` : null}, 0, ${status === 'ok' ? 'a'.repeat(64) : null},
            ${status === 'failed' ? null : at}, ${at}, ${status === 'failed' ? 1 : 0},
            ${o.errorClass ?? null}, ${o.dartStatus ?? null}, ${at})`);
  return rceptNo;
}

async function holder(
  db: Db,
  o: {
    corp: string;
    year: number;
    seq: number;
    nm: string;
    relate?: string | null;
    stockKnd?: string | null;
    isTotal?: boolean;
    bsisCo?: string | null;
    bsisRt?: string | null;
    trmendCo?: string | null;
    trmendRt?: string | null;
    rm?: string | null;
  },
) {
  await db.execute(sql`
    INSERT INTO own_holder (corp_code, bsns_year, reprt_code, seq, rcept_no, nm, nm_key, relate, stock_knd, is_total,
                            bsis_posesn_stock_co, bsis_posesn_stock_qota_rt, trmend_posesn_stock_co,
                            trmend_posesn_stock_qota_rt, rm, raw)
    VALUES (${o.corp}, ${o.year}, '11011', ${o.seq}, ${`${o.year + 1}0315000001`}, ${o.nm}, ${o.nm},
            ${o.relate ?? null}, ${o.stockKnd === undefined ? '보통주' : o.stockKnd}, ${o.isTotal ?? false},
            ${o.bsisCo ?? null}::bigint, ${o.bsisRt ?? null}::numeric,
            ${o.trmendCo ?? null}::bigint, ${o.trmendRt ?? null}::numeric, ${o.rm ?? null}, '{}'::jsonb)`);
}

async function major(
  db: Db,
  o: {
    corp: string;
    rceptNo: string;
    rceptDt: string;
    repror: string;
    reprorKey?: string;
    reportTp?: string | null;
    stkqy?: string | null;
    stkqyIrds?: string | null;
    stkrt?: string | null;
    stkrtIrds?: string | null;
    reportResn?: string | null;
    superseded?: boolean;
  },
) {
  const at = FETCHED_AT();
  await db.execute(sql`
    INSERT INTO own_major_holding (corp_code, rcept_no, rcept_dt, report_tp, repror, repror_key, stkqy, stkqy_irds,
                                   stkrt, stkrt_irds, report_resn, raw, superseded_at, first_seen_at, updated_at)
    VALUES (${o.corp}, ${o.rceptNo}, ${o.rceptDt}, ${o.reportTp === undefined ? '일반' : o.reportTp},
            ${o.repror}, ${o.reprorKey ?? o.repror}, ${o.stkqy ?? null}::bigint, ${o.stkqyIrds ?? null}::bigint,
            ${o.stkrt ?? null}::numeric, ${o.stkrtIrds ?? null}::numeric, ${o.reportResn ?? null}, '{}'::jsonb,
            ${o.superseded ? at : null}, ${at}, ${at})`);
}

async function meta(
  db: Db,
  corp: string,
  rceptNo: string,
  rceptDt: string,
  reportNm: string,
  flrNm: string,
) {
  const at = FETCHED_AT();
  await db.execute(sql`
    INSERT INTO own_filing_meta (corp_code, rcept_no, rcept_dt, report_nm, base_report_nm, is_amendment, flr_nm,
                                 first_seen_at, updated_at)
    VALUES (${corp}, ${rceptNo}, ${rceptDt}, ${reportNm}, ${reportNm}, false, ${flrNm}, ${at}, ${at})`);
}

/** 식별 가능한 시드 값 (스펙의 기대값이 같은 상수를 쓴다) */
export const SEED = {
  /** 최근 5% 보고 (오늘 기준 일수 전). 최신순: M1, M2, M3, M4 */
  m1: { offset: -10, serial: 1, name: '주식회사 가나' },
  m2: { offset: -40, serial: 2, name: '(주)가나' },
  m3: { offset: -100, serial: 3, name: '가나다' },
  m4: { offset: -200, serial: 4, name: XSS },
  m5: { offset: -500, serial: 5, name: '오래된보고자' },
  superseded: { offset: -20, serial: 6, name: '대체된보고자' },
  metaRecent: { offset: -5, serial: 7 },
  /** 정정으로 대체된 보고의 접수번호로 또 올라온 D001 목록 행 (되살아나면 안 된다) */
  metaOfSuperseded: { offset: -20, serial: 6 },
  /** 2년 이전 */
  metaOld: { date: '2019-03-05', no: '20190305000001' },
  /** 2^53 초과 보유 주식 수 */
  bigShares: '12345678901234567',
  bigHolder: '9007199254740993',
  stockFiling: majorNo(kstDay(-10), 1),
} as const;

/** 지분 E2E 시드 전체 (관심 회사 6곳 포함). 이전 데이터는 비운다 */
export async function seedOwnershipE2E(db: Db): Promise<void> {
  await resetStatusData(db);
  await db.execute(sql`TRUNCATE TABLE workspace_member, filing, alert RESTART IDENTITY CASCADE`);
  // 관심 목록 순서: FULL → NODATA → EMPTY → FAILED (effective_from 오름차순)
  await member(db, O.FULL.code, 200, null);
  await member(db, O.NODATA.code, 190, null);
  await member(db, O.EMPTY.code, 180, null);
  await member(db, O.FAILED.code, 170, null);
  await member(db, O.FORMER.code, 300, 30);
  await member(db, O.FORMER_EMPTY.code, 300, 20);
  await seedOwnershipRows(db);
}

/**
 * 지분 표 행과 저장된 공시만 시드한다 (관심 회사·기존 데이터는 건드리지 않는다: 교차 화면 매트릭스가 쓴다).
 * 매트릭스는 FULL·NODATA·EMPTY·FAILED 네 회사를 관심 회사로 이미 가지고 있다
 */
export async function seedOwnershipRows(db: Db): Promise<void> {
  // ── FULL ───────────────────────────────────────────────────────────
  const f = O.FULL.code;
  await sourceState(db, f, 'majorstock', 'ok');
  await sourceState(db, f, 'd001_list', 'ok');
  // 최대주주 현황 L (합계 행 2개: 보통주·우선주), L-1 (합계 행 없음), L-2 (실패: 관리자 전용 오류)
  const hyslrNo = await period(db, { corp: f, source: 'hyslr', year: L });
  await holder(db, {
    corp: f,
    year: L,
    seq: 0,
    nm: '홍길동',
    relate: '본인',
    bsisCo: '1000000',
    bsisRt: '10.500',
    trmendCo: '1100000',
    trmendRt: '11.250',
    rm: '-',
  });
  await holder(db, {
    corp: f,
    year: L,
    seq: 1,
    nm: XSS,
    relate: XSS,
    bsisCo: SEED.bigHolder,
    bsisRt: '9.000',
    trmendCo: SEED.bigHolder,
    trmendRt: '9.000',
    rm: XSS,
  });
  await holder(db, {
    corp: f,
    year: L,
    seq: 2,
    nm: '계',
    stockKnd: '보통주',
    isTotal: true,
    bsisCo: '2000000',
    bsisRt: '19.500',
    trmendCo: '2100000',
    trmendRt: '20.250',
  });
  await holder(db, {
    corp: f,
    year: L,
    seq: 3,
    nm: '계',
    stockKnd: '우선주',
    isTotal: true,
    bsisCo: '10',
    bsisRt: '0.000',
    trmendCo: '0',
    trmendRt: '-0.000',
  });
  await period(db, { corp: f, source: 'hyslr', year: L - 1 });
  await holder(db, {
    corp: f,
    year: L - 1,
    seq: 0,
    nm: '홍길동',
    relate: '본인',
    bsisCo: '900000',
    bsisRt: '9.500',
    trmendCo: null,
    trmendRt: null,
  });
  await period(db, {
    corp: f,
    source: 'hyslr',
    year: L - 2,
    status: 'failed',
    errorClass: OWN_ADMIN_ONLY.errorClassA,
  });
  // 변동 L (1행), L-1 no_data
  await period(db, { corp: f, source: 'hyslr_chg', year: L });
  await db.execute(sql`
    INSERT INTO own_holder_change (corp_code, bsns_year, reprt_code, seq, rcept_no, change_on, mxmm_shrholdr_nm,
                                   posesn_stock_co, qota_rt, change_cause, rm, raw)
    VALUES (${f}, ${L}, '11011', 0, ${`${L + 1}0315000001`}, ${`${L}-06-01`}, '변동대주주', 2000000::bigint,
            12.5::numeric, '장내매수', NULL, '{}'::jsonb)`);
  await period(db, { corp: f, source: 'hyslr_chg', year: L - 1, status: 'no_data' });
  // 주식 수 L (2행), L-1 실패 (관리자 전용 오류 + 상태 코드)
  await period(db, { corp: f, source: 'stock_tot', year: L });
  for (const [seq, se] of [
    [0, '보통주'],
    [1, '합계'],
  ] as const) {
    await db.execute(sql`
      INSERT INTO own_share_total (corp_code, bsns_year, reprt_code, seq, rcept_no, se, isu_stock_totqy,
                                   now_to_isu_stock_totqy, istc_totqy, tesstk_co, distb_stock_co, raw)
      VALUES (${f}, ${L}, '11011', ${seq}, ${`${L + 1}0315000002`}, ${se}, 100000000::bigint, 10000000::bigint,
              ${SEED.bigHolder}::bigint, 0::bigint, 9500000::bigint, '{}'::jsonb)`);
  }
  await period(db, {
    corp: f,
    source: 'stock_tot',
    year: L - 1,
    status: 'failed',
    errorClass: OWN_ADMIN_ONLY.errorClassB,
    dartStatus: OWN_ADMIN_ONLY.dartStatusB,
  });

  // 대량보유: 최근 365일 안 4건(M1~M4), 그 밖 1건(M5), 정정 대체 1건
  const d = (offset: number) => kstDay(offset);
  await major(db, {
    corp: f,
    rceptNo: majorNo(d(SEED.m1.offset), SEED.m1.serial),
    rceptDt: d(SEED.m1.offset),
    repror: SEED.m1.name,
    reprorKey: '(주)가나',
    stkqy: SEED.bigShares,
    stkqyIrds: '-10000',
    stkrt: '5.250',
    stkrtIrds: '-0.50',
    reportResn: '단순 투자 목적',
  });
  await major(db, {
    corp: f,
    rceptNo: majorNo(d(SEED.m2.offset), SEED.m2.serial),
    rceptDt: d(SEED.m2.offset),
    repror: SEED.m2.name,
    reprorKey: '(주)가나',
    reportTp: '약식',
    stkqy: '1000',
    stkqyIrds: '500',
    stkrt: '4.750',
    stkrtIrds: '0.25',
    reportResn: '장내매수',
  });
  await major(db, {
    corp: f,
    rceptNo: majorNo(d(SEED.m3.offset), SEED.m3.serial),
    rceptDt: d(SEED.m3.offset),
    repror: SEED.m3.name,
    reprorKey: '가나다',
    stkqy: null,
    stkqyIrds: null,
    stkrt: null,
    stkrtIrds: null,
    reportResn: null,
    reportTp: null,
  });
  await major(db, {
    corp: f,
    rceptNo: majorNo(d(SEED.m4.offset), SEED.m4.serial),
    rceptDt: d(SEED.m4.offset),
    repror: SEED.m4.name,
    reprorKey: 'xss-key',
    stkqy: '2000',
    stkqyIrds: '0',
    stkrt: '1.000',
    stkrtIrds: '0.00',
    reportResn: XSS,
  });
  await major(db, {
    corp: f,
    rceptNo: majorNo(d(SEED.m5.offset), SEED.m5.serial),
    rceptDt: d(SEED.m5.offset),
    repror: SEED.m5.name,
    stkqy: '3000',
    stkqyIrds: '1',
    stkrt: '0.500',
    stkrtIrds: '0.01',
  });
  await major(db, {
    corp: f,
    rceptNo: majorNo(d(SEED.superseded.offset), SEED.superseded.serial),
    rceptDt: d(SEED.superseded.offset),
    repror: SEED.superseded.name,
    stkqy: '777',
    superseded: true,
  });
  // D001 목록: 수치 없는 최근 보고, 2년 이전 보고, 그리고 정정으로 대체된 대량보유 보고의 접수번호(숨겨져야 한다)
  await meta(
    db,
    f,
    majorNo(d(SEED.metaRecent.offset), SEED.metaRecent.serial),
    d(SEED.metaRecent.offset),
    '주식등의대량보유상황보고서(일반)',
    '목록제출인',
  );
  await meta(
    db,
    f,
    SEED.metaOld.no,
    SEED.metaOld.date,
    '주식등의대량보유상황보고서(약식)',
    '옛제출인',
  );
  await meta(
    db,
    f,
    majorNo(d(SEED.metaOfSuperseded.offset), SEED.metaOfSuperseded.serial),
    d(SEED.metaOfSuperseded.offset),
    '주식등의대량보유상황보고서(일반)',
    '되살아나면안됨',
  );
  // M1 의 접수번호는 공시 목록에 저장되어 있다 → 출처 링크가 앱 안(/filings/…)
  await addFiling(db, {
    rceptNo: SEED.stockFiling,
    corpCode: f,
    corpName: O.FULL.name,
    reportNm: '주식등의대량보유상황보고서(일반)',
    rceptDt: d(SEED.m1.offset),
  });
  // 최대주주 현황 L 의 접수번호도 저장된 공시 (요약 표 링크가 앱 안)
  await addFiling(db, {
    rceptNo: hyslrNo!,
    corpCode: f,
    corpName: O.FULL.name,
    reportNm: `사업보고서 (${L}.12)`,
    rceptDt: `${L + 1}-03-15`,
  });

  // ── CHART (P4-M3: 추세 차트·CSV·링크, 한 번도 관심 회사가 아니지만 지분 데이터가 있다) ──
  const ch = O.CHART.code;
  await sourceState(db, ch, 'majorstock', 'ok');
  await period(db, { corp: ch, source: 'hyslr', year: L });
  await holder(db, {
    corp: ch,
    year: L,
    seq: 0,
    nm: HOSTILE.name,
    relate: HOSTILE.relate,
    bsisCo: SEED.bigHolder,
    bsisRt: '9.000',
    trmendCo: SEED.bigHolder,
    trmendRt: '9.000',
    rm: HOSTILE.rm,
  });
  await holder(db, {
    corp: ch,
    year: L,
    seq: 1,
    nm: '계',
    stockKnd: '보통주',
    isTotal: true,
    bsisCo: '1',
    bsisRt: '50.000',
    trmendCo: '2',
    trmendRt: CHART_RATES.latest,
  });
  // L-1: 보통주 합계 행이 둘 → 하나를 고를 수 없다 (빈 칸, 선이 끊긴다)
  await period(db, { corp: ch, source: 'hyslr', year: L - 1 });
  for (const [seq, rate] of [
    [0, '10.000'],
    [1, '12.000'],
  ] as const) {
    await holder(db, {
      corp: ch,
      year: L - 1,
      seq,
      nm: '계',
      stockKnd: '보통주',
      isTotal: true,
      trmendCo: '3',
      trmendRt: rate,
    });
  }
  await period(db, { corp: ch, source: 'hyslr', year: L - 2 });
  await holder(db, {
    corp: ch,
    year: L - 2,
    seq: 0,
    nm: '계',
    stockKnd: '보통주',
    isTotal: true,
    bsisCo: '1',
    bsisRt: '50.000',
    trmendCo: '4',
    trmendRt: CHART_RATES.oldest,
  });

  // ── SINGLE (한 해, 합계 지분율 0) ───────────────────────────────────
  await sourceState(db, O.SINGLE.code, 'majorstock', 'ok');
  await period(db, { corp: O.SINGLE.code, source: 'hyslr', year: L });
  await holder(db, {
    corp: O.SINGLE.code,
    year: L,
    seq: 0,
    nm: '계',
    stockKnd: '보통주',
    isTotal: true,
    bsisCo: '0',
    bsisRt: '0.00',
    trmendCo: '0',
    trmendRt: '-0.00',
  });

  // ── NOPOINTS (합계 행 없음 → 그릴 점이 없다) ─────────────────────────
  await sourceState(db, O.NOPOINTS.code, 'majorstock', 'ok');
  await period(db, { corp: O.NOPOINTS.code, source: 'hyslr', year: L });
  await holder(db, {
    corp: O.NOPOINTS.code,
    year: L,
    seq: 0,
    nm: '개인주주',
    bsisCo: '10',
    bsisRt: '1.000',
    trmendCo: '10',
    trmendRt: '1.000',
  });

  // ── NODATA ─────────────────────────────────────────────────────────
  await sourceState(db, O.NODATA.code, 'majorstock', 'no_data');
  await period(db, { corp: O.NODATA.code, source: 'hyslr', year: L, status: 'no_data' });

  // ── FAILED (관리자 전용 값 포함) ──────────────────────────────────
  await sourceState(db, O.FAILED.code, 'majorstock', 'failed', {
    errorClass: OWN_ADMIN_ONLY.errorClassA,
    dartStatus: '020',
    failures: 3,
  });
  await period(db, {
    corp: O.FAILED.code,
    source: 'stock_tot',
    year: L,
    status: 'failed',
    errorClass: OWN_ADMIN_ONLY.errorClassB,
    dartStatus: OWN_ADMIN_ONLY.dartStatusB,
  });

  // ── FORMER (이전 관심 회사, 자료 있음) ─────────────────────────────
  const fo = O.FORMER.code;
  await sourceState(db, fo, 'majorstock', 'ok');
  await period(db, { corp: fo, source: 'hyslr', year: L });
  await holder(db, {
    corp: fo,
    year: L,
    seq: 0,
    nm: '이전회사주주',
    relate: '본인',
    bsisCo: '500',
    bsisRt: '5.000',
    trmendCo: '600',
    trmendRt: '6.000',
  });
  await holder(db, {
    corp: fo,
    year: L,
    seq: 1,
    nm: '계',
    stockKnd: '보통주',
    isTotal: true,
    bsisCo: '500',
    bsisRt: '5.000',
    trmendCo: '600',
    trmendRt: '6.000',
  });
  await major(db, {
    corp: fo,
    rceptNo: majorNo(d(-30), 20),
    rceptDt: d(-30),
    repror: '이전회사보고자',
    stkqy: '4000',
    stkqyIrds: '100',
    stkrt: '7.000',
    stkrtIrds: '0.10',
    reportResn: '신규 보유',
  });
}

/** 부수 효과 점검용: 작업·원장·LLM·감사·상한 버킷과 지분 표 7개의 행 수 */
export async function ownershipSideEffectCounts(db: Db): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of [
    'jobs',
    'api_call_ledger',
    'llm_call',
    'admin_audit_log',
    'rate_limit_bucket',
    'own_source_state',
    'own_major_holding',
    'own_filing_meta',
    'own_period_report',
    'own_holder',
    'own_holder_change',
    'own_share_total',
  ]) {
    const r = await db.execute(sql.raw(`SELECT count(*)::int AS n FROM ${t}`));
    out[t] = (r.rows[0] as { n: number }).n;
  }
  return out;
}

/** ownership.refresh 작업 (회사별 또는 전체) */
export async function refreshJobs(
  db: Db,
  corp?: string,
): Promise<Array<{ status: string; dedupe_key: string }>> {
  const r = await db.execute(
    corp
      ? sql`SELECT status, dedupe_key FROM jobs WHERE queue = 'ownership.refresh' AND dedupe_key = ${refreshDedupeOf(corp)} ORDER BY id`
      : sql`SELECT status, dedupe_key FROM jobs WHERE queue = 'ownership.refresh' ORDER BY id`,
  );
  return r.rows as Array<{ status: string; dedupe_key: string }>;
}

export async function seedRefreshPending(
  db: Db,
  corp: string,
  status: 'queued' | 'running' = 'queued',
) {
  if (status === 'running') {
    await db.execute(sql`
      INSERT INTO jobs (queue, status, dedupe_key, payload, locked_by, locked_until, attempts)
      VALUES ('ownership.refresh', 'running', ${refreshDedupeOf(corp)}, ${JSON.stringify({ corpCode: corp, reason: 'manual' })}::jsonb,
              'e2e-worker', now() + interval '10 minutes', 1)`);
    return;
  }
  await db.execute(sql`
    INSERT INTO jobs (queue, status, dedupe_key, payload)
    VALUES ('ownership.refresh', 'queued', ${refreshDedupeOf(corp)}, ${JSON.stringify({ corpCode: corp, reason: 'manual' })}::jsonb)`);
}

/** 갱신 작업을 완료로 바꾼다 (워커가 끝난 상태 흉내) */
export async function finishRefreshJob(db: Db, corp: string): Promise<void> {
  await db.execute(sql`
    UPDATE jobs SET status = 'succeeded', locked_by = NULL, locked_until = NULL, finished_at = now()
    WHERE dedupe_key = ${refreshDedupeOf(corp)} AND status IN ('queued', 'running')`);
}

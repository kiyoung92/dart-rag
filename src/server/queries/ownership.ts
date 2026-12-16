// 읽기 모델: 지분 현황 (/ownership, /ownership/{corpCode}, P4-M2).
// - DB 만 읽는다. 쓰기·외부 호출·src/core/ownership import 없음 (P4-10)
// - 모든 SELECT 를 한 스냅숏(REPEATABLE READ 읽기 전용)에서 읽는다 (ADR-099). db 를 넘기면(테스트·호출자 트랜잭션)
//   그 연결에서 순서대로 실행한다
// - 관리자 진단(last_error_class·last_dart_status·consecutive_failures)과 raw·content_sha256 은 선택하지 않는다
//   (방문자·관리자 모두, 진단은 /status 에만 있다. ADR-047, P4-9)
// - 주식 수(bigint)·지분율(numeric)은 ::text 로 읽어 문자열로만 넘긴다 (ADR-121). 날짜는 'YYYY-MM-DD' 문자열
// - 대량보유 보고는 정정으로 대체되지 않은 행(superseded_at IS NULL)만 보인다 (ADR-120). D001 목록 행은
//   대량보유 보고에 (대체 여부와 상관없이) 없는 접수번호만 읽는다 (대체된 원본이 목록 행으로 되살아나지 않게)
// - 모든 조회는 corp_code 로 시작하는 PK 접두·filing PK·jobs_dedupe_key_active_uq 로 찾는다
// - 출처: 저장된 공시면 '/filings/{rceptNo}', 아니면 DART 원문 뷰어 URL (P4-13)

import 'server-only';
import { sql, type SQL } from 'drizzle-orm';
import type { DbOrTx } from '@/db/client';
import { addKstDays, toKstDate } from '@/core/shared/kst';
import { isCorpCode } from '@/lib/compare-query';
import { dartViewerUrl } from '@/lib/dart-viewer';
import {
  isOwnCorpSource,
  isOwnPeriodSource,
  OWN_STATUSES,
  OWNERSHIP_REPRT_CODE,
  ownershipRefreshDedupeKey,
  type OwnStatus,
} from '@/lib/ownership';
import {
  OWNERSHIP_FORMER_LIMIT,
  OWNERSHIP_RECENT_DAYS,
  OWNERSHIP_TIMELINE_LIMIT,
  type OwnershipChangeRowDTO,
  type OwnershipCorpSourceStateDTO,
  type OwnershipDetailDTO,
  type OwnershipHolderRowDTO,
  type OwnershipLatestHyslrDTO,
  type OwnershipMajorRowDTO,
  type OwnershipMetaRowDTO,
  type OwnershipOverviewCompanyDTO,
  type OwnershipOverviewDTO,
  type OwnershipPeriodReportDTO,
  type OwnershipShareTotalRowDTO,
  type OwnershipSourceRefDTO,
  type OwnershipTotalCandidate,
} from '@/lib/ownership-view';
import { getServerDeps } from '../deps';

/** 최근 5% 보고 건수 경계 (KST 날짜). rcept_dt > 이 값 이면 오늘 포함 최근 OWNERSHIP_RECENT_DAYS 일 */
export function ownershipRecentCutoff(now: Date): string {
  return addKstDays(toKstDate(now), -OWNERSHIP_RECENT_DAYS);
}

const ROW_FETCH_LIMIT = OWNERSHIP_TIMELINE_LIMIT + 1;

/**
 * 지분 현황 화면이 있는지 (P4-28 링크 표시 조건, SQL 불리언 식).
 * buildOwnershipDetailView 가 ok 를 돌려주는 조건과 같다: 회사가 있고 그리고
 * (지금 관심 회사 OR own_source_state 행이 있음 OR 사업보고서(11011) own_period_report 행이 있음).
 * corpExpr 는 회사 코드 SQL 식(예: f.corp_code). 별칭은 oc·owm·oss·opr 만 쓴다 (알림 목록의 a0 계획 고정 테스트와 겹치지 않게).
 * workspace_member_active_corp_uq(부분 고유 인덱스)·own_source_state·own_period_report PK 접두로 찾는다.
 * corpPresentExpr: 호출부가 이미 corp 를 LEFT JOIN 했으면 그 행의 존재 식(예: c.corp_code IS NOT NULL)을 넘긴다.
 *   corp PK 라 LEFT JOIN 은 0·1행이므로 결과는 EXISTS 와 같고, 알림 목록에서 corp 전체 해시 서브플랜을 피한다.
 *   넘기지 않으면 corp 를 EXISTS 로 찾는다 (조인 없는 호출부의 안전한 기본값)
 */
export function ownershipAvailableSql(corpExpr: SQL, corpPresentExpr?: SQL): SQL {
  const corpPresent =
    corpPresentExpr ?? sql`EXISTS (SELECT 1 FROM corp oc WHERE oc.corp_code = ${corpExpr})`;
  return sql`(
    ${corpPresent}
    AND (
      EXISTS (
        SELECT 1 FROM workspace_member owm
        WHERE owm.corp_code = ${corpExpr} AND owm.effective_to IS NULL
      )
      OR EXISTS (SELECT 1 FROM own_source_state oss WHERE oss.corp_code = ${corpExpr})
      OR EXISTS (
        SELECT 1 FROM own_period_report opr
        WHERE opr.corp_code = ${corpExpr} AND opr.reprt_code = ${OWNERSHIP_REPRT_CODE}
      )
    )
  )`;
}

function isOwnStatus(v: unknown): v is OwnStatus {
  return typeof v === 'string' && (OWN_STATUSES as readonly string[]).includes(v);
}

function toIso(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** 텍스트 열: null 은 null, 나머지는 문자열 그대로 */
function str(v: unknown): string | null {
  return v === null || v === undefined ? null : String(v);
}

/** char 열(공백 채움) 정리 */
function trimmed(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const t = String(v).trim();
  return t === '' ? null : t;
}

function toInt(v: unknown): number {
  return Number(v);
}

/** 출처 공시: 저장된 공시면 내부 화면, 아니면 DART 원문 뷰어 */
function filingRef(
  rceptNo: string,
  filingStored: boolean,
  template: string,
): OwnershipSourceRefDTO {
  return filingStored
    ? { rceptNo, href: `/filings/${rceptNo}`, kind: 'filing' }
    : { rceptNo, href: dartViewerUrl(template, rceptNo), kind: 'dart' };
}

function sourceRef(
  rceptNo: string | null,
  filingStored: boolean,
  template: string,
): OwnershipSourceRefDTO | null {
  return rceptNo === null ? null : filingRef(rceptNo, filingStored, template);
}

function runReadOnly<T>(db: DbOrTx | undefined, fn: (d: DbOrTx) => Promise<T>): Promise<T> {
  if (db) return fn(db);
  return getServerDeps().db.transaction((tx) => fn(tx), {
    isolationLevel: 'repeatable read',
    accessMode: 'read only',
  });
}

async function readPendingCodes(d: DbOrTx, codes: readonly string[]): Promise<Set<string>> {
  if (codes.length === 0) return new Set();
  const keys = codes.map(ownershipRefreshDedupeKey);
  const res = await d.execute(sql`
    SELECT dedupe_key FROM jobs
    WHERE dedupe_key = ANY(${sql.param(keys)}::text[])
      AND status IN ('queued', 'running')
  `);
  const pending = new Set((res.rows as Array<{ dedupe_key: string }>).map((r) => r.dedupe_key));
  return new Set(codes.filter((c) => pending.has(ownershipRefreshDedupeKey(c))));
}

// ─── 목록 ────────────────────────────────────────────────────────────────

interface CorpRow {
  corp_code: string;
  corp_name: string;
  stock_code: string | null;
}

/** 목록 화면 원시 데이터 (RSC 에서 호출). 화면용 뷰 모델은 buildOwnershipOverviewView 로 만든다 */
export async function getOwnershipOverview(db?: DbOrTx): Promise<OwnershipOverviewDTO> {
  return runReadOnly(db, readOwnershipOverview);
}

async function readOwnershipOverview(d: DbOrTx): Promise<OwnershipOverviewDTO> {
  const deps = getServerDeps();
  const template = deps.commonEnv().DART_VIEWER_URL_TEMPLATE;
  const now = deps.clock.now();
  const asOfDate = toKstDate(now);
  const recentCutoff = ownershipRecentCutoff(now);

  // 1. 관심 회사 (관심 목록 순서, P4-11)
  const activeRes = await d.execute(sql`
    SELECT c.corp_code, c.corp_name, c.stock_code
    FROM workspace_member wm
    JOIN corp c ON c.corp_code = wm.corp_code
    WHERE wm.effective_to IS NULL
    ORDER BY wm.effective_from, wm.id
  `);
  const activeRows = activeRes.rows as unknown as CorpRow[];

  // 2. 지분 데이터가 있는 이전 관심 회사 (해제 시각 내림차순, P4-25)
  const formerRes = await d.execute(sql`
    SELECT c.corp_code, c.corp_name, c.stock_code, max(wm.effective_to) AS last_to
    FROM workspace_member wm
    JOIN corp c ON c.corp_code = wm.corp_code
    WHERE NOT EXISTS (
            SELECT 1 FROM workspace_member a
            WHERE a.corp_code = wm.corp_code AND a.effective_to IS NULL
          )
      AND (
        EXISTS (SELECT 1 FROM own_source_state s WHERE s.corp_code = wm.corp_code)
        OR EXISTS (SELECT 1 FROM own_period_report p WHERE p.corp_code = wm.corp_code)
      )
    GROUP BY c.corp_code, c.corp_name, c.stock_code
    ORDER BY last_to DESC, c.corp_code
    LIMIT ${OWNERSHIP_FORMER_LIMIT}
  `);
  const formerRows = formerRes.rows as unknown as CorpRow[];

  const seen = new Set<string>();
  const codes: string[] = [];
  for (const r of [...activeRows, ...formerRows]) {
    const code = String(r.corp_code);
    if (!seen.has(code)) {
      seen.add(code);
      codes.push(code);
    }
  }
  if (codes.length === 0) return { asOfDate, recentCutoff, active: [], former: [] };
  const codesParam = sql`${sql.param(codes)}::char(8)[]`;

  // 3. 회사별 가장 최근 ok 최대주주 현황(사업보고서) 머리 + 출처 공시 저장 여부
  const latestRes = await d.execute(sql`
    SELECT DISTINCT ON (p.corp_code)
           p.corp_code, p.bsns_year, p.rcept_no, p.stlm_dt::text AS stlm_dt,
           (p.rcept_no IS NOT NULL AND EXISTS (
             SELECT 1 FROM filing f WHERE f.rcept_no = p.rcept_no
           )) AS filing_stored
    FROM own_period_report p
    WHERE p.corp_code = ANY(${codesParam})
      AND p.source = 'hyslr'
      AND p.reprt_code = ${OWNERSHIP_REPRT_CODE}
      AND p.status = 'ok'
    ORDER BY p.corp_code, p.bsns_year DESC
  `);
  const latest = new Map<string, OwnershipLatestHyslrDTO>();
  for (const r of latestRes.rows as Array<{
    corp_code: string;
    bsns_year: number | string;
    rcept_no: string | null;
    stlm_dt: string | null;
    filing_stored: boolean;
  }>) {
    latest.set(String(r.corp_code), {
      bsnsYear: toInt(r.bsns_year),
      stlmDt: str(r.stlm_dt),
      link: sourceRef(trimmed(r.rcept_no), Boolean(r.filing_stored), template),
      totals: [],
    });
  }

  // 4. 그 보고서들의 합계(계) 행 (PK 접두 조회)
  if (latest.size > 0) {
    const keyCorps = [...latest.keys()];
    const keyYears = keyCorps.map((c) => latest.get(c)?.bsnsYear ?? 0);
    const totalRes = await d.execute(sql`
      SELECT h.corp_code, h.stock_knd,
             h.bsis_posesn_stock_qota_rt::text AS bsis_rate,
             h.trmend_posesn_stock_qota_rt::text AS trmend_rate
      FROM unnest(${sql.param(keyCorps)}::char(8)[], ${sql.param(keyYears)}::smallint[])
             AS k(corp_code, bsns_year)
      JOIN own_holder h
        ON h.corp_code = k.corp_code
       AND h.bsns_year = k.bsns_year
       AND h.reprt_code = ${OWNERSHIP_REPRT_CODE}
      WHERE h.is_total
      ORDER BY h.corp_code, h.seq
    `);
    for (const r of totalRes.rows as Array<{
      corp_code: string;
      stock_knd: string | null;
      bsis_rate: string | null;
      trmend_rate: string | null;
    }>) {
      const row: OwnershipTotalCandidate = {
        stockKnd: str(r.stock_knd),
        bsisRate: str(r.bsis_rate),
        trmendRate: str(r.trmend_rate),
      };
      latest.get(String(r.corp_code))?.totals.push(row);
    }
  }

  // 5. 대량보유 보고 집계 (정정으로 대체되지 않은 행만)
  const majorRes = await d.execute(sql`
    SELECT corp_code,
           count(*) FILTER (WHERE rcept_dt > ${recentCutoff}::date)::int AS recent_count,
           max(rcept_dt)::text AS latest_dt
    FROM own_major_holding
    WHERE corp_code = ANY(${codesParam})
      AND superseded_at IS NULL
    GROUP BY corp_code
  `);
  const majorAgg = new Map<string, { recent: number; latestDt: string | null }>();
  for (const r of majorRes.rows as Array<{
    corp_code: string;
    recent_count: number | string;
    latest_dt: string | null;
  }>) {
    majorAgg.set(String(r.corp_code), {
      recent: toInt(r.recent_count),
      latestDt: str(r.latest_dt),
    });
  }

  // 6. 출처 상태 (회사 단위) + 기간 단위 머리 존재 여부
  const stateRes = await d.execute(sql`
    SELECT corp_code, source, status
    FROM own_source_state
    WHERE corp_code = ANY(${codesParam})
  `);
  const majorStatus = new Map<string, OwnStatus>();
  const withData = new Set<string>();
  for (const r of stateRes.rows as Array<{ corp_code: string; source: string; status: string }>) {
    const code = String(r.corp_code);
    withData.add(code);
    if (r.source === 'majorstock' && isOwnStatus(r.status)) majorStatus.set(code, r.status);
  }
  const periodRes = await d.execute(sql`
    SELECT k.corp_code
    FROM unnest(${codesParam}) AS k(corp_code)
    WHERE EXISTS (SELECT 1 FROM own_period_report p WHERE p.corp_code = k.corp_code)
  `);
  for (const r of periodRes.rows as Array<{ corp_code: string }>) {
    withData.add(String(r.corp_code));
  }

  // 7. 대기·실행 중인 갱신 작업
  const pending = await readPendingCodes(d, codes);

  const toCompany = (r: CorpRow, isWatched: boolean): OwnershipOverviewCompanyDTO => {
    const code = String(r.corp_code);
    const agg = majorAgg.get(code);
    return {
      corpCode: code,
      corpName: String(r.corp_name),
      stockCode: trimmed(r.stock_code),
      isWatched,
      pending: pending.has(code),
      hasAnyData: withData.has(code),
      majorstockStatus: majorStatus.get(code) ?? null,
      latestHyslr: latest.get(code) ?? null,
      recentMajorCount: agg?.recent ?? 0,
      latestMajorDt: agg?.latestDt ?? null,
    };
  };

  return {
    asOfDate,
    recentCutoff,
    active: activeRows.map((r) => toCompany(r, true)),
    former: formerRows.map((r) => toCompany(r, false)),
  };
}

// ─── 상세 ────────────────────────────────────────────────────────────────

/**
 * 회사별 상세 원시 데이터 (RSC 에서 호출). 화면용 뷰 모델은 buildOwnershipDetailView 로 만든다.
 * corpCode 가 8자리 숫자가 아니면 조회하지 않고 invalid, 회사가 없으면 unknown
 */
export async function getOwnershipDetail(
  corpCode: string,
  db?: DbOrTx,
): Promise<OwnershipDetailDTO> {
  if (!isCorpCode(corpCode)) return { kind: 'invalid' };
  return runReadOnly(db, (d) => readOwnershipDetail(d, corpCode));
}

async function readOwnershipDetail(d: DbOrTx, corpCode: string): Promise<OwnershipDetailDTO> {
  const deps = getServerDeps();
  const template = deps.commonEnv().DART_VIEWER_URL_TEMPLATE;
  const now = deps.clock.now();
  const asOfDate = toKstDate(now);
  const recentCutoff = ownershipRecentCutoff(now);

  // 1. 회사 + 관심 회사 여부(현재·이력)
  const corpRes = await d.execute(sql`
    SELECT c.corp_code, c.corp_name, c.stock_code,
           EXISTS (
             SELECT 1 FROM workspace_member wm
             WHERE wm.corp_code = c.corp_code AND wm.effective_to IS NULL
           ) AS is_watched,
           EXISTS (
             SELECT 1 FROM workspace_member wm WHERE wm.corp_code = c.corp_code
           ) AS was_watched
    FROM corp c
    WHERE c.corp_code = ${corpCode}
  `);
  const corpRow = (
    corpRes.rows as unknown as Array<CorpRow & { is_watched: boolean; was_watched: boolean }>
  )[0];
  if (corpRow === undefined) return { kind: 'unknown', corpCode };

  // 2. 출처 상태 (진단 열 제외)
  const stateRes = await d.execute(sql`
    SELECT source, status, fetched_at
    FROM own_source_state
    WHERE corp_code = ${corpCode}
    ORDER BY source
  `);
  const sourceStates: OwnershipCorpSourceStateDTO[] = [];
  for (const r of stateRes.rows as Array<{
    source: string;
    status: string;
    fetched_at: Date | string | null;
  }>) {
    if (!isOwnCorpSource(r.source) || !isOwnStatus(r.status)) continue;
    sourceStates.push({ source: r.source, status: r.status, fetchedAt: toIso(r.fetched_at) });
  }

  const periodRes = await d.execute(sql`
    SELECT p.source, p.bsns_year, p.status, p.rcept_no, p.stlm_dt::text AS stlm_dt, p.fetched_at,
           (p.rcept_no IS NOT NULL AND EXISTS (
             SELECT 1 FROM filing f WHERE f.rcept_no = p.rcept_no
           )) AS filing_stored
    FROM own_period_report p
    WHERE p.corp_code = ${corpCode}
      AND p.reprt_code = ${OWNERSHIP_REPRT_CODE}
    ORDER BY p.source, p.bsns_year DESC
  `);
  const periodReports: OwnershipPeriodReportDTO[] = [];
  for (const r of periodRes.rows as Array<{
    source: string;
    bsns_year: number | string;
    status: string;
    rcept_no: string | null;
    stlm_dt: string | null;
    fetched_at: Date | string | null;
    filing_stored: boolean;
  }>) {
    if (!isOwnPeriodSource(r.source) || !isOwnStatus(r.status)) continue;
    const rceptNo = trimmed(r.rcept_no);
    periodReports.push({
      source: r.source,
      bsnsYear: toInt(r.bsns_year),
      status: r.status,
      rceptNo,
      stlmDt: str(r.stlm_dt),
      fetchedAt: toIso(r.fetched_at),
      link: sourceRef(rceptNo, Boolean(r.filing_stored), template),
    });
  }
  const okYears = (source: OwnershipPeriodReportDTO['source']): number[] =>
    periodReports.filter((p) => p.source === source && p.status === 'ok').map((p) => p.bsnsYear);

  // 3. 대기·실행 중인 갱신 작업
  const pending = (await readPendingCodes(d, [corpCode])).has(corpCode);

  // 4. 최대주주 현황 행 (ok 연도만)
  const holders: OwnershipHolderRowDTO[] = [];
  const holderYears = okYears('hyslr');
  if (holderYears.length > 0) {
    const res = await d.execute(sql`
      SELECT bsns_year, seq, nm, nm_key, relate, stock_knd, is_total,
             bsis_posesn_stock_co::text AS bsis_count,
             bsis_posesn_stock_qota_rt::text AS bsis_rate,
             trmend_posesn_stock_co::text AS trmend_count,
             trmend_posesn_stock_qota_rt::text AS trmend_rate,
             rm
      FROM own_holder
      WHERE corp_code = ${corpCode}
        AND bsns_year = ANY(${sql.param(holderYears)}::smallint[])
        AND reprt_code = ${OWNERSHIP_REPRT_CODE}
      ORDER BY bsns_year DESC, seq
    `);
    for (const r of res.rows as Array<Record<string, unknown>>) {
      holders.push({
        bsnsYear: toInt(r.bsns_year),
        seq: toInt(r.seq),
        nm: String(r.nm),
        nmKey: String(r.nm_key),
        relate: str(r.relate),
        stockKnd: str(r.stock_knd),
        isTotal: Boolean(r.is_total),
        bsisCount: str(r.bsis_count),
        bsisRate: str(r.bsis_rate),
        trmendCount: str(r.trmend_count),
        trmendRate: str(r.trmend_rate),
        rm: str(r.rm),
      });
    }
  }

  // 5. 최대주주 변동 행 (ok 연도만)
  const changes: OwnershipChangeRowDTO[] = [];
  const changeYears = okYears('hyslr_chg');
  if (changeYears.length > 0) {
    const res = await d.execute(sql`
      SELECT bsns_year, seq, change_on::text AS change_on, mxmm_shrholdr_nm,
             posesn_stock_co::text AS posesn_stock_co, qota_rt::text AS qota_rt,
             change_cause, rm
      FROM own_holder_change
      WHERE corp_code = ${corpCode}
        AND bsns_year = ANY(${sql.param(changeYears)}::smallint[])
        AND reprt_code = ${OWNERSHIP_REPRT_CODE}
      ORDER BY bsns_year DESC, seq
    `);
    for (const r of res.rows as Array<Record<string, unknown>>) {
      changes.push({
        bsnsYear: toInt(r.bsns_year),
        seq: toInt(r.seq),
        changeOn: str(r.change_on),
        holderName: str(r.mxmm_shrholdr_nm),
        count: str(r.posesn_stock_co),
        rate: str(r.qota_rt),
        cause: str(r.change_cause),
        rm: str(r.rm),
      });
    }
  }

  // 6. 주식의 총수 행 (ok 연도만)
  const shareTotals: OwnershipShareTotalRowDTO[] = [];
  const shareYears = okYears('stock_tot');
  if (shareYears.length > 0) {
    const res = await d.execute(sql`
      SELECT bsns_year, seq, se,
             isu_stock_totqy::text AS isu_stock_totqy,
             now_to_isu_stock_totqy::text AS now_to_isu_stock_totqy,
             now_to_dcrs_stock_totqy::text AS now_to_dcrs_stock_totqy,
             redc::text AS redc,
             profit_incnr::text AS profit_incnr,
             rdmstk_repy::text AS rdmstk_repy,
             etc::text AS etc,
             istc_totqy::text AS istc_totqy,
             tesstk_co::text AS tesstk_co,
             distb_stock_co::text AS distb_stock_co
      FROM own_share_total
      WHERE corp_code = ${corpCode}
        AND bsns_year = ANY(${sql.param(shareYears)}::smallint[])
        AND reprt_code = ${OWNERSHIP_REPRT_CODE}
      ORDER BY bsns_year DESC, seq
    `);
    for (const r of res.rows as Array<Record<string, unknown>>) {
      shareTotals.push({
        bsnsYear: toInt(r.bsns_year),
        seq: toInt(r.seq),
        se: String(r.se),
        isuStockTotqy: str(r.isu_stock_totqy),
        nowToIsuStockTotqy: str(r.now_to_isu_stock_totqy),
        nowToDcrsStockTotqy: str(r.now_to_dcrs_stock_totqy),
        redc: str(r.redc),
        profitIncnr: str(r.profit_incnr),
        rdmstkRepy: str(r.rdmstk_repy),
        etc: str(r.etc),
        istcTotqy: str(r.istc_totqy),
        tesstkCo: str(r.tesstk_co),
        distbStockCo: str(r.distb_stock_co),
      });
    }
  }

  // 7. 대량보유 보고 (정정으로 대체되지 않은 행, 최신순, 잘림 확인용으로 한 행 더) + 집계
  const majorRes = await d.execute(sql`
    SELECT h.rcept_no, h.rcept_dt::text AS rcept_dt, h.report_tp, h.repror, h.repror_key,
           h.stkqy::text AS stkqy, h.stkqy_irds::text AS stkqy_irds,
           h.stkrt::text AS stkrt, h.stkrt_irds::text AS stkrt_irds,
           h.report_resn,
           (f.rcept_no IS NOT NULL) AS filing_stored
    FROM own_major_holding h
    LEFT JOIN filing f ON f.rcept_no = h.rcept_no
    WHERE h.corp_code = ${corpCode}
      AND h.superseded_at IS NULL
    ORDER BY h.rcept_dt DESC, h.rcept_no DESC
    LIMIT ${ROW_FETCH_LIMIT}
  `);
  const majors: OwnershipMajorRowDTO[] = [];
  for (const r of majorRes.rows as Array<Record<string, unknown>>) {
    const rceptNo = trimmed(r.rcept_no);
    if (rceptNo === null) continue;
    majors.push({
      rceptNo,
      rceptDt: String(r.rcept_dt),
      reportTp: str(r.report_tp),
      repror: String(r.repror),
      reprorKey: String(r.repror_key),
      stkqy: str(r.stkqy),
      stkqyIrds: str(r.stkqy_irds),
      stkrt: str(r.stkrt),
      stkrtIrds: str(r.stkrt_irds),
      reportResn: str(r.report_resn),
      link: filingRef(rceptNo, Boolean(r.filing_stored), template),
    });
  }

  const statsRes = await d.execute(sql`
    SELECT count(*) FILTER (WHERE superseded_at IS NOT NULL)::int AS superseded_count,
           min(rcept_dt)::text AS window_start,
           count(*) FILTER (
             WHERE superseded_at IS NULL AND rcept_dt > ${recentCutoff}::date
           )::int AS recent_count
    FROM own_major_holding
    WHERE corp_code = ${corpCode}
  `);
  const stats = (
    statsRes.rows as Array<{
      superseded_count: number | string;
      window_start: string | null;
      recent_count: number | string;
    }>
  )[0];

  // 8. D001 목록 행 (대량보유 보고에 없는 접수번호만, 대체되지 않은 행)
  const metaRes = await d.execute(sql`
    SELECT m.rcept_no, m.rcept_dt::text AS rcept_dt, m.report_nm, m.flr_nm, m.is_amendment,
           (f.rcept_no IS NOT NULL) AS filing_stored
    FROM own_filing_meta m
    LEFT JOIN filing f ON f.rcept_no = m.rcept_no
    WHERE m.corp_code = ${corpCode}
      AND m.superseded_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM own_major_holding h
        WHERE h.corp_code = m.corp_code AND h.rcept_no = m.rcept_no
      )
    ORDER BY m.rcept_dt DESC, m.rcept_no DESC
    LIMIT ${ROW_FETCH_LIMIT}
  `);
  const metas: OwnershipMetaRowDTO[] = [];
  for (const r of metaRes.rows as Array<Record<string, unknown>>) {
    const rceptNo = trimmed(r.rcept_no);
    if (rceptNo === null) continue;
    metas.push({
      rceptNo,
      rceptDt: String(r.rcept_dt),
      reportNm: String(r.report_nm),
      flrNm: str(r.flr_nm),
      isAmendment: Boolean(r.is_amendment),
      link: filingRef(rceptNo, Boolean(r.filing_stored), template),
    });
  }

  return {
    kind: 'found',
    asOfDate,
    recentCutoff,
    corp: {
      corpCode: String(corpRow.corp_code),
      corpName: String(corpRow.corp_name),
      stockCode: trimmed(corpRow.stock_code),
      isWatched: Boolean(corpRow.is_watched),
      wasWatched: Boolean(corpRow.was_watched),
    },
    pending,
    sourceStates,
    periodReports,
    holders,
    changes,
    shareTotals,
    majors,
    majorStats: {
      supersededCount: stats ? toInt(stats.superseded_count) : 0,
      windowStart: stats ? str(stats.window_start) : null,
      recentCount: stats ? toInt(stats.recent_count) : 0,
    },
    metas,
  };
}

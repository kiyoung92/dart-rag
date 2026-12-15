// 읽기 모델: 전체 재무제표 비교 (/compare/statements, P3-M3).
// - DB 만 읽는다. 쓰기·외부 호출·src/core/financials import 없음 (P3-14)
// - 모든 SELECT 를 한 스냅숏(REPEATABLE READ 읽기 전용)에서 읽는다 (getCompare 방식). 스냅숏 교체는 한 행 갱신이라
//   행·접수번호가 섞인 화면이 나오지 않는다. db 를 넘기면(테스트·호출자 트랜잭션) 그 연결에서 순서대로 실행한다
// - rejected_count(저장하지 않은 소수 금액·행 수)는 공개 열로 읽는다 (H7 안내, P3-M4)
// - fin_raw_statement(응답 원본)는 읽지 않는다. 오류 분류·OpenDART status·연속 실패 수는 includeAdminDetails 일 때만
//   선택한다 (방문자에게는 쿼리 단계에서 비운다, ADR-047)
// - 모든 조회는 PK(또는 PK 접두)·jobs_dedupe_key_active_uq 로 찾는다
// - 저장 행은 src/lib/fin-full.ts 의 스키마로 다시 검증하고 형식이 틀린 원소는 버린다 (개수만 넘긴다)
// - 결산일은 응답에 없으므로 주요계정(fin_key_account)의 period_end 를 쓴다 (스파이크 §7)
// - 출처: 저장된 공시면 '/filings/{rceptNo}', 아니면 DART 원문 뷰어 URL (P3-17)

import 'server-only';
import { sql } from 'drizzle-orm';
import type { DbOrTx } from '@/db/client';
import { kstParts } from '@/core/shared/kst';
import { dartViewerUrl } from '@/lib/dart-viewer';
import { isCorpCode } from '@/lib/compare-query';
import {
  FIN_FULL_REPRT_CODE,
  finFetchFullDedupeKey,
  isFinFullStatus,
  parseFinFullRows,
} from '@/lib/fin-full';
import type { FullStatementQueryShape } from '@/lib/full-statement-query';
import {
  resolveFullStatementYear,
  type FullStatementCompanyDTO,
  type FullStatementDataDTO,
  type FullStatementRowsDTO,
  type FullStatementSnapshotDTO,
} from '@/lib/full-statement-view';
import { getServerDeps } from '../deps';

/** 표시 창 연도 수 (주요계정 비교와 같은 5개, 최신 L = KST 연도 − 1) */
export const FULL_STATEMENT_YEAR_COUNT = 5;

interface CompanyRow {
  corp_code: string;
  corp_name: string;
  stock_code: string | null;
  is_watched: boolean;
}

interface SnapshotRow {
  corp_code: string;
  bsns_year: number | string;
  fs_div: string;
  status: string;
  rcept_no: string | null;
  currency: string | null;
  fetched_at: Date | string | null;
  row_count: number | string;
  rejected_count: number | string;
  period_end: string | null;
  filing_stored: boolean;
  last_error_class: string | null;
  last_dart_status: string | null;
  consecutive_failures: number | string | null;
}

interface RowsRow {
  corp_code: string;
  fs_div: string;
  rows: unknown;
}

export interface FullStatementReadOptions {
  /** true 면 관리자 전용 진단(오류 분류·status·연속 실패 수)을 포함한다. 기본 false (방문자) */
  includeAdminDetails?: boolean;
}

/** 표시 창: 최신 사업연도(KST 연도 − 1)부터 FULL_STATEMENT_YEAR_COUNT 개 (최신 순) */
export function fullStatementWindow(now: Date): number[] {
  const latest = kstParts(now).year - 1;
  return Array.from({ length: FULL_STATEMENT_YEAR_COUNT }, (_, i) => latest - i);
}

function toFsDiv(v: string): 'CFS' | 'OFS' | null {
  const t = v.trim();
  return t === 'CFS' || t === 'OFS' ? t : null;
}

function toIso(v: Date | string | null): string | null {
  if (v === null) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * 전체 재무제표 원시 데이터 (RSC 에서 호출). 화면용 뷰 모델은 buildFullStatementView(data, query, problems) 로 만든다.
 * query 의 a/b 중 8자리 형식인 코드만 읽는다. year·basis 는 행을 읽을 연도를 정하는 데만 쓴다
 */
export async function getFullStatements(
  query: Pick<FullStatementQueryShape, 'a' | 'b' | 'year' | 'basis'>,
  options: FullStatementReadOptions = {},
  db?: DbOrTx,
): Promise<FullStatementDataDTO> {
  if (db) return readFullStatements(db, query, options);
  return getServerDeps().db.transaction((tx) => readFullStatements(tx, query, options), {
    isolationLevel: 'repeatable read',
    accessMode: 'read only',
  });
}

async function readFullStatements(
  d: DbOrTx,
  query: Pick<FullStatementQueryShape, 'a' | 'b' | 'year' | 'basis'>,
  options: FullStatementReadOptions,
): Promise<FullStatementDataDTO> {
  const deps = getServerDeps();
  const env = deps.commonEnv();
  const adminDetails = options.includeAdminDetails === true;
  const years = fullStatementWindow(deps.clock.now());
  const codes = [...new Set([query.a, query.b].filter(isCorpCode))];
  if (codes.length === 0) {
    return {
      years,
      year: years[0] ?? null,
      adminDetails,
      companies: [],
      snapshots: [],
      statements: [],
    };
  }

  // 1. 회사 + 관심 회사 여부
  const companyRes = await d.execute(sql`
    SELECT c.corp_code, c.corp_name, c.stock_code,
           EXISTS (
             SELECT 1 FROM workspace_member wm
             WHERE wm.corp_code = c.corp_code AND wm.effective_to IS NULL
           ) AS is_watched
    FROM corp c
    WHERE c.corp_code = ANY(${sql.param(codes)}::char(8)[])
  `);
  const companyRows = companyRes.rows as unknown as CompanyRow[];
  const known = companyRows.map((r) => String(r.corp_code));
  if (known.length === 0) {
    return {
      years,
      year: years[0] ?? null,
      adminDetails,
      companies: [],
      snapshots: [],
      statements: [],
    };
  }

  // 2. 대기·실행 중인 조회 작업 (jobs_dedupe_key_active_uq 와 같은 조건)
  const keys = known.map(finFetchFullDedupeKey);
  const jobRes = await d.execute(sql`
    SELECT dedupe_key FROM jobs
    WHERE dedupe_key = ANY(${sql.param(keys)}::text[])
      AND status IN ('queued', 'running')
  `);
  const pendingKeys = new Set(
    (jobRes.rows as Array<{ dedupe_key: string }>).map((r) => String(r.dedupe_key)),
  );
  const companies: FullStatementCompanyDTO[] = companyRows.map((r) => ({
    corpCode: String(r.corp_code),
    corpName: String(r.corp_name),
    stockCode: r.stock_code ?? null,
    isWatched: Boolean(r.is_watched),
    pending: pendingKeys.has(finFetchFullDedupeKey(String(r.corp_code))),
  }));

  // 3. 스냅숏 메타데이터 (rows 제외) + 결산일 + 출처 공시 저장 여부. 진단 열은 관리자에게만
  const adminCols = adminDetails
    ? sql`s.last_error_class, s.last_dart_status, s.consecutive_failures`
    : sql`NULL::text AS last_error_class, NULL::text AS last_dart_status, NULL::int AS consecutive_failures`;
  const snapRes = await d.execute(sql`
    SELECT s.corp_code, s.bsns_year, s.fs_div, s.status, s.rcept_no, s.currency, s.fetched_at,
           s.row_count, s.rejected_count,
           (
             SELECT min(k.period_end)::text FROM fin_key_account k
             WHERE k.corp_code = s.corp_code AND k.bsns_year = s.bsns_year
               AND k.reprt_code = s.reprt_code AND k.fs_div = s.fs_div
           ) AS period_end,
           (s.rcept_no IS NOT NULL AND EXISTS (
             SELECT 1 FROM filing f WHERE f.rcept_no = s.rcept_no
           )) AS filing_stored,
           ${adminCols}
    FROM fin_full_statement s
    WHERE s.corp_code = ANY(${sql.param(known)}::char(8)[])
      AND s.reprt_code = ${FIN_FULL_REPRT_CODE}
      AND s.bsns_year = ANY(${sql.param(years)}::smallint[])
    ORDER BY s.corp_code, s.bsns_year DESC, s.fs_div
  `);
  const snapshots: FullStatementSnapshotDTO[] = [];
  for (const r of snapRes.rows as unknown as SnapshotRow[]) {
    const fsDiv = toFsDiv(String(r.fs_div));
    const status = String(r.status).trim();
    if (fsDiv === null || !isFinFullStatus(status)) continue;
    const rceptNo = r.rcept_no ? String(r.rcept_no).trim() : null;
    const filingStored = Boolean(r.filing_stored);
    snapshots.push({
      corpCode: String(r.corp_code),
      bsnsYear: Number(r.bsns_year),
      fsDiv,
      status,
      rceptNo,
      currency: r.currency ? String(r.currency).trim() : null,
      fetchedAt: toIso(r.fetched_at),
      rowCount: Number(r.row_count),
      rejectedCount: Number(r.rejected_count),
      periodEnd: r.period_end ?? null,
      sourceHref: rceptNo
        ? filingStored
          ? `/filings/${rceptNo}`
          : dartViewerUrl(env.DART_VIEWER_URL_TEMPLATE, rceptNo)
        : null,
      sourceKind: rceptNo ? (filingStored ? 'filing' : 'dart') : null,
      errorClass: adminDetails ? (r.last_error_class ?? null) : null,
      dartStatus: adminDetails ? (r.last_dart_status ?? null) : null,
      consecutiveFailures:
        adminDetails && r.consecutive_failures !== null ? Number(r.consecutive_failures) : null,
    });
  }

  // 4. 표시 연도의 행 (ok 스냅숏만, 회사 × 기준 최대 4행)
  const year = resolveFullStatementYear(years, snapshots, known, query.year, query.basis);
  const statements: FullStatementRowsDTO[] = [];
  if (year !== null && snapshots.some((s) => s.bsnsYear === year && s.status === 'ok')) {
    const rowsRes = await d.execute(sql`
      SELECT s.corp_code, s.fs_div, s.rows
      FROM fin_full_statement s
      WHERE s.corp_code = ANY(${sql.param(known)}::char(8)[])
        AND s.bsns_year = ${year}
        AND s.reprt_code = ${FIN_FULL_REPRT_CODE}
        AND s.status = 'ok'
    `);
    for (const r of rowsRes.rows as unknown as RowsRow[]) {
      const fsDiv = toFsDiv(String(r.fs_div));
      if (fsDiv === null) continue;
      const parsed = parseFinFullRows(r.rows);
      statements.push({
        corpCode: String(r.corp_code),
        bsnsYear: year,
        fsDiv,
        rows: parsed.rows,
        invalidRows: parsed.invalid,
      });
    }
  }

  return { years, year, adminDetails, companies, snapshots, statements };
}

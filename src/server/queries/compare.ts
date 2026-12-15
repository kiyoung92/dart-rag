// 읽기 모델: 재무 비교 (/compare, P3-M2).
// - DB 만 읽는다. 쓰기·외부 호출·src/core/financials import 없음 (P3-14)
// - 네 SELECT(연도, 회사, 사실, 빠른 선택)를 한 스냅숏(REPEATABLE READ 읽기 전용)에서 읽는다 (getAlerts 방식).
//   db 를 넘기면(테스트·호출자 트랜잭션) 그 연결에서 순서대로 실행한다
// - fin_load_period.failures(관리자 전용 진단)는 선택하지 않는다 (ADR-047)
// - 금액은 thstrm_amount::text 로 읽어 정확한 정수 문자열로 넘긴다 (Number 변환 금지, 2^53 초과 값 존재)
// - 출처: 저장된 공시면 '/filings/{rceptNo}', 아니면 DART 원문 뷰어 URL (P3-17)
// - 표 계산·표시는 isomorphic 엔진 src/lib/compare-metrics.ts 의 buildCompareTable 이 한다

import 'server-only';
import { sql } from 'drizzle-orm';
import type { DbOrTx } from '@/db/client';
import { dartViewerUrl } from '@/lib/dart-viewer';
import {
  COMPARE_ACCOUNT_KEYS,
  type CompareCompanyDTO,
  type CompareDataDTO,
  type CompareFsDiv,
  type ComparePeriodDTO,
  type CompareQuickPickDTO,
  type CompareValueDTO,
} from '@/lib/compare-metrics';
import { isCorpCode, type CompareQueryShape } from '@/lib/compare-query';
import { getServerDeps } from '../deps';

/** 비교 대상 보고서: 사업보고서 */
const COMPARE_REPRT_CODE = '11011';
/** 비교 열 연도 수 (D1 창) */
export const COMPARE_YEAR_COUNT = 5;

interface YearRow {
  bsns_year: number | string;
  status: string;
}

interface CompanyRow {
  corp_code: string;
  corp_name: string;
  stock_code: string | null;
  corp_cls: string | null;
  has_data: boolean;
}

interface FactRow {
  corp_code: string;
  bsns_year: number | string;
  fs_div: string;
  account_key: string;
  account_nm: string;
  currency: string;
  rcept_no: string;
  period_end: string | null;
  amount: string | null;
  filing_stored: boolean;
}

interface QuickPickRow {
  corp_code: string;
  corp_name: string;
}

function toCorpCls(v: string | null): CompareCompanyDTO['corpCls'] {
  return v === 'Y' || v === 'K' || v === 'N' || v === 'E' ? v : null;
}

function toFsDiv(v: string): CompareFsDiv | null {
  const t = v.trim();
  return t === 'CFS' || t === 'OFS' ? t : null;
}

/**
 * 재무 비교 원시 데이터 (RSC 에서 호출). 화면용 표는 buildCompareTable(data, query, problems) 로 만든다.
 * query 의 a/b 중 8자리 형식인 코드만 읽는다 (파서가 이미 걸러 낸 값).
 */
export async function getCompare(
  query: Pick<CompareQueryShape, 'a' | 'b'>,
  db?: DbOrTx,
): Promise<CompareDataDTO> {
  if (db) return readCompare(db, query);
  return getServerDeps().db.transaction((tx) => readCompare(tx, query), {
    isolationLevel: 'repeatable read',
    accessMode: 'read only',
  });
}

/** getCompare 본체: 네 문장을 한 연결에서 순서대로 실행한다 */
async function readCompare(
  d: DbOrTx,
  query: Pick<CompareQueryShape, 'a' | 'b'>,
): Promise<CompareDataDTO> {
  const env = getServerDeps().commonEnv();

  // 1. 연도 창: 최근 사업보고서 연도 5개 (상태만, failures 는 선택하지 않음)
  const yearsRes = await d.execute(sql`
    SELECT bsns_year, status
    FROM fin_load_period
    WHERE reprt_code = ${COMPARE_REPRT_CODE}
    ORDER BY bsns_year DESC
    LIMIT ${COMPARE_YEAR_COUNT}
  `);
  const yearRows = yearsRes.rows as unknown as YearRow[];
  const years = yearRows.map((r) => Number(r.bsns_year));
  const loading = yearRows.some((r) => r.status !== 'completed');

  // 2. 회사 (형식이 맞는 a/b 만)
  const codes = [...new Set([query.a, query.b].filter(isCorpCode))];
  let companies: CompareCompanyDTO[] = [];
  if (codes.length > 0) {
    const companyRes = await d.execute(sql`
      SELECT c.corp_code, c.corp_name, c.stock_code, c.corp_cls,
             EXISTS (
               SELECT 1 FROM fin_key_account k
               WHERE k.corp_code = c.corp_code AND k.reprt_code = ${COMPARE_REPRT_CODE}
             ) AS has_data
      FROM corp c
      WHERE c.corp_code = ANY(${sql.param(codes)}::char(8)[])
    `);
    companies = (companyRes.rows as unknown as CompanyRow[]).map((r) => ({
      corpCode: String(r.corp_code),
      corpName: String(r.corp_name),
      stockCode: r.stock_code ?? null,
      corpCls: toCorpCls(r.corp_cls),
      hasData: Boolean(r.has_data),
    }));
  }

  // 3. 사실: 데이터가 있는 회사의 연도 창 + 가장 오래된 연도의 전년(증감률용)
  const dataCodes = companies.filter((c) => c.hasData).map((c) => c.corpCode);
  const periods: ComparePeriodDTO[] = [];
  const values: CompareValueDTO[] = [];
  if (dataCodes.length > 0 && years.length > 0) {
    const maxYear = Math.max(...years);
    const minYear = Math.min(...years) - 1;
    const factRes = await d.execute(sql`
      SELECT k.corp_code, k.bsns_year, k.fs_div, k.account_key, k.account_nm, k.currency,
             k.rcept_no, k.period_end::text AS period_end, k.thstrm_amount::text AS amount,
             (f.rcept_no IS NOT NULL) AS filing_stored
      FROM fin_key_account k
      LEFT JOIN filing f ON f.rcept_no = k.rcept_no
      WHERE k.corp_code = ANY(${sql.param(dataCodes)}::char(8)[])
        AND k.reprt_code = ${COMPARE_REPRT_CODE}
        AND k.bsns_year BETWEEN ${minYear} AND ${maxYear}
        AND k.account_key = ANY(${sql.param([...COMPARE_ACCOUNT_KEYS])}::text[])
      ORDER BY k.corp_code, k.bsns_year DESC, k.fs_div, k.account_key
    `);

    const seen = new Set<string>();
    for (const r of factRes.rows as unknown as FactRow[]) {
      const fsDiv = toFsDiv(String(r.fs_div));
      if (fsDiv === null) continue;
      const corpCode = String(r.corp_code);
      const bsnsYear = Number(r.bsns_year);
      const rceptNo = String(r.rcept_no).trim();
      const key = `${corpCode}|${bsnsYear}|${fsDiv}`;
      // 공시 정보는 (회사, 연도, 기준)마다 1개 (rcept_no·통화·결산일은 그 안에서 같다 — 실데이터 확인)
      if (!seen.has(key)) {
        seen.add(key);
        const filingStored = Boolean(r.filing_stored);
        periods.push({
          corpCode,
          bsnsYear,
          fsDiv,
          currency: String(r.currency).trim(),
          periodEnd: r.period_end ?? null,
          rceptNo,
          sourceHref: filingStored
            ? `/filings/${rceptNo}`
            : dartViewerUrl(env.DART_VIEWER_URL_TEMPLATE, rceptNo),
          sourceKind: filingStored ? 'filing' : 'dart',
        });
      }
      values.push({
        corpCode,
        bsnsYear,
        fsDiv,
        accountKey: String(r.account_key),
        accountNm: String(r.account_nm),
        amount: r.amount ?? null,
      });
    }
  }

  // 4. 빠른 선택: 재무 데이터가 있는 현재 관심 회사
  const quickRes = await d.execute(sql`
    SELECT DISTINCT wm.corp_code, c.corp_name
    FROM workspace_member wm
    JOIN corp c ON c.corp_code = wm.corp_code
    WHERE wm.effective_to IS NULL
      AND EXISTS (
        SELECT 1 FROM fin_key_account k
        WHERE k.corp_code = wm.corp_code AND k.reprt_code = ${COMPARE_REPRT_CODE}
      )
  `);
  const quickPicks: CompareQuickPickDTO[] = (quickRes.rows as unknown as QuickPickRow[])
    .map((r) => ({ corpCode: String(r.corp_code), corpName: String(r.corp_name) }))
    .sort(
      (x, y) => x.corpName.localeCompare(y.corpName, 'ko') || x.corpCode.localeCompare(y.corpCode),
    );

  return { years, loading, companies, periods, values, quickPicks };
}

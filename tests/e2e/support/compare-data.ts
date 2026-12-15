// P3-M2 E2E 시드: 재무 비교(/compare) 화면용 회사·주요계정 값·적재 기간·저장된 공시를 테스트 DB 에 직접 넣는다.
// 실제 OpenDART 호출 없음. 마스터 회사(global-setup 의 데모 6곳 + 후보회사 14곳)를 재사용하고 재무 값만 시드한다.
// 서버 읽기 모델은 fin_load_period 의 11011 연도(최신 5개)를 열로 쓰므로 2021–2025 를 모두 '완료'로 넣는다.
import { sql } from 'drizzle-orm';
import type { Db } from '../../../src/db/client';
import { finKeyAccount } from '../../../src/db/schema/financials';
import { ECO_BM, LNF, POSCO, CAND, addFiling, addMember } from './feed-data';

export const YEARS = [2021, 2022, 2023, 2024, 2025] as const;
type Year = (typeof YEARS)[number];

/** 시나리오별 회사 (모두 global-setup 마스터에 있는 회사) */
export const C = {
  /** KRW, 연결(CFS) 전 연도. 2025 접수번호는 filing 에 저장되어 /filings 로 연결된다 */
  LNF: { code: LNF.code, name: LNF.name },
  /** KRW, 연결(CFS) 전 연도 (엘앤에프와 짝을 이루는 깨끗한 비교 대상) */
  POSCO: { code: POSCO.code, name: POSCO.name },
  /** KRW, 별도(OFS)만 */
  ECO_BM: { code: ECO_BM.code, name: ECO_BM.name },
  /** 금융업: 매출액 없음, 원문 계정 '영업이익(손실)', 유동자산·유동부채 없음 */
  FIN: CAND(1),
  /** USD 보고 */
  USD: CAND(2),
  /** 자본잠식(자본총계 < 0), 매출액 0, 유동부채 0, 반올림 후 0 이 되는 음수 */
  NEG: CAND(3),
  /** 최근 상장: 2024–2025 만 */
  IPO: CAND(4),
  /** 3월 결산 */
  MAR: CAND(5),
  /** 통화 변경: 2021–2022 KRW, 2023–2025 USD */
  CCY: CAND(6),
  /** 영업이익·순이익 흑자/적자 전환 */
  SWING: CAND(7),
  /** 마스터에는 있으나 재무 데이터 없음 */
  NODATA: CAND(8),
  /** 기준 전환: 2025 만 연결, 이전은 별도 */
  BASIS: CAND(9),
} as const;

/** 회사·연도별 사업보고서 접수번호 (14자리, 회사마다 다르다) */
export const rceptOf = (code: string, year: number) =>
  `${year + 1}0301${String(Number(code) % 1_000_000).padStart(6, '0')}`;
/** 엘앤에프 2025 사업보고서 접수번호 (filing 에 저장됨) */
export const LNF_RCEPT_2025 = rceptOf(LNF.code, 2025);

const B = 1_000_000_000n; // 10억 원

type Vals = Partial<Record<string, bigint | null>>;

interface Row {
  corp: string;
  year: number;
  fs: 'CFS' | 'OFS';
  currency?: string;
  /** 'MM-DD' (기본 12-31) */
  end?: string;
  rcept?: string;
  vals: Vals;
  names?: Record<string, string>;
}

/** 일반 회사의 연도별 값: 매출 revenue, 영업이익 10%, 순이익 8%, 자산 2배… */
function standard(revenue: bigint, opts: { equityShare?: bigint } = {}): Vals {
  return {
    revenue,
    operating_income: revenue / 10n,
    net_income: (revenue * 8n) / 100n,
    total_assets: revenue * 2n,
    current_assets: (revenue * 6n) / 10n,
    non_current_assets: (revenue * 14n) / 10n,
    total_liabilities: (revenue * 8n) / 10n,
    current_liabilities: (revenue * 4n) / 10n,
    non_current_liabilities: (revenue * 4n) / 10n,
    total_equity: (revenue * (opts.equityShare ?? 12n)) / 10n,
    capital_stock: revenue / 20n,
    retained_earnings: (revenue * 5n) / 10n,
  };
}

function rowsFor(): Row[] {
  const rows: Row[] = [];
  const push = (r: Row) => rows.push(r);

  // 엘앤에프: 매출 100,120,150,200,250 (10억 원 × 100 = 1,000억 … 2,500억)
  const lnfRev: Record<Year, bigint> = {
    2021: 100n * B,
    2022: 120n * B,
    2023: 150n * B,
    2024: 200n * B,
    2025: 250n * B,
  };
  for (const y of YEARS) {
    push({
      corp: C.LNF.code,
      year: y,
      fs: 'CFS',
      vals: standard(lnfRev[y]),
    });
  }
  // 포스코퓨처엠: 매출 80,85,90,95,100 (800억 … 1,000억), 2025 순이익 값 없음(NULL)
  const poscoRev: Record<Year, bigint> = {
    2021: 80n * B,
    2022: 85n * B,
    2023: 90n * B,
    2024: 95n * B,
    2025: 100n * B,
  };
  for (const y of YEARS) {
    const v = standard(poscoRev[y], { equityShare: 10n });
    if (y === 2025) v.net_income = null;
    push({ corp: C.POSCO.code, year: y, fs: 'CFS', vals: v });
  }
  // 에코프로비엠: 별도(OFS)만, 매출 60 … 100
  for (const [i, y] of YEARS.entries()) {
    push({ corp: C.ECO_BM.code, year: y, fs: 'OFS', vals: standard(BigInt(60 + i * 10) * B) });
  }
  // 금융업: 매출액 없음, 영업이익(손실) 원문 계정
  for (const y of YEARS) {
    const base = BigInt(y - 2020) * 10n * B;
    push({
      corp: C.FIN.code,
      year: y,
      fs: 'CFS',
      vals: {
        operating_income_loss: base,
        net_income: (base * 8n) / 10n,
        total_assets: base * 20n,
        total_liabilities: base * 18n,
        total_equity: base * 2n,
        capital_stock: base / 10n,
      },
      names: { operating_income_loss: '영업이익(손실)' },
    });
  }
  // USD: 매출 2025 61.8억 USD(6,180,000,000), 2024 62.7억
  const usdRev: Record<Year, bigint> = {
    2021: 5_000_000_000n,
    2022: 5_500_000_000n,
    2023: 7_480_000_000n,
    2024: 6_270_000_000n,
    2025: 6_180_000_000n,
  };
  for (const y of YEARS) {
    push({ corp: C.USD.code, year: y, fs: 'CFS', currency: 'USD', vals: standard(usdRev[y]) });
  }
  // 자본잠식 + 매출 0 + 유동부채 0 + 반올림 후 0 이 되는 음수(-400,000 원 = -0.0004억)
  for (const y of YEARS) {
    push({
      corp: C.NEG.code,
      year: y,
      fs: 'CFS',
      vals: {
        revenue: 0n,
        operating_income: -1n * B,
        net_income: -2n * B,
        total_assets: 15n * B,
        current_assets: 3n * B,
        non_current_assets: 12n * B,
        total_liabilities: 20n * B,
        current_liabilities: 0n,
        non_current_liabilities: 20n * B,
        total_equity: -5n * B,
        capital_stock: 1n * B,
        retained_earnings: -400_000n,
      },
    });
  }
  // 최근 상장: 2024, 2025 만
  push({ corp: C.IPO.code, year: 2024, fs: 'CFS', vals: standard(30n * B) });
  push({ corp: C.IPO.code, year: 2025, fs: 'CFS', vals: standard(45n * B) });
  // 3월 결산
  for (const [i, y] of YEARS.entries()) {
    push({
      corp: C.MAR.code,
      year: y,
      fs: 'CFS',
      end: '03-31',
      vals: standard(BigInt(40 + i * 5) * B),
    });
  }
  // 통화 변경: 2021–2022 KRW, 2023–2025 USD
  for (const y of YEARS) {
    push({
      corp: C.CCY.code,
      year: y,
      fs: 'CFS',
      currency: y >= 2023 ? 'USD' : 'KRW',
      vals: standard(y >= 2023 ? 1_000_000_000n : 86n * B),
    });
  }
  // 전환: 영업이익·순이익 (2021 +10, 2022 -5, 2023 -3, 2024 +4, 2025 +8) 10억 원 단위, 매출은 100 고정
  const swing: Record<Year, bigint> = { 2021: 10n, 2022: -5n, 2023: -3n, 2024: 4n, 2025: 8n };
  for (const y of YEARS) {
    const v = standard(100n * B);
    v.operating_income = swing[y]! * B;
    v.net_income = swing[y]! * B;
    push({ corp: C.SWING.code, year: y, fs: 'CFS', vals: v });
  }
  // 기준 전환: 2025 연결(CFS), 이전 별도(OFS)
  for (const [i, y] of YEARS.entries()) {
    push({
      corp: C.BASIS.code,
      year: y,
      fs: y === 2025 ? 'CFS' : 'OFS',
      vals: standard(BigInt(50 + i * 5) * B),
    });
  }
  return rows;
}

/** 11011 연도 기간 5개를 모두 '완료'로 넣는다 (이미 있으면 그대로 둔다) */
export async function seedCompareYears(db: Db): Promise<void> {
  const now = new Date();
  await db.execute(sql`
    INSERT INTO fin_load_period (bsns_year, reprt_code, status, pass_started_at, last_attempt_at,
                                 last_completed_at, corp_count, updated_at)
    SELECT y, '11011', 'completed', ${now.toISOString()}::timestamptz, ${now.toISOString()}::timestamptz,
           ${now.toISOString()}::timestamptz, 10, now()
    FROM unnest(ARRAY[2021, 2022, 2023, 2024, 2025]) AS y
    ON CONFLICT (bsns_year, reprt_code) DO NOTHING
  `);
}

/**
 * 비교용 주요계정 값을 넣는다. 호출 전에 fin_key_account 가 비어 있어야 한다 (resetStatusData 가 비운다).
 * opts.years=false 면 fin_load_period 는 건드리지 않는다 (matrix 처럼 /status 용 기간이 이미 있는 경우).
 */
export async function seedCompareData(db: Db, opts: { years?: boolean } = {}): Promise<void> {
  if (opts.years !== false) await seedCompareYears(db);
  const now = new Date();
  const values = rowsFor().flatMap((r) => {
    const rcept = r.rcept ?? rceptOf(r.corp, r.year);
    return Object.entries(r.vals).map(([key, amount], i) => ({
      corpCode: r.corp,
      bsnsYear: r.year,
      reprtCode: '11011' as const,
      fsDiv: r.fs,
      accountKey: key,
      sjDiv: /revenue|income/.test(key) ? 'IS' : 'BS',
      accountNm: r.names?.[key] ?? key,
      ord: i + 1,
      currency: r.currency ?? 'KRW',
      rceptNo: rcept,
      thstrmDt: `${r.year}.${r.end ?? '12-31'} 현재`.replace('-', '.'),
      periodEnd: `${r.year}-${r.end ?? '12-31'}`,
      thstrmAmount: amount ?? null,
      updatedAt: now,
    }));
  });
  for (let i = 0; i < values.length; i += 500) {
    await db.insert(finKeyAccount).values(values.slice(i, i + 500));
  }
  // 엘앤에프 2025 사업보고서는 공시 목록에 저장된 것으로 한다 (출처 링크 → /filings/{rceptNo})
  await addFiling(db, {
    rceptNo: LNF_RCEPT_2025,
    corpCode: C.LNF.code,
    corpName: C.LNF.name,
    reportNm: '사업보고서 (2025.12)',
    rceptDt: '2026-03-01',
  });
}

/** 관심 회사에 엘앤에프·포스코퓨처엠을 넣는다 (빠른 선택 칩) */
export async function seedCompareWatch(db: Db): Promise<void> {
  await addMember(db, C.LNF.code);
  await addMember(db, C.POSCO.code);
}

/** 부수 효과 점검용: 작업·원장·LLM 호출·감사·상한 버킷 행 수 */
export async function sideEffectCounts(db: Db): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of ['jobs', 'api_call_ledger', 'llm_call', 'admin_audit_log', 'rate_limit_bucket']) {
    const r = await db.execute(sql.raw(`SELECT count(*)::int AS n FROM ${t}`));
    out[t] = (r.rows[0] as { n: number }).n;
  }
  return out;
}

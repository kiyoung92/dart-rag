// P3-M4 재무 골든 평가 (P3-24) — 접속하지 않는 순수 함수 모음 (단위 테스트 대상).
// - 대상 회사·연도·계정 목록 (사용자 결정 9)
// - 표 단위 해석 ('(단위 : 백만원)' → 배수·통화), 보고서 숫자 해석 ('(1,234)'·'△1,234' → bigint)
// - 허용 오차: 표 단위 배수 m 에서 |저장값 − 골든값 × m| ≤ m/2 이면 PASS (m = 1 이면 정확히 일치)
// - sha256 고정 확인, 정답 파일 스키마
// - 개발 DB 읽기 전용 접속 가드(finGoldenReadUrl: localhost·127.0.0.1:54339, DB 이름은 정확히 dart_api)와
//   SELECT 전용 문장 가드(assertSelectOnly)
// - OpenDART 호출 예산(assertCallBudget: 호출 전에 확인)
// - 0회 교차 확인(원본 응답 fin_raw_statement 의 당기·전기 금액 고르기)
// 금액은 모두 bigint 로만 계산한다 (Number 변환 금지). 이 파일은 제품 코드(src/)가 import 하지 않는다.

import { z } from 'zod';
import { EvalGuardError, sha256Hex } from './eval-lib';

// ---------------------------------------------------------------------------
// 대상
// ---------------------------------------------------------------------------

/** 개발 DB 이름 (읽기 전용으로만 접속) */
export const FIN_GOLDEN_READ_DB_NAME = 'dart_api';
/** 로컬 docker Postgres 포트 */
export const FIN_GOLDEN_DB_PORT = '54339';
/** OpenDART document.xml 호출 상한 (예상 8회) */
export const FIN_GOLDEN_MAX_CALLS = 10;
export const FIN_GOLDEN_EXPECTED_CALLS = 8;
/** 사업보고서 */
export const FIN_GOLDEN_REPRT_CODE = '11011';
/** 평가 사업연도 (각 연도의 자기 사업보고서) */
export const FIN_GOLDEN_YEARS = [2024, 2025] as const;

export type FinGoldenFsDiv = 'CFS' | 'OFS';

export interface FinGoldenCompany {
  corpCode: string;
  corpName: string;
  /** 비교할 재무제표 기준 */
  fsDiv: FinGoldenFsDiv;
}

/** 사용자 결정 9: 대형사(연결), 보험사(연결·정정 공시), 별도만 있는 소형사, USD 보고 회사 */
export const FIN_GOLDEN_COMPANIES: readonly FinGoldenCompany[] = Object.freeze([
  { corpCode: '00126380', corpName: '삼성전자', fsDiv: 'CFS' },
  { corpCode: '00164973', corpName: '현대해상', fsDiv: 'CFS' },
  { corpCode: '00138057', corpName: '써니전자', fsDiv: 'OFS' },
  { corpCode: '01245062', corpName: '코오롱티슈진', fsDiv: 'OFS' },
]);

/** 비교 계정 6개. operating_income 은 /compare 와 같은 U2 규칙으로 저장값을 고른다 */
export const FIN_GOLDEN_ACCOUNTS = [
  'revenue',
  'operating_income',
  'net_income',
  'total_assets',
  'total_liabilities',
  'total_equity',
] as const;
export type FinGoldenAccount = (typeof FIN_GOLDEN_ACCOUNTS)[number];

// ---------------------------------------------------------------------------
// 개발 DB 읽기 전용 가드
// ---------------------------------------------------------------------------

/** DATABASE_URL 에 허용하는 쿼리 매개변수 (접속 대상·세션 설정을 바꾸지 않는 것만) */
const FIN_GOLDEN_ALLOWED_URL_PARAMS: ReadonlySet<string> = new Set(['sslmode', 'application_name']);

/**
 * DATABASE_URL 이 로컬(localhost·127.0.0.1):54339 의 DB dart_api 를 가리킬 때만 그 접속 문자열을 돌려준다.
 * 다른 호스트·포트·DB 이름(dart_api_test·dart_api_eval 포함)과 허용 목록 밖의 쿼리 매개변수는 던진다.
 * 마스킹 등록은 호출부가 한다
 */
export function finGoldenReadUrl(raw: string | undefined): string {
  const value = raw?.trim();
  if (!value) throw new EvalGuardError('DATABASE_URL 이 설정되지 않았습니다.');
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    throw new EvalGuardError('DATABASE_URL 형식이 올바르지 않습니다.');
  }
  if (u.protocol !== 'postgres:' && u.protocol !== 'postgresql:') {
    throw new EvalGuardError('DATABASE_URL 은 postgres:// 접속 문자열이어야 합니다.');
  }
  if (!['localhost', '127.0.0.1'].includes(u.hostname) || u.port !== FIN_GOLDEN_DB_PORT) {
    throw new EvalGuardError(
      `골든 평가는 로컬 docker Postgres(localhost:${FIN_GOLDEN_DB_PORT})만 읽습니다.`,
    );
  }
  let dbName: string;
  try {
    dbName = decodeURIComponent(u.pathname.replace(/^\//, ''));
  } catch {
    throw new EvalGuardError('DATABASE_URL 의 DB 이름 형식이 올바르지 않습니다.');
  }
  if (dbName !== FIN_GOLDEN_READ_DB_NAME) {
    throw new EvalGuardError(`골든 평가는 DB ${FIN_GOLDEN_READ_DB_NAME} 만 읽습니다.`);
  }
  // 쿼리 매개변수는 허용 목록만 받는다. pg-connection-string 은 host·port·hostaddr·dbname·user·options 같은
  // 쿼리 매개변수로 URL 의 호스트·포트·DB 이름을 덮어쓰거나 세션 기본값(읽기 전용)을 바꿀 수 있기 때문이다
  for (const key of u.searchParams.keys()) {
    if (!FIN_GOLDEN_ALLOWED_URL_PARAMS.has(key)) {
      throw new EvalGuardError(
        `DATABASE_URL 에는 ${[...FIN_GOLDEN_ALLOWED_URL_PARAMS].join('·')} 외의 쿼리 매개변수를 쓸 수 없습니다.`,
      );
    }
  }
  return u.toString();
}

/** 쓰기·세션 변경·잠금·외부 접근 키워드 (주석·문자열 리터럴이 없는 고정 SQL 에만 쓴다) */
const FORBIDDEN_SQL_RE =
  /\b(insert|update|delete|merge|upsert|create|alter|drop|truncate|grant|revoke|copy|call|do|lock|vacuum|analyze|set|reset|notify|listen|unlisten|prepare|execute|deallocate|refresh|cluster|reindex|comment|discard|checkpoint|import|nextval|setval|into|set_config|pg_sleep|pg_sleep_for|pg_sleep_until|pg_terminate_backend|pg_cancel_backend|pg_advisory_lock|dblink|lo_import|lo_export|pg_read_file|pg_write_file)\b/i;

/** 문장 1개가 SELECT(또는 WITH … SELECT)만인지 확인한다. 아니면 던진다 */
export function assertSelectOnly(text: string): void {
  const t = text.trim();
  if (!/^(select|with)\b/i.test(t)) {
    throw new EvalGuardError('개발 DB 에는 SELECT 문만 보낼 수 있습니다.');
  }
  if (t.includes(';')) throw new EvalGuardError('여러 문장을 한 번에 보낼 수 없습니다.');
  if (/--|\/\*/.test(t)) throw new EvalGuardError('SQL 주석은 쓸 수 없습니다.');
  if (FORBIDDEN_SQL_RE.test(t)) {
    throw new EvalGuardError('개발 DB 에 쓰기·세션 변경 문장을 보낼 수 없습니다.');
  }
}

// ---------------------------------------------------------------------------
// OpenDART 호출 예산
// ---------------------------------------------------------------------------

/** 다음 호출 전에 확인한다: 이미 used 회 썼으면 한 번 더 부르면 상한을 넘는가 */
export function assertCallBudget(used: number, cap: number = FIN_GOLDEN_MAX_CALLS): void {
  if (!Number.isInteger(used) || used < 0) throw new EvalGuardError('호출 수가 올바르지 않습니다.');
  if (used + 1 > cap) {
    throw new EvalGuardError(`OpenDART 호출 상한(${cap}회)에 도달해 더 부르지 않습니다.`);
  }
}

// ---------------------------------------------------------------------------
// 단위·숫자 해석
// ---------------------------------------------------------------------------

export interface TableUnit {
  /** 정규화한 단위 이름 (예: '백만원', 'USD', '천USD') */
  label: string;
  /** 보고 통화 */
  currency: 'KRW' | 'USD';
  /** 표 숫자 1 의 값 (보고 통화 정수 단위) */
  multiplier: bigint;
}

const UNIT_TABLE: ReadonlyArray<[RegExp, TableUnit]> = [
  [/^원$/, { label: '원', currency: 'KRW', multiplier: 1n }],
  [/^천원$/, { label: '천원', currency: 'KRW', multiplier: 1_000n }],
  [/^백만원$/, { label: '백만원', currency: 'KRW', multiplier: 1_000_000n }],
  [/^억원$/, { label: '억원', currency: 'KRW', multiplier: 100_000_000n }],
  [/^십억원$/, { label: '십억원', currency: 'KRW', multiplier: 1_000_000_000n }],
  [/^(usd|us\$|\$|미국달러|달러|미화)$/i, { label: 'USD', currency: 'USD', multiplier: 1n }],
  [
    /^(천(usd|us\$|\$|미국달러|달러|미화)|(usd|us\$)천|thousands?(of)?(usd|us\$))$/i,
    { label: '천USD', currency: 'USD', multiplier: 1_000n },
  ],
  [
    /^(백만(usd|us\$|\$|미국달러|달러|미화)|(usd|us\$)백만|millions?(of)?(usd|us\$))$/i,
    { label: '백만USD', currency: 'USD', multiplier: 1_000_000n },
  ],
];

/**
 * 표 단위 문자열 → 단위. '(단위 : 백만원)', '단위: 천원', '백만원', 'USD' 등을 받는다. 모르는 단위는 null.
 * 공백·괄호·'단위'·콜론·쉼표 뒤 설명(예: '(단위 : 백만원, %)') 은 무시한다
 */
export function parseTableUnit(raw: string): TableUnit | null {
  let s = raw.normalize('NFKC').trim();
  s = s.replace(/^[([]\s*/, '').replace(/\s*[)\]]$/, '');
  s = s.replace(/^단위\s*[:：]?\s*/, '');
  s = s.split(/[,;]/)[0] ?? '';
  s = s.replace(/\s+/g, '');
  for (const [re, unit] of UNIT_TABLE) if (re.test(s)) return unit;
  return null;
}

/**
 * 보고서에 인쇄된 숫자 → bigint. '1,234' · '-1,234' · '(1,234)' · '△1,234' · '▲1,234' · '−1,234'(U+2212).
 * 소수·빈 값·숫자가 아닌 문자는 null (골든 정답은 표의 정수 그대로 적는다)
 */
export function parsePrintedNumber(raw: string): bigint | null {
  let s = raw.normalize('NFKC').trim().replace(/\s+/g, '');
  if (s === '') return null;
  let negative = false;
  const paren = /^\((.*)\)$/.exec(s);
  if (paren) {
    negative = true;
    s = paren[1]!;
  }
  if (/^[-−△▲]/.test(s)) {
    if (negative) return null; // '(-1)' 같은 이중 부호는 받지 않는다
    negative = true;
    s = s.slice(1);
  }
  if (!/^[0-9]{1,3}(,[0-9]{3})*$|^[0-9]+$/.test(s)) return null;
  const v = BigInt(s.replace(/,/g, ''));
  return negative ? -v : v;
}

const absBig = (v: bigint): bigint => (v < 0n ? -v : v);

export type FinGoldenVerdict = 'pass' | 'fail' | 'n/a';

export interface FinGoldenPairResult {
  verdict: FinGoldenVerdict;
  /** 저장값 − 골든값 × 배수 (둘 다 있을 때). 문자열 (정확한 정수) */
  diff: string | null;
  /** 진단: |diff| ≤ m (반올림 방향 차이까지 허용했을 때 맞는가) */
  withinOneUnit: boolean | null;
  cause: 'absent_both' | 'absent_stored' | 'absent_truth' | 'currency' | 'tolerance' | null;
}

/**
 * 허용 오차 비교 (실행 전 고정). 2|s − g·m| ≤ m 이면 PASS (m = 1 이면 정확히 일치).
 * 양쪽 모두 없음 = n/a (세지 않음), 한쪽만 있음 = FAIL, 통화가 다르면 FAIL
 */
export function compareWithTolerance(input: {
  stored: bigint | null;
  storedCurrency: string | null;
  truth: bigint | null;
  unit: TableUnit | null;
}): FinGoldenPairResult {
  const { stored, truth, unit } = input;
  if (stored === null && truth === null) {
    return { verdict: 'n/a', diff: null, withinOneUnit: null, cause: 'absent_both' };
  }
  if (stored === null) {
    return { verdict: 'fail', diff: null, withinOneUnit: null, cause: 'absent_stored' };
  }
  if (truth === null || unit === null) {
    return { verdict: 'fail', diff: null, withinOneUnit: null, cause: 'absent_truth' };
  }
  if (input.storedCurrency !== null && input.storedCurrency.trim() !== unit.currency) {
    return { verdict: 'fail', diff: null, withinOneUnit: null, cause: 'currency' };
  }
  const diff = stored - truth * unit.multiplier;
  const pass = 2n * absBig(diff) <= unit.multiplier;
  return {
    verdict: pass ? 'pass' : 'fail',
    diff: diff.toString(),
    withinOneUnit: absBig(diff) <= unit.multiplier,
    cause: pass ? null : 'tolerance',
  };
}

// ---------------------------------------------------------------------------
// 정답 파일 (맹검 라벨, DB 접근 없이 추출 파일만 보고 적는다)
// ---------------------------------------------------------------------------

const truthEntrySchema = z
  .object({
    corpCode: z.string().regex(/^[0-9]{8}$/),
    bsnsYear: z.number().int().min(2000).max(2100),
    fsDiv: z.enum(['CFS', 'OFS']),
    account: z.enum(FIN_GOLDEN_ACCOUNTS),
    status: z.enum(['present', 'absent']),
    /** 표에 인쇄된 그대로 (예: '(1,234)', '300,870,903') */
    value: z.string().max(40).optional(),
    /** 표 단위 (예: '백만원', '천원', 'USD') */
    unit: z.string().max(40).optional(),
    /** 출처 표·문단 (추출 파일의 sectionId·paraId 등) */
    source: z.string().max(200).optional(),
    note: z.string().max(500).optional(),
  })
  .strict()
  .superRefine((e, ctx) => {
    if (e.status === 'present' && (e.value === undefined || e.unit === undefined)) {
      ctx.addIssue({ code: 'custom', message: 'present 항목에는 value·unit 이 필요합니다.' });
    }
  });

const truthSchema = z
  .object({
    v: z.literal(1),
    labeledAt: z.string().optional(),
    method: z.string().optional(),
    entries: z.array(truthEntrySchema).min(1),
  })
  .strict();

export type FinGoldenTruthEntry = z.infer<typeof truthEntrySchema>;
export type FinGoldenTruth = z.infer<typeof truthSchema>;

/** 정답 항목 키 */
export const truthKey = (e: {
  corpCode: string;
  bsnsYear: number;
  fsDiv: string;
  account: string;
}): string => `${e.corpCode}|${e.bsnsYear}|${e.fsDiv}|${e.account}`;

/** 정답 파일 바이트 → sha256 확인 후 파싱. 해시가 다르거나 키가 겹치면 던진다 */
export function parseTruth(bytes: Uint8Array | string, expectSha256: string): FinGoldenTruth {
  if (!/^[0-9a-f]{64}$/i.test(expectSha256)) {
    throw new EvalGuardError('--expect-sha256 은 64자리 hex 여야 합니다.');
  }
  const actual = sha256Hex(bytes);
  if (actual !== expectSha256.toLowerCase()) {
    throw new EvalGuardError(`정답 파일 sha256 불일치 (기대 ${expectSha256}, 실제 ${actual})`);
  }
  const text = typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes);
  const truth = truthSchema.parse(JSON.parse(text));
  const seen = new Set<string>();
  for (const e of truth.entries) {
    const k = truthKey(e);
    if (seen.has(k)) throw new Error(`정답 항목 중복: ${k}`);
    seen.add(k);
  }
  return truth;
}

// ---------------------------------------------------------------------------
// 저장값 고르기 (U2)
// ---------------------------------------------------------------------------

/** account_key → 저장값. operating_income 은 '영업이익(손실)' 값이 있으면 그것, 없으면 '영업이익' (U2) */
export function storedValueFor(
  account: FinGoldenAccount,
  values: ReadonlyMap<string, bigint | null>,
): bigint | null {
  if (account === 'operating_income') {
    const loss = values.get('operating_income_loss');
    if (loss !== undefined && loss !== null) return loss;
    return values.get('operating_income') ?? null;
  }
  return values.get(account) ?? null;
}

/** DB 의 bigint 텍스트 → bigint (null·형식 오류는 null) */
export function parseDbInteger(v: unknown): bigint | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return /^-?[0-9]+$/.test(s) ? BigInt(s) : null;
}

// ---------------------------------------------------------------------------
// 0회 교차 확인 (fin_raw_statement)
// ---------------------------------------------------------------------------

/** 교차 확인 계정: account_key → (XBRL account_id, 우선 sj_div 순서) */
export const CROSSCHECK_ACCOUNTS: ReadonlyArray<{
  key: 'total_assets' | 'total_liabilities' | 'total_equity' | 'revenue' | 'net_income';
  accountId: string;
  sjDivs: readonly string[];
}> = Object.freeze([
  { key: 'total_assets', accountId: 'ifrs-full_Assets', sjDivs: ['BS'] },
  { key: 'total_liabilities', accountId: 'ifrs-full_Liabilities', sjDivs: ['BS'] },
  { key: 'total_equity', accountId: 'ifrs-full_Equity', sjDivs: ['BS'] },
  { key: 'revenue', accountId: 'ifrs-full_Revenue', sjDivs: ['IS', 'CIS'] },
  { key: 'net_income', accountId: 'ifrs-full_ProfitLoss', sjDivs: ['IS', 'CIS'] },
]);

/** 응답 금액 문자열 → bigint ('' · '-' · 형식 오류는 null). 쉼표는 지운다 */
export function parseRawAmount(v: unknown): bigint | null {
  if (typeof v !== 'string') return null;
  const s = v.trim().replace(/,/g, '');
  return /^-?[0-9]+$/.test(s) ? BigInt(s) : null;
}

/**
 * 원본 응답 body.list 에서 계정의 당기(thstrm)·전기(frmtrm) 금액을 고른다.
 * sjDivs 순서대로 account_id 가 같은 첫 행을 쓴다 (account_detail 이 있는 세부 행은 건너뛴다)
 */
export function pickRawAmounts(
  body: unknown,
  accountId: string,
  sjDivs: readonly string[],
): { thstrm: bigint | null; frmtrm: bigint | null; found: boolean } {
  const list =
    typeof body === 'object' && body !== null && Array.isArray((body as { list?: unknown }).list)
      ? ((body as { list: unknown[] }).list as Array<Record<string, unknown>>)
      : [];
  for (const sj of sjDivs) {
    const row = list.find(
      (r) =>
        typeof r === 'object' &&
        r !== null &&
        r.sj_div === sj &&
        r.account_id === accountId &&
        (r.account_detail === undefined || r.account_detail === '' || r.account_detail === '-'),
    );
    if (row) {
      return {
        thstrm: parseRawAmount(row.thstrm_amount),
        frmtrm: parseRawAmount(row.frmtrm_amount),
        found: true,
      };
    }
  }
  return { thstrm: null, frmtrm: null, found: false };
}

// ---------------------------------------------------------------------------
// 추출 범위 (사업보고서 재무제표 절)
// ---------------------------------------------------------------------------

/** 재무제표 절 제목인가 ('2. 연결재무제표', '4. 재무제표'. 주석·요약 제외) */
export function isStatementSectionHeading(text: string): boolean {
  const t = text.normalize('NFKC').replace(/\s+/g, '');
  return /^[0-9]+\.(연결)?재무제표$/.test(t);
}

/** 같은 수준 이상의 다음 절 제목인가 ('3. 연결재무제표 주석', 'IV. 이사의 경영진단…') */
export function isSectionBoundaryHeading(text: string): boolean {
  const t = text.normalize('NFKC').trim();
  return /^[0-9]+\.\s*\S/.test(t) || /^[IVX]+\.\s*\S/.test(t);
}

/** 표 단위 문장인가 ('(단위 : 백만원)') */
export function isUnitLine(text: string): boolean {
  return /단위\s*[:：]/.test(text.normalize('NFKC'));
}

/**
 * 재무제표 표의 단위 문장인가.
 * DART 사업보고서는 '(단위 : 백만원)' 을 칸 하나짜리 표 행으로 싣는다.
 * 칸이 여럿인 행('기본주당이익 (단위 : 원) | …')은 계정 행이므로 제외한다.
 */
export function isUnitStatement(kind: 'table_row' | 'heading' | 'para', text: string): boolean {
  if (!isUnitLine(text)) return false;
  return kind !== 'table_row' || !text.includes(' | ');
}

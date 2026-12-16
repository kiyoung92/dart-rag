// P4-M3 지분 골든 평가 (P4-24)·hyslr 격년 조회 가정 확인 (ADR-122) — 접속하지 않는 순수 함수 모음 (단위 테스트 대상).
// - 대상 회사·연도·단계별 호출 예산 (사용자 결정 2: 4개 회사 × FY2025·FY2023, 누적 상한 100회.
//   예상: ingest 4 × 16 + D001 페이지, stride 8, fetch-docs 8 — hyslr 를 해마다 받으면서(사용자 결정 8) ingest 가 4 × 14 에서 늘었다)
// - 누적 호출 장부(attempts.jsonl) 해석과 예산 계산: 상한은 누적, --budget 은 낮추기만 가능, 단계 상한도 누적
// - 정답 파일 스키마(보유자 이름 없음: 숫자·주식 종류·사유 코드만)와 sha256 고정 확인
// - 비교 규칙 (실행 전 고정)
//   · 지분율: 저장값은 제품의 pickGroupTotal 결과. 둘 다 골랐고 주식 종류가 같고 2|s − g| ≤ 10^(−d) 이면 PASS
//     (d = 인쇄된 소수 자릿수). 문서에 값이 있는데 저장값을 고르지 못하면 FAIL(사유 포함). 둘 다 없으면 n/a
//   · 발행주식 총수: 정규화한 주식 종류(se)가 같은 저장 행의 istc_totqy 가 인쇄된 정수와 정확히 같아야 PASS
//   · 게이트: 비교 가능한 쌍이 모두 PASS, 그리고 두 지표가 두 연도 모두 비교 가능한 회사가 3곳 이상
// - 격년 조회 비교기: 보고서 Y 의 기초(bsis) 와 보고서 Y−1 의 기말(trmend) 을 (nm_key, 주식 종류) 로 맞춰 정확히 비교
// - 사업보고서 절 제목 판별 (최대주주 및 특수관계인의 주식소유 현황, 주식의 총수 등)
// 지분 수·지분율은 bigint·정확 소수 문자열로만 계산한다 (Number 변환 금지). 이 파일은 제품 코드(src/)가 import 하지 않는다.

import { z } from 'zod';
import { isCommonStockKind, isPreferredStockKind } from '../../src/lib/ownership-view';
import { EvalGuardError, sha256Hex } from './eval-lib';

// ---------------------------------------------------------------------------
// 대상
// ---------------------------------------------------------------------------

export interface OwnGoldenCompany {
  corpCode: string;
  /** 발행 회사 이름 (공개 정보. 보유자 이름이 아니다) */
  corpName: string;
  /** list.json D001 예상 페이지 수 (P4-M0 스파이크 관찰값) */
  expectedD001Pages: number;
}

/** 사용자 결정 2: 대형사(보통주·우선주 합계 행), 5% 보고 다수, 금융지주(분산 최대주주), 최근 상장사 */
export const OWN_GOLDEN_COMPANIES: readonly OwnGoldenCompany[] = Object.freeze([
  { corpCode: '00126380', corpName: '삼성전자', expectedD001Pages: 2 },
  { corpCode: '00356361', corpName: 'LG화학', expectedD001Pages: 1 },
  { corpCode: '00382199', corpName: '신한지주', expectedD001Pages: 1 },
  { corpCode: '00139834', corpName: 'LG씨엔에스', expectedD001Pages: 1 },
]);

/** 기준 최신 사업연도 L (ingest 는 latestFiscalYear(now) 가 이 값일 때만 실행한다) */
export const OWN_GOLDEN_LATEST_YEAR = 2025;
/** 골든 비교 사업연도 (L, L−2. 정답 파일이 이 두 해로 고정되어 있다) */
export const OWN_GOLDEN_YEARS = [2025, 2023] as const;
/** 격년 조회 확인용 추가 hyslrSttus 연도 (L−1, L−3). ADR-122 확인 기록용 — 제품은 이제 이 연도도 받는다 (사용자 결정 8) */
export const OWN_STRIDE_EXTRA_YEARS = [2024, 2022] as const;
/** 격년 조회 비교 쌍 (보고서 Y, 보고서 Y−1) */
export const OWN_STRIDE_PAIRS: ReadonlyArray<readonly [number, number]> = Object.freeze([
  [2025, 2024],
  [2024, 2023],
  [2023, 2022],
  [2022, 2021],
] as const);
/** 사업보고서 */
export const OWN_GOLDEN_REPRT_CODE = '11011';
/** 두 지표가 두 연도 모두 비교 가능해야 하는 최소 회사 수 (게이트) */
export const OWN_GOLDEN_MIN_FULL_COMPANIES = 3;

// ---------------------------------------------------------------------------
// 호출 예산
// ---------------------------------------------------------------------------

/** 누적 호출 상한 (사용자 승인, P4-M0 와 같은 값. --budget 으로 낮추기만 가능) */
export const OWN_GOLDEN_TOTAL_CAP = 100;

export const OWN_CALL_PHASES = ['ingest', 'stride', 'fetch-docs'] as const;
export type OwnCallPhase = (typeof OWN_CALL_PHASES)[number];

/** 단계별 누적 상한 (재시도·D001 재조회 여유 포함) */
export const OWN_PHASE_CAPS: Readonly<Record<OwnCallPhase, number>> = Object.freeze({
  ingest: 75,
  stride: 10,
  'fetch-docs': 12,
});

export interface OwnPhasePlan {
  phase: OwnCallPhase;
  expected: number;
  cap: number;
  /** 계산 근거 (출력용) */
  basis: string;
}

/**
 * 단계별 예상 호출 수.
 * ingest = 회사 수 × (D001 을 뺀 지분 항목 수) + D001 예상 페이지 합. 항목 수는 제품 계획(targetOwnershipItems)에서 받는다
 * stride = 회사 수 × 추가 hyslr 연도 수, fetch-docs = 회사 수 × 골든 연도 수 (정정으로 접수번호가 다르면 늘어난다)
 */
export function ownGoldenPhasePlans(
  nonListItemsPerCompany: number,
  companies: readonly OwnGoldenCompany[] = OWN_GOLDEN_COMPANIES,
): OwnPhasePlan[] {
  if (!Number.isInteger(nonListItemsPerCompany) || nonListItemsPerCompany < 0) {
    throw new EvalGuardError('항목 수가 올바르지 않습니다.');
  }
  const pages = companies.map((c) => c.expectedD001Pages);
  const d001 = pages.reduce((a, b) => a + b, 0);
  return [
    {
      phase: 'ingest',
      expected: companies.length * nonListItemsPerCompany + d001,
      cap: OWN_PHASE_CAPS.ingest,
      basis: `${companies.length} × ${nonListItemsPerCompany} + D001 페이지 (${pages.join('+')})`,
    },
    {
      phase: 'stride',
      expected: companies.length * OWN_STRIDE_EXTRA_YEARS.length,
      cap: OWN_PHASE_CAPS.stride,
      basis: `${companies.length} × ${OWN_STRIDE_EXTRA_YEARS.length} (hyslrSttus ${OWN_STRIDE_EXTRA_YEARS.join('·')})`,
    },
    {
      phase: 'fetch-docs',
      expected: companies.length * OWN_GOLDEN_YEARS.length,
      cap: OWN_PHASE_CAPS['fetch-docs'],
      basis: `${companies.length} × ${OWN_GOLDEN_YEARS.length} (document.xml, 정정 접수번호가 다르면 추가)`,
    },
  ];
}

/** 누적 호출 장부 한 줄 (키·URL·쿼리 문자열 없음) */
export interface OwnAttempt {
  at: string;
  phase: OwnCallPhase;
  endpoint: string;
}

/** 장부 엔드포인트 이름 (URL 경로의 마지막 조각만, 형식이 다르면 'unknown') */
export function attemptEndpoint(url: string): string {
  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return 'unknown';
  }
  const last = pathname.split('/').pop() ?? '';
  return /^[A-Za-z]{1,40}\.(json|xml)$/.test(last) ? last : 'unknown';
}

/** 장부 한 줄을 만든다 (JSON + 개행) */
export function formatAttempt(a: OwnAttempt): string {
  return JSON.stringify({ at: a.at, phase: a.phase, endpoint: a.endpoint }) + '\n';
}

export interface AttemptCounts {
  /** 전체 시도 수 (해석하지 못한 줄도 1회로 센다: 장부가 깨져도 덜 세지 않게) */
  total: number;
  byPhase: Record<OwnCallPhase, number>;
  /** 해석하지 못한 줄 수 */
  unparsed: number;
}

/** 장부 본문 → 누적 시도 수 */
export function countAttempts(text: string): AttemptCounts {
  const byPhase: Record<OwnCallPhase, number> = { ingest: 0, stride: 0, 'fetch-docs': 0 };
  let total = 0;
  let unparsed = 0;
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    total++;
    let phase: unknown;
    try {
      phase = (JSON.parse(line) as { phase?: unknown }).phase;
    } catch {
      phase = undefined;
    }
    if (typeof phase === 'string' && (OWN_CALL_PHASES as readonly string[]).includes(phase)) {
      byPhase[phase as OwnCallPhase]++;
    } else {
      unparsed++;
    }
  }
  return { total, byPhase, unparsed };
}

/** --budget 값 해석: 0 이상 상한 이하 정수만 (높이기 불가) */
export function parseBudget(raw: string, cap: number = OWN_GOLDEN_TOTAL_CAP): number {
  if (!/^[0-9]{1,4}$/.test(raw)) throw new EvalGuardError('--budget 은 0 이상의 정수여야 합니다.');
  const n = Number.parseInt(raw, 10);
  if (n > cap) throw new EvalGuardError(`--budget 은 상한(${cap}회)보다 클 수 없습니다.`);
  return n;
}

export interface PhaseAllowance {
  /** 이번 실행에서 허용하는 최대 HTTP 시도 수 (가드 fetch 의 절대 상한) */
  dartCap: number;
  /** 단계 시작 전 검사 결과 */
  ok: boolean;
  reason: string | null;
  /** 누적 상한 min(budget, TOTAL_CAP) */
  effectiveCap: number;
}

/**
 * 단계 시작 전 검사와 이번 실행의 절대 상한.
 * - 시작 조건: spent + expected ≤ min(budget, TOTAL_CAP) 그리고 phaseSpent + expected ≤ phaseCap
 * - 절대 상한: min(effectiveCap − spent, phaseCap − phaseSpent) (음수면 0)
 */
export function phaseAllowance(input: {
  spent: number;
  phaseSpent: number;
  expected: number;
  phaseCap: number;
  budget: number;
  totalCap?: number;
}): PhaseAllowance {
  const totalCap = input.totalCap ?? OWN_GOLDEN_TOTAL_CAP;
  for (const v of [input.spent, input.phaseSpent, input.expected, input.phaseCap, input.budget]) {
    if (!Number.isInteger(v) || v < 0) throw new EvalGuardError('예산 입력이 올바르지 않습니다.');
  }
  const effectiveCap = Math.min(input.budget, totalCap);
  const dartCap = Math.max(
    0,
    Math.min(effectiveCap - input.spent, input.phaseCap - input.phaseSpent),
  );
  if (input.spent + input.expected > effectiveCap) {
    return {
      dartCap,
      ok: false,
      reason: `누적 예산 부족: 사용 ${input.spent} + 예상 ${input.expected} > 예산 ${effectiveCap}`,
      effectiveCap,
    };
  }
  if (input.phaseSpent + input.expected > input.phaseCap) {
    return {
      dartCap,
      ok: false,
      reason: `단계 상한 부족: 단계 사용 ${input.phaseSpent} + 예상 ${input.expected} > 단계 상한 ${input.phaseCap}`,
      effectiveCap,
    };
  }
  return { dartCap, ok: true, reason: null, effectiveCap };
}

// ---------------------------------------------------------------------------
// 정확 소수
// ---------------------------------------------------------------------------

interface ScaledDecimal {
  /** 값 × 10^scale */
  units: bigint;
  scale: number;
}

const DECIMAL_RE = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?$/;

/** 정확 소수 문자열 → (정수, 자릿수). 형식이 다르면 null */
export function parseDecimal(raw: string | null | undefined): ScaledDecimal | null {
  if (raw === null || raw === undefined) return null;
  const s = raw.trim();
  if (!DECIMAL_RE.test(s)) return null;
  const negative = s.startsWith('-');
  const body = negative ? s.slice(1) : s;
  const [int, frac = ''] = body.split('.');
  const units = BigInt(`${int}${frac}`);
  return { units: negative ? -units : units, scale: frac.length };
}

const pow10 = (n: number): bigint => 10n ** BigInt(n);
const absBig = (v: bigint): bigint => (v < 0n ? -v : v);

function rescale(d: ScaledDecimal, scale: number): bigint {
  return d.units * pow10(scale - d.scale);
}

/** 두 정확 소수가 같은 값인가 (자릿수가 달라도 값이 같으면 참: '1.50' = '1.5') */
export function decimalEquals(a: string | null, b: string | null): boolean | null {
  const x = parseDecimal(a);
  const y = parseDecimal(b);
  if (x === null || y === null) return null;
  const s = Math.max(x.scale, y.scale);
  return rescale(x, s) === rescale(y, s);
}

/**
 * 인쇄된 지분율 → 정확 소수. '52.00' · '52.00%' · ' 5.1 ' 을 받는다. 쉼표·부호·그 밖 문자는 null
 */
export function parsePrintedRate(raw: string): ScaledDecimal | null {
  const s = raw.normalize('NFKC').trim().replace(/%$/, '').trim();
  if (!/^(0|[1-9][0-9]{0,2})(\.[0-9]{1,6})?$/.test(s)) return null;
  return parseDecimal(s);
}

/** 인쇄된 주식 수 → bigint. '5,919,637,922' · '5919637922' 만 (부호·소수 없음) */
export function parsePrintedShares(raw: string): bigint | null {
  const s = raw.normalize('NFKC').trim().replace(/\s+/g, '');
  if (!/^[0-9]{1,3}(,[0-9]{3})*$|^[0-9]+$/.test(s)) return null;
  return BigInt(s.replace(/,/g, ''));
}

/** DB 의 bigint 텍스트 → bigint (null·형식 오류는 null) */
export function parseDbBigint(v: unknown): bigint | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return /^-?[0-9]+$/.test(s) ? BigInt(s) : null;
}

// ---------------------------------------------------------------------------
// 주식 종류 정규화
// ---------------------------------------------------------------------------

export const SHARE_KINDS = ['보통주', '우선주', '합계'] as const;
export type ShareKind = (typeof SHARE_KINDS)[number];

/**
 * stock_tot 의 se → 비교 종류. 보통주·우선주는 제품 규칙(isCommonStockKind·isPreferredStockKind, ADR-124)을 그대로 쓰고,
 * 합계는 NFKC·공백 제거 후 합계/계/총계. 그 밖은 null
 */
export function normalizeShareKind(se: string | null | undefined): ShareKind | null {
  if (se === null || se === undefined) return null;
  if (isCommonStockKind(se)) return '보통주';
  if (isPreferredStockKind(se)) return '우선주';
  const k = se.normalize('NFKC').replace(/\s+/g, '');
  if (k === '합계' || k === '계' || k === '총계') return '합계';
  return null;
}

/** 지분율 표의 주식 종류 비교 키: 보통주 계열은 '보통주', 우선주 계열은 '우선주', 그 밖은 NFKC·공백 제거 값 ('' 은 미기재) */
export function stockKindKey(stockKnd: string | null | undefined): string {
  if (isCommonStockKind(stockKnd)) return '보통주';
  if (isPreferredStockKind(stockKnd)) return '우선주';
  return (stockKnd ?? '').normalize('NFKC').replace(/\s+/g, '');
}

// ---------------------------------------------------------------------------
// 정답 파일 (맹검 라벨, DB 접근 없이 추출 파일만 보고 적는다. 보유자 이름은 넣지 않는다)
// ---------------------------------------------------------------------------

/** 정답에 쓸 수 있는 '없음' 사유 코드 (자유 서술 금지: 이름이 들어가지 않게) */
export const TRUTH_ABSENT_REASONS = [
  'section_missing',
  'no_total_row',
  'multiple_total_rows',
  'not_printed',
  'unreadable',
] as const;

/** 주식 종류 라벨: 짧은 한글·영문·숫자·괄호·공백만 (이름이 들어갈 자리가 아니다) */
const stockKindLabelSchema = z
  .string()
  .min(1)
  .max(20)
  .regex(/^[가-힣A-Za-z0-9()·\s]+$/);

/** 출처 위치: 추출 파일의 id 들 (예: 'f0-s1:0:p01234') */
const sourceRefSchema = z
  .string()
  .max(200)
  .regex(/^[A-Za-z0-9:_\-,. ]*$/);

const groupRateSchema = z
  .object({
    status: z.enum(['present', 'absent', 'ambiguous']),
    stockKind: stockKindLabelSchema.optional(),
    /** 표에 인쇄된 그대로 (예: '52.00') */
    printed: z.string().max(20).optional(),
    absentReason: z.enum(TRUTH_ABSENT_REASONS).optional(),
    source: sourceRefSchema.optional(),
  })
  .strict()
  .superRefine((g, ctx) => {
    if (g.status === 'present') {
      if (g.printed === undefined || g.stockKind === undefined) {
        ctx.addIssue({ code: 'custom', message: 'present 에는 printed·stockKind 가 필요합니다.' });
      } else if (parsePrintedRate(g.printed) === null) {
        ctx.addIssue({ code: 'custom', message: 'printed 지분율 형식이 올바르지 않습니다.' });
      }
    } else if (g.printed !== undefined) {
      ctx.addIssue({ code: 'custom', message: 'present 가 아니면 printed 를 적지 않습니다.' });
    }
  });

const issuedShareSchema = z
  .object({
    kind: z.enum(SHARE_KINDS),
    printed: z.string().max(30),
    source: sourceRefSchema.optional(),
  })
  .strict()
  .superRefine((s, ctx) => {
    if (parsePrintedShares(s.printed) === null) {
      ctx.addIssue({ code: 'custom', message: 'printed 주식 수 형식이 올바르지 않습니다.' });
    }
  });

const truthEntrySchema = z
  .object({
    corpCode: z.string().regex(/^[0-9]{8}$/),
    bsnsYear: z.number().int().min(2000).max(2100),
    groupRate: groupRateSchema,
    issuedShares: z.array(issuedShareSchema).max(10),
    /** 발행주식 총수 절이 없거나 읽을 수 없으면 사유 코드 */
    issuedSharesAbsentReason: z.enum(TRUTH_ABSENT_REASONS).optional(),
  })
  .strict()
  .superRefine((e, ctx) => {
    const kinds = e.issuedShares.map((s) => s.kind);
    if (new Set(kinds).size !== kinds.length) {
      ctx.addIssue({ code: 'custom', message: 'issuedShares 의 kind 가 겹칩니다.' });
    }
  });

const truthSchema = z
  .object({
    v: z.literal(1),
    labeledAt: z.string().max(40).optional(),
    method: z.string().max(300).optional(),
    entries: z.array(truthEntrySchema).min(1).max(50),
  })
  .strict();

export type OwnGoldenTruthEntry = z.infer<typeof truthEntrySchema>;
export type OwnGoldenTruth = z.infer<typeof truthSchema>;

export const ownTruthKey = (e: { corpCode: string; bsnsYear: number }): string =>
  `${e.corpCode}|${e.bsnsYear}`;

/** 정답 파일 바이트 → sha256 확인 후 파싱. 해시가 다르거나 (회사, 연도) 가 겹치면 던진다 */
export function parseOwnTruth(bytes: Uint8Array | string, expectSha256: string): OwnGoldenTruth {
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
    const k = ownTruthKey(e);
    if (seen.has(k)) throw new Error(`정답 항목 중복: ${k}`);
    seen.add(k);
  }
  return truth;
}

// ---------------------------------------------------------------------------
// 비교 규칙 (실행 전 고정)
// ---------------------------------------------------------------------------

export type OwnVerdict = 'pass' | 'fail' | 'n/a';

/** 저장 쪽 그룹 지분율 (제품 pickGroupTotal 결과를 요약한 것) */
export type StoredGroupRate =
  | { state: 'not_loaded' }
  | { state: 'no_total' | 'ambiguous' }
  | { state: 'picked'; rate: string | null; stockKind: string | null };

export interface RateCompareResult {
  verdict: OwnVerdict;
  cause:
    | 'absent_both'
    | 'ambiguous_both'
    | 'absent_truth'
    | 'truth_ambiguous'
    | 'stored_not_loaded'
    | 'stored_no_total'
    | 'stored_ambiguous'
    | 'stored_rate_null'
    | 'kind'
    | 'tolerance'
    | null;
  /** 저장값 − 정답값 (정확 소수 문자열) */
  diff: string | null;
  /** 인쇄된 소수 자릿수 */
  printedDecimals: number | null;
}

function formatScaled(units: bigint, scale: number): string {
  const neg = units < 0n;
  const digits = absBig(units)
    .toString()
    .padStart(scale + 1, '0');
  const body = scale === 0 ? digits : `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
  return neg ? `-${body}` : body;
}

/**
 * 그룹 지분율 비교. 정답 항목이 없으면 FAIL(absent_truth).
 * PASS: 둘 다 골랐고 주식 종류 키가 같고 2|s − g| ≤ 10^(−d)
 */
export function compareGroupRate(
  stored: StoredGroupRate,
  truth: OwnGoldenTruthEntry['groupRate'] | undefined,
): RateCompareResult {
  const base = { diff: null, printedDecimals: null };
  if (truth === undefined) return { verdict: 'fail', cause: 'absent_truth', ...base };
  const storedPicked = stored.state === 'picked';
  if (truth.status === 'absent') {
    return storedPicked
      ? { verdict: 'fail', cause: 'absent_truth', ...base }
      : { verdict: 'n/a', cause: 'absent_both', ...base };
  }
  if (truth.status === 'ambiguous') {
    return storedPicked
      ? { verdict: 'fail', cause: 'truth_ambiguous', ...base }
      : { verdict: 'n/a', cause: 'ambiguous_both', ...base };
  }
  // 정답 present
  if (stored.state === 'not_loaded')
    return { verdict: 'fail', cause: 'stored_not_loaded', ...base };
  if (stored.state === 'no_total') return { verdict: 'fail', cause: 'stored_no_total', ...base };
  if (stored.state !== 'picked') return { verdict: 'fail', cause: 'stored_ambiguous', ...base };
  const g = parsePrintedRate(truth.printed ?? '');
  const s = parseDecimal(stored.rate);
  if (s === null || g === null) {
    return {
      verdict: 'fail',
      cause: 'stored_rate_null',
      diff: null,
      printedDecimals: g?.scale ?? null,
    };
  }
  if (stockKindKey(stored.stockKind) !== stockKindKey(truth.stockKind)) {
    return { verdict: 'fail', cause: 'kind', diff: null, printedDecimals: g.scale };
  }
  const scale = Math.max(s.scale, g.scale);
  const diff = rescale(s, scale) - rescale(g, scale);
  // 2|diff| × 10^(−scale) ≤ 10^(−d)  ⇔  2|diff| ≤ 10^(scale − d)
  const pass = 2n * absBig(diff) <= pow10(scale - g.scale);
  return {
    verdict: pass ? 'pass' : 'fail',
    cause: pass ? null : 'tolerance',
    diff: formatScaled(diff, scale),
    printedDecimals: g.scale,
  };
}

/** 저장된 주식의 총수 행 (비교에 필요한 열만) */
export interface StoredShareRow {
  se: string;
  istcTotqy: bigint | null;
}

export interface ShareCompareResult {
  kind: ShareKind;
  verdict: OwnVerdict;
  cause: 'absent_stored' | 'ambiguous_stored' | 'stored_null' | 'absent_truth' | 'mismatch' | null;
  stored: string | null;
  truth: string | null;
}

/**
 * 발행주식 총수 비교. 정답의 종류마다 저장 행(정규화 se 가 같은 것)의 istc_totqy 와 정확히 비교한다.
 * 정답이 비어 있는데 저장 행이 있으면 저장 쪽 종류마다 FAIL(absent_truth). 둘 다 없으면 빈 결과(n/a)
 */
export function compareIssuedShares(
  stored: readonly StoredShareRow[],
  truth: OwnGoldenTruthEntry['issuedShares'] | undefined,
): ShareCompareResult[] {
  const byKind = new Map<ShareKind, StoredShareRow[]>();
  for (const r of stored) {
    const k = normalizeShareKind(r.se);
    if (k === null) continue;
    byKind.set(k, [...(byKind.get(k) ?? []), r]);
  }
  const items = truth ?? [];
  if (items.length === 0) {
    return [...byKind.keys()].map((kind) => ({
      kind,
      verdict: 'fail' as const,
      cause: 'absent_truth' as const,
      stored: byKind.get(kind)?.[0]?.istcTotqy?.toString() ?? null,
      truth: null,
    }));
  }
  return items.map((t) => {
    const g = parsePrintedShares(t.printed);
    const rows = byKind.get(t.kind) ?? [];
    const truthText = g === null ? null : g.toString();
    if (rows.length === 0) {
      return {
        kind: t.kind,
        verdict: 'fail',
        cause: 'absent_stored',
        stored: null,
        truth: truthText,
      };
    }
    if (rows.length > 1) {
      return {
        kind: t.kind,
        verdict: 'fail',
        cause: 'ambiguous_stored',
        stored: null,
        truth: truthText,
      };
    }
    const s = rows[0]!.istcTotqy;
    if (s === null) {
      return {
        kind: t.kind,
        verdict: 'fail',
        cause: 'stored_null',
        stored: null,
        truth: truthText,
      };
    }
    const ok = g !== null && s === g;
    return {
      kind: t.kind,
      verdict: ok ? 'pass' : 'fail',
      cause: ok ? null : 'mismatch',
      stored: s.toString(),
      truth: truthText,
    };
  });
}

export interface CompanyYearOutcome {
  corpCode: string;
  bsnsYear: number;
  rate: OwnVerdict;
  /** 종류별 결과 (비어 있으면 n/a) */
  shares: readonly OwnVerdict[];
}

export interface OwnGateResult {
  comparable: number;
  pass: number;
  fail: number;
  na: number;
  /** 두 지표가 두 연도 모두 비교 가능한 회사 */
  fullyComparableCompanies: string[];
  gate: boolean;
}

/** 게이트: 비교 가능한 쌍이 모두 PASS 이고 두 지표 × 두 연도가 비교 가능한 회사가 minCompanies 곳 이상 */
export function evaluateGate(
  outcomes: readonly CompanyYearOutcome[],
  years: readonly number[] = OWN_GOLDEN_YEARS,
  minCompanies: number = OWN_GOLDEN_MIN_FULL_COMPANIES,
): OwnGateResult {
  const all = outcomes.flatMap((o) => [o.rate, ...o.shares]);
  const comparable = all.filter((v) => v !== 'n/a');
  const pass = comparable.filter((v) => v === 'pass').length;
  const fail = comparable.length - pass;
  const corps = [...new Set(outcomes.map((o) => o.corpCode))];
  const full = corps.filter((c) =>
    years.every((y) => {
      const o = outcomes.find((x) => x.corpCode === c && x.bsnsYear === y);
      return o !== undefined && o.rate !== 'n/a' && o.shares.some((v) => v !== 'n/a');
    }),
  );
  return {
    comparable: comparable.length,
    pass,
    fail,
    na: all.length - comparable.length,
    fullyComparableCompanies: full,
    gate: fail === 0 && comparable.length > 0 && full.length >= minCompanies,
  };
}

// ---------------------------------------------------------------------------
// 격년 조회 비교기 (ADR-122)
// ---------------------------------------------------------------------------

/** 비교에 쓰는 최대주주 현황 행 (정규화 후) */
export interface StrideHolderRow {
  nmKey: string;
  stockKnd: string | null;
  isTotal: boolean;
  bsisCount: bigint | null;
  bsisRate: string | null;
  trmendCount: bigint | null;
  trmendRate: string | null;
}

export interface StridePairResult {
  /** 보고서 Y */
  year: number;
  /** 보고서 Y−1 */
  prevYear: number;
  status: 'compared' | 'n/a';
  /** 양쪽 모두 있는 (nm_key, 종류) 개별 행 수 */
  matched: number;
  /** 맞춘 행 중 Y 기초 ≠ Y−1 기말 (주식 수 또는 지분율) */
  mismatch: number;
  /** Y−1 에만 있고 기말 주식 수가 0 이 아닌 개별 행 */
  prevOnlyNonZero: number;
  /** Y 에만 있고 기초 주식 수가 0 이 아닌 개별 행 */
  curOnlyNonZero: number;
  /** 같은 키가 한 보고서에 여러 번 나온 개별 행 (비교에서 뺀다) */
  duplicateKeys: number;
  /** 합계 행: 종류별로 Y 기초 = Y−1 기말 인 종류 수 / 다른 종류 수 / 한쪽에만 있는 종류 수 */
  totalsEqual: number;
  totalsDiffer: number;
  totalsOneSided: number;
}

const isNonZero = (v: bigint | null): boolean => v !== null && v !== 0n;

function sameValue(
  aCount: bigint | null,
  aRate: string | null,
  bCount: bigint | null,
  bRate: string | null,
): boolean {
  if (aCount !== bCount) return false;
  if (aRate === null || bRate === null) return aRate === bRate;
  return decimalEquals(aRate, bRate) === true;
}

function keyed(rows: readonly StrideHolderRow[]): {
  map: Map<string, StrideHolderRow>;
  dup: Set<string>;
} {
  const map = new Map<string, StrideHolderRow>();
  const dup = new Set<string>();
  for (const r of rows) {
    const k = `${r.isTotal ? 'T' : 'H'}|${r.isTotal ? '' : r.nmKey}|${stockKindKey(r.stockKnd)}`;
    if (map.has(k)) dup.add(k);
    else map.set(k, r);
  }
  return { map, dup };
}

/**
 * 보고서 Y 의 기초 값과 보고서 Y−1 의 기말 값을 비교한다. 둘 중 하나라도 없으면(null) n/a.
 * 개별 행은 (nm_key, 주식 종류 키), 합계 행은 주식 종류 키로 맞춘다. 값은 정확히 비교한다
 */
export function compareStridePair(
  year: number,
  prevYear: number,
  cur: readonly StrideHolderRow[] | null,
  prev: readonly StrideHolderRow[] | null,
): StridePairResult {
  const result: StridePairResult = {
    year,
    prevYear,
    status: 'n/a',
    matched: 0,
    mismatch: 0,
    prevOnlyNonZero: 0,
    curOnlyNonZero: 0,
    duplicateKeys: 0,
    totalsEqual: 0,
    totalsDiffer: 0,
    totalsOneSided: 0,
  };
  if (cur === null || prev === null) return result;
  result.status = 'compared';
  const c = keyed(cur);
  const p = keyed(prev);
  const dup = new Set([...c.dup, ...p.dup]);
  result.duplicateKeys = dup.size;
  const keys = new Set([...c.map.keys(), ...p.map.keys()]);
  for (const k of keys) {
    if (dup.has(k)) continue;
    const a = c.map.get(k);
    const b = p.map.get(k);
    const isTotal = k.startsWith('T|');
    if (isTotal) {
      if (a && b) {
        if (sameValue(a.bsisCount, a.bsisRate, b.trmendCount, b.trmendRate)) result.totalsEqual++;
        else result.totalsDiffer++;
      } else {
        result.totalsOneSided++;
      }
      continue;
    }
    if (a && b) {
      result.matched++;
      if (!sameValue(a.bsisCount, a.bsisRate, b.trmendCount, b.trmendRate)) result.mismatch++;
    } else if (b && !a) {
      if (isNonZero(b.trmendCount)) result.prevOnlyNonZero++;
    } else if (a && !b) {
      if (isNonZero(a.bsisCount)) result.curOnlyNonZero++;
    }
  }
  return result;
}

/** ADR-122 판정: 비교한 쌍이 하나 이상이고 모든 쌍에서 prevOnlyNonZero = 0, mismatch = 0 이면 PASS */
export function strideVerdict(pairs: readonly StridePairResult[]): 'pass' | 'fail' | 'n/a' {
  const compared = pairs.filter((p) => p.status === 'compared');
  if (compared.length === 0) return 'n/a';
  return compared.every((p) => p.prevOnlyNonZero === 0 && p.mismatch === 0) ? 'pass' : 'fail';
}

// ---------------------------------------------------------------------------
// 추출 범위 (사업보고서 절 제목)
// ---------------------------------------------------------------------------

export type OwnSectionKind = 'major_holder' | 'share_total';

/** 제목 앞 번호('1.', '가.', 'IV.', '(1)', '1)')와 공백을 지운 NFKC 문자열 */
function headingCore(text: string): string {
  return text
    .normalize('NFKC')
    .trim()
    .replace(/^(\(?[0-9]{1,2}\)|\(?[가-하]\)|[0-9]{1,2}\.|[가-하]\.|[IVX]{1,5}\.)\s*/, '')
    .replace(/\s+/g, '');
}

const MAJOR_HOLDER_CORE = '최대주주및(그)?특수관계인의주식소유(현황|에관한사항)';

/**
 * 골든 절 제목이면 그 종류, 아니면 null.
 * - 제목 문단: 80자 이하이고 번호를 뺀 본문이 제목과 정확히 같다 ('최대주주 및 그 특수관계인의…' 변형 포함)
 * - 본문이 붙은 문단: 사업보고서에 따라 '1. 최대주주 및 특수관계인의 주식소유 현황 2023년 12월 말 현재…' 처럼
 *   제목과 본문이 한 문단으로 추출된다. 아라비아 숫자 절 번호('1.')로 시작할 때만 앞부분 일치로 최대주주 절로 본다
 */
export function ownSectionKindOf(text: string): OwnSectionKind | null {
  const t = headingCore(text);
  if (text.length <= 80) {
    if (new RegExp(`^${MAJOR_HOLDER_CORE}$`).test(t)) return 'major_holder';
    if (/^주식의총수(등|현황)?$/.test(t)) return 'share_total';
  }
  const numbered = /^[0-9]{1,2}\.\s*\S/.test(text.normalize('NFKC').trim());
  if (numbered && new RegExp(`^${MAJOR_HOLDER_CORE}`).test(t)) return 'major_holder';
  return null;
}

/** 같은 수준 이상의 다음 절 제목인가 ('2. 최대주주 변동현황', 'VIII. 임원 및 직원 등에 관한 사항') */
export function isOwnSectionBoundary(text: string): boolean {
  const t = text.normalize('NFKC').trim();
  return /^[0-9]{1,2}\.\s*\S/.test(t) || /^[IVX]{1,5}\.\s*\S/.test(t);
}

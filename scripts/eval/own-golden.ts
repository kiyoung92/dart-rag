// P4-M3 지분 골든 평가 실행기 (P4-24) + hyslr 격년 조회 가정 확인 (ADR-122). 로컬 전용 — CI 에 연결하지 않는다.
//
// 사용법 (저장소 루트에서, docker compose up -d db 후):
//   pnpm eval:own --help
//   pnpm eval:own --phase=plan         호출 0회·DB 접속 없음. 단계별 예상 호출·상한, 누적 사용량, 남은 예산을 보여 준다
//   pnpm eval:own --phase=ingest       평가 DB dart_api_eval 에 대상 4개 회사를 시드하고 제품 ownership.refresh 경로
//                                      (runOwnershipRefresh)로 실제 OpenDART 응답을 적재한다 (예상 4 × 16 + D001 5 = 69회, 단계 상한 75회)
//   pnpm eval:own --phase=stride       hyslrSttus 2024·2022 를 받아(예상 8회, 상한 10회, 캐시가 있으면 0회)
//                                      보고서 Y 기초 = 보고서 Y−1 기말 인지 비교한다 (ADR-122)
//   pnpm eval:own --phase=fetch-docs   적재된 사업보고서 접수번호의 document.xml 을 받는다 (예상 8회, 상한 12회)
//   pnpm eval:own --phase=extract      캐시 ZIP 에서 '최대주주 및 특수관계인의 주식소유 현황'·'주식의 총수 등' 절을 뽑아
//                                      spikes-output/p4m3-own-golden/ 에 쓴다 (호출 0회, 보유자 이름 포함 → 저장소 밖으로 내보내지 않는다)
//   pnpm eval:own --phase=compare --truth=<truth.json> --expect-sha256=<hex>
//                                      맹검 정답과 평가 DB 저장값을 고정 규칙으로 비교한다 (호출 0회)
//   pnpm eval:own --phase=drop         평가 DB dart_api_eval 삭제 (캐시·호출 장부는 남긴다)
//
// 안전 규칙 (코드로 강제한다):
// - 개발 DB 는 읽지도 쓰지도 않는다. 접속은 일회용 평가 DB dart_api_eval 뿐이다 (evalDbUrls: localhost·127.0.0.1:54339)
// - OpenDART 호출은 ingest·stride·fetch-docs 단계에서만. 다른 단계는 모든 fetch 를 막는다
// - 호출 장부: EVAL_CACHE_DIR/p4m3-own-golden/attempts.jsonl (0600) 에 HTTP 시도 "직전" 한 줄씩 {at, phase, endpoint} 를 남긴다
//   (키·URL·쿼리 문자열 없음). 시작할 때 이 파일로 누적 사용량을 세므로 상한(100회)은 실행 간 누적이다. --budget 은 낮추기만 가능.
//   단계마다 시작 전에 사용량 + 예상 ≤ min(예산, 100) 과 단계 누적 상한을 확인하고, 가드 fetch 의 절대 상한은
//   min(예산 − 사용량, 단계 상한 − 단계 사용량) 이다 (막힌 요청은 HTTP 를 보내지 않는다). 재시도는 1회까지만
// - 단계가 끝나면 평가 DB api_call_ledger 의 이번 실행 행 수를 장부·카운터와 대조해 출력한다
// - 캐시: EVAL_CACHE_DIR/p4m3-own-golden (기본 $HOME/dart-api-eval, 디렉터리 0700·파일 0600, 저장소 밖)
// - 출력: 건수·식별자(회사 코드·접수번호)·판정·주식 종류 라벨만. 접속 문자열·키는 마스킹한다.
//   보유자 이름·비고가 든 추출 파일은 gitignore 대상 spikes-output/p4m3-own-golden/ 에만 0600 으로 쓴다

import fs from 'node:fs';
import path from 'node:path';
import type pg from 'pg';
import { sql } from 'drizzle-orm';
import { getWorkerEnv } from '../../src/core/config/env';
import { extractDocument, type ExtractedParagraph } from '../../src/core/documents/extract';
import { safeUnzip } from '../../src/core/documents/unzip';
import { latestFiscalYear } from '../../src/core/financials/plan';
import { describeError } from '../../src/core/jobs/queue';
import { createOpenDartClient, type OpenDartClient } from '../../src/core/opendart/client';
import type { OwnershipRowsResult } from '../../src/core/opendart/types';
import { targetOwnershipItems } from '../../src/core/ownership/plan';
import { runOwnershipRefresh, type OwnershipRefreshResult } from '../../src/core/ownership/refresh';
import { normalizeHolderRows } from '../../src/core/ownership/rows';
import { systemClock } from '../../src/core/shared/clock';
import { createLogger, maskString, type Logger } from '../../src/core/shared/logger';
import { realSleep } from '../../src/core/shared/sleep';
import { createDb, createPool, type Db } from '../../src/db/client';
import { runMigrations } from '../../src/db/migrate';
import { pickGroupTotal } from '../../src/lib/ownership-view';
import {
  createEvalDb,
  cacheDir,
  displayPath,
  dropEvalDb,
  evalDbExists,
  evalDbUrls,
  type EvalDbUrls,
} from './eval-db';
import { EvalGuardError, makeGuardedFetch, newFetchCounter, sha256Hex } from './eval-lib';
import {
  OWN_GOLDEN_COMPANIES,
  OWN_GOLDEN_LATEST_YEAR,
  OWN_GOLDEN_REPRT_CODE,
  OWN_GOLDEN_TOTAL_CAP,
  OWN_GOLDEN_YEARS,
  OWN_STRIDE_EXTRA_YEARS,
  OWN_STRIDE_PAIRS,
  attemptEndpoint,
  compareGroupRate,
  compareIssuedShares,
  countAttempts,
  evaluateGate,
  formatAttempt,
  ownGoldenPhasePlans,
  ownSectionKindOf,
  ownTruthKey,
  isOwnSectionBoundary,
  parseBudget,
  parseDbBigint,
  parseOwnTruth,
  phaseAllowance,
  strideVerdict,
  compareStridePair,
  type AttemptCounts,
  type CompanyYearOutcome,
  type OwnCallPhase,
  type OwnGoldenCompany,
  type OwnPhasePlan,
  type OwnSectionKind,
  type StoredGroupRate,
  type StoredShareRow,
  type StrideHolderRow,
  type StridePairResult,
} from './own-golden-lib';

// ---------------------------------------------------------------------------
// 상수·인자
// ---------------------------------------------------------------------------

const PHASES = ['plan', 'ingest', 'stride', 'fetch-docs', 'extract', 'compare', 'drop'] as const;
type Phase = (typeof PHASES)[number];

const OUT_DIR = path.join(process.cwd(), 'spikes-output', 'p4m3-own-golden');
const CACHE_SUBDIR = 'p4m3-own-golden';
/** ZIP 해제·추출 상한 (워커 기본값과 같은 수준) */
const UNZIP_LIMITS = { maxUnzippedBytes: 100 * 1024 * 1024, maxEntries: 200 };
const EXTRACT_MAX_PARAGRAPHS = 200_000;
/** 절 하나에서 내보낼 최대 줄 수 (방어) */
const SECTION_MAX_LINES = 2_000;
/** 평가 DB 에서 비우기를 확인하는 지분 테이블 */
const OWN_TABLES = [
  'own_source_state',
  'own_major_holding',
  'own_filing_meta',
  'own_period_report',
  'own_holder',
  'own_holder_change',
  'own_share_total',
] as const;

/** 단계 시작 전에 원래 fetch 를 잡아 둔다 (단계에 따라 전역 fetch 를 막거나 가드로 바꾼다) */
const realFetch: typeof fetch = globalThis.fetch.bind(globalThis);

interface Args {
  phase: Phase | null;
  help: boolean;
  budget: number;
  truth?: string;
  expectSha256?: string;
}

function parseArgs(argv: readonly string[]): Args {
  const args: Args = { phase: null, help: false, budget: OWN_GOLDEN_TOTAL_CAP };
  for (const a of argv) {
    if (a === '--') continue;
    if (a === '--help' || a === '-h') args.help = true;
    else if (a.startsWith('--phase=')) {
      const p = a.slice('--phase='.length);
      if (!(PHASES as readonly string[]).includes(p)) fail(`알 수 없는 단계: ${p}`);
      args.phase = p as Phase;
    } else if (a.startsWith('--budget=')) {
      try {
        args.budget = parseBudget(a.slice('--budget='.length));
      } catch (err) {
        fail(err instanceof Error ? err.message : String(err));
      }
    } else if (a.startsWith('--truth=')) args.truth = a.slice('--truth='.length);
    else if (a.startsWith('--expect-sha256=')) {
      const v = a.slice('--expect-sha256='.length).toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(v)) fail('--expect-sha256 은 64자리 hex 여야 합니다.');
      args.expectSha256 = v;
    } else fail(`알 수 없는 인자: ${a}`);
  }
  return args;
}

const USAGE = `사용법: pnpm eval:own --phase=<${PHASES.join('|')}> [옵션]
  --budget=<N>             누적 호출 예산 (기본·최대 ${OWN_GOLDEN_TOTAL_CAP}, 낮추기만 가능)
  --truth=<path>           compare: 맹검 정답 JSON
  --expect-sha256=<hex>    compare: 정답 파일 sha256 (필수, 실행 전 기록한 값)
환경 변수: DATABASE_URL(localhost:54339, 평가 DB 이름은 dart_api_eval 로 바꿔 접속),
  OPENDART_API_KEY(ingest·stride·fetch-docs 만), EVAL_CACHE_DIR(기본 $HOME/dart-api-eval).`;

// ---------------------------------------------------------------------------
// 출력·종료
// ---------------------------------------------------------------------------

function out(msg: string): void {
  process.stdout.write(`[eval:own] ${maskString(msg)}\n`);
}

function fail(msg: string): never {
  process.stderr.write(`[eval:own] 실패: ${maskString(msg)}\n`);
  process.exit(1);
}

function ensurePrivateDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
}

/** spikes-output/p4m3-own-golden/ 에 0600 JSON 을 쓴다 (디렉터리 0700) */
function writeOut(name: string, data: unknown): string {
  ensurePrivateDir(OUT_DIR);
  const file = path.join(OUT_DIR, name);
  writeFileAtomic(file, JSON.stringify(data, null, 2) + '\n');
  return path.relative(process.cwd(), file);
}

/** 원자적으로 0600 파일을 쓴다 */
function writeFileAtomic(file: string, data: Uint8Array | string): void {
  const tmp = `${file}.partial`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}

process.once('SIGINT', () => process.exit(130));
process.once('SIGTERM', () => process.exit(143));

// ---------------------------------------------------------------------------
// 캐시·호출 장부
// ---------------------------------------------------------------------------

function ownCacheDir(): string {
  return path.join(cacheDir(), CACHE_SUBDIR);
}

function ensureCacheDirs(): void {
  // 상위 캐시 디렉터리도 0700 (eval-db 와 같은 규칙)
  ensurePrivateDir(cacheDir());
  ensurePrivateDir(ownCacheDir());
  ensurePrivateDir(path.join(ownCacheDir(), 'stride'));
  ensurePrivateDir(path.join(ownCacheDir(), 'docs'));
}

function attemptsFile(): string {
  return path.join(ownCacheDir(), 'attempts.jsonl');
}

/** 누적 시도 수 (장부가 없으면 0) */
function readAttempts(): AttemptCounts {
  const file = attemptsFile();
  return countAttempts(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
}

/**
 * 장부 먼저 기록하는 fetch: 가드(makeGuardedFetch)를 통과한 요청만 여기 온다.
 * 장부에 한 줄을 남긴 "다음" 실제 요청을 보낸다 (기록에 실패하면 요청하지 않는다)
 */
function ledgerFirstFetch(phase: OwnCallPhase): typeof fetch {
  return async (input, init) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    ensureCacheDirs();
    fs.appendFileSync(
      attemptsFile(),
      formatAttempt({ at: new Date().toISOString(), phase, endpoint: attemptEndpoint(url) }),
      { mode: 0o600 },
    );
    return realFetch(input, init);
  };
}

function strideCacheFile(corpCode: string, year: number): string {
  if (!/^[0-9]{8}$/.test(corpCode)) throw new Error('corp_code 형식이 올바르지 않습니다.');
  return path.join(ownCacheDir(), 'stride', `hyslr-${corpCode}-${year}.json`);
}

function docZipPath(rceptNo: string): string {
  if (!/^[0-9]{14}$/.test(rceptNo)) throw new Error('rcept_no 형식이 올바르지 않습니다.');
  return path.join(ownCacheDir(), 'docs', `${rceptNo}.zip`);
}

// ---------------------------------------------------------------------------
// 예산
// ---------------------------------------------------------------------------

/** D001 을 뺀 회사당 지분 항목 수 (제품 계획 그대로) */
function nonListItemsPerCompany(now: Date): number {
  return targetOwnershipItems(now).filter((i) => i.source !== 'd001_list').length;
}

function phasePlan(phase: OwnCallPhase, now: Date): OwnPhasePlan {
  const p = ownGoldenPhasePlans(nonListItemsPerCompany(now)).find((x) => x.phase === phase);
  if (!p) throw new Error(`단계 계획이 없습니다: ${phase}`);
  return p;
}

/** 단계 시작 전 검사. 통과하면 이번 실행의 절대 상한을 돌려준다 */
function checkPhaseBudget(phase: OwnCallPhase, expected: number, cap: number, budget: number) {
  const counts = readAttempts();
  const allowance = phaseAllowance({
    spent: counts.total,
    phaseSpent: counts.byPhase[phase],
    expected,
    phaseCap: cap,
    budget,
  });
  out(
    `[${phase}] 누적 사용 ${counts.total}회 (이 단계 ${counts.byPhase[phase]}회), 이번 예상 ${expected}회, ` +
      `단계 상한 ${cap}회, 누적 예산 ${allowance.effectiveCap}회, 이번 실행 절대 상한 ${allowance.dartCap}회`,
  );
  if (!allowance.ok) fail(`[${phase}] ${allowance.reason}. 호출하지 않고 종료합니다.`);
  return { counts, allowance };
}

// ---------------------------------------------------------------------------
// 평가 DB·클라이언트
// ---------------------------------------------------------------------------

function evalUrls(): EvalDbUrls {
  try {
    return evalDbUrls(process.env.DATABASE_URL);
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }
}

function makeLogger(): Logger {
  return createLogger({
    level: 'warn',
    sink: (_level, line) => process.stderr.write(line + '\n'),
    bindings: { proc: 'eval-own' },
  });
}

interface EvalConn {
  pool: pg.Pool;
  db: Db;
  close(): Promise<void>;
}

function openEval(urls: EvalDbUrls, logger: Logger): EvalConn {
  const pool = createPool(urls.eval, {
    max: 2,
    applicationName: 'dart-api-eval-own',
    onError: (err) => logger.warn('db.pool_error', { err }),
  });
  return { pool, db: createDb(pool), close: () => pool.end() };
}

/** 평가 DB 가 있어야 하는 단계 (ingest 가 만든다) */
async function requireEvalDb(urls: EvalDbUrls): Promise<void> {
  if (!(await evalDbExists(urls))) {
    fail('평가 DB dart_api_eval 이 없습니다. 먼저 --phase=ingest 를 실행하세요.');
  }
}

interface GuardedClient {
  client: OpenDartClient;
  counter: ReturnType<typeof newFetchCounter>;
}

function makeClient(phase: OwnCallPhase, dartCap: number, db: Db, logger: Logger): GuardedClient {
  const env = getWorkerEnv();
  const counter = newFetchCounter();
  const guarded = makeGuardedFetch(
    ledgerFirstFetch(phase),
    // Ollama 는 쓰지 않는다: 어떤 URL 의 origin 과도 같지 않은 빈 문자열로 둔다
    { ollama: '', dart: new URL(env.OPENDART_BASE_URL).origin },
    counter,
    dartCap,
  );
  globalThis.fetch = guarded;
  const client = createOpenDartClient({
    db,
    fetch: guarded,
    clock: systemClock,
    sleep: realSleep,
    logger: logger.child({ component: 'opendart' }),
    apiKey: env.OPENDART_API_KEY,
    baseUrl: env.OPENDART_BASE_URL,
    timeoutMs: env.DART_HTTP_TIMEOUT_MS,
    // 재시도는 상한 안에서 1회까지만
    maxRetries: Math.min(env.DART_MAX_RETRIES, 1),
    retryBaseMs: env.DART_RETRY_BASE_MS,
    softCap: env.DART_DAILY_SOFT_CAP,
    quotaResetHourKst: env.DART_QUOTA_RESET_HOUR_KST,
    documentMaxBytes: env.DOCUMENT_MAX_ZIP_MB * 1024 * 1024,
  });
  return { client, counter };
}

async function maxLedgerId(pool: pg.Pool): Promise<string> {
  const r = await pool.query<{ id: string }>(
    `SELECT coalesce(max(id), 0)::text AS id FROM api_call_ledger`,
  );
  return r.rows[0]?.id ?? '0';
}

/**
 * 이번 실행의 평가 DB 원장 행을 장부·카운터와 대조한다.
 * 원장은 가드가 막은 시도도 오류로 기록하므로 원장 행 = 보낸 시도 + 막힌 시도 이어야 한다
 */
async function crossCheckLedger(
  pool: pg.Pool,
  sinceId: string,
  phase: OwnCallPhase,
  attemptsBefore: AttemptCounts,
  counter: ReturnType<typeof newFetchCounter>,
): Promise<{ ledgerRows: number; byEndpoint: Record<string, number>; consistent: boolean }> {
  const r = await pool.query<{ endpoint: string; n: string }>(
    `SELECT endpoint, count(*)::text AS n FROM api_call_ledger WHERE id > $1::bigint
     GROUP BY endpoint ORDER BY endpoint`,
    [sinceId],
  );
  const byEndpoint: Record<string, number> = {};
  let ledgerRows = 0;
  for (const row of r.rows) {
    const n = Number.parseInt(row.n, 10);
    byEndpoint[row.endpoint] = n;
    ledgerRows += n;
  }
  const after = readAttempts();
  const appended = after.byPhase[phase] - attemptsBefore.byPhase[phase];
  const consistent = appended === counter.dart && ledgerRows === counter.dart + counter.blocked;
  out(
    `[${phase}] 장부 추가 ${appended}회, 가드 카운터 ${counter.dart}회 (막힘 ${counter.blocked}건), ` +
      `평가 DB 원장 ${ledgerRows}행 ${JSON.stringify(byEndpoint)} → ${consistent ? '일치' : '불일치'}; ` +
      `누적 사용 ${after.total}/${OWN_GOLDEN_TOTAL_CAP}회`,
  );
  return { ledgerRows, byEndpoint, consistent };
}

// ---------------------------------------------------------------------------
// 단계: plan (호출 0회, DB 접속 없음)
// ---------------------------------------------------------------------------

function phasePlanDryRun(args: Args): void {
  const now = systemClock.now();
  const latest = latestFiscalYear(now);
  const plans = ownGoldenPhasePlans(nonListItemsPerCompany(now));
  const counts = readAttempts();
  const effective = Math.min(args.budget, OWN_GOLDEN_TOTAL_CAP);
  const expectedTotal = plans.reduce((a, p) => a + p.expected, 0);
  out(
    `대상 회사 ${OWN_GOLDEN_COMPANIES.length}곳: ` +
      OWN_GOLDEN_COMPANIES.map((c) => `${c.corpName}(${c.corpCode})`).join(', '),
  );
  out(
    `골든 사업연도 ${OWN_GOLDEN_YEARS.join('·')}, 격년 확인 추가 연도 ${OWN_STRIDE_EXTRA_YEARS.join('·')}, ` +
      `latestFiscalYear(now) = ${latest} (ingest 조건 ${OWN_GOLDEN_LATEST_YEAR}: ${latest === OWN_GOLDEN_LATEST_YEAR ? '충족' : '불충족'})`,
  );
  for (const p of plans) {
    const a = phaseAllowance({
      spent: counts.total,
      phaseSpent: counts.byPhase[p.phase],
      expected: p.expected,
      phaseCap: p.cap,
      budget: args.budget,
    });
    out(
      `  ${p.phase}: 예상 ${p.expected}회 = ${p.basis}, 단계 상한 ${p.cap}회, 단계 사용 ${counts.byPhase[p.phase]}회 → ` +
        (a.ok ? '시작 가능' : `시작 불가 (${a.reason})`),
    );
  }
  out(
    `합계 예상 ${expectedTotal}회, 누적 상한 ${OWN_GOLDEN_TOTAL_CAP}회 (예산 ${effective}회), ` +
      `누적 사용 ${counts.total}회${counts.unparsed > 0 ? ` (해석 못 한 장부 줄 ${counts.unparsed})` : ''}, ` +
      `남은 예산 ${Math.max(0, effective - counts.total)}회`,
  );
  out(
    `호출 장부: ${displayPath(attemptsFile())}${fs.existsSync(attemptsFile()) ? '' : ' (아직 없음)'}`,
  );
  out('OpenDART 호출 0회, DB 접속 없음 (dry run)');
}

// ---------------------------------------------------------------------------
// 단계: ingest
// ---------------------------------------------------------------------------

async function seedCompanies(db: Db, now: Date): Promise<void> {
  const from = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  for (const c of OWN_GOLDEN_COMPANIES) {
    await db.execute(sql`
      INSERT INTO corp (corp_code, corp_name) VALUES (${c.corpCode}, ${c.corpName})
      ON CONFLICT (corp_code) DO NOTHING
    `);
    await db.execute(sql`
      INSERT INTO workspace_member (corp_code, effective_from, created_by)
      SELECT ${c.corpCode}, ${from}, 'eval'
      WHERE NOT EXISTS (
        SELECT 1 FROM workspace_member WHERE corp_code = ${c.corpCode} AND effective_to IS NULL
      )
    `);
  }
}

async function ownRowCount(pool: pg.Pool, corpCodes: readonly string[]): Promise<number> {
  let total = 0;
  for (const table of OWN_TABLES) {
    // 테이블 이름은 위 상수 목록에서만 온다
    const r = await pool.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM ${table} WHERE corp_code = ANY($1::text[])`,
      [corpCodes],
    );
    total += Number.parseInt(r.rows[0]?.n ?? '0', 10);
  }
  return total;
}

interface PeriodSnapshot {
  corpCode: string;
  bsnsYear: number;
  hyslrStatus: string | null;
  stockTotStatus: string | null;
  hyslrRceptNo: string | null;
  stockTotRceptNo: string | null;
  /** 합계 행의 주식 종류 라벨 (보유자 이름 아님) */
  totalRowKinds: string[];
  groupRate: StoredGroupRate;
  shareKinds: string[];
}

async function periodStatus(
  pool: pg.Pool,
  corpCode: string,
  source: 'hyslr' | 'stock_tot',
  year: number,
): Promise<{ status: string | null; rceptNo: string | null }> {
  const r = await pool.query<{ status: string; rcept_no: string | null }>(
    `SELECT status, rcept_no FROM own_period_report
     WHERE corp_code = $1 AND source = $2 AND bsns_year = $3 AND reprt_code = $4`,
    [corpCode, source, year, OWN_GOLDEN_REPRT_CODE],
  );
  const row = r.rows[0];
  return {
    status: row ? String(row.status) : null,
    rceptNo: row?.rcept_no ? String(row.rcept_no).trim() : null,
  };
}

async function snapshot(pool: pg.Pool, corpCode: string, year: number): Promise<PeriodSnapshot> {
  const hyslr = await periodStatus(pool, corpCode, 'hyslr', year);
  const stockTot = await periodStatus(pool, corpCode, 'stock_tot', year);
  let groupRate: StoredGroupRate = { state: 'not_loaded' };
  let totalRowKinds: string[] = [];
  if (hyslr.status === 'ok') {
    const totals = await pool.query<{
      stock_knd: string | null;
      bsis: string | null;
      trmend: string | null;
    }>(
      `SELECT stock_knd, bsis_posesn_stock_qota_rt::text AS bsis, trmend_posesn_stock_qota_rt::text AS trmend
       FROM own_holder
       WHERE corp_code = $1 AND bsns_year = $2 AND reprt_code = $3 AND is_total
       ORDER BY seq`,
      [corpCode, year, OWN_GOLDEN_REPRT_CODE],
    );
    const candidates = totals.rows.map((r) => ({
      stockKnd: r.stock_knd,
      bsisRate: r.bsis,
      trmendRate: r.trmend,
    }));
    totalRowKinds = candidates.map((c) => c.stockKnd ?? '(미기재)');
    // 제품 화면과 같은 규칙 (pickGroupTotal)
    const pick = pickGroupTotal(candidates);
    groupRate = pick.picked
      ? { state: 'picked', rate: pick.rate, stockKind: pick.row.stockKnd }
      : { state: pick.reason };
  }
  let shareKinds: string[] = [];
  if (stockTot.status === 'ok') {
    const rows = await pool.query<{ se: string }>(
      `SELECT se FROM own_share_total WHERE corp_code = $1 AND bsns_year = $2 AND reprt_code = $3 ORDER BY seq`,
      [corpCode, year, OWN_GOLDEN_REPRT_CODE],
    );
    shareKinds = rows.rows.map((r) => String(r.se));
  }
  return {
    corpCode,
    bsnsYear: year,
    hyslrStatus: hyslr.status,
    stockTotStatus: stockTot.status,
    hyslrRceptNo: hyslr.rceptNo,
    stockTotRceptNo: stockTot.rceptNo,
    totalRowKinds,
    groupRate,
    shareKinds,
  };
}

function summarizeRefresh(res: OwnershipRefreshResult) {
  return {
    outcome: res.outcome,
    stopReason: res.stopReason,
    ok: res.items.filter((i) => i.outcome === 'ok').length,
    noData: res.items.filter((i) => i.outcome === 'no_data').length,
    failed: res.items
      .filter((i) => i.outcome === 'failed')
      .map((i) => ({ source: i.source, bsnsYear: i.bsnsYear, errorClass: i.errorClass })),
  };
}

async function phaseIngest(args: Args): Promise<void> {
  const now = systemClock.now();
  const latest = latestFiscalYear(now);
  if (latest !== OWN_GOLDEN_LATEST_YEAR) {
    fail(
      `latestFiscalYear(now) = ${latest} 이라 실행하지 않습니다 (기준 ${OWN_GOLDEN_LATEST_YEAR}). ` +
        '대상 연도 상수를 고치고 plan 과 예산 승인을 다시 받으세요.',
    );
  }
  const plan = phasePlan('ingest', now);
  const { counts, allowance } = checkPhaseBudget('ingest', plan.expected, plan.cap, args.budget);

  const urls = evalUrls();
  if (!(await evalDbExists(urls))) await createEvalDb(urls);
  await runMigrations(urls.eval);
  out('평가 DB 준비 완료 (dart_api_eval)');

  const logger = makeLogger();
  const conn = openEval(urls, logger);
  try {
    const corpCodes = OWN_GOLDEN_COMPANIES.map((c) => c.corpCode);
    const existing = await ownRowCount(conn.pool, corpCodes);
    if (existing > 0) {
      fail(
        `평가 DB 에 대상 회사의 지분 행이 이미 ${existing}개 있습니다. 먼저 --phase=drop 을 실행하세요.`,
      );
    }
    await seedCompanies(conn.db, now);

    const sinceId = await maxLedgerId(conn.pool);
    const { client, counter } = makeClient('ingest', allowance.dartCap, conn.db, logger);

    const companies: Array<{ corpCode: string } & ReturnType<typeof summarizeRefresh>> = [];
    for (const c of OWN_GOLDEN_COMPANIES) {
      const res = await runOwnershipRefresh(
        {
          db: conn.db,
          client,
          clock: systemClock,
          logger: logger.child({ component: 'ownership' }),
          shouldYield: async () => false,
        },
        { corpCode: c.corpCode, reason: 'manual' },
      );
      const s = summarizeRefresh(res);
      companies.push({ corpCode: c.corpCode, ...s });
      out(
        `${c.corpCode}: ${s.outcome}${s.stopReason ? ` (${s.stopReason})` : ''}, ` +
          `ok ${s.ok}, no_data ${s.noData}, 실패 ${s.failed.length}` +
          (s.failed.length > 0
            ? ` [${s.failed.map((f) => `${f.source}${f.bsnsYear ?? ''}:${f.errorClass}`).join(', ')}]`
            : ''),
      );
      if (res.outcome !== 'completed') {
        out('실행이 완료되지 않아(halt·상한·양보) 다음 회사를 건너뜁니다.');
        break;
      }
    }

    const ledger = await crossCheckLedger(conn.pool, sinceId, 'ingest', counts, counter);
    const snapshots: PeriodSnapshot[] = [];
    for (const c of OWN_GOLDEN_COMPANIES) {
      for (const y of OWN_GOLDEN_YEARS) snapshots.push(await snapshot(conn.pool, c.corpCode, y));
    }
    for (const s of snapshots) {
      out(
        `${s.corpCode}-${s.bsnsYear}: hyslr ${s.hyslrStatus ?? '없음'}, stock_tot ${s.stockTotStatus ?? '없음'}, ` +
          `합계 행 종류 [${s.totalRowKinds.join(', ')}], 그룹 지분율 ${s.groupRate.state}, ` +
          `주식 총수 구분 [${s.shareKinds.join(', ')}]` +
          (s.hyslrRceptNo && s.stockTotRceptNo && s.hyslrRceptNo !== s.stockTotRceptNo
            ? ' (접수번호 다름)'
            : ''),
      );
    }
    const written = writeOut('ingest.json', {
      v: 1,
      phase: 'ingest',
      latestFiscalYear: latest,
      openDartCalls: counter.dart,
      blocked: counter.blocked,
      ledger,
      companies,
      snapshots: snapshots.map((s) => ({
        corpCode: s.corpCode,
        bsnsYear: s.bsnsYear,
        hyslrStatus: s.hyslrStatus,
        stockTotStatus: s.stockTotStatus,
        hyslrRceptNo: s.hyslrRceptNo,
        stockTotRceptNo: s.stockTotRceptNo,
        totalRowKinds: s.totalRowKinds,
        groupRateState: s.groupRate.state,
        shareKinds: s.shareKinds,
      })),
    });
    out(`결과: ${written}`);
    if (
      companies.some((c) => c.failed.length > 0 || c.outcome !== 'completed') ||
      companies.length !== OWN_GOLDEN_COMPANIES.length ||
      counter.blocked > 0 ||
      !ledger.consistent
    ) {
      process.exitCode = 1;
    }
  } finally {
    await conn.close();
  }
}

// ---------------------------------------------------------------------------
// 단계: stride
// ---------------------------------------------------------------------------

interface StrideCache {
  v: 1;
  corpCode: string;
  bsnsYear: number;
  result: OwnershipRowsResult;
}

function readStrideCache(corpCode: string, year: number): StrideCache | null {
  const file = strideCacheFile(corpCode, year);
  if (!fs.existsSync(file)) return null;
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as StrideCache;
  if (parsed.v !== 1 || parsed.corpCode !== corpCode || parsed.bsnsYear !== year) {
    throw new Error(`격년 캐시 형식이 올바르지 않습니다: ${corpCode}-${year}`);
  }
  return parsed;
}

/** 평가 DB 의 최대주주 현황 행 (ok 가 아니면 null) */
async function storedHolderRows(
  pool: pg.Pool,
  corpCode: string,
  year: number,
): Promise<StrideHolderRow[] | null> {
  const st = await periodStatus(pool, corpCode, 'hyslr', year);
  if (st.status !== 'ok') return null;
  const r = await pool.query<{
    nm_key: string;
    stock_knd: string | null;
    is_total: boolean;
    bc: string | null;
    br: string | null;
    tc: string | null;
    tr: string | null;
  }>(
    `SELECT nm_key, stock_knd, is_total,
            bsis_posesn_stock_co::text AS bc, bsis_posesn_stock_qota_rt::text AS br,
            trmend_posesn_stock_co::text AS tc, trmend_posesn_stock_qota_rt::text AS tr
     FROM own_holder
     WHERE corp_code = $1 AND bsns_year = $2 AND reprt_code = $3
     ORDER BY seq`,
    [corpCode, year, OWN_GOLDEN_REPRT_CODE],
  );
  return r.rows.map((x) => ({
    nmKey: String(x.nm_key),
    stockKnd: x.stock_knd,
    isTotal: x.is_total === true,
    bsisCount: parseDbBigint(x.bc),
    bsisRate: x.br,
    trmendCount: parseDbBigint(x.tc),
    trmendRate: x.tr,
  }));
}

/** 캐시한 hyslrSttus 응답 → 제품 정규화(normalizeHolderRows) 행. no_data 면 null */
function cachedHolderRows(cache: StrideCache): StrideHolderRow[] | null {
  if (cache.result.kind !== 'ok') return null;
  const normalized = normalizeHolderRows(cache.result.rows, { corpCode: cache.corpCode });
  return normalized.rows.map((r) => ({
    nmKey: r.nmKey,
    stockKnd: r.stockKnd,
    isTotal: r.isTotal,
    bsisCount: r.bsisPosesnStockCo,
    bsisRate: r.bsisPosesnStockQotaRt,
    trmendCount: r.trmendPosesnStockCo,
    trmendRate: r.trmendPosesnStockQotaRt,
  }));
}

async function phaseStride(args: Args): Promise<void> {
  const now = systemClock.now();
  const plan = phasePlan('stride', now);
  ensureCacheDirs();
  const todo: Array<{ company: OwnGoldenCompany; year: number }> = [];
  for (const company of OWN_GOLDEN_COMPANIES) {
    for (const year of OWN_STRIDE_EXTRA_YEARS) {
      if (readStrideCache(company.corpCode, year) === null) todo.push({ company, year });
    }
  }
  out(
    `[stride] 받을 응답 ${todo.length}개 (캐시 있음 ${plan.expected - todo.length}개, 계획 ${plan.expected}회)`,
  );

  const urls = evalUrls();
  await requireEvalDb(urls);
  const logger = makeLogger();
  const conn = openEval(urls, logger);
  const failures: Array<{ corpCode: string; bsnsYear: number; error: string }> = [];
  let calls = 0;
  let blocked = 0;
  let ledger: Awaited<ReturnType<typeof crossCheckLedger>> | null = null;
  try {
    if (todo.length > 0) {
      const { counts, allowance } = checkPhaseBudget('stride', todo.length, plan.cap, args.budget);
      const sinceId = await maxLedgerId(conn.pool);
      const { client, counter } = makeClient('stride', allowance.dartCap, conn.db, logger);
      for (const t of todo) {
        try {
          const result = await client.getMajorHolders(
            { corpCode: t.company.corpCode, bsnsYear: t.year, reprtCode: OWN_GOLDEN_REPRT_CODE },
            { purpose: 'ownership', corpCode: t.company.corpCode },
          );
          const cache: StrideCache = {
            v: 1,
            corpCode: t.company.corpCode,
            bsnsYear: t.year,
            result,
          };
          writeFileAtomic(strideCacheFile(t.company.corpCode, t.year), JSON.stringify(cache));
          out(`받음 hyslr ${t.company.corpCode}-${t.year} (${result.kind})`);
        } catch (err) {
          failures.push({
            corpCode: t.company.corpCode,
            bsnsYear: t.year,
            error: err instanceof Error ? err.name : 'Error',
          });
          out(`실패 hyslr ${t.company.corpCode}-${t.year}: ${describeError(err)}`);
          if (counter.blocked > 0) {
            out('호출 상한에 걸려 남은 요청을 보내지 않습니다.');
            break;
          }
        }
      }
      calls = counter.dart;
      blocked = counter.blocked;
      ledger = await crossCheckLedger(conn.pool, sinceId, 'stride', counts, counter);
    } else {
      out('[stride] OpenDART 호출 0회 (모두 캐시에 있음)');
    }

    // 비교: 2025·2023·2021 은 평가 DB(제품 적재), 2024·2022 는 캐시 응답을 제품 정규화로
    const extra = new Set<number>(OWN_STRIDE_EXTRA_YEARS);
    const companies: Array<{
      corpCode: string;
      verdict: ReturnType<typeof strideVerdict>;
      pairs: StridePairResult[];
    }> = [];
    for (const company of OWN_GOLDEN_COMPANIES) {
      const rowsByYear = new Map<number, StrideHolderRow[] | null>();
      const years = new Set(OWN_STRIDE_PAIRS.flatMap(([y, p]) => [y, p]));
      for (const y of years) {
        if (extra.has(y)) {
          const cache = readStrideCache(company.corpCode, y);
          rowsByYear.set(y, cache === null ? null : cachedHolderRows(cache));
        } else {
          rowsByYear.set(y, await storedHolderRows(conn.pool, company.corpCode, y));
        }
      }
      const pairs = OWN_STRIDE_PAIRS.map(([y, p]) =>
        compareStridePair(y, p, rowsByYear.get(y) ?? null, rowsByYear.get(p) ?? null),
      );
      const verdict = strideVerdict(pairs);
      companies.push({ corpCode: company.corpCode, verdict, pairs });
      for (const pr of pairs) {
        out(
          `${company.corpCode} ${pr.year}↔${pr.prevYear}: ${pr.status}, 맞춤 ${pr.matched}, 불일치 ${pr.mismatch}, ` +
            `prevOnlyNonZero ${pr.prevOnlyNonZero}, curOnlyNonZero ${pr.curOnlyNonZero}, 중복 키 ${pr.duplicateKeys}, ` +
            `합계 같음 ${pr.totalsEqual}·다름 ${pr.totalsDiffer}·한쪽만 ${pr.totalsOneSided}`,
        );
      }
      out(`${company.corpCode} 격년 판정: ${verdict}`);
    }
    const overall = strideVerdict(companies.flatMap((c) => c.pairs));
    out(`격년 조회 가정(ADR-122) 전체 판정: ${overall.toUpperCase()}`);
    const written = writeOut('stride.json', {
      v: 1,
      phase: 'stride',
      rule: '보고서 Y 기초(bsis) = 보고서 Y−1 기말(trmend), (nm_key, 주식 종류) 로 맞춰 정확히 비교. PASS = 모든 쌍에서 mismatch 0, prevOnlyNonZero 0',
      openDartCalls: calls,
      blocked,
      ledger,
      failures,
      verdict: overall,
      companies,
    });
    out(`결과: ${written}`);
    if (failures.length > 0 || blocked > 0 || (ledger !== null && !ledger.consistent)) {
      process.exitCode = 1;
    }
  } finally {
    await conn.close();
  }
}

// ---------------------------------------------------------------------------
// 단계: fetch-docs
// ---------------------------------------------------------------------------

interface DocTarget {
  id: string;
  corpCode: string;
  bsnsYear: number;
  hyslrRceptNo: string | null;
  stockTotRceptNo: string | null;
}

async function phaseFetchDocs(args: Args): Promise<void> {
  const now = systemClock.now();
  const plan = phasePlan('fetch-docs', now);
  const urls = evalUrls();
  await requireEvalDb(urls);
  ensureCacheDirs();
  const logger = makeLogger();
  const conn = openEval(urls, logger);
  try {
    const targets: DocTarget[] = [];
    for (const c of OWN_GOLDEN_COMPANIES) {
      for (const y of OWN_GOLDEN_YEARS) {
        const h = await periodStatus(conn.pool, c.corpCode, 'hyslr', y);
        const s = await periodStatus(conn.pool, c.corpCode, 'stock_tot', y);
        targets.push({
          id: `${c.corpCode}-${y}`,
          corpCode: c.corpCode,
          bsnsYear: y,
          hyslrRceptNo: h.status === 'ok' ? h.rceptNo : null,
          stockTotRceptNo: s.status === 'ok' ? s.rceptNo : null,
        });
      }
    }
    const rceptToCorp = new Map<string, string>();
    for (const t of targets) {
      for (const r of [t.hyslrRceptNo, t.stockTotRceptNo]) if (r) rceptToCorp.set(r, t.corpCode);
    }
    const rcepts = [...rceptToCorp.keys()].sort();
    const toFetch = rcepts.filter((r) => !fs.existsSync(docZipPath(r)));
    const noRcept = targets.filter((t) => !t.hyslrRceptNo && !t.stockTotRceptNo).map((t) => t.id);
    out(
      `[fetch-docs] 대상 ${targets.length}건, 접수번호 ${rcepts.length}개, 캐시 있음 ${rcepts.length - toFetch.length}개, ` +
        `받을 것 ${toFetch.length}개 (계획 ${plan.expected}회)` +
        (noRcept.length > 0 ? `, 접수번호 없음 ${noRcept.join(', ')}` : ''),
    );

    const fetched: Array<{ rceptNo: string; bytes: number; sha256: string }> = [];
    const failed: Array<{ rceptNo: string; error: string }> = [];
    let calls = 0;
    let blocked = 0;
    let ledger: Awaited<ReturnType<typeof crossCheckLedger>> | null = null;
    if (toFetch.length > 0) {
      const { counts, allowance } = checkPhaseBudget(
        'fetch-docs',
        toFetch.length,
        plan.cap,
        args.budget,
      );
      const sinceId = await maxLedgerId(conn.pool);
      const { client, counter } = makeClient('fetch-docs', allowance.dartCap, conn.db, logger);
      for (const rceptNo of toFetch) {
        try {
          const bytes = await client.downloadDocument(rceptNo, {
            purpose: 'document',
            corpCode: rceptToCorp.get(rceptNo) ?? null,
            rceptNo,
          });
          writeFileAtomic(docZipPath(rceptNo), bytes);
          fetched.push({ rceptNo, bytes: bytes.byteLength, sha256: sha256Hex(bytes) });
          out(`받음 ${rceptNo} (${bytes.byteLength} bytes)`);
        } catch (err) {
          failed.push({ rceptNo, error: err instanceof Error ? err.name : 'Error' });
          out(`실패 ${rceptNo}: ${describeError(err)}`);
          if (counter.blocked > 0) {
            out('호출 상한에 걸려 남은 요청을 보내지 않습니다.');
            break;
          }
        }
      }
      calls = counter.dart;
      blocked = counter.blocked;
      ledger = await crossCheckLedger(conn.pool, sinceId, 'fetch-docs', counts, counter);
    } else {
      out('[fetch-docs] OpenDART 호출 0회 (모두 캐시에 있음)');
    }
    const written = writeOut('fetch-docs.json', {
      v: 1,
      phase: 'fetch-docs',
      targets,
      openDartCalls: calls,
      blocked,
      ledger,
      fetched,
      failed,
    });
    out(`결과: ${written}, 캐시: ${displayPath(path.join(ownCacheDir(), 'docs'))}`);
    if (failed.length > 0 || blocked > 0 || noRcept.length > 0 || (ledger && !ledger.consistent)) {
      process.exitCode = 1;
    }
  } finally {
    await conn.close();
  }
}

// ---------------------------------------------------------------------------
// 단계: extract (호출 0회, DB 접속 없음)
// ---------------------------------------------------------------------------

interface ExtractLine {
  /** 파일 순번:문단 id (예: '0:p01234') */
  id: string;
  kind: ExtractedParagraph['kind'];
  text: string;
}

interface ExtractSection {
  sectionId: string;
  kind: OwnSectionKind;
  heading: string;
  lines: ExtractLine[];
  truncated: boolean;
}

/** 파일 문단에서 골든 절(최대주주 현황·주식의 총수)만 고른다. 같은 종류 제목이 절 안에서 반복되면 줄로 둔다 */
function goldenSections(fileSeq: number, paragraphs: ExtractedParagraph[]): ExtractSection[] {
  const sections: ExtractSection[] = [];
  // 반복문 안에서 바뀌므로 null 로 좁혀지지 않게 단언으로 선언한다
  let current = null as ExtractSection | null;
  for (const p of paragraphs) {
    if (p.kind === 'heading' || p.kind === 'para') {
      const kind = ownSectionKindOf(p.text);
      if (kind !== null && current?.kind !== kind) {
        current = {
          sectionId: `f${fileSeq}-s${sections.length + 1}`,
          kind,
          heading: p.text,
          lines: [],
          truncated: false,
        };
        sections.push(current);
        continue;
      }
      if (kind === null && current && isOwnSectionBoundary(p.text)) {
        current = null;
        continue;
      }
    }
    if (!current) continue;
    if (current.lines.length >= SECTION_MAX_LINES) {
      current.truncated = true;
      continue;
    }
    current.lines.push({ id: `${fileSeq}:${p.paraId}`, kind: p.kind, text: p.text });
  }
  return sections;
}

function phaseExtract(): void {
  const metaFile = path.join(OUT_DIR, 'fetch-docs.json');
  if (!fs.existsSync(metaFile))
    fail('fetch-docs.json 이 없습니다. 먼저 --phase=fetch-docs 를 실행하세요.');
  const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')) as { targets: DocTarget[] };
  const summary: Array<{
    id: string;
    file: string | null;
    majorHolderSections: number;
    shareTotalSections: number;
    lines: number;
    truncated: boolean;
    error: string | null;
  }> = [];
  for (const t of meta.targets) {
    const company = OWN_GOLDEN_COMPANIES.find((c) => c.corpCode === t.corpCode);
    const docs: Array<{ rceptNo: string; want: Set<OwnSectionKind> }> = [];
    if (t.hyslrRceptNo) docs.push({ rceptNo: t.hyslrRceptNo, want: new Set(['major_holder']) });
    if (t.stockTotRceptNo) {
      const same = docs.find((d) => d.rceptNo === t.stockTotRceptNo);
      if (same) same.want.add('share_total');
      else docs.push({ rceptNo: t.stockTotRceptNo, want: new Set(['share_total']) });
    }
    if (!company || docs.length === 0) {
      summary.push({
        id: t.id,
        file: null,
        majorHolderSections: 0,
        shareTotalSections: 0,
        lines: 0,
        truncated: false,
        error: 'no_rcept',
      });
      continue;
    }
    try {
      const documents = docs.map((d) => {
        const zipFile = docZipPath(d.rceptNo);
        if (!fs.existsSync(zipFile)) throw new EvalGuardError(`no_cache ${d.rceptNo}`);
        const bytes = new Uint8Array(fs.readFileSync(zipFile));
        const files = extractDocument(safeUnzip(bytes, UNZIP_LIMITS), {
          maxParagraphs: EXTRACT_MAX_PARAGRAPHS,
        });
        const sections = files.flatMap((f) =>
          goldenSections(f.seq, f.paragraphs).filter((s) => d.want.has(s.kind)),
        );
        return { rceptNo: d.rceptNo, zipSha256: sha256Hex(bytes), sections };
      });
      const all = documents.flatMap((d) => d.sections);
      const name = `extract-${t.id}.json`;
      // 라벨러가 보는 파일: 회사·연도·접수번호와 보고서 절 원문만 (DB 값 없음). 보유자 이름이 들어 있다 → 0600, 저장소 밖으로 내보내지 않는다
      writeOut(name, {
        v: 1,
        corpCode: t.corpCode,
        corpName: company.corpName,
        bsnsYear: t.bsnsYear,
        documents,
      });
      summary.push({
        id: t.id,
        file: name,
        majorHolderSections: all.filter((s) => s.kind === 'major_holder').length,
        shareTotalSections: all.filter((s) => s.kind === 'share_total').length,
        lines: all.reduce((a, s) => a + s.lines.length, 0),
        truncated: all.some((s) => s.truncated),
        error: null,
      });
    } catch (err) {
      summary.push({
        id: t.id,
        file: null,
        majorHolderSections: 0,
        shareTotalSections: 0,
        lines: 0,
        truncated: false,
        error:
          err instanceof EvalGuardError ? err.message : err instanceof Error ? err.name : 'Error',
      });
    }
  }
  for (const s of summary) {
    out(
      `${s.id}: 최대주주 절 ${s.majorHolderSections}, 주식 총수 절 ${s.shareTotalSections}, 줄 ${s.lines}` +
        (s.truncated ? ', 잘림' : '') +
        (s.error ? `, 오류 ${s.error}` : ''),
    );
  }
  const written = writeOut('extract-summary.json', { v: 1, openDartCalls: 0, summary });
  out(`결과: ${written} (OpenDART 호출 0회, 추출 파일은 보유자 이름 포함 — 저장소에 넣지 않는다)`);
  if (
    summary.some(
      (s) => s.error !== null || s.majorHolderSections === 0 || s.shareTotalSections === 0,
    )
  ) {
    process.exitCode = 1;
  }
}

// ---------------------------------------------------------------------------
// 단계: compare (호출 0회)
// ---------------------------------------------------------------------------

async function storedShareRows(
  pool: pg.Pool,
  corpCode: string,
  year: number,
): Promise<StoredShareRow[]> {
  const st = await periodStatus(pool, corpCode, 'stock_tot', year);
  if (st.status !== 'ok') return [];
  const r = await pool.query<{ se: string; istc: string | null }>(
    `SELECT se, istc_totqy::text AS istc FROM own_share_total
     WHERE corp_code = $1 AND bsns_year = $2 AND reprt_code = $3 ORDER BY seq`,
    [corpCode, year, OWN_GOLDEN_REPRT_CODE],
  );
  return r.rows.map((x) => ({ se: String(x.se), istcTotqy: parseDbBigint(x.istc) }));
}

async function phaseCompare(args: Args): Promise<void> {
  if (!args.truth) fail('--truth=<path> 가 필요합니다.');
  if (!args.expectSha256) fail('--expect-sha256=<hex> 가 필요합니다 (정답 파일을 고정한 값).');
  let truth;
  try {
    truth = parseOwnTruth(new Uint8Array(fs.readFileSync(args.truth)), args.expectSha256);
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }
  const byKey = new Map(truth.entries.map((e) => [ownTruthKey(e), e]));

  const urls = evalUrls();
  await requireEvalDb(urls);
  const conn = openEval(urls, makeLogger());
  const results: Array<{
    corpCode: string;
    bsnsYear: number;
    labeled: boolean;
    storedGroupRate: {
      state: StoredGroupRate['state'];
      rate: string | null;
      stockKind: string | null;
    };
    totalRowKinds: string[];
    rate: ReturnType<typeof compareGroupRate>;
    shares: ReturnType<typeof compareIssuedShares>;
  }> = [];
  try {
    for (const c of OWN_GOLDEN_COMPANIES) {
      for (const y of OWN_GOLDEN_YEARS) {
        const snap = await snapshot(conn.pool, c.corpCode, y);
        const entry = byKey.get(ownTruthKey({ corpCode: c.corpCode, bsnsYear: y }));
        const stored = await storedShareRows(conn.pool, c.corpCode, y);
        const rate = compareGroupRate(snap.groupRate, entry?.groupRate);
        const shares = entry
          ? compareIssuedShares(stored, entry.issuedShares)
          : // 라벨이 없는 (회사, 연도) 는 실패로 센다 (맹검 정답은 8건 모두를 덮어야 한다)
            [
              {
                kind: '보통주' as const,
                verdict: 'fail' as const,
                cause: 'absent_truth' as const,
                stored: null,
                truth: null,
              },
            ];
        results.push({
          corpCode: c.corpCode,
          bsnsYear: y,
          labeled: entry !== undefined,
          storedGroupRate: {
            state: snap.groupRate.state,
            rate: snap.groupRate.state === 'picked' ? snap.groupRate.rate : null,
            stockKind: snap.groupRate.state === 'picked' ? snap.groupRate.stockKind : null,
          },
          totalRowKinds: snap.totalRowKinds,
          rate,
          shares,
        });
      }
    }
  } finally {
    await conn.close();
  }

  const outcomes: CompanyYearOutcome[] = results.map((r) => ({
    corpCode: r.corpCode,
    bsnsYear: r.bsnsYear,
    rate: r.rate.verdict,
    shares: r.shares.map((s) => s.verdict),
  }));
  const gate = evaluateGate(outcomes);
  for (const r of results) {
    out(
      `${r.corpCode}-${r.bsnsYear}: 지분율 ${r.rate.verdict}${r.rate.cause ? ` (${r.rate.cause})` : ''}, ` +
        `주식 총수 [${r.shares.map((s) => `${s.kind} ${s.verdict}${s.cause ? `(${s.cause})` : ''}`).join(', ')}], ` +
        `합계 행 종류 [${r.totalRowKinds.join(', ')}]`,
    );
  }
  out(
    `비교 가능 ${gate.comparable}, PASS ${gate.pass}, FAIL ${gate.fail}, n/a ${gate.na}, ` +
      `두 지표·두 연도 비교 가능 회사 ${gate.fullyComparableCompanies.length}/${OWN_GOLDEN_COMPANIES.length}, ` +
      `게이트 ${gate.gate ? 'PASS' : 'FAIL'}`,
  );
  const written = writeOut('compare.json', {
    v: 1,
    truthSha256: args.expectSha256,
    openDartCalls: 0,
    rule: {
      rate: 'pickGroupTotal(저장 합계 행) 과 정답: 둘 다 있고 주식 종류가 같고 2|s − g| ≤ 10^(−d) (d = 인쇄된 소수 자릿수)',
      shares: '정규화한 주식 종류(se)가 같은 저장 행의 istc_totqy = 인쇄된 정수 (정확히)',
      gate: '비교 가능한 쌍 100% PASS 그리고 두 지표 × 두 연도 비교 가능한 회사 3곳 이상',
    },
    gate,
    results,
  });
  out(`결과: ${written}`);
  if (!gate.gate) process.exitCode = 1;
}

// ---------------------------------------------------------------------------
// 단계: drop
// ---------------------------------------------------------------------------

async function phaseDrop(): Promise<void> {
  const urls = evalUrls();
  await dropEvalDb(urls);
  out(
    `dart_api_eval 삭제 완료 (캐시·호출 장부는 ${displayPath(ownCacheDir())} 에 남는다; 누적 사용량은 줄지 않는다)`,
  );
}

// ---------------------------------------------------------------------------
// 진입점
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || args.phase === null) {
    process.stdout.write(USAGE + '\n');
    if (!args.help) process.exitCode = 1;
    return;
  }
  // 호출 단계가 아니면 네트워크를 쓰지 않는다: 모든 fetch 를 막는다 (호출 단계는 makeClient 가 가드로 바꾼다)
  if (args.phase !== 'ingest' && args.phase !== 'stride' && args.phase !== 'fetch-docs') {
    globalThis.fetch = () =>
      Promise.reject(new EvalGuardError('이 단계에서는 네트워크를 쓰지 않습니다.'));
  }
  switch (args.phase) {
    case 'plan':
      return phasePlanDryRun(args);
    case 'ingest':
      return phaseIngest(args);
    case 'stride':
      return phaseStride(args);
    case 'fetch-docs':
      return phaseFetchDocs(args);
    case 'extract':
      return phaseExtract();
    case 'compare':
      return phaseCompare(args);
    case 'drop':
      return phaseDrop();
  }
}

main().catch((err: unknown) => {
  // describeError: 비밀값 마스킹 + DB 오류는 이름·SQLSTATE·제약만
  fail(describeError(err));
});

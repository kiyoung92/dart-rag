// P3-M4 재무 골든 평가 실행기 (P3-24, 로컬 전용 — CI 에 연결하지 않는다).
//
// 사용법 (저장소 루트에서, docker compose up -d db 후):
//   pnpm eval:fin --help
//   pnpm eval:fin --phase=fetch        대상 8건(4개 회사 × 2개 사업연도)의 사업보고서 ZIP 을 받는다
//                                      (OpenDART document.xml, 예상 8회·상한 10회, 캐시가 있으면 0회)
//   pnpm eval:fin --phase=extract      캐시 ZIP 에서 재무제표 절의 표 행·단위 문장을 뽑아
//                                      spikes-output/p3m4-fin-golden/ 에 쓴다 (호출 0회)
//   pnpm eval:fin --phase=compare --truth=<truth.json> --expect-sha256=<hex>
//                                      맹검 정답과 저장값(fin_key_account)을 허용 오차로 비교한다 (호출 0회)
//   pnpm eval:fin --phase=crosscheck   fin_key_account 와 원본 응답(fin_raw_statement)의 당기·전기 금액 비교
//                                      (호출 0회, 같은 DART 데이터 계열이므로 보조 증거)
//   pnpm eval:fin --phase=drop         평가 DB dart_api_eval 삭제 (캐시는 남긴다)
//
// 안전 규칙 (코드로 강제한다):
// - 개발 DB dart_api 는 localhost·127.0.0.1:54339 에서만, 세션 기본값 읽기 전용 + READ ONLY 트랜잭션 안에서,
//   SELECT 문만 읽는다 (finGoldenReadUrl, assertSelectOnly). 끝나면 ROLLBACK 한다
// - OpenDART 호출은 fetch 단계에서만, 원장은 일회용 평가 DB dart_api_eval 에 쓴다 (evalDbUrls).
//   모든 fetch 를 가드로 감싸 OpenDART origin 만 허용하고, 호출 전마다 상한(10회)을 확인한다
// - 캐시: EVAL_CACHE_DIR/p3m4-fin-golden (기본 $HOME/dart-api-eval, 디렉터리 0700·파일 0600, 저장소 밖)
// - 출력: 건수·불리언·숫자·식별자(회사 코드·접수번호)만. 접속 문자열·키는 마스킹하고 보고서 본문은 출력하지 않는다
//   (추출 파일은 gitignore 대상 spikes-output/ 에만 쓴다)

import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { getWorkerEnv } from '../../src/core/config/env';
import { extractDocument, type ExtractedParagraph } from '../../src/core/documents/extract';
import { safeUnzip } from '../../src/core/documents/unzip';
import { describeError } from '../../src/core/jobs/queue';
import { createOpenDartClient } from '../../src/core/opendart/client';
import { systemClock } from '../../src/core/shared/clock';
import { createLogger, maskString, registerSecret } from '../../src/core/shared/logger';
import { realSleep } from '../../src/core/shared/sleep';
import { createDb, createPool } from '../../src/db/client';
import { runMigrations } from '../../src/db/migrate';
import {
  cacheDir,
  createEvalDb,
  displayPath,
  dropEvalDb,
  evalDbExists,
  evalDbUrls,
  type EvalDbUrls,
} from './eval-db';
import { EvalGuardError, makeGuardedFetch, newFetchCounter, sha256Hex } from './eval-lib';
import {
  CROSSCHECK_ACCOUNTS,
  FIN_GOLDEN_ACCOUNTS,
  FIN_GOLDEN_COMPANIES,
  FIN_GOLDEN_EXPECTED_CALLS,
  FIN_GOLDEN_MAX_CALLS,
  FIN_GOLDEN_REPRT_CODE,
  FIN_GOLDEN_YEARS,
  assertCallBudget,
  assertSelectOnly,
  compareWithTolerance,
  finGoldenReadUrl,
  isSectionBoundaryHeading,
  isStatementSectionHeading,
  isUnitStatement,
  parseDbInteger,
  parsePrintedNumber,
  parseTableUnit,
  parseTruth,
  pickRawAmounts,
  storedValueFor,
  truthKey,
  type FinGoldenAccount,
  type FinGoldenCompany,
  type FinGoldenPairResult,
} from './fin-golden-lib';

// ---------------------------------------------------------------------------
// 상수·인자
// ---------------------------------------------------------------------------

const PHASES = ['fetch', 'extract', 'compare', 'crosscheck', 'drop'] as const;
type Phase = (typeof PHASES)[number];

const OUT_DIR = path.join(process.cwd(), 'spikes-output', 'p3m4-fin-golden');
const CACHE_SUBDIR = 'p3m4-fin-golden';
/** ZIP 해제·추출 상한 (워커 기본값과 같은 수준) */
const UNZIP_LIMITS = { maxUnzippedBytes: 100 * 1024 * 1024, maxEntries: 200 };
const EXTRACT_MAX_PARAGRAPHS = 200_000;
/** 절 하나에서 내보낼 최대 줄 수 (방어) */
const SECTION_MAX_LINES = 5_000;

interface Args {
  phase: Phase | null;
  help: boolean;
  truth?: string;
  expectSha256?: string;
}

function parseArgs(argv: readonly string[]): Args {
  const args: Args = { phase: null, help: false };
  for (const a of argv) {
    if (a === '--') continue;
    if (a === '--help' || a === '-h') args.help = true;
    else if (a.startsWith('--phase=')) {
      const p = a.slice('--phase='.length);
      if (!(PHASES as readonly string[]).includes(p)) fail(`알 수 없는 단계: ${p}`);
      args.phase = p as Phase;
    } else if (a.startsWith('--truth=')) args.truth = a.slice('--truth='.length);
    else if (a.startsWith('--expect-sha256=')) {
      const v = a.slice('--expect-sha256='.length).toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(v)) fail('--expect-sha256 은 64자리 hex 여야 합니다.');
      args.expectSha256 = v;
    } else fail(`알 수 없는 인자: ${a}`);
  }
  return args;
}

const USAGE = `사용법: pnpm eval:fin --phase=<${PHASES.join('|')}> [옵션]
  --truth=<path>           compare: 맹검 정답 JSON
  --expect-sha256=<hex>    compare: 정답 파일 sha256 (필수, 실행 전 기록한 값)
환경 변수: DATABASE_URL(localhost:54339/dart_api), OPENDART_API_KEY(fetch 만),
  EVAL_CACHE_DIR(기본 $HOME/dart-api-eval).`;

// ---------------------------------------------------------------------------
// 출력·종료
// ---------------------------------------------------------------------------

function out(msg: string): void {
  process.stdout.write(`[eval:fin] ${maskString(msg)}\n`);
}

function fail(msg: string): never {
  process.stderr.write(`[eval:fin] 실패: ${maskString(msg)}\n`);
  process.exit(1);
}

function writeOut(name: string, data: unknown): string {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const file = path.join(OUT_DIR, name);
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  return path.relative(process.cwd(), file);
}

process.once('SIGINT', () => process.exit(130));
process.once('SIGTERM', () => process.exit(143));

// ---------------------------------------------------------------------------
// 개발 DB 읽기 전용 접속
// ---------------------------------------------------------------------------

interface ReadOnlyDb {
  query<T>(text: string, params?: unknown[]): Promise<T[]>;
  close(): Promise<void>;
}

/**
 * dart_api 에 읽기 전용으로 접속한다: 세션 기본값 default_transaction_read_only=on +
 * BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY. 접속 직후 DB 이름과 읽기 전용 여부를 다시 확인한다.
 * 모든 문장은 assertSelectOnly 를 거친다. close() 는 ROLLBACK 후 연결을 닫는다
 */
async function openReadOnlyDevDb(): Promise<ReadOnlyDb> {
  const raw = process.env.DATABASE_URL;
  if (raw) registerSecret(raw.trim());
  let url: string;
  try {
    url = finGoldenReadUrl(raw);
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }
  const u = new URL(url);
  if (u.password) registerSecret(decodeURIComponent(u.password));
  const client = new pg.Client({
    connectionString: url,
    application_name: 'dart-api-eval-fin',
    options: '-c default_transaction_read_only=on',
  });
  await client.connect();
  const guarded = async <T>(text: string, params: unknown[] = []): Promise<T[]> => {
    assertSelectOnly(text);
    const res = await client.query(text, params);
    return res.rows as T[];
  };
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const [check] = await guarded<{ db: string; ro: string }>(
      `SELECT current_database() AS db, current_setting('transaction_read_only') AS ro`,
    );
    if (check?.db !== 'dart_api' || check.ro !== 'on') {
      throw new EvalGuardError('개발 DB 읽기 전용 확인에 실패했습니다.');
    }
  } catch (err) {
    await client.end().catch(() => undefined);
    throw err;
  }
  return {
    query: guarded,
    close: async () => {
      try {
        await client.query('ROLLBACK');
      } finally {
        await client.end();
      }
    },
  };
}

// ---------------------------------------------------------------------------
// 대상 (회사 × 연도) 과 접수번호
// ---------------------------------------------------------------------------

interface Target {
  company: FinGoldenCompany;
  bsnsYear: number;
  /** fin_key_account 에 저장된 접수번호 (가장 많은 행이 쓰는 값). 없으면 null */
  rceptNo: string | null;
  /** 이 (회사, 연도, 기준) 의 서로 다른 접수번호 수 (H20 진단) */
  rceptCount: number;
  currency: string | null;
}

async function loadTargets(dev: ReadOnlyDb): Promise<Target[]> {
  const targets: Target[] = [];
  for (const company of FIN_GOLDEN_COMPANIES) {
    for (const year of FIN_GOLDEN_YEARS) {
      const rows = await dev.query<{ rcept_no: string; currency: string; n: string }>(
        `SELECT rcept_no, min(currency) AS currency, count(*)::text AS n
         FROM fin_key_account
         WHERE corp_code = $1 AND bsns_year = $2 AND reprt_code = $3 AND fs_div = $4
         GROUP BY rcept_no
         ORDER BY count(*) DESC, rcept_no DESC`,
        [company.corpCode, year, FIN_GOLDEN_REPRT_CODE, company.fsDiv],
      );
      const first = rows[0];
      targets.push({
        company,
        bsnsYear: year,
        rceptNo: first ? String(first.rcept_no).trim() : null,
        rceptCount: rows.length,
        currency: first ? String(first.currency).trim() : null,
      });
    }
  }
  return targets;
}

const targetId = (t: Target) => `${t.company.corpCode}-${t.bsnsYear}-${t.company.fsDiv}`;

// ---------------------------------------------------------------------------
// 캐시
// ---------------------------------------------------------------------------

function zipCacheDir(): string {
  return path.join(cacheDir(), CACHE_SUBDIR);
}

function ensureCacheDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  // 상위 캐시 디렉터리도 0700 (eval-db 와 같은 규칙)
  fs.chmodSync(path.dirname(dir), 0o700);
}

function zipPath(rceptNo: string): string {
  if (!/^[0-9]{14}$/.test(rceptNo)) throw new Error('rcept_no 형식이 올바르지 않습니다.');
  return path.join(zipCacheDir(), `${rceptNo}.zip`);
}

/** 원자적으로 0600 파일을 쓴다 */
function writeCacheFile(file: string, bytes: Uint8Array): void {
  const tmp = `${file}.partial`;
  fs.writeFileSync(tmp, bytes, { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}

// ---------------------------------------------------------------------------
// 단계: fetch
// ---------------------------------------------------------------------------

async function phaseFetch(): Promise<void> {
  // 1. 대상 접수번호 (개발 DB 읽기 전용)
  const dev = await openReadOnlyDevDb();
  let targets: Target[];
  try {
    targets = await loadTargets(dev);
  } finally {
    await dev.close();
  }
  const missing = targets.filter((t) => t.rceptNo === null);
  if (missing.length > 0) fail(`접수번호가 없는 대상: ${missing.map(targetId).join(', ')}`);
  const rcepts = [...new Set(targets.map((t) => t.rceptNo!))];
  const dir = zipCacheDir();
  ensureCacheDir(dir);
  const toFetch = rcepts.filter((r) => !fs.existsSync(zipPath(r)));
  out(
    `대상 ${targets.length}건, 접수번호 ${rcepts.length}개, 캐시 있음 ${rcepts.length - toFetch.length}개, ` +
      `받을 것 ${toFetch.length}개 (예상 ${FIN_GOLDEN_EXPECTED_CALLS}회, 상한 ${FIN_GOLDEN_MAX_CALLS}회)`,
  );
  if (toFetch.length > FIN_GOLDEN_MAX_CALLS) {
    fail(`받을 문서 수(${toFetch.length})가 호출 상한(${FIN_GOLDEN_MAX_CALLS})보다 많습니다.`);
  }
  if (toFetch.length === 0) {
    out('OpenDART 호출 0회 (모두 캐시에 있음)');
    return;
  }

  // 2. 평가 DB (원장 기록용) — 없으면 만들고 마이그레이션
  const env = getWorkerEnv();
  let urls: EvalDbUrls;
  try {
    urls = evalDbUrls(process.env.DATABASE_URL);
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }
  if (!(await evalDbExists(urls))) await createEvalDb(urls);
  await runMigrations(urls.eval);
  out('평가 DB 준비 완료 (dart_api_eval)');

  // 3. 가드 fetch: OpenDART origin 만, 상한 10회 (HTTP 시도마다 센다)
  const counter = newFetchCounter();
  const dartOrigin = new URL(env.OPENDART_BASE_URL).origin;
  const guarded = makeGuardedFetch(
    globalThis.fetch,
    // Ollama 는 쓰지 않는다: 어떤 URL 의 origin 과도 같지 않은 빈 문자열로 둔다
    { ollama: '', dart: dartOrigin },
    counter,
    FIN_GOLDEN_MAX_CALLS,
  );
  globalThis.fetch = guarded;

  const logger = createLogger({
    level: 'warn',
    sink: (_level, line) => process.stderr.write(line + '\n'),
    bindings: { proc: 'eval-fin' },
  });
  const pool = createPool(urls.eval, {
    max: 2,
    applicationName: 'dart-api-eval-fin',
    onError: (err) => logger.warn('db.pool_error', { err }),
  });
  const db = createDb(pool);
  const documentMaxBytes = env.DOCUMENT_MAX_ZIP_MB * 1024 * 1024;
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
    documentMaxBytes,
  });

  const fetched: Array<{ rceptNo: string; bytes: number; sha256: string }> = [];
  const failed: Array<{ rceptNo: string; error: string }> = [];
  try {
    for (const rceptNo of toFetch) {
      // 호출 전에 예산을 확인한다 (재시도까지 포함해 HTTP 시도 수로 센다)
      try {
        assertCallBudget(counter.dart, FIN_GOLDEN_MAX_CALLS);
      } catch (err) {
        out(err instanceof Error ? err.message : String(err));
        break;
      }
      const corpCode = targets.find((t) => t.rceptNo === rceptNo)!.company.corpCode;
      try {
        const bytes = await client.downloadDocument(rceptNo, { purpose: 'document', corpCode });
        writeCacheFile(zipPath(rceptNo), bytes);
        fetched.push({ rceptNo, bytes: bytes.byteLength, sha256: sha256Hex(bytes) });
        out(`받음 ${rceptNo} (${bytes.byteLength} bytes)`);
      } catch (err) {
        failed.push({ rceptNo, error: err instanceof Error ? err.name : 'Error' });
        out(`실패 ${rceptNo}: ${describeError(err)}`);
      }
    }
    const ledger = await pool.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM api_call_ledger WHERE endpoint = 'document.xml'`,
    );
    out(
      `OpenDART 호출 ${counter.dart}회 (막힘 ${counter.blocked}건), 평가 DB 원장 document.xml ${ledger.rows[0]?.n ?? '?'}행`,
    );
    const written = writeOut('fetch.json', {
      v: 1,
      targets: targets.map((t) => ({
        id: targetId(t),
        corpCode: t.company.corpCode,
        bsnsYear: t.bsnsYear,
        fsDiv: t.company.fsDiv,
        rceptNo: t.rceptNo,
        rceptCount: t.rceptCount,
        currency: t.currency,
      })),
      openDartCalls: counter.dart,
      blocked: counter.blocked,
      cap: FIN_GOLDEN_MAX_CALLS,
      fetched,
      failed,
    });
    out(`결과: ${written}, 캐시: ${displayPath(dir)}`);
    if (failed.length > 0 || counter.blocked > 0) process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

// ---------------------------------------------------------------------------
// 단계: extract (호출 0회)
// ---------------------------------------------------------------------------

interface ExtractLine {
  /** 파일 순번:문단 id (예: '0:p01234') */
  id: string;
  kind: ExtractedParagraph['kind'];
  text: string;
  /** 표 단위 문장이면 해석한 단위 (모르면 null) */
  unit?: string | null;
}

interface ExtractSection {
  sectionId: string;
  heading: string;
  lines: ExtractLine[];
  truncated: boolean;
}

/** 파일 문단에서 재무제표 절(연결·별도)만 고른다 */
function statementSections(fileSeq: number, paragraphs: ExtractedParagraph[]): ExtractSection[] {
  const sections: ExtractSection[] = [];
  let current: ExtractSection | null = null;
  for (const p of paragraphs) {
    if (p.kind === 'heading' || p.kind === 'para') {
      if (isStatementSectionHeading(p.text)) {
        current = {
          sectionId: `s${sections.length + 1}`,
          heading: p.text,
          lines: [],
          truncated: false,
        };
        sections.push(current);
        continue;
      }
      if (current && isSectionBoundaryHeading(p.text)) {
        current = null;
        continue;
      }
    }
    if (!current) continue;
    if (current.lines.length >= SECTION_MAX_LINES) {
      current.truncated = true;
      continue;
    }
    const line: ExtractLine = { id: `${fileSeq}:${p.paraId}`, kind: p.kind, text: p.text };
    if (isUnitStatement(p.kind, p.text)) {
      const m = /단위\s*[:：]\s*([^)\]]+)/.exec(p.text.normalize('NFKC'));
      line.unit = m ? (parseTableUnit(m[1]!)?.label ?? null) : null;
    }
    current.lines.push(line);
  }
  return sections;
}

async function phaseExtract(): Promise<void> {
  const fetchFile = path.join(OUT_DIR, 'fetch.json');
  if (!fs.existsSync(fetchFile)) fail('fetch.json 이 없습니다. 먼저 --phase=fetch 를 실행하세요.');
  const meta = JSON.parse(fs.readFileSync(fetchFile, 'utf8')) as {
    targets: Array<{
      id: string;
      corpCode: string;
      bsnsYear: number;
      fsDiv: string;
      rceptNo: string | null;
    }>;
  };
  const summary: Array<{
    id: string;
    rceptNo: string | null;
    file: string | null;
    sections: number;
    lines: number;
    tableRows: number;
    unitLines: number;
    error: string | null;
  }> = [];
  for (const t of meta.targets) {
    const company = FIN_GOLDEN_COMPANIES.find((c) => c.corpCode === t.corpCode);
    if (!t.rceptNo || !company) {
      summary.push({
        id: t.id,
        rceptNo: t.rceptNo,
        file: null,
        sections: 0,
        lines: 0,
        tableRows: 0,
        unitLines: 0,
        error: 'no_rcept',
      });
      continue;
    }
    const zipFile = zipPath(t.rceptNo);
    if (!fs.existsSync(zipFile)) {
      summary.push({
        id: t.id,
        rceptNo: t.rceptNo,
        file: null,
        sections: 0,
        lines: 0,
        tableRows: 0,
        unitLines: 0,
        error: 'no_cache',
      });
      continue;
    }
    try {
      const entries = safeUnzip(new Uint8Array(fs.readFileSync(zipFile)), UNZIP_LIMITS);
      const files = extractDocument(entries, { maxParagraphs: EXTRACT_MAX_PARAGRAPHS });
      const sections = files.flatMap((f) =>
        statementSections(f.seq, f.paragraphs).map((s) => ({
          ...s,
          sectionId: `f${f.seq}-${s.sectionId}`,
        })),
      );
      const lines = sections.flatMap((s) => s.lines);
      const name = `extract-${t.id}.json`;
      // 라벨러가 보는 파일: 회사·연도·접수번호와 보고서 표 행만 (DB 값 없음)
      writeOut(name, {
        v: 1,
        corpCode: t.corpCode,
        corpName: company.corpName,
        bsnsYear: t.bsnsYear,
        fsDiv: t.fsDiv,
        rceptNo: t.rceptNo,
        zipSha256: sha256Hex(new Uint8Array(fs.readFileSync(zipFile))),
        sections,
      });
      summary.push({
        id: t.id,
        rceptNo: t.rceptNo,
        file: name,
        sections: sections.length,
        lines: lines.length,
        tableRows: lines.filter((l) => l.kind === 'table_row').length,
        unitLines: lines.filter((l) => l.unit !== undefined).length,
        error: null,
      });
    } catch (err) {
      summary.push({
        id: t.id,
        rceptNo: t.rceptNo,
        file: null,
        sections: 0,
        lines: 0,
        tableRows: 0,
        unitLines: 0,
        error: err instanceof Error ? err.name : 'Error',
      });
    }
  }
  for (const s of summary) {
    out(
      `${s.id}: 절 ${s.sections}, 줄 ${s.lines}, 표 행 ${s.tableRows}, 단위 문장 ${s.unitLines}` +
        (s.error ? `, 오류 ${s.error}` : ''),
    );
  }
  const written = writeOut('extract-summary.json', { v: 1, openDartCalls: 0, summary });
  out(`결과: ${written} (OpenDART 호출 0회)`);
  if (summary.some((s) => s.error !== null || s.sections === 0)) process.exitCode = 1;
}

// ---------------------------------------------------------------------------
// 단계: compare (호출 0회)
// ---------------------------------------------------------------------------

async function storedValues(
  dev: ReadOnlyDb,
  company: FinGoldenCompany,
  year: number,
): Promise<{ values: Map<string, bigint | null>; currency: string | null }> {
  const rows = await dev.query<{ account_key: string; amount: string | null; currency: string }>(
    `SELECT account_key, thstrm_amount::text AS amount, currency
     FROM fin_key_account
     WHERE corp_code = $1 AND bsns_year = $2 AND reprt_code = $3 AND fs_div = $4`,
    [company.corpCode, year, FIN_GOLDEN_REPRT_CODE, company.fsDiv],
  );
  const values = new Map<string, bigint | null>();
  for (const r of rows) values.set(String(r.account_key), parseDbInteger(r.amount));
  return { values, currency: rows[0] ? String(rows[0].currency).trim() : null };
}

async function phaseCompare(args: Args): Promise<void> {
  if (!args.truth) fail('--truth=<path> 가 필요합니다.');
  if (!args.expectSha256) fail('--expect-sha256=<hex> 가 필요합니다 (정답 파일을 고정한 값).');
  let truth;
  try {
    truth = parseTruth(new Uint8Array(fs.readFileSync(args.truth)), args.expectSha256);
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }
  const byKey = new Map(truth.entries.map((e) => [truthKey(e), e]));

  const dev = await openReadOnlyDevDb();
  const pairs: Array<
    {
      corpCode: string;
      bsnsYear: number;
      fsDiv: string;
      account: FinGoldenAccount;
      stored: string | null;
      truthValue: string | null;
      unit: string | null;
      labeled: boolean;
    } & FinGoldenPairResult
  > = [];
  try {
    for (const company of FIN_GOLDEN_COMPANIES) {
      for (const year of FIN_GOLDEN_YEARS) {
        const { values, currency } = await storedValues(dev, company, year);
        for (const account of FIN_GOLDEN_ACCOUNTS) {
          const key = truthKey({
            corpCode: company.corpCode,
            bsnsYear: year,
            fsDiv: company.fsDiv,
            account,
          });
          const entry = byKey.get(key);
          const stored = storedValueFor(account, values);
          const unit = entry?.status === 'present' ? parseTableUnit(entry.unit ?? '') : null;
          const truthValue =
            entry?.status === 'present' ? parsePrintedNumber(entry.value ?? '') : null;
          // 라벨이 없는 항목은 비교하지 않고 실패로 센다 (맹검 정답은 48쌍 모두를 덮어야 한다)
          const result: FinGoldenPairResult = entry
            ? compareWithTolerance({ stored, storedCurrency: currency, truth: truthValue, unit })
            : { verdict: 'fail', diff: null, withinOneUnit: null, cause: 'absent_truth' };
          pairs.push({
            corpCode: company.corpCode,
            bsnsYear: year,
            fsDiv: company.fsDiv,
            account,
            stored: stored === null ? null : stored.toString(),
            truthValue: truthValue === null ? null : truthValue.toString(),
            unit: unit?.label ?? null,
            labeled: entry !== undefined,
            ...result,
          });
        }
      }
    }
  } finally {
    await dev.close();
  }

  const comparable = pairs.filter((p) => p.verdict !== 'n/a');
  const passed = comparable.filter((p) => p.verdict === 'pass');
  const failedPairs = comparable.filter((p) => p.verdict === 'fail');
  const companiesPassing = new Set(
    FIN_GOLDEN_COMPANIES.filter((c) =>
      FIN_GOLDEN_YEARS.every((y) =>
        pairs
          .filter((p) => p.corpCode === c.corpCode && p.bsnsYear === y && p.verdict !== 'n/a')
          .every((p) => p.verdict === 'pass'),
      ),
    ).map((c) => c.corpCode),
  );
  const gate = failedPairs.length === 0 && comparable.length > 0;
  out(
    `쌍 ${pairs.length}, 비교 가능 ${comparable.length}, PASS ${passed.length}, FAIL ${failedPairs.length}, ` +
      `n/a ${pairs.length - comparable.length}, 1단위 이내 ${comparable.filter((p) => p.withinOneUnit).length}, ` +
      `두 연도 모두 통과한 회사 ${companiesPassing.size}/${FIN_GOLDEN_COMPANIES.length}, 게이트 ${gate ? 'PASS' : 'FAIL'}`,
  );
  for (const p of failedPairs) {
    out(`FAIL ${p.corpCode} ${p.bsnsYear} ${p.fsDiv} ${p.account}: ${p.cause}`);
  }
  const written = writeOut('compare.json', {
    v: 1,
    truthSha256: args.expectSha256,
    openDartCalls: 0,
    tolerance: '2|stored − value × m| ≤ m (m = 표 단위 배수)',
    counts: {
      pairs: pairs.length,
      comparable: comparable.length,
      pass: passed.length,
      fail: failedPairs.length,
      na: pairs.length - comparable.length,
      withinOneUnit: comparable.filter((p) => p.withinOneUnit).length,
      companiesPassingBothYears: companiesPassing.size,
    },
    gate,
    pairs,
  });
  out(`결과: ${written}`);
  if (!gate) process.exitCode = 1;
}

// ---------------------------------------------------------------------------
// 단계: crosscheck (호출 0회, 보조 증거)
// ---------------------------------------------------------------------------

async function phaseCrosscheck(): Promise<void> {
  const dev = await openReadOnlyDevDb();
  const pairs: Array<{
    corpCode: string;
    bsnsYear: number;
    fsDiv: string;
    account: string;
    source: 'thstrm' | 'frmtrm';
    rawRceptNo: string;
    stored: string | null;
    raw: string | null;
    verdict: 'match' | 'mismatch' | 'n/a';
  }> = [];
  let rawBodies = 0;
  try {
    // 원본 응답: (회사, 연도, 기준) 별 가장 최근 버전 (사업보고서만)
    const raws = await dev.query<{
      corp_code: string;
      bsns_year: number | string;
      fs_div: string;
      rcept_no: string;
      body: unknown;
    }>(
      `SELECT DISTINCT ON (corp_code, bsns_year, fs_div)
              corp_code, bsns_year, fs_div, rcept_no, body
       FROM fin_raw_statement
       WHERE reprt_code = $1
       ORDER BY corp_code, bsns_year, fs_div, last_seen_at DESC, rcept_no DESC`,
      [FIN_GOLDEN_REPRT_CODE],
    );
    rawBodies = raws.length;
    for (const r of raws) {
      const corpCode = String(r.corp_code).trim();
      const year = Number(r.bsns_year);
      const fsDiv = String(r.fs_div).trim();
      // 당기 = 같은 연도, 전기 = 전년 (저장값은 각 연도의 자기 보고서 값)
      for (const [source, storedYear] of [
        ['thstrm', year],
        ['frmtrm', year - 1],
      ] as const) {
        const stored = await dev.query<{ account_key: string; amount: string | null }>(
          `SELECT account_key, thstrm_amount::text AS amount
           FROM fin_key_account
           WHERE corp_code = $1 AND bsns_year = $2 AND reprt_code = $3 AND fs_div = $4`,
          [corpCode, storedYear, FIN_GOLDEN_REPRT_CODE, fsDiv],
        );
        const storedMap = new Map(
          stored.map((s) => [String(s.account_key), parseDbInteger(s.amount)]),
        );
        for (const acc of CROSSCHECK_ACCOUNTS) {
          const picked = pickRawAmounts(r.body, acc.accountId, acc.sjDivs);
          const rawValue = source === 'thstrm' ? picked.thstrm : picked.frmtrm;
          const storedValue = storedMap.get(acc.key) ?? null;
          const verdict =
            rawValue === null || storedValue === null
              ? 'n/a'
              : rawValue === storedValue
                ? 'match'
                : 'mismatch';
          pairs.push({
            corpCode,
            bsnsYear: storedYear,
            fsDiv,
            account: acc.key,
            source,
            rawRceptNo: String(r.rcept_no).trim(),
            stored: storedValue === null ? null : storedValue.toString(),
            raw: rawValue === null ? null : rawValue.toString(),
            verdict,
          });
        }
      }
    }
  } finally {
    await dev.close();
  }
  const comparable = pairs.filter((p) => p.verdict !== 'n/a');
  const matched = comparable.filter((p) => p.verdict === 'match');
  const companies = new Set(comparable.map((p) => p.corpCode));
  const golden = new Set(FIN_GOLDEN_COMPANIES.map((c) => c.corpCode));
  const goldenPairs = comparable.filter((p) => golden.has(p.corpCode));
  out(
    `원본 응답 ${rawBodies}건, 회사 ${companies.size}곳, 쌍 ${pairs.length}, 비교 가능 ${comparable.length}, ` +
      `일치 ${matched.length}, 불일치 ${comparable.length - matched.length}, n/a ${pairs.length - comparable.length} ` +
      `(골든 회사 비교 가능 ${goldenPairs.length}, 일치 ${goldenPairs.filter((p) => p.verdict === 'match').length})`,
  );
  for (const p of comparable.filter((x) => x.verdict === 'mismatch')) {
    out(`불일치 ${p.corpCode} ${p.bsnsYear} ${p.fsDiv} ${p.account} (${p.source})`);
  }
  const written = writeOut('crosscheck.json', {
    v: 1,
    note: '같은 DART 데이터 계열(fnlttSinglAcntAll)과의 비교 — 독립 출처가 아니다',
    openDartCalls: 0,
    counts: {
      rawBodies,
      companies: companies.size,
      pairs: pairs.length,
      comparable: comparable.length,
      match: matched.length,
      mismatch: comparable.length - matched.length,
      na: pairs.length - comparable.length,
    },
    pairs,
  });
  out(`결과: ${written} (OpenDART 호출 0회)`);
  if (matched.length !== comparable.length) process.exitCode = 1;
}

// ---------------------------------------------------------------------------
// 단계: drop
// ---------------------------------------------------------------------------

async function phaseDrop(): Promise<void> {
  let urls: EvalDbUrls;
  try {
    urls = evalDbUrls(process.env.DATABASE_URL);
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }
  await dropEvalDb(urls);
  out(`dart_api_eval 삭제 완료 (캐시는 ${displayPath(zipCacheDir())} 에 남는다)`);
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
  // fetch 가 아닌 단계는 네트워크를 쓰지 않는다: 모든 fetch 를 막는다
  if (args.phase !== 'fetch') {
    globalThis.fetch = () =>
      Promise.reject(new EvalGuardError('이 단계에서는 네트워크를 쓰지 않습니다.'));
  }
  switch (args.phase) {
    case 'fetch':
      return phaseFetch();
    case 'extract':
      return phaseExtract();
    case 'compare':
      return phaseCompare(args);
    case 'crosscheck':
      return phaseCrosscheck();
    case 'drop':
      return phaseDrop();
  }
}

main().catch((err: unknown) => {
  // describeError: 비밀값 마스킹 + DB 오류는 이름·SQLSTATE·제약만
  fail(describeError(err));
});

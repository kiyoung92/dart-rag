// P2-M5 사업보고서 Q&A 평가 실행기 (로컬 전용, CI 에 연결하지 않는다 — PD-45~PD-50).
//
// 사용법 (저장소 루트에서, docker compose up -d db 와 Ollama 실행 후):
//   pnpm eval:qa --help
//   pnpm eval:qa --phase=index [--recreate]   평가 DB 생성·마이그레이션 → 시드 → 탐색·원문·색인 작업 실행
//                                             (OpenDART 2회 예상, 상한 3회) → 캐시 덤프 → 모델 내리기
//   pnpm eval:qa --phase=restore              캐시 덤프로 평가 DB 를 다시 만든다 (OpenDART·임베딩 없음)
//   pnpm eval:qa --phase=measure --golden=<blind.json> [--expect-sha256=<hex>] [--variants=K0,K1] [--reps=30]
//                                             키워드 다리 "이전" 측정: 문서 빈도·본문 길이·EXPLAIN·변형별 지연·K0 대비 같음
//                                             (변형별로 나눠 실행하면 measure.json 에 합쳐진다)
//   pnpm eval:qa --phase=retrieval --golden=<…> --labels=<labels.json> [--dry-validate]
//                                             [--variants=K0,K1,K3,K4,K5|product] [--reps=N]
//   pnpm eval:qa --phase=answer --golden=<…> --labels=<…>   createQaQuestion → qa.answer 작업 (qwen3:8b, 질문당 1회)
//   pnpm eval:qa --phase=drop                 평가 DB 삭제 (캐시 덤프는 남긴다)
//
// 안전 규칙 (코드로 강제한다):
// - DB: DATABASE_URL 이 localhost·127.0.0.1:54339 일 때만, DB 이름은 dart_api_eval 고정 (dart_api·dart_api_test 금지)
// - 네트워크: 모든 fetch 를 가드로 감싼다. Ollama(로컬 호스트만)와 index 단계의 OpenDART origin 만 허용,
//   OpenDART 호출은 최대 3회. 위반은 호출 전에 막고 비정상 종료한다
// - 제공자: 생성은 Ollama qwen3:8b 만 (LLM_PROVIDER·ANTHROPIC_*·OPENAI_* 는 읽지 않는다). Claude·OpenAI 호출 없음
// - 모델: index·measure·retrieval·answer 단계 끝과 프로세스 종료 시 bge-m3·qwen3:8b 를 내리고 /api/ps 를 기록한다
// - 출력: 건수·지연·순위·상태만 출력한다. 질문·보고서 본문·답변 텍스트·접속 정보·키는 출력하지 않는다
//   (원시 결과는 spikes-output/p2m5-eval/ — gitignore 대상)
// 'server-only' 를 쓰는 createQaQuestion 을 그대로 부르므로 package.json 스크립트가 tsx --conditions=react-server 로 실행한다.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { sql } from 'drizzle-orm';
import { getWorkerEnv } from '../../src/core/config/env';
import {
  DEFAULT_DOCUMENT_MAX_ENTRIES,
  DEFAULT_DOCUMENT_MAX_PARAGRAPHS,
  type DocumentWorkerConfig,
} from '../../src/core/documents/fetch';
import { describeError } from '../../src/core/jobs/queue';
import { enqueueJob, type QueueName } from '../../src/core/jobs/queues';
import { processNextJob } from '../../src/core/jobs/runner';
import { embedOllama } from '../../src/core/llm/embed-ollama';
import { dispatchStructuredGenerate } from '../../src/core/llm/generate';
import { markWorkerProcess } from '../../src/core/llm/runtime';
import type { LlmWorkerDeps, StructuredGenerateFn } from '../../src/core/llm/types';
import { readEffectiveProvider } from '../../src/core/llm-settings/repository';
import { createOpenDartClient } from '../../src/core/opendart/client';
import { OLLAMA_PROMPT_RESERVE } from '../../src/core/qa/answer';
import { extractKeywords } from '../../src/core/qa/keywords';
import { buildQuestionBlock } from '../../src/core/qa/prompt';
import { buildExcerpts, contextBudget, keywordLeg, vectorLeg } from '../../src/core/qa/retrieve';
import { fuseRrf } from '../../src/core/qa/rrf';
import { CHUNKER_VERSION } from '../../src/core/reports/chunk';
import { systemClock } from '../../src/core/shared/clock';
import { createLogger, maskString, type LogSink } from '../../src/core/shared/logger';
import { realSleep } from '../../src/core/shared/sleep';
import { createDb, createPool, type Db } from '../../src/db/client';
import { runMigrations } from '../../src/db/migrate';
import { createQaQuestion, normalizeQuestion } from '../../src/server/qa';
import { createHandlers } from '../../src/worker/handlers';
import {
  cacheDir,
  cacheFileName,
  createEvalDb,
  displayPath,
  dropEvalDb,
  dumpCache,
  evalDbExists,
  evalDbUrls,
  latestMigrationTag,
  restoreCache,
  seedEvalCorp,
  type EvalDbUrls,
} from './eval-db';
import {
  EVAL_CORP_CODE,
  EVAL_EMBED_MODEL,
  EVAL_GEN_MODEL,
  EVAL_RCEPT_NO,
  KEYWORD_VARIANTS,
  MAX_DART_CALLS,
  P2M5_GOLDEN_SHA256,
  P8_PROBE,
  assertOllamaOnly,
  buildAllowedOrigins,
  chooseKeywordVariant,
  compareRankings,
  firstHitRank,
  gates,
  hitAt,
  hitAtPrompt,
  makeGuardedFetch,
  mrr,
  newFetchCounter,
  parseGolden,
  parseGoldKey,
  parseLabels,
  pooledP95,
  round1,
  round3,
  sha256Hex,
  summarizeLatency,
  type AllowedOrigins,
  type ChunkSpan,
  type FetchCounter,
  type GoldLabels,
  type GoldenQuestion,
  type KeywordVariant,
  type VariantRetrieval,
} from './eval-lib';
import { runKeywordVariant, KEYWORD_VARIANT_QUERIES } from './keyword-variants';

// ---------------------------------------------------------------------------
// 상수
// ---------------------------------------------------------------------------

const PHASES = ['index', 'restore', 'measure', 'retrieval', 'answer', 'drop'] as const;
type Phase = (typeof PHASES)[number];

/** 평가용 Q&A 일일 상한 (재실행해도 cap_exceeded 가 나지 않게) */
const EVAL_QA_DAILY_CAP = 1000;
/** 탐색 기간 (env 최소값 365일 — 2025 사업보고서 1건만 창에 들어온다) */
const EVAL_LOOKBACK_DAYS = 365;
/** 작업 실행 반복 상한 */
const DRAIN_MAX_ITERATIONS = 500;
const WARMUP_RUNS = 3;
const DEFAULT_REPS = 30;
/** EXPLAIN 대상 질문 */
const EXPLAIN_IDS = ['b07', 'P8'] as const;
const OUT_DIR = path.join(process.cwd(), 'spikes-output', 'p2m5-eval');
const VECTORS_FILE = 'question-vectors.json';
const EVAL_ACTOR = 'eval';

// ---------------------------------------------------------------------------
// 인자
// ---------------------------------------------------------------------------

interface Args {
  phase: Phase | null;
  help: boolean;
  golden?: string;
  labels?: string;
  expectSha256: string;
  variants?: string[];
  reps?: number;
  dryValidate: boolean;
  recreate: boolean;
}

function parseArgs(argv: readonly string[]): Args {
  const args: Args = {
    phase: null,
    help: false,
    expectSha256: P2M5_GOLDEN_SHA256,
    dryValidate: false,
    recreate: false,
  };
  for (const a of argv) {
    if (a === '--') continue;
    if (a === '--help' || a === '-h') args.help = true;
    else if (a === '--dry-validate') args.dryValidate = true;
    else if (a === '--recreate') args.recreate = true;
    else if (a.startsWith('--phase=')) {
      const p = a.slice('--phase='.length);
      if (!(PHASES as readonly string[]).includes(p)) fail(`알 수 없는 단계: ${p}`);
      args.phase = p as Phase;
    } else if (a.startsWith('--golden=')) args.golden = a.slice('--golden='.length);
    else if (a.startsWith('--labels=')) args.labels = a.slice('--labels='.length);
    else if (a.startsWith('--expect-sha256=')) {
      const v = a.slice('--expect-sha256='.length).toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(v)) fail('--expect-sha256 은 64자리 hex 여야 합니다.');
      args.expectSha256 = v;
    } else if (a.startsWith('--variants=')) {
      args.variants = a
        .slice('--variants='.length)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (a.startsWith('--reps=')) {
      const n = Number(a.slice('--reps='.length));
      if (!Number.isInteger(n) || n < 0 || n > 1000) fail('--reps 는 0~1000 정수여야 합니다.');
      args.reps = n;
    } else fail(`알 수 없는 인자: ${a}`);
  }
  return args;
}

const USAGE = `사용법: pnpm eval:qa --phase=<${PHASES.join('|')}> [옵션]
  --golden=<path>          골든 질문 JSON (measure·retrieval·answer)
  --expect-sha256=<hex>    골든 sha256 (기본: P2-M5 고정값)
  --labels=<path>          정답 라벨 JSON (retrieval·answer)
  --dry-validate           retrieval: 라벨 검증만 하고 끝낸다
  --variants=<list>        measure: K0,K1,K3,K4,K5 중 일부 / retrieval: 그 목록 또는 product
  --reps=<n>               지연 측정 반복 수 (기본 measure 30, retrieval product 30·변형 0)
  --recreate               index: 평가 DB 가 있으면 지우고 다시 만든다
환경 변수: DATABASE_URL(localhost:54339), OPENDART_API_KEY, OLLAMA_BASE_URL(로컬), OLLAMA_EMBED_MODEL=bge-m3,
  EVAL_CACHE_DIR(기본 $HOME/dart-api-eval). LLM_PROVIDER·ANTHROPIC_*·OPENAI_* 는 읽지 않는다.`;

// ---------------------------------------------------------------------------
// 출력·종료
// ---------------------------------------------------------------------------

function out(msg: string): void {
  process.stdout.write(`[eval] ${maskString(msg)}\n`);
}

function fail(msg: string): never {
  process.stderr.write(`[eval] 실패: ${maskString(msg)}\n`);
  process.exit(1);
}

function writeOut(name: string, data: unknown): string {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const file = path.join(OUT_DIR, name);
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  return path.relative(process.cwd(), file);
}

/** 이 프로세스가 Ollama 를 썼을 수 있는가 (종료 시 모델 내리기) */
let ollamaTouched = false;

function ollamaStopCli(model: string): void {
  try {
    execFileSync('ollama', ['stop', model], { stdio: 'ignore' });
  } catch {
    // 올라와 있지 않거나 CLI 가 없으면 무시 (HTTP 로 확인한다)
  }
}

// 'exit' 는 정상 종료·process.exit 모두에서 실행된다 (동기 호출만 가능 — 스파이크와 같은 방식)
process.on('exit', () => {
  if (!ollamaTouched) return;
  ollamaStopCli(EVAL_EMBED_MODEL);
  ollamaStopCli(EVAL_GEN_MODEL);
});
process.once('SIGINT', () => process.exit(130));
process.once('SIGTERM', () => process.exit(143));

// ---------------------------------------------------------------------------
// 공용: 환경·DB·가드
// ---------------------------------------------------------------------------

interface EvalEnv {
  ollamaBaseUrl: string;
  dartBaseUrl: string;
  dartApiKey: string;
  env: ReturnType<typeof getWorkerEnv>;
  maxChars: number;
}

/** 워커 env 를 읽어 평가에 필요한 값만 꺼낸다 (LLM_PROVIDER·클라우드 키는 쓰지 않는다) */
function loadEvalEnv(): EvalEnv {
  const env = getWorkerEnv();
  if (env.OLLAMA_EMBED_MODEL !== EVAL_EMBED_MODEL) {
    fail(`OLLAMA_EMBED_MODEL 은 ${EVAL_EMBED_MODEL} 이어야 합니다.`);
  }
  // answer.ts 2b 와 같은 식 (Ollama)
  const maxChars = Math.max(
    0,
    Math.min(
      env.LLM_MAX_INPUT_CHARS,
      env.OLLAMA_NUM_CTX - env.LLM_MAX_OUTPUT_TOKENS - OLLAMA_PROMPT_RESERVE,
    ),
  );
  return {
    ollamaBaseUrl: env.OLLAMA_BASE_URL,
    dartBaseUrl: env.OPENDART_BASE_URL,
    dartApiKey: env.OPENDART_API_KEY,
    env,
    maxChars,
  };
}

interface Guard {
  allowed: AllowedOrigins;
  counter: FetchCounter;
  fetch: typeof fetch;
}

const originalFetch = globalThis.fetch;

/** 가드 fetch 를 만들고 globalThis.fetch 도 바꾼다 (주입하지 않은 경로까지 막는다) */
function installGuard(ev: EvalEnv, allowDart: boolean): Guard {
  let allowed: AllowedOrigins;
  try {
    allowed = buildAllowedOrigins({
      ollamaBaseUrl: ev.ollamaBaseUrl,
      dartBaseUrl: ev.dartBaseUrl,
      allowDart,
    });
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }
  const counter = newFetchCounter();
  const guarded = makeGuardedFetch(originalFetch, allowed, counter, MAX_DART_CALLS);
  globalThis.fetch = guarded;
  return { allowed, counter, fetch: guarded };
}

function assertNoViolation(guard: Guard): void {
  if (guard.counter.blocked > 0) {
    fail(`네트워크 가드 위반 ${guard.counter.blocked}건 (허용되지 않은 origin 또는 OpenDART 상한)`);
  }
}

function urlsOrFail(): EvalDbUrls {
  try {
    return evalDbUrls(process.env.DATABASE_URL);
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }
}

function openEvalDb(urls: EvalDbUrls, logger: ReturnType<typeof createLogger>) {
  const pool = createPool(urls.eval, {
    max: 2,
    applicationName: 'dart-api-eval',
    onError: (err) => logger.warn('db.pool_error', { err }),
  });
  return { db: createDb(pool), close: () => pool.end() };
}

/** 캡처 로거: 모든 줄을 모으고 warn·error 만 stderr 로 (로거가 이미 마스킹한다) */
function captureLogger() {
  const lines: Array<{ level: string; record: Record<string, unknown> }> = [];
  const sink: LogSink = (level, line) => {
    try {
      lines.push({ level, record: JSON.parse(line) as Record<string, unknown> });
    } catch {
      // 직렬화 실패 줄은 버린다
    }
    if (level === 'warn' || level === 'error') process.stderr.write(line + '\n');
  };
  const logger = createLogger({ level: 'info', sink, bindings: { proc: 'eval' } });
  return { logger, lines };
}

// ---------------------------------------------------------------------------
// Ollama: /api/ps 와 모델 내리기
// ---------------------------------------------------------------------------

async function ollamaPs(guard: Guard, ev: EvalEnv): Promise<string[]> {
  const res = await guard.fetch(new URL('/api/ps', ev.ollamaBaseUrl), { redirect: 'error' });
  if (!res.ok) throw new Error(`/api/ps HTTP ${res.status}`);
  const body = (await res.json()) as { models?: Array<{ name?: string; model?: string }> };
  return (body.models ?? []).map((m) => m.name ?? m.model ?? '?');
}

/** 올라와 있는 평가 모델만 내린다 (내려 있는 qwen3:8b 를 일부러 올리지 않는다). 끝난 뒤 /api/ps */
async function unloadModels(guard: Guard, ev: EvalEnv): Promise<string[]> {
  const loaded = await ollamaPs(guard, ev);
  for (const m of [EVAL_GEN_MODEL, EVAL_EMBED_MODEL]) {
    if (!loaded.some((n) => n === m || n === `${m}:latest`)) continue;
    if (m === EVAL_GEN_MODEL) {
      await guard
        .fetch(new URL('/api/generate', ev.ollamaBaseUrl), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: m, keep_alive: 0 }),
          redirect: 'error',
        })
        .then((r) => r.arrayBuffer())
        .catch(() => undefined);
    }
    ollamaStopCli(m);
  }
  // 내려가는 데 잠깐 걸릴 수 있다
  for (let i = 0; i < 20; i++) {
    const now = await ollamaPs(guard, ev);
    if (!now.some((n) => isEvalModel(n))) return now;
    await realSleep(500);
  }
  return ollamaPs(guard, ev);
}

/** 평가 모델 이름인가 (Ollama 는 태그 없는 이름을 :latest 로 보여 준다) */
const isEvalModel = (n: string): boolean =>
  [EVAL_EMBED_MODEL, EVAL_GEN_MODEL].some((m) => n === m || n === `${m}:latest`);

/** 단계 끝: 모델 내리기 + /api/ps 확인. 평가 모델이 남으면 실패 */
async function finishOllama(guard: Guard, ev: EvalEnv, before: string[]) {
  const after = await unloadModels(guard, ev);
  out(`/api/ps 이전: [${before.join(', ')}] → 이후: [${after.join(', ')}]`);
  if (after.some(isEvalModel)) fail('모델 내리기 후에도 평가 모델이 /api/ps 에 남아 있습니다.');
  return { before, after };
}

// ---------------------------------------------------------------------------
// 공용: 보고서·질문·벡터
// ---------------------------------------------------------------------------

interface EvalReport {
  id: number;
  rceptNo: string;
  chunkCount: number;
  embedModel: string;
}

async function loadReport(db: Db): Promise<EvalReport> {
  const res = await db.execute(sql`
    SELECT id, rcept_no, is_current, index_status, embed_model, chunker_version,
      (SELECT count(*) FROM report_chunk c WHERE c.report_id = report.id) AS chunks
    FROM report WHERE rcept_no = ${EVAL_RCEPT_NO}
  `);
  const r = res.rows[0] as
    | {
        id: number | string;
        rcept_no: string;
        is_current: boolean;
        index_status: string;
        embed_model: string | null;
        chunker_version: number | null;
        chunks: number | string;
      }
    | undefined;
  if (!r) fail(`보고서 ${EVAL_RCEPT_NO} 가 평가 DB 에 없습니다.`);
  const chunks = Number(r.chunks);
  if (
    !r.is_current ||
    r.index_status !== 'ready' ||
    r.embed_model !== EVAL_EMBED_MODEL ||
    Number(r.chunker_version) !== CHUNKER_VERSION ||
    chunks <= 1000
  ) {
    fail(
      `보고서 상태가 평가 조건과 다릅니다 (current=${r.is_current}, status=${r.index_status}, ` +
        `model=${r.embed_model}, chunker=${r.chunker_version}, chunks=${chunks})`,
    );
  }
  return { id: Number(r.id), rceptNo: r.rcept_no, chunkCount: chunks, embedModel: r.embed_model };
}

interface PreparedQuestion {
  id: string;
  /** createQaQuestion 에 넘기는 정규화된 질문 (출력하지 않는다) */
  question: string;
  keywords: string[];
}

function prepareQuestions(golden: readonly GoldenQuestion[]): PreparedQuestion[] {
  return golden.map((g) => {
    const q = normalizeQuestion(g.q);
    if (q === null) fail(`질문 길이가 제품 제한을 벗어납니다: ${g.id}`);
    return { id: g.id, question: q, keywords: extractKeywords(q) };
  });
}

function readGolden(args: Args): { golden: GoldenQuestion[]; sha256: string } {
  if (!args.golden) fail('--golden 이 필요합니다.');
  const bytes = fs.readFileSync(args.golden);
  try {
    return { golden: parseGolden(bytes, args.expectSha256), sha256: sha256Hex(bytes) };
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }
}

interface VectorCache {
  v: 1;
  goldenSha256: string;
  model: string;
  vectors: Record<string, number[]>;
}

/** 질문 벡터: 캐시(골든 sha256·모델 일치)가 있으면 쓰고, 없으면 bge-m3 로 1회 임베딩해 저장한다 */
async function questionVectors(
  questions: readonly PreparedQuestion[],
  goldenSha256: string,
  guard: Guard,
  ev: EvalEnv,
): Promise<{ vectors: Map<string, number[]>; cached: boolean }> {
  const file = path.join(cacheDir(), VECTORS_FILE);
  if (fs.existsSync(file)) {
    const c = JSON.parse(fs.readFileSync(file, 'utf8')) as VectorCache;
    if (
      c.v === 1 &&
      c.goldenSha256 === goldenSha256 &&
      c.model === EVAL_EMBED_MODEL &&
      questions.every((q) => Array.isArray(c.vectors[q.id]))
    ) {
      return {
        vectors: new Map(questions.map((q) => [q.id, c.vectors[q.id] as number[]])),
        cached: true,
      };
    }
  }
  ollamaTouched = true;
  const res = await embedOllama(
    { fetch: guard.fetch, baseUrl: ev.ollamaBaseUrl, model: EVAL_EMBED_MODEL },
    questions.map((q) => q.question),
  );
  const vectors = new Map(questions.map((q, i) => [q.id, res.vectors[i] as number[]]));
  const data: VectorCache = {
    v: 1,
    goldenSha256,
    model: EVAL_EMBED_MODEL,
    vectors: Object.fromEntries(vectors),
  };
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(data), { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return { vectors, cached: false };
}

/** 프롬프트 발췌 예산 (answer.ts 와 같은 식) */
function budgetFor(question: string, ev: EvalEnv): number {
  return contextBudget(ev.maxChars, buildQuestionBlock(question).length);
}

// ---------------------------------------------------------------------------
// 작업 실행 (스케줄러 없이 지정 큐만)
// ---------------------------------------------------------------------------

async function drain(
  deps: Parameters<typeof processNextJob>[0],
  db: Db,
  queues: readonly QueueName[],
  guard: Guard,
): Promise<{ processed: number; byQueue: Record<string, number> }> {
  let processed = 0;
  for (let i = 0; i < DRAIN_MAX_ITERATIONS; i++) {
    const r = await processNextJob(deps, queues);
    assertNoViolation(guard);
    if (r === 'idle') break;
    processed++;
  }
  if (processed >= DRAIN_MAX_ITERATIONS) fail('작업 실행 반복 상한에 닿았습니다.');
  const res = await db.execute(sql`
    SELECT queue, status, count(*) AS n FROM jobs GROUP BY queue, status ORDER BY queue, status
  `);
  const byQueue: Record<string, number> = {};
  for (const row of res.rows as Array<{ queue: string; status: string; n: number | string }>) {
    byQueue[`${row.queue}:${row.status}`] = Number(row.n);
  }
  const pending = Object.entries(byQueue).filter(
    ([k]) =>
      queues.some((q) => k.startsWith(`${q}:`)) &&
      (k.endsWith(':queued') || k.endsWith(':running')),
  );
  if (pending.length > 0) {
    fail(
      `대기 중인 작업이 남았습니다 (재시도 대기 등): ${JSON.stringify(Object.fromEntries(pending))}`,
    );
  }
  return { processed, byQueue };
}

function makeLlmDeps(guard: Guard, ev: EvalEnv): LlmWorkerDeps {
  // 클라우드 키·모델은 넣지 않는다 (env 의 LLM_PROVIDER 도 쓰지 않는다)
  return {
    fetch: guard.fetch,
    ollamaBaseUrl: ev.ollamaBaseUrl,
    encryptionKeyRaw: undefined,
    env: {
      provider: 'ollama',
      anthropicModel: '',
      anthropicKey: undefined,
      openaiModel: undefined,
      openaiKey: undefined,
      ollamaModel: EVAL_GEN_MODEL,
    },
  };
}

/** 생성 가드: Ollama qwen3:8b 가 아니면 호출 전에 던진다 */
const guardedGenerate: StructuredGenerateFn = (input) => {
  assertOllamaOnly(input);
  return dispatchStructuredGenerate(input);
};

function buildHandlers(db: Db, guard: Guard, ev: EvalEnv, logger: ReturnType<typeof createLogger>) {
  const env = ev.env;
  const documentMaxBytes = env.DOCUMENT_MAX_ZIP_MB * 1024 * 1024;
  const documents: DocumentWorkerConfig = {
    notFoundRetryMin: env.DOCUMENT_NOT_FOUND_RETRY_MIN,
    maxZipBytes: documentMaxBytes,
    maxUnzippedBytes: documentMaxBytes,
    maxEntries: DEFAULT_DOCUMENT_MAX_ENTRIES,
    maxParagraphs: DEFAULT_DOCUMENT_MAX_PARAGRAPHS,
    reportMaxParagraphs: env.REPORT_MAX_PARAGRAPHS,
  };
  const client = createOpenDartClient({
    db,
    fetch: guard.fetch,
    clock: systemClock,
    sleep: realSleep,
    logger: logger.child({ component: 'opendart' }),
    apiKey: ev.dartApiKey,
    baseUrl: ev.dartBaseUrl,
    timeoutMs: env.DART_HTTP_TIMEOUT_MS,
    // 재시도는 가드 상한(3회) 안에서만 의미가 있다
    maxRetries: env.DART_MAX_RETRIES,
    retryBaseMs: env.DART_RETRY_BASE_MS,
    softCap: env.DART_DAILY_SOFT_CAP,
    quotaResetHourKst: env.DART_QUOTA_RESET_HOUR_KST,
    documentMaxBytes,
  });
  return createHandlers({
    db,
    client,
    llm: makeLlmDeps(guard, ev),
    documents,
    reports: { lookbackDays: EVAL_LOOKBACK_DAYS, pageCount: env.LIST_PAGE_COUNT },
    reportIndex: {
      fetch: guard.fetch,
      ollamaBaseUrl: ev.ollamaBaseUrl,
      embedModel: EVAL_EMBED_MODEL,
    },
    qa: {
      envProvider: 'ollama',
      dailyCap: EVAL_QA_DAILY_CAP,
      maxInputChars: env.LLM_MAX_INPUT_CHARS,
      maxOutputTokens: env.LLM_MAX_OUTPUT_TOKENS,
      timeoutMs: env.LLM_TIMEOUT_MS,
      ollamaNumCtx: env.OLLAMA_NUM_CTX,
      // Ollama 에는 쓰이지 않는 값 (ANTHROPIC_* 는 읽지 않는다)
      anthropicEffort: 'low',
      anthropicServerFallbacks: false,
      embedModel: EVAL_EMBED_MODEL,
      generate: guardedGenerate,
    },
  });
}

// ---------------------------------------------------------------------------
// 단계: index
// ---------------------------------------------------------------------------

async function phaseIndex(args: Args): Promise<void> {
  const ev = loadEvalEnv();
  const urls = urlsOrFail();
  const { logger } = captureLogger();
  const guard = installGuard(ev, true);
  markWorkerProcess();
  ollamaTouched = true;
  const psBefore = await ollamaPs(guard, ev);

  if (await evalDbExists(urls)) {
    if (!args.recreate) {
      fail(
        'dart_api_eval 이 이미 있습니다. 캐시가 있으면 --phase=restore, 다시 색인하려면 --recreate',
      );
    }
    await dropEvalDb(urls);
  }
  await createEvalDb(urls);
  await runMigrations(urls.eval);
  out('평가 DB 생성·마이그레이션 완료 (dart_api_eval)');

  const { db, close } = openEvalDb(urls, logger);
  try {
    await seedEvalCorp(db, systemClock.now());
    await enqueueJob(
      db,
      'report.discover',
      { corpCode: EVAL_CORP_CODE },
      { now: systemClock.now() },
    );
    const handlers = buildHandlers(db, guard, ev, logger);
    const deps = { db, clock: systemClock, logger, workerId: 'eval:index', handlers };
    const t0 = performance.now();
    const fetchStage = await drain(deps, db, ['report.discover', 'document.fetch'], guard);
    const t1 = performance.now();
    const indexStage = await drain(deps, db, ['report.index'], guard);
    const t2 = performance.now();
    const report = await loadReport(db);
    out(
      `OpenDART 호출 ${guard.counter.dart}회, Ollama 요청 ${guard.counter.ollama}회, ` +
        `청크 ${report.chunkCount}개, 수집 ${Math.round(t1 - t0)}ms, 색인 ${Math.round(t2 - t1)}ms`,
    );
    const tag = latestMigrationTag();
    const file = path.join(
      cacheDir(),
      cacheFileName({
        rceptNo: EVAL_RCEPT_NO,
        chunkerVersion: CHUNKER_VERSION,
        embedModel: EVAL_EMBED_MODEL,
        migrationTag: tag,
      }),
    );
    // 덤프를 모델 내리기보다 먼저 한다: 모델이 늦게 내려가 finishOllama 가 실패해도 색인한 DB 를 캐시로 남긴다
    // (없으면 --recreate 로 OpenDART 를 다시 불러야 한다)
    dumpCache(urls, file);
    const size = fs.statSync(file).size;
    out(`캐시 덤프: ${displayPath(file)} (${size} bytes, 0600)`);
    const ps = await finishOllama(guard, ev, psBefore);
    const written = writeOut('index.json', {
      v: 1,
      rceptNo: EVAL_RCEPT_NO,
      reportId: report.id,
      chunkCount: report.chunkCount,
      chunkerVersion: CHUNKER_VERSION,
      embedModel: EVAL_EMBED_MODEL,
      migrationTag: tag,
      openDartCalls: guard.counter.dart,
      ollamaRequests: guard.counter.ollama,
      fetchMs: Math.round(t1 - t0),
      indexMs: Math.round(t2 - t1),
      jobs: { fetchStage, indexStage },
      cacheFile: path.basename(file),
      cacheBytes: size,
      ollamaPs: ps,
    });
    out(`결과: ${written}`);
  } finally {
    await close();
  }
}

// ---------------------------------------------------------------------------
// 단계: restore / drop
// ---------------------------------------------------------------------------

async function phaseRestore(): Promise<void> {
  const ev = loadEvalEnv();
  const urls = urlsOrFail();
  const file = path.join(
    cacheDir(),
    cacheFileName({
      rceptNo: EVAL_RCEPT_NO,
      chunkerVersion: CHUNKER_VERSION,
      embedModel: ev.env.OLLAMA_EMBED_MODEL,
      migrationTag: latestMigrationTag(),
    }),
  );
  if (!fs.existsSync(file)) fail(`캐시 덤프가 없습니다: ${displayPath(file)}`);
  // 네트워크는 쓰지 않는다 (OpenDART 0회). 가드만 둔다
  const guard = installGuard(ev, false);
  await dropEvalDb(urls);
  await createEvalDb(urls);
  restoreCache(urls, file);
  await runMigrations(urls.eval);
  const { logger } = captureLogger();
  const { db, close } = openEvalDb(urls, logger);
  try {
    const report = await loadReport(db);
    assertNoViolation(guard);
    out(
      `복원 완료: 청크 ${report.chunkCount}개, OpenDART 호출 ${guard.counter.dart}회 (${displayPath(file)})`,
    );
  } finally {
    await close();
  }
}

async function phaseDrop(): Promise<void> {
  const urls = urlsOrFail();
  await dropEvalDb(urls);
  out(`dart_api_eval 삭제 완료 (캐시 덤프는 ${displayPath(cacheDir())} 에 남는다)`);
}

// ---------------------------------------------------------------------------
// 지연 측정
// ---------------------------------------------------------------------------

/** 3회 예열 후 reps 회 측정 (ms 표본). 첫 실행 결과도 돌려준다 */
async function timeRuns<T>(
  fn: () => Promise<T>,
  reps: number,
): Promise<{ first: T; samples: number[] }> {
  let first: T | undefined;
  for (let i = 0; i < WARMUP_RUNS; i++) {
    const r = await fn();
    if (i === 0) first = r;
  }
  const samples: number[] = [];
  for (let i = 0; i < reps; i++) {
    const t0 = performance.now();
    await fn();
    samples.push(performance.now() - t0);
  }
  return { first: first as T, samples };
}

interface ProbeQuery {
  id: string;
  keywords: string[];
}

function probeSet(questions: readonly PreparedQuestion[]): ProbeQuery[] {
  return [
    ...questions.map((q) => ({ id: q.id, keywords: q.keywords })),
    { id: 'P8', keywords: [...P8_PROBE] },
  ];
}

function parseVariants(
  list: string[] | undefined,
  allowProduct: boolean,
): Array<KeywordVariant | 'product'> {
  const vs = list ?? [...KEYWORD_VARIANTS];
  // product 는 따로 retrieval-product.json 을 쓴다: 다른 변형과 섞으면 retrieval-variants.json(C1 근거)을 덮어쓴다
  if (vs.includes('product') && vs.length > 1) {
    fail('--variants=product 는 다른 변형과 함께 쓸 수 없습니다 (따로 실행하십시오).');
  }
  for (const v of vs) {
    if (v === 'product' && allowProduct) continue;
    if (!(KEYWORD_VARIANTS as readonly string[]).includes(v)) fail(`알 수 없는 변형: ${v}`);
  }
  return vs as Array<KeywordVariant | 'product'>;
}

// ---------------------------------------------------------------------------
// 단계: measure ("이전" 수치)
// ---------------------------------------------------------------------------

interface ExplainSummary {
  nodeTypes: string[];
  indexes: string[];
  rowsRemovedByIndexRecheck: number;
  rowsRemovedByFilter: number;
  exactHeapBlocks: number;
  lossyHeapBlocks: number;
  sharedHitBlocks: number;
  sharedReadBlocks: number;
  executionMs: number;
  planningMs: number;
}

function summarizeExplain(planJson: unknown): ExplainSummary {
  const root = (Array.isArray(planJson) ? planJson[0] : planJson) as {
    Plan: Record<string, unknown>;
    'Execution Time'?: number;
    'Planning Time'?: number;
  };
  const s: ExplainSummary = {
    nodeTypes: [],
    indexes: [],
    rowsRemovedByIndexRecheck: 0,
    rowsRemovedByFilter: 0,
    exactHeapBlocks: 0,
    lossyHeapBlocks: 0,
    sharedHitBlocks: 0,
    sharedReadBlocks: 0,
    executionMs: round1(root['Execution Time'] ?? Number.NaN),
    planningMs: round1(root['Planning Time'] ?? Number.NaN),
  };
  const num = (v: unknown): number => (typeof v === 'number' ? v : 0);
  const walk = (node: Record<string, unknown>) => {
    const loops = Math.max(1, num(node['Actual Loops']));
    s.nodeTypes.push(String(node['Node Type']));
    if (typeof node['Index Name'] === 'string' && !s.indexes.includes(node['Index Name'])) {
      s.indexes.push(node['Index Name']);
    }
    s.rowsRemovedByIndexRecheck += num(node['Rows Removed by Index Recheck']) * loops;
    s.rowsRemovedByFilter += num(node['Rows Removed by Filter']) * loops;
    s.exactHeapBlocks += num(node['Exact Heap Blocks']);
    s.lossyHeapBlocks += num(node['Lossy Heap Blocks']);
    for (const child of (node.Plans as Array<Record<string, unknown>> | undefined) ?? [])
      walk(child);
  };
  walk(root.Plan);
  s.sharedHitBlocks = num(root.Plan['Shared Hit Blocks']);
  s.sharedReadBlocks = num(root.Plan['Shared Read Blocks']);
  return s;
}

interface MeasureFile {
  v: 1;
  goldenSha256: string;
  rceptNo: string;
  environment?: Record<string, unknown>;
  stats?: Record<string, unknown>;
  explain?: Record<string, ExplainSummary>;
  variants: Partial<
    Record<
      KeywordVariant,
      {
        reps: number;
        pooled: ReturnType<typeof summarizeLatency>;
        pooledP95: number;
        perQuery: Record<string, ReturnType<typeof summarizeLatency>>;
        vsK0: Record<string, ReturnType<typeof compareRankings>>;
        equalAll: boolean;
        measuredAt: string;
      }
    >
  >;
  vectorLeg?: { reps: number; pooled: ReturnType<typeof summarizeLatency> };
  ollamaPs?: { before: string[]; after: string[] };
}

async function environmentInfo(db: Db, report: EvalReport): Promise<Record<string, unknown>> {
  // pg_trgm 설정값(GUC)은 그 세션에서 라이브러리가 올라간 뒤에만 보이므로 같은 트랜잭션에서 먼저 한 번 부른다
  const v = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT similarity('a', 'a')`);
    return tx.execute(sql`
    SELECT current_setting('server_version') AS pg,
      (SELECT extversion FROM pg_extension WHERE extname = 'pg_trgm') AS trgm,
      (SELECT extversion FROM pg_extension WHERE extname = 'vector') AS vector,
      current_setting('pg_trgm.word_similarity_threshold', true) AS wst,
      current_setting('pg_trgm.strict_word_similarity_threshold', true) AS swst
  `);
  });
  let gitSha: string | null = null;
  try {
    gitSha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    gitSha = null;
  }
  return {
    ...(v.rows[0] as Record<string, unknown>),
    chunkCount: report.chunkCount,
    chunkerVersion: CHUNKER_VERSION,
    embedModel: EVAL_EMBED_MODEL,
    genModel: EVAL_GEN_MODEL,
    gitSha,
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
  };
}

async function phaseMeasure(args: Args): Promise<void> {
  const ev = loadEvalEnv();
  const urls = urlsOrFail();
  const { golden, sha256 } = readGolden(args);
  const questions = prepareQuestions(golden);
  const variants = parseVariants(args.variants, false) as KeywordVariant[];
  const reps = args.reps ?? DEFAULT_REPS;
  const { logger } = captureLogger();
  const guard = installGuard(ev, false);
  markWorkerProcess();
  const psBefore = await ollamaPs(guard, ev);
  const { db, close } = openEvalDb(urls, logger);
  try {
    const report = await loadReport(db);
    const { vectors, cached } = await questionVectors(questions, sha256, guard, ev);
    out(`질문 벡터 ${vectors.size}개 (${cached ? '캐시' : 'bge-m3 임베딩'})`);
    // 시간 측정 전에 모델을 내리고 /api/ps 가 비었는지 확인한다
    const ps = await unloadModels(guard, ev);
    if (ps.length > 0) fail(`측정 전 /api/ps 가 비어 있지 않습니다: [${ps.join(', ')}]`);

    const outFile = path.join(OUT_DIR, 'measure.json');
    let m: MeasureFile = { v: 1, goldenSha256: sha256, rceptNo: report.rceptNo, variants: {} };
    if (fs.existsSync(outFile)) {
      const prev = JSON.parse(fs.readFileSync(outFile, 'utf8')) as MeasureFile;
      if (prev.v === 1 && prev.goldenSha256 === sha256 && prev.rceptNo === report.rceptNo) m = prev;
    }
    m.environment = await environmentInfo(db, report);
    const probes = probeSet(questions);

    // (a)(b) 문서 빈도·본문 길이 (한 번만)
    if (!m.stats) {
      const allKw = [...new Set(probes.flatMap((p) => p.keywords))];
      const dfRes = await db.execute(sql`
        SELECT k.k AS keyword,
          count(*) FILTER (WHERE k.k <% c.body) AS trgm_df,
          count(*) FILTER (WHERE strpos(c.body, k.k) > 0) AS substr_df
        FROM unnest(${sql.param(allKw)}::text[]) AS k(k)
        CROSS JOIN report_chunk c
        WHERE c.report_id = ${report.id}
        GROUP BY k.k
      `);
      const bodyRes = await db.execute(sql`
        SELECT count(*) AS n, avg(length(body)) AS avg_len,
          percentile_disc(0.95) WITHIN GROUP (ORDER BY length(body)) AS p95_len,
          max(length(body)) AS max_len,
          avg(array_length(show_trgm(body), 1)) AS avg_trgm
        FROM report_chunk WHERE report_id = ${report.id}
      `);
      const b = bodyRes.rows[0] as Record<string, string | number>;
      const n = Number(b.n);
      const perKeyword: Record<string, { trgmDf: number; substrDf: number; substrRatio: number }> =
        {};
      for (const r of dfRes.rows as Array<{
        keyword: string;
        trgm_df: string;
        substr_df: string;
      }>) {
        perKeyword[r.keyword] = {
          trgmDf: Number(r.trgm_df),
          substrDf: Number(r.substr_df),
          substrRatio: round3(Number(r.substr_df) / n),
        };
      }
      m.stats = {
        n,
        body: {
          avgLen: round1(Number(b.avg_len)),
          p95Len: Number(b.p95_len),
          maxLen: Number(b.max_len),
          avgTrigrams: round1(Number(b.avg_trgm)),
        },
        perKeyword,
        keywordsPerQuery: Object.fromEntries(probes.map((p) => [p.id, p.keywords.length])),
      };
      out(`문서 빈도·본문 길이 측정 완료 (청크 ${n}개, 키워드 ${allKw.length}개)`);
    }

    // (c) K0 EXPLAIN (b07, P8)
    if (!m.explain) {
      m.explain = {};
      for (const id of EXPLAIN_IDS) {
        const p = probes.find((x) => x.id === id);
        if (!p) continue;
        const res = await db.execute(
          sql`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${KEYWORD_VARIANT_QUERIES.K0(report.id, p.keywords)}`,
        );
        const row = res.rows[0] as Record<string, unknown>;
        m.explain[id] = summarizeExplain(row['QUERY PLAN']);
      }
      out('K0 EXPLAIN 완료 (b07, P8)');
    }

    // (d)(e) 변형별 지연과 K0 대비 출력 비교
    const k0Out = new Map<string, number[]>();
    for (const p of probes)
      k0Out.set(p.id, await runKeywordVariant(db, 'K0', report.id, p.keywords));
    for (const v of variants) {
      const perQuery: Record<string, ReturnType<typeof summarizeLatency>> = {};
      const vsK0: Record<string, ReturnType<typeof compareRankings>> = {};
      const all: number[][] = [];
      const t0 = performance.now();
      for (const p of probes) {
        const { first, samples } = await timeRuns(
          () => runKeywordVariant(db, v, report.id, p.keywords),
          reps,
        );
        perQuery[p.id] = summarizeLatency(samples);
        vsK0[p.id] = compareRankings(k0Out.get(p.id) ?? [], first);
        all.push(samples);
      }
      const pooled = summarizeLatency(all.flat());
      m.variants[v] = {
        reps,
        pooled,
        pooledP95: round1(pooledP95(all)),
        perQuery,
        vsK0,
        equalAll: Object.values(vsK0).every((c) => c.equal),
        measuredAt: new Date().toISOString(),
      };
      out(
        `${v}: pooled p50 ${pooled.p50}ms p95 ${pooled.p95}ms max ${pooled.max}ms, ` +
          `K0 와 같음 ${Object.values(vsK0).filter((c) => c.equal).length}/${probes.length} ` +
          `(${Math.round((performance.now() - t0) / 1000)}s)`,
      );
      writeOut('measure.json', m);
    }

    // (f) 벡터 다리 지연 (캐시된 질문 벡터)
    if (!m.vectorLeg || args.variants === undefined) {
      const all: number[][] = [];
      for (const q of questions) {
        const vec = vectors.get(q.id) as number[];
        const { samples } = await timeRuns(
          () => vectorLeg(db, report.id, report.embedModel, vec),
          reps,
        );
        all.push(samples);
      }
      m.vectorLeg = { reps, pooled: summarizeLatency(all.flat()) };
      out(`벡터 다리: pooled p50 ${m.vectorLeg.pooled.p50}ms p95 ${m.vectorLeg.pooled.p95}ms`);
    }

    const psAfter = await unloadModels(guard, ev);
    m.ollamaPs = { before: psBefore, after: psAfter };
    out(`/api/ps 이전: [${psBefore.join(', ')}] → 이후: [${psAfter.join(', ')}]`);
    if (psAfter.some(isEvalModel)) fail('모델 내리기 후에도 평가 모델이 /api/ps 에 남아 있습니다.');
    assertNoViolation(guard);
    out(`결과: ${writeOut('measure.json', m)}`);
  } finally {
    await close();
  }
}

// ---------------------------------------------------------------------------
// 단계: retrieval
// ---------------------------------------------------------------------------

interface ReportMaps {
  metas: Map<number, ChunkSpan>;
  fileSeqToName: Map<number, string>;
}

async function loadReportMaps(db: Db, report: EvalReport): Promise<ReportMaps> {
  const c = await db.execute(sql`
    SELECT chunk_no, file_name, start_seq, end_seq FROM report_chunk WHERE report_id = ${report.id}
  `);
  const metas = new Map<number, ChunkSpan>();
  for (const r of c.rows as Array<Record<string, string | number>>) {
    metas.set(Number(r.chunk_no), {
      chunkNo: Number(r.chunk_no),
      fileName: String(r.file_name),
      startSeq: Number(r.start_seq),
      endSeq: Number(r.end_seq),
    });
  }
  const f = await db.execute(sql`
    SELECT seq, file_name FROM document_file WHERE rcept_no = ${report.rceptNo}
  `);
  const fileSeqToName = new Map<number, string>();
  for (const r of f.rows as Array<{ seq: number | string; file_name: string }>) {
    fileSeqToName.set(Number(r.seq), r.file_name);
  }
  return { metas, fileSeqToName };
}

/** 모든 정답 키가 보고서의 document_paragraph 행으로 풀리는가 */
async function assertKeysResolve(db: Db, report: EvalReport, maps: ReportMaps, labels: GoldLabels) {
  const fileNames: string[] = [];
  const paraIds: string[] = [];
  for (const l of labels.labels) {
    for (const k of l.gold) {
      const g = parseGoldKey(k);
      const name = maps.fileSeqToName.get(g.fileSeq);
      if (name === undefined) fail(`정답 키의 파일 번호가 보고서에 없습니다 (${l.id})`);
      fileNames.push(name);
      paraIds.push(g.paraId);
    }
  }
  if (fileNames.length === 0) return;
  const res = await db.execute(sql`
    SELECT count(*) AS n FROM unnest(${sql.param(fileNames)}::text[], ${sql.param(paraIds)}::text[])
      AS k(file_name, para_id)
    WHERE NOT EXISTS (
      SELECT 1 FROM document_paragraph p
      WHERE p.rcept_no = ${report.rceptNo} AND p.file_name = k.file_name AND p.para_id = k.para_id
    )
  `);
  const missing = Number((res.rows[0] as { n: number | string }).n);
  if (missing > 0) fail(`문단으로 풀리지 않는 정답 키 ${missing}개`);
}

function readLabels(args: Args, golden: GoldenQuestion[], goldenSha: string) {
  if (!args.labels) fail('--labels 가 필요합니다.');
  const text = fs.readFileSync(args.labels, 'utf8');
  try {
    return { labels: parseLabels(text, golden, goldenSha), sha256: sha256Hex(text) };
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }
}

type Method = 'vector' | 'keyword' | 'hybrid';

async function phaseRetrieval(args: Args): Promise<void> {
  const ev = loadEvalEnv();
  const urls = urlsOrFail();
  const { golden, sha256 } = readGolden(args);
  const { labels, sha256: labelsSha } = readLabels(args, golden, sha256);
  const { logger } = captureLogger();
  const { db, close } = openEvalDb(urls, logger);
  try {
    const report = await loadReport(db);
    const maps = await loadReportMaps(db, report);
    await assertKeysResolve(db, report, maps, labels);
    const answerable = labels.labels.filter((l) => l.status === 'answerable').length;
    out(
      `라벨 검증 통과: ${labels.labels.length}개 (answerable ${answerable}, absent ${labels.labels.length - answerable}), ` +
        `labels sha256 ${labelsSha}`,
    );
    if (args.dryValidate) return;

    const guard = installGuard(ev, false);
    markWorkerProcess();
    const psBefore = await ollamaPs(guard, ev);
    const questions = prepareQuestions(golden);
    const { vectors } = await questionVectors(questions, sha256, guard, ev);
    const ps = await unloadModels(guard, ev);
    if (ps.length > 0) fail(`측정 전 /api/ps 가 비어 있지 않습니다: [${ps.join(', ')}]`);

    const variants = parseVariants(args.variants, true);
    const isProduct = variants.length === 1 && variants[0] === 'product';
    const reps = args.reps ?? (isProduct ? DEFAULT_REPS : 0);
    const labelById = new Map(labels.labels.map((l) => [l.id, l]));
    const result: Record<string, unknown> = {};
    const summary: Partial<Record<KeywordVariant, VariantRetrieval>> = {};

    for (const v of variants) {
      const runKw = (kws: readonly string[]) =>
        v === 'product' ? keywordLeg(db, report.id, kws) : runKeywordVariant(db, v, report.id, kws);
      const perQuestion: Record<string, unknown> = {};
      const ranks: Record<Method, Array<number | null>> = { vector: [], keyword: [], hybrid: [] };
      const promptHits: Record<Method, number> = { vector: 0, keyword: 0, hybrid: 0 };
      const at5: Record<Method, number> = { vector: 0, keyword: 0, hybrid: 0 };
      const at10: Record<Method, number> = { vector: 0, keyword: 0, hybrid: 0 };
      for (const q of questions) {
        const label = labelById.get(q.id);
        if (!label) fail(`라벨 없음: ${q.id}`);
        const vec = await vectorLeg(
          db,
          report.id,
          report.embedModel,
          vectors.get(q.id) as number[],
        );
        const kw = await runKw(q.keywords);
        const rankings: Record<Method, number[]> = {
          vector: vec,
          keyword: kw,
          hybrid: fuseRrf(vec, kw),
        };
        const budget = budgetFor(q.question, ev);
        const row: Record<string, unknown> = { status: label.status, keywords: q.keywords.length };
        for (const method of ['vector', 'keyword', 'hybrid'] as const) {
          const { excerpts } = await buildExcerpts(db, {
            reportId: report.id,
            rceptNo: report.rceptNo,
            fused: rankings[method],
            budget,
          });
          const rank = firstHitRank(rankings[method], maps.metas, maps.fileSeqToName, label.gold);
          const prompt = label.status === 'answerable' && hitAtPrompt(excerpts, label.gold);
          row[method] = {
            rank,
            hitAtPrompt: prompt,
            candidates: rankings[method].length,
            excerpts: excerpts.length,
          };
          if (label.status === 'answerable') {
            ranks[method].push(rank);
            if (prompt) promptHits[method]++;
            if (hitAt(rank, 5)) at5[method]++;
            if (hitAt(rank, 10)) at10[method]++;
          }
        }
        perQuestion[q.id] = row;
      }
      const methods = Object.fromEntries(
        (['vector', 'keyword', 'hybrid'] as const).map((method) => [
          method,
          {
            hitAtPrompt: promptHits[method],
            hitAt5: at5[method],
            hitAt10: at10[method],
            mrr50: round3(mrr(ranks[method])),
          },
        ]),
      );
      let latency: Record<string, unknown> | undefined;
      if (reps > 0) {
        const kwAll: number[][] = [];
        for (const p of probeSet(questions)) {
          kwAll.push((await timeRuns(() => runKw(p.keywords), reps)).samples);
        }
        const vecAll: number[][] = [];
        for (const q of questions) {
          const vec = vectors.get(q.id) as number[];
          vecAll.push(
            (await timeRuns(() => vectorLeg(db, report.id, report.embedModel, vec), reps)).samples,
          );
        }
        latency = {
          reps,
          keyword: summarizeLatency(kwAll.flat()),
          keywordPooledP95: round1(pooledP95(kwAll)),
          vector: summarizeLatency(vecAll.flat()),
        };
      }
      result[v] = { n: answerable, methods, perQuestion, latency };
      const g = gates(answerable, promptHits.hybrid, 0);
      out(
        `${v}: hybrid hit@prompt ${promptHits.hybrid}/${answerable} (필요 ${g.retrievalNeed}, ` +
          `판정 ${g.assessable ? (g.retrievalPass ? '통과' : '미달') : '불가'}), ` +
          `MRR hybrid ${round3(mrr(ranks.hybrid))} / keyword ${round3(mrr(ranks.keyword))} / vector ${round3(mrr(ranks.vector))}`,
      );
      if (v !== 'product') {
        summary[v] = {
          hybridHitAtPrompt: promptHits.hybrid,
          hybridMrr: round3(mrr(ranks.hybrid)),
          keywordHitAt10: at10.keyword,
        };
      }
    }

    // 선택 규칙 (measure.json 이 있고 K0 결과가 있을 때)
    let choice: unknown = null;
    const measureFile = path.join(OUT_DIR, 'measure.json');
    if (!isProduct && fs.existsSync(measureFile)) {
      const m = JSON.parse(fs.readFileSync(measureFile, 'utf8')) as MeasureFile;
      if (m.variants.K0) {
        const measure = Object.fromEntries(
          Object.entries(m.variants).map(([k, x]) => [k, { pooledP95: x.pooledP95 }]),
        ) as Parameters<typeof chooseKeywordVariant>[0]['measure'];
        choice = chooseKeywordVariant({
          measure,
          k1EqualsK0: m.variants.K1?.equalAll ?? false,
          retrieval: summary,
        });
        out(`선택 규칙: ${JSON.stringify(choice)}`);
      }
    }
    const psAfter = await unloadModels(guard, ev);
    if (psAfter.some(isEvalModel)) fail('모델 내리기 후에도 평가 모델이 /api/ps 에 남아 있습니다.');
    assertNoViolation(guard);
    const tag = isProduct ? 'product' : 'variants';
    const file = writeOut(`retrieval-${tag}.json`, {
      v: 1,
      goldenSha256: sha256,
      labelsSha256: labelsSha,
      rceptNo: report.rceptNo,
      environment: await environmentInfo(db, report),
      openDartCalls: guard.counter.dart,
      variants: result,
      choice,
      ollamaPs: { before: psBefore, after: psAfter },
    });
    out(`결과: ${file}`);
  } finally {
    await close();
  }
}

// ---------------------------------------------------------------------------
// 단계: answer
// ---------------------------------------------------------------------------

async function phaseAnswer(args: Args): Promise<void> {
  const ev = loadEvalEnv();
  const urls = urlsOrFail();
  const { golden, sha256 } = readGolden(args);
  const { labels, sha256: labelsSha } = readLabels(args, golden, sha256);
  const questions = prepareQuestions(golden);
  const { logger, lines } = captureLogger();
  const guard = installGuard(ev, false);
  markWorkerProcess();
  ollamaTouched = true;
  const psBefore = await ollamaPs(guard, ev);
  const { db, close } = openEvalDb(urls, logger);
  try {
    const report = await loadReport(db);
    const maps = await loadReportMaps(db, report);
    await assertKeysResolve(db, report, maps, labels);
    const eff = await readEffectiveProvider(db, 'ollama');
    if (eff.provider !== 'ollama' || eff.source !== 'env') {
      fail('평가 DB 의 실제 제공자가 env(ollama) 가 아닙니다 (llm_settings 행이 있으면 안 된다).');
    }
    const handlers = buildHandlers(db, guard, ev, logger);
    const deps = { db, clock: systemClock, logger, workerId: 'eval:answer', handlers };
    const asked: Array<{ id: string; questionId: number }> = [];
    for (const q of questions) {
      const res = await createQaQuestion(
        db,
        systemClock.now(),
        EVAL_ACTOR,
        { reportId: report.id, question: q.question },
        'ollama',
      );
      if (res.kind === 'already_pending') {
        fail(
          `질문 등록 실패 (${q.id}): already_pending — 이전 answer 실행이 중간에 끊겨 미완료 질문이 남았습니다. ` +
            'pnpm eval:qa --phase=restore 로 평가 DB 를 되돌린 뒤 다시 실행하십시오.',
        );
      }
      if (res.kind !== 'enqueued') fail(`질문 등록 실패 (${q.id}): ${res.kind}`);
      const t0 = performance.now();
      await drain(deps, db, ['qa.answer'], guard);
      asked.push({ id: q.id, questionId: res.questionId });
      out(`${q.id}: 완료 (${Math.round((performance.now() - t0) / 1000)}s)`);
    }

    const ids = asked.map((a) => a.questionId);
    const gateRes = await db.execute(sql`
      SELECT q.id, q.status, q.error_class, q.provider, q.model_used, q.context_chunks,
        q.dropped_statements, q.dropped_citations,
        extract(epoch FROM (q.completed_at - q.started_at)) * 1000 AS e2e_ms,
        (SELECT count(*) FROM qa_answer a WHERE a.question_id = q.id) AS statements,
        (SELECT count(*) FROM qa_answer a WHERE a.question_id = q.id AND a.number_warning) AS number_warnings,
        (SELECT count(*) FROM qa_answer a JOIN citation c
           ON c.owner_type = 'qa_answer' AND c.owner_id = a.id WHERE a.question_id = q.id) AS citations
      FROM qa_question q WHERE q.id IN (${sql.join(
        ids.map((i) => sql`${i}`),
        sql`, `,
      )})
    `);
    const citeRes = await db.execute(sql`
      SELECT a.question_id, c.file_name, c.para_id FROM qa_answer a
      JOIN citation c ON c.owner_type = 'qa_answer' AND c.owner_id = a.id
      WHERE a.question_id IN (${sql.join(
        ids.map((i) => sql`${i}`),
        sql`, `,
      )})
    `);
    const nameToSeq = new Map([...maps.fileSeqToName].map(([s, n]) => [n, s]));
    const citedKeys = new Map<number, Set<string>>();
    for (const r of citeRes.rows as Array<{
      question_id: number | string;
      file_name: string;
      para_id: string;
    }>) {
      const qid = Number(r.question_id);
      const set = citedKeys.get(qid) ?? new Set<string>();
      set.add(`${nameToSeq.get(r.file_name)}:${r.para_id}`);
      citedKeys.set(qid, set);
    }
    const providerRes = await db.execute(sql`
      SELECT provider, model, count(*) AS n FROM llm_call GROUP BY provider, model
    `);
    const llmCalls = (
      providerRes.rows as Array<{ provider: string; model: string | null; n: string }>
    ).map((r) => ({ provider: r.provider, model: r.model, n: Number(r.n) }));
    if (llmCalls.some((c) => c.provider !== 'ollama'))
      fail('Ollama 가 아닌 llm_call 행이 있습니다.');

    const byQid = new Map(
      (gateRes.rows as Array<Record<string, unknown>>).map((r) => [Number(r.id), r]),
    );
    const finished = new Map<number, Record<string, unknown>>();
    for (const l of lines) {
      if (l.record.msg === 'qa.finished') finished.set(Number(l.record.questionId), l.record);
    }
    const labelById = new Map(labels.labels.map((l) => [l.id, l]));
    const perQuestion: Record<string, unknown> = {};
    let readies = 0;
    let n = 0;
    for (const a of asked) {
      const r = byQid.get(a.questionId) ?? {};
      const label = labelById.get(a.id);
      const status = String(r.status);
      const citations = Number(r.citations ?? 0);
      const pass = status === 'ready' && citations >= 1;
      if (label?.status === 'answerable') {
        n++;
        if (pass) readies++;
      }
      const f = finished.get(a.questionId);
      const cited = citedKeys.get(a.questionId) ?? new Set<string>();
      perQuestion[a.id] = {
        label: label?.status,
        status,
        errorClass: r.error_class ?? null,
        pass,
        statements: Number(r.statements ?? 0),
        citations,
        citesGold: (label?.gold ?? []).some((k) => cited.has(k)),
        numberWarnings: Number(r.number_warnings ?? 0),
        droppedStatements: r.dropped_statements ?? null,
        droppedCitations: r.dropped_citations ?? null,
        contextChunks: r.context_chunks ?? null,
        e2eMs: r.e2e_ms === null || r.e2e_ms === undefined ? null : Math.round(Number(r.e2e_ms)),
        embedMs: f?.embedMs ?? null,
        vectorMs: f?.vectorMs ?? null,
        keywordMs: f?.keywordMs ?? null,
        durationMs: f?.durationMs ?? null,
      };
    }
    const g = gates(n, 0, readies);
    out(
      `답변 게이트: ready∧인용≥1 ${readies}/${n} (필요 ${g.answerNeed}, ` +
        `판정 ${g.assessable ? (g.answerPass ? '통과' : '미달') : '불가'}), llm_call ${JSON.stringify(llmCalls)}`,
    );
    const ps = await finishOllama(guard, ev, psBefore);
    assertNoViolation(guard);
    out(
      `결과: ${writeOut('answer.json', {
        v: 1,
        goldenSha256: sha256,
        labelsSha256: labelsSha,
        rceptNo: report.rceptNo,
        environment: await environmentInfo(db, report),
        openDartCalls: guard.counter.dart,
        // 답변 단계는 검색 hit 를 계산하지 않으므로 검색 게이트 필드는 넣지 않는다
        // (검색 게이트는 retrieval-product.json 이 기준 — 거짓 "검색 미달" 표시 방지)
        gate: {
          n: g.n,
          assessable: g.assessable,
          answerNeed: g.answerNeed,
          answerReadies: g.answerReadies,
          answerPass: g.answerPass,
        },
        llmCalls,
        perQuestion,
        ollamaPs: ps,
      })}`,
    );
  } finally {
    await close();
  }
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
  switch (args.phase) {
    case 'index':
      return phaseIndex(args);
    case 'restore':
      return phaseRestore();
    case 'measure':
      return phaseMeasure(args);
    case 'retrieval':
      return phaseRetrieval(args);
    case 'answer':
      return phaseAnswer(args);
    case 'drop':
      return phaseDrop();
  }
}

main().catch((err: unknown) => {
  // describeError: 비밀값 마스킹 + DB 오류는 이름·SQLSTATE·제약만 (쿼리·매개변수 생략, PD-54)
  fail(describeError(err));
});

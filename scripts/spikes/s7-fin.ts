// 스파이크 S7 (Phase 3 P3-M0, 이슈 #81): 회사 간 재무 비교용 OpenDART 재무 API 확인. 제품 코드·DB 는 쓰지 않는다.
// 단계 (--phase 로 하나만 실행 가능, 기본 all. all 은 아래 순서로 모두 실행한다):
//   corp       — corpCode.xml 1회. 운영 파서(parseCorpCodeZip)로 상장사(stock_code 있음)와 비상장 표본을 만든다.
//   multi      — fnlttMultiAcnt.json 2025/11011 을 상장사 전체에 100개씩 (B = ceil(N/100) 회).
//   years      — fnlttMultiAcnt.json 2020–2024/11011 을 표본 배치 4개에 (20회).
//   probes     — 101개 코드(021 예상), 2026·2014 연도, 비상장 100개, 3분기(11014) (5회).
//   single     — fnlttSinglAcntAll.json 8회 (삼성전자 CFS/OFS·2020, LG화학 2024, KB금융지주, OFS 전용 회사, KRW 외/12월 외 회사).
//   indx       — 재무지표 API(가설: fnlttCmpnyIndx / fnlttSinglIndx) 최대 4회. 첫 호출이 없는 엔드포인트면 나머지는 건너뛴다.
//   correction — LG화학 사업보고서 list.json(last_reprt_at=N) 1회 ([기재정정] rcept_no 비교).
//   cls1       — 2025 데이터가 없는 상장사 최대 10곳 company.json (corp_cls·acc_mt 확인).
//   analyze    — 호출 없이 캐시만 읽어 summary.json 과 curated-summary.json 을 쓴다.
// 사용법: pnpm spike:fin [--phase=corp|multi|years|probes|single|indx|correction|cls1|analyze|all]
//                       [--dry-run] [--budget=N(≤150)] [--single-no-fsdiv]
// 예산: spikes-output/s7-fin/attempts.jsonl 에 호출 "직전" 한 줄씩 남겨 실행 간 누적으로 센다 (네트워크 오류도 1회).
//       총 150회 고정, --budget 은 낮추기만 가능. 단계마다 필요한 호출 수를 먼저 계산해 남은 예산을 넘으면
//       호출 없이 종료한다(단계는 중간에 끊기지 않는다). 자동 재시도는 없다. SPIKE_MAX_CALLS 도 함께 쓴다.
// 캐시: spikes-output/s7-fin/cache/<label>.json. label 은 엔드포인트와 정렬된 파라미터로만 만든다(키 없음).
//       HTTP 응답이 있으면 DART 오류 상태(013, 021 등)도 캐시한다. 예외(네트워크 오류)는 캐시하지 않는다.
//       단, 중단 상태(020/800/010/011/012/901)와 일시 오류(HTTP 5xx, 900)는 재실행으로 다시 받도록
//       캐시 대신 transient/ 에 기록하고 즉시 종료한다.
// 보안: 키는 dartGet 의 URL 에만 들어간다. 파일 기록은 writeJson(마스킹)으로만 하고, writeBytes 는 corpCode ZIP 에만 쓴다.
//       company.json 의 개인 정보 필드(대표자명·주소·전화 등)는 원본 캐시 밖으로 옮기지 않는다.

import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseCorpCodeZip } from '../../src/core/master/parse-corp-code';
import { maskString } from '../../src/core/shared/logger';
import {
  OUTPUT_ROOT,
  argInt,
  dartGet,
  fatal,
  isZip,
  log,
  parseArgs,
  readJsonIfExists,
  requireOpenDartKey,
  toCompactDate,
  toKstDate,
  tryParseJson,
  writeBytes,
  writeJson,
  type DartResponse,
} from './lib';

const SPIKE = 's7-fin';
/** 누적 호출 상한 (코드 상수, --budget 으로 낮추기만 가능) */
const TOTAL_BUDGET = 150;
const BATCH_SIZE = 100;
/** corp 캐시가 없을 때 dry-run 추정에 쓰는 상장사 수 (S1 측정값) */
const ESTIMATED_LISTED = 4023;
const MIB = 1024 * 1024;
const JSON_CAP_BYTES = 10 * MIB;
const CALL_GAP_MS = 300;
/** 비 JSON 본문은 이 길이까지만 캐시에 남긴다 */
const TEXT_BODY_CAP = 64 * 1024;
/** account_id 비표준 비율이 이 값을 넘으면 D4 재검토 표시 */
const D4_RECHECK_THRESHOLD = 0.2;
/** curated 요약의 예시 목록 상한 */
const CURATED_LIST_CAP = 30;

const DIR = path.join(OUTPUT_ROOT, SPIKE);
const CACHE_DIR = path.join(DIR, 'cache');
const ATTEMPTS_FILE = path.join(DIR, 'attempts.jsonl');
const CORP_ZIP = path.join(CACHE_DIR, 'corpCode.zip');
const CORP_LISTED = path.join(CACHE_DIR, 'corp-listed.json');

/** 운영 분류와 같은 중단 상태 (020 한도, 800 점검, 01x/901 설정 오류) */
const HALT_STATUSES = new Set(['020', '800', '010', '011', '012', '901']);
/** multi/years 에서 이 상태가 나오면 파라미터 형식 오류로 보고 단계를 멈춘다 (나머지 배치 낭비 방지) */
const PARAM_ERROR_STATUSES = new Set(['100', '101', '021']);

const SAMSUNG = '00126380';
const LG_CHEM = '00356361';
const LATEST_YEAR = 2025;
const SAMPLE_YEARS = [2020, 2021, 2022, 2023, 2024];
const ANNUAL = '11011';
const Q3 = '11014';
const FINANCIAL_ANCHORS = [
  'KB금융지주',
  '신한지주',
  '중소기업은행',
  '삼성생명보험',
  '삼성화재해상보험',
  '미래에셋증권',
];
/** 재무지표 분류 코드 (가설: 수익성·안정성·성장성·활동성) */
const IDX_PROFIT = 'M210000';
const IDX_STABILITY = 'M220000';

/** company.json 에서 원본 캐시 밖으로 옮겨도 되는 필드 (나머지는 개인 정보 가능성이 있어 버린다) */
const COMPANY_SAFE_FIELDS = [
  'status',
  'corp_code',
  'corp_name',
  'stock_code',
  'corp_cls',
  'acc_mt',
  'induty_code',
] as const;

const PHASES = [
  'corp',
  'multi',
  'years',
  'probes',
  'single',
  'indx',
  'correction',
  'cls1',
  'analyze',
] as const;
type Phase = (typeof PHASES)[number];
type Params = Record<string, string>;

/** 계획된 요청 1건 */
interface Req {
  phase: Phase;
  /** 목적 표시 (분석에서 응답을 찾는 데 쓴다) */
  tag: string;
  endpoint: string;
  params: Params;
  /** 캐시 파일 이름 (확장자 제외) */
  label: string;
}

/** 캐시 파일 내용 */
interface CacheEntry {
  label: string;
  phase: Phase;
  tag: string;
  endpoint: string;
  params: Params;
  httpStatus: number;
  contentType: string;
  bytes: number;
  durationMs: number;
  at: string;
  bodyKind: 'json' | 'text';
  body: unknown;
  truncated?: boolean;
}

type Row = Record<string, unknown>;

interface ListedCorp {
  corpCode: string;
  corpName: string;
  stockCode: string;
}

interface Universe {
  source: 'corpCode.xml';
  entryName: string;
  totalRecords: number;
  skipped: number;
  listedCount: number;
  listed: ListedCorp[];
  unlistedTotal: number;
  unlistedSample: Array<{ corpCode: string; corpName: string }>;
  /** 금융업 기준 회사: 정확한 회사명 일치 결과 (상장 우선 정렬) */
  anchors: Record<string, Array<{ corpCode: string; stockCode: string | null }>>;
}

interface PhasePlan {
  phase: Phase;
  reqs: Req[];
  /** 새로 필요한 호출 수 (캐시 적중 제외). upperBound 면 상한 */
  calls: number;
  upperBound: boolean;
  /** 선행 단계가 없어 계획할 수 없을 때의 사유 */
  blocked?: string;
  notes: string[];
}

// ---------------------------------------------------------------------------
// 공통 도우미
// ---------------------------------------------------------------------------

const sha8 = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 8);

const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)]!;
}

const round = (n: number, d = 3) => Math.round(n * 10 ** d) / 10 ** d;

function inc(map: Record<string, number>, key: string, by = 1): void {
  map[key] = (map[key] ?? 0) + by;
}

function sortedCounts(map: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(map).sort((a, b) => b[1] - a[1]));
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** 결정적 캐시 이름: 엔드포인트 + 정렬된 파라미터. corp_code 목록은 개수와 sha256 앞 8자리로 줄인다. 키는 들어가지 않는다 */
function cacheLabel(endpoint: string, params: Params): string {
  const base = endpoint.replace(/\.(json|xml)$/, '');
  const parts = Object.keys(params)
    .sort()
    .map((k) => {
      const v = params[k]!;
      if (k === 'corp_code' && v.includes(',')) {
        return `${k}-n${v.split(',').length}h${sha8(v)}`;
      }
      return `${k}-${v}`;
    });
  return [base, ...parts].join('__').replace(/[^A-Za-z0-9._-]/g, '_');
}

function makeReq(phase: Phase, tag: string, endpoint: string, params: Params, label?: string): Req {
  return { phase, tag, endpoint, params, label: label ?? cacheLabel(endpoint, params) };
}

/** 기록용 파라미터: corp_code 목록은 개수와 해시로 줄인다 */
function paramsForLog(params: Params): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(params)) {
    if (k === 'corp_code' && v.includes(',')) {
      out.corp_code_count = v.split(',').length;
      out.corp_code_sha8 = sha8(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function cachePath(label: string): string {
  return path.join(CACHE_DIR, `${label}.json`);
}

function isCached(req: Req): boolean {
  return existsSync(cachePath(req.label));
}

function loadEntry(label: string): CacheEntry | undefined {
  return readJsonIfExists<CacheEntry>(cachePath(label));
}

function bodyObject(entry: CacheEntry | undefined): Record<string, unknown> | undefined {
  if (!entry || entry.bodyKind !== 'json') return undefined;
  const b = entry.body;
  return b && typeof b === 'object' && !Array.isArray(b)
    ? (b as Record<string, unknown>)
    : undefined;
}

function dartStatus(entry: CacheEntry | undefined): string | undefined {
  const s = bodyObject(entry)?.status;
  return s === undefined ? undefined : str(s);
}

function dartMessage(entry: CacheEntry | undefined): string | undefined {
  const m = bodyObject(entry)?.message;
  return m === undefined ? undefined : str(m);
}

function rowsOf(entry: CacheEntry | undefined): Row[] {
  const list = bodyObject(entry)?.list;
  if (!Array.isArray(list)) return [];
  return list.filter((r): r is Row => !!r && typeof r === 'object' && !Array.isArray(r));
}

// ---------------------------------------------------------------------------
// 누적 호출 장부 (attempts.jsonl) 와 예산
// ---------------------------------------------------------------------------

function countAttempts(): number {
  if (!existsSync(ATTEMPTS_FILE)) return 0;
  return readFileSync(ATTEMPTS_FILE, 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '').length;
}

const state = {
  budget: TOTAL_BUDGET,
  spent: 0,
  key: undefined as string | undefined,
};

function getKey(): string {
  state.key ??= requireOpenDartKey();
  return state.key;
}

/** 단계 시작 전 전부-아니면-전무 사전 검사 */
function assertPhaseBudget(plan: PhasePlan): void {
  if (state.spent + plan.calls > state.budget) {
    fatal(
      `[${plan.phase}] 예산 부족: 사용 ${state.spent} + 계획 ${plan.calls}${plan.upperBound ? '(상한)' : ''} > 예산 ${state.budget}. ` +
        '호출하지 않고 종료합니다.',
    );
  }
}

/**
 * 실제 호출 1회. 키 확인 → 장부에 먼저 기록 → dartGet 순서다.
 * 네트워크 오류는 그대로 throw 되지만 장부에는 이미 1회로 남는다 (재시도 없음).
 */
async function performCall(req: Req): Promise<DartResponse> {
  if (state.spent >= state.budget) {
    fatal(`예산(${state.budget}) 소진: 사용 ${state.spent}. 호출을 중단합니다.`);
  }
  const key = getKey();
  mkdirSync(DIR, { recursive: true });
  appendFileSync(
    ATTEMPTS_FILE,
    maskString(
      JSON.stringify({
        at: new Date().toISOString(),
        phase: req.phase,
        tag: req.tag,
        endpoint: req.endpoint,
        label: req.label,
        params: paramsForLog(req.params),
      }),
    ) + '\n',
  );
  state.spent++;
  return dartGet(SPIKE, key, req.endpoint, req.params);
}

/** 재실행으로 다시 받아야 하는 응답(중단·일시 오류)을 캐시 대신 기록하고 종료한다 */
function stopTransient(
  req: Req,
  entry: CacheEntry | Record<string, unknown>,
  reason: string,
): never {
  mkdirSync(path.join(DIR, 'transient'), { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  writeJson(SPIKE, `transient/${req.label}-${stamp}.json`, entry);
  fatal(
    `[${req.phase}] ${req.tag}: ${reason}. 이 응답은 캐시하지 않았습니다(transient/ 에 기록). ` +
      '자동 재시도는 없습니다. 원인을 확인한 뒤 같은 명령을 다시 실행하세요.',
  );
}

/** JSON(또는 텍스트) 엔드포인트 호출. 캐시가 있으면 호출하지 않는다 */
async function fetchCached(req: Req): Promise<{ entry: CacheEntry; fresh: boolean }> {
  const cached = loadEntry(req.label);
  if (cached) return { entry: cached, fresh: false };

  const res = await performCall(req);
  const json = tryParseJson<unknown>(res.bytes);
  let body: unknown;
  let bodyKind: CacheEntry['bodyKind'];
  let truncated = false;
  if (json !== undefined) {
    body = json;
    bodyKind = 'json';
  } else {
    const text = new TextDecoder('utf-8').decode(res.bytes);
    truncated = text.length > TEXT_BODY_CAP;
    body = truncated ? text.slice(0, TEXT_BODY_CAP) : text;
    bodyKind = 'text';
  }
  const entry: CacheEntry = {
    label: req.label,
    phase: req.phase,
    tag: req.tag,
    endpoint: req.endpoint,
    params: req.params,
    httpStatus: res.httpStatus,
    contentType: res.contentType,
    bytes: res.bytes.byteLength,
    durationMs: res.durationMs,
    at: new Date().toISOString(),
    bodyKind,
    body,
    ...(truncated ? { truncated } : {}),
  };

  const status = dartStatus(entry);
  if (status && HALT_STATUSES.has(status)) {
    stopTransient(req, entry, `중단 상태 ${status} (${dartMessage(entry) ?? ''})`);
  }
  if (res.httpStatus >= 500 || status === '900') {
    stopTransient(req, entry, `일시 오류 (HTTP ${res.httpStatus}, status ${status ?? '-'})`);
  }
  // multi/years 는 JSON 응답만 의미가 있다. JSON 이 아닌 본문(HTTP 200 HTML 등)을 캐시하면
  // 재실행 때 '데이터 없음'으로 굳어지므로 일시 오류로 보고 멈춘다
  if ((req.phase === 'multi' || req.phase === 'years') && bodyKind !== 'json') {
    stopTransient(req, entry, `JSON 이 아닌 응답 (HTTP ${res.httpStatus}, ${res.contentType})`);
  }

  mkdirSync(CACHE_DIR, { recursive: true });
  writeJson(SPIKE, `cache/${req.label}.json`, entry);
  return { entry, fresh: true };
}

// ---------------------------------------------------------------------------
// 회사 목록 (corpCode.xml)
// ---------------------------------------------------------------------------

/** corpCode ZIP 에서 상장사 목록·비상장 표본·금융업 기준 회사를 만든다 (호출 없음) */
function deriveUniverse(zip: Uint8Array): Universe {
  const parsed = parseCorpCodeZip(zip);
  const sorted = [...parsed.records].sort((a, b) => a.corpCode.localeCompare(b.corpCode));
  const listed: ListedCorp[] = [];
  const unlisted: Array<{ corpCode: string; corpName: string }> = [];
  for (const r of sorted) {
    if (r.stockCode !== null) {
      listed.push({ corpCode: r.corpCode, corpName: r.corpName, stockCode: r.stockCode });
    } else {
      unlisted.push({ corpCode: r.corpCode, corpName: r.corpName });
    }
  }
  // 비상장 표본: 정렬된 비상장 행에서 고르게 100개
  const sampleSize = Math.min(BATCH_SIZE, unlisted.length);
  const unlistedSample: Universe['unlistedSample'] = [];
  for (let i = 0; i < sampleSize; i++) {
    unlistedSample.push(unlisted[Math.floor((i * unlisted.length) / sampleSize)]!);
  }
  const anchors: Universe['anchors'] = {};
  for (const name of FINANCIAL_ANCHORS) {
    anchors[name] = sorted
      .filter((r) => r.corpName === name)
      .map((r) => ({ corpCode: r.corpCode, stockCode: r.stockCode }))
      .sort((a, b) => Number(b.stockCode !== null) - Number(a.stockCode !== null));
  }
  return {
    source: 'corpCode.xml',
    entryName: parsed.entryName,
    totalRecords: parsed.records.length,
    skipped: parsed.skipped,
    listedCount: listed.length,
    listed,
    unlistedTotal: unlisted.length,
    unlistedSample,
    anchors,
  };
}

/** 캐시에서 회사 목록을 읽는다. ZIP 만 있으면 파생한다 (persist=false 면 파일을 쓰지 않음) */
function loadUniverse(persist: boolean): Universe | undefined {
  const saved = readJsonIfExists<Universe>(CORP_LISTED);
  if (saved) return saved;
  if (!existsSync(CORP_ZIP)) return undefined;
  const universe = deriveUniverse(new Uint8Array(readFileSync(CORP_ZIP)));
  if (persist) writeJson(SPIKE, 'cache/corp-listed.json', universe);
  return universe;
}

async function runCorp(): Promise<Universe> {
  const plan: PhasePlan = {
    phase: 'corp',
    reqs: [],
    calls: existsSync(CORP_ZIP) ? 0 : 1,
    upperBound: false,
    notes: [],
  };
  assertPhaseBudget(plan);
  if (plan.calls === 1) {
    const req = makeReq('corp', 'corp-code-zip', 'corpCode.xml', {}, 'corpCode');
    const res = await performCall(req);
    if (!isZip(res.bytes)) {
      const json = tryParseJson<Record<string, unknown>>(res.bytes);
      const status = json ? str(json.status) : '';
      stopTransient(
        req,
        {
          httpStatus: res.httpStatus,
          contentType: res.contentType,
          bytes: res.bytes.byteLength,
          status,
          message: json ? str(json.message) : '',
        },
        `corpCode.xml 응답이 ZIP 이 아닙니다 (HTTP ${res.httpStatus}, status ${status || '-'})`,
      );
    }
    mkdirSync(CACHE_DIR, { recursive: true });
    writeBytes(SPIKE, 'cache/corpCode.zip', res.bytes);
    writeJson(SPIKE, 'cache/corpCode.meta.json', {
      endpoint: 'corpCode.xml',
      httpStatus: res.httpStatus,
      contentType: res.contentType,
      bytes: res.bytes.byteLength,
      durationMs: res.durationMs,
      at: new Date().toISOString(),
    });
  }
  const universe = loadUniverse(true);
  if (!universe) fatal('corpCode.zip 캐시를 읽을 수 없습니다.');
  log(
    `[corp] 전체 ${universe.totalRecords}, 상장 ${universe.listedCount} → 배치 ${Math.ceil(universe.listedCount / BATCH_SIZE)}개, ` +
      `비상장 표본 ${universe.unlistedSample.length}`,
  );
  return universe;
}

// ---------------------------------------------------------------------------
// 단계별 계획 (결정적. dry-run·실행·분석이 같은 계획을 쓴다)
// ---------------------------------------------------------------------------

function batchesOf(u: Universe): string[][] {
  return chunk(
    u.listed.map((c) => c.corpCode),
    BATCH_SIZE,
  );
}

function batchIndexOf(batches: string[][], corpCode: string): number {
  return batches.findIndex((b) => b.includes(corpCode));
}

/** years 표본 배치 4개: 삼성전자 배치, LG화학 배치, 그리고 0.25·0.5·0.75 지점에 가장 가까운 미선택 배치 */
function sampleBatchIndices(batches: string[][]): number[] {
  const chosen: number[] = [];
  const add = (i: number) => {
    if (i >= 0 && !chosen.includes(i) && chosen.length < 4) chosen.push(i);
  };
  add(batchIndexOf(batches, SAMSUNG));
  add(batchIndexOf(batches, LG_CHEM));
  const b = batches.length;
  for (const frac of [0.25, 0.5, 0.75]) {
    if (chosen.length >= 4) break;
    const target = Math.round(frac * b);
    // 목표 지점에서 가장 가까운 미선택 인덱스 (동률이면 작은 쪽)
    for (let d = 0; d < b; d++) {
      const lo = target - d;
      const hi = target + d;
      if (lo >= 0 && lo < b && !chosen.includes(lo)) {
        add(lo);
        break;
      }
      if (hi >= 0 && hi < b && !chosen.includes(hi)) {
        add(hi);
        break;
      }
    }
  }
  return chosen;
}

function multiReq(phase: Phase, tag: string, codes: string[], year: number, reprt: string): Req {
  return makeReq(phase, tag, 'fnlttMultiAcnt.json', {
    corp_code: codes.join(','),
    bsns_year: String(year),
    reprt_code: reprt,
  });
}

function multiLatestReqs(u: Universe): Req[] {
  return batchesOf(u).map((codes, i) =>
    multiReq('multi', `multi-b${i}`, codes, LATEST_YEAR, ANNUAL),
  );
}

function multiLatestComplete(u: Universe): boolean {
  return multiLatestReqs(u).every(isCached);
}

/** 2025 전체 응답 행 (corp_code 로 묶음) */
function latestRowsByCorp(u: Universe): Map<string, Row[]> {
  const byCorp = new Map<string, Row[]>();
  const stockToCorp = new Map(u.listed.map((c) => [c.stockCode, c.corpCode]));
  for (const req of multiLatestReqs(u)) {
    for (const row of rowsOf(loadEntry(req.label))) {
      const code = rowCorp(row, stockToCorp);
      if (!code) continue;
      const list = byCorp.get(code) ?? [];
      list.push(row);
      byCorp.set(code, list);
    }
  }
  return byCorp;
}

/** 행의 회사 식별: corp_code 우선, 없으면 stock_code 로 찾는다 */
function rowCorp(row: Row, stockToCorp: Map<string, string>): string | undefined {
  const cc = str(row.corp_code).trim();
  if (cc) return cc;
  const sc = str(row.stock_code).trim();
  return sc ? stockToCorp.get(sc) : undefined;
}

/** 기간 끝 날짜 (thstrm_dt 의 마지막 YYYY.MM.DD) */
function periodEnd(row: Row): string | undefined {
  const all = str(row.thstrm_dt).match(/\d{4}\.\d{2}\.\d{2}/g);
  return all?.at(-1);
}

function isNonDecember(rows: Row[]): boolean {
  return rows.some((r) => {
    const end = periodEnd(r);
    return end !== undefined && !end.endsWith('.12.31');
  });
}

function nonKrw(rows: Row[]): boolean {
  return rows.some((r) => {
    const c = str(r.currency).trim();
    return c !== '' && c !== 'KRW';
  });
}

function fsDivs(rows: Row[]): Set<string> {
  return new Set(rows.map((r) => str(r.fs_div).trim()).filter((v) => v !== ''));
}

function firstAnchor(u: Universe, name: string): string | undefined {
  return u.anchors[name]?.[0]?.corpCode;
}

function singleReq(tag: string, corpCode: string, year: number, fsDiv?: string): Req {
  const params: Params = { corp_code: corpCode, bsns_year: String(year), reprt_code: ANNUAL };
  if (fsDiv) params.fs_div = fsDiv;
  return makeReq('single', tag, 'fnlttSinglAcntAll.json', params);
}

interface SinglePicks {
  ofsOnly?: string;
  special?: { corpCode: string; reason: string; fsDiv: string };
}

function singlePicks(u: Universe): SinglePicks {
  const byCorp = latestRowsByCorp(u);
  const codes = [...byCorp.keys()].sort();
  const ofsOnly = codes.find((c) => {
    const d = fsDivs(byCorp.get(c)!);
    return d.has('OFS') && !d.has('CFS');
  });
  let special: SinglePicks['special'];
  for (const c of codes) {
    const rows = byCorp.get(c)!;
    const reason = nonKrw(rows) ? 'non-KRW' : isNonDecember(rows) ? 'non-December' : undefined;
    if (reason) {
      special = { corpCode: c, reason, fsDiv: fsDivs(rows).has('CFS') ? 'CFS' : 'OFS' };
      break;
    }
  }
  return { ofsOnly, special };
}

function singleReqs(u: Universe, withNoFsDiv: boolean, notes: string[]): Req[] {
  const picks = singlePicks(u);
  const reqs: Req[] = [
    singleReq('single-samsung-2025-CFS', SAMSUNG, LATEST_YEAR, 'CFS'),
    singleReq('single-samsung-2025-OFS', SAMSUNG, LATEST_YEAR, 'OFS'),
    singleReq('single-lgchem-2024-CFS', LG_CHEM, 2024, 'CFS'),
  ];
  const kb = firstAnchor(u, 'KB금융지주');
  if (kb) reqs.push(singleReq('single-kb-2025-CFS', kb, LATEST_YEAR, 'CFS'));
  else notes.push('KB금융지주 를 corpCode.xml 에서 찾지 못해 건너뜀');
  if (picks.ofsOnly) {
    reqs.push(singleReq('single-ofsonly-2025-CFS', picks.ofsOnly, LATEST_YEAR, 'CFS'));
    reqs.push(singleReq('single-ofsonly-2025-OFS', picks.ofsOnly, LATEST_YEAR, 'OFS'));
  } else {
    notes.push('2025 multi 에 OFS 전용 회사가 없어 건너뜀');
  }
  if (picks.special) {
    reqs.push(
      singleReq(
        `single-special-${picks.special.reason}-2025-${picks.special.fsDiv}`,
        picks.special.corpCode,
        LATEST_YEAR,
        picks.special.fsDiv,
      ),
    );
  } else {
    const ins = firstAnchor(u, '삼성화재해상보험');
    if (ins) reqs.push(singleReq('single-insurance-2025-CFS', ins, LATEST_YEAR, 'CFS'));
    else notes.push('KRW 외/12월 외 회사와 삼성화재해상보험 모두 없어 건너뜀');
  }
  reqs.push(singleReq('single-samsung-2020-CFS', SAMSUNG, 2020, 'CFS'));
  if (withNoFsDiv) reqs.push(singleReq('single-samsung-2025-nofsdiv', SAMSUNG, LATEST_YEAR));
  return dedupe(reqs);
}

function dedupe(reqs: Req[]): Req[] {
  const seen = new Set<string>();
  return reqs.filter((r) => (seen.has(r.label) ? false : (seen.add(r.label), true)));
}

function indxReqs(u: Universe): Req[] {
  const batches = batchesOf(u);
  const idx = Math.max(0, batchIndexOf(batches, SAMSUNG));
  const codes = batches[idx] ?? [];
  const cmpny = (tag: string, year: number, cl: string) =>
    makeReq('indx', tag, 'fnlttCmpnyIndx.json', {
      corp_code: codes.join(','),
      bsns_year: String(year),
      reprt_code: ANNUAL,
      idx_cl_code: cl,
    });
  return [
    cmpny('indx-cmpny-2025-M210000', LATEST_YEAR, IDX_PROFIT),
    cmpny('indx-cmpny-2025-M220000', LATEST_YEAR, IDX_STABILITY),
    cmpny('indx-cmpny-2022-M210000', 2022, IDX_PROFIT),
    makeReq('indx', 'indx-singl-samsung-2025-M210000', 'fnlttSinglIndx.json', {
      corp_code: SAMSUNG,
      bsns_year: String(LATEST_YEAR),
      reprt_code: ANNUAL,
      idx_cl_code: IDX_PROFIT,
    }),
  ];
}

/** 없는 엔드포인트로 보이는 응답 (HTTP 404 또는 JSON 이 아닌 본문) */
function looksNotFound(entry: CacheEntry): boolean {
  return entry.httpStatus === 404 || entry.bodyKind !== 'json';
}

function correctionReq(): Req {
  // end_de 는 오늘(KST)이라 날마다 달라지므로 캐시 이름은 고정한다 (첫 실행 결과를 재사용)
  return makeReq(
    'correction',
    'correction-lgchem-annual',
    'list.json',
    {
      corp_code: LG_CHEM,
      bgn_de: '20190101',
      end_de: toCompactDate(toKstDate(new Date())),
      pblntf_detail_ty: 'A001',
      last_reprt_at: 'N',
      page_count: '100',
    },
    'correction-list-00356361',
  );
}

const STRATA = ['spac', 'reit', 'alnum-stock', 'stock-9', 'other'] as const;
type Stratum = (typeof STRATA)[number];

function stratumOf(c: ListedCorp): Stratum {
  if (/기업인수목적|스팩/.test(c.corpName)) return 'spac';
  if (/리츠|위탁관리부동산/.test(c.corpName)) return 'reit';
  if (/[A-Z]/.test(c.stockCode)) return 'alnum-stock';
  if (c.stockCode.startsWith('9')) return 'stock-9';
  return 'other';
}

/** 2025 데이터가 없는 상장사 (분류별) */
function uncoveredByStratum(u: Universe): Record<Stratum, ListedCorp[]> {
  const covered = latestRowsByCorp(u);
  const out = Object.fromEntries(STRATA.map((s) => [s, [] as ListedCorp[]])) as Record<
    Stratum,
    ListedCorp[]
  >;
  for (const c of u.listed) if (!covered.has(c.corpCode)) out[stratumOf(c)].push(c);
  return out;
}

function cls1Reqs(u: Universe): Req[] {
  const groups = uncoveredByStratum(u);
  const picked: Array<{ c: ListedCorp; s: Stratum }> = [];
  // 분류마다 2곳씩, 10곳에 못 미치면 분류 순서대로 3번째를 채운다
  for (const perStratum of [2, 3]) {
    for (const s of STRATA) {
      const already = picked.filter((p) => p.s === s).length;
      const pool = groups[s];
      for (let i = already; i < Math.min(perStratum, pool.length) && picked.length < 10; i++) {
        picked.push({ c: pool[i]!, s });
      }
    }
  }
  return picked.map(({ c, s }) =>
    makeReq('cls1', `cls1-${s}-${c.corpCode}`, 'company.json', { corp_code: c.corpCode }),
  );
}

const ESTIMATES: Partial<Record<Phase, number>> = {
  years: SAMPLE_YEARS.length * 4,
  probes: 5,
  single: 8,
  indx: 4,
  cls1: 10,
};

function planPhase(
  phase: Phase,
  u: Universe | undefined,
  opts: { withNoFsDiv: boolean },
): PhasePlan {
  const notes: string[] = [];
  const done = (reqs: Req[], upperBound = false): PhasePlan => ({
    phase,
    reqs,
    calls: reqs.filter((r) => !isCached(r)).length,
    upperBound,
    notes,
  });
  const blocked = (reason: string, estimate: number): PhasePlan => ({
    phase,
    reqs: [],
    calls: estimate,
    upperBound: true,
    blocked: reason,
    notes,
  });

  switch (phase) {
    case 'corp':
      return { phase, reqs: [], calls: existsSync(CORP_ZIP) ? 0 : 1, upperBound: false, notes };
    case 'analyze':
      return done([]);
    case 'correction':
      return done([correctionReq()]);
    default:
      break;
  }

  if (!u) {
    const est =
      phase === 'multi'
        ? Math.ceil(ESTIMATED_LISTED / BATCH_SIZE)
        : phase === 'single'
          ? 8 + (opts.withNoFsDiv ? 1 : 0)
          : (ESTIMATES[phase] ?? 0);
    return blocked('corp 단계가 먼저 필요합니다 (corpCode.zip 캐시 없음)', est);
  }

  switch (phase) {
    case 'multi':
      return done(multiLatestReqs(u));
    case 'years': {
      const batches = batchesOf(u);
      const reqs: Req[] = [];
      for (const i of sampleBatchIndices(batches)) {
        for (const y of SAMPLE_YEARS)
          reqs.push(multiReq('years', `years-b${i}-${y}`, batches[i]!, y, ANNUAL));
      }
      return done(reqs);
    }
    case 'probes': {
      const batches = batchesOf(u);
      const listedCodes = u.listed.map((c) => c.corpCode);
      const b0 = batches[0] ?? [];
      const reqs = [
        multiReq(
          'probes',
          'probe-a-101codes',
          listedCodes.slice(0, BATCH_SIZE + 1),
          LATEST_YEAR,
          ANNUAL,
        ),
        multiReq('probes', 'probe-b-2026', b0, LATEST_YEAR + 1, ANNUAL),
        multiReq('probes', 'probe-c-2014', b0, 2014, ANNUAL),
        multiReq(
          'probes',
          'probe-d-unlisted',
          u.unlistedSample.map((c) => c.corpCode),
          LATEST_YEAR,
          ANNUAL,
        ),
        multiReq('probes', 'probe-e-q3', b0, LATEST_YEAR, Q3),
      ];
      if (listedCodes.length <= BATCH_SIZE)
        notes.push('상장사가 101개 미만이라 probe a 는 021 을 확인할 수 없음');
      return done(reqs);
    }
    case 'single':
      if (!multiLatestComplete(u)) {
        return blocked('multi 단계가 먼저 끝나야 합니다', 8 + (opts.withNoFsDiv ? 1 : 0));
      }
      return done(singleReqs(u, opts.withNoFsDiv, notes));
    case 'indx': {
      const reqs = indxReqs(u);
      const first = loadEntry(reqs[0]!.label);
      if (first && looksNotFound(first)) {
        notes.push('첫 지표 호출이 없는 엔드포인트로 확인되어 나머지는 건너뜀');
        return done([reqs[0]!]);
      }
      return done(reqs, true);
    }
    case 'cls1':
      if (!multiLatestComplete(u)) return blocked('multi 단계가 먼저 끝나야 합니다', 10);
      return done(cls1Reqs(u), true);
    default:
      return done([]);
  }
}

// ---------------------------------------------------------------------------
// 단계 실행
// ---------------------------------------------------------------------------

async function runPhase(phase: Phase, u: Universe, opts: { withNoFsDiv: boolean }): Promise<void> {
  const plan = planPhase(phase, u, opts);
  if (plan.blocked) fatal(`[${phase}] ${plan.blocked}`);
  assertPhaseBudget(plan);
  for (const n of plan.notes) log(`[${phase}] 참고: ${n}`);
  log(
    `[${phase}] 요청 ${plan.reqs.length}건, 새 호출 ${plan.calls}${plan.upperBound ? '(상한)' : ''}, ` +
      `누적 사용 ${state.spent}/${state.budget}`,
  );

  let freshCount = 0;
  for (const [i, req] of plan.reqs.entries()) {
    const { entry, fresh } = await fetchCached(req);
    if (fresh) freshCount++;
    const status = dartStatus(entry);
    if (fresh) {
      log(
        `[${phase}] ${req.tag}: HTTP ${entry.httpStatus}, status ${status ?? '-'}, rows ${rowsOf(entry).length}, ` +
          `${entry.bytes}B, ${entry.durationMs}ms`,
      );
    }
    if ((phase === 'multi' || phase === 'years') && status && PARAM_ERROR_STATUSES.has(status)) {
      fatal(
        `[${phase}] ${req.tag}: status ${status} (${dartMessage(entry) ?? ''}). 파라미터 형식 문제로 보고 이 단계를 멈춥니다.`,
      );
    }
    if (phase === 'indx' && i === 0 && looksNotFound(entry)) {
      log(
        `[indx] 첫 호출이 없는 엔드포인트로 보입니다 (HTTP ${entry.httpStatus}). 나머지 지표 호출은 건너뜁니다.`,
      );
      break;
    }
  }
  log(`[${phase}] 완료 — 새 호출 ${freshCount}회, 누적 ${state.spent}/${state.budget}`);
}

// ---------------------------------------------------------------------------
// dry-run (네트워크 호출·파일 기록 없음)
// ---------------------------------------------------------------------------

function dryRun(phases: Phase[], opts: { withNoFsDiv: boolean }): void {
  const u = loadUniverse(false);
  log(
    `[dry-run] 누적 사용 ${state.spent}, 예산 ${state.budget}, 남음 ${state.budget - state.spent}`,
  );
  if (u) {
    log(
      `[dry-run] corp 캐시: 상장 ${u.listedCount} → B = ${Math.ceil(u.listedCount / BATCH_SIZE)}`,
    );
  } else {
    log(
      `[dry-run] corp 캐시 없음: corp 단계에 1회 필요. B 는 알 수 없음 ` +
        `(추정 N≈${ESTIMATED_LISTED} → B≈${Math.ceil(ESTIMATED_LISTED / BATCH_SIZE)} 로 계산)`,
    );
  }
  let total = 0;
  let anyUpper = false;
  for (const phase of phases) {
    const plan = planPhase(phase, u, opts);
    total += plan.calls;
    if (plan.upperBound) anyUpper = true;
    const extra = [plan.blocked ? `추정(${plan.blocked})` : '', ...plan.notes].filter(Boolean);
    log(
      `  ${phase.padEnd(10)} 요청 ${String(plan.reqs.length).padStart(3)}  새 호출 ${String(plan.calls).padStart(3)}` +
        `${plan.upperBound ? ' (상한)' : ''}${extra.length ? `  — ${extra.join('; ')}` : ''}`,
    );
  }
  const fits = state.spent + total <= state.budget;
  log(
    `[dry-run] 계획 합계 ${total}${anyUpper ? ' (상한 포함)' : ''}, 사용 후 ${state.spent + total}/${state.budget} → ` +
      `${fits ? '예산 안' : '예산 초과'}. 네트워크 호출 0회.`,
  );
}

// ---------------------------------------------------------------------------
// 분석 (호출 없음)
// ---------------------------------------------------------------------------

interface Loaded {
  req: Req;
  entry: CacheEntry;
}

function loadPlan(plan: PhasePlan): Loaded[] {
  const out: Loaded[] = [];
  for (const req of plan.reqs) {
    const entry = loadEntry(req.label);
    if (entry) out.push({ req, entry });
  }
  return out;
}

/** 금액 문자열 형식 분류 (금액 자체는 남기지 않는다) */
function amountClass(v: unknown): string {
  if (v === undefined) return 'absent';
  const s = str(v);
  if (s === '') return 'empty';
  if (s.trim() === '-') return 'dash_only';
  if (/^\d+$/.test(s)) return 'digits';
  if (/^-\d+$/.test(s)) return 'negative_digits';
  if (/^-?\d{1,3}(,\d{3})+$/.test(s)) return 'with_commas';
  if (/^-?\d+\.\d+$/.test(s)) return 'decimal';
  return 'other';
}

/** 날짜/기간 문자열의 모양 (숫자를 d 로 치환) */
function shapeOf(v: unknown): string {
  return str(v).replace(/\d/g, 'd');
}

function fieldPresence(rows: Row[]): Record<string, { present: number; nonEmpty: number }> {
  const out: Record<string, { present: number; nonEmpty: number }> = {};
  for (const r of rows) {
    for (const [k, v] of Object.entries(r)) {
      const f = (out[k] ??= { present: 0, nonEmpty: 0 });
      f.present++;
      if (str(v).trim() !== '') f.nonEmpty++;
    }
  }
  return Object.fromEntries(Object.entries(out).sort((a, b) => a[0].localeCompare(b[0])));
}

function callSummary(l: Loaded) {
  return {
    tag: l.req.tag,
    phase: l.req.phase,
    endpoint: l.entry.endpoint,
    params: paramsForLog(l.entry.params),
    httpStatus: l.entry.httpStatus,
    contentType: l.entry.contentType,
    bodyKind: l.entry.bodyKind,
    status: dartStatus(l.entry) ?? null,
    message: dartMessage(l.entry) ?? null,
    rows: rowsOf(l.entry).length,
    bytes: l.entry.bytes,
    durationMs: l.entry.durationMs,
  };
}

function envelopeByEndpoint(all: Loaded[]) {
  const out: Record<
    string,
    {
      responses: number;
      httpStatus: Record<string, number>;
      contentType: Record<string, number>;
      topLevelKeys: Record<string, number>;
      status: Record<string, { count: number; message: string }>;
    }
  > = {};
  for (const { entry } of all) {
    const e = (out[entry.endpoint] ??= {
      responses: 0,
      httpStatus: {},
      contentType: {},
      topLevelKeys: {},
      status: {},
    });
    e.responses++;
    inc(e.httpStatus, String(entry.httpStatus));
    inc(e.contentType, entry.contentType || '(none)');
    const obj = bodyObject(entry);
    if (obj) for (const k of Object.keys(obj)) inc(e.topLevelKeys, k);
    const s = dartStatus(entry) ?? (entry.bodyKind === 'json' ? '(no status)' : '(non-json)');
    const slot = (e.status[s] ??= { count: 0, message: dartMessage(entry) ?? '' });
    slot.count++;
  }
  return out;
}

function sizeLatency(all: Loaded[], batches: number) {
  const by: Record<string, { bytes: number[]; ms: number[] }> = {};
  for (const { entry } of all) {
    const e = (by[entry.endpoint] ??= { bytes: [], ms: [] });
    e.bytes.push(entry.bytes);
    e.ms.push(entry.durationMs);
  }
  const out: Record<string, unknown> = {};
  for (const [ep, v] of Object.entries(by)) {
    const maxBytes = Math.max(...v.bytes);
    out[ep] = {
      n: v.bytes.length,
      bytes: { p50: percentile(v.bytes, 50), p95: percentile(v.bytes, 95), max: maxBytes },
      maxRatioTo10MiB: round(maxBytes / JSON_CAP_BYTES, 4),
      over10MiB: v.bytes.filter((b) => b > JSON_CAP_BYTES).length,
      durationMs: { p50: percentile(v.ms, 50), p95: percentile(v.ms, 95), max: Math.max(...v.ms) },
    };
  }
  const multi = by['fnlttMultiAcnt.json'];
  const fullLoad = multi
    ? {
        calls: batches * 5,
        assumption: 'B 배치 × 5개 연도, 호출당 p50 지연 + 300ms 간격',
        seconds: round((batches * 5 * (percentile(multi.ms, 50) + CALL_GAP_MS)) / 1000, 1),
      }
    : null;
  return { byEndpoint: out, extrapolatedFullLoad: fullLoad };
}

/** account_id 접두 분류 */
function accountIdClass(v: unknown): string {
  const s = str(v).trim();
  if (s === '') return 'empty';
  if (s === '-표준계정코드 미사용-') return 'non_standard_literal';
  if (s.startsWith('ifrs-full_')) return 'ifrs-full_';
  if (s.startsWith('ifrs_')) return 'ifrs_';
  if (s.startsWith('dart_')) return 'dart_';
  if (s.toLowerCase().startsWith('entity')) return 'entity';
  return 'other';
}

const STANDARD_ID_CLASSES = new Set(['ifrs-full_', 'ifrs_', 'dart_']);
const MAIN_SJ = new Set(['BS', 'IS', 'CIS', 'CF']);

function analyzeSingle(loaded: Loaded[]) {
  const rows = loaded.flatMap((l) => rowsOf(l.entry));
  const sjDiv: Record<string, number> = {};
  const idClass: Record<string, number> = {};
  const perSj: Record<string, { rows: number; nonStandard: number }> = {};
  let mainRows = 0;
  let mainNonStandard = 0;
  for (const r of rows) {
    const sj = str(r.sj_div).trim() || '(empty)';
    inc(sjDiv, sj);
    const cls = accountIdClass(r.account_id);
    inc(idClass, cls);
    const nonStd = !STANDARD_ID_CLASSES.has(cls);
    const p = (perSj[sj] ??= { rows: 0, nonStandard: 0 });
    p.rows++;
    if (nonStd) p.nonStandard++;
    if (MAIN_SJ.has(sj)) {
      mainRows++;
      if (nonStd) mainNonStandard++;
    }
  }
  const mainShare = mainRows ? mainNonStandard / mainRows : 0;

  // 삼성전자 CFS 2025 vs 2020 의 표준 account_id 겹침 (연도 간 안정성)
  const ids = (tag: string) =>
    new Set(
      rowsOf(loaded.find((l) => l.req.tag === tag)?.entry)
        .map((r) => str(r.account_id).trim())
        .filter((id) => STANDARD_ID_CLASSES.has(accountIdClass(id))),
    );
  const a = ids('single-samsung-2025-CFS');
  const b = ids('single-samsung-2020-CFS');
  const inter = [...a].filter((x) => b.has(x)).length;
  const union = new Set([...a, ...b]).size;

  return {
    calls: loaded.map(callSummary),
    fieldSet: fieldPresence(rows),
    sjDiv: sortedCounts(sjDiv),
    accountIdClass: sortedCounts(idClass),
    nonStandardPerSjDiv: Object.fromEntries(
      Object.entries(perSj).map(([k, v]) => [
        k,
        { ...v, share: v.rows ? round(v.nonStandard / v.rows) : 0 },
      ]),
    ),
    mainStatements: {
      sjDiv: [...MAIN_SJ],
      rows: mainRows,
      nonStandard: mainNonStandard,
      share: round(mainShare),
      threshold: D4_RECHECK_THRESHOLD,
      d4ReReview: mainShare > D4_RECHECK_THRESHOLD,
    },
    cfsOnOfsOnlyCompany: (() => {
      const l = loaded.find((x) => x.req.tag === 'single-ofsonly-2025-CFS');
      return l
        ? {
            status: dartStatus(l.entry) ?? null,
            message: dartMessage(l.entry) ?? null,
            rows: rowsOf(l.entry).length,
          }
        : null;
    })(),
    samsungStandardAccountIdOverlap2025vs2020: {
      in2025: a.size,
      in2020: b.size,
      intersection: inter,
      union,
      jaccard: union ? round(inter / union) : 0,
    },
  };
}

function analyzeIndx(loaded: Loaded[]) {
  const rows = loaded.flatMap((l) => rowsOf(l.entry));
  const idxNames: Record<string, number> = {};
  const valClass: Record<string, number> = {};
  for (const r of rows) {
    inc(idxNames, str(r.idx_nm).trim() || '(empty)');
    inc(valClass, amountClass(r.idx_val));
  }
  const first = loaded[0];
  return {
    endpointFound: first ? !looksNotFound(first.entry) : null,
    calls: loaded.map(callSummary),
    fieldSet: fieldPresence(rows),
    idxNames: sortedCounts(idxNames),
    idxValFormat: sortedCounts(valClass),
    year2022: (() => {
      const l = loaded.find((x) => x.req.tag === 'indx-cmpny-2022-M210000');
      return l ? { status: dartStatus(l.entry) ?? null, rows: rowsOf(l.entry).length } : null;
    })(),
  };
}

function analyze(opts: { withNoFsDiv: boolean }): void {
  const u = loadUniverse(false);
  if (!u) {
    log('[analyze] 분석할 데이터가 없습니다 (corp 캐시 없음). 아무 파일도 쓰지 않습니다.');
    return;
  }
  const plans = Object.fromEntries(
    (['multi', 'years', 'probes', 'single', 'indx', 'correction', 'cls1'] as const).map((p) => [
      p,
      planPhase(p, u, opts),
    ]),
  ) as Record<'multi' | 'years' | 'probes' | 'single' | 'indx' | 'correction' | 'cls1', PhasePlan>;
  const loaded = Object.fromEntries(
    Object.entries(plans).map(([p, plan]) => [p, loadPlan(plan)]),
  ) as Record<keyof typeof plans, Loaded[]>;
  const all = Object.values(loaded).flat();
  if (all.length === 0) {
    log(
      '[analyze] 캐시된 재무 응답이 없습니다. corp 외 단계를 먼저 실행하세요. 아무 파일도 쓰지 않습니다.',
    );
    return;
  }

  const batches = batchesOf(u);
  const stockToCorp = new Map(u.listed.map((c) => [c.stockCode, c.corpCode]));
  const nameOf = new Map(u.listed.map((c) => [c.corpCode, c.corpName]));
  const listedByCode = new Map(u.listed.map((c) => [c.corpCode, c]));

  // --- 2025 전체 (multi) ---
  const latest = loaded.multi;
  const latestRows = latest.flatMap((l) => rowsOf(l.entry));
  const byCorp = latestRowsByCorp(u);

  // 3) CFS/OFS 동시 수록
  let both = 0;
  let cfsOnly = 0;
  let ofsOnly = 0;
  let noFsDiv = 0;
  for (const rows of byCorp.values()) {
    const d = fsDivs(rows);
    if (d.has('CFS') && d.has('OFS')) both++;
    else if (d.has('CFS')) cfsOnly++;
    else if (d.has('OFS')) ofsOnly++;
    else noFsDiv++;
  }

  // 4) 주요계정 목록
  const accounts = new Map<
    string,
    {
      fs_div: string;
      sj_div: string;
      account_nm: string;
      rows: number;
      ords: Record<string, number>;
    }
  >();
  for (const r of latestRows) {
    const k = [str(r.fs_div), str(r.sj_div), str(r.account_nm)].join('|');
    const a = accounts.get(k) ?? {
      fs_div: str(r.fs_div),
      sj_div: str(r.sj_div),
      account_nm: str(r.account_nm),
      rows: 0,
      ords: {},
    };
    a.rows++;
    inc(a.ords, str(r.ord));
    accounts.set(k, a);
  }
  const keyAccounts = [...accounts.values()]
    .map((a) => ({
      fs_div: a.fs_div,
      sj_div: a.sj_div,
      account_nm: a.account_nm,
      rows: a.rows,
      modalOrd: Object.entries(a.ords).sort((x, y) => y[1] - x[1])[0]?.[0] ?? '',
      distinctOrd: Object.keys(a.ords).length,
    }))
    .sort(
      (x, y) =>
        x.fs_div.localeCompare(y.fs_div) ||
        x.sj_div.localeCompare(y.sj_div) ||
        Number(x.modalOrd) - Number(y.modalOrd) ||
        x.account_nm.localeCompare(y.account_nm),
    );

  // 5) 금액 형식
  const amountFields = new Set<string>();
  for (const r of latestRows)
    for (const k of Object.keys(r)) if (/amount$/.test(k)) amountFields.add(k);
  const amountFormats: Record<string, Record<string, number>> = {};
  for (const f of [...amountFields].sort()) {
    const m: Record<string, number> = {};
    for (const r of latestRows) inc(m, amountClass(r[f]));
    amountFormats[f] = sortedCounts(m);
  }

  // 6) 기간, 7) 통화, 8) rcept_no
  const periodShapes: Record<string, number> = {};
  for (const r of latestRows) inc(periodShapes, shapeOf(r.thstrm_dt) || '(empty)');
  const currency: Record<string, number> = {};
  for (const r of latestRows) inc(currency, str(r.currency).trim() || '(empty/absent)');
  const nonDecember: Array<{ corpCode: string; corpName: string; periodEnd: string }> = [];
  const nonKrwCorps: Array<{ corpCode: string; corpName: string; currency: string[] }> = [];
  const rceptPerCorp: Record<string, number> = {};
  for (const [code, rows] of [...byCorp.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (isNonDecember(rows)) {
      const ends = rows.map(periodEnd).filter((e): e is string => !!e && !e.endsWith('.12.31'));
      nonDecember.push({
        corpCode: code,
        corpName: nameOf.get(code) ?? '',
        periodEnd: ends[0] ?? '',
      });
    }
    if (nonKrw(rows)) {
      nonKrwCorps.push({
        corpCode: code,
        corpName: nameOf.get(code) ?? '',
        currency: [
          ...new Set(rows.map((r) => str(r.currency).trim()).filter((c) => c && c !== 'KRW')),
        ],
      });
    }
    inc(rceptPerCorp, String(new Set(rows.map((r) => str(r.rcept_no))).size));
  }

  // 9) 커버리지
  // 실패 배치: JSON 이 아니거나 status 가 000/013 이 아닌 응답. 그 회사들은 측정되지 않았으므로
  // 커버리지 분모(listedMeasured)와 미수록 집계에서 뺀다
  const isFailed = (e: CacheEntry) => {
    if (e.bodyKind !== 'json') return true;
    const st = dartStatus(e);
    return st !== '000' && st !== '013';
  };
  const failedOf = (ls: Loaded[]) =>
    ls
      .filter((l) => isFailed(l.entry))
      .map((l) => ({
        tag: l.req.tag,
        batchIndex: Number(/-b(\d+)/.exec(l.req.tag)?.[1] ?? NaN),
        bsnsYear: l.entry.params.bsns_year ?? '',
        corps: l.entry.params.corp_code?.split(',').length ?? 0,
        httpStatus: l.entry.httpStatus,
        bodyKind: l.entry.bodyKind,
        status: dartStatus(l.entry) ?? null,
      }));
  const failedBatches = { multi: failedOf(latest), years: failedOf(loaded.years) };
  const failedCodes = new Set(
    latest
      .filter((l) => isFailed(l.entry))
      .flatMap((l) => l.entry.params.corp_code?.split(',') ?? []),
  );
  const measured = (c: ListedCorp) => !failedCodes.has(c.corpCode);
  const stockClass = (s: string) =>
    /[A-Z]/.test(s) ? 'alphanumeric' : s.startsWith('9') ? 'numeric_9' : 'numeric';
  type CoverageSlot = {
    listed: number;
    listedMeasured: number;
    covered: number;
    share: number;
    shareMeasured: number;
  };
  const newSlot = (): CoverageSlot => ({
    listed: 0,
    listedMeasured: 0,
    covered: 0,
    share: 0,
    shareMeasured: 0,
  });
  const coverageByClass: Record<string, CoverageSlot> = {};
  const coverageByStratum: Record<string, CoverageSlot> = {};
  for (const c of u.listed) {
    for (const slot of [
      (coverageByClass[stockClass(c.stockCode)] ??= newSlot()),
      (coverageByStratum[stratumOf(c)] ??= newSlot()),
    ]) {
      slot.listed++;
      if (measured(c)) slot.listedMeasured++;
      if (byCorp.has(c.corpCode)) slot.covered++;
    }
  }
  for (const v of [...Object.values(coverageByClass), ...Object.values(coverageByStratum)]) {
    v.share = v.listed ? round(v.covered / v.listed) : 0;
    v.shareMeasured = v.listedMeasured ? round(v.covered / v.listedMeasured) : 0;
  }
  const listedMeasured = u.listed.filter(measured).length;
  const coveredListed = [...byCorp.keys()].filter((c) => listedByCode.has(c)).length;
  const requested = new Set<string>();
  for (const l of latest)
    for (const c of l.entry.params.corp_code?.split(',') ?? []) requested.add(c);
  const unrequested = new Set<string>();
  for (const r of latestRows) {
    const c = rowCorp(r, stockToCorp);
    if (c && !requested.has(c)) unrequested.add(c);
  }
  const sampleIdx = sampleBatchIndices(batches);
  const yearsCoverage = SAMPLE_YEARS.map((y) => {
    const ls = loaded.years.filter((l) => l.entry.params.bsns_year === String(y));
    const req = new Set(ls.flatMap((l) => l.entry.params.corp_code?.split(',') ?? []));
    const cov = new Set(
      ls.flatMap((l) =>
        rowsOf(l.entry)
          .map((r) => rowCorp(r, stockToCorp))
          .filter((c): c is string => !!c),
      ),
    );
    return {
      year: y,
      responses: ls.length,
      requested: req.size,
      covered: [...cov].filter((c) => req.has(c)).length,
      share: req.size ? round([...cov].filter((c) => req.has(c)).length / req.size) : 0,
      statuses: ls.map((l) => dartStatus(l.entry) ?? null),
    };
  });

  // 10) 재작성(restatement) 확인: 표본 배치에서 2025 전기·전전기 vs 2024·2023 당기
  const keyOf = (r: Row, code: string) =>
    [code, str(r.fs_div), str(r.sj_div), str(r.account_nm)].join('|');
  const yearMap = (year: number) => {
    const m = new Map<string, string>();
    for (const l of loaded.years.filter((x) => x.entry.params.bsns_year === String(year))) {
      for (const r of rowsOf(l.entry)) {
        const c = rowCorp(r, stockToCorp);
        if (c && !m.has(keyOf(r, c))) m.set(keyOf(r, c), str(r.thstrm_amount));
      }
    }
    return m;
  };
  const norm = (s: string) => s.replace(/,/g, '').trim();
  const sampleCodes = new Set(sampleIdx.flatMap((i) => batches[i] ?? []));
  const compare = (field: 'frmtrm_amount' | 'bfefrmtrm_amount', ref: Map<string, string>) => {
    const res = { match: 0, mismatch: 0, missingRef: 0, emptyLatest: 0 };
    const seen = new Set<string>();
    for (const r of latestRows) {
      const c = rowCorp(r, stockToCorp);
      if (!c || !sampleCodes.has(c)) continue;
      const k = keyOf(r, c);
      if (seen.has(k)) continue;
      seen.add(k);
      const v = norm(str(r[field]));
      if (v === '' || v === '-') {
        res.emptyLatest++;
        continue;
      }
      const refV = ref.get(k);
      if (refV === undefined) res.missingRef++;
      else if (norm(refV) === v) res.match++;
      else res.mismatch++;
    }
    return res;
  };
  const restatement = {
    note: '표본 배치에서 같은 회사·fs_div·sj_div·account_nm 기준. 금액은 남기지 않고 일치 건수만 센다.',
    frmtrm2025_vs_thstrm2024: compare('frmtrm_amount', yearMap(2024)),
    bfefrmtrm2025_vs_thstrm2023: compare('bfefrmtrm_amount', yearMap(2023)),
  };

  // 11) 금융업 기준 회사
  const financial = FINANCIAL_ANCHORS.map((name) => {
    const code = firstAnchor(u, name);
    if (!code) return { name, resolved: false as const };
    const rows = byCorp.get(code) ?? [];
    const names = new Set(rows.map((r) => str(r.account_nm).trim()));
    return {
      name,
      resolved: true as const,
      corpCode: code,
      matches: u.anchors[name]?.length ?? 0,
      listed: listedByCode.has(code),
      rows: rows.length,
      fsDiv: [...fsDivs(rows)],
      accounts: [
        ...new Set(rows.map((r) => `${str(r.fs_div)}|${str(r.sj_div)}|${str(r.account_nm)}`)),
      ].sort(),
      has매출액: names.has('매출액'),
      has영업이익: names.has('영업이익'),
    };
  });

  // 15) 정정 공시
  const corrEntry = loaded.correction[0]?.entry;
  const corrItems = rowsOf(corrEntry).map((r) => ({
    report_nm: str(r.report_nm),
    rcept_no: str(r.rcept_no),
    rcept_dt: str(r.rcept_dt),
    rm: str(r.rm),
  }));
  const lgRcept = (ls: Loaded[], label: string) =>
    ls
      .map((l) => ({
        source: label,
        tag: l.req.tag,
        bsns_year: l.entry.params.bsns_year,
        rceptNo: [
          ...new Set(
            rowsOf(l.entry)
              .filter((r) => rowCorp(r, stockToCorp) === LG_CHEM)
              .map((r) => str(r.rcept_no)),
          ),
        ],
      }))
      .filter((x) => x.rceptNo.length > 0);
  const correction = {
    listCall: loaded.correction[0] ? callSummary(loaded.correction[0]) : null,
    items: corrItems,
    fnlttRceptNo: [
      ...lgRcept(loaded.multi, 'fnlttMultiAcnt'),
      ...lgRcept(loaded.years, 'fnlttMultiAcnt'),
      ...lgRcept(loaded.single, 'fnlttSinglAcntAll'),
    ],
  };

  // 16) 상장 정의 (cls1, 개인 정보 필드는 버린다)
  const cls1 = loaded.cls1.map((l) => {
    const obj = bodyObject(l.entry) ?? {};
    const safe: Record<string, string> = {};
    for (const f of COMPANY_SAFE_FIELDS) if (obj[f] !== undefined) safe[f] = str(obj[f]);
    const c = listedByCode.get(l.entry.params.corp_code ?? '');
    return {
      stratum: c ? stratumOf(c) : 'unknown',
      requestedCorpCode: l.entry.params.corp_code ?? '',
      corpName: c?.corpName ?? '',
      ...safe,
    };
  });
  // cls1 선택(계획)은 바꾸지 않고, 집계에서만 측정 안 된 회사를 뺀다
  const uncovered = uncoveredByStratum(u);
  const uncoveredMeasured = Object.fromEntries(
    STRATA.map((s) => [s, uncovered[s].filter(measured).length]),
  );

  const probes = loaded.probes.map(callSummary);

  const base = {
    spike: SPIKE,
    generatedAt: new Date().toISOString(),
    source: '출처: 금융감독원 DART (OpenDART)',
    ledger: ledgerStats(),
    universe: {
      totalRecords: u.totalRecords,
      skipped: u.skipped,
      listedByStockCode: u.listedCount,
      batches: batches.length,
      batchSize: BATCH_SIZE,
      unlistedTotal: u.unlistedTotal,
      unlistedSample: u.unlistedSample.length,
      sampleBatchIndices: sampleIdx,
    },
    envelope: envelopeByEndpoint(all),
    multiFieldSet: fieldPresence(latestRows),
    fsDivPerCorp: { both, cfsOnly, ofsOnly, noFsDiv, corps: byCorp.size },
    keyAccounts,
    amountFormats,
    period: { thstrmDtShapes: sortedCounts(periodShapes), nonDecemberCount: nonDecember.length },
    currency: { distribution: sortedCounts(currency), nonKrwCount: nonKrwCorps.length },
    rceptNoPerCorp: rceptPerCorp,
    coverage: {
      latestYear: LATEST_YEAR,
      responses: latest.length,
      expectedResponses: batches.length,
      failedResponses: failedBatches.multi.length,
      listed: u.listedCount,
      listedMeasured,
      covered: coveredListed,
      share: u.listedCount ? round(coveredListed / u.listedCount) : 0,
      shareMeasured: listedMeasured ? round(coveredListed / listedMeasured) : 0,
      measuredNote:
        'listedMeasured/shareMeasured 는 실패 배치(failedBatches.multi)의 회사를 분모에서 뺀 값이다.',
      byStockCodeClass: coverageByClass,
      byStratum: coverageByStratum,
      unrequestedCorpsInRows: unrequested.size,
      sampleYears: yearsCoverage,
      samplingCaveat: 'corp_code 정렬 배치라 등록 시기별로 몰린 표본이다 (약 10%).',
    },
    failedBatches,
    restatement,
    probes,
    financialSector: financial,
    sizeLatency: sizeLatency(all, batches.length),
    singleAcntAll: analyzeSingle(loaded.single),
    indx: analyzeIndx(loaded.indx),
    correction,
    listedDefinition: {
      note:
        'corpCode.xml 에는 corp_cls 가 없다. corp_cls IN (Y,K) 로 상장을 정의하려면 회사마다 company.json ' +
        '(약 4,000회) 또는 list.json 수집이 필요하다.',
      uncoveredByStratum: Object.fromEntries(STRATA.map((s) => [s, uncovered[s].length])),
      uncoveredMeasuredByStratum: uncoveredMeasured,
      uncoveredNote:
        'uncoveredByStratum 은 실패 배치 회사를 포함한다. uncoveredMeasuredByStratum 은 실제로 측정된 회사만 센다.',
      cls1,
    },
  };

  // 전체 분석 (gitignore 대상): 예시 목록을 자르지 않는다
  const summary = {
    ...base,
    calls: all.map(callSummary),
    nonDecember,
    nonKrw: nonKrwCorps,
    unrequestedCorpsInRows: [...unrequested].sort(),
  };
  const summaryFile = writeJson(SPIKE, 'summary.json', summary);

  // 문서 후보 (집계·식별자만): 예시 목록은 상한까지만, 원본 본문·금액·키·지문 없음
  const curated = {
    ...base,
    calls: all.map(callSummary),
    nonDecember: nonDecember.slice(0, CURATED_LIST_CAP),
    nonKrw: nonKrwCorps.slice(0, CURATED_LIST_CAP),
    listCap: CURATED_LIST_CAP,
  };
  const curatedFile = writeJson(SPIKE, 'curated-summary.json', curated);
  log(
    `[analyze] 응답 ${all.length}건 분석. 2025 커버리지 ${base.coverage.covered}/${u.listedCount}. ` +
      `결과: ${path.relative(process.cwd(), summaryFile)}, ${path.relative(process.cwd(), curatedFile)}`,
  );
}

function ledgerStats() {
  const byEndpoint: Record<string, number> = {};
  const byPhase: Record<string, number> = {};
  let total = 0;
  if (existsSync(ATTEMPTS_FILE)) {
    for (const line of readFileSync(ATTEMPTS_FILE, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      total++;
      try {
        const a = JSON.parse(line) as { endpoint?: string; phase?: string };
        inc(byEndpoint, a.endpoint ?? '(unknown)');
        inc(byPhase, a.phase ?? '(unknown)');
      } catch {
        inc(byEndpoint, '(unparsable)');
      }
    }
  }
  return { attempts: total, budget: TOTAL_BUDGET, byEndpoint, byPhase };
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const args = parseArgs();
  const phaseArg = args.get('phase')?.at(-1) ?? 'all';
  if (phaseArg !== 'all' && !(PHASES as readonly string[]).includes(phaseArg)) {
    fatal(`--phase 는 ${PHASES.join('|')}|all 중 하나여야 합니다.`);
  }
  const budget = argInt(args, 'budget', TOTAL_BUDGET);
  if (budget > TOTAL_BUDGET)
    fatal(`--budget 은 ${TOTAL_BUDGET} 이하만 허용합니다 (낮추기만 가능).`);
  const opts = { withNoFsDiv: args.has('single-no-fsdiv') };
  const dry = args.has('dry-run');
  state.budget = budget;
  state.spent = countAttempts();

  const phases: Phase[] = phaseArg === 'all' ? [...PHASES] : [phaseArg as Phase];

  if (dry) {
    dryRun(phases, opts);
    return;
  }
  if (state.spent > state.budget) {
    log(
      `[s7-fin] 이미 누적 ${state.spent}회로 예산 ${state.budget} 을 넘었습니다. 캐시 단계만 가능합니다.`,
    );
  }

  let universe: Universe | undefined;
  for (const phase of phases) {
    if (phase === 'analyze') {
      analyze(opts);
      continue;
    }
    if (phase === 'corp') {
      universe = await runCorp();
      continue;
    }
    if (phase === 'correction') {
      // correction 은 회사 목록 없이도 실행할 수 있다
      await runPhase(phase, universe ?? loadUniverse(true) ?? emptyUniverse(), opts);
      continue;
    }
    universe ??= loadUniverse(true);
    if (!universe) fatal(`[${phase}] corp 단계가 먼저 필요합니다 (corpCode.zip 캐시 없음).`);
    await runPhase(phase, universe, opts);
  }
  log(`\n[${SPIKE}] 완료 — 누적 OpenDART 시도 ${state.spent}/${state.budget}.`);
}

function emptyUniverse(): Universe {
  return {
    source: 'corpCode.xml',
    entryName: '',
    totalRecords: 0,
    skipped: 0,
    listedCount: 0,
    listed: [],
    unlistedTotal: 0,
    unlistedSample: [],
    anchors: {},
  };
}

main().catch((err: unknown) => {
  fatal(err instanceof Error ? `${err.name}: ${err.message}` : String(err));
});

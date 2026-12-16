// 스파이크 S8 (Phase 4 P4-M0, 이슈 #105): 지분/주주 변동 추적용 OpenDART API 확인. 제품 코드는 쓰지 않는다.
// 엔드포인트 이름·파라미터·필드는 저장소에서 검증된 적 없는 가설이다 (ADR-115 D2, G9). 이 스파이크가 확인한다.
// 단계 (--phase 로 하나만 실행 가능, 기본 all. all 은 아래 순서로 모두 실행한다):
//   corp    — s7 캐시의 corpCode.zip 을 읽기만 한다 (0회). 없으면 corpCode.xml 1회를 받아 s8 캐시에 둔다.
//             기준 회사(A1–A6, H, U)는 상수 또는 회사명 정확 일치로 정한다.
//   db      — (--with-db 일 때만, 0회) 개발 DB 에서 활성 관심 회사 corp_code 를 읽어 cache/db-watch.json 에 둔다.
//   ds004   — majorstock.json: A1(프로브)·A2–A6·H·A1 페이지 파라미터·U·관심 회사(최대 6) (9회, 상한 15회).
//   ds002   — hyslrSttus / hyslrChgSttus / stockTotqySttus × A1–A5 × {2025, 2021} + A6·전년 연결 확인 (36회).
//   periods — A1 2026 분기·반기 × 3 엔드포인트 + A1 2015·2014 hyslrSttus (11회).
//   nodata  — 잘못된 reprt_code, 없는 corp_code, 아직 없는 2026 사업보고서 (3회).
//   list    — list.json D001 (A1–A3 × last_reprt_at N/Y) 6회 + G8 거래소 공시(pblntf_ty=I) 최대 2회.
//             G8 대상은 ds002 의 hyslrChgSttus 결과로 정하므로 ds002 가 끝나기 전에는 계획할 수 없다.
//   join    — (--with-db 일 때만, 0회) filing 테이블과 rcept_no 대조, 기간 창 조회.
//   analyze — 호출 없이 캐시만 읽어 summary.json 과 curated-summary.json 을 쓴다.
// 사용법: pnpm spike:ownership [--phase=corp|db|ds004|ds002|periods|nodata|list|join|analyze|all]
//                             [--dry-run] [--budget=N(≤100)] [--with-db]
// 예산: spikes-output/s8-ownership/attempts.jsonl 에 호출 "직전" 한 줄씩 남겨 실행 간 누적으로 센다 (네트워크 오류도 1회).
//       총 100회 고정(사용자 승인 상한), --budget 은 낮추기만 가능. 단계마다 필요한 호출 수(또는 상한)를 먼저 계산해
//       남은 예산을 넘으면 호출 없이 종료한다(단계는 중간에 끊기지 않는다). 자동 재시도는 없다.
//       실제 실행은 SPIKE_MAX_CALLS=100 을 함께 준다 (프로세스별 2차 가드).
// 프로브: 엔드포인트마다 첫 요청이 프로브다. 프로브가 HTTP 404, JSON 이 아닌 본문, status 100/101 이면
//         그 엔드포인트를 쓸 수 없는 것으로 보고 이후 단계의 나머지 요청을 모두 건너뛴다.
// 캐시: spikes-output/s8-ownership/cache/<label>.json. label 은 엔드포인트와 정렬된 파라미터로만 만든다(키 없음).
//       DART 오류 상태(013, 021, 100 등)도 캐시한다. 중단 상태(020/800/010/011/012/901)·HTTP 5xx·status 900 은
//       캐시 대신 transient/ 에 기록하고 즉시 종료한다. 프로브가 아닌 요청이 JSON 이 아닌 본문을 받으면 처음에는
//       transient 로 멈추고, 같은 label 로 두 번째 받으면 text 로 캐시해 분석에서 실패로 표시한다 (예산 낭비 방지).
//       프로브가 아닌 요청의 HTTP 5xx(status 900 제외)도 같은 label·같은 HTTP 상태로 두 번째 받으면 실패로 캐시한다
//       (잘못된 파라미터에 대한 결정적 503 이 매번 실행을 멈추지 않게). 반복 판정은 같은 종류의 이전 기록만 센다:
//       5xx 는 같은 HTTP 상태이면서 DART status 가 없는 기록, 비 JSON 은 HTTP 5xx 가 아닌 비 JSON 기록.
// 날짜: end_de 는 상수 20261215 다 (캐시 이름이 실행일에 따라 바뀌지 않게).
// 보안: 키는 dartGet 의 URL 에만 들어간다. 요청 URL 은 기록하지 않는다. 파일 기록은 writeJson(마스킹)으로만 하고,
//       writeBytes 는 corpCode ZIP 에만 쓴다. 보유자 이름(repror·nm·mxmm_shrholdr_nm·flr_nm)과 자유 서술(rm·report_resn·
//       change_cause), 관심 회사 corp_code, DATABASE_URL 은 curated-summary.json 에 넣지 않는다 (집계·건수만).
//       relate(관계)도 자유 서술이라 이름이 들어갈 수 있으므로, 공백을 정리한 뒤 RELATE_ALLOWED 의 일반 관계어와
//       일치하는 값만 그대로 내보내고 나머지는 모두 '(기타 N)' 한 버킷(N = 서로 다른 값 수, 값 = 행 수)으로 합친다.
//       summary.json 과 원본 캐시는 gitignore 대상인 spikes-output/ 에만 남는다.
// DB: --with-db 일 때만 로컬 docker Postgres(localhost·127.0.0.1:54339, DB dart_api)에 읽기 전용으로 접속한다.
//     finGoldenReadUrl·assertSelectOnly(평가 도구의 가드)를 그대로 쓰고, READ ONLY 트랜잭션 후 ROLLBACK 으로 닫는다.

import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { parseCorpCodeZip } from '../../src/core/master/parse-corp-code';
import { maskString, registerSecret } from '../../src/core/shared/logger';
import { EvalGuardError } from '../eval/eval-lib';
import { assertSelectOnly, finGoldenReadUrl } from '../eval/fin-golden-lib';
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
  tryParseJson,
  writeBytes,
  writeJson,
  type DartResponse,
} from './lib';

const SPIKE = 's8-ownership';
/** 누적 호출 상한 (코드 상수, 사용자 승인 상한. --budget 으로 낮추기만 가능) */
const TOTAL_BUDGET = 100;
/** list.json 조회 끝 날짜 (고정) */
const END_DE = '20261215';
const LIST_BGN_DE = '20150101';
const G8_BGN_DE = '20210101';
const MIB = 1024 * 1024;
const JSON_CAP_BYTES = 10 * MIB;
/** 비 JSON 본문은 이 길이까지만 캐시에 남긴다 */
const TEXT_BODY_CAP = 64 * 1024;
/** curated 요약의 목록 상한 */
const CURATED_LIST_CAP = 30;
/** ds004 에 넣는 관심 회사 상한 */
const WATCHED_CAP = 6;
/** G8 거래소 공시 조회 회사 상한 */
const G8_CAP = 2;
/** G8: 최대주주 변동일 이후 이 일수 안의 거래소 공시를 같은 사건으로 본다 */
const G8_MATCH_DAYS = 7;
/** 발행주식수 추정 비교에서 이 상대 오차를 넘으면 어느 쪽도 아닌 것으로 본다 */
const DENOMINATOR_TOLERANCE = 0.02;

const DIR = path.join(OUTPUT_ROOT, SPIKE);
const CACHE_DIR = path.join(DIR, 'cache');
const TRANSIENT_DIR = path.join(DIR, 'transient');
const ATTEMPTS_FILE = path.join(DIR, 'attempts.jsonl');
/** s7 의 corpCode.zip (읽기만 한다) */
const S7_CORP_ZIP = path.join(OUTPUT_ROOT, 's7-fin', 'cache', 'corpCode.zip');
/** s7 캐시가 없을 때만 s8 이 받아 두는 corpCode.zip */
const OWN_CORP_ZIP = path.join(CACHE_DIR, 'corpCode.zip');
const DB_WATCH_FILE = path.join(CACHE_DIR, 'db-watch.json');
const DB_JOIN_FILE = path.join(CACHE_DIR, 'db-join.json');

/** 운영 분류와 같은 중단 상태 (020 한도, 800 점검, 01x/901 설정 오류) */
const HALT_STATUSES = new Set(['020', '800', '010', '011', '012', '901']);

/**
 * curated 요약에 그대로 내보낼 수 있는 relate(관계) 일반어. 공백을 모두 뺀 형태로 비교한다.
 * 여기 없는 값(회사·사람 이름이 섞일 수 있는 자유 서술)은 '(기타 N)' 으로 합친다
 */
const RELATE_ALLOWED = new Set([
  '-',
  '기타',
  '본인',
  '최대주주',
  '최대주주본인',
  '본인및특별관계자',
  '특수관계인',
  '최대주주의특수관계인',
  '계열회사',
  '계열사',
  '계열회사임원',
  '계열사임원',
  '발행회사임원',
  '임원',
  '등기임원',
  '미등기임원',
  '친인척',
  '친족',
  '배우자',
  '출연재단',
  '비영리법인',
  '자기주식',
  '우리사주조합',
]);
/** 프로브가 이 상태면 엔드포인트·파라미터 가설이 틀린 것으로 본다 */
const PROBE_FAIL_STATUSES = new Set(['100', '101']);

const EP = {
  major: 'majorstock.json',
  hyslr: 'hyslrSttus.json',
  hyslrChg: 'hyslrChgSttus.json',
  stockTot: 'stockTotqySttus.json',
  list: 'list.json',
} as const;
const DS002_EPS = [EP.hyslr, EP.hyslrChg, EP.stockTot] as const;
const DS_EPS = [EP.major, ...DS002_EPS] as const;

const SAMSUNG = '00126380';
const ANNUAL = '11011';
const Q1 = '11013';
const H1 = '11012';
const Q3 = '11014';
/** 존재하지 않는 보고서 코드 (데이터 없음 상태 확인용) */
const INVALID_REPRT = '11010';
/** 존재하지 않는 회사 코드 */
const INVALID_CORP = '00000000';
const INVALID_LABEL = 'invalid-corp';

/** 합계 행으로 보는 이름 */
const TOTAL_NAMES = new Set(['계', '합계', '소계']);

const PHASES = [
  'corp',
  'db',
  'ds004',
  'ds002',
  'periods',
  'nodata',
  'list',
  'join',
  'analyze',
] as const;
type Phase = (typeof PHASES)[number];
const CALL_PHASES = ['ds004', 'ds002', 'periods', 'nodata', 'list'] as const;
type CallPhase = (typeof CALL_PHASES)[number];
type Params = Record<string, string>;

type ReqKind = 'major' | 'majorPaging' | 'ds002' | 'listD001' | 'listI';

/** 계획된 요청 1건 */
interface Req {
  phase: Phase;
  /** 목적 표시 (분석에서 응답을 찾는 데 쓴다) */
  tag: string;
  kind: ReqKind;
  endpoint: string;
  params: Params;
  /** 캐시 파일 이름 (확장자 제외) */
  label: string;
  /** 대상 회사 label (anchor label 또는 watched-NN) */
  target: string;
  year?: string;
  reprt?: string;
  lastReprt?: 'N' | 'Y';
  /** 엔드포인트 프로브 여부 */
  probe: boolean;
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
  /** 같은 label 로 두 번째 비 JSON 을 받아 실패로 캐시한 경우 */
  repeatedNonJson?: boolean;
  /** 같은 label 로 같은 HTTP 5xx 를 두 번째 받아 실패로 캐시한 경우 */
  repeatedHttpError?: boolean;
}

type Row = Record<string, unknown>;

/** 기준 회사·관심 회사 */
interface Target {
  label: string;
  role: string;
  corpCode: string;
  corpName: string;
  resolvedBy: string;
  note?: string;
}

/** 기준 회사 정의 */
interface AnchorSpec {
  label: string;
  role: string;
  fixed?: { corpCode: string; corpName: string };
  candidates?: string[];
  fallback?: { corpCode: string; corpName: string; note: string };
  /** 비상장 표본 첫 회사 */
  fromUnlisted?: boolean;
}

const ANCHOR_SPECS: AnchorSpec[] = [
  {
    label: 'samsung',
    role: 'A1 대형주·프로브',
    fixed: { corpCode: SAMSUNG, corpName: '삼성전자' },
  },
  {
    label: 'lgchem',
    role: 'A2 국민연금 비중·정정 선례',
    fixed: { corpCode: '00356361', corpName: 'LG화학' },
  },
  {
    label: 'shinhan',
    role: 'A3 금융지주·분산 최대주주',
    fixed: { corpCode: '00382199', corpName: '신한지주' },
  },
  {
    label: 'ipo',
    role: 'A4 최근 상장 (2024–2025)',
    candidates: [
      '엘지씨엔에스',
      'LG씨엔에스',
      '시프트업',
      'HD현대마린솔루션',
      '산일전기',
      '더본코리아',
    ],
  },
  {
    label: 'foreign',
    role: 'A5 외국 발행사·USD 보고',
    fixed: { corpCode: '01245062', corpName: '코오롱티슈진' },
  },
  {
    label: 'delisted',
    role: 'A6 상장폐지 (2023 가정)',
    candidates: ['메리츠증권', '메리츠화재해상보험'],
    fallback: {
      corpCode: '00161639',
      corpName: '메리츠종합금융',
      note: '이름 일치 실패로 오래된 상장폐지 회사로 대체',
    },
  },
  {
    label: 'holder',
    role: 'H 보유자 코드 프로브',
    candidates: ['삼성물산', '삼성생명보험'],
  },
  {
    label: 'unlisted',
    role: 'U 비상장 (데이터 없음 예상)',
    fromUnlisted: true,
  },
];

interface Universe {
  source: string;
  totalRecords: number;
  anchors: Target[];
  unresolved: Array<{ label: string; role: string; reason: string }>;
}

interface WatchedInfo {
  /** db-watch.json 을 읽었는가 */
  loaded: boolean;
  activeCount: number;
  overlapWithAnchors: number;
  /** ds004 에 넣을 관심 회사 (최대 6, 기준 회사 제외) */
  targets: Target[];
}

interface Ctx {
  u: Universe | undefined;
  withDb: boolean;
  watched: WatchedInfo;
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

function sortedCounts(map: Record<string, number>, cap?: number): Record<string, number> {
  const entries = Object.entries(map).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return Object.fromEntries(cap === undefined ? entries : entries.slice(0, cap));
}

/** 결정적 캐시 이름: 엔드포인트 + 정렬된 파라미터. 키는 들어가지 않는다 */
function cacheLabel(endpoint: string, params: Params): string {
  const base = endpoint.replace(/\.(json|xml)$/, '');
  const parts = Object.keys(params)
    .sort()
    .map((k) => `${k}-${params[k]!}`);
  return [base, ...parts].join('__').replace(/[^A-Za-z0-9._-]/g, '_');
}

function makeReq(init: Omit<Req, 'label' | 'probe'> & { probe?: boolean; label?: string }): Req {
  return {
    ...init,
    probe: init.probe ?? false,
    label: init.label ?? cacheLabel(init.endpoint, init.params),
  };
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

function bodyObject(
  entry: Pick<Partial<CacheEntry>, 'bodyKind' | 'body'> | undefined,
): Record<string, unknown> | undefined {
  if (!entry || entry.bodyKind !== 'json') return undefined;
  const b = entry.body;
  return b && typeof b === 'object' && !Array.isArray(b)
    ? (b as Record<string, unknown>)
    : undefined;
}

function dartStatus(
  entry: Pick<Partial<CacheEntry>, 'bodyKind' | 'body'> | undefined,
): string | undefined {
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

function hasListKey(entry: CacheEntry | undefined): boolean {
  return Array.isArray(bodyObject(entry)?.list);
}

/** 엔드포인트 짧은 이름 */
const shortEp = (ep: string) => ep.replace(/\.(json|xml)$/, '');

/** 날짜 값을 YYYYMMDD 로 (숫자 8자리가 아니면 undefined) */
function dateKey(v: unknown): string | undefined {
  const d = str(v).replace(/\D/g, '');
  return d.length === 8 ? d : undefined;
}

function dayNumber(yyyymmdd: string): number {
  const y = Number(yyyymmdd.slice(0, 4));
  const m = Number(yyyymmdd.slice(4, 6));
  const d = Number(yyyymmdd.slice(6, 8));
  return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
}

/** 숫자 문자열 → number ('-'·빈 값·형식 오류는 null) */
function parseNum(v: unknown): number | null {
  let s = str(v).trim();
  if (s === '' || s === '-') return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) {
    neg = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/,/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return neg ? -n : n;
}

/** 정수 문자열 → bigint ('-'·빈 값·소수는 null) */
function parseBig(v: unknown): bigint | null {
  const s = str(v).trim().replace(/,/g, '');
  if (!/^-?\d+$/.test(s)) return null;
  return BigInt(s);
}

/** 값의 숫자 모양 분류 (값 자체는 남기지 않는다) */
function numClass(v: unknown): string {
  const s = str(v).trim();
  if (s === '') return 'empty';
  if (s === '-') return 'dash_only';
  const neg = s.startsWith('-') || /^\(.*\)$/.test(s);
  const body = s.replace(/^-/, '').replace(/^\((.*)\)$/, '$1');
  let cls: string;
  if (/^\d+$/.test(body)) cls = 'digits';
  else if (/^\d{1,3}(,\d{3})+$/.test(body)) cls = 'with_commas';
  else if (/^\d+\.\d+$/.test(body)) cls = 'decimal';
  else if (/^\d{1,3}(,\d{3})+\.\d+$/.test(body)) cls = 'with_commas_decimal';
  // hyslrChgSttus.qota_rt 처럼 % 를 붙인 비율 (예: 12.34%)
  else if (/^\d+(\.\d+)?%$/.test(body)) cls = 'percent';
  else return 'other';
  return neg ? 'negative' : cls;
}
const NUMERIC_CLASSES = new Set([
  'digits',
  'with_commas',
  'decimal',
  'with_commas_decimal',
  'percent',
  'negative',
]);

/** 날짜/기간 문자열의 모양 (숫자를 d 로 치환) */
function shapeOf(v: unknown): string {
  return str(v).replace(/\d/g, 'd');
}

/** 필드 존재 여부 (필드 이름과 상관없이 모든 키) */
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

/** 가설 필드 중 응답에 한 번도 없는 필드 */
function missingFields(rows: Row[], names: string[]): string[] {
  return names.filter((n) => !rows.some((r) => n in r));
}

/** D4 정규화(엄격): NFKC(㈜→(주) 포함) + 공백 제거 + 주식회사→(주) */
function d4Strict(s: string): string {
  return s
    .normalize('NFKC')
    .replace(/\s+/g, '')
    .replace(/주식회사/g, '(주)');
}

/** D4 정규화(토큰 제거): 엄격 + (주) 삭제 */
function d4Token(s: string): string {
  return d4Strict(s).replace(/\(주\)/g, '');
}

/** D4 밖의 근접 변형: 토큰 제거 + 소문자 + ·.,-() 제거 */
function nearKey(s: string): string {
  return d4Token(s)
    .toLowerCase()
    .replace(/[·.,\-()]/g, '');
}

function isTotalName(v: unknown): boolean {
  return TOTAL_NAMES.has(str(v).replace(/\s+/g, ''));
}

/** 보고서명 양식: [기재정정] 같은 괄호 머리말과 공백을 지운다 */
function formOf(reportNm: unknown): string {
  return str(reportNm)
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\s+/g, '');
}

function isAmendment(reportNm: unknown): boolean {
  return /\[[^\]]*정정[^\]]*\]/.test(str(reportNm));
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

/** 기록용 파라미터 (키 없음) */
function paramsForLog(params: Params): Params {
  return { ...params };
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
  mkdirSync(TRANSIENT_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  writeJson(SPIKE, `transient/${req.label}-${stamp}.json`, entry);
  fatal(
    `[${req.phase}] ${req.tag}: ${reason}. 이 응답은 캐시하지 않았습니다(transient/ 에 기록). ` +
      '자동 재시도는 없습니다. 원인을 확인한 뒤 같은 명령을 다시 실행하세요.',
  );
}

/** 같은 label 로 이미 조건에 맞는 응답을 transient 에 기록한 적이 있는가 */
function hadTransient(label: string, match: (prev: Partial<CacheEntry>) => boolean): boolean {
  if (!existsSync(TRANSIENT_DIR)) return false;
  const prefix = `${label}-`;
  for (const name of readdirSync(TRANSIENT_DIR)) {
    if (!name.startsWith(prefix)) continue;
    // label 다음은 타임스탬프(YYYY-MM-DDT...)여야 한다 (다른 label 의 접두어 일치 방지)
    if (!/^\d{4}-\d{2}-\d{2}T/.test(name.slice(prefix.length))) continue;
    const prev = readJsonIfExists<Partial<CacheEntry>>(path.join(TRANSIENT_DIR, name));
    if (prev && match(prev)) return true;
  }
  return false;
}

/** 캐시가 있으면 호출하지 않는다. 응답 처리 규칙은 파일 머리말 참고 */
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
  if (status === '900') {
    stopTransient(req, entry, `일시 오류 (HTTP ${res.httpStatus}, status 900)`);
  }
  // HTTP 5xx 는 처음에는 일시 오류로 보고 멈춘다. 프로브가 아닌 요청이 같은 label 로 같은 HTTP 상태를 두 번째 받으면
  // 결정적인 서버 오류로 보고 실패로 캐시한다 (프로브는 엔드포인트 판정에 쓰이므로 항상 멈춘다).
  // 이전 기록도 같은 종류(같은 HTTP 상태, DART status 없음)여야 한다. 중단 상태·status 900 으로 멈춘 기록은 세지 않는다
  if (res.httpStatus >= 500) {
    if (
      !req.probe &&
      hadTransient(
        req.label,
        (prev) => prev.httpStatus === res.httpStatus && dartStatus(prev) === undefined,
      )
    ) {
      entry.repeatedHttpError = true;
      log(
        `[${req.phase}] ${req.tag}: 같은 요청에서 두 번째 HTTP ${res.httpStatus} → 실패로 캐시하고 계속합니다.`,
      );
    } else {
      stopTransient(req, entry, `일시 오류 (HTTP ${res.httpStatus}, status ${status ?? '-'})`);
    }
  }
  // 프로브의 비 JSON 은 엔드포인트가 없다는 증거로 캐시한다. 그 밖의 비 JSON 은 처음에는 일시 오류로 보고 멈추고,
  // 같은 label 로 두 번째 받으면 결정적인 오류 본문(P3-M0 의 HTML-200)으로 보고 text 로 캐시한다.
  // 이전 기록도 같은 종류(비 JSON, HTTP 5xx 아님)여야 한다. 5xx 로 멈춘 HTML 본문 기록은 세지 않는다.
  // 위 5xx 규칙으로 이미 반복 실패로 판정한 응답(HTML 본문의 5xx 반복 포함)은 이 규칙으로 다시 판정하지 않는다
  if (bodyKind === 'text' && !req.probe && !entry.repeatedHttpError) {
    if (
      hadTransient(req.label, (prev) => prev.bodyKind === 'text' && (prev.httpStatus ?? 0) < 500)
    ) {
      entry.repeatedNonJson = true;
      log(
        `[${req.phase}] ${req.tag}: 같은 요청에서 두 번째 비 JSON 응답 → 실패로 캐시하고 계속합니다.`,
      );
    } else {
      stopTransient(req, entry, `JSON 이 아닌 응답 (HTTP ${res.httpStatus}, ${res.contentType})`);
    }
  }

  mkdirSync(CACHE_DIR, { recursive: true });
  writeJson(SPIKE, `cache/${req.label}.json`, entry);
  return { entry, fresh: true };
}

// ---------------------------------------------------------------------------
// 엔드포인트 프로브
// ---------------------------------------------------------------------------

function ds002Params(corpCode: string, year: string, reprt: string): Params {
  return { corp_code: corpCode, bsns_year: year, reprt_code: reprt };
}

/** 엔드포인트별 프로브 요청 (ds004·ds002 의 첫 요청과 같은 label) */
function probeReq(ep: string): Req {
  if (ep === EP.major) {
    return makeReq({
      phase: 'ds004',
      tag: 'major-samsung',
      kind: 'major',
      endpoint: EP.major,
      params: { corp_code: SAMSUNG },
      target: 'samsung',
      probe: true,
    });
  }
  return makeReq({
    phase: 'ds002',
    tag: `${shortEp(ep)}-samsung-2025-${ANNUAL}`,
    kind: 'ds002',
    endpoint: ep,
    params: ds002Params(SAMSUNG, '2025', ANNUAL),
    target: 'samsung',
    year: '2025',
    reprt: ANNUAL,
    probe: true,
  });
}

/** 프로브 응답이 '쓸 수 없는 엔드포인트'를 뜻하는가 */
function probeFailed(entry: CacheEntry): boolean {
  if (entry.httpStatus === 404 || entry.bodyKind !== 'json') return true;
  const s = dartStatus(entry);
  return s !== undefined && PROBE_FAIL_STATUSES.has(s);
}

type EpState = 'usable' | 'unusable' | 'unknown';

function endpointState(ep: string): EpState {
  if (!(DS_EPS as readonly string[]).includes(ep)) return 'usable';
  const entry = loadEntry(probeReq(ep).label);
  if (!entry) return 'unknown';
  return probeFailed(entry) ? 'unusable' : 'usable';
}

// ---------------------------------------------------------------------------
// 회사 목록 (corpCode.xml) 과 기준 회사
// ---------------------------------------------------------------------------

function corpZipPath(): string | undefined {
  if (existsSync(S7_CORP_ZIP)) return S7_CORP_ZIP;
  if (existsSync(OWN_CORP_ZIP)) return OWN_CORP_ZIP;
  return undefined;
}

/** corpCode ZIP 에서 기준 회사를 정한다 (호출 없음, 파일 기록 없음) */
function deriveUniverse(zipFile: string): Universe {
  const parsed = parseCorpCodeZip(new Uint8Array(readFileSync(zipFile)));
  const byCode = new Map(parsed.records.map((r) => [r.corpCode, r]));
  const unlisted = parsed.records
    .filter((r) => r.stockCode === null)
    .sort((a, b) => a.corpCode.localeCompare(b.corpCode));
  const anchors: Target[] = [];
  const unresolved: Universe['unresolved'] = [];

  /** 정확한 이름 일치 + stock_code 있음. 여러 개면 최근 modify_date 우선 (예: 삼성물산 합병 전후 코드) */
  const exact = (name: string) =>
    parsed.records
      .filter((r) => r.corpName === name && r.stockCode !== null)
      .sort(
        (a, b) =>
          str(b.modifyDate).localeCompare(str(a.modifyDate)) ||
          a.corpCode.localeCompare(b.corpCode),
      );

  for (const spec of ANCHOR_SPECS) {
    if (spec.fixed) {
      const rec = byCode.get(spec.fixed.corpCode);
      anchors.push({
        label: spec.label,
        role: spec.role,
        corpCode: spec.fixed.corpCode,
        corpName: spec.fixed.corpName,
        resolvedBy: 'constant',
        ...(rec && rec.corpName !== spec.fixed.corpName
          ? { note: `corpCode.xml 의 회사명이 상수와 다름 (${rec.corpName})` }
          : !rec
            ? { note: 'corpCode.xml 에 없는 코드' }
            : {}),
      });
      continue;
    }
    if (spec.fromUnlisted) {
      const first = unlisted[0];
      if (first) {
        anchors.push({
          label: spec.label,
          role: spec.role,
          corpCode: first.corpCode,
          corpName: first.corpName,
          resolvedBy: 'unlisted-sample[0] (corp_code 정렬 첫 비상장)',
        });
      } else {
        unresolved.push({ label: spec.label, role: spec.role, reason: '비상장 회사 없음' });
      }
      continue;
    }
    let found = false;
    for (const name of spec.candidates ?? []) {
      const hit = exact(name);
      if (hit[0]) {
        anchors.push({
          label: spec.label,
          role: spec.role,
          corpCode: hit[0].corpCode,
          corpName: hit[0].corpName,
          resolvedBy: `exact-name:${name}${hit.length > 1 ? ` (일치 ${hit.length}건 중 최근 modify_date)` : ''}`,
        });
        found = true;
        break;
      }
    }
    if (found) continue;
    if (spec.fallback) {
      anchors.push({
        label: spec.label,
        role: spec.role,
        corpCode: spec.fallback.corpCode,
        corpName: spec.fallback.corpName,
        resolvedBy: 'fallback-constant',
        note: spec.fallback.note,
      });
    } else {
      unresolved.push({
        label: spec.label,
        role: spec.role,
        reason: `후보 이름이 corpCode.xml 에 정확히 일치하지 않음: ${(spec.candidates ?? []).join(', ')}`,
      });
    }
  }
  return {
    source:
      zipFile === S7_CORP_ZIP ? 's7-fin/cache/corpCode.zip' : 's8-ownership/cache/corpCode.zip',
    totalRecords: parsed.records.length,
    anchors,
    unresolved,
  };
}

function loadUniverse(): Universe | undefined {
  const zip = corpZipPath();
  return zip ? deriveUniverse(zip) : undefined;
}

function anchor(u: Universe, label: string): Target | undefined {
  return u.anchors.find((a) => a.label === label);
}

interface DbWatchFile {
  at: string;
  corpCodes: string[];
}

/** db-watch.json 에서 관심 회사를 읽는다 (기준 회사 제외, 최대 6) */
function loadWatched(u: Universe | undefined): WatchedInfo {
  const file = readJsonIfExists<DbWatchFile>(DB_WATCH_FILE);
  if (!file) return { loaded: false, activeCount: 0, overlapWithAnchors: 0, targets: [] };
  const codes = [...new Set(file.corpCodes.map((c) => c.trim()))];
  const anchorCodes = new Set((u?.anchors ?? []).map((a) => a.corpCode));
  const rest = codes.filter((c) => !anchorCodes.has(c));
  return {
    loaded: true,
    activeCount: codes.length,
    overlapWithAnchors: codes.length - rest.length,
    targets: rest.slice(0, WATCHED_CAP).map((c, i) => ({
      label: `watched-${String(i + 1).padStart(2, '0')}`,
      role: 'W 관심 회사',
      corpCode: c,
      corpName: '',
      resolvedBy: 'dev-db workspace_member',
    })),
  };
}

async function runCorp(ctx: Ctx): Promise<Universe> {
  const calls = corpZipPath() ? 0 : 1;
  assertPhaseBudget({ phase: 'corp', reqs: [], calls, upperBound: false, notes: [] });
  if (calls === 1) {
    const req = makeReq({
      phase: 'corp',
      tag: 'corp-code-zip',
      kind: 'major',
      endpoint: 'corpCode.xml',
      params: {},
      target: '-',
      label: 'corpCode',
    });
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
  }
  const u = loadUniverse();
  if (!u) fatal('corpCode.zip 캐시를 읽을 수 없습니다.');
  ctx.u = u;
  ctx.watched = loadWatched(u);
  mkdirSync(CACHE_DIR, { recursive: true });
  writeJson(SPIKE, 'cache/targets.json', {
    source: u.source,
    anchors: u.anchors,
    unresolved: u.unresolved,
  });
  log(
    `[corp] ${u.source}: 전체 ${u.totalRecords}, 기준 회사 ${u.anchors.length}, 미해결 ${u.unresolved.length}`,
  );
  printAnchors(u);
  return u;
}

function printAnchors(u: Universe): void {
  for (const a of u.anchors) {
    log(
      `  ${a.label.padEnd(9)} ${a.corpCode} ${a.corpName} — ${a.role}; ${a.resolvedBy}${a.note ? `; ${a.note}` : ''}`,
    );
  }
  for (const x of u.unresolved) log(`  ${x.label.padEnd(9)} (미해결) — ${x.role}; ${x.reason}`);
}

// ---------------------------------------------------------------------------
// 단계별 계획 (결정적. dry-run·실행·분석이 같은 계획을 쓴다)
// ---------------------------------------------------------------------------

function majorReq(t: Target): Req {
  if (t.corpCode === SAMSUNG) return probeReq(EP.major);
  return makeReq({
    phase: 'ds004',
    tag: `major-${t.label}`,
    kind: 'major',
    endpoint: EP.major,
    params: { corp_code: t.corpCode },
    target: t.label,
  });
}

function ds002Req(
  phase: Phase,
  t: { label: string; corpCode: string },
  ep: string,
  year: string,
  reprt: string,
): Req {
  const isProbe = t.corpCode === SAMSUNG && year === '2025' && reprt === ANNUAL;
  if (isProbe) return { ...probeReq(ep), phase: 'ds002' };
  return makeReq({
    phase,
    tag: `${shortEp(ep)}-${t.label}-${year}-${reprt}`,
    kind: 'ds002',
    endpoint: ep,
    params: ds002Params(t.corpCode, year, reprt),
    target: t.label,
    year,
    reprt,
  });
}

function ds004Reqs(u: Universe, watched: Target[]): Req[] {
  const reqs: Req[] = [];
  const order = ['samsung', 'lgchem', 'shinhan', 'ipo', 'foreign', 'delisted', 'holder'];
  for (const label of order) {
    const t = anchor(u, label);
    if (t) reqs.push(majorReq(t));
  }
  reqs.push(
    makeReq({
      phase: 'ds004',
      tag: 'major-samsung-paging',
      kind: 'majorPaging',
      endpoint: EP.major,
      params: { corp_code: SAMSUNG, page_no: '2', page_count: '10' },
      target: 'samsung',
    }),
  );
  const un = anchor(u, 'unlisted');
  if (un) reqs.push(majorReq(un));
  for (const w of watched) reqs.push(majorReq(w));
  return dedupe(reqs);
}

const A1_TO_A5 = ['samsung', 'lgchem', 'shinhan', 'ipo', 'foreign'];

function ds002PhaseReqs(u: Universe): Req[] {
  const reqs: Req[] = [];
  // 프로브(A1 2025) 3건을 맨 앞에
  for (const ep of DS002_EPS) reqs.push(probeReq(ep));
  for (const ep of DS002_EPS) {
    for (const label of A1_TO_A5) {
      const t = anchor(u, label);
      if (!t) continue;
      for (const year of ['2025', '2021']) reqs.push(ds002Req('ds002', t, ep, year, ANNUAL));
    }
  }
  const a6 = anchor(u, 'delisted');
  if (a6) {
    for (const ep of DS002_EPS) reqs.push(ds002Req('ds002', a6, ep, '2022', ANNUAL));
    reqs.push(ds002Req('ds002', a6, EP.hyslr, '2025', ANNUAL));
  }
  // 전년 기말 ↔ 당기 기초 연결 확인
  for (const label of ['samsung', 'lgchem']) {
    const t = anchor(u, label);
    if (t) reqs.push(ds002Req('ds002', t, EP.hyslr, '2024', ANNUAL));
  }
  return dedupe(reqs);
}

function periodsReqs(u: Universe): Req[] {
  const a1 = anchor(u, 'samsung');
  if (!a1) return [];
  const reqs: Req[] = [];
  for (const reprt of [Q1, H1, Q3]) {
    for (const ep of DS002_EPS) reqs.push(ds002Req('periods', a1, ep, '2026', reprt));
  }
  for (const year of ['2015', '2014']) reqs.push(ds002Req('periods', a1, EP.hyslr, year, ANNUAL));
  return reqs;
}

function nodataReqs(u: Universe): Req[] {
  const a1 = anchor(u, 'samsung');
  if (!a1) return [];
  return [
    ds002Req('nodata', a1, EP.hyslr, '2025', INVALID_REPRT),
    ds002Req('nodata', { label: INVALID_LABEL, corpCode: INVALID_CORP }, EP.hyslr, '2025', ANNUAL),
    ds002Req('nodata', a1, EP.stockTot, '2026', ANNUAL),
  ];
}

function listD001Req(t: Target, lastReprt: 'N' | 'Y'): Req {
  return makeReq({
    phase: 'list',
    tag: `listD001-${t.label}-${lastReprt}`,
    kind: 'listD001',
    endpoint: EP.list,
    params: {
      corp_code: t.corpCode,
      bgn_de: LIST_BGN_DE,
      end_de: END_DE,
      pblntf_detail_ty: 'D001',
      last_reprt_at: lastReprt,
      page_count: '100',
      page_no: '1',
    },
    target: t.label,
    lastReprt,
  });
}

function listIReq(t: Target): Req {
  // pblntf_ty 와 pblntf_detail_ty 를 함께 보내면 detail 이 무시되므로 하나만 보낸다
  return makeReq({
    phase: 'list',
    tag: `listI-${t.label}`,
    kind: 'listI',
    endpoint: EP.list,
    params: {
      corp_code: t.corpCode,
      bgn_de: G8_BGN_DE,
      end_de: END_DE,
      pblntf_ty: 'I',
      page_count: '100',
    },
    target: t.label,
  });
}

/** hyslrChgSttus 행의 변동일 (YYYYMMDD) */
function changeOnDates(rows: Row[]): string[] {
  return rows.map((r) => dateKey(r.change_on)).filter((d): d is string => d !== undefined);
}

/** G8 대상: hyslrChgSttus 의 2021 이후 변동일이 가장 많은 기준 회사 최대 2곳 (동률이면 corp_code 순) */
function g8Picks(u: Universe): { ready: boolean; picks: Target[]; note?: string } {
  const st = endpointState(EP.hyslrChg);
  if (st === 'unusable')
    return { ready: true, picks: [], note: 'hyslrChgSttus 사용 불가로 G8 건너뜀' };
  const chgReqs = ds002PhaseReqs(u).filter((r) => r.endpoint === EP.hyslrChg);
  if (!chgReqs.every(isCached)) return { ready: false, picks: [] };
  const counts = new Map<string, Set<string>>();
  for (const r of chgReqs) {
    const set = counts.get(r.target) ?? new Set<string>();
    for (const d of changeOnDates(rowsOf(loadEntry(r.label)))) if (d >= '20210101') set.add(d);
    counts.set(r.target, set);
  }
  const ranked = u.anchors
    .filter((a) => (counts.get(a.label)?.size ?? 0) > 0)
    .sort(
      (a, b) =>
        (counts.get(b.label)?.size ?? 0) - (counts.get(a.label)?.size ?? 0) ||
        a.corpCode.localeCompare(b.corpCode),
    );
  const picks = ranked.slice(0, G8_CAP);
  return {
    ready: true,
    picks,
    ...(picks.length === 0
      ? { note: '2021 이후 최대주주 변동이 있는 기준 회사가 없어 G8 건너뜀' }
      : {}),
  };
}

function listReqs(u: Universe, picks: Target[]): Req[] {
  const reqs: Req[] = [];
  for (const label of ['samsung', 'lgchem', 'shinhan']) {
    const t = anchor(u, label);
    if (!t) continue;
    reqs.push(listD001Req(t, 'N'), listD001Req(t, 'Y'));
  }
  for (const t of picks) reqs.push(listIReq(t));
  return reqs;
}

function dedupe(reqs: Req[]): Req[] {
  const seen = new Set<string>();
  return reqs.filter((r) => (seen.has(r.label) ? false : (seen.add(r.label), true)));
}

/** 쓸 수 없는 엔드포인트의 요청을 뺀다. 프로브가 아직 없으면 상한으로 표시한다 */
function applyEndpointGate(reqs: Req[], notes: string[]): { reqs: Req[]; unknown: boolean } {
  const kept: Req[] = [];
  let unknown = false;
  const skipped: Record<string, number> = {};
  for (const r of reqs) {
    const st = endpointState(r.endpoint);
    if (!r.probe && st === 'unusable') {
      inc(skipped, shortEp(r.endpoint));
      continue;
    }
    if (!r.probe && st === 'unknown') unknown = true;
    kept.push(r);
  }
  for (const [ep, n] of Object.entries(skipped)) {
    notes.push(`${ep} 프로브 실패로 ${n}건 건너뜀`);
  }
  return { reqs: kept, unknown };
}

/** corp 캐시가 없을 때 dry-run 추정치 */
const ESTIMATES: Record<CallPhase, number> = {
  ds004: 9,
  ds002: 36,
  periods: 11,
  nodata: 3,
  list: 8,
};

function planPhase(phase: Phase, ctx: Ctx): PhasePlan {
  const notes: string[] = [];
  const done = (reqs: Req[], upperBound = false, extra = 0): PhasePlan => ({
    phase,
    reqs,
    calls: reqs.filter((r) => !isCached(r)).length + extra,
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
      return { phase, reqs: [], calls: corpZipPath() ? 0 : 1, upperBound: false, notes };
    case 'db':
    case 'join':
      if (!ctx.withDb) notes.push('--with-db 없음: 건너뜀');
      return done([]);
    case 'analyze':
      return done([]);
    default:
      break;
  }

  const u = ctx.u;
  if (!u) {
    const est = ESTIMATES[phase as CallPhase] + (phase === 'ds004' && ctx.withDb ? WATCHED_CAP : 0);
    return blocked('corp 단계가 먼저 필요합니다 (corpCode.zip 캐시 없음)', est);
  }

  switch (phase) {
    case 'ds004': {
      let extra = 0;
      if (ctx.withDb && !ctx.watched.loaded) {
        extra = WATCHED_CAP;
        notes.push(`관심 회사는 db 단계 뒤에 정해짐: 상한 ${WATCHED_CAP}회 포함`);
      }
      if (!ctx.withDb) notes.push('--with-db 없음: 관심 회사 제외');
      const gated = applyEndpointGate(ds004Reqs(u, ctx.watched.targets), notes);
      return done(gated.reqs, gated.unknown || extra > 0, extra);
    }
    case 'ds002': {
      const gated = applyEndpointGate(ds002PhaseReqs(u), notes);
      return done(gated.reqs, gated.unknown);
    }
    case 'periods': {
      const gated = applyEndpointGate(periodsReqs(u), notes);
      return done(gated.reqs, gated.unknown);
    }
    case 'nodata': {
      const gated = applyEndpointGate(nodataReqs(u), notes);
      return done(gated.reqs, gated.unknown);
    }
    case 'list': {
      const g8 = g8Picks(u);
      if (!g8.ready) {
        return blocked(
          'ds002 의 hyslrChgSttus 응답이 모두 있어야 G8 대상을 정할 수 있습니다',
          6 + G8_CAP,
        );
      }
      if (g8.note) notes.push(g8.note);
      return done(listReqs(u, g8.picks));
    }
    default:
      return done([]);
  }
}

// ---------------------------------------------------------------------------
// 단계 실행
// ---------------------------------------------------------------------------

async function runPhase(phase: CallPhase, ctx: Ctx): Promise<void> {
  if (phase === 'ds004' && ctx.withDb && !ctx.watched.loaded) {
    fatal(
      '[ds004] --with-db 는 db 단계(cache/db-watch.json)가 먼저 필요합니다: --phase=db --with-db',
    );
  }
  const plan = planPhase(phase, ctx);
  if (plan.blocked) fatal(`[${phase}] ${plan.blocked}`);
  assertPhaseBudget(plan);
  for (const n of plan.notes) log(`[${phase}] 참고: ${n}`);
  log(
    `[${phase}] 요청 ${plan.reqs.length}건, 새 호출 ${plan.calls}${plan.upperBound ? '(상한)' : ''}, ` +
      `누적 사용 ${state.spent}/${state.budget}`,
  );

  let freshCount = 0;
  for (const req of plan.reqs) {
    // 같은 단계 안에서 프로브가 막 실패했을 수도 있으므로 요청마다 다시 확인한다
    if (!req.probe && endpointState(req.endpoint) === 'unusable') {
      log(`[${phase}] ${req.tag}: ${shortEp(req.endpoint)} 프로브 실패로 건너뜀`);
      continue;
    }
    const { entry, fresh } = await fetchCached(req);
    if (fresh) freshCount++;
    const status = dartStatus(entry);
    if (fresh) {
      log(
        `[${phase}] ${req.tag}: HTTP ${entry.httpStatus}, status ${status ?? '-'}, rows ${rowsOf(entry).length}, ` +
          `${entry.bytes}B, ${entry.durationMs}ms${entry.bodyKind === 'text' ? ' (비 JSON)' : ''}`,
      );
    }
    if (req.probe && probeFailed(entry)) {
      log(
        `[${phase}] 프로브 실패: ${shortEp(req.endpoint)} (HTTP ${entry.httpStatus}, status ${status ?? '-'}, ${entry.bodyKind}). ` +
          '이 엔드포인트의 나머지 요청은 모든 단계에서 건너뜁니다. 이름·파라미터 가설을 확인하고, 필요하면 ' +
          '커밋된 extra 단계로 대안 이름 1회를 시험하세요 (예산 여유 안에서).',
      );
    }
  }
  log(`[${phase}] 완료 — 새 호출 ${freshCount}회, 누적 ${state.spent}/${state.budget}`);
}

// ---------------------------------------------------------------------------
// 개발 DB (읽기 전용, --with-db 일 때만)
// ---------------------------------------------------------------------------

interface ReadOnlyDb {
  query<T>(text: string, params?: unknown[]): Promise<T[]>;
  close(): Promise<void>;
}

/**
 * dart_api 에 읽기 전용으로 접속한다 (scripts/eval/fin-golden.ts 의 openReadOnlyDevDb 와 같은 방식):
 * 세션 기본값 default_transaction_read_only=on + BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY.
 * 접속 직후 DB 이름과 읽기 전용 여부를 다시 확인한다. 모든 문장은 assertSelectOnly 를 거친다.
 * close() 는 ROLLBACK 후 연결을 닫는다
 */
async function openReadOnlyDevDb(): Promise<ReadOnlyDb> {
  const raw = process.env.DATABASE_URL;
  if (raw) registerSecret(raw.trim());
  let url: string;
  try {
    url = finGoldenReadUrl(raw);
  } catch (err) {
    fatal(err instanceof Error ? err.message : String(err));
  }
  const u = new URL(url);
  if (u.password) registerSecret(decodeURIComponent(u.password));
  const client = new pg.Client({
    connectionString: url,
    application_name: 'dart-api-spike-ownership',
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
    log(`[db] 읽기 전용 확인: transaction_read_only=${check.ro}`);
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

const Q_WATCH =
  'SELECT corp_code FROM workspace_member WHERE effective_to IS NULL ORDER BY effective_from, id';
const Q_RCEPT_IN_FILING = 'SELECT rcept_no FROM filing WHERE rcept_no = ANY($1::bpchar[])';
const Q_LARGE_HOLDING =
  'SELECT rcept_no, corp_code, rcept_dt::text AS rcept_dt FROM filing WHERE corp_code = ANY($1::bpchar[]) AND category = $2';
const Q_WINDOWS =
  'SELECT corp_code, min(rcept_dt)::text AS lo, max(rcept_dt)::text AS hi FROM filing WHERE corp_code = ANY($1::bpchar[]) GROUP BY corp_code';

async function runDb(ctx: Ctx): Promise<void> {
  if (!ctx.withDb) {
    log('[db] --with-db 없음: 건너뜀 (DB 접근 0회)');
    return;
  }
  const db = await openReadOnlyDevDb();
  let rows: Array<{ corp_code: string }>;
  try {
    rows = await db.query<{ corp_code: string }>(Q_WATCH);
  } finally {
    await db.close();
  }
  const corpCodes = [...new Set(rows.map((r) => str(r.corp_code).trim()))];
  mkdirSync(CACHE_DIR, { recursive: true });
  writeJson(SPIKE, 'cache/db-watch.json', { at: new Date().toISOString(), corpCodes });
  ctx.watched = loadWatched(ctx.u ?? loadUniverse());
  // 관심 회사 코드는 출력하지 않는다 (건수만)
  log(
    `[db] 활성 관심 회사 ${corpCodes.length}곳, 기준 회사와 겹침 ${ctx.watched.overlapWithAnchors}, ` +
      `ds004 포함 ${ctx.watched.targets.length}곳`,
  );
}

interface DbJoinFile {
  at: string;
  majorstockRcept: { requested: number; found: string[] };
  ds002Rcept: { requested: number; found: string[] };
  largeHolding: Array<{ rcept_no: string; corp_code: string; rcept_dt: string }>;
  windows: Array<{ corp_code: string; lo: string; hi: string }>;
}

/** 캐시에 있는 모든 단계의 응답 (계획 순서) */
function loadAll(ctx: Ctx): Record<CallPhase, Loaded[]> {
  const out = {} as Record<CallPhase, Loaded[]>;
  for (const p of CALL_PHASES) {
    const plan = planPhase(p, ctx);
    out[p] = loadPlan(plan);
  }
  return out;
}

async function runJoin(ctx: Ctx): Promise<void> {
  if (!ctx.withDb) {
    log('[join] --with-db 없음: 건너뜀 (DB 접근 0회)');
    return;
  }
  const u = ctx.u;
  if (!u) fatal('[join] corp 단계가 먼저 필요합니다.');
  const loaded = loadAll(ctx);
  const rceptOf = (ls: Loaded[]) =>
    [
      ...new Set(
        ls
          .flatMap((l) => rowsOf(l.entry).map((r) => str(r.rcept_no).trim()))
          .filter((x) => /^\d{14}$/.test(x)),
      ),
    ].sort();
  const majorRcept = rceptOf(loaded.ds004.filter((l) => l.req.kind === 'major'));
  const ds002Rcept = rceptOf([...loaded.ds002, ...loaded.periods]);
  const corpCodes = [
    ...new Set([
      ...u.anchors.map((a) => a.corpCode),
      ...ctx.watched.targets.map((w) => w.corpCode),
    ]),
  ].sort();

  const db = await openReadOnlyDevDb();
  let file: DbJoinFile;
  try {
    const m = await db.query<{ rcept_no: string }>(Q_RCEPT_IN_FILING, [majorRcept]);
    const d = await db.query<{ rcept_no: string }>(Q_RCEPT_IN_FILING, [ds002Rcept]);
    const lh = await db.query<{ rcept_no: string; corp_code: string; rcept_dt: string }>(
      Q_LARGE_HOLDING,
      [corpCodes, 'large_holding'],
    );
    const w = await db.query<{ corp_code: string; lo: string; hi: string }>(Q_WINDOWS, [corpCodes]);
    file = {
      at: new Date().toISOString(),
      majorstockRcept: {
        requested: majorRcept.length,
        found: m.map((r) => str(r.rcept_no).trim()),
      },
      ds002Rcept: { requested: ds002Rcept.length, found: d.map((r) => str(r.rcept_no).trim()) },
      largeHolding: lh.map((r) => ({
        rcept_no: str(r.rcept_no).trim(),
        corp_code: str(r.corp_code).trim(),
        rcept_dt: str(r.rcept_dt),
      })),
      windows: w.map((r) => ({ corp_code: str(r.corp_code).trim(), lo: str(r.lo), hi: str(r.hi) })),
    };
  } finally {
    await db.close();
  }
  mkdirSync(CACHE_DIR, { recursive: true });
  writeJson(SPIKE, 'cache/db-join.json', file);
  log(
    `[join] majorstock rcept_no ${file.majorstockRcept.found.length}/${file.majorstockRcept.requested} 가 filing 에 있음, ` +
      `DS002 ${file.ds002Rcept.found.length}/${file.ds002Rcept.requested}, large_holding ${file.largeHolding.length}건`,
  );
}

// ---------------------------------------------------------------------------
// dry-run (네트워크 호출·DB 접근·파일 기록 없음)
// ---------------------------------------------------------------------------

function dryRun(phases: Phase[], ctx: Ctx): void {
  log(
    `[dry-run] 누적 사용 ${state.spent}, 예산 ${state.budget}, 남음 ${state.budget - state.spent}`,
  );
  const u = ctx.u;
  if (u) {
    log(`[dry-run] corp 캐시: ${u.source} (전체 ${u.totalRecords}). 기준 회사:`);
    printAnchors(u);
  } else {
    log('[dry-run] corpCode.zip 캐시 없음: corp 단계에 1회 필요. 기준 회사는 아직 정할 수 없음');
  }
  if (ctx.withDb) {
    log(
      ctx.watched.loaded
        ? `[dry-run] 관심 회사: 활성 ${ctx.watched.activeCount}, 기준 회사와 겹침 ${ctx.watched.overlapWithAnchors}, ds004 포함 ${ctx.watched.targets.length}`
        : `[dry-run] 관심 회사: db 단계 전 (상한 ${WATCHED_CAP}곳으로 계산)`,
    );
  }
  log(
    '[dry-run] 프로브 상태: ' +
      DS_EPS.map((ep) => `${shortEp(ep)}=${endpointState(ep)}`).join(', '),
  );
  let total = 0;
  let anyUpper = false;
  for (const phase of phases) {
    const plan = planPhase(phase, ctx);
    total += plan.calls;
    if (plan.upperBound) anyUpper = true;
    const extra = [plan.blocked ? `추정(${plan.blocked})` : '', ...plan.notes].filter(Boolean);
    log(
      `  ${phase.padEnd(8)} 요청 ${String(plan.reqs.length).padStart(3)}  새 호출 ${String(plan.calls).padStart(3)}` +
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

function endpointStats(ep: string, ls: Loaded[]) {
  const probeEntry = (DS_EPS as readonly string[]).includes(ep)
    ? loadEntry(probeReq(ep).label)
    : undefined;
  const rows = ls.flatMap((l) => rowsOf(l.entry));
  const statusDistribution: Record<string, number> = {};
  const topLevelKeys: Record<string, number> = {};
  const params = new Set<string>();
  let okWithoutList = 0;
  for (const { entry } of ls) {
    for (const k of Object.keys(entry.params)) params.add(k);
    const obj = bodyObject(entry);
    if (obj) for (const k of Object.keys(obj)) inc(topLevelKeys, k);
    const s =
      dartStatus(entry) ??
      (entry.httpStatus !== 200
        ? `(HTTP ${entry.httpStatus})`
        : entry.bodyKind === 'json'
          ? '(no status)'
          : '(non-json)');
    inc(statusDistribution, s);
    if (s === '000' && !hasListKey(entry)) okWithoutList++;
  }
  const numericFormats: Record<string, Record<string, number>> = {};
  const perField: Record<string, Record<string, number>> = {};
  for (const r of rows) {
    for (const [k, v] of Object.entries(r)) inc((perField[k] ??= {}), numClass(v));
  }
  for (const [k, counts] of Object.entries(perField).sort((a, b) => a[0].localeCompare(b[0]))) {
    if (Object.keys(counts).some((c) => NUMERIC_CLASSES.has(c))) numericFormats[k] = counts;
  }
  const bytes = ls.map((l) => l.entry.bytes);
  const ms = ls.map((l) => l.entry.durationMs);
  const maxBytes = bytes.length ? Math.max(...bytes) : 0;
  const st = endpointState(ep);
  return {
    probe: probeEntry
      ? {
          httpStatus: probeEntry.httpStatus,
          status: dartStatus(probeEntry) ?? null,
          message: dartMessage(probeEntry) ?? null,
          bodyKind: probeEntry.bodyKind,
        }
      : null,
    usable: st === 'unknown' ? null : st === 'usable',
    params: [...params].sort(),
    responses: ls.length,
    statusDistribution: sortedCounts(statusDistribution),
    topLevelKeys: sortedCounts(topLevelKeys),
    okWithoutList,
    fieldSet: fieldPresence(rows),
    numericFormats,
    size: {
      p50: percentile(bytes, 50),
      p95: percentile(bytes, 95),
      max: maxBytes,
      maxRatioTo10MiB: round(maxBytes / JSON_CAP_BYTES, 4),
      over10MiB: bytes.filter((b) => b > JSON_CAP_BYTES).length,
    },
    latency: {
      p50: percentile(ms, 50),
      p95: percentile(ms, 95),
      max: ms.length ? Math.max(...ms) : 0,
    },
  };
}

function rceptSet(rows: Row[]): Set<string> {
  return new Set(rows.map((r) => str(r.rcept_no).trim()).filter((x) => x !== ''));
}

/** 보고자별 최신 majorstock 행 (D4 토큰 제거 키) */
function latestByRepror(rows: Row[]): Map<string, Row> {
  const out = new Map<string, Row>();
  for (const r of rows) {
    const k = d4Token(str(r.repror));
    if (k === '') continue;
    const prev = out.get(k);
    const key = (x: Row) => `${dateKey(x.rcept_dt) ?? ''}${str(x.rcept_no)}`;
    if (!prev || key(r) > key(prev)) out.set(k, r);
  }
  return out;
}

/** 이름 변형 집계 (값은 남기지 않는다) */
function nameVariantStats(names: string[]) {
  const raw = new Set(names.filter((n) => n.trim() !== ''));
  const strict = new Set([...raw].map(d4Strict));
  const groups = new Map<string, Set<string>>();
  for (const n of raw) {
    const k = d4Token(n);
    const g = groups.get(k) ?? new Set<string>();
    g.add(n);
    groups.set(k, g);
  }
  const classes = { whitespace: 0, width: 0, corpSuffix: 0 };
  for (const g of groups.values()) {
    if (g.size < 2) continue;
    const m = [...g];
    if (new Set(m.map((x) => x.replace(/\s+/g, ''))).size === 1) classes.whitespace++;
    else if (new Set(m.map((x) => x.normalize('NFKC').replace(/\s+/g, ''))).size === 1)
      classes.width++;
    else classes.corpSuffix++;
  }
  const near = new Set([...groups.keys()].map(nearKey));
  return {
    rawDistinct: raw.size,
    d4StrictDistinct: strict.size,
    d4TokenRemovedDistinct: groups.size,
    mergedByD4: raw.size - groups.size,
    classes,
    nearVariantsOutsideD4: groups.size - near.size,
  };
}

function analyze(ctx: Ctx): void {
  const u = ctx.u;
  if (!u) fatal('[analyze] corp 단계가 먼저 필요합니다 (corpCode.zip 캐시 없음).');
  const loaded = loadAll(ctx);
  const all = CALL_PHASES.flatMap((p) => loaded[p]);
  const targetByLabel = new Map<string, Target>(
    [...u.anchors, ...ctx.watched.targets].map((t) => [t.label, t]),
  );
  const missing: Record<string, string[]> = {};

  // --- 엔드포인트별 공통 집계 (G9, 숫자 형식, 10 MiB) ---
  const endpoints: Record<string, unknown> = {};
  for (const ep of [...DS_EPS, EP.list]) {
    endpoints[shortEp(ep)] = endpointStats(
      ep,
      all.filter((l) => l.entry.endpoint === ep),
    );
  }

  // --- DS004 ---
  const majors = loaded.ds004.filter((l) => l.req.kind === 'major');
  const majorOf = (label: string) => majors.find((l) => l.req.target === label);
  const allMajorRows = majors.flatMap((l) => rowsOf(l.entry));
  missing.majorstock = missingFields(allMajorRows, [
    'rcept_no',
    'rcept_dt',
    'corp_code',
    'repror',
    'report_tp',
    'stkqy',
    'stkrt',
    'report_resn',
  ]);

  const perCompany = majors.map((l) => {
    const rows = rowsOf(l.entry);
    const dates = rows
      .map((r) => dateKey(r.rcept_dt))
      .filter((d): d is string => !!d)
      .sort();
    const perRcept: Record<string, number> = {};
    for (const r of rows) inc(perRcept, str(r.rcept_no));
    const perRepror: Record<string, number> = {};
    for (const r of rows) inc(perRepror, d4Token(str(r.repror)));
    const requested = l.entry.params.corp_code ?? '';
    return {
      label: l.req.target,
      status: dartStatus(l.entry) ?? (l.entry.bodyKind === 'json' ? null : '(non-json)'),
      rows: rows.length,
      bytes: l.entry.bytes,
      earliestRceptDt: dates[0] ?? null,
      latestRceptDt: dates.at(-1) ?? null,
      distinctRceptNo: Object.keys(perRcept).length,
      maxRowsPerRceptNo: Math.max(0, ...Object.values(perRcept)),
      rowsCorpCodeMismatch: rows.filter(
        (r) => str(r.corp_code).trim() !== '' && str(r.corp_code).trim() !== requested,
      ).length,
      reportsByTopHolderCount: Math.max(0, ...Object.values(perRepror)),
    };
  });
  const historyDepth = perCompany
    .filter((p) => p.earliestRceptDt && p.latestRceptDt)
    .map((p) => ({
      label: p.label,
      years: round((dayNumber(p.latestRceptDt!) - dayNumber(p.earliestRceptDt!)) / 365.25, 1),
      earliestYear: p.earliestRceptDt!.slice(0, 4),
    }));
  const possibleTruncation = perCompany
    .filter((p) => p.rows > 0 && p.rows % 100 === 0)
    .map((p) => ({ label: p.label, rows: p.rows }));

  const pagingL = loaded.ds004.find((l) => l.req.kind === 'majorPaging');
  const baseL = majorOf('samsung');
  const paging =
    pagingL && baseL
      ? {
          paramsIgnored:
            sha8(JSON.stringify(rowsOf(baseL.entry))) ===
            sha8(JSON.stringify(rowsOf(pagingL.entry))),
          rowsBase: rowsOf(baseL.entry).length,
          rowsWithParams: rowsOf(pagingL.entry).length,
          statusWithParams: dartStatus(pagingL.entry) ?? null,
          extraTopLevelKeys: Object.keys(bodyObject(pagingL.entry) ?? {}).filter(
            (k) => !['status', 'message', 'list'].includes(k),
          ),
        }
      : { note: 'A1 기본 또는 페이지 파라미터 응답 없음' };

  const reportTp: Record<string, number> = {};
  for (const r of allMajorRows) inc(reportTp, str(r.report_tp).trim() || '(empty)');

  const listD001 = loaded.list.filter((l) => l.req.kind === 'listD001');
  const listOf = (label: string, flag: 'N' | 'Y') =>
    listD001.find((l) => l.req.target === label && l.req.lastReprt === flag);
  const reportNmForms: Record<string, number> = {};
  for (const l of listD001.filter((x) => x.req.lastReprt === 'N'))
    for (const r of rowsOf(l.entry)) inc(reportNmForms, formOf(r.report_nm) || '(empty)');

  const correctionPer: Array<Record<string, unknown>> = [];
  const corrTotal = {
    d001Rows: 0,
    amendmentsInList: 0,
    amendmentsInMajorstock: 0,
    supersededOriginals: 0,
    supersededInMajorstock: 0,
  };
  const thirdPartyPer: Array<Record<string, unknown>> = [];
  const tpTotal = {
    majorstockInWindow: 0,
    majorstockInListD001: 0,
    majorstockInWindowNotInList: 0,
    listD001NotInMajorstock: 0,
    filerDiffersFromIssuer: 0,
    listRows: 0,
  };
  for (const label of ['samsung', 'lgchem', 'shinhan']) {
    const nL = listOf(label, 'N');
    const yL = listOf(label, 'Y');
    const mL = majorOf(label);
    if (!nL || !yL || !mL) {
      correctionPer.push({ label, note: 'list N/Y 또는 majorstock 응답 없음' });
      continue;
    }
    const nRows = rowsOf(nL.entry);
    const nSet = rceptSet(nRows);
    const ySet = rceptSet(rowsOf(yL.entry));
    const mRows = rowsOf(mL.entry);
    const mSet = rceptSet(mRows);
    const amend = rceptSet(nRows.filter((r) => isAmendment(r.report_nm)));
    const superseded = [...nSet].filter((x) => !ySet.has(x));
    const c = {
      d001Rows: nRows.length,
      amendmentsInList: amend.size,
      amendmentsInMajorstock: [...amend].filter((x) => mSet.has(x)).length,
      supersededOriginals: superseded.length,
      supersededInMajorstock: superseded.filter((x) => mSet.has(x)).length,
    };
    for (const k of Object.keys(corrTotal) as Array<keyof typeof corrTotal>) corrTotal[k] += c[k];
    const totalCount = parseNum(bodyObject(nL.entry)?.total_count);
    correctionPer.push({
      label,
      ...c,
      listTotalCount: totalCount,
      page1Only: (totalCount ?? 0) > nRows.length,
    });

    // 제3자 보고: page 1 의 날짜 창 안에서만 비교한다
    const nDates = nRows
      .map((r) => dateKey(r.rcept_dt))
      .filter((d): d is string => !!d)
      .sort();
    const from = nDates[0];
    const to = nDates.at(-1);
    const inWindow = mRows.filter((r) => {
      const d = dateKey(r.rcept_dt);
      return d !== undefined && from !== undefined && to !== undefined && d >= from && d <= to;
    });
    const issuer = d4Token(targetByLabel.get(label)?.corpName ?? '');
    const tp = {
      majorstockInWindow: inWindow.length,
      majorstockInListD001: inWindow.filter((r) => nSet.has(str(r.rcept_no).trim())).length,
      majorstockInWindowNotInList: inWindow.filter((r) => !nSet.has(str(r.rcept_no).trim())).length,
      listD001NotInMajorstock: [...nSet].filter((x) => !mSet.has(x)).length,
      filerDiffersFromIssuer: nRows.filter(
        (r) => d4Token(str(r.flr_nm)) !== d4Token(str(r.corp_name) || issuer),
      ).length,
      listRows: nRows.length,
    };
    for (const k of Object.keys(tpTotal) as Array<keyof typeof tpTotal>) tpTotal[k] += tp[k];
    thirdPartyPer.push({ label, window: { from: from ?? null, to: to ?? null }, ...tp });
  }
  const rule =
    corrTotal.amendmentsInMajorstock > 0 && corrTotal.supersededInMajorstock > 0
      ? 'both'
      : corrTotal.amendmentsInMajorstock > 0 &&
          corrTotal.supersededOriginals > 0 &&
          corrTotal.supersededInMajorstock === 0
        ? 'latest-only'
        : 'undetermined';

  const coHolderFields: Record<string, number> = {};
  for (const r of allMajorRows)
    for (const [k, v] of Object.entries(r)) if (str(v).includes('공동')) inc(coHolderFields, k);

  const holderL = majorOf('holder');
  const holderT = targetByLabel.get('holder');
  const holderProbe =
    holderL && holderT
      ? {
          status: dartStatus(holderL.entry) ?? null,
          rows: rowsOf(holderL.entry).length,
          rowsCorpCodeMismatch: rowsOf(holderL.entry).filter(
            (r) => str(r.corp_code).trim() !== '' && str(r.corp_code).trim() !== holderT.corpCode,
          ).length,
          rceptOverlapWithA1: [...rceptSet(rowsOf(holderL.entry))].filter((x) =>
            rceptSet(rowsOf(baseL?.entry)).has(x),
          ).length,
        }
      : { note: 'H 미해결 또는 응답 없음' };

  const reasons = allMajorRows.map((r) => str(r.report_resn)).filter((x) => x.trim() !== '');
  const reasonText = {
    distinct: new Set(reasons).size,
    maxLen: Math.max(0, ...reasons.map((x) => x.length)),
    ...(missing.majorstock.includes('report_resn') ? { fieldMissing: ['report_resn'] } : {}),
  };

  // --- DS002 ---
  const ds002All = [...loaded.ds002, ...loaded.periods, ...loaded.nodata];
  const byEp = (ep: string) => ds002All.filter((l) => l.entry.endpoint === ep);
  const find = (ep: string, label: string, year: string, reprt = ANNUAL) =>
    ds002All.find(
      (l) =>
        l.entry.endpoint === ep &&
        l.req.target === label &&
        l.req.year === year &&
        l.req.reprt === reprt,
    );

  const hyslrLs = byEp(EP.hyslr);
  const hyslrRows = hyslrLs.flatMap((l) => rowsOf(l.entry));
  missing.hyslrSttus = missingFields(hyslrRows, [
    'nm',
    'relate',
    'stock_knd',
    'bsis_posesn_stock_co',
    'bsis_posesn_stock_qota_rt',
    'trmend_posesn_stock_co',
    'trmend_posesn_stock_qota_rt',
    'rm',
    'stlm_dt',
  ]);
  // 허용 목록의 일반 관계어만 그대로 내보낸다 (공개 문서로 복사되므로 이름이 섞일 수 있는 값은 버킷으로 합친다)
  const relateDistribution: Record<string, number> = {};
  const relateOtherLabels = new Set<string>();
  let relateOther = 0;
  for (const r of hyslrRows) {
    if (isTotalName(r.nm)) continue;
    const label = str(r.relate).replace(/\s+/g, ' ').trim() || '(empty)';
    if (label === '(empty)' || RELATE_ALLOWED.has(label.replace(/ /g, ''))) {
      inc(relateDistribution, label);
    } else {
      relateOtherLabels.add(label);
      relateOther++;
    }
  }
  if (relateOther > 0) relateDistribution[`(기타 ${relateOtherLabels.size})`] = relateOther;
  const stockKnd: Record<string, number> = {};
  for (const r of hyslrRows) inc(stockKnd, str(r.stock_knd).trim() || '(empty)');
  const totalRowLabels: Record<string, number> = {};
  for (const r of hyslrRows)
    if (isTotalName(r.nm)) inc(totalRowLabels, str(r.nm).replace(/\s+/g, ''));
  const sumCheck = { groups: 0, exact: 0, mismatch: 0, noTotalRow: 0, unparsable: 0 };
  for (const l of hyslrLs) {
    const rows = rowsOf(l.entry);
    if (rows.length === 0) continue;
    const groups = new Map<string, { sum: bigint; total: bigint | null; bad: boolean }>();
    for (const r of rows) {
      const k = str(r.stock_knd).trim();
      const g = groups.get(k) ?? { sum: 0n, total: null, bad: false };
      const v = parseBig(r.trmend_posesn_stock_co);
      if (isTotalName(r.nm)) {
        if (v === null) g.bad = true;
        else g.total = (g.total ?? 0n) + v;
      } else if (v !== null) g.sum += v;
      else if (str(r.trmend_posesn_stock_co).trim() !== '-') g.bad = true;
      groups.set(k, g);
    }
    for (const g of groups.values()) {
      sumCheck.groups++;
      if (g.total === null) sumCheck.noTotalRow++;
      else if (g.bad) sumCheck.unparsable++;
      else if (g.total === g.sum) sumCheck.exact++;
      else sumCheck.mismatch++;
    }
  }
  const stlmDtShapes: Record<string, number> = {};
  for (const r of hyslrRows) inc(stlmDtShapes, shapeOf(r.stlm_dt) || '(empty)');
  // prevOnly·curOnly: 한 해에만 있는 행. nonZero 는 그 해의 보유(전년은 trmend, 당해는 bsis)가 0 이 아닌 행 수다.
  // Y 의 bsis 로 Y−1 을 복원할 때 빠지는 보유자가 있는지 본다
  const chain = {
    pairs: 0,
    match: 0,
    mismatch: 0,
    prevOnly: 0,
    prevOnlyNonZero: 0,
    curOnly: 0,
    curOnlyNonZero: 0,
  };
  const nonZero = (v: unknown) => {
    const b = parseBig(v);
    return b === null ? str(v).trim() !== '-' && str(v).trim() !== '' : b !== 0n;
  };
  for (const label of ['samsung', 'lgchem']) {
    const cur = rowsOf(find(EP.hyslr, label, '2025')?.entry);
    const prev = rowsOf(find(EP.hyslr, label, '2024')?.entry);
    const prevMap = new Map<string, bigint | null>();
    for (const r of prev)
      prevMap.set(
        `${d4Strict(str(r.nm))}|${str(r.stock_knd).trim()}`,
        parseBig(r.trmend_posesn_stock_co),
      );
    const curKeys = new Set<string>();
    for (const r of cur) {
      const k = `${d4Strict(str(r.nm))}|${str(r.stock_knd).trim()}`;
      curKeys.add(k);
      if (!prevMap.has(k)) {
        chain.curOnly++;
        if (nonZero(r.bsis_posesn_stock_co)) chain.curOnlyNonZero++;
        continue;
      }
      chain.pairs++;
      const a = parseBig(r.bsis_posesn_stock_co);
      if (a !== null && a === prevMap.get(k)) chain.match++;
      else chain.mismatch++;
    }
    for (const r of prev) {
      const k = `${d4Strict(str(r.nm))}|${str(r.stock_knd).trim()}`;
      if (curKeys.has(k)) continue;
      chain.prevOnly++;
      if (nonZero(r.trmend_posesn_stock_co)) chain.prevOnlyNonZero++;
    }
  }
  const rceptNoPerCorpYear: Record<string, number> = {};
  for (const l of hyslrLs) {
    const rows = rowsOf(l.entry);
    if (rows.length) inc(rceptNoPerCorpYear, String(rceptSet(rows).size));
  }
  const rowsPer = (ls: Loaded[]) => {
    const n = ls.filter((l) => rowsOf(l.entry).length > 0).map((l) => rowsOf(l.entry).length);
    return {
      responsesWithRows: n.length,
      p50: percentile(n, 50),
      max: n.length ? Math.max(...n) : 0,
    };
  };

  const chgLs = byEp(EP.hyslrChg);
  const chgRows = chgLs.flatMap((l) => rowsOf(l.entry));
  missing.hyslrChgSttus = missingFields(chgRows, [
    'change_on',
    'mxmm_shrholdr_nm',
    'posesn_stock_co',
    'qota_rt',
    'change_cause',
    'rm',
    'stlm_dt',
  ]);
  let spansMultipleYears = 0;
  const allYears: number[] = [];
  const changeOnShapes: Record<string, number> = {};
  for (const l of chgLs) {
    const years = new Set<number>();
    for (const r of rowsOf(l.entry)) {
      inc(changeOnShapes, shapeOf(r.change_on) || '(empty)');
      const y = /(\d{4})/.exec(str(r.change_on))?.[1];
      if (y) years.add(Number(y));
    }
    if (years.size > 1) spansMultipleYears++;
    allYears.push(...years);
  }

  const totLs = byEp(EP.stockTot);
  const totRows = totLs.flatMap((l) => rowsOf(l.entry));
  missing.stockTotqySttus = missingFields(totRows, [
    'se',
    'isu_stock_totqy',
    'istc_totqy',
    'tesstk_co',
    'distb_stock_co',
    'stlm_dt',
  ]);
  const seDistribution: Record<string, number> = {};
  for (const r of totRows) inc(seDistribution, str(r.se).trim() || '(empty)');
  const isTotalSe = (v: unknown) => /합계|^계$/.test(str(v).replace(/\s+/g, ''));
  const totalVsSum = { responses: 0, exact: 0, mismatch: 0, noTotalRow: 0, unparsable: 0 };
  for (const l of totLs) {
    const rows = rowsOf(l.entry);
    if (!rows.length) continue;
    totalVsSum.responses++;
    const totals = rows.filter((r) => isTotalSe(r.se));
    const parts = rows.filter((r) => !isTotalSe(r.se));
    if (!totals.length) {
      totalVsSum.noTotalRow++;
      continue;
    }
    const t = parseBig(totals[0]!.istc_totqy);
    // '-'·빈 값은 0 으로 보고, 그 밖에 정수로 읽히지 않는 값이 있으면 비교하지 않는다
    const blank = (v: unknown) => ['', '-'].includes(str(v).trim());
    const badPart = parts.some((r) => parseBig(r.istc_totqy) === null && !blank(r.istc_totqy));
    if (t === null || badPart) {
      totalVsSum.unparsable++;
      continue;
    }
    const s = parts.reduce<bigint>((acc, r) => acc + (parseBig(r.istc_totqy) ?? 0n), 0n);
    if (s === t) totalVsSum.exact++;
    else totalVsSum.mismatch++;
  }

  const availability = ds002All.map((l) => ({
    label: l.req.target,
    bsnsYear: l.req.year ?? null,
    reprtCode: l.req.reprt ?? null,
    endpoint: shortEp(l.entry.endpoint),
    status: dartStatus(l.entry) ?? (l.entry.bodyKind === 'json' ? null : '(non-json)'),
    rows: rowsOf(l.entry).length,
  }));
  const depthOf = (year: string) => {
    const l = find(EP.hyslr, 'samsung', year);
    return l ? { status: dartStatus(l.entry) ?? null, rows: rowsOf(l.entry).length } : null;
  };

  // --- noData ---
  const caseOf = (name: string, l: Loaded | undefined) => ({
    case: name,
    endpoint: l ? shortEp(l.entry.endpoint) : null,
    httpStatus: l ? l.entry.httpStatus : null,
    status: l ? (dartStatus(l.entry) ?? null) : null,
    message: l ? (dartMessage(l.entry) ?? null) : null,
    ...(l?.entry.repeatedHttpError ? { repeatedHttpError: true } : {}),
    // DART 표준 형식(status·message)이 아닌 오류 본문(resultCode·resultMsg)도 남긴다
    ...(l && bodyObject(l.entry)?.resultMsg !== undefined
      ? { resultMsg: str(bodyObject(l.entry)?.resultMsg) }
      : {}),
    hasListKey: l ? hasListKey(l.entry) : null,
    rows: l ? rowsOf(l.entry).length : null,
    ...(l ? {} : { note: '응답 없음' }),
  });
  const expectedEmpty = [
    caseOf('U majorstock (비상장)', majorOf('unlisted')),
    ...DS002_EPS.map((ep) => caseOf(`A4 2021 ${shortEp(ep)} (상장 전)`, find(ep, 'ipo', '2021'))),
    caseOf('A6 2025 hyslrSttus (상장폐지 후)', find(EP.hyslr, 'delisted', '2025')),
    caseOf('2026 사업보고서 stockTotqySttus (미제출)', find(EP.stockTot, 'samsung', '2026')),
  ];
  const invalidCases = [
    caseOf('잘못된 reprt_code 11010', find(EP.hyslr, 'samsung', '2025', INVALID_REPRT)),
    caseOf('없는 corp_code 00000000', find(EP.hyslr, INVALID_LABEL, '2025')),
  ];
  const emptyStatuses: Record<string, number> = {};
  for (const c of expectedEmpty) if (c.rows === 0 && c.status) inc(emptyStatuses, c.status);
  const answered = expectedEmpty.filter((c) => c.rows === 0 && c.status);
  const noData = {
    cases: [...expectedEmpty, ...invalidCases],
    is013: answered.length > 0 && answered.every((c) => c.status === '013'),
    statusesForEmpty: emptyStatuses,
  };

  // --- 기준 차이 (DS004 vs DS002, P4-15) ---
  const diffs: number[] = [];
  const groupDiffs: number[] = [];
  const denom = {
    closerToCommon: 0,
    closerToCommonPlusPreferred: 0,
    closerToOther: 0,
    indistinguishable: 0,
  };
  for (const label of [...A1_TO_A5, 'delisted']) {
    const year = label === 'delisted' ? '2022' : '2025';
    const hRows = rowsOf(find(EP.hyslr, label, year)?.entry);
    const mL = majorOf(label);
    if (!hRows.length || !mL) continue;
    const latest = latestByRepror(rowsOf(mL.entry));
    const matched: Row[] = [];
    for (const r of hRows) {
      if (isTotalName(r.nm)) continue;
      const m = latest.get(d4Token(str(r.nm)));
      if (!m) continue;
      matched.push(m);
      const a = parseNum(m.stkrt);
      const b = parseNum(r.trmend_posesn_stock_qota_rt);
      if (a !== null && b !== null) diffs.push(Math.abs(a - b));
    }
    const totals = hRows.filter((r) => isTotalName(r.nm));
    const total = totals.find((r) => str(r.stock_knd).includes('보통')) ?? totals[0];
    const tq = total ? parseNum(total.trmend_posesn_stock_qota_rt) : null;
    if (tq !== null && matched.length) {
      const ds = matched.map((m) => parseNum(m.stkrt)).filter((x): x is number => x !== null);
      if (ds.length) groupDiffs.push(Math.min(...ds.map((x) => Math.abs(x - tq))));
    }
    const tRows = rowsOf(find(EP.stockTot, label, year)?.entry);
    const common = parseNum(tRows.find((r) => str(r.se).includes('보통'))?.istc_totqy);
    const totalRow = tRows.find((r) => isTotalSe(r.se));
    const pref = parseNum(tRows.find((r) => str(r.se).includes('우선'))?.istc_totqy);
    const both =
      parseNum(totalRow?.istc_totqy) ?? (common !== null && pref !== null ? common + pref : null);
    for (const m of matched) {
      const q = parseNum(m.stkqy);
      const rt = parseNum(m.stkrt);
      if (q === null || rt === null || rt <= 0 || common === null || both === null) continue;
      const implied = q / (rt / 100);
      if (common === both) {
        denom.indistinguishable++;
        continue;
      }
      const dc = Math.abs(implied - common) / common;
      const db = Math.abs(implied - both) / both;
      if (Math.min(dc, db) > DENOMINATOR_TOLERANCE) denom.closerToOther++;
      else if (dc <= db) denom.closerToCommon++;
      else denom.closerToCommonPlusPreferred++;
    }
  }
  const basisComparison = {
    pairs: diffs.length,
    within0_01pp: diffs.filter((d) => d <= 0.01 + 1e-9).length,
    absDiffPp: { p50: round(percentile(diffs, 50), 4), max: round(Math.max(0, ...diffs), 4) },
    groupTotalVsMajorstock: {
      pairs: groupDiffs.length,
      absDiffPp: {
        p50: round(percentile(groupDiffs, 50), 4),
        max: round(Math.max(0, ...groupDiffs), 4),
      },
      note: '회사마다 DS002 합계 행과 이름이 맞는 보고자의 최신 stkrt 중 가장 가까운 값의 차이',
    },
    impliedDenominator: denom,
    note: 'DS004 는 보고자별 최신 보고(rcept_dt 기준), DS002 는 사업보고서 기말 값이라 시점이 다르다',
  };

  // --- 이름 변형 (D4 범위) ---
  const majorNames = allMajorRows.map((r) => str(r.repror));
  const ds002Names = hyslrRows.filter((r) => !isTotalName(r.nm)).map((r) => str(r.nm));
  const ds002Keys = new Set(ds002Names.map(d4Token).filter((k) => k !== ''));
  const majorKeys = new Set(majorNames.map(d4Token).filter((k) => k !== ''));
  const nameVariants = {
    ds004: nameVariantStats(majorNames),
    ds002: nameVariantStats(ds002Names),
    crossSource: {
      ds004ReprorMatchingDs002Nm: [...majorKeys].filter((k) => ds002Keys.has(k)).length,
      ds004Distinct: majorKeys.size,
      ds002Distinct: ds002Keys.size,
    },
  };

  // --- G8 ---
  const listI = loaded.list.filter((l) => l.req.kind === 'listI');
  const g8Forms: Record<string, number> = {};
  let g8MaxHolder = 0;
  let g8Matched = 0;
  for (const l of listI) {
    const changes = chgLs
      .filter((c) => c.req.target === l.req.target)
      .flatMap((c) => changeOnDates(rowsOf(c.entry)))
      .map(dayNumber);
    for (const r of rowsOf(l.entry)) {
      if (!str(r.report_nm).includes('최대주주')) continue;
      g8MaxHolder++;
      inc(g8Forms, formOf(r.report_nm) || '(empty)');
      const d = dateKey(r.rcept_dt);
      if (!d) continue;
      const dn = dayNumber(d);
      if (changes.some((c) => dn >= c && dn - c <= G8_MATCH_DAYS)) g8Matched++;
    }
  }
  const g8 = {
    companies: listI.map((l) => l.req.target),
    responses: listI.map((l) => ({
      label: l.req.target,
      status: dartStatus(l.entry) ?? null,
      rows: rowsOf(l.entry).length,
      totalCount: parseNum(bodyObject(l.entry)?.total_count),
    })),
    exchangeFilingsWithMaxHolder: g8MaxHolder,
    matchedToChangeOn: g8Matched,
    matchWindowDays: G8_MATCH_DAYS,
    reportNmForms: sortedCounts(g8Forms, CURATED_LIST_CAP),
  };

  // --- join (rcept_no ↔ filing) ---
  const dbJoin = ctx.withDb ? readJsonIfExists<DbJoinFile>(DB_JOIN_FILE) : undefined;
  const allMajorRcept = rceptSet(allMajorRows);
  const join = dbJoin
    ? {
        withDb: true,
        majorstockRceptInFiling: {
          n: dbJoin.majorstockRcept.found.length,
          m: dbJoin.majorstockRcept.requested,
        },
        filingLargeHoldingTotal: dbJoin.largeHolding.length,
        filingLargeHoldingNotInMajorstock: dbJoin.largeHolding.filter(
          (r) => !allMajorRcept.has(r.rcept_no),
        ).length,
        ds002RceptInFiling: { n: dbJoin.ds002Rcept.found.length, m: dbJoin.ds002Rcept.requested },
        filingWindows: {
          corps: dbJoin.windows.length,
          lo: dbJoin.windows.map((w) => w.lo).sort()[0] ?? null,
          hi:
            dbJoin.windows
              .map((w) => w.hi)
              .sort()
              .at(-1) ?? null,
        },
        note: 'filing 테이블은 약 90일 백필 + 폴링분만 있다. rcept_no 근거는 list.json 이 주된 증거다.',
      }
    : {
        withDb: false,
        note: ctx.withDb ? 'db-join.json 없음 (join 단계 먼저)' : '--with-db 없이 분석함',
      };

  // --- 경계 회사 ---
  const boundary = ['ipo', 'foreign', 'delisted', 'holder', 'unlisted']
    .map((label) => targetByLabel.get(label))
    .filter((t): t is Target => !!t)
    .map((t) => {
      const ds002Statuses: Record<string, string | null> = {};
      for (const l of ds002All.filter((x) => x.req.target === t.label)) {
        ds002Statuses[`${shortEp(l.entry.endpoint)}-${l.req.year}-${l.req.reprt}`] =
          dartStatus(l.entry) ?? null;
      }
      const m = majorOf(t.label);
      return {
        role: t.role,
        label: t.label,
        ds004Status: m ? (dartStatus(m.entry) ?? null) : null,
        ds004Rows: m ? rowsOf(m.entry).length : null,
        ds002Statuses,
      };
    });

  // --- 호출 공식 / D2 권고 ---
  const usableDs002 = DS002_EPS.filter((ep) => endpointState(ep) === 'usable');
  const E = usableDs002.length;
  const majorUsable = endpointState(EP.major) === 'usable';
  const ds004Calls = majorUsable ? 1 : 0;
  const perCompanyInitial = ds004Calls + E * 5;
  const weeklyPerCompany = ds004Calls + E * 2;
  const dropped = DS_EPS.filter((ep) => endpointState(ep) !== 'usable').map((ep) => {
    const p = loadEntry(probeReq(ep).label);
    return {
      endpoint: shortEp(ep),
      reason: p
        ? `probe HTTP ${p.httpStatus}, status ${dartStatus(p) ?? '-'}, ${p.bodyKind}`
        : '프로브 응답 없음 (미실행)',
    };
  });
  const callFormula = {
    ds004CallsPerCompany: ds004Calls,
    usableDs002Endpoints: E,
    perCompanyInitial,
    weeklyPerCompany,
    elevenInitial: perCompanyInitial * 11,
    elevenWeekly: weeklyPerCompany * 11,
    notes: [
      'perCompanyInitial = ds004 1회 + E × 5개 사업연도(11011), weeklyPerCompany = ds004 1회 + E × 2 (가정)',
      `bsis↔전년 trmend 연결: pairs ${chain.pairs}, match ${chain.match}, mismatch ${chain.mismatch}`,
      `hyslrChgSttus 응답 중 여러 해를 담은 것: ${spansMultipleYears}/${chgLs.filter((l) => rowsOf(l.entry).length > 0).length}`,
      ...(possibleTruncation.length
        ? [
            `majorstock 잘림 의심: ${possibleTruncation.map((p) => `${p.label}(${p.rows})`).join(', ')}`,
          ]
        : []),
    ],
  };
  const d2Recommendation = {
    usable: DS_EPS.filter((ep) => endpointState(ep) === 'usable').map(shortEp),
    dropped,
  };

  const watchedCurated = {
    withDb: ctx.withDb,
    count: ctx.watched.activeCount,
    overlapWithAnchors: ctx.watched.overlapWithAnchors,
    includedInDs004: majors.filter((l) => l.req.target.startsWith('watched-')).length,
  };

  const base = {
    spike: SPIKE,
    generatedAt: new Date().toISOString(),
    source: '출처: 금융감독원 DART (OpenDART)',
    endDe: END_DE,
    ledger: ledgerStats(),
    targets: u.anchors.map((a) => ({
      label: a.label,
      role: a.role,
      corpCode: a.corpCode,
      corpName: a.corpName,
      resolvedBy: a.resolvedBy,
      ...(a.note ? { note: a.note } : {}),
    })),
    unresolvedTargets: u.unresolved,
    watched: watchedCurated,
    endpoints,
    fieldMissing: missing,
    noData,
    ds004: {
      perCompany,
      historyDepth,
      possibleTruncation,
      paging,
      reportTp: sortedCounts(reportTp),
      reportNmForms: sortedCounts(reportNmForms, CURATED_LIST_CAP),
      correction: { ...corrTotal, rule, perCompany: correctionPer },
      coHolder: {
        fieldsMentioning공동: sortedCounts(coHolderFields),
        note: '값은 남기지 않고 "공동" 이 들어 있는 행 수만 필드별로 센다',
      },
      thirdParty: {
        ...tpTotal,
        perCompany: thirdPartyPer,
        note: 'list.json 은 page 1(최대 100건)만 받았으므로 비교는 그 날짜 창 안으로 한정한다',
      },
      holderProbe,
      reasonText,
    },
    ds002: {
      hyslrSttus: {
        rowsPerCall: rowsPer(hyslrLs),
        relateDistribution: sortedCounts(relateDistribution),
        stockKndDistribution: sortedCounts(stockKnd),
        totalRowLabels,
        totalRowSumCheck: sumCheck,
        stlmDtShapes: sortedCounts(stlmDtShapes),
        bsisVsPriorTrmend: chain,
        rceptNoPerCorpYear,
      },
      hyslrChgSttus: {
        rowsPerCall: rowsPer(chgLs),
        changeOnYearSpan: allYears.length
          ? { min: Math.min(...allYears), max: Math.max(...allYears) }
          : null,
        changeOnShapes: sortedCounts(changeOnShapes),
        spansMultipleYears,
      },
      stockTotqySttus: {
        seDistribution: sortedCounts(seDistribution),
        rowsPerCall: rowsPer(totLs),
        totalVsSum,
      },
      availability,
      depth: { y2015: depthOf('2015'), y2014: depthOf('2014') },
    },
    basisComparison,
    nameVariants,
    g8,
    join,
    boundary,
    callFormula,
    d2Recommendation,
  };

  // 전체 분석 (gitignore 대상): 호출 목록(파라미터에 관심 회사 코드 포함)과 관심 회사 코드를 함께 남긴다
  const summary = {
    ...base,
    calls: all.map(callSummary),
    watchedTargets: ctx.watched.targets,
  };
  const summaryFile = writeJson(SPIKE, 'summary.json', summary);
  // 문서 후보 (집계·공개 식별자만): 보유자 이름·자유 서술·관심 회사 코드 없음
  const curatedFile = writeJson(SPIKE, 'curated-summary.json', base);
  log(
    `[analyze] 응답 ${all.length}건 분석. 결과: ${path.relative(process.cwd(), summaryFile)}, ` +
      `${path.relative(process.cwd(), curatedFile)}`,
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
  const dry = args.has('dry-run');
  state.budget = budget;
  state.spent = countAttempts();

  const u = loadUniverse();
  const ctx: Ctx = { u, withDb: args.has('with-db'), watched: loadWatched(u) };
  const phases: Phase[] = phaseArg === 'all' ? [...PHASES] : [phaseArg as Phase];

  if (dry) {
    dryRun(phases, ctx);
    return;
  }
  if (state.spent > state.budget) {
    log(
      `[${SPIKE}] 이미 누적 ${state.spent}회로 예산 ${state.budget} 을 넘었습니다. 캐시 단계만 가능합니다.`,
    );
  }

  for (const phase of phases) {
    switch (phase) {
      case 'corp':
        await runCorp(ctx);
        break;
      case 'db':
        await runDb(ctx);
        break;
      case 'join':
        await runJoin(ctx);
        break;
      case 'analyze':
        analyze(ctx);
        break;
      default:
        if (!ctx.u) fatal(`[${phase}] corp 단계가 먼저 필요합니다 (corpCode.zip 캐시 없음).`);
        await runPhase(phase, ctx);
    }
  }
  log(`\n[${SPIKE}] 완료 — 누적 OpenDART 시도 ${state.spent}/${state.budget}.`);
}

main().catch((err: unknown) => {
  fatal(err instanceof Error ? `${err.name}: ${err.message}` : String(err));
});

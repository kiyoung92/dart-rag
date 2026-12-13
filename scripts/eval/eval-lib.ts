// P2-M5 Q&A 평가 — 순수 로직 (I/O 없음, 단위 테스트 대상).
// - 골든 질문·정답 라벨 파싱과 검증 (zod), sha256 확인
// - 정답 키(fileSeq:paraId) 파싱과 청크 포함 판정, 순위 지표(firstHitRank·hitAt·mrr·hitAtPrompt)
// - 지연 백분위(percentile·pooledP95), 게이트(gates: ceil(0.8n)·ceil(0.7n), n ≥ 10)
// - 네트워크 가드(isAllowedOrigin·makeGuardedFetch), 제공자 가드(assertOllamaOnly)
// - 키워드 다리 선택 규칙(chooseKeywordVariant, PD-50 규칙 1~4)
// 이 파일은 제품 코드(src/)가 import 하지 않는다 (평가 전용, CI 에 연결하지 않는다).

import { createHash } from 'node:crypto';
import { z } from 'zod';

// ---------------------------------------------------------------------------
// 상수
// ---------------------------------------------------------------------------

/** P2-M5 고정 골든 질문 파일 sha256 (2026-12-13 동결) */
export const P2M5_GOLDEN_SHA256 =
  'd98f01b716b7aba7128966b1450e6f4110f1923fe911d06e642b12d6a54b6dfc';
/** 평가 대상 보고서 (삼성전자 2025 사업보고서) */
export const EVAL_RCEPT_NO = '20260310002820';
export const EVAL_CORP_CODE = '00126380';
/** 평가 전용 생성 모델·임베딩 모델 (Ollama 로컬만) */
export const EVAL_GEN_MODEL = 'qwen3:8b';
export const EVAL_EMBED_MODEL = 'bge-m3';
/** OpenDART 호출 상한 (예상 2회: list.json·document.xml) */
export const MAX_DART_CALLS = 3;
/** 키워드 다리 최악 경우 탐침 (QA_MAX_KEYWORDS = 8개) */
export const P8_PROBE: readonly string[] = [
  '메모리',
  '반도체',
  '사업',
  '회사',
  '주요',
  '위험',
  '요인',
  '매출액',
];
/** 측정 대상 키워드 다리 변형 */
export const KEYWORD_VARIANTS = ['K0', 'K1', 'K3', 'K4', 'K5'] as const;
export type KeywordVariant = (typeof KEYWORD_VARIANTS)[number];
/** 지연 목표 (ms) 와 규칙 4 의 재정의 상한 */
export const LATENCY_TARGET_MS = 200;
export const LATENCY_CEILING_MS = 1000;

/** 평가 가드 위반 (네트워크·제공자·DB 이름). 잡지 말고 프로세스를 끝낸다 */
export class EvalGuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EvalGuardError';
  }
}

// ---------------------------------------------------------------------------
// 골든 질문·라벨
// ---------------------------------------------------------------------------

export function sha256Hex(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

const goldenSchema = z.object({
  questions: z
    .array(
      z.object({
        id: z.string().regex(/^[a-z0-9_-]{1,32}$/),
        q: z.string().min(1).max(500),
      }),
    )
    .min(1),
});

export interface GoldenQuestion {
  id: string;
  q: string;
}

/** 골든 파일 바이트를 sha256 확인 후 파싱한다. 해시가 다르거나 id 가 겹치면 던진다 */
export function parseGolden(bytes: Uint8Array | string, expectSha256: string): GoldenQuestion[] {
  const actual = sha256Hex(bytes);
  if (actual !== expectSha256.toLowerCase()) {
    throw new EvalGuardError(`골든 파일 sha256 불일치 (기대 ${expectSha256}, 실제 ${actual})`);
  }
  const text = typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes);
  const parsed = goldenSchema.parse(JSON.parse(text));
  const ids = new Set<string>();
  for (const q of parsed.questions) {
    if (ids.has(q.id)) throw new Error(`골든 질문 id 중복: ${q.id}`);
    ids.add(q.id);
  }
  return parsed.questions.map((q) => ({ id: q.id, q: q.q }));
}

/** 정답 키 형식 "fileSeq:paraId" (예: 0:p00497) */
export const GOLD_KEY_RE = /^\d+:p\d{5}$/;

const labelSchema = z.object({
  id: z.string(),
  status: z.enum(['answerable', 'absent']),
  gold: z.array(z.string()),
  searched: z.array(z.string()).optional(),
  note: z.string().optional(),
});

const labelsSchema = z.object({
  v: z.literal(1),
  goldenSha256: z.string(),
  rceptNo: z.string(),
  labelledAt: z.string().optional(),
  method: z.string().optional(),
  labels: z.array(labelSchema),
});

export type GoldLabel = z.infer<typeof labelSchema>;
export type GoldLabels = z.infer<typeof labelsSchema>;

/**
 * 라벨 파싱과 검증: 골든 해시·보고서 일치, 모든 id 가 골든에 있고 중복 없음, 모든 골든 질문에 라벨 있음,
 * answerable 은 정답 키 1개 이상·absent 는 0개, 키 형식 ^\d+:p\d{5}$. 어긋나면 던진다
 * (키가 실제 문단으로 풀리는지는 DB 가 필요해 호출부가 따로 확인한다)
 */
export function parseLabels(
  text: string,
  golden: readonly GoldenQuestion[],
  goldenSha256: string,
  rceptNo: string = EVAL_RCEPT_NO,
): GoldLabels {
  const parsed = labelsSchema.parse(JSON.parse(text));
  if (parsed.goldenSha256.toLowerCase() !== goldenSha256.toLowerCase()) {
    throw new Error('라벨의 goldenSha256 이 골든 파일과 다릅니다.');
  }
  if (parsed.rceptNo !== rceptNo) throw new Error('라벨의 rceptNo 가 평가 보고서와 다릅니다.');
  const goldenIds = new Set(golden.map((g) => g.id));
  const seen = new Set<string>();
  for (const l of parsed.labels) {
    if (!goldenIds.has(l.id)) throw new Error(`골든에 없는 라벨 id: ${l.id}`);
    if (seen.has(l.id)) throw new Error(`라벨 id 중복: ${l.id}`);
    seen.add(l.id);
    if (l.status === 'answerable' && l.gold.length === 0) {
      throw new Error(`answerable 라벨에 정답 키가 없습니다: ${l.id}`);
    }
    if (l.status === 'absent' && l.gold.length > 0) {
      throw new Error(`absent 라벨에 정답 키가 있습니다: ${l.id}`);
    }
    for (const k of l.gold) {
      if (!GOLD_KEY_RE.test(k)) throw new Error(`정답 키 형식 오류 (${l.id})`);
    }
  }
  for (const id of goldenIds) {
    if (!seen.has(id)) throw new Error(`라벨이 없는 골든 질문: ${id}`);
  }
  return parsed;
}

// ---------------------------------------------------------------------------
// 정답 판정과 순위 지표
// ---------------------------------------------------------------------------

export interface GoldKey {
  fileSeq: number;
  paraId: string;
  seq: number;
}

/** "0:p00497" → { fileSeq 0, paraId 'p00497', seq 497 } */
export function parseGoldKey(key: string): GoldKey {
  if (!GOLD_KEY_RE.test(key)) throw new Error('정답 키 형식 오류');
  const [fs, paraId] = key.split(':') as [string, string];
  return { fileSeq: Number(fs), paraId, seq: Number(paraId.slice(1)) };
}

/** 청크 메타 (report_chunk 의 file_name·start_seq·end_seq) */
export interface ChunkSpan {
  chunkNo: number;
  fileName: string;
  startSeq: number;
  endSeq: number;
}

/**
 * 청크가 정답 키를 덮는가: chunk.file_name = file(fileSeq).file_name 이고 start_seq ≤ seq(paraId) ≤ end_seq
 * (retrieve.ts loadCandidates 와 같은 대응)
 */
export function chunkCovers(
  meta: ChunkSpan,
  fileSeqToName: ReadonlyMap<number, string>,
  key: string,
): boolean {
  const k = parseGoldKey(key);
  const name = fileSeqToName.get(k.fileSeq);
  if (name === undefined || name !== meta.fileName) return false;
  return meta.startSeq <= k.seq && k.seq <= meta.endSeq;
}

/**
 * 순위 목록에서 정답 키 중 하나라도 덮는 첫 청크의 순위 (1부터). maxRank 안에 없으면 null
 */
export function firstHitRank(
  ranking: readonly number[],
  metas: ReadonlyMap<number, ChunkSpan>,
  fileSeqToName: ReadonlyMap<number, string>,
  keys: readonly string[],
  maxRank = 50,
): number | null {
  const n = Math.min(ranking.length, maxRank);
  for (let i = 0; i < n; i++) {
    const meta = metas.get(ranking[i] as number);
    if (!meta) continue;
    if (keys.some((k) => chunkCovers(meta, fileSeqToName, k))) return i + 1;
  }
  return null;
}

/** 첫 적중 순위가 k 이하인가 */
export function hitAt(rank: number | null, k: number): boolean {
  return rank !== null && rank <= k;
}

/** 평균 역순위 (MRR@maxRank). 순위가 없거나 maxRank 를 넘으면 0. 빈 목록은 0 */
export function mrr(ranks: readonly (number | null)[], maxRank = 50): number {
  if (ranks.length === 0) return 0;
  const sum = ranks.reduce<number>((s, r) => s + (r !== null && r <= maxRank ? 1 / r : 0), 0);
  return sum / ranks.length;
}

/** 프롬프트 발췌 (buildExcerpts 결과의 문단 키만) */
export interface PromptExcerptLike {
  paragraphs: ReadonlyArray<{ fileSeq: number; paraId: string }>;
}

/** 프롬프트에 들어간 발췌 문단 중 정답 키가 하나라도 있는가 (hit@prompt) */
export function hitAtPrompt(
  excerpts: readonly PromptExcerptLike[],
  keys: readonly string[],
): boolean {
  const want = new Set(keys);
  return excerpts.some((e) => e.paragraphs.some((p) => want.has(`${p.fileSeq}:${p.paraId}`)));
}

// ---------------------------------------------------------------------------
// 지연 통계
// ---------------------------------------------------------------------------

/** 최근접 순위(nearest-rank) 백분위. 빈 목록은 NaN */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return Number.NaN;
  if (p < 0 || p > 100) throw new RangeError('p 는 0~100 이어야 합니다.');
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1] as number;
}

/** 질문별 표본을 모두 합친 p95 */
export function pooledP95(samplesByQuery: ReadonlyArray<readonly number[]>): number {
  return percentile(samplesByQuery.flat(), 95);
}

export interface LatencySummary {
  n: number;
  p50: number;
  p95: number;
  max: number;
}

export function summarizeLatency(samples: readonly number[]): LatencySummary {
  return {
    n: samples.length,
    p50: round1(percentile(samples, 50)),
    p95: round1(percentile(samples, 95)),
    max: round1(samples.length ? Math.max(...samples) : Number.NaN),
  };
}

export const round1 = (x: number): number => Math.round(x * 10) / 10;
export const round3 = (x: number): number => Math.round(x * 1000) / 1000;

/** 두 순위 목록의 같음·자카드(top-50)·top-12 겹침 */
export function compareRankings(
  a: readonly number[],
  b: readonly number[],
): { equal: boolean; jaccard50: number; overlap12: number } {
  const equal = a.length === b.length && a.every((x, i) => x === b[i]);
  const sa = new Set(a.slice(0, 50));
  const sb = new Set(b.slice(0, 50));
  const inter = [...sa].filter((x) => sb.has(x)).length;
  const union = new Set([...sa, ...sb]).size;
  const a12 = new Set(a.slice(0, 12));
  const overlap12 = b.slice(0, 12).filter((x) => a12.has(x)).length;
  return { equal, jaccard50: union === 0 ? 1 : round3(inter / union), overlap12 };
}

// ---------------------------------------------------------------------------
// 게이트 (P2-25, PD-48)
// ---------------------------------------------------------------------------

export interface GateResult {
  /** answerable 질문 수 */
  n: number;
  /** n ≥ 10 일 때만 판정 가능 */
  assessable: boolean;
  retrievalNeed: number;
  answerNeed: number;
  retrievalHits: number;
  answerReadies: number;
  /** 판정 불가면 null */
  retrievalPass: boolean | null;
  answerPass: boolean | null;
}

/** ceil(num/den · n) 을 정수 연산으로 (0.7·10 = 7.000…1 같은 부동소수 오차 방지) */
const ceilFrac = (n: number, num: number, den: number): number => Math.ceil((n * num) / den);

/**
 * 게이트: 검색 hit@prompt ≥ ceil(0.8n), 답변 ready∧인용≥1 ≥ ceil(0.7n). n < 10 이면 판정 불가(null)
 */
export function gates(n: number, hits: number, readies: number): GateResult {
  if (!Number.isInteger(n) || n < 0) throw new RangeError('n 은 0 이상 정수여야 합니다.');
  const assessable = n >= 10;
  const retrievalNeed = ceilFrac(n, 8, 10);
  const answerNeed = ceilFrac(n, 7, 10);
  return {
    n,
    assessable,
    retrievalNeed,
    answerNeed,
    retrievalHits: hits,
    answerReadies: readies,
    retrievalPass: assessable ? hits >= retrievalNeed : null,
    answerPass: assessable ? readies >= answerNeed : null,
  };
}

// ---------------------------------------------------------------------------
// 네트워크 가드 (PD-46-2)
// ---------------------------------------------------------------------------

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

export function isLocalHost(hostname: string): boolean {
  return LOCAL_HOSTS.has(hostname);
}

export interface AllowedOrigins {
  /** Ollama origin (호스트가 localhost·127.0.0.1 이어야 한다) */
  ollama: string;
  /** OpenDART origin. index 단계에서만 값이 있고 다른 단계는 null */
  dart: string | null;
}

/** 단계별 허용 origin 을 만든다. Ollama 가 로컬이 아니면 던진다 */
export function buildAllowedOrigins(input: {
  ollamaBaseUrl: string;
  dartBaseUrl: string;
  allowDart: boolean;
}): AllowedOrigins {
  const ollama = new URL(input.ollamaBaseUrl);
  if (!isLocalHost(ollama.hostname)) {
    throw new EvalGuardError('OLLAMA_BASE_URL 은 localhost·127.0.0.1 이어야 합니다.');
  }
  return {
    ollama: ollama.origin,
    dart: input.allowDart ? new URL(input.dartBaseUrl).origin : null,
  };
}

export type OriginKind = 'ollama' | 'dart';

/** URL 이 허용 origin 인지. 허용이면 종류, 아니면 null (Ollama 는 로컬 호스트일 때만) */
export function isAllowedOrigin(url: string | URL, allowed: AllowedOrigins): OriginKind | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.origin === allowed.ollama && isLocalHost(u.hostname)) return 'ollama';
  if (allowed.dart !== null && u.origin === allowed.dart) return 'dart';
  return null;
}

export interface FetchCounter {
  dart: number;
  ollama: number;
  /** 막은 요청 수 (가드 위반) */
  blocked: number;
}

export function newFetchCounter(): FetchCounter {
  return { dart: 0, ollama: 0, blocked: 0 };
}

const requestUrl = (input: Parameters<typeof fetch>[0]): string =>
  typeof input === 'string'
    ? input
    : input instanceof URL
      ? input.toString()
      : (input as { url: string }).url;

/**
 * 허용 origin 만 통과시키는 fetch. 허용되지 않은 origin 과 OpenDART 상한(dartCap) 초과는 호출 전에 던진다.
 * 허용된 호출도 redirect: 'error' 로 보내 3xx 로 다른 origin 에 가지 못하게 한다.
 * 막힌 요청은 counter.blocked 로 센다 (호출부가 단계 끝에 확인해 비정상 종료한다)
 */
export function makeGuardedFetch(
  baseFetch: typeof fetch,
  allowed: AllowedOrigins,
  counter: FetchCounter,
  dartCap: number = MAX_DART_CALLS,
): typeof fetch {
  return (input, init) => {
    const kind = isAllowedOrigin(requestUrl(input), allowed);
    if (kind === null) {
      counter.blocked++;
      return Promise.reject(new EvalGuardError('허용되지 않은 origin 으로의 요청을 막았습니다.'));
    }
    if (kind === 'dart') {
      if (counter.dart >= dartCap) {
        counter.blocked++;
        return Promise.reject(
          new EvalGuardError(`OpenDART 호출 상한(${dartCap}회)을 넘는 요청을 막았습니다.`),
        );
      }
      counter.dart++;
    } else {
      counter.ollama++;
    }
    // 리다이렉트를 따라가면 허용 origin 밖으로 나갈 수 있으므로 모든 허용 호출에서 redirect: 'error' 를 강제한다
    return baseFetch(input, { ...init, redirect: 'error' });
  };
}

// ---------------------------------------------------------------------------
// 제공자 가드 (PD-46-3)
// ---------------------------------------------------------------------------

/** 생성 입력이 Ollama qwen3:8b 가 아니면 던진다 (Claude·OpenAI 호출 금지) */
export function assertOllamaOnly(input: { provider: string; model: string }): void {
  if (input.provider !== 'ollama' || input.model !== EVAL_GEN_MODEL) {
    throw new EvalGuardError('평가는 Ollama qwen3:8b 생성만 허용합니다.');
  }
}

// ---------------------------------------------------------------------------
// 키워드 다리 선택 규칙 (PD-50, 체크포인트 C1)
// ---------------------------------------------------------------------------

export interface VariantMeasure {
  /** 14개 질문 + P8 의 합친 p95 (ms) */
  pooledP95: number;
}

export interface VariantRetrieval {
  /** answerable 질문의 하이브리드 hit@prompt 수 */
  hybridHitAtPrompt: number;
  /** 하이브리드 MRR@50 */
  hybridMrr: number;
  /** 키워드 단독 hit@10 수 */
  keywordHitAt10: number;
}

export interface KeywordChoiceInput {
  measure: Partial<Record<KeywordVariant, VariantMeasure>> & { K0: VariantMeasure };
  /** 모든 질문(Q)에서 K1 출력이 K0 와 같았는가 */
  k1EqualsK0: boolean;
  /** 규칙 3 판정용 (K0 와 후보 변형). 규칙 1·2 로 끝나면 필요 없다 */
  retrieval?: Partial<Record<KeywordVariant, VariantRetrieval>>;
}

export interface KeywordChoice {
  rule: 1 | 2 | 3 | 4;
  /** 선택 결과. 'none' 은 SQL 변경 없음(규칙 1), 'stop' 은 규칙 4 상한도 실패 */
  choice: 'none' | 'K1' | 'K3' | 'K4' | 'K5' | 'K0' | 'stop';
  /** 규칙 4: 지연 목표 재정의(ADR-076) 필요 */
  restateTarget: boolean;
  eligible: KeywordVariant[];
  reasons: string[];
}

/** 동작이 바뀌는 변형의 선호 순서 (의미 변화가 작은 순) */
const BEHAVIOR_PREFERENCE: readonly KeywordVariant[] = ['K3', 'K5', 'K4'];

/**
 * PD-50 선택 규칙 1~4 를 그대로 적용한다.
 * 1) K0 p95 < 200 → SQL 변경 없음
 * 2) K1 p95 < 200 이고 K1 = K0 → K1
 * 3) K3·K5·K4 중 (a) p95 < 200 (b) 하이브리드 hit@prompt ≥ K0 (c) 하이브리드 MRR ≥ K0 − 0.05
 *    (d) 키워드 단독 hit@10 ≥ K0 − 1 을 모두 만족하는 변형 중 K3 > K5 > K4. 단 K5 의 hit@prompt 가 K3 보다
 *    2 이상 높으면 K5. 같은 선호 순위면 p95 가 낮은 쪽
 * 4) 해당 없음 → K1 이 K0 보다 빠르고 같으면 K1, 아니면 K0 를 두고 목표를 재정의한다.
 *    남는 다리의 p95 가 1,000ms 이상이면 'stop' (사용자 보고)
 */
export function chooseKeywordVariant(input: KeywordChoiceInput): KeywordChoice {
  const reasons: string[] = [];
  const k0 = input.measure.K0.pooledP95;
  if (k0 < LATENCY_TARGET_MS) {
    reasons.push(`K0 p95 ${k0}ms < ${LATENCY_TARGET_MS}ms`);
    return { rule: 1, choice: 'none', restateTarget: false, eligible: [], reasons };
  }
  const k1 = input.measure.K1?.pooledP95;
  if (k1 !== undefined && k1 < LATENCY_TARGET_MS && input.k1EqualsK0) {
    reasons.push(`K1 p95 ${k1}ms < ${LATENCY_TARGET_MS}ms, K1 = K0`);
    return { rule: 2, choice: 'K1', restateTarget: false, eligible: [], reasons };
  }
  const base = input.retrieval?.K0;
  const eligible: KeywordVariant[] = [];
  if (base) {
    for (const v of BEHAVIOR_PREFERENCE) {
      const m = input.measure[v];
      const r = input.retrieval?.[v];
      if (!m || !r) {
        reasons.push(`${v}: 측정·검색 결과 없음`);
        continue;
      }
      const a = m.pooledP95 < LATENCY_TARGET_MS;
      const b = r.hybridHitAtPrompt >= base.hybridHitAtPrompt;
      const c = r.hybridMrr >= base.hybridMrr - 0.05;
      const d = r.keywordHitAt10 >= base.keywordHitAt10 - 1;
      reasons.push(`${v}: a=${a} b=${b} c=${c} d=${d}`);
      if (a && b && c && d) eligible.push(v);
    }
  } else {
    reasons.push('K0 검색 결과 없음 — 규칙 3 판정 불가');
  }
  if (eligible.length > 0) {
    const rank = (v: KeywordVariant): number => {
      // 예외: K5 의 hit@prompt 가 K3 보다 2 이상 높으면 K5 를 K3 앞에 둔다
      const k3 = input.retrieval?.K3;
      const k5 = input.retrieval?.K5;
      const k5First =
        eligible.includes('K3') &&
        eligible.includes('K5') &&
        k3 !== undefined &&
        k5 !== undefined &&
        k5.hybridHitAtPrompt >= k3.hybridHitAtPrompt + 2;
      if (k5First && v === 'K5') return -1;
      return BEHAVIOR_PREFERENCE.indexOf(v);
    };
    const sorted = [...eligible].sort(
      (x, y) =>
        rank(x) - rank(y) ||
        (input.measure[x]?.pooledP95 ?? Infinity) - (input.measure[y]?.pooledP95 ?? Infinity),
    );
    const choice = sorted[0] as 'K3' | 'K4' | 'K5';
    return { rule: 3, choice, restateTarget: false, eligible, reasons };
  }
  // 규칙 4
  const k1Ships = k1 !== undefined && input.k1EqualsK0 && k1 < k0;
  const shipped = k1Ships ? 'K1' : 'K0';
  const shippedP95 = k1Ships ? (k1 as number) : k0;
  if (shippedP95 >= LATENCY_CEILING_MS) {
    reasons.push(`규칙 4: ${shipped} p95 ${shippedP95}ms ≥ ${LATENCY_CEILING_MS}ms — 중단`);
    return { rule: 4, choice: 'stop', restateTarget: true, eligible, reasons };
  }
  reasons.push(`규칙 4: ${shipped} 유지, p95 ${shippedP95}ms < ${LATENCY_CEILING_MS}ms`);
  return { rule: 4, choice: shipped, restateTarget: true, eligible, reasons };
}

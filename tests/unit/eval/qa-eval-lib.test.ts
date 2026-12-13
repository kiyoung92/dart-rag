// P2-M5 M5-6 (PD-46·48·50): 평가 순수 로직 — 골든·라벨 검증, 정답 판정·순위 지표, 게이트, 네트워크·제공자 가드, 키워드 변형 선택 규칙
import { describe, expect, it, vi } from 'vitest';
import {
  EVAL_RCEPT_NO,
  EvalGuardError,
  GOLD_KEY_RE,
  LATENCY_CEILING_MS,
  LATENCY_TARGET_MS,
  MAX_DART_CALLS,
  P2M5_GOLDEN_SHA256,
  P8_PROBE,
  assertOllamaOnly,
  buildAllowedOrigins,
  chooseKeywordVariant,
  chunkCovers,
  compareRankings,
  firstHitRank,
  gates,
  hitAt,
  hitAtPrompt,
  isAllowedOrigin,
  makeGuardedFetch,
  mrr,
  newFetchCounter,
  parseGoldKey,
  parseGolden,
  parseLabels,
  percentile,
  pooledP95,
  sha256Hex,
  summarizeLatency,
  type AllowedOrigins,
  type ChunkSpan,
  type KeywordChoiceInput,
  type VariantRetrieval,
} from '../../../scripts/eval/eval-lib';

// ---------------------------------------------------------------------------
// 골든·라벨
// ---------------------------------------------------------------------------

const goldenText = JSON.stringify({
  questions: [
    { id: 'b01', q: '질문 하나' },
    { id: 'b02', q: '질문 둘' },
    { id: 'b03', q: '질문 셋' },
  ],
});
const goldenSha = sha256Hex(goldenText);

describe('parseGolden', () => {
  it('sha256 이 일치하면 질문 목록을 돌려준다 (대문자 해시도 허용)', () => {
    expect(parseGolden(goldenText, goldenSha)).toEqual([
      { id: 'b01', q: '질문 하나' },
      { id: 'b02', q: '질문 둘' },
      { id: 'b03', q: '질문 셋' },
    ]);
    expect(parseGolden(new TextEncoder().encode(goldenText), goldenSha.toUpperCase())).toHaveLength(
      3,
    );
  });

  it('sha256 이 다르면 EvalGuardError (한 글자만 달라도)', () => {
    expect(() => parseGolden(goldenText + ' ', goldenSha)).toThrow(EvalGuardError);
    expect(() => parseGolden(goldenText, P2M5_GOLDEN_SHA256)).toThrow(/sha256 불일치/);
  });

  it('id 중복·빈 질문·잘못된 id·빈 목록은 던진다', () => {
    const mk = (questions: unknown) => {
      const t = JSON.stringify({ questions });
      return () => parseGolden(t, sha256Hex(t));
    };
    expect(
      mk([
        { id: 'a', q: 'x' },
        { id: 'a', q: 'y' },
      ]),
    ).toThrow(/중복/);
    expect(mk([{ id: 'a', q: '' }])).toThrow();
    expect(mk([{ id: 'A B', q: 'x' }])).toThrow();
    expect(mk([])).toThrow();
  });

  it('고정 골든 해시 상수는 64자 소문자 16진수다', () => {
    expect(P2M5_GOLDEN_SHA256).toMatch(/^[0-9a-f]{64}$/);
  });
});

const golden = parseGolden(goldenText, goldenSha);
const labelsBase = () => ({
  v: 1,
  goldenSha256: goldenSha,
  rceptNo: EVAL_RCEPT_NO,
  labels: [
    { id: 'b01', status: 'answerable', gold: ['0:p00497', '1:p00012'] },
    { id: 'b02', status: 'absent', gold: [], searched: ['없는 말'] },
    { id: 'b03', status: 'answerable', gold: ['0:p00001'], note: '메모' },
  ],
});
const parse = (o: unknown) => parseLabels(JSON.stringify(o), golden, goldenSha);

describe('parseLabels', () => {
  it('올바른 라벨을 받아들인다', () => {
    const r = parse(labelsBase());
    expect(r.labels.map((l) => l.status)).toEqual(['answerable', 'absent', 'answerable']);
  });

  it.each([
    ['골든 해시 불일치', (o: ReturnType<typeof labelsBase>) => ({ ...o, goldenSha256: 'x' })],
    ['보고서 불일치', (o: ReturnType<typeof labelsBase>) => ({ ...o, rceptNo: '20260101000001' })],
    ['버전 불일치', (o: ReturnType<typeof labelsBase>) => ({ ...o, v: 2 })],
    [
      '골든에 없는 id',
      (o: ReturnType<typeof labelsBase>) => ({
        ...o,
        labels: [...o.labels, { id: 'zz', status: 'absent', gold: [] }],
      }),
    ],
    [
      'id 중복',
      (o: ReturnType<typeof labelsBase>) => ({ ...o, labels: [...o.labels, o.labels[0]] }),
    ],
    [
      '라벨 없는 골든 질문',
      (o: ReturnType<typeof labelsBase>) => ({ ...o, labels: o.labels.slice(0, 2) }),
    ],
    [
      'answerable 인데 정답 키 없음',
      (o: ReturnType<typeof labelsBase>) => ({
        ...o,
        labels: [{ id: 'b01', status: 'answerable', gold: [] }, o.labels[1], o.labels[2]],
      }),
    ],
    [
      'absent 인데 정답 키 있음',
      (o: ReturnType<typeof labelsBase>) => ({
        ...o,
        labels: [o.labels[0], { id: 'b02', status: 'absent', gold: ['0:p00001'] }, o.labels[2]],
      }),
    ],
    [
      '알 수 없는 status',
      (o: ReturnType<typeof labelsBase>) => ({
        ...o,
        labels: [{ id: 'b01', status: 'maybe', gold: ['0:p00001'] }, o.labels[1], o.labels[2]],
      }),
    ],
  ])('%s 는 던진다', (_name, mutate) => {
    expect(() => parse(mutate(labelsBase()))).toThrow();
  });

  it.each(['0:p497', 'a:p00001', '0:P00497', '0:p000001', '0-p00001', ':p00001', '0:p00001 '])(
    '정답 키 형식 오류 %j 는 던진다',
    (bad) => {
      const o = labelsBase();
      o.labels[0] = { id: 'b01', status: 'answerable', gold: [bad] };
      expect(() => parse(o)).toThrow(/형식 오류/);
    },
  );

  it('JSON 이 아니면 던진다', () => {
    expect(() => parseLabels('not json', golden, goldenSha)).toThrow();
  });
});

// ---------------------------------------------------------------------------
// 정답 판정과 순위 지표
// ---------------------------------------------------------------------------

describe('정답 키와 청크 포함 판정', () => {
  it('parseGoldKey: 파일 번호와 문단 번호를 푼다', () => {
    expect(parseGoldKey('0:p00497')).toEqual({ fileSeq: 0, paraId: 'p00497', seq: 497 });
    expect(parseGoldKey('12:p00001')).toEqual({ fileSeq: 12, paraId: 'p00001', seq: 1 });
    expect(() => parseGoldKey('0:p497')).toThrow();
    expect(GOLD_KEY_RE.test('3:p00010')).toBe(true);
  });

  const files = new Map([
    [0, 'a.xml'],
    [1, 'b.xml'],
  ]);
  const chunk = (o: Partial<ChunkSpan> = {}): ChunkSpan => ({
    chunkNo: 0,
    fileName: 'a.xml',
    startSeq: 10,
    endSeq: 20,
    ...o,
  });

  it('chunkCovers: 같은 파일이고 start ≤ seq ≤ end 일 때만 (경계 포함)', () => {
    expect(chunkCovers(chunk(), files, '0:p00010')).toBe(true);
    expect(chunkCovers(chunk(), files, '0:p00020')).toBe(true);
    expect(chunkCovers(chunk(), files, '0:p00015')).toBe(true);
    expect(chunkCovers(chunk(), files, '0:p00009')).toBe(false);
    expect(chunkCovers(chunk(), files, '0:p00021')).toBe(false);
  });

  it('chunkCovers: 다른 파일 이름이거나 파일 번호를 모르면 거짓이다 (seq 가 범위 안이어도)', () => {
    expect(chunkCovers(chunk(), files, '1:p00015')).toBe(false);
    expect(chunkCovers(chunk(), files, '5:p00015')).toBe(false);
    expect(chunkCovers(chunk({ fileName: 'b.xml' }), files, '1:p00015')).toBe(true);
  });

  const metas = new Map<number, ChunkSpan>([
    [7, chunk({ chunkNo: 7, startSeq: 0, endSeq: 4 })],
    [3, chunk({ chunkNo: 3, startSeq: 5, endSeq: 9 })],
    [9, chunk({ chunkNo: 9, startSeq: 10, endSeq: 14 })],
  ]);

  it('firstHitRank: 정답 키 중 하나를 덮는 첫 청크의 순위(1부터)를 준다', () => {
    expect(firstHitRank([7, 3, 9], metas, files, ['0:p00012'])).toBe(3);
    expect(firstHitRank([7, 3, 9], metas, files, ['0:p00012', '0:p00006'])).toBe(2); // any-of
    expect(firstHitRank([9, 3, 7], metas, files, ['0:p00001'])).toBe(3);
  });

  it('firstHitRank: 없으면 null, 목록에 없는 청크 번호는 건너뛰고, maxRank 밖은 null 이다', () => {
    expect(firstHitRank([7, 3], metas, files, ['0:p00012'])).toBeNull();
    expect(firstHitRank([100, 7], metas, files, ['0:p00001'])).toBe(2);
    expect(firstHitRank([7, 3, 9], metas, files, ['0:p00012'], 2)).toBeNull();
    expect(firstHitRank([7, 3, 9], metas, files, ['0:p00012'], 3)).toBe(3);
    expect(firstHitRank([], metas, files, ['0:p00001'])).toBeNull();
    expect(firstHitRank([7], metas, files, [])).toBeNull();
  });

  it('hitAt: 순위가 k 이하일 때만 참이다 (null 은 거짓)', () => {
    expect(hitAt(1, 5)).toBe(true);
    expect(hitAt(5, 5)).toBe(true);
    expect(hitAt(6, 5)).toBe(false);
    expect(hitAt(null, 50)).toBe(false);
  });

  it('mrr: 손으로 계산한 예 (1, 2, 없음, 4) → (1 + 0.5 + 0 + 0.25) / 4', () => {
    expect(mrr([1, 2, null, 4])).toBeCloseTo(1.75 / 4, 10);
    expect(mrr([])).toBe(0);
    expect(mrr([null, null])).toBe(0);
    expect(mrr([60], 50)).toBe(0); // maxRank 밖
    expect(mrr([50], 50)).toBeCloseTo(1 / 50, 10);
  });

  it('hitAtPrompt: 프롬프트에 들어간 문단 키 중 정답이 있을 때만 참이다', () => {
    const excerpts = [
      {
        paragraphs: [
          { fileSeq: 0, paraId: 'p00001' },
          { fileSeq: 0, paraId: 'p00002' },
        ],
      },
      { paragraphs: [{ fileSeq: 1, paraId: 'p00002' }] },
    ];
    expect(hitAtPrompt(excerpts, ['0:p00002'])).toBe(true);
    expect(hitAtPrompt(excerpts, ['1:p00002'])).toBe(true);
    expect(hitAtPrompt(excerpts, ['9:p00001', '1:p00002'])).toBe(true); // any-of
    expect(hitAtPrompt(excerpts, ['1:p00001'])).toBe(false); // 파일 번호가 다르면 다른 문단
    expect(hitAtPrompt([], ['0:p00001'])).toBe(false);
    expect(hitAtPrompt(excerpts, [])).toBe(false);
  });
});

describe('지연 통계', () => {
  it('percentile: 최근접 순위 (1..20 의 p95 = 19, p50 = 10, p100 = 20)', () => {
    const xs = Array.from({ length: 20 }, (_, i) => i + 1);
    expect(percentile(xs, 95)).toBe(19);
    expect(percentile(xs, 50)).toBe(10);
    expect(percentile(xs, 100)).toBe(20);
    expect(percentile([...xs].reverse(), 95)).toBe(19); // 입력 순서와 무관
    expect(percentile([5], 95)).toBe(5);
    expect(Number.isNaN(percentile([], 95))).toBe(true);
    expect(() => percentile(xs, 101)).toThrow(RangeError);
    expect(() => percentile(xs, -1)).toThrow(RangeError);
  });

  it('pooledP95: 질문별 표본을 합쳐서 구한다 (질문별 p95 의 평균이 아니다)', () => {
    const fast = Array.from({ length: 30 }, () => 10);
    const slow = Array.from({ length: 30 }, () => 300);
    // 합친 60개 중 상위 5% = 상위 3개 → p95 는 300
    expect(pooledP95([fast, slow])).toBe(300);
    expect(pooledP95([fast, fast])).toBe(10);
  });

  it('summarizeLatency: n·p50·p95·max (소수 첫째 자리)', () => {
    const r = summarizeLatency([1.04, 2.06, 3.14]);
    expect(r).toEqual({ n: 3, p50: 2.1, p95: 3.1, max: 3.1 });
  });

  it('compareRankings: 같음·자카드·top-12 겹침', () => {
    const a = [1, 2, 3, 4];
    expect(compareRankings(a, [1, 2, 3, 4])).toEqual({ equal: true, jaccard50: 1, overlap12: 4 });
    expect(compareRankings(a, [2, 1, 3, 4])).toMatchObject({ equal: false, jaccard50: 1 });
    expect(compareRankings(a, [3, 4, 5, 6])).toEqual({
      equal: false,
      jaccard50: 0.333,
      overlap12: 2,
    });
    expect(compareRankings([], [])).toEqual({ equal: true, jaccard50: 1, overlap12: 0 });
  });
});

// ---------------------------------------------------------------------------
// 게이트
// ---------------------------------------------------------------------------

describe('gates (P2-25, PD-48)', () => {
  it('n = 9 는 판정 불가(null)이고 필요 수는 올림 계산이다', () => {
    const g = gates(9, 9, 9);
    expect(g).toMatchObject({ n: 9, assessable: false, retrievalNeed: 8, answerNeed: 7 });
    expect(g.retrievalPass).toBeNull();
    expect(g.answerPass).toBeNull();
  });

  it('n = 10: 검색 8, 답변 7 (0.7·10 이 부동소수 오차로 8 이 되지 않는다)', () => {
    expect(gates(10, 8, 7)).toMatchObject({
      assessable: true,
      retrievalNeed: 8,
      answerNeed: 7,
      retrievalPass: true,
      answerPass: true,
    });
    expect(gates(10, 7, 6)).toMatchObject({ retrievalPass: false, answerPass: false });
    expect(gates(10, 8, 6)).toMatchObject({ retrievalPass: true, answerPass: false });
    expect(gates(10, 7, 7)).toMatchObject({ retrievalPass: false, answerPass: true });
  });

  it('n = 14: 검색 ceil(11.2) = 12, 답변 ceil(9.8) = 10', () => {
    expect(gates(14, 12, 10)).toMatchObject({
      retrievalNeed: 12,
      answerNeed: 10,
      retrievalPass: true,
      answerPass: true,
    });
    expect(gates(14, 11, 9)).toMatchObject({ retrievalPass: false, answerPass: false });
  });

  it('입력 수치를 그대로 돌려주고, 잘못된 n 은 던진다', () => {
    expect(gates(12, 3, 4)).toMatchObject({ retrievalHits: 3, answerReadies: 4 });
    expect(() => gates(-1, 0, 0)).toThrow(RangeError);
    expect(() => gates(1.5, 0, 0)).toThrow(RangeError);
    expect(gates(0, 0, 0).assessable).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 네트워크 가드
// ---------------------------------------------------------------------------

describe('네트워크 가드', () => {
  const OLLAMA = 'http://localhost:11434';
  const DART = 'https://opendart.fss.or.kr';
  const allowedIndex = buildAllowedOrigins({
    ollamaBaseUrl: `${OLLAMA}/`,
    dartBaseUrl: `${DART}/api`,
    allowDart: true,
  });
  const allowedNoDart = buildAllowedOrigins({
    ollamaBaseUrl: OLLAMA,
    dartBaseUrl: DART,
    allowDart: false,
  });

  it('buildAllowedOrigins: Ollama 는 localhost·127.0.0.1 만, OpenDART 는 index 단계에서만', () => {
    expect(allowedIndex).toEqual({ ollama: OLLAMA, dart: DART });
    expect(allowedNoDart).toEqual({ ollama: OLLAMA, dart: null });
    expect(
      buildAllowedOrigins({
        ollamaBaseUrl: 'http://127.0.0.1:11434',
        dartBaseUrl: DART,
        allowDart: false,
      }).ollama,
    ).toBe('http://127.0.0.1:11434');
    for (const remote of [
      'http://ollama.example.com:11434',
      'http://192.168.0.5:11434',
      'http://0.0.0.0:11434',
    ]) {
      expect(() =>
        buildAllowedOrigins({ ollamaBaseUrl: remote, dartBaseUrl: DART, allowDart: false }),
      ).toThrow(EvalGuardError);
    }
  });

  it('isAllowedOrigin: 정확히 같은 origin 만 허용하고 닮은 origin·잘못된 URL 은 막는다', () => {
    expect(isAllowedOrigin(`${OLLAMA}/api/embed`, allowedIndex)).toBe('ollama');
    expect(isAllowedOrigin(new URL(`${DART}/api/list.json?x=1`), allowedIndex)).toBe('dart');
    for (const bad of [
      'http://localhost:11435/api/embed', // 포트가 다름
      'https://localhost:11434/api/embed', // 스킴이 다름
      'http://localhost:11434.evil.com/x',
      'http://localhost:11434@evil.com/x', // userinfo 속임수
      'https://api.anthropic.com/v1/messages',
      'https://api.openai.com/v1/responses',
      'http://opendart.fss.or.kr/api/list.json',
      'not a url',
      '',
    ]) {
      expect(isAllowedOrigin(bad, allowedIndex), bad).toBeNull();
    }
  });

  it('isAllowedOrigin: OpenDART 는 허용 목록에 없으면(index 외 단계) 막는다', () => {
    expect(isAllowedOrigin(`${DART}/api/list.json`, allowedNoDart)).toBeNull();
    expect(isAllowedOrigin(`${OLLAMA}/api/tags`, allowedNoDart)).toBe('ollama');
  });

  it('isAllowedOrigin: 허용 목록의 Ollama origin 이 원격이어도 통과시키지 않는다 (이중 방어)', () => {
    const forged: AllowedOrigins = { ollama: 'http://ollama.example.com:11434', dart: null };
    expect(isAllowedOrigin('http://ollama.example.com:11434/api/embed', forged)).toBeNull();
  });

  const makeFetch = () => vi.fn(async () => new Response('ok'));

  it('makeGuardedFetch: 허용 origin 은 기본 fetch 로 넘기고 종류별로 센다', async () => {
    const base = makeFetch();
    const counter = newFetchCounter();
    const f = makeGuardedFetch(base as unknown as typeof fetch, allowedIndex, counter);
    await f(`${OLLAMA}/api/embed`, { method: 'POST' });
    await f(new URL(`${OLLAMA}/api/ps`));
    await f(new Request(`${DART}/api/list.json`));
    expect(base).toHaveBeenCalledTimes(3);
    expect(counter).toEqual({ dart: 1, ollama: 2, blocked: 0 });
  });

  // P2-M5 보안 리뷰 LOW 2: 허용된 호출도 redirect: 'error' 로 보내 3xx 로 허용 origin 밖에 가지 못하게 한다
  it("makeGuardedFetch: 기본 fetch 에는 항상 redirect: 'error' 가 전달된다 (init 이 없어도)", async () => {
    const base = makeFetch();
    const f = makeGuardedFetch(base as unknown as typeof fetch, allowedIndex, newFetchCounter());
    await f(`${OLLAMA}/api/embed`);
    const calls = base.mock.calls as unknown as Array<[unknown, RequestInit | undefined]>;
    expect(calls[0]![1]).toMatchObject({ redirect: 'error' });
  });

  it("makeGuardedFetch: 호출자가 redirect: 'follow'·'manual' 을 줘도 'error' 로 덮어쓰고 나머지 init 은 그대로 둔다", async () => {
    const base = makeFetch();
    const f = makeGuardedFetch(base as unknown as typeof fetch, allowedIndex, newFetchCounter());
    const body = JSON.stringify({ input: 'x' });
    const signal = new AbortController().signal;
    for (const redirect of ['follow', 'manual'] as const) {
      await f(`${DART}/api/list.json`, { method: 'POST', body, signal, redirect });
    }
    const calls = base.mock.calls as unknown as Array<[unknown, RequestInit]>;
    expect(calls).toHaveLength(2);
    for (const [input, init] of calls) {
      expect(String(input)).toBe(`${DART}/api/list.json`);
      expect(init.redirect).toBe('error');
      expect(init.method).toBe('POST');
      expect(init.body).toBe(body);
      expect(init.signal).toBe(signal);
    }
  });

  it("makeGuardedFetch: Request·URL 입력에서도 redirect: 'error' 가 전달된다", async () => {
    const base = makeFetch();
    const f = makeGuardedFetch(base as unknown as typeof fetch, allowedIndex, newFetchCounter());
    await f(new URL(`${OLLAMA}/api/ps`), { redirect: 'follow' });
    await f(new Request(`${OLLAMA}/api/tags`), { redirect: 'follow' });
    const calls = base.mock.calls as unknown as Array<[unknown, RequestInit]>;
    expect(calls.map(([, init]) => init.redirect)).toEqual(['error', 'error']);
  });

  it('makeGuardedFetch: 허용되지 않은 origin 은 호출 전에 EvalGuardError 로 거절하고 센다 (기본 fetch 호출 없음)', async () => {
    const base = makeFetch();
    const counter = newFetchCounter();
    const f = makeGuardedFetch(base as unknown as typeof fetch, allowedIndex, counter);
    await expect(f('https://api.anthropic.com/v1/messages')).rejects.toBeInstanceOf(EvalGuardError);
    await expect(f(new Request('https://api.openai.com/v1/responses'))).rejects.toBeInstanceOf(
      EvalGuardError,
    );
    await expect(f('http://ollama.example.com:11434/api/embed')).rejects.toBeInstanceOf(
      EvalGuardError,
    );
    expect(base).not.toHaveBeenCalled();
    expect(counter).toEqual({ dart: 0, ollama: 0, blocked: 3 });
  });

  it('makeGuardedFetch: index 외 단계(허용 목록에 OpenDART 없음)에서는 OpenDART 도 막는다', async () => {
    const base = makeFetch();
    const counter = newFetchCounter();
    const f = makeGuardedFetch(base as unknown as typeof fetch, allowedNoDart, counter);
    await expect(f(`${DART}/api/list.json`)).rejects.toBeInstanceOf(EvalGuardError);
    expect(base).not.toHaveBeenCalled();
    expect(counter.dart).toBe(0);
    expect(counter.blocked).toBe(1);
  });

  it('makeGuardedFetch: OpenDART 상한(기본 3회)을 넘는 호출은 막고, 상한 안의 호출은 모두 통과한다', async () => {
    expect(MAX_DART_CALLS).toBe(3);
    const base = makeFetch();
    const counter = newFetchCounter();
    const f = makeGuardedFetch(base as unknown as typeof fetch, allowedIndex, counter);
    for (let i = 0; i < MAX_DART_CALLS; i++) await f(`${DART}/api/list.json`);
    await expect(f(`${DART}/api/document.xml`)).rejects.toThrow(/상한/);
    expect(base).toHaveBeenCalledTimes(MAX_DART_CALLS);
    expect(counter).toEqual({ dart: MAX_DART_CALLS, ollama: 0, blocked: 1 });
    // 상한은 OpenDART 에만 적용된다
    await f(`${OLLAMA}/api/embed`);
    expect(counter.ollama).toBe(1);
  });

  it('makeGuardedFetch: 상한을 인자로 줄 수 있다 (0 이면 첫 호출부터 막는다)', async () => {
    const base = makeFetch();
    const counter = newFetchCounter();
    const f = makeGuardedFetch(base as unknown as typeof fetch, allowedIndex, counter, 0);
    await expect(f(`${DART}/api/list.json`)).rejects.toBeInstanceOf(EvalGuardError);
    expect(base).not.toHaveBeenCalled();
  });
});

describe('assertOllamaOnly (제공자 가드)', () => {
  it('ollama + qwen3:8b 만 통과한다', () => {
    expect(() => assertOllamaOnly({ provider: 'ollama', model: 'qwen3:8b' })).not.toThrow();
  });

  it.each([
    ['anthropic', 'claude-sonnet-4-5'],
    ['openai', 'gpt-5'],
    ['mock', 'mock'],
    ['ollama', 'qwen3:14b'],
    ['ollama', 'qwen3:8b-q4'],
    ['ollama', ''],
    ['Ollama', 'qwen3:8b'],
    ['', 'qwen3:8b'],
  ])('%s / %s 는 EvalGuardError', (provider, model) => {
    expect(() => assertOllamaOnly({ provider, model })).toThrow(EvalGuardError);
  });
});

// ---------------------------------------------------------------------------
// 키워드 다리 선택 규칙 (PD-50)
// ---------------------------------------------------------------------------

const ret = (hit: number, m: number, k10: number): VariantRetrieval => ({
  hybridHitAtPrompt: hit,
  hybridMrr: m,
  keywordHitAt10: k10,
});
const baseRet = ret(10, 0.5, 8);

/** 규칙 3 까지 가도록 K0·K1 이 모두 목표 밖인 입력을 만든다 */
const rule3 = (over: Partial<KeywordChoiceInput> = {}): KeywordChoiceInput => ({
  measure: {
    K0: { pooledP95: 265 },
    K1: { pooledP95: 1448 },
    K3: { pooledP95: 928 },
    K4: { pooledP95: 296 },
    K5: { pooledP95: 25 },
  },
  k1EqualsK0: false,
  retrieval: { K0: baseRet, K3: ret(10, 0.5, 8), K4: ret(10, 0.5, 8), K5: ret(10, 0.5, 8) },
  ...over,
});

describe('chooseKeywordVariant (PD-50 규칙 1~4)', () => {
  it('상수: 목표 200ms, 규칙 4 상한 1000ms', () => {
    expect(LATENCY_TARGET_MS).toBe(200);
    expect(LATENCY_CEILING_MS).toBe(1000);
    expect(P8_PROBE).toHaveLength(8);
  });

  it('규칙 1: K0 p95 < 200 이면 SQL 변경 없음 (검색 결과가 없어도 판정)', () => {
    const r = chooseKeywordVariant({ measure: { K0: { pooledP95: 199.9 } }, k1EqualsK0: false });
    expect(r).toMatchObject({ rule: 1, choice: 'none', restateTarget: false });
  });

  it('규칙 1 경계: K0 p95 가 정확히 200 이면 규칙 1 이 아니다', () => {
    const r = chooseKeywordVariant({ measure: { K0: { pooledP95: 200 } }, k1EqualsK0: false });
    expect(r.rule).not.toBe(1);
  });

  it('규칙 2: K1 p95 < 200 이고 K1 = K0 이면 K1', () => {
    const r = chooseKeywordVariant({
      measure: { K0: { pooledP95: 265 }, K1: { pooledP95: 150 } },
      k1EqualsK0: true,
    });
    expect(r).toMatchObject({ rule: 2, choice: 'K1', restateTarget: false });
  });

  it('규칙 2: K1 이 빨라도 K0 와 다르거나 200 이상이면 규칙 2 가 아니다', () => {
    const notEqual = chooseKeywordVariant({
      measure: { K0: { pooledP95: 265 }, K1: { pooledP95: 150 } },
      k1EqualsK0: false,
    });
    expect(notEqual.rule).toBe(4);
    const slow = chooseKeywordVariant({
      measure: { K0: { pooledP95: 265 }, K1: { pooledP95: 200 } },
      k1EqualsK0: true,
    });
    expect(slow.rule).not.toBe(2);
  });

  it('규칙 3: 지연이 목표 안에 든 변형만 후보 — K3·K4 가 느리면 K5 가 선택된다', () => {
    const r = chooseKeywordVariant(rule3());
    expect(r).toMatchObject({ rule: 3, choice: 'K5', restateTarget: false });
    expect(r.eligible).toEqual(['K5']);
  });

  it('선호 순서 K3 > K5 > K4: 모두 후보이면 K3, K3 가 없으면 K5, K5 도 없으면 K4', () => {
    const fast = {
      measure: {
        K0: { pooledP95: 265 },
        K1: { pooledP95: 1448 },
        K3: { pooledP95: 150 },
        K4: { pooledP95: 120 },
        K5: { pooledP95: 25 },
      },
    };
    expect(chooseKeywordVariant(rule3(fast))).toMatchObject({ rule: 3, choice: 'K3' });
    expect(chooseKeywordVariant(rule3(fast)).eligible).toEqual(['K3', 'K5', 'K4']);
    // K3 의 검색 품질이 떨어져 탈락 → K5
    const noK3 = rule3({
      ...fast,
      retrieval: { K0: baseRet, K3: ret(9, 0.5, 8), K4: ret(10, 0.5, 8), K5: ret(10, 0.5, 8) },
    });
    expect(chooseKeywordVariant(noK3).choice).toBe('K5');
    // K3·K5 모두 탈락 → K4
    const onlyK4 = rule3({
      ...fast,
      retrieval: { K0: baseRet, K3: ret(9, 0.5, 8), K4: ret(10, 0.5, 8), K5: ret(9, 0.5, 8) },
    });
    expect(chooseKeywordVariant(onlyK4).choice).toBe('K4');
  });

  it('예외: K5 의 hit@prompt 가 K3 보다 2 이상 높으면 K5, 1 만 높으면 K3', () => {
    const fast = {
      measure: {
        K0: { pooledP95: 265 },
        K1: { pooledP95: 1448 },
        K3: { pooledP95: 150 },
        K4: { pooledP95: 296 },
        K5: { pooledP95: 25 },
      },
    };
    const plus2 = rule3({
      ...fast,
      retrieval: { K0: baseRet, K3: ret(10, 0.5, 8), K5: ret(12, 0.5, 8) },
    });
    expect(chooseKeywordVariant(plus2)).toMatchObject({ rule: 3, choice: 'K5' });
    const plus1 = rule3({
      ...fast,
      retrieval: { K0: baseRet, K3: ret(10, 0.5, 8), K5: ret(11, 0.5, 8) },
    });
    expect(chooseKeywordVariant(plus1)).toMatchObject({ rule: 3, choice: 'K3' });
  });

  it('조건 (b): 하이브리드 hit@prompt 가 K0 보다 낮으면 탈락, 같으면 통과', () => {
    expect(
      chooseKeywordVariant(rule3({ retrieval: { K0: baseRet, K5: ret(9, 0.5, 8) } })).rule,
    ).toBe(4);
    expect(
      chooseKeywordVariant(rule3({ retrieval: { K0: baseRet, K5: ret(10, 0.5, 8) } })).choice,
    ).toBe('K5');
  });

  it('조건 (c): MRR 이 K0 − 0.05 이상이면 통과, 미만이면 탈락', () => {
    expect(
      chooseKeywordVariant(rule3({ retrieval: { K0: baseRet, K5: ret(10, 0.45, 8) } })).choice,
    ).toBe('K5');
    expect(
      chooseKeywordVariant(rule3({ retrieval: { K0: baseRet, K5: ret(10, 0.449, 8) } })).rule,
    ).toBe(4);
  });

  it('조건 (d): 키워드 단독 hit@10 이 K0 − 1 이상이면 통과, 미만이면 탈락', () => {
    expect(
      chooseKeywordVariant(rule3({ retrieval: { K0: baseRet, K5: ret(10, 0.5, 7) } })).choice,
    ).toBe('K5');
    expect(
      chooseKeywordVariant(rule3({ retrieval: { K0: baseRet, K5: ret(10, 0.5, 6) } })).rule,
    ).toBe(4);
  });

  it('조건 (a) 경계: p95 가 정확히 200 이면 탈락', () => {
    const r = chooseKeywordVariant(
      rule3({
        measure: {
          K0: { pooledP95: 265 },
          K1: { pooledP95: 1448 },
          K5: { pooledP95: 200 },
        },
        retrieval: { K0: baseRet, K5: ret(10, 0.5, 8) },
      }),
    );
    expect(r.rule).toBe(4);
  });

  it('규칙 4: 후보가 없고 K1 이 K0 보다 빠르면서 같으면 K1 + 목표 재정의, 아니면 K0 유지 + 목표 재정의', () => {
    const k1Faster = chooseKeywordVariant({
      measure: { K0: { pooledP95: 265 }, K1: { pooledP95: 240 } },
      k1EqualsK0: true,
      retrieval: { K0: baseRet },
    });
    expect(k1Faster).toMatchObject({ rule: 4, choice: 'K1', restateTarget: true });
    // 이 데이터의 실제 결과: K1 이 느리고 달라서 K0 유지
    const keep = chooseKeywordVariant(
      rule3({ retrieval: { K0: baseRet, K3: ret(0, 0, 0), K4: ret(0, 0, 0), K5: ret(0, 0, 0) } }),
    );
    expect(keep).toMatchObject({ rule: 4, choice: 'K0', restateTarget: true, eligible: [] });
    // K1 이 K0 보다 빨라도 달라서 채택하지 않는다
    const k1Differs = chooseKeywordVariant({
      measure: { K0: { pooledP95: 265 }, K1: { pooledP95: 240 } },
      k1EqualsK0: false,
      retrieval: { K0: baseRet },
    });
    expect(k1Differs).toMatchObject({ rule: 4, choice: 'K0' });
  });

  it('규칙 4 상한: 남는 다리의 p95 가 1000ms 이상이면 stop (정확히 1000 도 stop, 999 는 유지)', () => {
    const stop = chooseKeywordVariant({
      measure: { K0: { pooledP95: 1000 } },
      k1EqualsK0: false,
      retrieval: { K0: baseRet },
    });
    expect(stop).toMatchObject({ rule: 4, choice: 'stop', restateTarget: true });
    const keep = chooseKeywordVariant({
      measure: { K0: { pooledP95: 999 } },
      k1EqualsK0: false,
      retrieval: { K0: baseRet },
    });
    expect(keep).toMatchObject({ rule: 4, choice: 'K0' });
  });

  it('검색 결과(retrieval)가 없으면 규칙 3 은 판정할 수 없어 규칙 4 로 가고 이유를 남긴다', () => {
    const r = chooseKeywordVariant({
      measure: { K0: { pooledP95: 265 }, K5: { pooledP95: 25 } },
      k1EqualsK0: false,
    });
    expect(r).toMatchObject({ rule: 4, choice: 'K0' });
    expect(r.reasons.join('\n')).toContain('판정 불가');
  });

  it('변형의 측정·검색 결과가 빠져 있으면 그 변형은 후보가 아니다', () => {
    const r = chooseKeywordVariant({
      measure: { K0: { pooledP95: 265 }, K5: { pooledP95: 25 } },
      k1EqualsK0: false,
      retrieval: { K0: baseRet }, // K5 검색 결과 없음
    });
    expect(r.eligible).toEqual([]);
    expect(r.rule).toBe(4);
  });
});

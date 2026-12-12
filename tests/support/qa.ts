// P2-M3 사업보고서 Q&A 통합 테스트 하네스: 질의 가능한(ready) 보고서 시드(문단·청크·결정적 임베딩),
// 가짜 임베딩 서버(FakeFetch) + 주입한 generate 가짜 + 실제 핸들러(createHandlers) + 실제 작업 큐.
// 실제 Ollama·LLM 제공자·OpenDART 호출은 없다: 임베딩은 FakeFetch(/api/embed 만 등록), 생성은 주입한 generate 또는 mock 제공자.
import { eq, sql } from 'drizzle-orm';
import { processNextJob, queuesForLane, type HandlerRegistry } from '@/core/jobs/runner';
import type { EmbedFn } from '@/core/llm/embed-ollama';
import { markWorkerProcess } from '@/core/llm/runtime';
import type { LlmWorkerDeps, StructuredGenerateFn } from '@/core/llm/types';
import { runQaAnswer, type QaAnswerContext, type QaWorkerConfig } from '@/core/qa/answer';
import type { Db } from '@/db/client';
import { documentFile, documentParagraph } from '@/db/schema/documents';
import { qaAnswer, qaQuestion } from '@/db/schema/qa';
import { report, reportChunk } from '@/db/schema/reports';
import { citation, llmCall } from '@/db/schema/summaries';
import { createQaQuestion, normalizeQuestion } from '@/server/qa';
import { createHandlers } from '@/worker/handlers';
import { createCapturedLogger, type CapturedLogger } from './capture-logger';
import type { FakeClock } from './clock';
import { createDartHarness } from './dart-client';
import { createEmbedFake, fakeVector, type EmbedFake } from './embed-fixtures';
import { makeLlmDeps } from './llm-fixtures';
import { seedIndexableReport } from './report-index';
import { REPORT_START } from './reports';

export { REPORT_START, fakeVector };

export const QA_CFG: QaWorkerConfig = {
  envProvider: 'mock',
  dailyCap: 50,
  maxInputChars: 30_000,
  maxOutputTokens: 2000,
  timeoutMs: 300_000,
  ollamaNumCtx: 32_768,
  anthropicEffort: 'medium',
  anthropicServerFallbacks: false,
  embedModel: 'bge-m3',
};

export interface QaParagraphSpec {
  text: string;
  kind?: 'heading' | 'para' | 'table_row';
}
export interface QaFileSpec {
  fileName: string;
  paragraphs: QaParagraphSpec[];
}
export interface QaChunkSpec {
  fileName?: string;
  startSeq: number;
  endSeq: number;
  headingPath?: string[];
  tableContext?: string | null;
  /** 생략하면 [startSeq, endSeq] 문단 텍스트를 줄바꿈으로 이은 값 */
  body?: string;
  /** 임베딩 입력 문자열 (생략하면 body). 질문과 같은 문자열이면 코사인 거리 0 */
  embedText?: string;
  /** false 면 임베딩 없음 (기본 true) */
  embedded?: boolean;
  embedModel?: string;
}

/** 기본 보고서 본문: 인용 가능한 알려진 구절이 들어 있다 */
export const DEFAULT_QA_FILES: QaFileSpec[] = [
  {
    fileName: 'main.xml',
    paragraphs: [
      { kind: 'heading', text: 'II. 사업의 내용' },
      { text: '반도체 부문 매출액은 35,000,016,135원으로 전년 대비 증가했습니다.' },
      { text: '당사의 영업이익률은 12.50% 입니다.' },
      { kind: 'table_row', text: '구분 | 2025 | 2024' },
      { kind: 'table_row', text: '매출액 | 1,234 | 1,100' },
      { text: '인공지능 반도체 수요가 증가하고 있습니다.' },
    ],
  },
  {
    fileName: 'attach.xml',
    paragraphs: [{ text: '첨부 문서에는 지배구조에 관한 설명이 있습니다.' }],
  },
];

/** 기본 보고서에서 인용할 수 있는 구절 (문단 안 부분 문자열) */
export const Q_REVENUE = '반도체 부문 매출액은 35,000,016,135원으로';
export const Q_MARGIN = '당사의 영업이익률은 12.50% 입니다';
export const Q_TABLE = '매출액 | 1,234 | 1,100';
export const Q_FABRICATED = '존재하지 않는 조작된 인용 구절입니다';

export interface SeedQaReportOptions {
  rceptNo?: string;
  fiscalPeriod?: string;
  corpCode?: string;
  files?: QaFileSpec[];
  /** 'per-paragraph' (기본): 문단마다 청크 1개. 배열이면 그대로 */
  chunks?: 'per-paragraph' | QaChunkSpec[];
  indexStatus?: 'ready' | 'queued' | 'indexing' | 'failed' | 'waiting_source';
  isCurrent?: boolean;
  embedModel?: string | null;
}

export interface SeededQaReport {
  reportId: number;
  rceptNo: string;
  files: QaFileSpec[];
  /** 시드한 청크 수 */
  chunkCount: number;
}

/** seq 로 문단 텍스트를 찾는다 */
function paragraphsOf(file: QaFileSpec, from: number, to: number): string[] {
  return file.paragraphs.slice(from, to + 1).map((p) => p.text);
}

/**
 * 질의 가능한 보고서 1건: 공시·원문·파일·문단·청크(결정적 임베딩)·report(ready 메타데이터).
 * 여러 번 부르면 접수번호·사업연도를 다르게 줘야 한다
 */
export async function seedQaReport(
  db: Db,
  clock: FakeClock,
  o: SeedQaReportOptions = {},
): Promise<SeededQaReport> {
  const files = o.files ?? DEFAULT_QA_FILES;
  const isCurrent = o.isCurrent ?? true;
  const seeded = await seedIndexableReport(db, clock, {
    ...(o.rceptNo ? { rceptNo: o.rceptNo } : {}),
    ...(o.fiscalPeriod ? { fiscalPeriod: o.fiscalPeriod } : {}),
    ...(o.corpCode ? { corpCode: o.corpCode } : {}),
    files: {},
    isCurrent,
    indexStatus: 'queued',
  });
  const { rceptNo, reportId } = seeded;
  for (const [seq, f] of files.entries()) {
    await db.insert(documentFile).values({
      rceptNo,
      fileName: f.fileName,
      seq,
      encoding: 'utf-8',
      textSha256: 'a'.repeat(64),
      charCount: f.paragraphs.reduce((n, p) => n + p.text.length + 1, 0),
    });
    let offset = 0;
    await db.insert(documentParagraph).values(
      f.paragraphs.map((p, i) => {
        const start = offset;
        offset += p.text.length + 1;
        return {
          rceptNo,
          fileName: f.fileName,
          paraId: `p${String(i).padStart(5, '0')}`,
          seq: i,
          kind: p.kind ?? 'para',
          text: p.text,
          charStart: start,
          charEnd: start + p.text.length,
        };
      }),
    );
  }

  const chunkSpecs: QaChunkSpec[] =
    o.chunks && o.chunks !== 'per-paragraph'
      ? o.chunks
      : files.flatMap((f) => {
          let heading: string[] = [];
          return f.paragraphs.map((p, i) => {
            if (p.kind === 'heading') heading = [p.text];
            return {
              fileName: f.fileName,
              startSeq: i,
              endSeq: i,
              headingPath: heading,
            } satisfies QaChunkSpec;
          });
        });
  const embedModel = o.embedModel === undefined ? 'bge-m3' : o.embedModel;
  for (const [chunkNo, c] of chunkSpecs.entries()) {
    const fileName = c.fileName ?? files[0]!.fileName;
    const file = files.find((f) => f.fileName === fileName)!;
    const body = c.body ?? paragraphsOf(file, c.startSeq, c.endSeq).join('\n');
    const embedded = c.embedded !== false;
    await db.insert(reportChunk).values({
      reportId,
      chunkNo,
      fileName,
      startSeq: c.startSeq,
      endSeq: c.endSeq,
      headingPath: c.headingPath ?? [],
      tableContext: c.tableContext ?? null,
      body,
      embedding: embedded ? fakeVector(c.embedText ?? body) : null,
      embeddingModel: embedded ? (c.embedModel ?? embedModel ?? 'bge-m3') : null,
      embeddedAt: embedded ? clock.now() : null,
    });
  }
  await db
    .update(report)
    .set({
      indexStatus: o.indexStatus ?? 'ready',
      chunkCount: chunkSpecs.length,
      chunkerVersion: 1,
      embedModel,
      indexedAt: embedModel === null ? null : clock.now(),
    })
    .where(eq(report.id, reportId));
  return { reportId, rceptNo, files, chunkCount: chunkSpecs.length };
}

// --- generate 출력 빌더 ---------------------------------------------------------

export const qaJson = (
  statements: Array<{ text: string; quotes: string[] }>,
  answerable = true,
): string => JSON.stringify({ answerable, statements });

export const validQaOutput = () =>
  qaJson([
    { text: '반도체 부문 매출액은 약 35,000억 원이다', quotes: [Q_REVENUE] },
    { text: '영업이익률은 12.5% 이다', quotes: [Q_MARGIN] },
  ]);

// --- 하네스 ---------------------------------------------------------------

export interface QaHarnessOptions {
  db: Db;
  clock: FakeClock;
  /** 주입할 generate (생략하면 실제 디스패처: mock 제공자만 외부 호출이 없다) */
  generate?: StructuredGenerateFn;
  /** 임베딩 가짜 서버 (생략 시 결정적 벡터를 돌려주는 기본 서버) */
  embedFake?: EmbedFake;
  /** 임베딩 함수 주입 (생략 시 실제 embedOllama + FakeFetch) */
  embed?: EmbedFn;
  cfg?: Partial<QaWorkerConfig>;
  llm?: Parameters<typeof makeLlmDeps>[0];
}

export interface QaHarness {
  db: Db;
  clock: FakeClock;
  embedFake: EmbedFake;
  captured: CapturedLogger;
  handlers: HandlerRegistry;
  llmDeps: LlmWorkerDeps;
  cfg: QaWorkerConfig;
  /** 질문 등록 (실제 서비스 createQaQuestion: 질문 행 + qa.answer 작업 + 감사 기록) */
  ask(
    reportId: number,
    question: string,
    envProvider?: QaWorkerConfig['envProvider'],
  ): Promise<number>;
  /** llm 레인 작업 1건 처리 */
  run(signal?: AbortSignal): ReturnType<typeof processNextJob>;
  /** llm 레인 작업을 모두 처리한다 (처리한 건수) */
  drain(max?: number): Promise<number>;
  /** 작업 큐를 거치지 않고 runQaAnswer 를 직접 부른다 */
  runDirect(
    questionId: number,
    over?: Partial<Omit<QaAnswerContext, 'db' | 'cfg'>> & { cfg?: Partial<QaWorkerConfig> },
  ): ReturnType<typeof runQaAnswer>;
  /** /api/embed 로 나간 호출 수 */
  embedCalls(): number;
}

export function createQaHarness(opts: QaHarnessOptions): QaHarness {
  const { db, clock } = opts;
  // embedOllama 가 워커 프로세스만 허용한다 (테스트 프로세스를 워커로 표시)
  markWorkerProcess();
  const embedFake = opts.embedFake ?? createEmbedFake();
  // fetch 는 /api/embed 만 등록된 가짜다: 그 밖의 URL 로 나가면 즉시 오류 (의도치 않은 외부 호출 차단)
  const llm = makeLlmDeps({ fetchImpl: embedFake.fetch, ...opts.llm });
  const captured = createCapturedLogger();
  const cfg: QaWorkerConfig = { ...QA_CFG, ...opts.cfg };
  const handlers = createHandlers({
    db,
    client: createDartHarness({ db }).client,
    llm: llm.deps,
    qa: {
      ...cfg,
      ...(opts.generate ? { generate: opts.generate } : {}),
      ...(opts.embed ? { embed: opts.embed } : {}),
    },
  });
  const runnerDeps = { db, clock, logger: captured.logger, workerId: 'test-qa', handlers };
  const run: QaHarness['run'] = (signal) =>
    processNextJob(runnerDeps, queuesForLane('llm', handlers), signal);
  return {
    db,
    clock,
    embedFake,
    captured,
    handlers,
    llmDeps: llm.deps,
    cfg,
    async ask(reportId, question, envProvider = cfg.envProvider) {
      const normalized = normalizeQuestion(question);
      if (normalized === null) throw new Error('질문 형식 오류 (테스트 입력)');
      const r = await createQaQuestion(
        db,
        clock.now(),
        'admin',
        { reportId, question: normalized },
        envProvider,
      );
      if (r.kind !== 'enqueued') throw new Error(`질문 등록 실패: ${r.kind}`);
      return r.questionId;
    },
    run,
    async drain(max = 20) {
      let n = 0;
      for (let i = 0; i < max; i++) {
        if ((await run()) === 'idle') return n;
        n++;
      }
      throw new Error('drain: 작업이 끝나지 않습니다');
    },
    runDirect(questionId, over = {}) {
      const { cfg: cfgOver, ...rest } = over;
      return runQaAnswer(
        {
          db,
          llm: llm.deps,
          generate: opts.generate,
          embed: opts.embed,
          clock,
          logger: captured.logger,
          ...rest,
          cfg: { ...cfg, ...cfgOver },
        },
        questionId,
      );
    },
    embedCalls: () => embedFake.embedCalls().length,
  };
}

// --- 조회 헬퍼 ---------------------------------------------------------------

export const questionOf = async (db: Db, id: number) =>
  (await db.select().from(qaQuestion).where(eq(qaQuestion.id, id)))[0];
export const questionsOf = (db: Db) => db.select().from(qaQuestion).orderBy(qaQuestion.id);
export const answersOf = (db: Db, questionId: number) =>
  db.select().from(qaAnswer).where(eq(qaAnswer.questionId, questionId)).orderBy(qaAnswer.seq);
export const qaCallsOf = (db: Db) =>
  db.select().from(llmCall).where(eq(llmCall.purpose, 'qa_answer')).orderBy(llmCall.id);
export const allCallsOf = (db: Db) => db.select().from(llmCall).orderBy(llmCall.id);
export const qaCitationsOf = (db: Db) =>
  db.select().from(citation).where(eq(citation.ownerType, 'qa_answer')).orderBy(citation.id);
export const countRows = async (db: Db, table: string, where = 'true'): Promise<number> => {
  const res = await db.execute(sql.raw(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`));
  return Number((res.rows[0] as { n: number }).n);
};

/** 오늘(시계 기준 KST) 날짜로 llm_call 행을 직접 넣는다 (상한 시나리오) */
export async function seedLlmCalls(
  db: Db,
  clock: FakeClock,
  n: number,
  purpose: 'qa_answer' | 'filing_summary',
  o: { rceptNo?: string | null; status?: 'pending' | 'succeeded' | 'failed' } = {},
): Promise<void> {
  const kst = new Date(clock.now().getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
  for (let i = 0; i < n; i++) {
    await db.insert(llmCall).values({
      calledAt: clock.now(),
      kstDate: kst,
      purpose,
      rceptNo:
        purpose === 'filing_summary'
          ? (o.rceptNo ?? `2026030300${String(i).padStart(4, '0')}`)
          : (o.rceptNo ?? null),
      provider: 'mock',
      model: 'mock',
      status: o.status ?? 'succeeded',
    });
  }
}

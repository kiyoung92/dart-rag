// M5 통합 테스트 하네스: 가짜 OpenDART(document.xml) + 가짜 LLM 의존성 + 실제 핸들러(createHandlers) + 실제 작업 큐.
// 레인별로 작업을 1건씩 처리해 dart / side / llm 레인의 분리를 그대로 재현한다. 외부 호출은 없다.
import { eq, sql } from 'drizzle-orm';
import { classifyReportName } from '@/core/classify/classify';
import { documentFetchMaxAttempts, type DocumentWorkerConfig } from '@/core/documents/fetch';
import { processNextJob, queuesForLane, type HandlerRegistry } from '@/core/jobs/runner';
import type { LaneName } from '@/core/jobs/queues';
import type { LlmWorkerDeps, StructuredGenerateFn } from '@/core/llm/types';
import type { EnvLlmProvider } from '@/core/llm-settings/repository';
import type { SummaryWorkerConfig } from '@/core/summaries/generate';
import { createSummaryOutboxHook } from '@/core/summaries/hook';
import type { Db } from '@/db/client';
import { alert } from '@/db/schema/alerts';
import { documentFile, documentParagraph, filingDocument } from '@/db/schema/documents';
import { filing } from '@/db/schema/filings';
import { jobs } from '@/db/schema/ops';
import { citation, filingSummary, llmCall, summaryBullet } from '@/db/schema/summaries';
import { createHandlers } from '@/worker/handlers';
import { createCapturedLogger, type CapturedLogger } from './capture-logger';
import type { FakeClock } from './clock';
import { createDartHarness, type DartHarness } from './dart-client';
import { validZip } from './document-zip';
import type { OpenDartClientOptions } from '@/core/opendart/client';
import { makeLlmDeps } from './llm-fixtures';
import { nextRceptNo } from './slack';

export const NOT_FOUND_SCHEDULE = [10, 30, 120, 360, 1440];
export const MIN = 60_000;
export const HOUR = 60 * MIN;

export const DOCUMENT_CFG: DocumentWorkerConfig = {
  notFoundRetryMin: NOT_FOUND_SCHEDULE,
  maxZipBytes: 50 * 1024 * 1024,
  maxUnzippedBytes: 50 * 1024 * 1024,
  maxEntries: 200,
  maxParagraphs: 20_000,
};

export const SUMMARY_CFG: SummaryWorkerConfig = {
  envProvider: 'mock',
  dailyCap: 50,
  maxInputChars: 30_000,
  maxOutputTokens: 2000,
  timeoutMs: 300_000,
  ollamaNumCtx: 32_768,
  anthropicEffort: 'medium',
  anthropicServerFallbacks: false,
};

export interface PipelineOptions {
  db: Db;
  clock: FakeClock;
  /** 요약 설정 일부 덮어쓰기 */
  summary?: Partial<SummaryWorkerConfig>;
  documents?: Partial<DocumentWorkerConfig>;
  /** summary.generate 에 주입할 generate (생략하면 실제 디스패처 — mock 제공자는 외부 호출이 없다) */
  generate?: StructuredGenerateFn;
  /** OpenDART 클라이언트 옵션 덮어쓰기 (softCap, documentMaxBytes 등) */
  dartOverrides?: Partial<OpenDartClientOptions>;
  /** 워커 LLM 의존성 덮어쓰기 */
  llm?: Parameters<typeof makeLlmDeps>[0];
  /** Slack 의존성 (생략하면 Slack 훅 없음) */
  slack?: NonNullable<Parameters<typeof createHandlers>[0]['slack']>;
}

export interface Pipeline {
  db: Db;
  clock: FakeClock;
  dart: DartHarness;
  captured: CapturedLogger;
  handlers: HandlerRegistry;
  llmDeps: LlmWorkerDeps;
  llmFake: ReturnType<typeof makeLlmDeps>['fake'];
  documentCfg: DocumentWorkerConfig;
  summaryCfg: SummaryWorkerConfig;
  /** document.xml 응답 함수를 교체한다 (기본: validZip() 정상 ZIP) */
  onDocument(fn: (n: number) => Response | Promise<Response>): void;
  /** document.xml 로 나간 요청 수 */
  documentRequests(): number;
  /** 지정한 레인 작업 1건 처리 */
  run(lane: LaneName, outerSignal?: AbortSignal): ReturnType<typeof processNextJob>;
  /** 레인의 작업이 없을 때까지 처리 (처리한 건수) */
  drain(lane: LaneName, max?: number): Promise<number>;
  /** dart → llm 순서로 모두 처리 (요약까지 끝까지) */
  drainAll(max?: number): Promise<void>;
}

export function createPipeline(opts: PipelineOptions): Pipeline {
  const { db, clock } = opts;
  const documentCfg: DocumentWorkerConfig = { ...DOCUMENT_CFG, ...opts.documents };
  const summaryCfg: SummaryWorkerConfig = { ...SUMMARY_CFG, ...opts.summary };
  let docFn: (n: number) => Response | Promise<Response> = () =>
    new Response(validZip(), { status: 200, headers: { 'content-type': 'application/zip' } });
  let docCalls = 0;
  const dart = createDartHarness({
    db,
    start: clock.now().toISOString(),
    routes: [
      {
        match: '/document.xml',
        respond: () => {
          docCalls += 1;
          return docFn(docCalls);
        },
      },
    ],
    overrides: { clock, ...opts.dartOverrides },
  });
  const llm = makeLlmDeps(opts.llm);
  const captured = createCapturedLogger();
  const handlers = createHandlers({
    db,
    client: dart.client,
    llm: llm.deps,
    documents: documentCfg,
    summary: { ...summaryCfg, ...(opts.generate ? { generate: opts.generate } : {}) },
    ...(opts.slack ? { slack: opts.slack } : {}),
  });
  const runnerDeps = {
    db,
    clock,
    logger: captured.logger,
    workerId: 'test-pipeline',
    handlers,
  };
  const run: Pipeline['run'] = (lane, outerSignal) =>
    processNextJob(runnerDeps, queuesForLane(lane, handlers), outerSignal);
  const drain: Pipeline['drain'] = async (lane, max = 50) => {
    let n = 0;
    for (let i = 0; i < max; i++) {
      if ((await run(lane)) === 'idle') return n;
      n++;
    }
    throw new Error(`drain(${lane}): 작업이 끝나지 않습니다`);
  };
  return {
    db,
    clock,
    dart,
    captured,
    handlers,
    llmDeps: llm.deps,
    llmFake: llm.fake,
    documentCfg,
    summaryCfg,
    onDocument(fn) {
      docFn = fn;
      docCalls = 0;
    },
    documentRequests: () => dart.fetch.calls.filter((c) => c.url.includes('/document.xml')).length,
    run,
    drain,
    async drainAll(max = 50) {
      for (let i = 0; i < max; i++) {
        const a = await drain('dart');
        const b = await drain('llm');
        if (a === 0 && b === 0) return;
      }
      throw new Error('drainAll: 작업이 끝나지 않습니다');
    },
  };
}

export interface SeedFilingOptions {
  rceptNo?: string;
  rceptDt?: string;
  reportNm?: string;
  corpCode?: string;
  corpName?: string;
  /** 요약 훅을 돌릴 env 제공자 (기본 mock). null 이면 훅을 돌리지 않는다 (M5 이전 알림) */
  hookProvider?: EnvLlmProvider | null;
  /** 알림 생성 시각 (기본: 시계의 현재 시각) */
  createdAt?: Date;
}

/** 공시 + 알림 + (요약 훅) 을 한 트랜잭션처럼 만든다. 요약 훅은 실제 createSummaryOutboxHook */
export async function seedSummaryAlert(
  db: Db,
  clock: FakeClock,
  o: SeedFilingOptions = {},
): Promise<{ alertId: number; rceptNo: string }> {
  const rceptNo = o.rceptNo ?? nextRceptNo();
  const reportNm = o.reportNm ?? '주요사항보고서(유상증자결정)';
  const c = classifyReportName(reportNm);
  const corpCode = o.corpCode ?? '00000001';
  const createdAt = o.createdAt ?? clock.now();
  return db.transaction(async (tx) => {
    await tx.insert(filing).values({
      rceptNo,
      corpCode,
      corpName: o.corpName ?? '테스트회사',
      reportNm,
      reportNmDetail: c.detail,
      baseReportNm: c.base,
      prefixes: c.prefixes,
      isAmendment: c.isAmendment,
      originalRceptNo: null,
      category: c.category,
      classifierVersion: c.classifierVersion,
      flrNm: '제출인',
      rceptDt: o.rceptDt ?? clock.now().toISOString().slice(0, 10),
      isBackfill: false,
      firstSeenAt: createdAt,
      raw: {},
    });
    const [row] = await tx
      .insert(alert)
      .values({ rceptNo, corpCode, category: c.category, createdAt, readAt: null })
      .returning({ id: alert.id });
    if (o.hookProvider !== null) {
      const hook = createSummaryOutboxHook({
        envProvider: o.hookProvider ?? 'mock',
        documentFetchMaxAttempts: documentFetchMaxAttempts(NOT_FOUND_SCHEDULE),
      });
      await hook(tx, {
        alertId: row!.id,
        rceptNo,
        corpCode,
        category: c.category,
        createdAt,
      });
    }
    return { alertId: row!.id, rceptNo };
  });
}

// --- 조회 헬퍼 ---------------------------------------------------------------

export const summaryOf = async (db: Db, rceptNo: string) =>
  (await db.select().from(filingSummary).where(eq(filingSummary.rceptNo, rceptNo)))[0];
export const documentOf = async (db: Db, rceptNo: string) =>
  (await db.select().from(filingDocument).where(eq(filingDocument.rceptNo, rceptNo)))[0];
export const filesOf = (db: Db, rceptNo: string) =>
  db.select().from(documentFile).where(eq(documentFile.rceptNo, rceptNo)).orderBy(documentFile.seq);
export const paragraphsOf = (db: Db, rceptNo: string) =>
  db
    .select()
    .from(documentParagraph)
    .where(eq(documentParagraph.rceptNo, rceptNo))
    .orderBy(documentParagraph.fileName, documentParagraph.seq);
export const llmCallsOf = (db: Db, rceptNo?: string) =>
  rceptNo
    ? db.select().from(llmCall).where(eq(llmCall.rceptNo, rceptNo)).orderBy(llmCall.id)
    : db.select().from(llmCall).orderBy(llmCall.id);
export const bulletsOf = (db: Db, summaryId: number) =>
  db
    .select()
    .from(summaryBullet)
    .where(eq(summaryBullet.summaryId, summaryId))
    .orderBy(summaryBullet.seq);
export const citationsOf = (db: Db, rceptNo: string) =>
  db.select().from(citation).where(eq(citation.rceptNo, rceptNo)).orderBy(citation.id);
export const jobsOf = (db: Db, queue: string) =>
  db.select().from(jobs).where(eq(jobs.queue, queue)).orderBy(jobs.id);

/** 모든 저장 행(작업·요약·문서·LLM 호출 등)을 JSON 문자열 하나로 (비밀 비노출 검사용, 문서 본문 제외) */
export async function dumpStateText(db: Db): Promise<string> {
  const tables = [
    'jobs',
    'filing_summary',
    'filing_document',
    'llm_call',
    'summary_bullet',
    'system_state',
  ];
  const parts: string[] = [];
  for (const t of tables) {
    const r = await db.execute(
      t === 'filing_document'
        ? sql.raw(
            `SELECT row_to_json(x)::text AS j FROM (SELECT rcept_no, status, error, not_found_attempts, extractor_version, zip_sha256, zip_size FROM filing_document) x`,
          )
        : sql.raw(`SELECT row_to_json(x)::text AS j FROM ${t} x`),
    );
    parts.push(...(r.rows as Array<{ j: string }>).map((x) => x.j));
  }
  return parts.join('\n');
}

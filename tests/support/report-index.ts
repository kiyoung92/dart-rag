// P2-M2 사업보고서 색인 통합 테스트 하네스: 색인 대상 보고서 시드(문단 포함), 가짜 임베딩 서버(FakeFetch) + 실제 핸들러(createHandlers) + 실제 작업 큐.
// 실제 Ollama·OpenDART 호출은 없다. llm 레인 작업을 1건씩 처리한다.
import { eq, sql } from 'drizzle-orm';
import { enqueueJob } from '@/core/jobs/queues';
import { processNextJob, queuesForLane, type HandlerRegistry } from '@/core/jobs/runner';
import { markWorkerProcess } from '@/core/llm/runtime';
import { persistFiling, toFilingRecord } from '@/core/ingestion/persist';
import type { EmbedFn } from '@/core/llm/embed-ollama';
import type { ReportIndexConfig } from '@/core/reports/index-job';
import type { Db } from '@/db/client';
import { documentFile, documentParagraph, filingDocument } from '@/db/schema/documents';
import { jobs } from '@/db/schema/ops';
import { report, reportChunk, type ReportIndexStatus } from '@/db/schema/reports';
import { createHandlers } from '@/worker/handlers';
import { createDartHarness } from './dart-client';
import { createCapturedLogger, type CapturedLogger } from './capture-logger';
import type { FakeClock } from './clock';
import { OLLAMA_BASE, createEmbedFake, type EmbedFake } from './embed-fixtures';
import { CORP, reportItem, seedReportCorp } from './reports';
import { extractedChunkInput, type ReportDocOptions } from './report-doc';

export { OLLAMA_BASE };

/** 보고서 시드에 쓰는 합성 문서: 약 40 청크 (절 4 × (제목 병합 + 문단 8)) */
export const DEFAULT_DOC: Record<string, ReportDocOptions> = {
  '20260310000001.xml': {
    parts: 2,
    sectionsPerPart: 2,
    parasPerSection: 8,
    paraChars: 600,
    tableRows: 3,
  },
};

export interface SeedReportOptions {
  rceptNo?: string;
  fiscalPeriod?: string;
  corpCode?: string;
  /** 추출기 입력 (생략 시 DEFAULT_DOC). {} 이면 문단 없음 */
  files?: Record<string, ReportDocOptions>;
  indexStatus?: ReportIndexStatus;
  isCurrent?: boolean;
  docStatus?: 'fetched' | 'pending' | 'not_found' | 'extract_failed';
  errorCode?: string | null;
}

export interface SeededReport {
  rceptNo: string;
  reportId: number;
  paragraphs: number;
}

/** 색인 대상 보고서 1건: filing(숨은 공시) + filing_document(fetched) + 파일·문단 + report(queued) */
export async function seedIndexableReport(
  db: Db,
  clock: FakeClock,
  o: SeedReportOptions = {},
): Promise<SeededReport> {
  const rceptNo = o.rceptNo ?? '20260310000001';
  const period = o.fiscalPeriod ?? '2025.12';
  const corpCode = o.corpCode ?? CORP;
  await seedReportCorp(db, { member: false });
  await persistFiling(db, toFilingRecord(reportItem(period, rceptNo, { corpCode }))!, {
    now: clock.now(),
    pollRunId: null,
    isBackfill: true,
    origin: 'report_discovery',
  });
  const docStatus = o.docStatus ?? 'fetched';
  await db.insert(filingDocument).values({
    rceptNo,
    status: docStatus,
    fetchedAt: docStatus === 'fetched' ? clock.now() : null,
    createdAt: clock.now(),
    updatedAt: clock.now(),
  });
  let paragraphs = 0;
  if (docStatus === 'fetched') {
    const files = o.files ?? DEFAULT_DOC;
    // 문단이 없는 원문(no_text 시나리오)은 추출기가 거부하므로 파일·문단 행을 만들지 않는다
    const input = Object.keys(files).length === 0 ? [] : extractedChunkInput(files);
    for (const f of input) {
      await db.insert(documentFile).values({
        rceptNo,
        fileName: f.fileName,
        seq: f.fileSeq,
        encoding: 'utf-8',
        textSha256: 'a'.repeat(64),
        charCount: f.paragraphs.reduce((n, p) => n + p.text.length, 0),
      });
      let offset = 0;
      for (let i = 0; i < f.paragraphs.length; i += 500) {
        const slice = f.paragraphs.slice(i, i + 500);
        await db.insert(documentParagraph).values(
          slice.map((p) => {
            const start = offset;
            offset += p.text.length + 1;
            return {
              rceptNo,
              fileName: f.fileName,
              paraId: p.paraId,
              seq: p.seq,
              kind: p.kind as 'heading' | 'para' | 'table_row',
              text: p.text,
              charStart: start,
              charEnd: start + p.text.length,
            };
          }),
        );
      }
      paragraphs += f.paragraphs.length;
    }
  }
  const [row] = await db
    .insert(report)
    .values({
      rceptNo,
      corpCode,
      fiscalPeriod: period,
      isCurrent: o.isCurrent ?? true,
      indexStatus: o.indexStatus ?? 'queued',
      errorCode: o.errorCode ?? null,
      discoveredAt: clock.now(),
      updatedAt: clock.now(),
      supersededAt: o.isCurrent === false ? clock.now() : null,
    })
    .returning({ id: report.id });
  return { rceptNo, reportId: row!.id, paragraphs };
}

export interface IndexHarnessOptions {
  db: Db;
  clock: FakeClock;
  /** 가짜 임베딩 서버 (생략 시 결정적 벡터를 돌려주는 기본 서버) */
  embedFake?: EmbedFake;
  embedModel?: string;
  /** 한 번 실행에서 임베딩할 청크 수 (생략 시 프로덕션 기본 64) */
  unitChunks?: number;
  /** 임베딩 함수 주입 (생략 시 실제 embedOllama + FakeFetch) */
  embed?: EmbedFn;
}

export interface IndexHarness {
  db: Db;
  clock: FakeClock;
  embedFake: EmbedFake;
  captured: CapturedLogger;
  handlers: HandlerRegistry;
  cfg: ReportIndexConfig;
  /** llm 레인 작업 1건 처리 */
  run(): ReturnType<typeof processNextJob>;
  /** llm 레인 작업을 모두 처리한다 (처리한 건수, 시계는 그대로) */
  drain(max?: number): Promise<number>;
  /** report.index 작업을 직접 등록한다 (dedupe 적용) */
  enqueue(reportId: number): ReturnType<typeof enqueueJob>;
}

export function createIndexHarness(opts: IndexHarnessOptions): IndexHarness {
  const { db, clock } = opts;
  // embedOllama 가 워커 프로세스만 허용한다 (테스트 프로세스를 워커로 표시)
  markWorkerProcess();
  const embedFake = opts.embedFake ?? createEmbedFake();
  const captured = createCapturedLogger();
  const cfg: ReportIndexConfig = {
    fetch: embedFake.fetch,
    ollamaBaseUrl: OLLAMA_BASE,
    embedModel: opts.embedModel ?? 'bge-m3',
    ...(opts.unitChunks !== undefined ? { unitChunks: opts.unitChunks } : {}),
    ...(opts.embed ? { embed: opts.embed } : {}),
  };
  const handlers = createHandlers({
    db,
    client: createDartHarness({ db }).client,
    reportIndex: cfg,
  });
  const runnerDeps = { db, clock, logger: captured.logger, workerId: 'test-index', handlers };
  const run = () => processNextJob(runnerDeps, queuesForLane('llm', handlers));
  return {
    db,
    clock,
    embedFake,
    captured,
    handlers,
    cfg,
    run,
    async drain(max = 200) {
      let n = 0;
      for (let i = 0; i < max; i++) {
        if ((await run()) === 'idle') return n;
        n++;
      }
      throw new Error('drain: 작업이 끝나지 않습니다');
    },
    enqueue: (reportId) => enqueueJob(db, 'report.index', { reportId }, { now: clock.now() }),
  };
}

// --- 조회 헬퍼 ---------------------------------------------------------------

export const reportById = async (db: Db, id: number) =>
  (await db.select().from(report).where(eq(report.id, id)))[0]!;
export const chunksOf = (db: Db, reportId: number) =>
  db
    .select()
    .from(reportChunk)
    .where(eq(reportChunk.reportId, reportId))
    .orderBy(reportChunk.chunkNo);
export const indexJobs = (db: Db) =>
  db.select().from(jobs).where(eq(jobs.queue, 'report.index')).orderBy(jobs.id);

export interface ChunkStats {
  total: number;
  embedded: number;
  models: string[];
  dims: number[];
  distinctEmbeddedAt: number;
}

/** 청크 임베딩 상태 요약 (SQL 로 센다: 벡터 차원은 vector_dims) */
export async function chunkStats(db: Db, reportId: number): Promise<ChunkStats> {
  const res = await db.execute(sql`
    SELECT count(*)::int AS total,
           count(embedding)::int AS embedded,
           coalesce(array_agg(DISTINCT embedding_model) FILTER (WHERE embedding_model IS NOT NULL), '{}') AS models,
           coalesce(array_agg(DISTINCT vector_dims(embedding)) FILTER (WHERE embedding IS NOT NULL), '{}') AS dims,
           count(DISTINCT embedded_at)::int AS embedded_at_n
    FROM report_chunk WHERE report_id = ${reportId}
  `);
  const r = res.rows[0] as {
    total: number;
    embedded: number;
    models: string[];
    dims: number[];
    embedded_at_n: number;
  };
  return {
    total: r.total,
    embedded: r.embedded,
    models: [...r.models].sort(),
    dims: [...r.dims].sort((a, b) => a - b),
    distinctEmbeddedAt: r.embedded_at_n,
  };
}

/** (chunk_no → embedded_at, id 비교용) 스냅샷 */
export async function embeddedAtSnapshot(db: Db, reportId: number): Promise<string[]> {
  const res = await db.execute(sql`
    SELECT chunk_no, embedded_at::text AS at, md5(embedding::text) AS h
    FROM report_chunk WHERE report_id = ${reportId} ORDER BY chunk_no
  `);
  return (res.rows as Array<{ chunk_no: number; at: string | null; h: string | null }>).map(
    (r) => `${r.chunk_no}:${r.at}:${r.h}`,
  );
}

// P2-M1 사업보고서 탐색·원문 통합 테스트 하네스: 가짜 OpenDART(list.json + document.xml) + 실제 핸들러(createHandlers) + 실제 작업 큐.
// 실제 외부 호출은 없다. dart 레인 작업을 1건씩 처리한다.
import { eq, sql } from 'drizzle-orm';
import { documentFetchMaxAttempts, type DocumentWorkerConfig } from '@/core/documents/fetch';
import { processNextJob, queuesForLane, type HandlerRegistry } from '@/core/jobs/runner';
import type { OpenDartClientOptions } from '@/core/opendart/client';
import type { DartListItem } from '@/core/opendart/types';
import type { ReportDiscoveryConfig } from '@/core/reports/discover';
import type { Db } from '@/db/client';
import { filingDocument } from '@/db/schema/documents';
import { filing } from '@/db/schema/filings';
import { jobs } from '@/db/schema/ops';
import { report, reportDiscoveryState } from '@/db/schema/reports';
import { createHandlers } from '@/worker/handlers';
import { createCapturedLogger, type CapturedLogger } from './capture-logger';
import type { FakeClock } from './clock';
import { createDartHarness, listJson, statusJson, type DartHarness } from './dart-client';
import { validZip } from './document-zip';
import { DOCUMENT_CFG, NOT_FOUND_SCHEDULE } from './summary-pipeline';

export { NOT_FOUND_SCHEDULE };

/** 화요일 10:00 KST */
export const REPORT_START = '2026-03-03T01:00:00.000Z';
/** 삼성전자 */
export const CORP = '00126380';

export const REPORT_DISCOVERY_CFG: ReportDiscoveryConfig = {
  lookbackDays: 730,
  pageCount: 100,
  notFoundRetryMin: NOT_FOUND_SCHEDULE,
};

/** list.json 항목: 문자열 값만 가지며 DartListItem 과 listJson 입력 모두에 쓸 수 있다 */
export type ReportListItem = Record<string, string> & DartListItem;

/** list.json 항목 (사업보고서 기본). 사업연도·접수번호·접두를 지정한다 */
export function reportItem(
  period: string,
  rceptNo: string,
  o: { prefix?: string; corpCode?: string; reportNm?: string; rceptDt?: string } = {},
): ReportListItem {
  return {
    corp_code: o.corpCode ?? CORP,
    corp_name: '삼성전자',
    stock_code: '005930',
    corp_cls: 'Y',
    report_nm: o.reportNm ?? `${o.prefix ?? ''}사업보고서 (${period})`,
    rcept_no: rceptNo,
    flr_nm: '삼성전자',
    rcept_dt: o.rceptDt ?? rceptNo.slice(0, 8),
    rm: '',
  };
}

export interface ReportHarnessOptions {
  db: Db;
  clock: FakeClock;
  dartOverrides?: Partial<OpenDartClientOptions>;
  documents?: Partial<DocumentWorkerConfig>;
  reports?: Partial<ReportDiscoveryConfig>;
}

export interface ReportHarness {
  db: Db;
  clock: FakeClock;
  dart: DartHarness;
  captured: CapturedLogger;
  handlers: HandlerRegistry;
  documentCfg: DocumentWorkerConfig;
  reportCfg: ReportDiscoveryConfig;
  /** list.json 응답 함수를 교체한다 (질의 파라미터 전달) */
  onList(fn: (params: URLSearchParams) => Response): void;
  /** 고정 목록을 돌려준다 (013 이 아닌 단일 페이지) */
  setList(items: ReportListItem[]): void;
  /** document.xml 응답 함수를 교체한다 (기본: validZip) */
  onDocument(fn: (n: number) => Response | Promise<Response>): void;
  listRequests(): URLSearchParams[];
  documentRequests(): number;
  /** dart 레인 작업 1건 처리 */
  run(): ReturnType<typeof processNextJob>;
  /** dart 레인 작업을 모두 처리한다 (처리한 건수) */
  drain(max?: number): Promise<number>;
}

export function createReportHarness(opts: ReportHarnessOptions): ReportHarness {
  const { db, clock } = opts;
  const documentCfg: DocumentWorkerConfig = { ...DOCUMENT_CFG, ...opts.documents };
  const reportCfg: ReportDiscoveryConfig = { ...REPORT_DISCOVERY_CFG, ...opts.reports };
  let listFn: (p: URLSearchParams) => Response = () =>
    statusJson('013', '조회된 데이터가 없습니다.');
  let docFn: (n: number) => Response | Promise<Response> = () =>
    new Response(validZip(), { status: 200, headers: { 'content-type': 'application/zip' } });
  let docCalls = 0;
  const dart = createDartHarness({
    db,
    start: clock.now().toISOString(),
    routes: [
      { match: '/list.json', respond: (c) => listFn(new URL(c.url).searchParams) },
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
  const captured = createCapturedLogger();
  const handlers = createHandlers({
    db,
    client: dart.client,
    documents: documentCfg,
    reports: { lookbackDays: reportCfg.lookbackDays, pageCount: reportCfg.pageCount },
  });
  const runnerDeps = { db, clock, logger: captured.logger, workerId: 'test-report', handlers };
  const run = () => processNextJob(runnerDeps, queuesForLane('dart', handlers));
  return {
    db,
    clock,
    dart,
    captured,
    handlers,
    documentCfg,
    reportCfg,
    onList(fn) {
      listFn = fn;
    },
    setList(items) {
      listFn = () => listJson(items);
    },
    onDocument(fn) {
      docFn = fn;
      docCalls = 0;
    },
    listRequests: () =>
      dart.fetch.calls
        .filter((c) => c.url.includes('/list.json'))
        .map((c) => new URL(c.url).searchParams),
    documentRequests: () => dart.fetch.calls.filter((c) => c.url.includes('/document.xml')).length,
    run,
    async drain(max = 50) {
      let n = 0;
      for (let i = 0; i < max; i++) {
        if ((await run()) === 'idle') return n;
        n++;
      }
      throw new Error('drain: 작업이 끝나지 않습니다');
    },
  };
}

export const documentFetchAttempts = () => documentFetchMaxAttempts(NOT_FOUND_SCHEDULE);

// --- 조회 헬퍼 ---------------------------------------------------------------

export const reportsOf = (db: Db) => db.select().from(report).orderBy(report.id);
export const reportOf = async (db: Db, rceptNo: string) =>
  (await db.select().from(report).where(eq(report.rceptNo, rceptNo)))[0];
export const discoveryStateOf = async (db: Db, corpCode = CORP) =>
  (
    await db.select().from(reportDiscoveryState).where(eq(reportDiscoveryState.corpCode, corpCode))
  )[0];
export const filingOf = async (db: Db, rceptNo: string) =>
  (await db.select().from(filing).where(eq(filing.rceptNo, rceptNo)))[0];
export const filingDocumentOf = async (db: Db, rceptNo: string) =>
  (await db.select().from(filingDocument).where(eq(filingDocument.rceptNo, rceptNo)))[0];
export const allJobs = (db: Db) => db.select().from(jobs).orderBy(jobs.id);
export const jobsIn = (db: Db, queue: string) =>
  db.select().from(jobs).where(eq(jobs.queue, queue)).orderBy(jobs.id);
export async function paragraphCount(db: Db, rceptNo: string): Promise<number> {
  const res = await db.execute(
    sql`SELECT count(*)::int AS n FROM document_paragraph WHERE rcept_no = ${rceptNo}`,
  );
  return Number((res.rows[0] as { n: number }).n);
}
export async function countOf(db: Db, table: string): Promise<number> {
  const res = await db.execute(sql.raw(`SELECT count(*)::int AS n FROM ${table}`));
  return Number((res.rows[0] as { n: number }).n);
}

/** 삼성전자 마스터 행 + 활성 관심 회사 (백필 완료) */
export async function seedReportCorp(
  db: Db,
  o: { member?: boolean; from?: string; to?: string | null } = {},
) {
  const { corp } = await import('@/db/schema/master');
  const { workspaceMember } = await import('@/db/schema/workspace');
  await db
    .insert(corp)
    .values({ corpCode: CORP, corpName: '삼성전자', stockCode: '005930' })
    .onConflictDoNothing();
  if (o.member === false) return;
  await db.insert(workspaceMember).values({
    corpCode: CORP,
    largeHoldingAlert: false,
    effectiveFrom: new Date(o.from ?? '2026-01-01T00:00:00Z'),
    effectiveTo: o.to ? new Date(o.to) : null,
    backfillStatus: 'done',
    createdBy: 'test',
  });
}

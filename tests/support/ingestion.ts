// M2 수집/시장 구분/스케줄러 통합 테스트 공용 헬퍼.
// - 가짜 OpenDART(list.json / company.json) 라우팅, 구성원·회사 시드, 작업 큐 소진(drain)
import { asc, sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { companyPollState } from '@/db/schema/filings';
import { corp, corpMasterSync, type CorpCls } from '@/db/schema/master';
import { workspaceMember, type BackfillStatus } from '@/db/schema/workspace';
import { processNextJob, queuesForLane } from '@/core/jobs/runner';
import { noopLogger } from '@/core/shared/logger';
import type { SchedulerConfig } from '@/worker/scheduler';
import { createHandlers } from '@/worker/handlers';
import { writeMarketSyncState } from '@/core/master/market-state';
import {
  createDartHarness,
  listJson,
  statusJson,
  type DartHarness,
  type HarnessOptions,
} from './dart-client';
import { jsonResponse } from './fake-fetch';

export const code = (n: number) => String(n).padStart(8, '0');
export const stock = (n: number) => String(100_000 + n);

/** 화요일 10:00 KST (피크 시간대, 폴링 슬롯 10:00 KST) */
export const TUE_10_KST = '2026-03-03T01:00:00.000Z';

export const SCHEDULE: SchedulerConfig = {
  poll: {
    peakDays: [1, 2, 3, 4, 5],
    peakStartMin: 7 * 60,
    peakEndMin: 20 * 60,
    peakIntervalMin: 10,
    offpeakIntervalMin: 60,
  },
  masterSyncIntervalDays: 7,
  marketSyncIntervalDays: 7,
  softCap: 10_000,
};

/** list.json 항목 (회사 코드 n, 기본값은 비알림 카테고리) */
export function listItem(n: number, over: Record<string, string> = {}): Record<string, string> {
  return {
    corp_code: code(n),
    corp_name: `회사${n}`,
    stock_code: stock(n),
    corp_cls: 'K',
    report_nm: '기업설명회(IR)개최',
    rcept_no: '20260302000001',
    flr_nm: `회사${n}`,
    rcept_dt: '20260302',
    rm: '',
    ...over,
  };
}

export interface ListQuery {
  url: URL;
  corpCode: string | null;
  pageNo: number;
  bgnDe: string | null;
  endDe: string | null;
  pblntfTy: string | null;
  pageCount: number | null;
}

export function parseListQuery(rawUrl: string): ListQuery {
  const url = new URL(rawUrl);
  const p = url.searchParams;
  return {
    url,
    corpCode: p.get('corp_code'),
    pageNo: Number(p.get('page_no') ?? '1'),
    bgnDe: p.get('bgn_de'),
    endDe: p.get('end_de'),
    pblntfTy: p.get('pblntf_ty'),
    pageCount: p.get('page_count') === null ? null : Number(p.get('page_count')),
  };
}

export type ListHandler = (q: ListQuery) => Response;

export interface IngestHarness extends DartHarness {
  /** list.json 응답 함수를 교체한다 */
  onList(fn: ListHandler): void;
  /** company.json 응답 함수를 교체한다 (corp_code 인자) */
  onCompany(fn: (corpCode: string) => Response): void;
  /** list.json 호출 질의 목록 */
  listCalls(): ListQuery[];
  /** company.json 호출 corp_code 목록 */
  companyCalls(): string[];
}

/** list.json / company.json 을 함수로 라우팅하는 하네스 (기본 응답: 013) */
export function createIngestHarness(opts: Omit<HarnessOptions, 'routes'>): IngestHarness {
  let listFn: ListHandler = () => statusJson('013', '조회된 데이터가 없습니다.');
  let companyFn: (c: string) => Response = (c) =>
    jsonResponse({ status: '000', message: '정상', corp_code: c, corp_cls: 'K', stock_code: '' });
  const h = createDartHarness({
    start: TUE_10_KST,
    ...opts,
    routes: [
      { match: '/list.json', respond: (c) => listFn(parseListQuery(c.url)) },
      {
        match: '/company.json',
        respond: (c) => companyFn(new URL(c.url).searchParams.get('corp_code') ?? ''),
      },
    ],
  });
  return {
    ...h,
    onList(fn) {
      listFn = fn;
    },
    onCompany(fn) {
      companyFn = fn;
    },
    listCalls: () =>
      h.fetch.calls.filter((c) => c.url.includes('/list.json')).map((c) => parseListQuery(c.url)),
    companyCalls: () =>
      h.fetch.calls
        .filter((c) => c.url.includes('/company.json'))
        .map((c) => new URL(c.url).searchParams.get('corp_code') ?? ''),
  };
}

/** 페이지 배열을 순서대로 돌려주는 list 응답 */
export function paged(
  pages: Array<Array<Record<string, string>>>,
  totalCount?: number,
): ListHandler {
  const total = totalCount ?? pages.reduce((s, p) => s + p.length, 0);
  return (q) => {
    const items = pages[q.pageNo - 1] ?? [];
    return listJson(items, {
      page_no: q.pageNo,
      total_page: pages.length,
      total_count: total,
    });
  };
}

/** 회사 마스터 시드 (stock_code 는 listed=false 면 null) */
export async function seedCorps(
  db: Db,
  count: number,
  over: (n: number) => Partial<typeof corp.$inferInsert> = () => ({}),
) {
  await db.insert(corp).values(
    Array.from({ length: count }, (_, i) => ({
      corpCode: code(i + 1),
      corpName: `회사${i + 1}`,
      stockCode: stock(i + 1),
      ...over(i + 1),
    })),
  );
}

export async function seedMember(
  db: Db,
  o: {
    n: number;
    /** 5% 대량보유 알림 설정 (기본 꺼짐) */
    largeHoldingAlert?: boolean;
    from?: string;
    to?: string | null;
    backfill?: BackfillStatus;
    /** backfill_completed_at (기본: 설정 안 함) */
    completedAt?: string;
  },
): Promise<number> {
  const [row] = await db
    .insert(workspaceMember)
    .values({
      corpCode: code(o.n),
      largeHoldingAlert: o.largeHoldingAlert ?? false,
      effectiveFrom: new Date(o.from ?? '2026-01-01T00:00:00Z'),
      effectiveTo: o.to ? new Date(o.to) : null,
      backfillStatus: o.backfill ?? 'done',
      backfillCompletedAt: o.completedAt ? new Date(o.completedAt) : null,
      createdBy: 'test',
    })
    .returning({ id: workspaceMember.id });
  return row!.id;
}

/** company_poll_state 시드 (목록 조회 마지막 성공 시각) */
export async function seedPollState(
  db: Db,
  n: number,
  lastSuccessAt: string | null,
): Promise<void> {
  await db
    .insert(companyPollState)
    .values({ corpCode: code(n), lastSuccessAt: lastSuccessAt ? new Date(lastSuccessAt) : null });
}

/** 마스터 동기화·시장 구분 갱신이 최근에 성공한 것으로 만든다 (tick 이 해당 작업을 등록하지 않도록) */
export async function markMasterAndMarketFresh(db: Db, now: Date): Promise<void> {
  await db.insert(corpMasterSync).values({ startedAt: now, finishedAt: now, status: 'success' });
  await writeMarketSyncState(
    db,
    {
      status: 'success',
      startedAt: now.toISOString(),
      finishedAt: now.toISOString(),
      updatedCount: 0,
      remainingUnknown: 0,
      error: null,
      lastSuccessAt: now.toISOString(),
    },
    now,
  );
}

/** dart 레인 작업을 모두 처리한다 (poll.run, backfill.company, master.market_sync, master.sync) */
export function createDrain(h: IngestHarness, db: Db) {
  const handlers = createHandlers({ db, client: h.client });
  const deps = {
    db,
    clock: h.clock,
    logger: h.captured.logger,
    workerId: 'test-worker',
    handlers,
  };
  const queues = queuesForLane('dart', handlers);
  return async function drain(max = 100): Promise<number> {
    let n = 0;
    for (let i = 0; i < max; i++) {
      if ((await processNextJob(deps, queues)) === 'idle') return n;
      n++;
    }
    throw new Error('drain: 작업이 끝나지 않습니다');
  };
}

export async function queuedJobs(db: Db, queue?: string) {
  const res = await db.execute(
    queue
      ? sql`SELECT id, queue, status, payload, dedupe_key FROM jobs WHERE queue = ${queue} AND status IN ('queued','running') ORDER BY id`
      : sql`SELECT id, queue, status, payload, dedupe_key FROM jobs WHERE status IN ('queued','running') ORDER BY id`,
  );
  return res.rows as Array<{
    id: number;
    queue: string;
    status: string;
    payload: Record<string, unknown>;
    dedupe_key: string | null;
  }>;
}

export const members = (db: Db) =>
  db.select().from(workspaceMember).orderBy(asc(workspaceMember.id));

export type { CorpCls };
export { noopLogger };

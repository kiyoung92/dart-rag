// M2: backfill.company 핸들러가 등록되었다 (M1 의 backfill-queued.test.ts 를 대체).
// - 핸들러 레지스트리와 dart 레인 큐 목록에 backfill.company 포함
// - 워크스페이스 변경이 등록한 작업은 실행기가 처리한다: 활성 구성원은 백필 후 done, 비활성(제거됨)은 OpenDART 호출 없는 no-op
// - running/paused_cap 상태를 pending 으로 되돌리지 않는다 (상세는 tests/integration/ingestion/backfill.test.ts)
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { getJob } from '@/core/jobs/queue';
import { enqueueJob } from '@/core/jobs/queues';
import { processNextJob, queuesForLane } from '@/core/jobs/runner';
import { noopLogger } from '@/core/shared/logger';
import { addCompany, removeCompany } from '@/core/workspace/service';
import { corp } from '@/db/schema/master';
import { apiCallLedger } from '@/db/schema/ops';
import { workspaceMember } from '@/db/schema/workspace';
import { createHandlers, DEFAULT_WORKER_JOB_CONFIG } from '@/worker/handlers';
import { createFakeClock } from '../../support/clock';
import { buildCorpCodeZip } from '../../support/corp-zip';
import { createTestDb, truncateAll } from '../../support/db';
import { createIngestHarness } from '../../support/ingestion';

const { db, close } = createTestDb();
const clock = createFakeClock('2026-03-02T00:00:00.000Z');
const ctx = () => ({ now: clock.now(), actor: 'admin' });
const code = (n: number) => String(n).padStart(8, '0');

beforeEach(async () => {
  downloads.length = 0;
  clock.set('2026-03-02T00:00:00.000Z');
  await truncateAll(db);
  await db.insert(corp).values(
    [1, 2, 3].map((n) => ({
      corpCode: code(n),
      corpName: `회사${n}`,
      stockCode: String(100_000 + n),
    })),
  );
});
afterAll(async () => close());

const downloads: unknown[] = [];
const zip = buildCorpCodeZip([{ corpCode: code(9), corpName: '동기화회사' }]);

/** OpenDART 호출을 세는 클라이언트 스텁 (listFilings 호출 시 013 상당의 빈 결과) */
function stubDeps() {
  const listCalls: unknown[] = [];
  const client = {
    downloadCorpCode: async (c: unknown) => {
      downloads.push(c);
      return zip;
    },
    listFilings: async (p: unknown) => {
      listCalls.push(p);
      return { status: '013', totalCount: 0, totalPage: 0, pageNo: 1, list: [] };
    },
    getCompany: async () => null,
  } as never;
  const handlers = createHandlers({ db, client });
  return {
    listCalls,
    handlers,
    deps: { db, clock, logger: noopLogger, workerId: 'test-worker', handlers },
    dartQueues: queuesForLane('dart', handlers),
  };
}

describe('backfill.company 핸들러 등록', () => {
  it('핸들러 레지스트리와 dart 레인 큐 목록에 M2 큐가 모두 있다 (side 레인에는 M4 의 notify.slack 만 있음)', () => {
    const { handlers, dartQueues } = stubDeps();
    expect(Object.keys(handlers).sort()).toEqual([
      'backfill.company',
      'fin.bulk_load',
      'fin.fetch_full',
      'master.market_sync',
      'master.sync',
      'notify.slack',
      'ownership.refresh',
      'poll.run',
    ]);
    // P3-M1: fin.bulk_load, P3-M3: fin.fetch_full, P4-M1: ownership.refresh 는 항상 등록되는 dart 레인 큐다
    expect([...dartQueues].sort()).toEqual([
      'backfill.company',
      'fin.bulk_load',
      'fin.fetch_full',
      'master.market_sync',
      'master.sync',
      'ownership.refresh',
      'poll.run',
    ]);
    // M4: notify.slack 은 Slack 설정과 무관하게 항상 등록된다 (웹훅이 없으면 남은 pending 행을 skipped 로 정리)
    expect(queuesForLane('side', handlers)).toEqual(['notify.slack']);
  });
});

describe('워크스페이스 변경이 등록한 백필 작업의 처리', () => {
  it('활성 구성원의 backfill 작업은 실행되어 succeeded, 구성원은 done', async () => {
    const { deps, dartQueues, listCalls } = stubDeps();
    const first = await addCompany(db, code(1), ctx());
    const second = await addCompany(db, code(2), ctx());
    expect(await processNextJob(deps, dartQueues)).toBe('processed');
    expect(await processNextJob(deps, dartQueues)).toBe('processed');
    expect(await processNextJob(deps, dartQueues)).toBe('idle');
    for (const res of [first, second]) {
      expect(await getJob(db, res.backfillJobId!)).toMatchObject({
        queue: 'backfill.company',
        status: 'succeeded',
        attempts: 1,
        dedupeKey: `backfill:${res.memberId}`,
      });
    }
    expect(listCalls).toHaveLength(2);
    const members = await db.select().from(workspaceMember);
    expect(members.every((m) => m.backfillStatus === 'done')).toBe(true);
  });

  it('제거된 구성원의 backfill 작업은 no-op: OpenDART 호출 0회, 작업 succeeded, 구성원 상태 그대로', async () => {
    const { deps, dartQueues, listCalls } = stubDeps();
    const second = await addCompany(db, code(2), ctx());
    clock.advance(1000);
    await removeCompany(db, code(2), ctx());
    expect(await processNextJob(deps, dartQueues)).toBe('processed');
    expect((await getJob(db, second.backfillJobId!))?.status).toBe('succeeded');
    expect(listCalls).toHaveLength(0);
    expect((await db.select().from(workspaceMember))[0]!.backfillStatus).toBe('pending');
    expect(await db.select().from(apiCallLedger)).toHaveLength(0);
  });

  it('기본 워커 설정(DEFAULT_WORKER_JOB_CONFIG)으로 재추가 작업은 따라잡기 기간으로 실행된다 (ADR-034)', async () => {
    expect(DEFAULT_WORKER_JOB_CONFIG.backfill).toMatchObject({
      backfillDays: 90,
      catchUpOverlapDays: 7,
    });
    const { deps, dartQueues, listCalls } = stubDeps();
    await addCompany(db, code(2), ctx());
    await processNextJob(deps, dartQueues);
    clock.advance(1000);
    await removeCompany(db, code(2), ctx());
    clock.advance(2 * 24 * 3_600_000);
    const again = await addCompany(db, code(2), ctx());
    await processNextJob(deps, dartQueues);
    expect(await getJob(db, again.backfillJobId!)).toMatchObject({ status: 'succeeded' });
    // 시계 2026-03-02 09:00 KST: 최초는 90일 전(20251202)부터, 재추가는 마지막 성공(03-02) − 7일 = 20260223
    expect(listCalls).toHaveLength(2);
    expect(listCalls[0]).toMatchObject({ bgnDe: '20251202', endDe: '20260302' });
    expect(listCalls[1]).toMatchObject({ bgnDe: '20260223', endDe: '20260304' });
  });

  it('이미 done 인 구성원의 중복 작업도 no-op (done 을 되돌리지 않는다)', async () => {
    const { deps, dartQueues, listCalls } = stubDeps();
    const second = await addCompany(db, code(2), ctx());
    await processNextJob(deps, dartQueues);
    expect(listCalls).toHaveLength(1);
    await enqueueJob(
      db,
      'backfill.company',
      { corpCode: code(2), memberId: second.memberId },
      { now: clock.now() },
    );
    await processNextJob(deps, dartQueues);
    expect(listCalls).toHaveLength(1);
    expect((await db.select().from(workspaceMember))[0]!.backfillStatus).toBe('done');
  });

  it('같은 레인의 master.sync 와 backfill 작업이 함께 정상 처리된다', async () => {
    const { deps, dartQueues } = stubDeps();
    const second = await addCompany(db, code(2), ctx());
    const sync = await enqueueJob(db, 'master.sync', { reason: 'manual' }, { now: clock.now() });
    expect(await processNextJob(deps, dartQueues)).toBe('processed');
    expect(await processNextJob(deps, dartQueues)).toBe('processed');
    expect((await getJob(db, sync.id!))?.status).toBe('succeeded');
    expect((await getJob(db, second.backfillJobId!))?.status).toBe('succeeded');
    expect(downloads).toHaveLength(1);
  });

  it('같은 구성원의 활성 backfill 작업은 dedupe 키로 중복 등록되지 않는다', async () => {
    const res = await addCompany(db, code(2), ctx());
    const dup = await enqueueJob(
      db,
      'backfill.company',
      { corpCode: code(2), memberId: res.memberId },
      { now: clock.now() },
    );
    expect(dup.deduped).toBe(true);
  });

  it('실제 클라이언트 하네스로 실행해도 환경 오류 없이 done 으로 끝난다 (fake fetch)', async () => {
    const h = createIngestHarness({ db });
    const handlers = createHandlers({ db, client: h.client });
    const second = await addCompany(db, code(3), { now: h.clock.now(), actor: 'admin' });
    const deps = { db, clock: h.clock, logger: noopLogger, workerId: 'w', handlers };
    await processNextJob(deps, queuesForLane('dart', handlers));
    expect((await getJob(db, second.backfillJobId!))?.status).toBe('succeeded');
    expect(h.listCalls()).toHaveLength(1);
  });
});

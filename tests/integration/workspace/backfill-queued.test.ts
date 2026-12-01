// M1: backfill.company 핸들러는 등록하지 않는다 (실제 백필은 M2).
// 실행기는 핸들러가 등록된 큐만 클레임하므로, 워크스페이스 변경이 등록한 백필 작업은 queued 로 남아야 한다.
// (스텁이 작업을 성공 처리해 버리면 M2 에서 백필이 영영 실행되지 않기 때문이다)
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { getJob } from '@/core/jobs/queue';
import { enqueueJob } from '@/core/jobs/queues';
import { processNextJob, queuesForLane } from '@/core/jobs/runner';
import { noopLogger } from '@/core/shared/logger';
import { addPeer, removePeer, setOurCompany } from '@/core/workspace/service';
import { corp } from '@/db/schema/master';
import { apiCallLedger } from '@/db/schema/ops';
import { workspaceMember } from '@/db/schema/workspace';
import { createHandlers } from '@/worker/handlers';
import { createFakeClock } from '../../support/clock';
import { buildCorpCodeZip } from '../../support/corp-zip';
import { createTestDb, truncateAll } from '../../support/db';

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
const deps = () => ({
  db,
  clock,
  logger: noopLogger,
  workerId: 'test-worker',
  handlers: createHandlers({
    db,
    client: {
      downloadCorpCode: async (c: unknown) => {
        downloads.push(c);
        return zip;
      },
    } as never,
  }),
});
/** 워커가 dart 레인에서 클레임하는 큐 */
const dartQueues = () => queuesForLane('dart', deps().handlers);

describe('backfill.company 는 M1 에서 클레임되지 않는다', () => {
  it('핸들러 레지스트리에는 master.sync 만 있고 dart 레인 큐 목록에도 backfill.company 가 없다', () => {
    expect(Object.keys(deps().handlers)).toEqual(['master.sync']);
    expect(dartQueues()).toEqual(['master.sync']);
    expect(queuesForLane('side', deps().handlers)).toEqual([]);
  });

  it('구성원 추가로 등록된 backfill 작업은 실행기가 돌아도 queued 로 남는다 (시도 0, 구성원 pending)', async () => {
    const our = await setOurCompany(db, code(1), ctx());
    const peer = await addPeer(db, code(2), ctx());
    for (let i = 0; i < 3; i++) expect(await processNextJob(deps(), dartQueues())).toBe('idle');

    for (const res of [our, peer]) {
      const job = await getJob(db, res.backfillJobId!);
      expect(job).toMatchObject({
        queue: 'backfill.company',
        status: 'queued',
        attempts: 0,
        lockedBy: null,
        lockedUntil: null,
        startedAt: null,
        finishedAt: null,
        lastError: null,
        dedupeKey: `backfill:${res.memberId}`,
      });
    }
    const members = await db.select().from(workspaceMember);
    expect(members.every((m) => m.backfillStatus === 'pending')).toBe(true);
  });

  it('제거된 구성원의 backfill 작업도 그대로 queued (M2 핸들러가 비활성 구성원을 no-op 처리한다)', async () => {
    const peer = await addPeer(db, code(2), ctx());
    clock.advance(1000);
    await removePeer(db, code(2), ctx());
    expect(await processNextJob(deps(), dartQueues())).toBe('idle');
    expect((await getJob(db, peer.backfillJobId!))?.status).toBe('queued');
  });

  it('M1 은 OpenDART 를 호출하지 않는다 (원장 0행)', async () => {
    await setOurCompany(db, code(1), ctx());
    await addPeer(db, code(2), ctx());
    await processNextJob(deps(), dartQueues());
    expect(await db.select().from(apiCallLedger)).toHaveLength(0);
    expect(downloads).toHaveLength(0);
  });

  it('같은 레인의 master.sync 는 정상 처리되고 backfill 작업은 계속 queued', async () => {
    const peer = await addPeer(db, code(2), ctx());
    const sync = await enqueueJob(db, 'master.sync', { reason: 'manual' }, { now: clock.now() });
    expect(await processNextJob(deps(), dartQueues())).toBe('processed');
    expect((await getJob(db, sync.id!))?.status).toBe('succeeded');
    expect(downloads).toHaveLength(1);
    expect(await processNextJob(deps(), dartQueues())).toBe('idle');
    expect((await getJob(db, peer.backfillJobId!))?.status).toBe('queued');
    expect(
      (
        await db
          .select()
          .from(corp)
          .where(eq(corp.corpCode, code(9)))
      ).length,
    ).toBe(1);
  });

  it('같은 구성원의 활성 backfill 작업은 dedupe 키로 중복 등록되지 않는다', async () => {
    const res = await addPeer(db, code(2), ctx());
    const dup = await enqueueJob(
      db,
      'backfill.company',
      { corpCode: code(2), memberId: res.memberId },
      { now: clock.now() },
    );
    expect(dup.deduped).toBe(true);
  });
});

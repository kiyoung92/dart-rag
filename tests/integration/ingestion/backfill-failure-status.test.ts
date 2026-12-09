// B3: 예상하지 못한 백필 실패(internal_error)도 회사 상태(last_error_class)에 남아 상태 화면에서 보이고, 작업은 재시도된다.
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getJob } from '@/core/jobs/queue';
import { processNextJob, queuesForLane } from '@/core/jobs/runner';
import { addCompany } from '@/core/workspace/service';
import { companyPollState } from '@/db/schema/filings';
import { getStatus } from '@/server/queries/status';
import { createHandlers } from '@/worker/handlers';
import { createTestDb, truncateAll } from '../../support/db';
import { installWebDeps, uninstallWebDeps } from '../../support/web';
import { code, createIngestHarness, listItem, paged, seedCorps } from '../../support/ingestion';

// M6: 상태·배너 읽기는 기본이 방문자 형태라 관리자 상세(진단 정보·설정 배너)가 필요한 단언은 관리자 옵션으로 호출한다
const ADMIN = { includeAdminDetails: true };

const { db, close } = createTestDb();

beforeEach(async () => {
  await truncateAll(db);
  await seedCorps(db, 2);
});
afterEach(() => uninstallWebDeps());
afterAll(async () => close());

/** transaction(공시 저장)만 실패하는 DB: ingestCompany 밖에서 던져지는 예상 밖 오류를 만든다 */
function dbFailingOnTransaction() {
  return new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === 'transaction') return () => Promise.reject(new Error('deadlock detected'));
      const v = Reflect.get(target, prop, receiver) as unknown;
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  }) as typeof db;
}

describe('백필 핸들러의 예상 밖 실패 기록', () => {
  it('예외가 나면 company_poll_state 에 internal_error 와 연속 실패가 기록되고 getStatus 에 보인다', async () => {
    const h = createIngestHarness({ db });
    await installWebDeps({ db, clock: h.clock });
    const added = await addCompany(db, code(2), { now: h.clock.now(), actor: 'admin' });
    h.onList(paged([[listItem(2, { rcept_no: '20260301000001' })]]));
    const handlers = createHandlers({ db: dbFailingOnTransaction(), client: h.client });
    const deps = { db, clock: h.clock, logger: h.captured.logger, workerId: 'w', handlers };
    expect(await processNextJob(deps, queuesForLane('dart', handlers))).toBe('processed');

    const [state] = await db
      .select()
      .from(companyPollState)
      .where(eq(companyPollState.corpCode, code(2)));
    expect(state).toMatchObject({
      lastErrorClass: 'internal_error',
      consecutiveFailures: 1,
      lastSuccessAt: null,
    });
    // 작업은 재시도 대기 (큐 백오프), 오류 메시지가 작업에도 남는다
    const job = (await getJob(db, added.backfillJobId!))!;
    expect(job).toMatchObject({ status: 'queued', attempts: 1 });
    expect(job.lastError).toContain('deadlock detected');

    const status = await getStatus(ADMIN, db);
    expect(status.companies.find((c) => c.corpCode === code(2))).toMatchObject({
      lastErrorClass: 'internal_error',
      consecutiveFailures: 1,
    });
  });

  it('연속으로 실패하면 연속 실패 수가 늘어난다', async () => {
    const h = createIngestHarness({ db });
    const added = await addCompany(db, code(2), { now: h.clock.now(), actor: 'admin' });
    h.onList(paged([[listItem(2, { rcept_no: '20260301000001' })]]));
    const handlers = createHandlers({ db: dbFailingOnTransaction(), client: h.client });
    const deps = { db, clock: h.clock, logger: h.captured.logger, workerId: 'w', handlers };
    await processNextJob(deps, queuesForLane('dart', handlers));
    h.clock.advance(60 * 60_000); // 큐 백오프 이후
    await processNextJob(deps, queuesForLane('dart', handlers));
    const [state] = await db
      .select()
      .from(companyPollState)
      .where(eq(companyPollState.corpCode, code(2)));
    expect(state!.consecutiveFailures).toBe(2);
    expect((await getJob(db, added.backfillJobId!))!.attempts).toBe(2);
  });

  it('정상 처리되면 오류 기록을 만들지 않는다', async () => {
    const h = createIngestHarness({ db });
    await addCompany(db, code(2), { now: h.clock.now(), actor: 'admin' });
    const handlers = createHandlers({ db, client: h.client });
    const deps = { db, clock: h.clock, logger: h.captured.logger, workerId: 'w', handlers };
    await processNextJob(deps, queuesForLane('dart', handlers));
    const [state] = await db
      .select()
      .from(companyPollState)
      .where(eq(companyPollState.corpCode, code(2)));
    expect(state).toMatchObject({ lastErrorClass: null, consecutiveFailures: 0 });
  });
});

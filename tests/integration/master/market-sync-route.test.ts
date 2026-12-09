// MK3: POST /api/admin/master/market-sync 는 작업을 등록만 한다 (202 {jobId}), 이미 대기/실행 중이면 409 already_running.
// AC27: 세션 없음 401, 교차 출처 403, 어떤 경우에도 외부 fetch 호출 0회.
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as marketSync } from '@/app/api/admin/master/market-sync/route';
import { POST as login } from '@/app/api/auth/login/route';
import { claim, complete } from '@/core/jobs/queue';
import { enqueueJob } from '@/core/jobs/queues';
import { jobs } from '@/db/schema/ops';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { installWebDeps, loginAsAdmin, makeRequest, uninstallWebDeps } from '../../support/web';

const { db, close } = createTestDb();
const clock = createFakeClock('2026-03-03T01:00:00.000Z');
let cookie: string;
const PATH = '/api/admin/master/market-sync';

beforeEach(async () => {
  clock.set('2026-03-03T01:00:00.000Z');
  await truncateAll(db);
  await installWebDeps({ db, clock });
  cookie = await loginAsAdmin(login);
});
afterEach(() => {
  uninstallWebDeps();
  vi.restoreAllMocks();
});
afterAll(async () => close());

const post = (opts: Parameters<typeof makeRequest>[2] = {}) =>
  marketSync(makeRequest('POST', PATH, opts));

describe('POST /api/admin/master/market-sync', () => {
  it('세션이 없으면 401 이고 작업은 등록되지 않는다', async () => {
    const res = await post();
    expect(res.status).toBe(401);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('unauthorized');
    expect(await db.select().from(jobs)).toHaveLength(0);
  });

  it.each([
    ['다른 Origin', { origin: 'https://evil.example' }],
    ['Sec-Fetch-Site: cross-site', { secFetchSite: 'cross-site' }],
  ])('세션이 있어도 교차 출처(%s)는 403, 작업 없음', async (_n, extra) => {
    const res = await post({ cookie, ...extra });
    expect(res.status).toBe(403);
    expect(await db.select().from(jobs)).toHaveLength(0);
  });

  it('CSRF 헤더(X-Requested-With)가 없으면 403', async () => {
    const res = await post({ cookie, csrfHeader: false });
    expect(res.status).toBe(403);
    expect(await db.select().from(jobs)).toHaveLength(0);
  });

  it('성공: 202 {jobId}, master.market_sync 작업만 등록하고 외부 fetch 는 0회', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const res = await post({ cookie });
    expect(res.status).toBe(202);
    const body = (await res.json()) as { jobId: number };
    expect(Object.keys(body)).toEqual(['jobId']);
    const rows = await db.select().from(jobs);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: body.jobId,
      queue: 'master.market_sync',
      status: 'queued',
      dedupeKey: 'master.market_sync',
      payload: { reason: 'manual' },
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('이미 대기 중이면 409 already_running 이고 작업은 1건 그대로', async () => {
    expect((await post({ cookie })).status).toBe(202);
    const res = await post({ cookie });
    expect(res.status).toBe(409);
    const err = ((await res.json()) as { error: { code: string; message: string } }).error;
    expect(err.code).toBe('already_running');
    expect(err.message).toMatch(/[가-힣]/);
    expect(await db.select().from(jobs)).toHaveLength(1);
  });

  it('실행 중이어도 409, 완료된 뒤에는 다시 202', async () => {
    const first = (await (await post({ cookie })).json()) as { jobId: number };
    const [job] = await claim(db, {
      queues: ['master.market_sync'],
      workerId: 'w',
      now: clock.now(),
      leaseMs: 60_000,
      limit: 1,
    });
    expect(job!.id).toBe(first.jobId);
    expect((await post({ cookie })).status).toBe(409);
    await complete(db, job!.id, { workerId: 'w', attempt: job!.attempts, now: clock.now() });
    const again = await post({ cookie });
    expect(again.status).toBe(202);
    expect(((await again.json()) as { jobId: number }).jobId).not.toBe(first.jobId);
    expect(
      (await db.select().from(jobs).where(eq(jobs.queue, 'master.market_sync')))
        .map((j) => j.status)
        .sort(),
    ).toEqual(['queued', 'succeeded']);
  });

  it('master.sync 작업이 대기 중이어도 market-sync 등록은 막히지 않는다 (큐별 dedupe)', async () => {
    await enqueueJob(db, 'master.sync', { reason: 'manual' }, { now: clock.now() });
    expect((await post({ cookie })).status).toBe(202);
  });
});

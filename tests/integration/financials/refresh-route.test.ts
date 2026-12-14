// P3-M1 (P3-15 갱신 라우트 부분, P3-19): POST /api/admin/financials/refresh — 작업만 등록한다 (202 {jobId}).
// 검사 순서 401 → 403 → 429 → 412(master_empty) → 409(already_running) → 202, 동시 요청은 하나만 202, 외부 fetch 0회.
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as refresh } from '@/app/api/admin/financials/refresh/route';
import { POST as login } from '@/app/api/auth/login/route';
import { claim, complete } from '@/core/jobs/queue';
import { enqueueJob } from '@/core/jobs/queues';
import { jobs } from '@/db/schema/ops';
import {
  FIN_REFRESH_ALREADY_RUNNING_MESSAGE,
  FIN_REFRESH_MASTER_EMPTY_MESSAGE,
} from '@/server/contracts';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { seedListed } from '../../support/fin-bulk';
import { installWebDeps, loginAsAdmin, makeRequest, uninstallWebDeps } from '../../support/web';

const { db, close } = createTestDb({ max: 20 });
const clock = createFakeClock('2026-12-15T03:00:00.000Z');
let cookie: string;
const PATH = '/api/admin/financials/refresh';

async function install(limit?: number) {
  await installWebDeps({
    db,
    clock,
    ...(limit !== undefined ? { adminMutationRateLimitPerMin: limit } : {}),
  });
}

beforeEach(async () => {
  clock.set('2026-12-15T03:00:00.000Z');
  await truncateAll(db);
  await install();
  cookie = await loginAsAdmin(login);
});
afterEach(() => {
  uninstallWebDeps();
  vi.restoreAllMocks();
});
afterAll(async () => close());

const post = (opts: Parameters<typeof makeRequest>[2] = {}) =>
  refresh(makeRequest('POST', PATH, opts));
const finJobs = () => db.select().from(jobs).where(eq(jobs.queue, 'fin.bulk_load'));
const errBody = async (res: Response) =>
  ((await res.json()) as { error: { code: string; message: string } }).error;

describe('인증·CSRF (P3-15)', () => {
  it('세션이 없으면 401 이고 작업은 등록되지 않는다 (상장사가 있어도)', async () => {
    await seedListed(db, 3);
    const res = await post();
    expect(res.status).toBe(401);
    expect((await errBody(res)).code).toBe('unauthorized');
    expect(await finJobs()).toHaveLength(0);
  });

  it('세션이 없으면 마스터가 비어 있어도 412 가 아니라 401 이다 (순서: 401 이 먼저)', async () => {
    expect((await post()).status).toBe(401);
  });

  it.each([
    ['다른 Origin', { origin: 'https://evil.example' }],
    ['Sec-Fetch-Site: cross-site', { secFetchSite: 'cross-site' }],
  ])('세션이 있어도 교차 출처(%s)는 403, 작업 없음', async (_n, extra) => {
    await seedListed(db, 3);
    const res = await post({ cookie, ...extra });
    expect(res.status).toBe(403);
    expect(await finJobs()).toHaveLength(0);
  });

  it('CSRF 헤더(X-Requested-With)가 없으면 403 이다', async () => {
    await seedListed(db, 3);
    const res = await post({ cookie, csrfHeader: false });
    expect(res.status).toBe(403);
    expect(await finJobs()).toHaveLength(0);
  });

  it('403 은 마스터가 비어 있어도 412 보다 먼저다', async () => {
    const res = await post({ cookie, origin: 'https://evil.example' });
    expect(res.status).toBe(403);
  });
});

describe('429 (P3-15: admin.mutation 상한)', () => {
  it('상한을 넘으면 429 rate_limited + Retry-After 이고 409 보다 먼저 판정되어 작업 수가 늘지 않는다', async () => {
    uninstallWebDeps();
    await install(1);
    cookie = await loginAsAdmin(login);
    await seedListed(db, 3);
    expect((await post({ cookie })).status).toBe(202);
    const res = await post({ cookie }); // 활성 작업이 있어 비즈니스 규칙으로는 409 지만 상한이 먼저다
    expect(res.status).toBe(429);
    expect((await errBody(res)).code).toBe('rate_limited');
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await finJobs()).toHaveLength(1);
  });

  it('429 는 마스터가 비어 있어도 412 보다 먼저다', async () => {
    uninstallWebDeps();
    await install(1);
    cookie = await loginAsAdmin(login);
    expect((await post({ cookie })).status).toBe(412); // 첫 요청은 상한을 쓴다
    const res = await post({ cookie });
    expect(res.status).toBe(429);
  });
});

describe('412 master_empty', () => {
  it('상장사(stock_code)가 하나도 없으면 412 master_empty + 한국어 메시지, 작업은 등록되지 않는다', async () => {
    const res = await post({ cookie });
    expect(res.status).toBe(412);
    const err = await errBody(res);
    expect(err).toEqual({ code: 'master_empty', message: FIN_REFRESH_MASTER_EMPTY_MESSAGE });
    expect(err.message).toMatch(/[가-힣]/);
    expect(await finJobs()).toHaveLength(0);
  });

  it('회사 행이 있어도 모두 비상장(stock_code 없음)이면 412 이다', async () => {
    await seedListed(db, 2);
    await db.execute(sql`UPDATE corp SET stock_code = NULL`);
    expect((await post({ cookie })).status).toBe(412);
    expect(await finJobs()).toHaveLength(0);
  });

  it('412 는 409 보다 먼저다 (마스터가 비었는데 활성 작업이 남아 있어도 412)', async () => {
    await enqueueJob(db, 'fin.bulk_load', { reason: 'scheduled' }, { now: clock.now() });
    expect((await post({ cookie })).status).toBe(412);
    expect(await finJobs()).toHaveLength(1);
  });
});

describe('202 / 409', () => {
  beforeEach(async () => {
    await seedListed(db, 3);
  });

  it('성공: 202 {jobId} 만 돌려주고 fin.bulk_load 작업 1건(reason manual)을 등록하며 외부 fetch 는 0회다', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const res = await post({ cookie });
    expect(res.status).toBe(202);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as { jobId: number };
    expect(Object.keys(body)).toEqual(['jobId']);
    const rows = await finJobs();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: body.jobId,
      queue: 'fin.bulk_load',
      status: 'queued',
      dedupeKey: 'fin.bulk_load',
      // 수동 요청 시각이 payload 에 들어간다 (양보 후 재실행에서 이미 갱신한 기간을 다시 받지 않기 위함)
      payload: { reason: 'manual', requestedAt: clock.now().toISOString() },
      priority: -10,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('이미 대기 중이면 409 already_running 이고 작업은 1건 그대로다', async () => {
    expect((await post({ cookie })).status).toBe(202);
    const res = await post({ cookie });
    expect(res.status).toBe(409);
    const err = await errBody(res);
    expect(err).toEqual({ code: 'already_running', message: FIN_REFRESH_ALREADY_RUNNING_MESSAGE });
    expect(err.message).toMatch(/[가-힣]/);
    expect(await finJobs()).toHaveLength(1);
  });

  it('스케줄러가 먼저 등록한 작업(reason scheduled)이 있어도 409 이고 두 번째 작업을 만들지 않는다', async () => {
    await enqueueJob(db, 'fin.bulk_load', { reason: 'scheduled' }, { now: clock.now() });
    expect((await post({ cookie })).status).toBe(409);
    expect(await finJobs()).toHaveLength(1);
  });

  it('실행 중이어도 409, 끝난 뒤에는 다시 202 다', async () => {
    const first = (await (await post({ cookie })).json()) as { jobId: number };
    const [job] = await claim(db, {
      queues: ['fin.bulk_load'],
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
    expect((await finJobs()).map((j) => j.status).sort()).toEqual(['queued', 'succeeded']);
  });

  it('다른 큐(master.sync, master.market_sync)의 활성 작업은 막지 않는다 (큐별 dedupe)', async () => {
    await enqueueJob(db, 'master.sync', { reason: 'manual' }, { now: clock.now() });
    await enqueueJob(db, 'master.market_sync', { reason: 'manual' }, { now: clock.now() });
    expect((await post({ cookie })).status).toBe(202);
  });
});

describe('동시 요청 (P3-19: 활성 작업은 최대 1건)', () => {
  it('동시에 8번 요청해도 202 는 정확히 1번이고 나머지는 409 이며 작업 행은 1건이다', async () => {
    await seedListed(db, 3);
    const results = await Promise.all(Array.from({ length: 8 }, () => post({ cookie })));
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([202, 409, 409, 409, 409, 409, 409, 409]);
    const accepted = results.find((r) => r.status === 202)!;
    const body = (await accepted.json()) as { jobId: number };
    const rows = await finJobs();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe(body.jobId);
    for (const r of results.filter((x) => x.status === 409)) {
      expect((await errBody(r)).code).toBe('already_running');
    }
  });
});

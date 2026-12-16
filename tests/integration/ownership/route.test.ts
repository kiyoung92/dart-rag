// P4-8·P4-9: POST /api/admin/ownership/refresh — 작업만 등록한다 (202 {jobId}).
// 검사 순서 401 → 403 → 429 → 400(invalid_input) → 404(not_watched) → 409(already_running) → 202,
// 회사별 dedupe 로 동시 요청도 한 건만 등록, 이전 관심 회사·관심 회사가 아닌 회사는 404, 외부 fetch 0회, 감사 기록·423 없음.
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as ownershipRefresh } from '@/app/api/admin/ownership/refresh/route';
import { POST as login } from '@/app/api/auth/login/route';
import { claim, complete } from '@/core/jobs/queue';
import { enqueueJob } from '@/core/jobs/queues';
import { setDartHalt } from '@/core/opendart/guard';
import { enqueueDueOwnershipRefreshes } from '@/core/ownership/sweep';
import { jobs } from '@/db/schema/ops';
import {
  OWNERSHIP_REFRESH_ALREADY_RUNNING_MESSAGE,
  OWNERSHIP_REFRESH_NOT_WATCHED_MESSAGE,
} from '@/server/contracts';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { seedListed } from '../../support/fin-bulk';
import { code, seedMember } from '../../support/ingestion';
import { installWebDeps, loginAsAdmin, makeRequest, uninstallWebDeps } from '../../support/web';

const { db, close } = createTestDb({ max: 20 });
const clock = createFakeClock('2026-12-15T03:00:00.000Z');
let cookie: string;
const PATH = '/api/admin/ownership/refresh';
const CORP = code(2);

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
  await seedListed(db, 5);
});
afterEach(() => {
  uninstallWebDeps();
  vi.restoreAllMocks();
});
afterAll(async () => close());

const post = (corpCode: unknown = CORP, opts: Parameters<typeof makeRequest>[2] = {}) =>
  ownershipRefresh(makeRequest('POST', PATH, { json: { corpCode }, ...opts }));
const postRaw = (opts: Parameters<typeof makeRequest>[2] = {}) =>
  ownershipRefresh(makeRequest('POST', PATH, opts));
const ownJobs = () => db.select().from(jobs).where(eq(jobs.queue, 'ownership.refresh'));
const errBody = async (res: Response) =>
  ((await res.json()) as { error: { code: string; message: string } }).error;

describe('인증·CSRF (P4-9)', () => {
  it('세션이 없으면 401 이고 작업은 등록되지 않는다 (관심 회사가 있어도)', async () => {
    await seedMember(db, { n: 2 });
    const res = await post();
    expect(res.status).toBe(401);
    expect((await errBody(res)).code).toBe('unauthorized');
    expect(await ownJobs()).toHaveLength(0);
  });

  it('세션이 없으면 본문이 잘못돼도 400 이 아니라 401 이다 (순서: 401 이 먼저)', async () => {
    expect((await postRaw({ body: '{broken' })).status).toBe(401);
    expect((await post('abc')).status).toBe(401);
    expect((await post(code(99))).status).toBe(401);
  });

  it.each([
    ['다른 Origin', { origin: 'https://evil.example' }],
    ['Sec-Fetch-Site: cross-site', { secFetchSite: 'cross-site' }],
  ])('세션이 있어도 교차 출처(%s)는 403, 작업 없음', async (_n, extra) => {
    await seedMember(db, { n: 2 });
    const res = await post(CORP, { cookie, ...extra });
    expect(res.status).toBe(403);
    expect(await ownJobs()).toHaveLength(0);
  });

  it('CSRF 헤더(X-Requested-With)가 없으면 403 이다', async () => {
    await seedMember(db, { n: 2 });
    const res = await post(CORP, { cookie, csrfHeader: false });
    expect(res.status).toBe(403);
    expect(await ownJobs()).toHaveLength(0);
  });

  it('403 은 400·404 보다 먼저다 (교차 출처 + 잘못된 본문·관심 회사가 아닌 회사)', async () => {
    expect((await post('abc', { cookie, origin: 'https://evil.example' })).status).toBe(403);
    expect((await post(code(99), { cookie, origin: 'https://evil.example' })).status).toBe(403);
  });
});

describe('429 (admin.mutation 상한)', () => {
  it('상한을 넘으면 429 rate_limited + Retry-After 이고 409 보다 먼저 판정되어 작업 수가 늘지 않는다', async () => {
    uninstallWebDeps();
    await install(1);
    cookie = await loginAsAdmin(login);
    await seedMember(db, { n: 2 });
    expect((await post(CORP, { cookie })).status).toBe(202);
    const res = await post(CORP, { cookie }); // 활성 작업이 있어 비즈니스 규칙으로는 409 지만 상한이 먼저다
    expect(res.status).toBe(429);
    expect((await errBody(res)).code).toBe('rate_limited');
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await ownJobs()).toHaveLength(1);
  });

  it('429 는 400·404 보다 먼저다 (상한을 쓴 뒤 잘못된 본문·관심 회사가 아닌 회사도 429)', async () => {
    uninstallWebDeps();
    await install(1);
    cookie = await loginAsAdmin(login);
    expect((await post('abc', { cookie })).status).toBe(400); // 첫 요청이 상한을 쓴다
    expect((await post('abc', { cookie })).status).toBe(429);
    expect((await post(code(99), { cookie })).status).toBe(429);
  });
});

describe('400 invalid_input', () => {
  it.each([
    ['형식이 틀린 코드', { corpCode: 'abc' }],
    ['7자리', { corpCode: '0000007' }],
    ['9자리', { corpCode: '000000071' }],
    ['숫자가 아닌 문자 포함', { corpCode: '0000000a' }],
    ['쉼표 목록(주입 시도)', { corpCode: '00000001,00000002' }],
    ['숫자 타입', { corpCode: 7 }],
    ['null', { corpCode: null }],
    ['corpCode 누락', {}],
    ['알 수 없는 필드(strict)', { corpCode: CORP, reason: 'manual' }],
    ['배열 본문', [CORP]],
  ])('%s → 400 invalid_input, 작업 없음', async (_n, body) => {
    await seedMember(db, { n: 2 });
    const res = await postRaw({ cookie, json: body });
    expect(res.status).toBe(400);
    const err = await errBody(res);
    expect(err.code).toBe('invalid_input');
    expect(err.message).toMatch(/[가-힣]/);
    expect(await ownJobs()).toHaveLength(0);
  });

  it('JSON 이 아닌 본문·빈 본문도 400 이다', async () => {
    await seedMember(db, { n: 2 });
    expect((await postRaw({ cookie, body: '{broken' })).status).toBe(400);
    expect((await postRaw({ cookie, body: '' })).status).toBe(400);
    expect((await postRaw({ cookie })).status).toBe(400);
    expect(await ownJobs()).toHaveLength(0);
  });

  it('400 은 404 보다 먼저다 (형식이 틀린 코드는 회사 조회 전에 거부)', async () => {
    expect((await post('0000zzzz', { cookie })).status).toBe(400);
  });
});

describe('404 not_watched', () => {
  it('관심 회사가 아닌 회사(멤버십 없음)는 404 not_watched + 한국어 메시지, 작업은 등록되지 않는다', async () => {
    const res = await post(CORP, { cookie });
    expect(res.status).toBe(404);
    const err = await errBody(res);
    expect(err).toEqual({ code: 'not_watched', message: OWNERSHIP_REFRESH_NOT_WATCHED_MESSAGE });
    expect(err.message).toMatch(/[가-힣]/);
    expect(await ownJobs()).toHaveLength(0);
  });

  it('회사 마스터에 없는 코드도 404 이다 (등록하지 않는다)', async () => {
    expect((await post(code(99), { cookie })).status).toBe(404);
    expect(await ownJobs()).toHaveLength(0);
  });

  it('이전 관심 회사(effective_to 지남)는 404 이다 (P4-25: 갱신 호출 없음)', async () => {
    await seedMember(db, { n: 2, to: '2026-06-01T00:00:00Z' });
    expect((await post(CORP, { cookie })).status).toBe(404);
    expect(await ownJobs()).toHaveLength(0);
  });

  it('이전 관심 회사였다가 다시 추가된 회사는 202 이다 (활성 멤버십 행 기준)', async () => {
    await seedMember(db, { n: 2, to: '2026-06-01T00:00:00Z' });
    await seedMember(db, { n: 2, from: '2026-09-01T00:00:00Z' });
    expect((await post(CORP, { cookie })).status).toBe(202);
  });

  it('비상장 회사도 활성 관심 회사면 202 이다 (D1)', async () => {
    await db.execute(sql`UPDATE corp SET stock_code = NULL WHERE corp_code = ${CORP}`);
    await seedMember(db, { n: 2 });
    expect((await post(CORP, { cookie })).status).toBe(202);
  });

  it('404 는 409 보다 먼저다 (관심 회사가 아닌 회사의 활성 작업이 남아 있어도 404)', async () => {
    await enqueueJob(
      db,
      'ownership.refresh',
      { corpCode: CORP, reason: 'scheduled' },
      { now: clock.now() },
    );
    expect((await post(CORP, { cookie })).status).toBe(404);
    expect(await ownJobs()).toHaveLength(1);
  });
});

describe('202 / 409', () => {
  beforeEach(async () => {
    await seedMember(db, { n: 2 });
    await seedMember(db, { n: 1 });
  });

  it('성공: 202 {jobId} 만 돌려주고 ownership.refresh 작업 1건(reason manual, requestedAt)을 등록하며 외부 fetch 는 0회다', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const res = await post(CORP, { cookie });
    expect(res.status).toBe(202);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as { jobId: number };
    expect(Object.keys(body)).toEqual(['jobId']);
    const rows = await ownJobs();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: body.jobId,
      queue: 'ownership.refresh',
      status: 'queued',
      dedupeKey: `ownership.refresh:${CORP}`,
      payload: { corpCode: CORP, reason: 'manual', requestedAt: clock.now().toISOString() },
      priority: -10,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    const ledger = await db.execute(sql`SELECT count(*)::int AS n FROM api_call_ledger`);
    expect((ledger.rows[0] as { n: number }).n).toBe(0);
  });

  it('감사 기록(admin_audit_log)을 만들지 않는다 (ADR-095 방식: 등록만 하는 멱등 요청)', async () => {
    const before = await db.execute(sql`SELECT count(*)::int AS n FROM admin_audit_log`);
    expect((await post(CORP, { cookie })).status).toBe(202);
    const after = await db.execute(sql`SELECT count(*)::int AS n FROM admin_audit_log`);
    expect(after.rows[0]).toEqual(before.rows[0]);
  });

  it('halt 중에도 등록한다 (423 없음, 워커가 해제 뒤 처리)', async () => {
    await setDartHalt(db, {
      reason: 'rate_limited',
      until: new Date(clock.now().getTime() + 3_600_000),
      dartStatus: '020',
      dartMessage: '',
      keyFingerprint: null,
      now: clock.now(),
    });
    expect((await post(CORP, { cookie })).status).toBe(202);
  });

  it('이미 대기 중이면 409 already_running 이고 작업은 1건 그대로다', async () => {
    expect((await post(CORP, { cookie })).status).toBe(202);
    const res = await post(CORP, { cookie });
    expect(res.status).toBe(409);
    const err = await errBody(res);
    expect(err).toEqual({
      code: 'already_running',
      message: OWNERSHIP_REFRESH_ALREADY_RUNNING_MESSAGE,
    });
    expect(err.message).toMatch(/[가-힣]/);
    expect(await ownJobs()).toHaveLength(1);
  });

  it('스케줄러가 먼저 등록한 작업(reason scheduled)이 있어도 409 이고 두 번째 작업을 만들지 않는다', async () => {
    await enqueueJob(
      db,
      'ownership.refresh',
      { corpCode: CORP, reason: 'scheduled' },
      { now: clock.now() },
    );
    expect((await post(CORP, { cookie })).status).toBe(409);
    const rows = await ownJobs();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.payload).toEqual({ corpCode: CORP, reason: 'scheduled' });
  });

  it('실행 중이어도 409, 끝난 뒤에는 다시 202 다', async () => {
    const first = (await (await post(CORP, { cookie })).json()) as { jobId: number };
    const [job] = await claim(db, {
      queues: ['ownership.refresh'],
      workerId: 'w',
      now: clock.now(),
      leaseMs: 60_000,
      limit: 1,
    });
    expect(job!.id).toBe(first.jobId);
    expect((await post(CORP, { cookie })).status).toBe(409);
    await complete(db, job!.id, { workerId: 'w', attempt: job!.attempts, now: clock.now() });
    const again = await post(CORP, { cookie });
    expect(again.status).toBe(202);
    expect(((await again.json()) as { jobId: number }).jobId).not.toBe(first.jobId);
    expect((await ownJobs()).map((j) => j.status).sort()).toEqual(['queued', 'succeeded']);
  });

  it('회사별 dedupe: 다른 회사의 활성 작업은 막지 않고, 다른 큐(fin.fetch_full)의 활성 작업도 막지 않는다', async () => {
    await enqueueJob(
      db,
      'ownership.refresh',
      { corpCode: code(1), reason: 'scheduled' },
      { now: clock.now() },
    );
    await enqueueJob(
      db,
      'fin.fetch_full',
      { corpCode: CORP, reason: 'manual' },
      { now: clock.now() },
    );
    expect((await post(CORP, { cookie })).status).toBe(202);
    expect((await ownJobs()).map((j) => j.dedupeKey).sort()).toEqual(
      [1, 2].map((n) => `ownership.refresh:${code(n)}`),
    );
  });
});

describe('동시 요청 (P4-8: 회사당 활성 작업은 최대 1건)', () => {
  beforeEach(async () => {
    for (const n of [1, 2, 3]) await seedMember(db, { n });
  });

  it('같은 회사에 동시에 8번 요청해도 202 는 정확히 1번이고 나머지는 409 이며 작업 행은 1건이다', async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () => post(CORP, { cookie })));
    expect(results.map((r) => r.status).sort()).toEqual([202, 409, 409, 409, 409, 409, 409, 409]);
    const accepted = results.find((r) => r.status === 202)!;
    const body = (await accepted.json()) as { jobId: number };
    const rows = await ownJobs();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe(body.jobId);
    for (const r of results.filter((x) => x.status === 409)) {
      expect((await errBody(r)).code).toBe('already_running');
    }
  });

  it('서로 다른 회사 3곳에 동시에 요청하면 각각 1건씩 202 이다', async () => {
    const results = await Promise.all([1, 2, 3, 1, 2, 3].map((n) => post(code(n), { cookie })));
    expect(results.map((r) => r.status).sort()).toEqual([202, 202, 202, 409, 409, 409]);
    expect(await ownJobs()).toHaveLength(3);
  });

  it('라우트와 스케줄러 스윕이 동시에 등록을 시도해도 같은 회사의 활성 작업은 1건이다 (경쟁)', async () => {
    const [res, enq] = await Promise.all([
      post(CORP, { cookie }),
      enqueueDueOwnershipRefreshes(db, clock.now(), { refreshDays: 7 }),
    ]);
    expect([202, 409]).toContain(res.status);
    expect(enq).toBeGreaterThanOrEqual(2); // 다른 두 회사는 스윕이 등록한다 (CORP 는 어느 쪽이든 1건)
    const mine = (await ownJobs()).filter((j) => j.dedupeKey === `ownership.refresh:${CORP}`);
    expect(mine).toHaveLength(1);
    expect(await ownJobs()).toHaveLength(3);
  });
});

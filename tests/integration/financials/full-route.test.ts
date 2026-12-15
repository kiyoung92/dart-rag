// P3-M3 (P3-15): POST /api/admin/financials/full-statements — 작업만 등록한다 (202 {jobId}).
// 검사 순서 401 → 403 → 429 → 400(invalid_input) → 404(corp_not_found) → 409(already_running) → 202,
// 회사별 dedupe 로 동시 요청도 한 건만 등록, 관심 회사가 아니어도 상장사면 가능, 외부 fetch 0회, 감사 기록·423 없음.
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as fullFetch } from '@/app/api/admin/financials/full-statements/route';
import { POST as login } from '@/app/api/auth/login/route';
import { claim, complete } from '@/core/jobs/queue';
import { enqueueJob } from '@/core/jobs/queues';
import { setDartHalt } from '@/core/opendart/guard';
import { jobs } from '@/db/schema/ops';
import {
  FIN_FULL_FETCH_ALREADY_RUNNING_MESSAGE,
  FIN_FULL_FETCH_NOT_FOUND_MESSAGE,
  FIN_FULL_FETCH_SUCCESS_MESSAGE,
} from '@/server/contracts';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { seedListed } from '../../support/fin-bulk';
import { code } from '../../support/ingestion';
import { installWebDeps, loginAsAdmin, makeRequest, uninstallWebDeps } from '../../support/web';

const { db, close } = createTestDb({ max: 20 });
const clock = createFakeClock('2026-12-15T03:00:00.000Z');
let cookie: string;
const PATH = '/api/admin/financials/full-statements';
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
});
afterEach(() => {
  uninstallWebDeps();
  vi.restoreAllMocks();
});
afterAll(async () => close());

const post = (corpCode: unknown = CORP, opts: Parameters<typeof makeRequest>[2] = {}) =>
  fullFetch(makeRequest('POST', PATH, { json: { corpCode }, ...opts }));
const postRaw = (opts: Parameters<typeof makeRequest>[2] = {}) =>
  fullFetch(makeRequest('POST', PATH, opts));
const fullJobs = () => db.select().from(jobs).where(eq(jobs.queue, 'fin.fetch_full'));
const errBody = async (res: Response) =>
  ((await res.json()) as { error: { code: string; message: string } }).error;

describe('인증·CSRF (P3-15)', () => {
  it('세션이 없으면 401 이고 작업은 등록되지 않는다 (상장사가 있어도)', async () => {
    await seedListed(db, 3);
    const res = await post();
    expect(res.status).toBe(401);
    expect((await errBody(res)).code).toBe('unauthorized');
    expect(await fullJobs()).toHaveLength(0);
  });

  it('세션이 없으면 본문이 잘못돼도 400 이 아니라 401 이다 (순서: 401 이 먼저)', async () => {
    expect((await postRaw({ body: '{broken' })).status).toBe(401);
    expect((await post('abc')).status).toBe(401);
  });

  it.each([
    ['다른 Origin', { origin: 'https://evil.example' }],
    ['Sec-Fetch-Site: cross-site', { secFetchSite: 'cross-site' }],
  ])('세션이 있어도 교차 출처(%s)는 403, 작업 없음', async (_n, extra) => {
    await seedListed(db, 3);
    const res = await post(CORP, { cookie, ...extra });
    expect(res.status).toBe(403);
    expect(await fullJobs()).toHaveLength(0);
  });

  it('CSRF 헤더(X-Requested-With)가 없으면 403 이다', async () => {
    await seedListed(db, 3);
    const res = await post(CORP, { cookie, csrfHeader: false });
    expect(res.status).toBe(403);
    expect(await fullJobs()).toHaveLength(0);
  });

  it('403 은 400·404 보다 먼저다 (교차 출처 + 잘못된 본문)', async () => {
    expect((await post('abc', { cookie, origin: 'https://evil.example' })).status).toBe(403);
    expect((await post(code(99), { cookie, origin: 'https://evil.example' })).status).toBe(403);
  });
});

describe('429 (admin.mutation 상한)', () => {
  it('상한을 넘으면 429 rate_limited + Retry-After 이고 409 보다 먼저 판정되어 작업 수가 늘지 않는다', async () => {
    uninstallWebDeps();
    await install(1);
    cookie = await loginAsAdmin(login);
    await seedListed(db, 3);
    expect((await post(CORP, { cookie })).status).toBe(202);
    const res = await post(CORP, { cookie }); // 활성 작업이 있어 비즈니스 규칙으로는 409 지만 상한이 먼저다
    expect(res.status).toBe(429);
    expect((await errBody(res)).code).toBe('rate_limited');
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await fullJobs()).toHaveLength(1);
  });

  it('429 는 400·404 보다 먼저다 (상한을 쓴 뒤 잘못된 본문·없는 회사도 429)', async () => {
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
    await seedListed(db, 3);
    const res = await postRaw({ cookie, json: body });
    expect(res.status).toBe(400);
    const err = await errBody(res);
    expect(err.code).toBe('invalid_input');
    expect(err.message).toMatch(/[가-힣]/);
    expect(await fullJobs()).toHaveLength(0);
  });

  it('JSON 이 아닌 본문·빈 본문도 400 이다', async () => {
    await seedListed(db, 3);
    expect((await postRaw({ cookie, body: '{broken' })).status).toBe(400);
    expect((await postRaw({ cookie, body: '' })).status).toBe(400);
    expect((await postRaw({ cookie })).status).toBe(400);
    expect(await fullJobs()).toHaveLength(0);
  });

  it('400 은 404 보다 먼저다 (형식이 틀린 코드는 회사 조회 전에 거부)', async () => {
    expect((await post('0000zzzz', { cookie })).status).toBe(400);
  });
});

describe('404 corp_not_found', () => {
  it('회사 마스터에 없는 코드는 404 corp_not_found + 한국어 메시지, 작업은 등록되지 않는다', async () => {
    await seedListed(db, 3);
    const res = await post(code(99), { cookie });
    expect(res.status).toBe(404);
    const err = await errBody(res);
    expect(err).toEqual({ code: 'corp_not_found', message: FIN_FULL_FETCH_NOT_FOUND_MESSAGE });
    expect(err.message).toMatch(/[가-힣]/);
    expect(await fullJobs()).toHaveLength(0);
  });

  it('비상장(stock_code 없음) 회사도 404 이다', async () => {
    await seedListed(db, 3);
    await db.execute(sql`UPDATE corp SET stock_code = NULL WHERE corp_code = ${CORP}`);
    expect((await post(CORP, { cookie })).status).toBe(404);
    expect(await fullJobs()).toHaveLength(0);
  });

  it('404 는 409 보다 먼저다 (없는 회사의 활성 작업이 남아 있어도 404)', async () => {
    await enqueueJob(
      db,
      'fin.fetch_full',
      { corpCode: code(99), reason: 'scheduled' },
      { now: clock.now() },
    );
    expect((await post(code(99), { cookie })).status).toBe(404);
    expect(await fullJobs()).toHaveLength(1);
  });
});

describe('202 / 409', () => {
  beforeEach(async () => {
    await seedListed(db, 3);
  });

  it('성공: 202 {jobId} 만 돌려주고 fin.fetch_full 작업 1건(reason manual, requestedAt)을 등록하며 외부 fetch 는 0회다', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const res = await post(CORP, { cookie });
    expect(res.status).toBe(202);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as { jobId: number };
    expect(Object.keys(body)).toEqual(['jobId']);
    const rows = await fullJobs();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: body.jobId,
      queue: 'fin.fetch_full',
      status: 'queued',
      dedupeKey: `fin.fetch_full:${CORP}`,
      payload: { corpCode: CORP, reason: 'manual', requestedAt: clock.now().toISOString() },
      priority: -10,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(FIN_FULL_FETCH_SUCCESS_MESSAGE).toMatch(/[가-힣]/);
  });

  it('관심 회사가 아니어도 상장사면 등록한다 (workspace_member 없음)', async () => {
    expect(
      (await db.execute(sql`SELECT count(*)::int AS n FROM workspace_member`)).rows[0],
    ).toEqual({ n: 0 });
    expect((await post(CORP, { cookie })).status).toBe(202);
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
      message: FIN_FULL_FETCH_ALREADY_RUNNING_MESSAGE,
    });
    expect(err.message).toMatch(/[가-힣]/);
    expect(await fullJobs()).toHaveLength(1);
  });

  it('스케줄러가 먼저 등록한 작업(reason scheduled)이 있어도 409 이고 두 번째 작업을 만들지 않는다', async () => {
    await enqueueJob(
      db,
      'fin.fetch_full',
      { corpCode: CORP, reason: 'scheduled' },
      { now: clock.now() },
    );
    expect((await post(CORP, { cookie })).status).toBe(409);
    const rows = await fullJobs();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.payload).toEqual({ corpCode: CORP, reason: 'scheduled' });
  });

  it('실행 중이어도 409, 끝난 뒤에는 다시 202 다', async () => {
    const first = (await (await post(CORP, { cookie })).json()) as { jobId: number };
    const [job] = await claim(db, {
      queues: ['fin.fetch_full'],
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
    expect((await fullJobs()).map((j) => j.status).sort()).toEqual(['queued', 'succeeded']);
  });

  it('회사별 dedupe: 다른 회사의 활성 작업은 막지 않고, 다른 큐(fin.bulk_load)의 활성 작업도 막지 않는다', async () => {
    await enqueueJob(
      db,
      'fin.fetch_full',
      { corpCode: code(1), reason: 'scheduled' },
      { now: clock.now() },
    );
    await enqueueJob(db, 'fin.bulk_load', { reason: 'manual' }, { now: clock.now() });
    expect((await post(CORP, { cookie })).status).toBe(202);
    expect((await post(code(3), { cookie })).status).toBe(202);
    expect((await fullJobs()).map((j) => j.dedupeKey).sort()).toEqual(
      [1, 2, 3].map((n) => `fin.fetch_full:${code(n)}`),
    );
  });
});

describe('동시 요청 (P3-15b: 회사당 활성 작업은 최대 1건)', () => {
  it('같은 회사에 동시에 8번 요청해도 202 는 정확히 1번이고 나머지는 409 이며 작업 행은 1건이다', async () => {
    await seedListed(db, 3);
    const results = await Promise.all(Array.from({ length: 8 }, () => post(CORP, { cookie })));
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([202, 409, 409, 409, 409, 409, 409, 409]);
    const accepted = results.find((r) => r.status === 202)!;
    const body = (await accepted.json()) as { jobId: number };
    const rows = await fullJobs();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe(body.jobId);
    for (const r of results.filter((x) => x.status === 409)) {
      expect((await errBody(r)).code).toBe('already_running');
    }
  });

  it('서로 다른 회사 3곳에 동시에 요청하면 각각 1건씩 202 이다', async () => {
    await seedListed(db, 3);
    const results = await Promise.all([1, 2, 3, 1, 2, 3].map((n) => post(code(n), { cookie })));
    expect(results.map((r) => r.status).sort()).toEqual([202, 202, 202, 409, 409, 409]);
    expect(await fullJobs()).toHaveLength(3);
  });
});

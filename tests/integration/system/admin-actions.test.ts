// M6-2 / M6-3 (ADR-049): POST /api/admin/poll/run-now, POST /api/admin/system/clear-halt
// - 오류 확인 순서: 401 → 403 → 429 → (423 | 409)
// - run-now: 202 {jobId} + poll.run(manual) 1건 + 감사 1행 / 423(중단 중) / 409(폴링 대기·실행 중), 거부 시 쓰기 없음
// - clear-halt: config_error 만 지움(204 + 감사 + 로그) / 다른 사유 409 / 중단 없음·만료 204(멱등, 쓰기 없음)
// - 감사 detail 에 dartMessage·keyFingerprint 가 없다, 외부 fetch 0회, 모든 요청이 admin.mutation 을 소비한다
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as runNow } from '@/app/api/admin/poll/run-now/route';
import { POST as clearHalt } from '@/app/api/admin/system/clear-halt/route';
import { POST as login } from '@/app/api/auth/login/route';
import { enqueueJob } from '@/core/jobs/queues';
import { assertDartCallAllowed, getDartHalt, setDartHalt } from '@/core/opendart/guard';
import { clearRegisteredSecrets } from '@/core/shared/logger';
import { adminAuditLog, jobs, rateLimitBucket, systemState } from '@/db/schema/ops';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import {
  installWebDeps,
  loginAsAdmin,
  makeRequest,
  uninstallWebDeps,
  type RequestOptions,
  type WebTestContext,
} from '../../support/web';

const { db, close } = createTestDb({ max: 20 });
const clock = createFakeClock('2026-03-02T00:00:00.000Z');
const NOW = () => clock.now();
let web: WebTestContext;
let cookie: string;

const MSG_HALTED =
  'OpenDART 호출이 중단된 상태라 지금 폴링할 수 없습니다. 중단이 풀린 뒤 다시 시도하세요.';
const MSG_RUNNING = '폴링이 이미 대기 중이거나 실행 중입니다.';
const MSG_NOT_CONFIG =
  '인증키 설정 오류로 인한 중단만 해제할 수 있습니다. 한도 초과·점검 중단은 자동으로 풀립니다.';
const SECRET_MSG = '등록되지 않은 인증키입니다 SENTINEL-DART-MESSAGE';
const FINGERPRINT = 'abcd1234ef';

async function install(limit?: number) {
  web = await installWebDeps({
    db,
    clock,
    ...(limit !== undefined ? { adminMutationRateLimitPerMin: limit } : {}),
  });
}

beforeEach(async () => {
  clearRegisteredSecrets();
  clock.set('2026-03-02T00:00:00.000Z');
  await truncateAll(db);
  await install();
  cookie = await loginAsAdmin(login);
});
afterEach(() => {
  uninstallWebDeps();
  clearRegisteredSecrets();
  vi.restoreAllMocks();
});
afterAll(async () => close());

const call = (route: typeof runNow, path: string, o: RequestOptions = {}) =>
  route(makeRequest('POST', path, { cookie, ...o }));
const doRun = (o: RequestOptions = {}) => call(runNow, '/api/admin/poll/run-now', o);
const doClear = (o: RequestOptions = {}) => call(clearHalt, '/api/admin/system/clear-halt', o);

const halt = (over: Partial<Parameters<typeof setDartHalt>[1]> = {}) =>
  setDartHalt(db, {
    reason: 'config_error',
    until: null,
    dartStatus: '010',
    dartMessage: SECRET_MSG,
    keyFingerprint: FINGERPRINT,
    now: NOW(),
    ...over,
  });
const pollJobs = () => db.select().from(jobs).where(eq(jobs.queue, 'poll.run')).orderBy(jobs.id);
const audits = () => db.select().from(adminAuditLog).orderBy(adminAuditLog.id);
const haltRow = async () =>
  (await db.select().from(systemState).where(eq(systemState.key, 'dart_halt')))[0];
const bucketCount = async () => (await db.select().from(rateLimitBucket))[0]?.count ?? 0;

async function errorOf(res: Response) {
  const body = (await res.json()) as { error: { code: string; message: string } };
  expect(Object.keys(body)).toEqual(['error']);
  expect(body.error.message).toMatch(/[가-힣]/);
  return body.error;
}

describe('POST /api/admin/poll/run-now (M6-3)', () => {
  it('202 {jobId}: poll.run(manual) 1건, 정기 슬롯 필드 없음, dedupe=poll, 감사 1행, 로그', async () => {
    const res = await doRun();
    expect(res.status).toBe(202);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as { jobId: number };
    expect(Object.keys(body)).toEqual(['jobId']);

    const rows = await pollJobs();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: body.jobId,
      queue: 'poll.run',
      status: 'queued',
      dedupeKey: 'poll',
      payload: { kind: 'manual' },
      maxAttempts: 1,
    });
    expect(rows[0]!.payload).not.toHaveProperty('slotStart');

    const log = await audits();
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      actor: 'admin',
      action: 'poll.run_now',
      target: null,
      detail: { jobId: body.jobId },
    });
    expect(log[0]!.occurredAt.toISOString()).toBe(NOW().toISOString());
    expect(
      web.captured.records.some((r) => r.msg === 'poll.run_now_enqueued' && r.jobId === body.jobId),
    ).toBe(true);
  });

  it('요청 본문은 무시된다 (이상한 JSON 이어도 202)', async () => {
    const res = await doRun({ body: '{"kind":"scheduled","slotStart":"2020-01-01T00:00:00Z"}' });
    expect(res.status).toBe(202);
    expect((await pollJobs())[0]!.payload).toEqual({ kind: 'manual' });
  });

  it('409 already_running: 대기 중인 폴링이 있으면 새 작업·감사 행이 생기지 않는다', async () => {
    expect((await doRun()).status).toBe(202);
    const res = await doRun();
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toEqual({ code: 'already_running', message: MSG_RUNNING });
    expect(await pollJobs()).toHaveLength(1);
    expect(await audits()).toHaveLength(1);
  });

  it('409: 정기 폴링(kind scheduled)이 대기 중이어도 같은 dedupe 키라 거부된다', async () => {
    await enqueueJob(
      db,
      'poll.run',
      { kind: 'scheduled', slotStart: NOW().toISOString() },
      { now: NOW() },
    );
    const res = await doRun();
    expect(res.status).toBe(409);
    expect(await pollJobs()).toHaveLength(1);
    expect(await audits()).toHaveLength(0);
  });

  it('409: 실행 중(running) 폴링이 있어도 거부된다', async () => {
    await enqueueJob(db, 'poll.run', { kind: 'scheduled' }, { now: NOW() });
    await db
      .update(jobs)
      .set({ status: 'running', lockedBy: 'w', lockedUntil: new Date(NOW().getTime() + 60_000) });
    expect((await doRun()).status).toBe(409);
    expect(await audits()).toHaveLength(0);
  });

  it('종료된(succeeded) 폴링 작업은 막지 않는다', async () => {
    const first = await enqueueJob(db, 'poll.run', { kind: 'manual' }, { now: NOW() });
    await db.update(jobs).set({ status: 'succeeded', finishedAt: NOW() });
    const res = await doRun();
    expect(res.status).toBe(202);
    expect(((await res.json()) as { jobId: number }).jobId).not.toBe(first.id);
  });

  it.each([
    ['config_error', { reason: 'config_error' as const, until: null }],
    [
      'rate_limited',
      {
        reason: 'rate_limited' as const,
        until: new Date('2026-03-02T15:05:00.000Z'),
        dartStatus: '020',
      },
    ],
    [
      'maintenance',
      {
        reason: 'maintenance' as const,
        until: new Date('2026-03-02T06:00:00.000Z'),
        dartStatus: '800',
      },
    ],
  ])('423 dart_halted: 중단(%s) 중이면 등록하지 않고 감사 행도 없다', async (_n, over) => {
    await halt(over);
    const res = await doRun();
    expect(res.status).toBe(423);
    expect(await errorOf(res)).toEqual({ code: 'dart_halted', message: MSG_HALTED });
    expect(await pollJobs()).toHaveLength(0);
    expect(await audits()).toHaveLength(0);
  });

  it('423 이 409 보다 먼저: 중단 중이면서 대기 작업이 있어도 423', async () => {
    await enqueueJob(db, 'poll.run', { kind: 'scheduled' }, { now: NOW() });
    await halt();
    expect((await doRun()).status).toBe(423);
  });

  it('만료된(until 경과) rate_limited 행은 중단이 아니다 → 202', async () => {
    await halt({
      reason: 'rate_limited',
      until: new Date(NOW().getTime() - 1000),
      dartStatus: '020',
    });
    expect((await doRun()).status).toBe(202);
  });

  it('동시 호출 2건: 정확히 하나만 202, 나머지 409 (작업 1건, 감사 1행)', async () => {
    const results = await Promise.all([doRun(), doRun(), doRun()]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([202, 409, 409]);
    expect(await pollJobs()).toHaveLength(1);
    expect(await audits()).toHaveLength(1);
  });
});

describe('POST /api/admin/system/clear-halt (M6-2)', () => {
  it('config_error: 204(본문 없음) + system_state 행 삭제 + 감사 1행 + 로그, 워커 가드가 즉시 통과', async () => {
    await halt({ dartStatus: '010' });
    await expect(
      assertDartCallAllowed(db, { now: NOW(), purpose: 'poll', softCap: 1000 }),
    ).rejects.toThrow();
    const res = await doClear();
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await haltRow()).toBeUndefined();
    expect(await getDartHalt(db)).toBeNull();
    // 워커의 다음 호출부터 바로 허용된다 (가드는 매 호출 DB 를 읽는다)
    await expect(
      assertDartCallAllowed(db, { now: NOW(), purpose: 'poll', softCap: 1000 }),
    ).resolves.toBeUndefined();

    const log = await audits();
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({
      actor: 'admin',
      action: 'dart_halt.clear',
      target: null,
      detail: { reason: 'config_error', dartStatus: '010' },
    });
    expect(typeof (log[0]!.detail as { setAt?: unknown }).setAt).toBe('string');
    expect(
      web.captured.records.some(
        (r) => r.msg === 'system.dart_halt_cleared' && r.dartStatus === '010',
      ),
    ).toBe(true);
  });

  it('감사 detail 과 로그에 dartMessage·keyFingerprint 가 없다 (보안)', async () => {
    await halt();
    await doClear();
    const dump = JSON.stringify(await audits());
    expect(dump).not.toContain('SENTINEL-DART-MESSAGE');
    expect(dump).not.toContain(FINGERPRINT);
    expect(dump).not.toContain('dartMessage');
    expect(dump).not.toContain('keyFingerprint');
    expect(web.captured.text()).not.toContain('SENTINEL-DART-MESSAGE');
    expect(web.captured.text()).not.toContain(FINGERPRINT);
  });

  it.each([
    [
      'rate_limited',
      {
        reason: 'rate_limited' as const,
        until: new Date('2026-03-02T15:05:00.000Z'),
        dartStatus: '020',
      },
    ],
    [
      'maintenance',
      {
        reason: 'maintenance' as const,
        until: new Date('2026-03-02T06:00:00.000Z'),
        dartStatus: '800',
      },
    ],
  ])('409 not_config_error: %s 중단은 해제할 수 없고 행·감사 모두 그대로', async (_n, over) => {
    await halt(over);
    const before = await haltRow();
    const res = await doClear();
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toEqual({ code: 'not_config_error', message: MSG_NOT_CONFIG });
    expect(await haltRow()).toEqual(before);
    expect(await audits()).toHaveLength(0);
  });

  it('중단이 없으면 204 (멱등), 쓰기·감사 없음, noop 로그', async () => {
    const res = await doClear();
    expect(res.status).toBe(204);
    expect(await audits()).toHaveLength(0);
    expect(await db.select().from(systemState)).toHaveLength(0);
    expect(web.captured.records.some((r) => r.msg === 'system.clear_halt_noop')).toBe(true);
  });

  it('만료된 rate_limited 행만 남은 경우도 no-op 204 (행을 건드리지 않는다)', async () => {
    await halt({ reason: 'rate_limited', until: new Date(NOW().getTime() - 1), dartStatus: '020' });
    const before = await haltRow();
    expect((await doClear()).status).toBe(204);
    expect(await haltRow()).toEqual(before);
    expect(await audits()).toHaveLength(0);
  });

  it('연속 두 번: 첫 번째만 변경(감사 1행), 두 번째는 no-op 204', async () => {
    await halt();
    expect((await doClear()).status).toBe(204);
    expect((await doClear()).status).toBe(204);
    expect(await audits()).toHaveLength(1);
  });

  it('동시 호출 2건: 둘 다 204, 감사 행은 정확히 1개 (FOR UPDATE 직렬화)', async () => {
    await halt();
    const results = await Promise.all([doClear(), doClear(), doClear()]);
    expect(results.map((r) => r.status)).toEqual([204, 204, 204]);
    expect(await audits()).toHaveLength(1);
    expect(await haltRow()).toBeUndefined();
  });

  it('해제 직후 워커가 다시 설정 오류를 기록하면 새 halt 가 유지된다 (이전 감사는 보존)', async () => {
    await halt();
    await doClear();
    await halt({ dartMessage: 'again' });
    expect((await haltRow())?.value).toMatchObject({ reason: 'config_error' });
    expect(await audits()).toHaveLength(1);
  });
});

describe('공통: 오류 확인 순서 401 → 403 → 429 와 부작용 없음', () => {
  const ROUTES = [
    ['run-now', (o: RequestOptions) => doRun(o)],
    ['clear-halt', (o: RequestOptions) => doClear(o)],
  ] as const;

  for (const [name, fn] of ROUTES) {
    describe(name, () => {
      it('세션 없음 → 401, 버킷 소비 없음, 쓰기 없음', async () => {
        await halt();
        const res = await fn({ cookie: '' });
        expect(res.status).toBe(401);
        expect(await errorOf(res)).toMatchObject({ code: 'unauthorized' });
        expect(await bucketCount()).toBe(0);
        expect(await pollJobs()).toHaveLength(0);
        expect(await audits()).toHaveLength(0);
        expect(await haltRow()).toBeDefined();
      });

      it('교차 출처 → 403 (세션이 있어도), 버킷 소비 없음, 쓰기 없음', async () => {
        await halt();
        const res = await fn({ origin: 'https://evil.example' });
        expect(res.status).toBe(403);
        expect(await errorOf(res)).toMatchObject({ code: 'forbidden' });
        expect(await bucketCount()).toBe(0);
        expect(await audits()).toHaveLength(0);
        expect(await haltRow()).toBeDefined();
      });

      it('X-Requested-With 없음 → 403', async () => {
        const res = await fn({ csrfHeader: false });
        expect(res.status).toBe(403);
        expect(await pollJobs()).toHaveLength(0);
        expect(await audits()).toHaveLength(0);
      });

      it('세션 없음 + 교차 출처 → 401 이 먼저', async () => {
        expect((await fn({ cookie: '', origin: 'https://evil.example' })).status).toBe(401);
      });

      it('성공·409·423·no-op 모두 admin.mutation 버킷을 1회씩 소비한다', async () => {
        await fn({});
        expect(await bucketCount()).toBe(1);
        await fn({});
        expect(await bucketCount()).toBe(2);
        await halt({
          reason: 'rate_limited',
          until: new Date('2026-03-02T15:05:00.000Z'),
          dartStatus: '020',
        });
        await fn({});
        expect(await bucketCount()).toBe(3);
      });
    });
  }

  it('한도 소진 후에는 429 rate_limited + Retry-After 이고 423/409 판정·쓰기 전에 거부된다', async () => {
    uninstallWebDeps();
    await install(2);
    cookie = await loginAsAdmin(login, { ip: '203.0.113.7' });
    expect((await doRun()).status).toBe(202);
    expect((await doClear()).status).toBe(204); // 중단 없음 no-op 도 한 번 소비
    // 중단을 걸어도(423/409 조건) 한도가 먼저 걸린다
    await halt();
    for (const fn of [doRun, doClear]) {
      const res = await fn();
      expect(res.status).toBe(429);
      expect(res.headers.get('retry-after')).toBe('60');
      expect(await errorOf(res)).toMatchObject({ code: 'rate_limited' });
    }
    expect(await pollJobs()).toHaveLength(1);
    expect(await audits()).toHaveLength(1); // run-now 성공분만
    expect(await haltRow()).toBeDefined(); // clear-halt 는 실행되지 않았다
  });
});

describe('외부 호출 없음 (M6-13)', () => {
  it('두 라우트의 모든 경로(성공·409·423·no-op·401·403·429)에서 전역 fetch 가 호출되지 않는다', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      throw new Error('웹 라우트가 외부 fetch 를 호출했습니다');
    });
    uninstallWebDeps();
    await install(8);
    cookie = await loginAsAdmin(login, { ip: '203.0.113.8' });
    await doRun({ cookie: '' }); // 401
    await doRun({ origin: 'https://evil.example' }); // 403
    await doRun(); // 202
    await doRun(); // 409
    await halt();
    await doRun(); // 423
    await doClear(); // 204 cleared
    await doClear(); // 204 noop
    await halt({
      reason: 'maintenance',
      until: new Date('2026-03-02T06:00:00.000Z'),
      dartStatus: '800',
    });
    await doClear(); // 409
    await doClear(); // 429 (8번째 허용 요청 이후)
    await doClear();
    expect(spy).not.toHaveBeenCalled();
  });
});

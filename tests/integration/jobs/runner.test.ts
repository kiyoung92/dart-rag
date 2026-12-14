// 작업 실행기(runner) 통합 테스트: processNextJob 한 단계 실행, 레인 분리, createRunner 수명주기
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_REAP_GRACE_MS,
  claim,
  enqueue,
  getJob,
  reapExpiredLeases,
} from '@/core/jobs/queue';
import { enqueueJob, queueDefinitions } from '@/core/jobs/queues';
import {
  NonRetryableJobError,
  RetryJobError,
  createRunner,
  processNextJob,
  queuesForLane,
  type HandlerRegistry,
} from '@/core/jobs/runner';
import { clearRegisteredSecrets, createLogger, type LogLevel } from '@/core/shared/logger';
import { realSleep } from '@/core/shared/sleep';
import { DEFAULT_JOB_RETENTION, tick } from '@/worker/scheduler';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';

const { db, close } = createTestDb({ max: 12 });
const clock = createFakeClock('2026-03-02T00:00:00.000Z');
const T0 = clock.now();
const MIN = 60_000;
const RCEPT = '20260302000123';
const DART_KEY = 'exampleDartApiKey00000000000000000000000';

interface LogLine {
  level: LogLevel;
  raw: string;
  record: Record<string, unknown>;
}
let logs: LogLine[] = [];
const logger = createLogger({
  level: 'debug',
  now: () => clock.now(),
  sink: (level, raw) => logs.push({ level, raw, record: JSON.parse(raw) }),
});

beforeEach(async () => {
  clearRegisteredSecrets();
  clock.set(T0);
  logs = [];
  await truncateAll(db);
});

afterAll(async () => {
  clearRegisteredSecrets();
  await close();
});

const deps = (handlers: HandlerRegistry, workerId = 'test-worker') => ({
  db,
  clock,
  logger,
  workerId,
  handlers,
});

const pollPayload = { kind: 'manual' } as const;

describe('processNextJob', () => {
  it('큐가 비어 있거나 대상 큐가 없으면 idle', async () => {
    expect(await processNextJob(deps({}), ['poll.run'])).toBe('idle');
    expect(await processNextJob(deps({}), [])).toBe('idle');
  });

  it('성공하면 processed, 작업은 succeeded 이고 핸들러는 파싱된 페이로드를 받는다', async () => {
    const { id } = await enqueueJob(db, 'master.sync', {}, { now: T0 });
    const seen: unknown[] = [];
    const result = await processNextJob(
      deps({
        'master.sync': async (ctx) => {
          seen.push(ctx.payload, ctx.job.attempts, ctx.signal.aborted);
        },
      }),
      ['master.sync'],
    );
    expect(result).toBe('processed');
    // 기본값(reason='scheduled')이 zod 로 채워진다
    expect(seen).toEqual([{ reason: 'scheduled' }, 1, false]);
    expect(await getJob(db, id!)).toMatchObject({
      status: 'succeeded',
      attempts: 1,
      lockedBy: null,
      lastError: null,
      finishedAt: T0,
    });
    expect(logs.map((l) => l.record.msg)).toEqual(['job.start', 'job.succeeded']);
  });

  it('성공 후 같은 큐를 다시 호출하면 idle', async () => {
    await enqueueJob(db, 'master.sync', {}, { now: T0 });
    const handlers: HandlerRegistry = { 'master.sync': async () => {} };
    expect(await processNextJob(deps(handlers), ['master.sync'])).toBe('processed');
    expect(await processNextJob(deps(handlers), ['master.sync'])).toBe('idle');
  });

  it('핸들러 실행 중에는 running 이며 워커 ID 와 큐별 리스 길이가 반영된다', async () => {
    // notify.slack(리스 2분)과 summary.generate(5분)를 함께 클레임하면 최댓값(5분)으로 시작한 뒤 큐별로 맞춘다
    const { id } = await enqueueJob(db, 'notify.slack', { alertId: 1 }, { now: T0 });
    let during: Awaited<ReturnType<typeof getJob>> = null;
    await processNextJob(
      deps(
        {
          'notify.slack': async () => {
            during = await getJob(db, id!);
          },
        },
        'worker-x',
      ),
      ['notify.slack', 'summary.generate'],
    );
    expect(during).toMatchObject({ status: 'running', lockedBy: 'worker-x' });
    expect(during!.lockedUntil).toEqual(
      new Date(T0.getTime() + queueDefinitions['notify.slack'].leaseMs),
    );
  });

  it('RetryJobError: 지정한 지연 후 재시도되도록 queued 로 돌아간다', async () => {
    const { id } = await enqueueJob(db, 'document.fetch', { rceptNo: RCEPT }, { now: T0 });
    const result = await processNextJob(
      deps({
        'document.fetch': async () => {
          throw new RetryJobError('원문 아직 없음(014)', 10 * MIN);
        },
      }),
      ['document.fetch'],
    );
    expect(result).toBe('processed');
    const job = await getJob(db, id!);
    expect(job).toMatchObject({ status: 'queued', attempts: 1, lockedBy: null });
    expect(job!.runAfter).toEqual(new Date(T0.getTime() + 10 * MIN));
    expect(job!.lastError).toContain('RetryJobError');
    // 지연 전에는 가져갈 수 없고 지연 후에는 가져갈 수 있다
    const q = { queues: ['document.fetch'], workerId: 'w', leaseMs: MIN };
    expect(await claim(db, { ...q, now: new Date(T0.getTime() + 10 * MIN - 1) })).toHaveLength(0);
    expect(await claim(db, { ...q, now: new Date(T0.getTime() + 10 * MIN) })).toHaveLength(1);
    expect(logs.find((l) => l.record.msg === 'job.failed')).toMatchObject({
      level: 'warn',
      record: { nextStatus: 'queued', retryInMs: 10 * MIN },
    });
  });

  it('RetryJobError 라도 시도 횟수를 소진하면 dead', async () => {
    const { id } = await enqueueJob(
      db,
      'document.fetch',
      { rceptNo: RCEPT },
      { now: T0, maxAttempts: 1 },
    );
    await processNextJob(
      deps({
        'document.fetch': async () => {
          throw new RetryJobError('later', MIN);
        },
      }),
      ['document.fetch'],
    );
    expect(await getJob(db, id!)).toMatchObject({ status: 'dead', finishedAt: T0 });
  });

  it('NonRetryableJobError: 남은 시도와 무관하게 즉시 failed', async () => {
    const { id } = await enqueueJob(db, 'document.fetch', { rceptNo: RCEPT }, { now: T0 });
    await processNextJob(
      deps({
        'document.fetch': async () => {
          throw new NonRetryableJobError('잘못된 접수번호');
        },
      }),
      ['document.fetch'],
    );
    const job = await getJob(db, id!);
    expect(job).toMatchObject({ status: 'failed', attempts: 1, finishedAt: T0 });
    expect(job!.lastError).toContain('NonRetryableJobError');
    expect(logs.find((l) => l.record.msg === 'job.failed')).toMatchObject({
      level: 'error',
      record: { nextStatus: 'failed' },
    });
  });

  it('일반 오류: 큐의 지수 백오프로 재시도 (queued, run_after = now + base)', async () => {
    const { id } = await enqueueJob(
      db,
      'backfill.company',
      { corpCode: '00126380', memberId: 1 },
      { now: T0 },
    );
    await processNextJob(
      deps({
        'backfill.company': async () => {
          throw new Error('네트워크 오류');
        },
      }),
      ['backfill.company'],
    );
    const job = await getJob(db, id!);
    expect(job).toMatchObject({ status: 'queued', attempts: 1 });
    expect(job!.runAfter).toEqual(
      new Date(T0.getTime() + queueDefinitions['backfill.company'].backoffBaseMs),
    );
  });

  it('일반 오류 + maxAttempts=1(poll.run 기본) → dead, 재시도 없음', async () => {
    const { id } = await enqueueJob(db, 'poll.run', pollPayload, { now: T0 });
    await processNextJob(
      deps({
        'poll.run': async () => {
          throw new Error('boom');
        },
      }),
      ['poll.run'],
    );
    expect(await getJob(db, id!)).toMatchObject({ status: 'dead', attempts: 1 });
  });

  it('여러 번 실패하면 maxAttempts 번째에 dead (백오프만큼 시계를 전진)', async () => {
    const { id } = await enqueueJob(
      db,
      'notify.slack',
      { alertId: 1 },
      { now: T0, maxAttempts: 3 },
    );
    const handlers: HandlerRegistry = {
      'notify.slack': async () => {
        throw new Error('slack 5xx');
      },
    };
    const statuses: string[] = [];
    for (let i = 0; i < 3; i++) {
      await processNextJob(deps(handlers), ['notify.slack']);
      statuses.push((await getJob(db, id!))!.status);
      clock.advance(queueDefinitions['notify.slack'].backoffMaxMs + 1);
    }
    expect(statuses).toEqual(['queued', 'queued', 'dead']);
    expect((await getJob(db, id!))!.attempts).toBe(3);
  });

  it('잘못된 페이로드: 핸들러를 호출하지 않고 즉시 failed', async () => {
    // 큐 스키마를 우회해 잘못된 페이로드를 직접 넣는다
    const { id } = await enqueue(db, 'document.fetch', { rceptNo: 'not-a-number' }, { now: T0 });
    let called = false;
    await processNextJob(
      deps({
        'document.fetch': async () => {
          called = true;
        },
      }),
      ['document.fetch'],
    );
    expect(called).toBe(false);
    const job = await getJob(db, id!);
    expect(job).toMatchObject({ status: 'failed', attempts: 1 });
    expect(job!.lastError).toContain('페이로드 검증 실패');
    expect(logs.some((l) => l.record.msg === 'job.invalid_payload')).toBe(true);
  });

  it('핸들러가 없는 큐의 작업이 클레임되면 failed 처리한다 (방어 경로)', async () => {
    const { id } = await enqueueJob(db, 'master.sync', {}, { now: T0 });
    // 큐 목록에는 있지만 핸들러 레지스트리에는 없는 상황
    expect(await processNextJob(deps({}), ['master.sync'])).toBe('processed');
    expect(await getJob(db, id!)).toMatchObject({ status: 'failed' });
    expect(logs.some((l) => l.record.msg === 'job.unknown_queue')).toBe(true);
  });

  it('핸들러 오류의 비밀값은 last_error 와 로그 어디에도 남지 않는다 (AC30)', async () => {
    const { id } = await enqueueJob(db, 'poll.run', pollPayload, { now: T0 });
    await processNextJob(
      deps({
        'poll.run': async () => {
          throw new Error(
            `GET https://opendart.fss.or.kr/api/list.json?crtfc_key=${DART_KEY} 실패 ` +
              'https://hooks.slack.com/services/EXAMPLE/EXAMPLE/example-webhook-secret',
          );
        },
      }),
      ['poll.run'],
    );
    const stored = (await getJob(db, id!))!.lastError!;
    const allLogs = logs.map((l) => l.raw).join('\n');
    for (const text of [stored, allLogs]) {
      expect(text).not.toContain(DART_KEY);
      expect(text).not.toContain('example-webhook-secret');
    }
    expect(allLogs).toContain('crtfc_key=***');
  });

  it('작업 로그에 jobId/queue/attempt 가 바인딩된다', async () => {
    const { id } = await enqueueJob(db, 'master.sync', {}, { now: T0 });
    await processNextJob(deps({ 'master.sync': async () => {} }), ['master.sync']);
    expect(logs[0]!.record).toMatchObject({ jobId: id, queue: 'master.sync', attempt: 1 });
  });

  it('바깥 signal 이 abort 되면 실행 중인 핸들러의 signal 도 abort 된다', async () => {
    await enqueueJob(db, 'master.sync', {}, { now: T0 });
    const outer = new AbortController();
    let aborted = false;
    const result = await processNextJob(
      deps({
        'master.sync': async (ctx) => {
          outer.abort();
          aborted = ctx.signal.aborted;
        },
      }),
      ['master.sync'],
      outer.signal,
    );
    expect(result).toBe('processed');
    expect(aborted).toBe(true);
  });

  it('run_after 가 미래인 작업은 시계가 도달하기 전에는 idle, 도달하면 실행', async () => {
    await enqueueJob(
      db,
      'master.sync',
      {},
      { now: T0, runAfter: new Date(T0.getTime() + 5 * MIN) },
    );
    const handlers: HandlerRegistry = { 'master.sync': async () => {} };
    expect(await processNextJob(deps(handlers), ['master.sync'])).toBe('idle');
    clock.advance(5 * MIN);
    expect(await processNextJob(deps(handlers), ['master.sync'])).toBe('processed');
  });
});

describe('heartbeat (heartbeatMs 주입)', () => {
  it('리스를 잃으면 핸들러 signal 이 abort 되고 job.lease_lost 가 기록되며, 행은 재클레임한 쪽 소유로 남는다', async () => {
    const { id } = await enqueueJob(db, 'master.sync', {}, { now: T0 });
    let abortedSeen = false;
    let stolen: Awaited<ReturnType<typeof claim>> = [];

    const result = await processNextJob(
      {
        ...deps({
          'master.sync': async (ctx) => {
            // 다른 워커가 리스 만료로 회수한 뒤 재클레임한 상황을 만든다
            const expiredAt = new Date(
              T0.getTime() + queueDefinitions['master.sync'].leaseMs + DEFAULT_REAP_GRACE_MS + 1,
            );
            expect(await reapExpiredLeases(db, { now: expiredAt })).toHaveLength(1);
            stolen = await claim(db, {
              queues: ['master.sync'],
              workerId: 'thief',
              now: expiredAt,
              leaseMs: MIN,
            });
            // 다음 heartbeat 가 연장에 실패해 abort 신호를 보내야 한다
            await new Promise<void>((resolve, reject) => {
              const timer = setTimeout(() => reject(new Error('abort 신호가 오지 않음')), 3000);
              ctx.signal.addEventListener('abort', () => {
                clearTimeout(timer);
                resolve();
              });
              if (ctx.signal.aborted) {
                clearTimeout(timer);
                resolve();
              }
            });
            abortedSeen = ctx.signal.aborted;
            throw new Error('리스 상실로 중단');
          },
        }),
        heartbeatMs: 10,
      },
      ['master.sync'],
    );

    expect(result).toBe('processed');
    expect(abortedSeen).toBe(true);
    expect(stolen).toHaveLength(1);
    expect(logs.some((l) => l.record.msg === 'job.lease_lost')).toBe(true);
    // 리스를 잃은 쪽의 fail 은 반영되지 않는다
    expect(logs.some((l) => l.record.msg === 'job.fail_lease_lost')).toBe(true);
    expect(await getJob(db, id!)).toMatchObject({
      status: 'running',
      lockedBy: 'thief',
      attempts: 2,
      lastError: 'lease expired',
    });
  });

  it('heartbeat 가 정상일 때는 리스를 연장하고 abort 하지 않는다', async () => {
    const { id } = await enqueueJob(db, 'master.sync', {}, { now: T0 });
    let aborted = true;
    let firstLease: Date | null = null;
    await processNextJob(
      {
        ...deps({
          'master.sync': async (ctx) => {
            firstLease = (await getJob(db, id!))!.lockedUntil;
            clock.advance(MIN); // 시계를 앞당기면 연장된 locked_until 이 그만큼 커진다
            await new Promise((r) => setTimeout(r, 80));
            aborted = ctx.signal.aborted;
            expect((await getJob(db, id!))!.lockedUntil!.getTime()).toBeGreaterThan(
              firstLease!.getTime(),
            );
          },
        }),
        heartbeatMs: 10,
      },
      ['master.sync'],
    );
    expect(aborted).toBe(false);
    expect(logs.some((l) => l.record.msg === 'job.lease_lost')).toBe(false);
    expect((await getJob(db, id!))!.status).toBe('succeeded');
  });

  it('complete/fail 이 시작된 뒤에는 진행 중이던 heartbeat 결과가 lease_lost/heartbeat_failed 를 기록하거나 abort 하지 않는다', async () => {
    // heartbeat 를 매우 짧은 주기로 돌려 complete 와 경합시킨다 (여러 번 반복)
    const signals: AbortSignal[] = [];
    for (let i = 0; i < 15; i++) {
      await enqueueJob(db, 'master.sync', {}, { now: T0 });
      await processNextJob(
        {
          ...deps({
            'master.sync': async (ctx) => {
              signals.push(ctx.signal);
              await new Promise((r) => setTimeout(r, 15));
            },
          }),
          heartbeatMs: 1,
        },
        ['master.sync'],
      );
    }
    // 마지막 heartbeat 결과가 도착할 시간을 준다
    await new Promise((r) => setTimeout(r, 100));
    expect(logs.filter((l) => l.record.msg === 'job.lease_lost')).toEqual([]);
    expect(logs.filter((l) => l.record.msg === 'job.heartbeat_failed')).toEqual([]);
    expect(signals.every((sig) => !sig.aborted)).toBe(true);
    const done = await db.execute(
      sql`SELECT count(*)::int AS n FROM jobs WHERE status = 'succeeded'`,
    );
    expect((done.rows[0] as { n: number }).n).toBe(15);
  });

  it('핸들러 실패(fail) 이후에도 늦게 도착한 heartbeat 가 경고를 남기지 않는다', async () => {
    const signals: AbortSignal[] = [];
    for (let i = 0; i < 10; i++) {
      await enqueueJob(db, 'master.sync', {}, { now: T0 });
      await processNextJob(
        {
          ...deps({
            'master.sync': async (ctx) => {
              signals.push(ctx.signal);
              await new Promise((r) => setTimeout(r, 10));
              throw new NonRetryableJobError('즉시 실패');
            },
          }),
          heartbeatMs: 1,
        },
        ['master.sync'],
      );
    }
    await new Promise((r) => setTimeout(r, 100));
    expect(logs.filter((l) => l.record.msg === 'job.lease_lost')).toEqual([]);
    expect(logs.filter((l) => l.record.msg === 'job.heartbeat_failed')).toEqual([]);
    expect(signals.every((sig) => !sig.aborted)).toBe(true);
  });
});

describe('레인 분리', () => {
  const noop = async () => {};
  const all: HandlerRegistry = {
    'master.sync': noop,
    'poll.run': noop,
    'backfill.company': noop,
    'document.fetch': noop,
    'notify.slack': noop,
    'summary.generate': noop,
  };

  it('레인 정의: dart 는 OpenDART 호출 큐, side 는 Slack, llm 은 요약 (M5: 요약은 전용 레인 동시성 1)', () => {
    expect(queuesForLane('dart', all).sort()).toEqual(
      ['backfill.company', 'document.fetch', 'master.sync', 'poll.run'].sort(),
    );
    expect(queuesForLane('side', all).sort()).toEqual(['notify.slack']);
    expect(queuesForLane('llm', all)).toEqual(['summary.generate']);
  });

  it('요약 작업은 side 레인이 가져가지 않아 Slack 슬롯을 점유하지 않는다 (M5-3)', async () => {
    const sum = await enqueueJob(db, 'summary.generate', { rceptNo: RCEPT }, { now: T0 });
    const sideQueues = queuesForLane('side', all);
    expect(await processNextJob(deps(all), sideQueues)).toBe('idle');
    expect((await getJob(db, sum.id!))!.status).toBe('queued');
    expect(await processNextJob(deps(all), queuesForLane('llm', all))).toBe('processed');
    expect((await getJob(db, sum.id!))!.status).toBe('succeeded');
  });

  it('핸들러가 등록된 큐만 레인에 포함된다', () => {
    expect(queuesForLane('dart', { 'poll.run': noop })).toEqual(['poll.run']);
    expect(queuesForLane('side', { 'poll.run': noop })).toEqual([]);
    expect(queuesForLane('llm', { 'poll.run': noop })).toEqual([]);
  });

  it('side 레인은 dart 큐의 작업을 가져가지 않는다 (알림이 OpenDART 작업에 막히지 않음)', async () => {
    const dartJob = await enqueueJob(db, 'document.fetch', { rceptNo: RCEPT }, { now: T0 });
    const sideJob = await enqueueJob(db, 'notify.slack', { alertId: 1 }, { now: T0 });
    const sideQueues = queuesForLane('side', all);
    expect(await processNextJob(deps(all), sideQueues)).toBe('processed');
    expect(await processNextJob(deps(all), sideQueues)).toBe('idle');
    expect((await getJob(db, sideJob.id!))!.status).toBe('succeeded');
    expect((await getJob(db, dartJob.id!))!.status).toBe('queued');
  });

  it('핸들러가 없는 큐(정의되지 않은 fin.normalize)는 TS 레인이 가져가지 않는다 (ADR-090: Python 워커 없음)', async () => {
    const { id } = await enqueue(db, 'fin.normalize', {}, { now: T0 });
    for (const lane of ['dart', 'side'] as const) {
      expect(await processNextJob(deps(all), queuesForLane(lane, all))).toBe('idle');
    }
    expect((await getJob(db, id!))!.status).toBe('queued');
  });

  it('P3-M1: 핸들러가 등록된 fin.bulk_load 는 dart 레인이 가져가고 side 레인은 가져가지 않는다', async () => {
    const { id } = await enqueueJob(db, 'fin.bulk_load', { reason: 'manual' }, { now: T0 });
    const seen: unknown[] = [];
    const handlers: HandlerRegistry = {
      'fin.bulk_load': async (ctx) => {
        seen.push(ctx.payload);
      },
    };
    expect(queuesForLane('dart', handlers)).toEqual(['fin.bulk_load']);
    expect(queuesForLane('side', handlers)).toEqual([]);
    expect(await processNextJob(deps(handlers), queuesForLane('side', handlers))).toBe('idle');
    expect((await getJob(db, id!))!.status).toBe('queued');
    expect(await processNextJob(deps(handlers), queuesForLane('dart', handlers))).toBe('processed');
    expect(seen).toEqual([{ reason: 'manual' }]);
    expect((await getJob(db, id!))!.status).toBe('succeeded');
  });
});

/** 조건이 참이 될 때까지 짧게 폴링한다 */
async function waitFor(check: () => Promise<boolean> | boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('waitFor 시간 초과');
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

describe('createRunner', () => {
  const runnerDeps = (handlers: HandlerRegistry, concurrency = { dart: 1, side: 2 }) => ({
    ...deps(handlers, 'runner-worker'),
    sleep: realSleep,
    idlePollMs: 10,
    lanes: [
      { name: 'dart' as const, concurrency: concurrency.dart },
      { name: 'side' as const, concurrency: concurrency.side },
    ],
  });

  const statusOf = async (id: number) => (await getJob(db, id))!.status;

  it('start 후 대기 중인 작업을 처리하고 stop 으로 정상 종료한다', async () => {
    const a = await enqueueJob(db, 'master.sync', {}, { now: T0 });
    const b = await enqueueJob(db, 'notify.slack', { alertId: 1 }, { now: T0 });
    const runner = createRunner(
      runnerDeps({ 'master.sync': async () => {}, 'notify.slack': async () => {} }),
    );
    expect(runner.running).toBe(false);
    runner.start();
    expect(runner.running).toBe(true);
    await waitFor(
      async () =>
        (await statusOf(a.id!)) === 'succeeded' && (await statusOf(b.id!)) === 'succeeded',
    );
    await runner.stop(2000);
    expect(runner.running).toBe(false);
  });

  it('start 이후 새로 들어온 작업도 idle 대기 후 처리한다', async () => {
    const runner = createRunner(runnerDeps({ 'master.sync': async () => {} }));
    runner.start();
    await new Promise((r) => setTimeout(r, 30));
    const { id } = await enqueueJob(db, 'master.sync', {}, { now: T0 });
    await waitFor(async () => (await statusOf(id!)) === 'succeeded');
    await runner.stop(2000);
  });

  it('dart 레인은 동시성 1: 두 작업이 동시에 실행되지 않는다', async () => {
    await enqueueJob(db, 'document.fetch', { rceptNo: '20260302000001' }, { now: T0 });
    await enqueueJob(db, 'document.fetch', { rceptNo: '20260302000002' }, { now: T0 });
    let active = 0;
    let maxActive = 0;
    let done = 0;
    const gate = deferred();
    const runner = createRunner(
      runnerDeps({
        'document.fetch': async () => {
          active++;
          maxActive = Math.max(maxActive, active);
          await gate.promise;
          active--;
          done++;
        },
      }),
    );
    runner.start();
    await waitFor(() => active === 1);
    // 첫 작업이 막혀 있는 동안 두 번째가 시작될 시간을 충분히 준다
    await new Promise((r) => setTimeout(r, 100));
    expect(active).toBe(1);
    gate.resolve();
    await waitFor(() => done === 2);
    expect(maxActive).toBe(1);
    await runner.stop(2000);
  });

  it('side 레인은 동시성 2 까지 병렬 실행되고, 막힌 dart 작업과 독립적이다', async () => {
    await enqueueJob(db, 'document.fetch', { rceptNo: '20260302000001' }, { now: T0 });
    for (let i = 1; i <= 3; i++) await enqueueJob(db, 'notify.slack', { alertId: i }, { now: T0 });
    const dartGate = deferred();
    const sideGate = deferred();
    let dartActive = 0;
    let sideActive = 0;
    let sideMax = 0;
    const runner = createRunner(
      runnerDeps({
        'document.fetch': async () => {
          dartActive++;
          await dartGate.promise;
        },
        'notify.slack': async () => {
          sideActive++;
          sideMax = Math.max(sideMax, sideActive);
          await sideGate.promise;
          sideActive--;
        },
      }),
    );
    runner.start();
    // dart 작업이 영구 대기 중이어도 side 레인은 2건을 동시에 실행한다 (AC19 구조)
    await waitFor(() => dartActive === 1 && sideActive === 2);
    await new Promise((r) => setTimeout(r, 100));
    expect(sideActive).toBe(2);
    sideGate.resolve();
    dartGate.resolve();
    await waitFor(async () => {
      const r = await db.execute(
        sql`SELECT count(*)::int AS n FROM jobs WHERE status = 'succeeded'`,
      );
      return (r.rows[0] as { n: number }).n === 4;
    });
    expect(sideMax).toBe(2);
    await runner.stop(2000);
  });

  it('stop 은 grace 안에 끝나는 실행 중 작업을 기다린다 (작업이 끝까지 완료됨)', async () => {
    const { id } = await enqueueJob(db, 'master.sync', {}, { now: T0 });
    const gate = deferred();
    let started = false;
    const runner = createRunner(
      runnerDeps({
        'master.sync': async () => {
          started = true;
          await gate.promise;
        },
      }),
    );
    runner.start();
    await waitFor(() => started);
    const stopping = runner.stop(5000);
    gate.resolve();
    await stopping;
    expect(await statusOf(id!)).toBe('succeeded');
    expect(runner.running).toBe(false);
  });

  it('grace 초과 시 실행 중 핸들러의 signal 을 abort 하고 종료된다', async () => {
    const { id } = await enqueueJob(db, 'master.sync', {}, { now: T0 });
    let signalAborted = false;
    let started = false;
    const runner = createRunner(
      runnerDeps({
        'master.sync': async (ctx) => {
          started = true;
          await new Promise<void>((resolve) =>
            ctx.signal.addEventListener('abort', () => resolve()),
          );
          signalAborted = ctx.signal.aborted;
          throw new Error('shutdown 으로 중단');
        },
      }),
    );
    runner.start();
    await waitFor(() => started);
    await runner.stop(50);
    expect(signalAborted).toBe(true);
    expect(runner.running).toBe(false);
    // 중단된 작업은 재시도 대기(queued)로 돌아간다 (at-least-once)
    expect(await statusOf(id!)).toBe('queued');
    expect(logs.some((l) => l.record.msg === 'runner.stop_grace_exceeded')).toBe(true);
  });

  it('start 를 두 번 호출해도 루프가 중복 생성되지 않는다', async () => {
    for (let i = 1; i <= 4; i++)
      await enqueueJob(db, 'document.fetch', { rceptNo: `2026030200000${i}` }, { now: T0 });
    let active = 0;
    let maxActive = 0;
    let done = 0;
    const runner = createRunner(
      runnerDeps({
        'document.fetch': async () => {
          active++;
          maxActive = Math.max(maxActive, active);
          await new Promise((r) => setTimeout(r, 20));
          active--;
          done++;
        },
      }),
    );
    runner.start();
    runner.start();
    await waitFor(() => done === 4);
    expect(maxActive).toBe(1);
    await runner.stop(2000);
  });

  it('stop 을 start 없이 호출해도 안전하다', async () => {
    const runner = createRunner(runnerDeps({}));
    await expect(runner.stop(10)).resolves.toBeUndefined();
  });
});

describe('scheduler tick', () => {
  it('만료된 리스를 회수하고 경고 로그를 남긴다', async () => {
    const { id } = await enqueueJob(db, 'master.sync', {}, { now: T0 });
    await claim(db, { queues: ['master.sync'], workerId: 'dead-worker', now: T0, leaseMs: MIN });
    // 리스 만료 + 유예(30s) 이후에 회수된다
    clock.advance(MIN + DEFAULT_REAP_GRACE_MS + 1);
    await tick({ db, clock, logger });
    expect(await getJob(db, id!)).toMatchObject({ status: 'queued', lastError: 'lease expired' });
    expect(logs.find((l) => l.record.msg === 'scheduler.reaped_leases')).toMatchObject({
      level: 'warn',
    });
  });

  it('유예 시간(30s) 안의 만료 리스는 회수하지 않는다', async () => {
    const { id } = await enqueueJob(db, 'master.sync', {}, { now: T0 });
    await claim(db, { queues: ['master.sync'], workerId: 'slow-worker', now: T0, leaseMs: MIN });
    clock.advance(MIN + 29_000);
    await tick({ db, clock, logger });
    expect((await getJob(db, id!))!.status).toBe('running');
    expect(logs).toEqual([]);
  });

  const DAY = 24 * 60 * 60 * 1000;
  const insertFinished = async (status: string, ageMs: number) => {
    const res = await db.execute(sql`
      INSERT INTO jobs (queue, status, finished_at)
      VALUES ('master.sync', ${status}, ${new Date(clock.now().getTime() - ageMs)}) RETURNING id
    `);
    return Number((res.rows[0] as { id: string }).id);
  };
  const countJobs = async () =>
    Number(
      ((await db.execute(sql`SELECT count(*)::int AS n FROM jobs`)).rows[0] as { n: number }).n,
    );

  it('기본 보존 기간(성공 14일 / 실패 60일)이 적용되고 삭제 건수를 info 로 기록한다', async () => {
    expect(DEFAULT_JOB_RETENTION).toMatchObject({ succeededDays: 14, failedDays: 60 });
    await insertFinished('succeeded', 15 * DAY); // 삭제
    await insertFinished('succeeded', 13 * DAY); // 보존
    await insertFinished('failed', 59 * DAY); // 보존
    await insertFinished('dead', 61 * DAY); // 삭제
    await tick({ db, clock, logger });
    expect(await countJobs()).toBe(2);
    expect(logs.find((l) => l.record.msg === 'scheduler.purged_jobs')).toMatchObject({
      level: 'info',
      record: { count: 2 },
    });
  });

  it('jobRetention 으로 보존 기간과 배치 크기를 바꿀 수 있고, 남은 행은 다음 tick 에서 지운다', async () => {
    for (let i = 0; i < 3; i++) await insertFinished('succeeded', 3 * DAY);
    const jobRetention = { succeededDays: 2, failedDays: 5, batchSize: 2 };
    await tick({ db, clock, logger, jobRetention });
    expect(await countJobs()).toBe(1);
    await tick({ db, clock, logger, jobRetention });
    expect(await countJobs()).toBe(0);
    const purgeLogs = logs.filter((l) => l.record.msg === 'scheduler.purged_jobs');
    expect(purgeLogs.map((l) => l.record.count)).toEqual([2, 1]);
  });

  it('대기·실행 중인 작업은 tick 이 삭제하지 않는다', async () => {
    await enqueueJob(db, 'master.sync', {}, { now: new Date(T0.getTime() - 1000 * DAY) });
    await claim(db, {
      queues: ['master.sync'],
      workerId: 'w',
      now: new Date(T0.getTime() - 1000 * DAY),
      leaseMs: 5000 * DAY,
    });
    await enqueue(db, 'q.pending', {}, { now: new Date(T0.getTime() - 1000 * DAY) });
    await tick({ db, clock, logger });
    expect(await countJobs()).toBe(2);
    expect(logs.some((l) => l.record.msg === 'scheduler.purged_jobs')).toBe(false);
  });

  it('회수할 것이 없으면 로그를 남기지 않는다', async () => {
    await tick({ db, clock, logger });
    expect(logs).toEqual([]);
  });
});

// M1 이월: 루프 오류(runner.loop_error) — DB 연결 오류 등으로 클레임이 실패해도 루프가 죽지 않고 이어간다
describe('createRunner: 클레임 실패 (runner.loop_error)', () => {
  /** 처음 failures 번의 db.execute 를 연결 오류로 실패시키는 DB 프록시 */
  function flakyDb(failures: number, message: string) {
    let remaining = failures;
    const proxy = new Proxy(db, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver) as unknown;
        if (prop === 'execute') {
          return (...args: unknown[]) => {
            if (remaining > 0) {
              remaining--;
              return Promise.reject(new Error(message));
            }
            return (value as (...a: unknown[]) => unknown).apply(target, args);
          };
        }
        return typeof value === 'function'
          ? (value as (...a: unknown[]) => unknown).bind(target)
          : value;
      },
    });
    return proxy as typeof db;
  }

  it('클레임이 실패하면 error 로그를 남기고 루프를 이어가 이후 작업을 처리한다 (과도한 반복 없음)', async () => {
    const { id } = await enqueueJob(db, 'master.sync', {}, { now: T0 });
    const handled: number[] = [];
    const runner = createRunner({
      ...deps({ 'master.sync': async (ctx) => void handled.push(ctx.job.id) }, 'flaky-worker'),
      db: flakyDb(3, 'connect ECONNREFUSED 127.0.0.1:5432'),
      sleep: realSleep,
      idlePollMs: 10,
      lanes: [{ name: 'dart', concurrency: 1 }],
    });
    runner.start();
    await waitFor(async () => (await getJob(db, id!))?.status === 'succeeded');
    await runner.stop(2000);
    expect(handled).toEqual([id]);
    const loopErrors = logs.filter((l) => l.record.msg === 'runner.loop_error');
    expect(loopErrors).toHaveLength(3); // 실패 횟수만큼만 기록 (대기 후 재시도)
    expect(loopErrors.every((l) => l.level === 'error')).toBe(true);
    expect(loopErrors[0]!.record).toMatchObject({ lane: 'dart', slot: 0 });
    expect(runner.running).toBe(false);
  });

  it('오류 로그에서 접속 문자열의 비밀번호는 마스킹된다', async () => {
    const runner = createRunner({
      ...deps({ 'master.sync': async () => {} }, 'flaky-worker'),
      db: flakyDb(
        1,
        'connection failed: postgres://dart:example-password@db.internal:5432/dart_api',
      ),
      sleep: realSleep,
      idlePollMs: 10,
      lanes: [{ name: 'dart', concurrency: 1 }],
    });
    runner.start();
    await waitFor(() => logs.some((l) => l.record.msg === 'runner.loop_error'));
    await runner.stop(2000);
    const raw = logs
      .filter((l) => l.record.msg === 'runner.loop_error')
      .map((l) => l.raw)
      .join('\n');
    expect(raw).not.toContain('example-password');
    expect(raw).toContain('db.internal');
  });

  it('클레임이 계속 실패해도 stop 은 정상 종료한다', async () => {
    const runner = createRunner({
      ...deps({ 'master.sync': async () => {} }, 'flaky-worker'),
      db: flakyDb(1_000_000, 'terminating connection'),
      sleep: realSleep,
      idlePollMs: 10,
      lanes: [{ name: 'dart', concurrency: 1 }],
    });
    runner.start();
    await waitFor(() => logs.filter((l) => l.record.msg === 'runner.loop_error').length >= 2);
    await runner.stop(2000);
    expect(runner.running).toBe(false);
  });
});

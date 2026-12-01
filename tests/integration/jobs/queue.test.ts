// jobs 큐 통합 테스트 (실제 Postgres 테스트 DB)
// 검증: 중복 제거, 트랜잭셔널 아웃박스, SKIP LOCKED 동시 클레임, 리스 회수, 상태 전이, 리스 상실, 마스킹
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_REAP_GRACE_MS,
  claim,
  complete,
  describeError,
  enqueue,
  exponentialBackoffMs,
  extendLease,
  fail,
  findActiveByDedupeKey,
  getJob,
  purgeFinishedJobs,
  reapExpiredLeases,
} from '@/core/jobs/queue';
import { enqueueJob, queueDefinitions } from '@/core/jobs/queues';
import { clearRegisteredSecrets, registerSecret } from '@/core/shared/logger';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';

const { db, close } = createTestDb({ max: 12 });
const clock = createFakeClock('2026-03-02T00:00:00.000Z');
const T0 = clock.now();
const at = (ms: number) => new Date(T0.getTime() + ms);
const MIN = 60_000;
/** 리퍼 유예 시간 (locked_until + grace 가 지나야 회수) */
const GRACE = DEFAULT_REAP_GRACE_MS;
/** 리스 1분짜리 작업이 회수 대상이 되는 가장 이른 시각(ms) */
const EXPIRED = MIN + GRACE + 1;

const DART_KEY = 'exampleDartApiKey00000000000000000000000';

beforeEach(async () => {
  clearRegisteredSecrets();
  await truncateAll(db);
});

afterAll(async () => {
  clearRegisteredSecrets();
  await close();
});

/** 작업 1건을 만들고 클레임까지 진행한다 */
async function enqueueAndClaim(
  opts: { maxAttempts?: number; workerId?: string; leaseMs?: number; queue?: string } = {},
) {
  const queue = opts.queue ?? 'test.q';
  const { id } = await enqueue(db, queue, {}, { now: T0, maxAttempts: opts.maxAttempts });
  const [job] = await claim(db, {
    queues: [queue],
    workerId: opts.workerId ?? 'w1',
    now: T0,
    leaseMs: opts.leaseMs ?? MIN,
  });
  expect(job?.id).toBe(id);
  return job!;
}

describe('enqueue', () => {
  it('기본값으로 queued 작업을 만든다', async () => {
    const { id, deduped } = await enqueue(db, 'poll.run', { kind: 'manual' }, { now: T0 });
    expect(deduped).toBe(false);
    const job = await getJob(db, id!);
    expect(job).toMatchObject({
      queue: 'poll.run',
      payload: { kind: 'manual' },
      status: 'queued',
      priority: 0,
      attempts: 0,
      maxAttempts: 3,
      lockedBy: null,
      lockedUntil: null,
      dedupeKey: null,
      lastError: null,
    });
    expect(job!.runAfter).toEqual(T0);
    expect(job!.createdAt).toEqual(T0);
  });

  it('잘못된 큐 이름과 maxAttempts 는 거부한다', async () => {
    await expect(enqueue(db, 'Bad Queue', {}, { now: T0 })).rejects.toThrow(RangeError);
    await expect(enqueue(db, "x'; DROP TABLE jobs;--", {}, { now: T0 })).rejects.toThrow(
      RangeError,
    );
    await expect(enqueue(db, 'a.b', {}, { now: T0, maxAttempts: 0 })).rejects.toThrow(RangeError);
  });

  it('존재하지 않는 getJob 은 null', async () => {
    expect(await getJob(db, 999_999)).toBeNull();
  });
});

describe('dedupe_key', () => {
  it('활성(queued) 작업과 같은 키는 새로 넣지 않고 기존 ID 를 돌려준다', async () => {
    const first = await enqueue(
      db,
      'poll.run',
      { kind: 'scheduled' },
      { now: T0, dedupeKey: 'poll' },
    );
    const second = await enqueue(
      db,
      'poll.run',
      { kind: 'manual' },
      { now: T0, dedupeKey: 'poll' },
    );
    expect(first.deduped).toBe(false);
    expect(second).toEqual({ id: first.id, deduped: true });
    const count = await db.execute(sql`SELECT count(*)::int AS n FROM jobs`);
    expect((count.rows[0] as { n: number }).n).toBe(1);
  });

  it('실행 중(running)인 작업과도 중복 제거된다', async () => {
    const { id } = await enqueue(db, 'poll.run', {}, { now: T0, dedupeKey: 'poll' });
    await claim(db, { queues: ['poll.run'], workerId: 'w1', now: T0, leaseMs: MIN });
    const dup = await enqueue(db, 'poll.run', {}, { now: T0, dedupeKey: 'poll' });
    expect(dup).toEqual({ id, deduped: true });
    expect((await findActiveByDedupeKey(db, 'poll'))?.status).toBe('running');
  });

  it('완료된 뒤에는 같은 키로 다시 등록할 수 있다', async () => {
    const first = await enqueue(db, 'poll.run', {}, { now: T0, dedupeKey: 'poll' });
    await claim(db, { queues: ['poll.run'], workerId: 'w1', now: T0, leaseMs: MIN });
    expect(await complete(db, first.id!, { workerId: 'w1', attempt: 1, now: T0 })).toBe(true);
    expect(await findActiveByDedupeKey(db, 'poll')).toBeNull();
    const again = await enqueue(db, 'poll.run', {}, { now: T0, dedupeKey: 'poll' });
    expect(again.deduped).toBe(false);
    expect(again.id).not.toBe(first.id);
  });

  it('failed/dead 상태가 되면 같은 키를 다시 쓸 수 있다', async () => {
    const a = await enqueueAndClaim({ queue: 'poll.run', maxAttempts: 1 });
    await db.execute(sql`UPDATE jobs SET dedupe_key = 'k' WHERE id = ${a.id}`);
    await fail(db, a.id, {
      workerId: 'w1',
      attempt: a.attempts,
      now: T0,
      error: new Error('x'),
      retryable: false,
      backoffMs: 0,
    });
    const again = await enqueue(db, 'poll.run', {}, { now: T0, dedupeKey: 'k' });
    expect(again.deduped).toBe(false);
  });

  it('키가 없으면(null) 중복 허용', async () => {
    const a = await enqueue(db, 'q.a', {}, { now: T0 });
    const b = await enqueue(db, 'q.a', {}, { now: T0 });
    expect(a.id).not.toBe(b.id);
    expect(b.deduped).toBe(false);
  });

  it('서로 다른 키는 독립적이다', async () => {
    const a = await enqueue(db, 'q.a', {}, { now: T0, dedupeKey: 'k1' });
    const b = await enqueue(db, 'q.a', {}, { now: T0, dedupeKey: 'k2' });
    expect(a.deduped).toBe(false);
    expect(b.deduped).toBe(false);
  });

  it('동시에 같은 키로 등록해도 정확히 1건만 생성된다', async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, () => enqueue(db, 'poll.run', {}, { now: T0, dedupeKey: 'poll' })),
    );
    expect(results.filter((r) => !r.deduped)).toHaveLength(1);
    const ids = new Set(results.map((r) => r.id));
    expect(ids.size).toBe(1);
    const count = await db.execute(sql`SELECT count(*)::int AS n FROM jobs`);
    expect((count.rows[0] as { n: number }).n).toBe(1);
  });
});

describe('트랜잭셔널 아웃박스', () => {
  it('트랜잭션이 롤백되면 작업도 등록되지 않는다', async () => {
    await expect(
      db.transaction(async (tx) => {
        await enqueue(tx, 'notify.slack', { alertId: 1 }, { now: T0, dedupeKey: 'n:1' });
        throw new Error('비즈니스 쓰기 실패');
      }),
    ).rejects.toThrow('비즈니스 쓰기 실패');
    const count = await db.execute(sql`SELECT count(*)::int AS n FROM jobs`);
    expect((count.rows[0] as { n: number }).n).toBe(0);
    // 롤백된 dedupe 키는 점유되지 않는다
    expect((await enqueue(db, 'notify.slack', {}, { now: T0, dedupeKey: 'n:1' })).deduped).toBe(
      false,
    );
  });

  it('트랜잭션이 커밋되면 작업이 보인다', async () => {
    const id = await db.transaction(async (tx) => {
      const r = await enqueue(tx, 'notify.slack', { alertId: 2 }, { now: T0 });
      return r.id!;
    });
    expect((await getJob(db, id))?.status).toBe('queued');
  });

  it('커밋 전에는 다른 커넥션에서 클레임할 수 없다', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let enqueued!: () => void;
    const enqueuedP = new Promise<void>((r) => (enqueued = r));
    const tx = db.transaction(async (t) => {
      await enqueue(t, 'q.a', {}, { now: T0 });
      enqueued();
      await gate;
    });
    await enqueuedP;
    const during = await claim(db, { queues: ['q.a'], workerId: 'w1', now: T0, leaseMs: MIN });
    expect(during).toHaveLength(0);
    release();
    await tx;
    const after = await claim(db, { queues: ['q.a'], workerId: 'w1', now: T0, leaseMs: MIN });
    expect(after).toHaveLength(1);
  });
});

describe('claim', () => {
  it('running 으로 전환하고 attempts 를 올리고 리스를 설정한다', async () => {
    const { id } = await enqueue(db, 'q.a', {}, { now: T0 });
    const [job] = await claim(db, { queues: ['q.a'], workerId: 'w1', now: at(5), leaseMs: 30_000 });
    expect(job).toMatchObject({ id, status: 'running', attempts: 1, lockedBy: 'w1' });
    expect(job!.lockedUntil).toEqual(at(5 + 30_000));
    expect(job!.startedAt).toEqual(at(5));
  });

  it('빈 큐 목록은 아무것도 클레임하지 않는다', async () => {
    await enqueue(db, 'q.a', {}, { now: T0 });
    expect(await claim(db, { queues: [], workerId: 'w1', now: T0, leaseMs: MIN })).toEqual([]);
  });

  it('leaseMs 가 0 이하이면 거부한다', async () => {
    await expect(
      claim(db, { queues: ['q.a'], workerId: 'w1', now: T0, leaseMs: 0 }),
    ).rejects.toThrow(RangeError);
  });

  it('지정한 큐의 작업만 가져간다 (다른 큐는 건드리지 않음)', async () => {
    await enqueue(db, 'fin.normalize', {}, { now: T0 });
    await enqueue(db, 'poll.run', {}, { now: T0 });
    const got = await claim(db, {
      queues: ['poll.run'],
      workerId: 'w1',
      now: T0,
      leaseMs: MIN,
      limit: 10,
    });
    expect(got.map((j) => j.queue)).toEqual(['poll.run']);
    const left = await db.execute(
      sql`SELECT queue, status FROM jobs WHERE queue = 'fin.normalize'`,
    );
    expect(left.rows).toEqual([{ queue: 'fin.normalize', status: 'queued' }]);
  });

  it('run_after 이전에는 클레임되지 않고, 정확히 그 시각부터 가능하다', async () => {
    await enqueue(db, 'q.a', {}, { now: T0, runAfter: at(10 * MIN) });
    const base = { queues: ['q.a'], workerId: 'w1', leaseMs: MIN };
    expect(await claim(db, { ...base, now: at(10 * MIN - 1) })).toHaveLength(0);
    expect(await claim(db, { ...base, now: at(10 * MIN) })).toHaveLength(1);
  });

  it('priority 내림차순, 같으면 run_after, id 순으로 처리한다', async () => {
    const low = await enqueue(db, 'q.a', {}, { now: T0, priority: 0 });
    const high = await enqueue(db, 'q.a', {}, { now: T0, priority: 5 });
    const low2 = await enqueue(db, 'q.a', {}, { now: T0, priority: 0 });
    const order: number[] = [];
    for (let i = 0; i < 3; i++) {
      const [j] = await claim(db, { queues: ['q.a'], workerId: 'w1', now: T0, leaseMs: MIN });
      order.push(j!.id);
    }
    expect(order).toEqual([high.id, low.id, low2.id]);
  });

  it('limit 만큼 한 번에 클레임한다', async () => {
    for (let i = 0; i < 5; i++) await enqueue(db, 'q.a', {}, { now: T0 });
    const got = await claim(db, {
      queues: ['q.a'],
      workerId: 'w1',
      now: T0,
      leaseMs: MIN,
      limit: 3,
    });
    expect(got).toHaveLength(3);
    const rest = await claim(db, {
      queues: ['q.a'],
      workerId: 'w2',
      now: T0,
      leaseMs: MIN,
      limit: 10,
    });
    expect(rest).toHaveLength(2);
  });

  it('이미 running 인 작업은 다시 클레임되지 않는다', async () => {
    await enqueue(db, 'q.a', {}, { now: T0 });
    expect(
      await claim(db, { queues: ['q.a'], workerId: 'w1', now: T0, leaseMs: MIN }),
    ).toHaveLength(1);
    expect(
      await claim(db, { queues: ['q.a'], workerId: 'w2', now: T0, leaseMs: MIN }),
    ).toHaveLength(0);
  });

  it('동시 클레임(SKIP LOCKED): 작업이 중복 없이 정확히 한 번씩만 배분된다', async () => {
    const total = 40;
    for (let i = 0; i < total; i++) await enqueue(db, 'q.a', { i }, { now: T0 });

    const claimed: number[] = [];
    // 10개 워커가 빈 큐가 될 때까지 각자 1건씩 반복 클레임
    await Promise.all(
      Array.from({ length: 10 }, async (_, w) => {
        for (;;) {
          const got = await claim(db, {
            queues: ['q.a'],
            workerId: `w${w}`,
            now: T0,
            leaseMs: MIN,
            limit: 1,
          });
          if (got.length === 0) return;
          claimed.push(got[0]!.id);
        }
      }),
    );

    expect(claimed).toHaveLength(total);
    expect(new Set(claimed).size).toBe(total);
    const rows = await db.execute(
      sql`SELECT count(*)::int AS n FROM jobs WHERE status = 'running' AND attempts = 1`,
    );
    expect((rows.rows[0] as { n: number }).n).toBe(total);
  });

  it('동시에 하나뿐인 작업을 클레임하면 정확히 한 워커만 얻는다', async () => {
    await enqueue(db, 'q.a', {}, { now: T0 });
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, w) =>
        claim(db, { queues: ['q.a'], workerId: `w${w}`, now: T0, leaseMs: MIN }),
      ),
    );
    expect(results.flat()).toHaveLength(1);
  });
});

describe('complete / extendLease: 리스 소유권', () => {
  it('소유 워커가 complete 하면 succeeded, last_error 가 지워지고 리스가 해제된다', async () => {
    const job = await enqueueAndClaim();
    await db.execute(sql`UPDATE jobs SET last_error = '이전 오류' WHERE id = ${job.id}`);
    expect(
      await complete(db, job.id, { workerId: 'w1', attempt: job.attempts, now: at(1000) }),
    ).toBe(true);
    expect(await getJob(db, job.id)).toMatchObject({
      status: 'succeeded',
      lockedBy: null,
      lockedUntil: null,
      lastError: null,
      finishedAt: at(1000),
    });
  });

  it('다른 워커의 complete 는 거부되고 상태가 바뀌지 않는다', async () => {
    const job = await enqueueAndClaim({ workerId: 'w1' });
    expect(await complete(db, job.id, { workerId: 'w2', attempt: job.attempts, now: T0 })).toBe(
      false,
    );
    expect(await getJob(db, job.id)).toMatchObject({ status: 'running', lockedBy: 'w1' });
  });

  it('이미 완료된 작업을 다시 complete 하면 false', async () => {
    const job = await enqueueAndClaim();
    expect(await complete(db, job.id, { workerId: 'w1', attempt: 1, now: T0 })).toBe(true);
    expect(await complete(db, job.id, { workerId: 'w1', attempt: 1, now: T0 })).toBe(false);
  });

  it('존재하지 않는 작업 complete 는 false', async () => {
    expect(await complete(db, 123456, { workerId: 'w1', attempt: 1, now: T0 })).toBe(false);
  });

  it('리스를 잃은(회수 후 다른 워커가 재클레임한) 워커의 complete/fail/extend 는 모두 거부된다', async () => {
    const job = await enqueueAndClaim({ workerId: 'w1', leaseMs: MIN });
    // w1 이 죽은 것으로 보고 리스 만료 후 회수
    const reaped = await reapExpiredLeases(db, { now: at(EXPIRED) });
    expect(reaped.map((r) => r.id)).toEqual([job.id]);
    // w2 가 재클레임
    const [again] = await claim(db, {
      queues: ['test.q'],
      workerId: 'w2',
      now: at(EXPIRED + 1),
      leaseMs: MIN,
    });
    expect(again).toMatchObject({ id: job.id, attempts: 2, lockedBy: 'w2' });

    // 좀비 w1 의 늦은 결과는 반영되지 않는다
    expect(await complete(db, job.id, { workerId: 'w1', attempt: 1, now: at(EXPIRED + 2) })).toBe(
      false,
    );
    expect(
      await fail(db, job.id, {
        workerId: 'w1',
        attempt: 1,
        now: at(EXPIRED + 2),
        error: new Error('late'),
        retryable: true,
        backoffMs: 0,
      }),
    ).toBeNull();
    expect(
      await extendLease(db, job.id, {
        workerId: 'w1',
        attempt: 1,
        now: at(EXPIRED + 2),
        leaseMs: MIN,
      }),
    ).toBe(false);
    expect(await getJob(db, job.id)).toMatchObject({ status: 'running', lockedBy: 'w2' });
  });

  it('extendLease 는 소유 워커에 한해 locked_until 을 연장한다', async () => {
    const job = await enqueueAndClaim({ leaseMs: MIN });
    expect(
      await extendLease(db, job.id, { workerId: 'w1', attempt: 1, now: at(30_000), leaseMs: MIN }),
    ).toBe(true);
    expect((await getJob(db, job.id))!.lockedUntil).toEqual(at(30_000 + MIN));
    expect(
      await extendLease(db, job.id, { workerId: 'w2', attempt: 1, now: at(30_000), leaseMs: MIN }),
    ).toBe(false);
  });
});

describe('펜싱: attempt 토큰', () => {
  it('같은 workerId 가 회수 후 재클레임해도 이전 시도(attempt 1)의 complete/fail/extend 는 거부된다', async () => {
    const first = await enqueueAndClaim({ workerId: 'w1', leaseMs: MIN });
    expect(first.attempts).toBe(1);
    expect(await reapExpiredLeases(db, { now: at(EXPIRED) })).toHaveLength(1);
    // 같은 워커 ID(같은 프로세스의 다른 슬롯 등)가 다시 클레임
    const [second] = await claim(db, {
      queues: ['test.q'],
      workerId: 'w1',
      now: at(EXPIRED + 1),
      leaseMs: MIN,
    });
    expect(second).toMatchObject({ id: first.id, attempts: 2, lockedBy: 'w1' });

    // 이전 시도(attempt 1)의 늦은 결과는 workerId 가 같아도 반영되지 않는다
    expect(await complete(db, first.id, { workerId: 'w1', attempt: 1, now: at(EXPIRED + 2) })).toBe(
      false,
    );
    expect(
      await fail(db, first.id, {
        workerId: 'w1',
        attempt: 1,
        now: at(EXPIRED + 2),
        error: new Error('stale'),
        retryable: false,
        backoffMs: 0,
      }),
    ).toBeNull();
    expect(
      await extendLease(db, first.id, {
        workerId: 'w1',
        attempt: 1,
        now: at(EXPIRED + 2),
        leaseMs: 10 * MIN,
      }),
    ).toBe(false);
    const stillRunning = await getJob(db, first.id);
    // 이전 시도의 fail 이 last_error 를 덮어쓰지 않았다 (회수 시 기록된 값 유지)
    expect(stillRunning).toMatchObject({
      status: 'running',
      attempts: 2,
      lastError: 'lease expired',
    });
    // 리스도 연장되지 않았다
    expect(stillRunning!.lockedUntil).toEqual(at(EXPIRED + 1 + MIN));

    // 현재 시도(attempt 2)는 정상 처리된다
    expect(
      await extendLease(db, first.id, {
        workerId: 'w1',
        attempt: 2,
        now: at(EXPIRED + 3),
        leaseMs: MIN,
      }),
    ).toBe(true);
    expect(await complete(db, first.id, { workerId: 'w1', attempt: 2, now: at(EXPIRED + 4) })).toBe(
      true,
    );
    expect((await getJob(db, first.id))!.status).toBe('succeeded');
  });

  it('attempt 가 실제 attempts 와 다르면(미래 값 포함) 거부된다', async () => {
    const job = await enqueueAndClaim();
    expect(await complete(db, job.id, { workerId: 'w1', attempt: 2, now: T0 })).toBe(false);
    expect(
      await extendLease(db, job.id, { workerId: 'w1', attempt: 99, now: T0, leaseMs: MIN }),
    ).toBe(false);
    expect(await getJob(db, job.id)).toMatchObject({ status: 'running' });
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'attempt=%s 는 RangeError (assertLeaseOwner)',
    async (attempt) => {
      const job = await enqueueAndClaim();
      await expect(complete(db, job.id, { workerId: 'w1', attempt, now: T0 })).rejects.toThrow(
        RangeError,
      );
      await expect(
        extendLease(db, job.id, { workerId: 'w1', attempt, now: T0, leaseMs: MIN }),
      ).rejects.toThrow(RangeError);
      await expect(
        fail(db, job.id, {
          workerId: 'w1',
          attempt,
          now: T0,
          error: new Error('x'),
          retryable: true,
          backoffMs: 0,
        }),
      ).rejects.toThrow(RangeError);
      // 검증 실패 시 DB 는 건드리지 않는다
      expect((await getJob(db, job.id))!.status).toBe('running');
    },
  );
});

describe('fail 상태 전이', () => {
  const baseFail = { workerId: 'w1', attempt: 1, now: T0, error: new Error('boom') };

  it('재시도 가능 + 시도 횟수 남음 → queued, run_after = now + backoff', async () => {
    const job = await enqueueAndClaim({ maxAttempts: 3 });
    const status = await fail(db, job.id, {
      ...baseFail,
      now: at(1000),
      retryable: true,
      backoffMs: 5 * MIN,
    });
    expect(status).toBe('queued');
    const after = await getJob(db, job.id);
    expect(after).toMatchObject({
      status: 'queued',
      attempts: 1,
      lockedBy: null,
      lockedUntil: null,
      finishedAt: null,
    });
    expect(after!.runAfter).toEqual(at(1000 + 5 * MIN));
    expect(after!.lastError).toContain('boom');
  });

  it('backoff 이전에는 클레임되지 않고 이후에는 attempts 가 증가해 재클레임된다', async () => {
    const job = await enqueueAndClaim({ maxAttempts: 3 });
    await fail(db, job.id, { ...baseFail, retryable: true, backoffMs: 5 * MIN });
    const q = { queues: ['test.q'], workerId: 'w1', leaseMs: MIN };
    expect(await claim(db, { ...q, now: at(5 * MIN - 1) })).toHaveLength(0);
    const [again] = await claim(db, { ...q, now: at(5 * MIN) });
    expect(again).toMatchObject({ id: job.id, attempts: 2 });
  });

  it('재시도 가능 + 시도 횟수 소진 → dead (finished_at 설정, run_after 유지)', async () => {
    const job = await enqueueAndClaim({ maxAttempts: 1 });
    const status = await fail(db, job.id, { ...baseFail, retryable: true, backoffMs: 5 * MIN });
    expect(status).toBe('dead');
    const after = await getJob(db, job.id);
    expect(after).toMatchObject({ status: 'dead', finishedAt: T0, lockedBy: null });
    expect(after!.runAfter).toEqual(T0);
  });

  it('여러 번 실패하면 max_attempts 번째에 dead 가 된다', async () => {
    const { id } = await enqueue(db, 'test.q', {}, { now: T0, maxAttempts: 3 });
    const statuses: Array<string | null> = [];
    let now = T0;
    for (let i = 0; i < 3; i++) {
      const [j] = await claim(db, { queues: ['test.q'], workerId: 'w1', now, leaseMs: MIN });
      expect(j!.attempts).toBe(i + 1);
      statuses.push(
        await fail(db, id!, { ...baseFail, attempt: i + 1, now, retryable: true, backoffMs: 1000 }),
      );
      now = new Date(now.getTime() + 1000);
    }
    expect(statuses).toEqual(['queued', 'queued', 'dead']);
  });

  it('재시도 불가 → 남은 시도와 무관하게 즉시 failed', async () => {
    const job = await enqueueAndClaim({ maxAttempts: 5 });
    const status = await fail(db, job.id, { ...baseFail, retryable: false, backoffMs: 5 * MIN });
    expect(status).toBe('failed');
    expect(await getJob(db, job.id)).toMatchObject({
      status: 'failed',
      attempts: 1,
      finishedAt: T0,
      lockedBy: null,
    });
    // 이후 어떤 시각에도 다시 클레임되지 않는다
    expect(
      await claim(db, { queues: ['test.q'], workerId: 'w1', now: at(24 * 60 * MIN), leaseMs: MIN }),
    ).toHaveLength(0);
  });

  it('다른 워커의 fail 은 null 을 돌려주고 상태를 바꾸지 않는다', async () => {
    const job = await enqueueAndClaim({ workerId: 'w1' });
    const status = await fail(db, job.id, {
      ...baseFail,
      workerId: 'w2',
      retryable: true,
      backoffMs: 0,
    });
    expect(status).toBeNull();
    expect(await getJob(db, job.id)).toMatchObject({
      status: 'running',
      lockedBy: 'w1',
      lastError: null,
    });
  });

  it('음수 backoff 는 0 으로 취급한다', async () => {
    const job = await enqueueAndClaim({ maxAttempts: 3 });
    await fail(db, job.id, { ...baseFail, retryable: true, backoffMs: -5000 });
    expect((await getJob(db, job.id))!.runAfter).toEqual(T0);
  });
});

describe('last_error 마스킹 (AC30)', () => {
  it('crtfc_key URL, Slack 웹훅, sk-ant 키가 저장되지 않는다', async () => {
    const job = await enqueueAndClaim({ maxAttempts: 3 });
    const secretTail = 'example-webhook-secret';
    const err = new Error(
      `fetch failed https://opendart.fss.or.kr/api/list.json?crtfc_key=${DART_KEY}&x=1 ` +
        `hook https://hooks.slack.com/services/EXAMPLE/EXAMPLE/${secretTail} key sk-ant-example-key-2222`,
    );
    await fail(db, job.id, {
      workerId: 'w1',
      attempt: 1,
      now: T0,
      error: err,
      retryable: true,
      backoffMs: 0,
    });
    const stored = (await getJob(db, job.id))!.lastError!;
    expect(stored).not.toContain(DART_KEY);
    expect(stored).not.toContain(secretTail);
    expect(stored).not.toContain('example-key-2222');
    expect(stored).toContain('crtfc_key=***');
  });

  it('등록된 비밀값은 어떤 문맥에서도 저장되지 않는다', async () => {
    registerSecret(DART_KEY);
    const job = await enqueueAndClaim();
    await fail(db, job.id, {
      workerId: 'w1',
      attempt: 1,
      now: T0,
      error: new Error(`인증키 ${DART_KEY} 거부`),
      retryable: false,
      backoffMs: 0,
    });
    expect((await getJob(db, job.id))!.lastError).not.toContain(DART_KEY);
  });

  it('describeError 는 이름·코드를 포함하고 2000자로 자른다', () => {
    const err = Object.assign(new TypeError('bad'), { code: 'E_BAD' });
    expect(describeError(err)).toBe('TypeError[E_BAD]: bad');
    expect(describeError('문자열 오류')).toBe('문자열 오류');
    expect(describeError({ weird: true })).toBe('알 수 없는 오류');
    expect(describeError(new Error('a'.repeat(5000)))).toHaveLength(2000);
  });

  it('긴 오류도 잘린 채로 저장된다', async () => {
    const job = await enqueueAndClaim();
    await fail(db, job.id, {
      workerId: 'w1',
      attempt: 1,
      now: T0,
      error: new Error('z'.repeat(10_000)),
      retryable: false,
      backoffMs: 0,
    });
    expect((await getJob(db, job.id))!.lastError).toHaveLength(2000);
  });
});

describe('reapExpiredLeases', () => {
  it('만료된 리스: 시도 횟수가 남으면 queued 로 되돌린다', async () => {
    const job = await enqueueAndClaim({ maxAttempts: 3, leaseMs: MIN });
    const reaped = await reapExpiredLeases(db, { now: at(EXPIRED) });
    expect(reaped).toEqual([{ id: job.id, queue: 'test.q', status: 'queued' }]);
    const after = await getJob(db, job.id);
    expect(after).toMatchObject({
      status: 'queued',
      attempts: 1,
      lockedBy: null,
      lockedUntil: null,
      finishedAt: null,
      lastError: 'lease expired',
    });
    expect(after!.runAfter).toEqual(at(EXPIRED));
  });

  it('만료된 리스: 시도 횟수가 소진되었으면 dead 로 만든다', async () => {
    const job = await enqueueAndClaim({ maxAttempts: 1, leaseMs: MIN });
    const reaped = await reapExpiredLeases(db, { now: at(EXPIRED) });
    expect(reaped).toEqual([{ id: job.id, queue: 'test.q', status: 'dead' }]);
    expect(await getJob(db, job.id)).toMatchObject({
      status: 'dead',
      finishedAt: at(EXPIRED),
      lastError: 'lease expired',
    });
  });

  it('아직 만료되지 않았거나 만료 시각 직후(유예 시간 안)인 리스는 건드리지 않는다', async () => {
    const job = await enqueueAndClaim({ leaseMs: MIN });
    expect(await reapExpiredLeases(db, { now: at(MIN - 1) })).toEqual([]);
    expect(await reapExpiredLeases(db, { now: at(MIN) })).toEqual([]);
    expect(await reapExpiredLeases(db, { now: at(MIN + 1) })).toEqual([]);
    expect((await getJob(db, job.id))!.status).toBe('running');
  });

  it('유예 경계: 만료 +29s 는 회수하지 않고, 정확히 +30s 도 아니며, +30.001s 부터 회수한다', async () => {
    expect(GRACE).toBe(30_000);
    const job = await enqueueAndClaim({ leaseMs: MIN });
    expect(await reapExpiredLeases(db, { now: at(MIN + 29_000) })).toEqual([]);
    expect(await reapExpiredLeases(db, { now: at(MIN + GRACE) })).toEqual([]);
    expect((await getJob(db, job.id))!.status).toBe('running');
    const reaped = await reapExpiredLeases(db, { now: at(MIN + GRACE + 1) });
    expect(reaped).toEqual([{ id: job.id, queue: 'test.q', status: 'queued' }]);
  });

  it('graceMs 를 지정하면 그 값을 쓰고(0 = 즉시 회수), 음수·비정상 값은 거부한다', async () => {
    const job = await enqueueAndClaim({ leaseMs: MIN });
    expect(await reapExpiredLeases(db, { now: at(MIN + 1), graceMs: 5000 })).toEqual([]);
    expect(await reapExpiredLeases(db, { now: at(MIN + 5001), graceMs: 5000 })).toHaveLength(1);
    expect((await getJob(db, job.id))!.status).toBe('queued');

    await claim(db, { queues: ['test.q'], workerId: 'w1', now: at(MIN + 5001), leaseMs: MIN });
    expect(await reapExpiredLeases(db, { now: at(2 * MIN + 5002), graceMs: 0 })).toHaveLength(1);

    await expect(reapExpiredLeases(db, { now: T0, graceMs: -1 })).rejects.toThrow(RangeError);
    await expect(reapExpiredLeases(db, { now: T0, graceMs: Number.NaN })).rejects.toThrow(
      RangeError,
    );
  });

  it('heartbeat 로 연장된 리스는 회수되지 않는다', async () => {
    const job = await enqueueAndClaim({ leaseMs: MIN });
    await extendLease(db, job.id, { workerId: 'w1', attempt: 1, now: at(50_000), leaseMs: MIN });
    expect(await reapExpiredLeases(db, { now: at(EXPIRED) })).toEqual([]);
    expect(await reapExpiredLeases(db, { now: at(50_000 + EXPIRED) })).toHaveLength(1);
  });

  it('queued/succeeded/failed 작업은 건드리지 않는다', async () => {
    await enqueue(db, 'q.a', {}, { now: T0 });
    const done = await enqueueAndClaim({ queue: 'q.b' });
    await complete(db, done.id, { workerId: 'w1', attempt: 1, now: T0 });
    expect(await reapExpiredLeases(db, { now: at(24 * 60 * MIN) })).toEqual([]);
  });

  it('여러 번 실행해도 안전하고(멱등), 회수된 작업은 재클레임 가능하다', async () => {
    const job = await enqueueAndClaim({ leaseMs: MIN });
    await reapExpiredLeases(db, { now: at(EXPIRED) });
    expect(await reapExpiredLeases(db, { now: at(EXPIRED) })).toEqual([]);
    const [again] = await claim(db, {
      queues: ['test.q'],
      workerId: 'w2',
      now: at(EXPIRED),
      leaseMs: MIN,
    });
    expect(again).toMatchObject({ id: job.id, attempts: 2 });
  });

  it('동시에 두 리퍼가 실행되어도 작업이 한 번만 회수된다', async () => {
    for (let i = 0; i < 5; i++) {
      await enqueue(db, 'q.a', {}, { now: T0 });
    }
    await claim(db, { queues: ['q.a'], workerId: 'w1', now: T0, leaseMs: MIN, limit: 5 });
    const [a, b] = await Promise.all([
      reapExpiredLeases(db, { now: at(EXPIRED) }),
      reapExpiredLeases(db, { now: at(EXPIRED) }),
    ]);
    expect(a.length + b.length).toBe(5);
  });
});

describe('purgeFinishedJobs', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const NOW = new Date(T0.getTime() + 100 * DAY);
  const opts = { now: NOW, succeededRetentionDays: 14, failedRetentionDays: 60 };
  const ago = (ms: number) => new Date(NOW.getTime() - ms);

  async function insertFinished(status: string, finishedAt: Date): Promise<number> {
    const res = await db.execute(sql`
      INSERT INTO jobs (queue, status, finished_at) VALUES ('test.q', ${status}, ${finishedAt})
      RETURNING id
    `);
    return Number((res.rows[0] as { id: string }).id);
  }
  const remaining = async () =>
    ((await db.execute(sql`SELECT id FROM jobs ORDER BY id`)).rows as Array<{ id: string }>).map(
      (r) => Number(r.id),
    );

  it('보존 기간이 지난 succeeded 만 삭제한다 (경계: 정확히 14일은 보존, 1ms 초과부터 삭제)', async () => {
    const old = await insertFinished('succeeded', ago(14 * DAY + 1));
    const edge = await insertFinished('succeeded', ago(14 * DAY));
    const recent = await insertFinished('succeeded', ago(1 * DAY));
    expect(await purgeFinishedJobs(db, opts)).toBe(1);
    expect(await remaining()).toEqual([edge, recent]);
    expect(old).toBeLessThan(edge);
  });

  it('failed/dead 는 failedRetentionDays 를 따른다 (succeeded 보다 오래 보존)', async () => {
    const failedOld = await insertFinished('failed', ago(60 * DAY + 1));
    const deadOld = await insertFinished('dead', ago(61 * DAY));
    const failed30 = await insertFinished('failed', ago(30 * DAY));
    const dead30 = await insertFinished('dead', ago(30 * DAY));
    const failedEdge = await insertFinished('failed', ago(60 * DAY));
    const succeeded30 = await insertFinished('succeeded', ago(30 * DAY)); // 성공은 14일 기준 → 삭제
    expect(await purgeFinishedJobs(db, opts)).toBe(3);
    expect(await remaining()).toEqual([failed30, dead30, failedEdge]);
    expect([failedOld, deadOld, succeeded30]).toHaveLength(3);
  });

  it('queued/running 은 finished_at 이 오래전으로 설정되어 있어도 절대 삭제하지 않는다', async () => {
    const queued = await insertFinished('queued', ago(1000 * DAY));
    // running 은 리스 CHECK 제약 때문에 locked_by/locked_until 이 필요하다
    const res = await db.execute(sql`
      INSERT INTO jobs (queue, status, finished_at, locked_by, locked_until)
      VALUES ('test.q', 'running', ${ago(1000 * DAY)}, 'w1', ${NOW}) RETURNING id
    `);
    const running = Number((res.rows[0] as { id: string }).id);
    expect(await purgeFinishedJobs(db, opts)).toBe(0);
    expect(await remaining()).toEqual([queued, running]);
  });

  it('batchSize 만큼만 지우고 반복 호출로 모두 지운다', async () => {
    for (let i = 0; i < 5; i++) await insertFinished('succeeded', ago(30 * DAY));
    const keep = await insertFinished('succeeded', ago(1 * DAY));
    expect(await purgeFinishedJobs(db, { ...opts, batchSize: 2 })).toBe(2);
    expect(await remaining()).toHaveLength(4);
    expect(await purgeFinishedJobs(db, { ...opts, batchSize: 2 })).toBe(2);
    expect(await purgeFinishedJobs(db, { ...opts, batchSize: 2 })).toBe(1);
    expect(await purgeFinishedJobs(db, { ...opts, batchSize: 2 })).toBe(0);
    expect(await remaining()).toEqual([keep]);
  });

  it('기본 batchSize(1000) 안에서 한 번에 모두 지운다', async () => {
    await db.execute(sql`
      INSERT INTO jobs (queue, status, finished_at)
      SELECT 'test.q', 'succeeded', ${ago(30 * DAY)}::timestamptz FROM generate_series(1, 1500)
    `);
    expect(await purgeFinishedJobs(db, opts)).toBe(1000);
    expect(await purgeFinishedJobs(db, opts)).toBe(500);
  });

  it('삭제 대상이 없으면 0', async () => {
    expect(await purgeFinishedJobs(db, opts)).toBe(0);
  });

  it('잘못된 보존 기간·배치 크기는 RangeError', async () => {
    await expect(purgeFinishedJobs(db, { ...opts, succeededRetentionDays: 0 })).rejects.toThrow(
      RangeError,
    );
    await expect(purgeFinishedJobs(db, { ...opts, failedRetentionDays: 1.5 })).rejects.toThrow(
      RangeError,
    );
    await expect(purgeFinishedJobs(db, { ...opts, batchSize: 0 })).rejects.toThrow(RangeError);
  });

  it('실제 큐 흐름으로 완료된 작업도 보존 기간 이후 삭제된다', async () => {
    const job = await enqueueAndClaim();
    await complete(db, job.id, { workerId: 'w1', attempt: 1, now: T0 });
    expect(await purgeFinishedJobs(db, { ...opts, now: at(13 * DAY) })).toBe(0);
    expect(await purgeFinishedJobs(db, { ...opts, now: at(14 * DAY + 1) })).toBe(1);
    expect(await getJob(db, job.id)).toBeNull();
  });
});

describe('exponentialBackoffMs', () => {
  it('시도 횟수에 따라 2배씩 늘어나고 상한을 넘지 않는다', () => {
    expect(exponentialBackoffMs(1, 1000, 60_000)).toBe(1000);
    expect(exponentialBackoffMs(2, 1000, 60_000)).toBe(2000);
    expect(exponentialBackoffMs(3, 1000, 60_000)).toBe(4000);
    expect(exponentialBackoffMs(10, 1000, 60_000)).toBe(60_000);
    expect(exponentialBackoffMs(0, 1000, 60_000)).toBe(1000);
  });
});

describe('enqueueJob (타입 안전 래퍼)', () => {
  it('큐 기본 maxAttempts 와 dedupe 규칙을 적용한다', async () => {
    const a = await enqueueJob(db, 'poll.run', { kind: 'scheduled' }, { now: T0 });
    const job = await getJob(db, a.id!);
    expect(job).toMatchObject({
      dedupeKey: 'poll',
      maxAttempts: queueDefinitions['poll.run'].maxAttempts,
    });
    // 기본 규칙으로 중복 제거
    const b = await enqueueJob(db, 'poll.run', { kind: 'manual' }, { now: T0 });
    expect(b).toEqual({ id: a.id, deduped: true });
  });

  it('페이로드 기반 dedupe 키(document.fetch)', async () => {
    const rceptNo = '20260302000123';
    const a = await enqueueJob(db, 'document.fetch', { rceptNo }, { now: T0 });
    expect((await getJob(db, a.id!))!.dedupeKey).toBe(`document:${rceptNo}`);
    const b = await enqueueJob(db, 'document.fetch', { rceptNo }, { now: T0 });
    expect(b.deduped).toBe(true);
  });

  it('backfill.company 는 memberId 기준으로 중복 제거한다 (backfill:{memberId})', async () => {
    const a = await enqueueJob(
      db,
      'backfill.company',
      { corpCode: '00126380', memberId: 7 },
      { now: T0 },
    );
    expect((await getJob(db, a.id!))!.dedupeKey).toBe('backfill:7');
    // 같은 멤버는 corpCode 가 달라도 중복
    const dup = await enqueueJob(
      db,
      'backfill.company',
      { corpCode: '00164779', memberId: 7 },
      { now: T0 },
    );
    expect(dup).toEqual({ id: a.id, deduped: true });
    // 같은 회사라도 다른 멤버(재추가로 새 멤버 행)는 별도 작업
    const other = await enqueueJob(
      db,
      'backfill.company',
      { corpCode: '00126380', memberId: 8 },
      { now: T0 },
    );
    expect(other.deduped).toBe(false);
    expect((await getJob(db, other.id!))!.dedupeKey).toBe('backfill:8');
  });

  it('잘못된 페이로드는 DB 에 넣지 않고 거부한다', async () => {
    await expect(
      enqueueJob(db, 'document.fetch', { rceptNo: 'abc' }, { now: T0 }),
    ).rejects.toThrow();
    // @ts-expect-error 필수 필드 누락
    await expect(enqueueJob(db, 'poll.run', {}, { now: T0 })).rejects.toThrow();
    const count = await db.execute(sql`SELECT count(*)::int AS n FROM jobs`);
    expect((count.rows[0] as { n: number }).n).toBe(0);
  });

  it('dedupeKey 명시 override, null 이면 중복 허용', async () => {
    const a = await enqueueJob(db, 'poll.run', { kind: 'manual' }, { now: T0, dedupeKey: null });
    const b = await enqueueJob(db, 'poll.run', { kind: 'manual' }, { now: T0, dedupeKey: null });
    expect(a.id).not.toBe(b.id);
    const c = await enqueueJob(
      db,
      'poll.run',
      { kind: 'manual' },
      { now: T0, dedupeKey: 'custom', maxAttempts: 7 },
    );
    expect(await getJob(db, c.id!)).toMatchObject({ dedupeKey: 'custom', maxAttempts: 7 });
  });

  it('트랜잭션 핸들과 함께 사용하면 롤백 시 함께 사라진다', async () => {
    await expect(
      db.transaction(async (tx) => {
        await enqueueJob(tx, 'notify.slack', { alertId: 10 }, { now: T0 });
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    const count = await db.execute(sql`SELECT count(*)::int AS n FROM jobs`);
    expect((count.rows[0] as { n: number }).n).toBe(0);
  });
});

describe('DB 제약', () => {
  it('running 인데 리스 정보가 없는 행은 CHECK 제약으로 거부된다', async () => {
    await expect(
      db.execute(sql`INSERT INTO jobs (queue, status) VALUES ('q.a', 'running')`),
    ).rejects.toThrow();
  });

  it('알 수 없는 status 는 거부된다', async () => {
    await expect(
      db.execute(sql`INSERT INTO jobs (queue, status) VALUES ('q.a', 'weird')`),
    ).rejects.toThrow();
  });
});

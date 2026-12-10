// P2-M2 M2-7: 러너의 양보(yield) 원시 기능 — yieldJob(펜싱 UPDATE)과 processNextJob 의 YIELD_JOB 처리
// - 작업은 계속 활성(queued)이라 dedupe 키가 유지되고, attempts 는 단조 증가, max_attempts + 1 로 실패 예산을 쓰지 않는다
// - run_after 는 그대로라 같은 우선순위에서는 이 작업이 먼저 다시 클레임되고, 더 높은 우선순위 작업이 있으면 그쪽이 먼저다
// - 리스를 잃으면 양보도 반영되지 않는다. void 를 돌려주는 기존 핸들러는 그대로 동작한다
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { claim, getJob, yieldJob } from '@/core/jobs/queue';
import { enqueueJob } from '@/core/jobs/queues';
import { YIELD_JOB, processNextJob, type HandlerRegistry } from '@/core/jobs/runner';
import { clearRegisteredSecrets, createLogger } from '@/core/shared/logger';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';

const { db, close } = createTestDb({ max: 12 });
const clock = createFakeClock('2026-03-02T00:00:00.000Z');
const T0 = clock.now();
const MIN = 60_000;

let logs: Array<{ msg: string; record: Record<string, unknown> }> = [];
const logger = createLogger({
  level: 'debug',
  now: () => clock.now(),
  sink: (_l, raw) => {
    const record = JSON.parse(raw) as Record<string, unknown>;
    logs.push({ msg: String(record.msg), record });
  },
});

beforeEach(async () => {
  clearRegisteredSecrets();
  clock.set(T0);
  logs = [];
  await truncateAll(db);
});
afterAll(async () => close());

const deps = (handlers: HandlerRegistry, workerId = 'w1') => ({
  db,
  clock,
  logger,
  workerId,
  handlers,
});
const LLM = ['summary.generate', 'report.index'] as const;
const msgs = () => logs.map((l) => l.msg);

describe('yieldJob (queue.ts)', () => {
  async function claimOne(workerId = 'w1') {
    const [job] = await claim(db, {
      queues: ['report.index'],
      workerId,
      now: clock.now(),
      leaseMs: 5 * MIN,
    });
    expect(job).toBeDefined();
    return job!;
  }

  it('running 작업을 queued 로 되돌린다: attempts 유지, max_attempts + 1, 잠금·last_error 해제, run_after 유지', async () => {
    await enqueueJob(db, 'report.index', { reportId: 7 }, { now: T0 });
    const job = await claimOne();
    // 실패 흔적이 있으면 양보로 지워진다
    await db.execute(sql`UPDATE jobs SET last_error = '이전 오류' WHERE id = ${job.id}`);
    clock.advance(MIN);
    const ok = await yieldJob(db, job.id, {
      workerId: 'w1',
      attempt: job.attempts,
      now: clock.now(),
    });
    expect(ok).toBe(true);
    const after = (await getJob(db, job.id))!;
    expect(after).toMatchObject({
      status: 'queued',
      attempts: job.attempts, // 단조: 줄지도 늘지도 않는다
      maxAttempts: job.maxAttempts + 1,
      lockedBy: null,
      lockedUntil: null,
      lastError: null,
    });
    expect(after.runAfter).toEqual(job.runAfter); // run_after 유지
    expect(after.updatedAt).toEqual(clock.now());
    expect(after.finishedAt).toBeNull();
    expect(after.dedupeKey).toBe(job.dedupeKey);
  });

  it('양보한 작업은 활성이므로 같은 dedupe 키 등록이 dedupe 된다', async () => {
    const first = await enqueueJob(db, 'report.index', { reportId: 7 }, { now: T0 });
    const job = await claimOne();
    await yieldJob(db, job.id, { workerId: 'w1', attempt: job.attempts, now: clock.now() });
    const again = await enqueueJob(db, 'report.index', { reportId: 7 }, { now: clock.now() });
    expect(again.deduped).toBe(true);
    expect(again.id).toBe(first.id); // 기존 활성 작업 ID
    expect((await getJob(db, first.id!))!.status).toBe('queued');
  });

  it('다시 클레임하면 attempts 가 1 늘고 이어서 양보할 수 있다 (attempts 단조 증가)', async () => {
    await enqueueJob(db, 'report.index', { reportId: 7 }, { now: T0 });
    const seen: number[] = [];
    for (let i = 0; i < 4; i++) {
      const job = await claimOne();
      seen.push(job.attempts);
      expect(
        await yieldJob(db, job.id, { workerId: 'w1', attempt: job.attempts, now: clock.now() }),
      ).toBe(true);
    }
    expect(seen).toEqual([1, 2, 3, 4]);
    const [row] = (await db.execute(sql`SELECT attempts, max_attempts FROM jobs`)).rows as Array<{
      attempts: number;
      max_attempts: number;
    }>;
    expect(row).toEqual({ attempts: 4, max_attempts: 3 + 4 });
  });

  it('다른 워커·다른 시도 번호의 양보는 거부되고 아무것도 바꾸지 않는다 (펜싱)', async () => {
    await enqueueJob(db, 'report.index', { reportId: 7 }, { now: T0 });
    const job = await claimOne();
    const before = (await getJob(db, job.id))!;
    expect(
      await yieldJob(db, job.id, { workerId: 'other', attempt: job.attempts, now: clock.now() }),
    ).toBe(false);
    expect(
      await yieldJob(db, job.id, { workerId: 'w1', attempt: job.attempts + 1, now: clock.now() }),
    ).toBe(false);
    expect(await getJob(db, job.id)).toEqual(before);
  });

  it('attempt 가 1 미만이거나 정수가 아니면 RangeError (다른 펜싱 UPDATE 와 같은 입력 검증)', async () => {
    await enqueueJob(db, 'report.index', { reportId: 7 }, { now: T0 });
    const job = await claimOne();
    for (const attempt of [0, -1, 1.5, Number.NaN]) {
      await expect(
        yieldJob(db, job.id, { workerId: 'w1', attempt, now: clock.now() }),
      ).rejects.toThrow(RangeError);
    }
    expect((await getJob(db, job.id))!.status).toBe('running');
  });

  it('running 이 아닌 작업(queued·succeeded)이나 없는 작업은 false', async () => {
    const { id } = await enqueueJob(db, 'report.index', { reportId: 7 }, { now: T0 });
    expect(await yieldJob(db, id!, { workerId: 'w1', attempt: 1, now: clock.now() })).toBe(false); // queued
    expect(await yieldJob(db, 987_654, { workerId: 'w1', attempt: 1, now: clock.now() })).toBe(
      false,
    );
    const job = await claimOne();
    await db.execute(sql`UPDATE jobs SET status = 'succeeded' WHERE id = ${job.id}`);
    expect(
      await yieldJob(db, job.id, { workerId: 'w1', attempt: job.attempts, now: clock.now() }),
    ).toBe(false);
  });
});

describe('processNextJob: 핸들러가 YIELD_JOB 을 돌려주면', () => {
  it('작업이 queued 로 돌아가고 succeeded 로 끝나지 않으며 job.yielded 로그가 남는다', async () => {
    const { id } = await enqueueJob(db, 'report.index', { reportId: 1 }, { now: T0 });
    const result = await processNextJob(deps({ 'report.index': async () => YIELD_JOB }), [
      'report.index',
    ]);
    expect(result).toBe('processed');
    expect(await getJob(db, id!)).toMatchObject({
      status: 'queued',
      attempts: 1,
      maxAttempts: 4,
      lockedBy: null,
      finishedAt: null,
    });
    expect(msgs()).toEqual(['job.start', 'job.yielded']);
    expect(msgs()).not.toContain('job.succeeded');
  });

  it('void 를 돌려주는 기존 핸들러는 그대로 succeeded 다 (회귀)', async () => {
    const { id } = await enqueueJob(db, 'report.index', { reportId: 1 }, { now: T0 });
    await processNextJob(deps({ 'report.index': async () => undefined }), ['report.index']);
    expect(await getJob(db, id!)).toMatchObject({
      status: 'succeeded',
      attempts: 1,
      maxAttempts: 3,
    });
    expect(msgs()).toEqual(['job.start', 'job.succeeded']);
  });

  it('양보 표식이 아닌 값(예: { yield: false })은 양보로 보지 않고 성공 처리한다', async () => {
    const { id } = await enqueueJob(db, 'report.index', { reportId: 1 }, { now: T0 });
    await processNextJob(deps({ 'report.index': (async () => ({ yield: false })) as never }), [
      'report.index',
    ]);
    expect((await getJob(db, id!))!.status).toBe('succeeded');
  });

  it('양보는 실패 예산을 쓰지 않는다: 양보 2번 뒤 실패 3번이 있어야 dead 가 된다', async () => {
    const { id } = await enqueueJob(db, 'report.index', { reportId: 1 }, { now: T0 });
    let n = 0;
    const handlers: HandlerRegistry = {
      'report.index': async () => {
        n += 1;
        if (n <= 2) return YIELD_JOB;
        throw new Error('임베딩 서버 호출 실패 (network_error)');
      },
    };
    const statuses: string[] = [];
    for (let i = 0; i < 5; i++) {
      await processNextJob(deps(handlers), ['report.index']);
      statuses.push((await getJob(db, id!))!.status);
      clock.advance(11 * MIN); // 재시도 백오프 지나기
    }
    // 양보 2번(queued, queued) 뒤 실패: 3번째·4번째 시도는 재시도(queued), 5번째 시도에서 소진되어 dead
    expect(statuses).toEqual(['queued', 'queued', 'queued', 'queued', 'dead']);
    const row = (await getJob(db, id!))!;
    expect(row).toMatchObject({ attempts: 5, maxAttempts: 5 });
    expect(n).toBe(5);
  });

  it('핸들러가 던지면 양보와 무관하게 기존 실패 처리다 (재시도 대기)', async () => {
    const { id } = await enqueueJob(db, 'report.index', { reportId: 1 }, { now: T0 });
    await processNextJob(
      deps({
        'report.index': async () => {
          throw new Error('boom');
        },
      }),
      ['report.index'],
    );
    expect(await getJob(db, id!)).toMatchObject({ status: 'queued', attempts: 1, maxAttempts: 3 });
    expect(msgs()).toContain('job.failed');
  });

  it('양보하려는 순간 리스를 잃었으면(다른 워커가 인계) 반영하지 않고 job.yield_lease_lost 경고를 남긴다', async () => {
    const { id } = await enqueueJob(db, 'report.index', { reportId: 1 }, { now: T0 });
    await processNextJob(
      deps({
        'report.index': async ({ job }) => {
          // 다른 워커가 이 작업을 이어받은 상황 (attempts 증가 + 잠금 소유자 변경)
          await db.execute(
            sql`UPDATE jobs SET locked_by = 'w2', attempts = attempts + 1 WHERE id = ${job.id}`,
          );
          return YIELD_JOB;
        },
      }),
      ['report.index'],
    );
    const row = (await getJob(db, id!))!;
    expect(row).toMatchObject({ status: 'running', lockedBy: 'w2', attempts: 2, maxAttempts: 3 });
    expect(msgs()).toContain('job.yield_lease_lost');
    expect(msgs()).not.toContain('job.yielded');
  });
});

describe('양보 뒤 다음 클레임 순서 (D10)', () => {
  it('양보한 색인 작업보다 나중에 들어온 요약(priority 10)이 먼저 클레임된다', async () => {
    const { id: indexId } = await enqueueJob(db, 'report.index', { reportId: 1 }, { now: T0 });
    const order: string[] = [];
    const handlers: HandlerRegistry = {
      'report.index': async () => {
        order.push('index');
        return order.filter((o) => o === 'index').length < 3 ? YIELD_JOB : undefined;
      },
      'summary.generate': async () => {
        order.push('summary');
      },
    };
    await processNextJob(deps(handlers), [...LLM]); // 색인 1단위 → 양보
    clock.advance(1000);
    await enqueueJob(db, 'summary.generate', { rceptNo: '20260302000001' }, { now: clock.now() });
    await processNextJob(deps(handlers), [...LLM]); // 요약이 먼저
    await processNextJob(deps(handlers), [...LLM]); // 이어서 색인 2단위 → 양보
    await processNextJob(deps(handlers), [...LLM]); // 색인 3단위 → 완료
    expect(order).toEqual(['index', 'summary', 'index', 'index']);
    expect((await getJob(db, indexId!))!.status).toBe('succeeded');
  });

  it('같은 우선순위(0)의 다른 보고서보다 먼저 등록된 양보 작업이 다시 클레임된다 (한 보고서를 끝낸 뒤 다음 보고서)', async () => {
    const { id: a } = await enqueueJob(db, 'report.index', { reportId: 1 }, { now: T0 });
    clock.advance(1000);
    const { id: b } = await enqueueJob(db, 'report.index', { reportId: 2 }, { now: clock.now() });
    const picked: number[] = [];
    let step = 0;
    const handlers: HandlerRegistry = {
      'report.index': async ({ payload }) => {
        picked.push(payload.reportId);
        step += 1;
        // 보고서 1 은 3단위 (2번 양보)
        if (payload.reportId === 1 && step < 3) return YIELD_JOB;
      },
    };
    for (let i = 0; i < 4; i++) await processNextJob(deps(handlers), ['report.index']);
    expect(picked).toEqual([1, 1, 1, 2]);
    expect((await getJob(db, a!))!.status).toBe('succeeded');
    expect((await getJob(db, b!))!.status).toBe('succeeded');
  });

  it('백오프 대기 중인 양보 작업은 run_after 가 지나기 전에는 클레임되지 않는다 (양보는 run_after 를 건드리지 않는다)', async () => {
    const { id } = await enqueueJob(
      db,
      'report.index',
      { reportId: 1 },
      { now: T0, runAfter: new Date(T0.getTime() + 5 * MIN) },
    );
    expect(
      await processNextJob(deps({ 'report.index': async () => YIELD_JOB }), ['report.index']),
    ).toBe('idle');
    clock.advance(5 * MIN);
    expect(
      await processNextJob(deps({ 'report.index': async () => YIELD_JOB }), ['report.index']),
    ).toBe('processed');
    const row = (await getJob(db, id!))!;
    expect(row.runAfter).toEqual(new Date(T0.getTime() + 5 * MIN));
  });
});

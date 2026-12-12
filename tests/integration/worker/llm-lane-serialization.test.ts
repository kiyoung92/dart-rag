// P2-M2 M2-7 (P2-26): llm 레인 직렬화 — 요약과 사업보고서 색인이 같은 레인(동시성 1)이라 동시에 2건이 실행되지 않는다.
// 계측한 핸들러(summary.generate, report.index)로 실제 createRunner 를 돌려 최대 동시 실행 수 1 과 우선순위 순서를 확인한다.
// 실제 요약·임베딩 호출은 없다 (핸들러는 대기만 한다).
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { getJob } from '@/core/jobs/queue';
import { enqueueJob, queueDefinitions } from '@/core/jobs/queues';
import { YIELD_JOB, createRunner, queuesForLane, type HandlerRegistry } from '@/core/jobs/runner';
import { clearRegisteredSecrets, createLogger } from '@/core/shared/logger';
import { realSleep } from '@/core/shared/sleep';
import { createTestDb, truncateAll } from '../../support/db';

const { db, close } = createTestDb({ max: 12 });
const realClock = { now: () => new Date() };
const logger = createLogger({ level: 'error', sink: () => undefined });

beforeEach(async () => {
  clearRegisteredSecrets();
  await truncateAll(db);
});
afterAll(async () => close());

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function until(cond: () => boolean | Promise<boolean>, ms = 15_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return;
    await sleep(10);
  }
  throw new Error('조건이 충족되지 않았습니다');
}

describe('P2-26: 요약과 색인은 같은 llm 레인이고 레인 동시성은 1 이다', () => {
  it('두 큐 모두 llm 레인이며 핸들러가 둘 다 있으면 llm 레인 큐 목록에 함께 들어간다', () => {
    expect(queueDefinitions['summary.generate'].lane).toBe('llm');
    expect(queueDefinitions['report.index'].lane).toBe('llm');
    const handlers: HandlerRegistry = {
      'summary.generate': async () => undefined,
      'report.index': async () => undefined,
    };
    expect(queuesForLane('llm', handlers).sort()).toEqual(['report.index', 'summary.generate']);
    expect(queuesForLane('dart', handlers)).toEqual([]);
    expect(queuesForLane('side', handlers)).toEqual([]);
  });

  it('createRunner(llm 동시성 1)에서 요약 3건과 색인 2건(각 3단위)을 섞어 넣어도 동시에 실행되는 핸들러는 최대 1개다', async () => {
    let active = 0;
    let maxActive = 0;
    const started: string[] = [];
    const track = async (label: string) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      started.push(label);
      await sleep(15);
      active -= 1;
    };
    const units = new Map<number, number>();
    const handlers: HandlerRegistry = {
      'summary.generate': async ({ payload }) => track(`summary:${payload.rceptNo}`),
      'report.index': async ({ payload }) => {
        const n = (units.get(payload.reportId) ?? 0) + 1;
        units.set(payload.reportId, n);
        await track(`index:${payload.reportId}:${n}`);
        if (n < 3) return YIELD_JOB;
      },
    };
    const now = realClock.now();
    await enqueueJob(db, 'report.index', { reportId: 1 }, { now });
    await enqueueJob(db, 'report.index', { reportId: 2 }, { now });
    for (const n of [1, 2, 3]) {
      await enqueueJob(db, 'summary.generate', { rceptNo: `2026030200000${n}` }, { now });
    }
    const runner = createRunner({
      db,
      clock: realClock,
      sleep: realSleep,
      logger,
      workerId: 'lane-test',
      handlers,
      lanes: [{ name: 'llm', concurrency: 1 }],
      idlePollMs: 20,
      heartbeatMs: 1000,
    });
    runner.start();
    await until(async () => {
      const rows = await db.execute(
        // 모든 작업이 종료 상태
        (await import('drizzle-orm'))
          .sql`SELECT count(*)::int AS n FROM jobs WHERE status IN ('queued','running')`,
      );
      return (rows.rows[0] as { n: number }).n === 0;
    });
    await runner.stop(5000);

    expect(maxActive).toBe(1);
    expect(started).toHaveLength(3 + 2 * 3);
    // 요약(10)이 색인(0)보다 먼저 시작된다: 처음 3건이 모두 요약이다
    expect(started.slice(0, 3).every((s) => s.startsWith('summary:'))).toBe(true);
    // 한 보고서의 단위는 다음 보고서보다 먼저 이어진다 (같은 우선순위, 먼저 등록된 작업 우선)
    expect(started.slice(3)).toEqual([
      'index:1:1',
      'index:1:2',
      'index:1:3',
      'index:2:1',
      'index:2:2',
      'index:2:3',
    ]);
    // 모든 작업이 성공으로 끝났고 양보는 실패 예산을 쓰지 않았다
    const jobs = (
      await db.execute(
        (await import('drizzle-orm'))
          .sql`SELECT queue, status, attempts, max_attempts FROM jobs ORDER BY id`,
      )
    ).rows as Array<{ queue: string; status: string; attempts: number; max_attempts: number }>;
    expect(jobs.every((j) => j.status === 'succeeded')).toBe(true);
    expect(
      jobs.filter((j) => j.queue === 'report.index').map((j) => [j.attempts, j.max_attempts]),
    ).toEqual([
      [3, 5],
      [3, 5],
    ]);
  });

  it('색인 도중 들어온 요약은 현재 단위가 끝나면 다음 단위보다 먼저 실행된다', async () => {
    const order: string[] = [];
    let injected = false;
    const handlers: HandlerRegistry = {
      'summary.generate': async ({ payload }) => {
        order.push(`summary:${payload.rceptNo}`);
      },
      'report.index': async ({ payload }) => {
        const n = order.filter((o) => o.startsWith('index:')).length + 1;
        order.push(`index:${payload.reportId}:${n}`);
        if (!injected) {
          injected = true;
          // 1단위 실행 중에 요약이 들어온다
          await enqueueJob(
            db,
            'summary.generate',
            { rceptNo: '20260302000001' },
            { now: new Date() },
          );
        }
        await sleep(20);
        if (n < 3) return YIELD_JOB;
      },
    };
    await enqueueJob(db, 'report.index', { reportId: 1 }, { now: new Date() });
    const runner = createRunner({
      db,
      clock: realClock,
      sleep: realSleep,
      logger,
      workerId: 'lane-test-2',
      handlers,
      lanes: [{ name: 'llm', concurrency: 1 }],
      idlePollMs: 20,
      heartbeatMs: 1000,
    });
    runner.start();
    await until(() => order.length >= 4);
    await runner.stop(5000);
    expect(order).toEqual(['index:1:1', 'summary:20260302000001', 'index:1:2', 'index:1:3']);
    const row = (await db.execute(sql`SELECT id FROM jobs WHERE queue = 'report.index'`))
      .rows[0] as { id: number };
    expect((await getJob(db, row.id))!.status).toBe('succeeded');
  });
});

describe('P2-M3: 질의 응답(qa.answer)도 같은 llm 레인(동시성 1)이고 색인 단위 사이에 끼어든다', () => {
  it('세 큐 모두 llm 레인이며 핸들러가 모두 있으면 llm 레인 큐 목록에 함께 들어간다', () => {
    expect(queueDefinitions['qa.answer'].lane).toBe('llm');
    const handlers: HandlerRegistry = {
      'qa.answer': async () => undefined,
      'summary.generate': async () => undefined,
      'report.index': async () => undefined,
    };
    expect(queuesForLane('llm', handlers).sort()).toEqual([
      'qa.answer',
      'report.index',
      'summary.generate',
    ]);
    expect(queuesForLane('dart', handlers)).toEqual([]);
    expect(queuesForLane('side', handlers)).toEqual([]);
  });

  it('질의 응답 2건·요약 2건·색인 1건(3단위)을 섞어도 동시에 실행되는 핸들러는 최대 1개고 질의 > 요약 > 색인 순으로 시작한다', async () => {
    let active = 0;
    let maxActive = 0;
    const started: string[] = [];
    const track = async (label: string) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      started.push(label);
      await sleep(15);
      active -= 1;
    };
    let unit = 0;
    const handlers: HandlerRegistry = {
      'qa.answer': async ({ payload }) => track(`qa:${payload.questionId}`),
      'summary.generate': async ({ payload }) => track(`summary:${payload.rceptNo}`),
      'report.index': async ({ payload }) => {
        unit += 1;
        await track(`index:${payload.reportId}:${unit}`);
        if (unit < 3) return YIELD_JOB;
      },
    };
    const now = realClock.now();
    // 낮은 우선순위부터 등록한다
    await enqueueJob(db, 'report.index', { reportId: 1 }, { now });
    for (const n of [1, 2]) {
      await enqueueJob(db, 'summary.generate', { rceptNo: `2026030200000${n}` }, { now });
    }
    for (const n of [1, 2]) await enqueueJob(db, 'qa.answer', { questionId: n }, { now });
    const runner = createRunner({
      db,
      clock: realClock,
      sleep: realSleep,
      logger,
      workerId: 'lane-test-qa',
      handlers,
      lanes: [{ name: 'llm', concurrency: 1 }],
      idlePollMs: 20,
      heartbeatMs: 1000,
    });
    runner.start();
    await until(async () => {
      const rows = await db.execute(
        sql`SELECT count(*)::int AS n FROM jobs WHERE status IN ('queued','running')`,
      );
      return (rows.rows[0] as { n: number }).n === 0;
    });
    await runner.stop(5000);
    expect(maxActive).toBe(1);
    expect(started).toEqual([
      'qa:1',
      'qa:2',
      'summary:20260302000001',
      'summary:20260302000002',
      'index:1:1',
      'index:1:2',
      'index:1:3',
    ]);
  });

  it('색인 도중 들어온 질문은 현재 단위가 끝나면 다음 단위보다 먼저 실행된다 (한 단위 이상 기다리지 않는다)', async () => {
    const order: string[] = [];
    let injected = false;
    let n = 0;
    const handlers: HandlerRegistry = {
      'qa.answer': async ({ payload }) => {
        order.push(`qa:${payload.questionId}`);
      },
      'report.index': async ({ payload }) => {
        n += 1;
        order.push(`index:${payload.reportId}:${n}`);
        if (!injected) {
          injected = true;
          await enqueueJob(db, 'qa.answer', { questionId: 9 }, { now: new Date() });
        }
        await sleep(20);
        if (n < 3) return YIELD_JOB;
      },
    };
    await enqueueJob(db, 'report.index', { reportId: 1 }, { now: new Date() });
    const runner = createRunner({
      db,
      clock: realClock,
      sleep: realSleep,
      logger,
      workerId: 'lane-test-qa-2',
      handlers,
      lanes: [{ name: 'llm', concurrency: 1 }],
      idlePollMs: 20,
      heartbeatMs: 1000,
    });
    runner.start();
    await until(() => order.length >= 4);
    await runner.stop(5000);
    expect(order).toEqual(['index:1:1', 'qa:9', 'index:1:2', 'index:1:3']);
  });
});

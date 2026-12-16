// 실제 createRunner 로 워커 루프를 돌리는 테스트 도우미 (D11-c): 가짜 fetch 위에서 진짜 핸들러를 큐 → 실행까지 통과시킨다.
import { sql } from 'drizzle-orm';
import {
  createRunner,
  type HandlerRegistry,
  type LaneConfig,
  type Runner,
} from '@/core/jobs/runner';
import { createLogger } from '@/core/shared/logger';
import { realSleep } from '@/core/shared/sleep';
import type { Db } from '@/db/client';

export interface WorkerLoop {
  runner: Runner;
  /** 지정한 큐의 작업이 모두 끝날 때까지(대기·실행 중 없음) 기다린다 */
  waitForJobs(queues: string[], timeoutMs?: number): Promise<void>;
  stop(graceMs?: number): Promise<void>;
}

export interface HandlerProbe {
  /** 동시에 실행 중이던 핸들러 수의 최댓값 */
  readonly maxActive: number;
  /** 시작 순서대로의 큐 이름 */
  readonly started: string[];
}

/** 모든 핸들러를 감싸 동시 실행 수·시작 순서를 기록한다 */
export function probeHandlers(handlers: HandlerRegistry): {
  handlers: HandlerRegistry;
  probe: HandlerProbe;
} {
  let active = 0;
  const state = { maxActive: 0, started: [] as string[] };
  const wrapped: Record<string, unknown> = {};
  for (const [queue, handler] of Object.entries(handlers)) {
    wrapped[queue] = async (ctx: unknown) => {
      active += 1;
      state.maxActive = Math.max(state.maxActive, active);
      state.started.push(queue);
      try {
        return await (handler as (c: unknown) => Promise<unknown>)(ctx);
      } finally {
        active -= 1;
      }
    };
  }
  return {
    handlers: wrapped as HandlerRegistry,
    probe: {
      get maxActive() {
        return state.maxActive;
      },
      started: state.started,
    },
  };
}

export function startWorkerLoop(opts: {
  db: Db;
  handlers: HandlerRegistry;
  lanes: readonly LaneConfig[];
  idlePollMs?: number;
}): WorkerLoop {
  const runner = createRunner({
    db: opts.db,
    clock: { now: () => new Date() },
    sleep: realSleep,
    logger: createLogger({ level: 'error', sink: () => undefined }),
    workerId: 'loop-smoke',
    handlers: opts.handlers,
    lanes: opts.lanes,
    idlePollMs: opts.idlePollMs ?? 10,
  });
  runner.start();
  return {
    runner,
    async waitForJobs(queues, timeoutMs = 20_000) {
      const end = Date.now() + timeoutMs;
      const list = sql.join(
        queues.map((q) => sql`${q}`),
        sql`, `,
      );
      while (Date.now() < end) {
        const r = await opts.db.execute(
          sql`SELECT count(*)::int AS n FROM jobs WHERE queue IN (${list}) AND status IN ('queued', 'running')`,
        );
        if ((r.rows[0] as { n: number }).n === 0) return;
        await new Promise((res) => setTimeout(res, 10));
      }
      throw new Error('작업이 제때 끝나지 않았습니다');
    },
    stop: (graceMs = 5_000) => runner.stop(graceMs),
  };
}

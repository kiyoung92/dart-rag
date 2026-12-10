// 작업 실행기: 레인별 동시성 슬롯이 큐를 클레임해 핸들러를 실행한다.
// - 핸들러가 등록된 큐만 클레임한다 (다른 워커의 큐를 가로채지 않음).
// - 실행 중에는 리스를 주기적으로 연장(heartbeat)하고, 리스를 잃으면 job signal 을 abort 한다.
// - 핸들러가 YIELD_JOB 을 돌려주면(P2-M2) 작업을 실패 예산 소비 없이 queued 로 되돌린다 (queue.ts yieldJob).
//   양보 후 재클레임도 attempts 를 올리므로, 양보하는 핸들러는 재시도 백오프를 failureOrdinal 로 계산해
//   RetryJobError 로 넘긴다 (그렇지 않으면 attempts 기준 기본 백오프가 곧바로 상한에 닿는다).
//   다음 클레임은 더 높은 우선순위 작업을 먼저 가져가므로 긴 작업이 레인을 독점하지 않는다. void 를 돌려주는 기존 핸들러는 그대로다.
// - stop() 은 새 클레임을 멈추고 실행 중인 작업이 끝나기를 grace 시간만큼 기다린다.
//   grace 를 넘기면 job signal 을 abort 하고 반환한다 (남은 리스는 리퍼가 회수).

import type { Db } from '../../db/client';
import type { Clock } from '../shared/clock';
import type { Logger } from '../shared/logger';
import type { Sleep } from '../shared/sleep';
import {
  claim,
  complete,
  exponentialBackoffMs,
  extendLease,
  fail,
  yieldJob,
  type Job,
} from './queue';
import {
  isQueueName,
  parsePayload,
  queueDefinitions,
  type LaneName,
  type QueueName,
  type QueuePayload,
} from './queues';

/** 재시도해도 소용없는 실패 (즉시 failed) */
export class NonRetryableJobError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'NonRetryableJobError';
  }
}

/** 지정한 지연 후 재시도 (max_attempts 안에서) */
export class RetryJobError extends Error {
  readonly delayMs: number;
  constructor(message: string, delayMs: number, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'RetryJobError';
    this.delayMs = delayMs;
  }
}

export interface JobContext<Q extends QueueName> {
  job: Job;
  payload: QueuePayload<Q>;
  /** 리스 상실 또는 강제 종료 시 abort 된다 */
  signal: AbortSignal;
  logger: Logger;
  clock: Clock;
}

/** 핸들러 결과: 양보 (작업을 queued 로 되돌려 다음 단위를 나중에 이어서 실행한다) */
export interface JobOutcome {
  yield: true;
}

/** 핸들러가 돌려주는 양보 표식 */
export const YIELD_JOB: JobOutcome = Object.freeze({ yield: true as const });

function isYieldOutcome(v: unknown): v is JobOutcome {
  return typeof v === 'object' && v !== null && (v as { yield?: unknown }).yield === true;
}

export type JobHandler<Q extends QueueName> = (ctx: JobContext<Q>) => Promise<void | JobOutcome>;
export type HandlerRegistry = { [Q in QueueName]?: JobHandler<Q> };

export interface LaneConfig {
  name: LaneName;
  concurrency: number;
}

export interface RunnerDeps {
  db: Db;
  clock: Clock;
  sleep: Sleep;
  logger: Logger;
  workerId: string;
  handlers: HandlerRegistry;
  lanes: readonly LaneConfig[];
  /** 클레임할 작업이 없을 때 대기 시간 (기본 1000ms) */
  idlePollMs?: number;
  /** 리스 연장(heartbeat) 주기. 미지정 시 큐 리스의 1/3 (최소 1000ms). 테스트에서 짧게 주입한다. */
  heartbeatMs?: number;
}

export type ProcessResult = 'processed' | 'idle';

/** 레인에 속하면서 핸들러가 등록된 큐 목록 */
export function queuesForLane(lane: LaneName, handlers: HandlerRegistry): QueueName[] {
  return (Object.keys(queueDefinitions) as QueueName[]).filter(
    (q) => queueDefinitions[q].lane === lane && handlers[q] !== undefined,
  );
}

/**
 * 지정 큐들에서 작업 1건을 클레임해 실행한다. 테스트에서 결정적으로 한 단계씩 돌릴 때도 사용한다.
 * 반환: 실행했으면 'processed', 클레임할 작업이 없으면 'idle'
 */
export async function processNextJob(
  deps: Omit<RunnerDeps, 'lanes' | 'idlePollMs' | 'sleep'>,
  queues: readonly QueueName[],
  outerSignal?: AbortSignal,
): Promise<ProcessResult> {
  const { db, clock, logger, workerId, handlers } = deps;
  if (queues.length === 0) return 'idle';

  // 클레임 시점의 리스 길이는 해당 큐들 중 최댓값을 사용하고, 실제 큐에 맞춰 즉시 재설정한다
  const maxLease = Math.max(...queues.map((q) => queueDefinitions[q].leaseMs));
  const [job] = await claim(db, {
    queues,
    workerId,
    now: clock.now(),
    leaseMs: maxLease,
    limit: 1,
  });
  if (!job) return 'idle';

  const log = logger.child({ jobId: job.id, queue: job.queue, attempt: job.attempts });
  // 이 클레임의 펜싱 정보 (같은 프로세스의 다른 슬롯이 재클레임한 경우와 구분)
  const owner = { workerId, attempt: job.attempts };

  if (!isQueueName(job.queue) || !handlers[job.queue]) {
    // 핸들러가 없는 큐는 클레임 대상이 아니므로 정상적으로는 도달하지 않는다
    await fail(db, job.id, {
      ...owner,
      now: clock.now(),
      error: new NonRetryableJobError(`등록되지 않은 큐: ${job.queue}`),
      retryable: false,
      backoffMs: 0,
    });
    log.error('job.unknown_queue');
    return 'processed';
  }

  const queue = job.queue;
  const def = queueDefinitions[queue];
  const handler = handlers[queue] as JobHandler<typeof queue>;

  let payload: QueuePayload<typeof queue>;
  try {
    payload = parsePayload(queue, job.payload);
  } catch (err) {
    await fail(db, job.id, {
      ...owner,
      now: clock.now(),
      error: new NonRetryableJobError('페이로드 검증 실패', { cause: err }),
      retryable: false,
      backoffMs: 0,
    });
    log.error('job.invalid_payload', { err });
    return 'processed';
  }

  const jobAbort = new AbortController();
  const onOuterAbort = () => jobAbort.abort(new Error('worker shutdown'));
  outerSignal?.addEventListener('abort', onOuterAbort, { once: true });

  // heartbeat: 리스의 1/3 주기(또는 주입값)로 연장. 연장 실패 = 리스 상실 → 핸들러에 abort 신호
  const heartbeatMs = deps.heartbeatMs ?? Math.max(1000, Math.floor(def.leaseMs / 3));
  // 핸들러가 끝나 complete/fail 을 시작한 뒤에는 heartbeat 결과를 무시한다.
  // (complete 직후 도착한 연장 실패를 리스 상실로 오인해 경고·abort 하지 않도록)
  let finished = false;
  let inFlight: Promise<void> | undefined;
  const heartbeat = setInterval(() => {
    if (inFlight || finished) return;
    inFlight = extendLease(db, job.id, { ...owner, now: clock.now(), leaseMs: def.leaseMs })
      .then((ok) => {
        if (!ok && !finished) {
          log.warn('job.lease_lost');
          jobAbort.abort(new Error('lease lost'));
        }
      })
      .catch((err: unknown) => {
        if (!finished) log.warn('job.heartbeat_failed', { err });
      })
      .finally(() => {
        inFlight = undefined;
      });
  }, heartbeatMs);
  heartbeat.unref?.();
  /** heartbeat 를 멈추고 진행 중인 연장이 끝날 때까지 기다린다 (complete/fail 과 경합 방지) */
  const stopHeartbeat = async () => {
    finished = true;
    clearInterval(heartbeat);
    if (inFlight) await inFlight;
  };

  const startedAt = clock.now().getTime();
  try {
    // 큐별 리스 길이로 즉시 맞춘다
    if (def.leaseMs !== maxLease) {
      await extendLease(db, job.id, { ...owner, now: clock.now(), leaseMs: def.leaseMs });
    }
    log.info('job.start');
    const outcome = await handler({ job, payload, signal: jobAbort.signal, logger: log, clock });
    await stopHeartbeat();
    if (isYieldOutcome(outcome)) {
      const yielded = await yieldJob(db, job.id, { ...owner, now: clock.now() });
      if (yielded) log.info('job.yielded', { durationMs: clock.now().getTime() - startedAt });
      else log.warn('job.yield_lease_lost');
      return 'processed';
    }
    const ok = await complete(db, job.id, { ...owner, now: clock.now() });
    if (ok) log.info('job.succeeded', { durationMs: clock.now().getTime() - startedAt });
    else log.warn('job.complete_lease_lost');
  } catch (err) {
    const retryable = !(err instanceof NonRetryableJobError);
    const backoffMs =
      err instanceof RetryJobError
        ? err.delayMs
        : exponentialBackoffMs(job.attempts, def.backoffBaseMs, def.backoffMaxMs);
    await stopHeartbeat();
    const status = await fail(db, job.id, {
      ...owner,
      now: clock.now(),
      error: err,
      retryable,
      backoffMs,
    });
    if (status === null) log.warn('job.fail_lease_lost', { err });
    else
      log[status === 'queued' ? 'warn' : 'error']('job.failed', {
        err,
        nextStatus: status,
        retryInMs: status === 'queued' ? backoffMs : undefined,
      });
  } finally {
    finished = true;
    clearInterval(heartbeat);
    outerSignal?.removeEventListener('abort', onOuterAbort);
  }
  return 'processed';
}

export interface Runner {
  start(): void;
  /** 새 클레임 중단 후 실행 중 작업 대기 (graceMs 초과 시 job signal abort) */
  stop(graceMs?: number): Promise<void>;
  readonly running: boolean;
}

export function createRunner(deps: RunnerDeps): Runner {
  const idlePollMs = deps.idlePollMs ?? 1000;
  const stopController = new AbortController(); // 새 클레임 중단 + 대기 깨우기
  const forceController = new AbortController(); // 실행 중 작업 강제 abort
  const loops: Promise<void>[] = [];
  let running = false;

  const slotLoop = async (lane: LaneName, slot: number, queues: QueueName[]) => {
    const log = deps.logger.child({ lane, slot });
    while (!stopController.signal.aborted) {
      let result: ProcessResult = 'idle';
      try {
        result = await processNextJob(deps, queues, forceController.signal);
      } catch (err) {
        // DB 연결 오류 등. 잠시 쉬었다가 계속한다
        log.error('runner.loop_error', { err });
      }
      if (result === 'idle') await deps.sleep(idlePollMs, stopController.signal);
    }
  };

  return {
    get running() {
      return running;
    },
    start() {
      if (running) return;
      running = true;
      for (const lane of deps.lanes) {
        const queues = queuesForLane(lane.name, deps.handlers);
        if (queues.length === 0) continue;
        deps.logger.info('runner.lane_start', {
          lane: lane.name,
          concurrency: lane.concurrency,
          queues,
        });
        for (let i = 0; i < lane.concurrency; i++) loops.push(slotLoop(lane.name, i, queues));
      }
    },
    async stop(graceMs = 25_000) {
      if (!running) return;
      stopController.abort();
      const waitLoops = async (ms: number): Promise<boolean> => {
        let timer: NodeJS.Timeout | undefined;
        const timedOut = await Promise.race([
          Promise.allSettled(loops).then(() => false),
          new Promise<boolean>((resolve) => {
            timer = setTimeout(() => resolve(true), ms);
          }),
        ]);
        if (timer) clearTimeout(timer);
        return timedOut;
      };
      if (await waitLoops(graceMs)) {
        deps.logger.warn('runner.stop_grace_exceeded', { graceMs });
        forceController.abort();
        // abort 신호를 무시하는 핸들러가 있어도 종료가 막히지 않도록 짧게만 더 기다린다
        if (await waitLoops(5_000)) deps.logger.warn('runner.stop_forced');
      }
      running = false;
    },
  };
}

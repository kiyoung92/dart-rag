// P2-M3 M3-6 (P2-18, PD-30): 스케줄러 tick 의 Q&A 질문 정리 (sweepQaQuestions)
// - A) 활성 qa.answer 작업이 없는 generating → failed(lease_expired), 연결된 pending llm_call 도 failed(lease_expired) (한 트랜잭션)
// - B) 활성 qa.answer 작업이 없는 queued → failed(lease_expired). llm_call 없음, 다시 등록하지 않는다 (숨은 재시도 없음)
// - 활성(queued·running) 작업이 있으면 건드리지 않는다
// - DART halt 중에도 실행한다. 실패해도 경고만 남기고 tick 은 계속된다. 단계당 최대 100행
// - 대기 질문은 전체 1건 제약 때문에 100행 한도 검증은 DDL 을 되돌리는 트랜잭션 안에서만 한다
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { enqueue } from '@/core/jobs/queue';
import { qaAnswerDedupeKey } from '@/core/jobs/queues';
import { setDartHalt } from '@/core/opendart/guard';
import { QA_SWEEP_LIMIT, sweepQaQuestions } from '@/core/qa/sweep';
import { clearRegisteredSecrets } from '@/core/shared/logger';
import type { Db } from '@/db/client';
import { jobs } from '@/db/schema/ops';
import { tick } from '@/worker/scheduler';
import { createCapturedLogger } from '../../support/capture-logger';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { markMasterAndMarketFresh } from '../../support/ingestion';
import {
  REPORT_START,
  allCallsOf,
  createQaHarness,
  questionOf,
  questionsOf,
  seedQaReport,
  type SeededQaReport,
} from '../../support/qa';

const { db, close } = createTestDb({ max: 8 });
const clock = createFakeClock(REPORT_START);
let seeded: SeededQaReport;

class Rollback extends Error {}

beforeEach(async () => {
  clearRegisteredSecrets();
  clock.set(REPORT_START);
  await truncateAll(db);
  seeded = await seedQaReport(db, clock);
});
afterAll(async () => close());

const KST_DATE = '2026-03-03';

/** 질문 1건을 등록하고(질문 + 작업) 원하는 상태로 만든다 */
async function addQuestion(
  state: 'queued' | 'generating',
  job: 'queued' | 'running' | 'dead' | 'succeeded' | 'failed' | 'none',
  o: { callStatus?: 'pending' | 'succeeded' | 'failed' } = {},
) {
  const h = createQaHarness({ db, clock });
  const id = await h.ask(seeded.reportId, `정리 시험 질문 ${state} ${job}`);
  if (state === 'generating') {
    const [c] = await db
      .execute(
        sql`
      INSERT INTO llm_call (called_at, kst_date, purpose, rcept_no, provider, model, status)
      VALUES (${clock.now()}, ${KST_DATE}, 'qa_answer', ${seeded.rceptNo}, 'mock', 'mock', ${o.callStatus ?? 'pending'})
      RETURNING id
    `,
      )
      .then((r) => r.rows as Array<{ id: number | string }>);
    await db.execute(sql`
      UPDATE qa_question SET status = 'generating', started_at = ${clock.now()}, llm_call_id = ${Number(c!.id)}
      WHERE id = ${id}
    `);
  }
  if (job === 'none') {
    await db.delete(jobs).where(eq(jobs.queue, 'qa.answer'));
  } else if (job === 'running') {
    await db.execute(
      sql`UPDATE jobs SET status = 'running', locked_by = 'w', locked_until = ${new Date(clock.now().getTime() + 300_000)} WHERE dedupe_key = ${qaAnswerDedupeKey(id)}`,
    );
  } else if (job !== 'queued') {
    await db.execute(
      sql`UPDATE jobs SET status = ${job}, finished_at = ${clock.now()} WHERE dedupe_key = ${qaAnswerDedupeKey(id)}`,
    );
  }
  return id;
}
const jobRows = () => db.select().from(jobs).where(eq(jobs.queue, 'qa.answer')).orderBy(jobs.id);

async function runTick(o: { dbOverride?: Db } = {}) {
  await markMasterAndMarketFresh(db, clock.now());
  const captured = createCapturedLogger();
  await tick({ db: o.dbOverride ?? db, clock, logger: captured.logger });
  return captured;
}

describe('A) 작업 없이 남은 generating → failed(lease_expired)', () => {
  it.each(['dead', 'failed', 'succeeded', 'none'] as const)(
    '활성 작업이 없다(작업 %s) → 질문 failed/lease_expired + 완료 시각, pending llm_call 도 failed/lease_expired, 제공자 재요청 없음',
    async (job) => {
      const id = await addQuestion('generating', job);
      const before = (await questionOf(db, id))!;
      expect(before.status).toBe('generating');
      const jobsBefore = await jobRows();
      clock.advance(10 * 60_000);

      const res = await sweepQaQuestions(db, clock.now());
      expect(res).toEqual({ leaseExpired: 1, queuedExpired: 0 });
      const q = (await questionOf(db, id))!;
      expect(q).toMatchObject({ status: 'failed', errorClass: 'lease_expired' });
      expect(q.completedAt).toEqual(clock.now());
      expect(q.llmCallId).toBe(before.llmCallId); // 연결은 유지된다
      const calls = await allCallsOf(db);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({
        id: before.llmCallId,
        status: 'failed',
        errorClass: 'lease_expired',
      });
      // 새 작업·새 호출을 만들지 않는다
      expect(await jobRows()).toEqual(jobsBefore);
    },
  );

  it.each(['queued', 'running'] as const)('활성 작업(%s)이 있으면 건드리지 않는다', async (job) => {
    const id = await addQuestion('generating', job);
    const before = await questionOf(db, id);
    const callsBefore = await allCallsOf(db);
    expect(await sweepQaQuestions(db, clock.now())).toEqual({ leaseExpired: 0, queuedExpired: 0 });
    expect(await questionOf(db, id)).toEqual(before);
    expect(await allCallsOf(db)).toEqual(callsBefore);
  });

  it('연결된 llm_call 이 이미 끝났다면(succeeded) 질문만 정리하고 호출 행은 그대로다', async () => {
    const id = await addQuestion('generating', 'dead', { callStatus: 'succeeded' });
    expect(await sweepQaQuestions(db, clock.now())).toEqual({ leaseExpired: 1, queuedExpired: 0 });
    expect((await questionOf(db, id))!.status).toBe('failed');
    expect((await allCallsOf(db))[0]).toMatchObject({ status: 'succeeded', errorClass: null });
  });

  it('다른 질문의 활성 작업은 이 질문을 보호하지 않는다 (dedupe 키는 질문 ID 와 정확히 같아야 한다)', async () => {
    const id = await addQuestion('generating', 'dead');
    // 무관한 ID 의 활성 작업 (예: 'qa-answer:' + id + '0')
    await enqueue(
      db,
      'qa.answer',
      { questionId: 9999 },
      { now: clock.now(), priority: 20, maxAttempts: 1, dedupeKey: `${qaAnswerDedupeKey(id)}0` },
    );
    expect(await sweepQaQuestions(db, clock.now())).toEqual({ leaseExpired: 1, queuedExpired: 0 });
  });

  it('원자성: 호출 행 갱신이 실패하면 질문 갱신도 되돌아간다 (generating 유지, llm_call pending 유지)', async () => {
    const id = await addQuestion('generating', 'dead');
    const failing = new Proxy(db, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver) as unknown;
        if (prop !== 'transaction')
          return typeof value === 'function'
            ? (value as (...a: unknown[]) => unknown).bind(target)
            : value;
        return (cb: (tx: Db) => Promise<unknown>, ...rest: unknown[]) =>
          (value as (...a: unknown[]) => Promise<unknown>).call(
            target,
            (tx: Db) =>
              cb(
                new Proxy(tx, {
                  get(t, p, r) {
                    const v = Reflect.get(t, p, r) as unknown;
                    if (p !== 'execute')
                      return typeof v === 'function'
                        ? (v as (...a: unknown[]) => unknown).bind(t)
                        : v;
                    return (query: unknown) => {
                      const text = JSON.stringify(
                        (query as { queryChunks?: unknown }).queryChunks ?? '',
                      );
                      if (text.includes('UPDATE llm_call SET status')) {
                        return Promise.reject(new Error('호출 행 갱신 실패 시뮬레이션'));
                      }
                      return (v as (q: unknown) => unknown).call(t, query);
                    };
                  },
                }),
              ),
            ...rest,
          );
      },
    }) as Db;
    await expect(sweepQaQuestions(failing, clock.now())).rejects.toThrow('시뮬레이션');
    expect(await questionOf(db, id)).toMatchObject({
      status: 'generating',
      errorClass: null,
      completedAt: null,
    });
    expect((await allCallsOf(db))[0]!.status).toBe('pending');
    // 다음 정상 정리는 두 행을 함께 바꾼다
    expect(await sweepQaQuestions(db, clock.now())).toEqual({ leaseExpired: 1, queuedExpired: 0 });
    expect((await allCallsOf(db))[0]!.status).toBe('failed');
  });
});

describe('B) 작업 없이 남은 queued → failed(lease_expired)', () => {
  it.each(['dead', 'failed', 'none'] as const)(
    '활성 작업이 없다(작업 %s) → failed/lease_expired + 완료 시각, llm_call 없음, 작업을 다시 등록하지 않는다',
    async (job) => {
      const id = await addQuestion('queued', job);
      const jobsBefore = await jobRows();
      clock.advance(60_000);
      expect(await sweepQaQuestions(db, clock.now())).toEqual({
        leaseExpired: 0,
        queuedExpired: 1,
      });
      const q = (await questionOf(db, id))!;
      expect(q).toMatchObject({ status: 'failed', errorClass: 'lease_expired', llmCallId: null });
      expect(q.completedAt).toEqual(clock.now());
      expect(await allCallsOf(db)).toHaveLength(0);
      expect(await jobRows()).toEqual(jobsBefore);
    },
  );

  it.each(['queued', 'running'] as const)(
    '활성 작업(%s)이 있으면 건드리지 않는다 (아직 클레임 전/중)',
    async (job) => {
      const id = await addQuestion('queued', job);
      const before = await questionOf(db, id);
      expect(await sweepQaQuestions(db, clock.now())).toEqual({
        leaseExpired: 0,
        queuedExpired: 0,
      });
      expect(await questionOf(db, id)).toEqual(before);
    },
  );

  it('정리된 질문은 슬롯을 비워 새 질문을 받을 수 있다 (대기 1건 규칙)', async () => {
    await addQuestion('queued', 'dead');
    await sweepQaQuestions(db, clock.now());
    const h = createQaHarness({ db, clock });
    const next = await h.ask(seeded.reportId, '새 질문');
    expect((await questionOf(db, next))!.status).toBe('queued');
  });
});

describe('공통: 멱등·범위', () => {
  it('끝난 질문(ready·failed 등)과 정리 대상이 없는 경우는 아무것도 바꾸지 않는다 (멱등)', async () => {
    await addQuestion('queued', 'dead');
    expect(await sweepQaQuestions(db, clock.now())).toEqual({ leaseExpired: 0, queuedExpired: 1 });
    const after = await questionsOf(db);
    clock.advance(3_600_000);
    expect(await sweepQaQuestions(db, clock.now())).toEqual({ leaseExpired: 0, queuedExpired: 0 });
    expect(await questionsOf(db)).toEqual(after);
    // ready 상태 질문도 건드리지 않는다
    await db.execute(sql`
      INSERT INTO llm_call (called_at, kst_date, purpose, rcept_no, provider, model, status)
      VALUES (now(), ${KST_DATE}, 'qa_answer', ${seeded.rceptNo}, 'mock', 'mock', 'succeeded')
    `);
    const callId = Number(
      (
        (await db.execute(sql`SELECT max(id) AS id FROM llm_call`)).rows[0] as {
          id: number | string;
        }
      ).id,
    );
    await db.execute(sql`
      INSERT INTO qa_question (report_id, question, status, llm_call_id, created_at, completed_at)
      VALUES (${seeded.reportId}, 'ready 질문', 'ready', ${callId}, now(), now())
    `);
    const snapshot = await questionsOf(db);
    expect(await sweepQaQuestions(db, clock.now())).toEqual({ leaseExpired: 0, queuedExpired: 0 });
    expect(await questionsOf(db)).toEqual(snapshot);
  });

  it('두 정리를 동시에 돌려도 한 번만 처리된다 (조건부 UPDATE)', async () => {
    await addQuestion('generating', 'dead');
    const [a, b] = await Promise.all([
      sweepQaQuestions(db, clock.now()),
      sweepQaQuestions(db, clock.now()),
    ]);
    expect(a.leaseExpired + b.leaseExpired).toBe(1);
    expect((await allCallsOf(db))[0]!.status).toBe('failed');
  });

  it(`단계당 최대 ${QA_SWEEP_LIMIT}행: 한 번에 ${QA_SWEEP_LIMIT}건, 나머지는 다음 호출에서 (대기 1건 제약을 되돌리는 트랜잭션 안에서만 검증)`, async () => {
    expect(QA_SWEEP_LIMIT).toBe(100);
    try {
      await db.transaction(async (tx) => {
        const t = tx as unknown as Db;
        // 시험용으로만 대기 1건 제약을 푼다 (트랜잭션과 함께 되돌아간다)
        await t.execute(sql`DROP INDEX qa_question_pending_uq`);
        await t.execute(sql`
          INSERT INTO qa_question (report_id, question, status, created_at)
          SELECT ${seeded.reportId}, '대기 ' || g, 'queued', now() FROM generate_series(1, 150) g
        `);
        const r1 = await sweepQaQuestions(t, clock.now());
        expect(r1).toEqual({ leaseExpired: 0, queuedExpired: 100 });
        const r2 = await sweepQaQuestions(t, clock.now());
        expect(r2).toEqual({ leaseExpired: 0, queuedExpired: 50 });
        const left = await t.execute(
          sql`SELECT count(*)::int AS n FROM qa_question WHERE status = 'queued'`,
        );
        expect((left.rows[0] as { n: number }).n).toBe(0);

        // A 단계도 같은 한도: generating 150건 (호출 행 150건 연결)
        await t.execute(sql`DELETE FROM qa_question`);
        await t.execute(sql`
          INSERT INTO llm_call (called_at, kst_date, purpose, rcept_no, provider, model, status)
          SELECT now(), ${KST_DATE}, 'qa_answer', ${seeded.rceptNo}, 'mock', 'mock', 'pending' FROM generate_series(1, 150)
        `);
        await t.execute(sql`
          INSERT INTO qa_question (report_id, question, status, llm_call_id, created_at, started_at)
          SELECT ${seeded.reportId}, '생성 ' || c.id, 'generating', c.id, now(), now() FROM llm_call c
        `);
        const a1 = await sweepQaQuestions(t, clock.now());
        expect(a1).toEqual({ leaseExpired: 100, queuedExpired: 0 });
        const a2 = await sweepQaQuestions(t, clock.now());
        expect(a2).toEqual({ leaseExpired: 50, queuedExpired: 0 });
        const calls = await t.execute(
          sql`SELECT status, count(*)::int AS n FROM llm_call GROUP BY status`,
        );
        expect(calls.rows).toEqual([{ status: 'failed', n: 150 }]);
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
    // 제약이 그대로 복구되었다
    const idx = await db.execute(
      sql`SELECT 1 FROM pg_indexes WHERE indexname = 'qa_question_pending_uq'`,
    );
    expect(idx.rows).toHaveLength(1);
    expect(await questionsOf(db)).toHaveLength(0);
  });
});

describe('스케줄러 tick 통합', () => {
  it('tick 이 정리를 실행하고 경고 로그(건수)를 남긴다', async () => {
    const id = await addQuestion('generating', 'dead');
    const cap = await runTick();
    expect((await questionOf(db, id))!.errorClass).toBe('lease_expired');
    const log = cap.records.find((r) => r.msg === 'scheduler.qa_swept')!;
    expect(log).toMatchObject({ level: 'warn', leaseExpired: 1, queuedExpired: 0 });
    expect(JSON.stringify(cap.records)).not.toContain('정리 시험 질문');
  });

  it('queued 정리도 tick 에서 실행된다', async () => {
    const id = await addQuestion('queued', 'none');
    const cap = await runTick();
    expect((await questionOf(db, id))!.status).toBe('failed');
    expect(cap.records.find((r) => r.msg === 'scheduler.qa_swept')).toMatchObject({
      leaseExpired: 0,
      queuedExpired: 1,
    });
  });

  it('DART halt 중에도 실행한다 (외부 호출 없는 DB 정리)', async () => {
    await setDartHalt(db, {
      reason: 'rate_limited',
      until: new Date(clock.now().getTime() + 3_600_000),
      dartStatus: '020',
      dartMessage: 'x',
      keyFingerprint: null,
      now: clock.now(),
    });
    const id = await addQuestion('generating', 'dead');
    const cap = await runTick();
    expect((await questionOf(db, id))!.errorClass).toBe('lease_expired');
    expect(cap.records.some((r) => r.msg === 'scheduler.qa_swept')).toBe(true);
  });

  it('정리할 것이 없으면 조용하다 (로그 없음), 활성 작업이 있는 질문은 그대로다', async () => {
    const id = await addQuestion('queued', 'queued');
    const cap = await runTick();
    expect(cap.records.some((r) => r.msg === 'scheduler.qa_swept')).toBe(false);
    expect((await questionOf(db, id))!.status).toBe('queued');
  });

  it('정리가 실패해도 tick 은 계속된다: 경고만 남기고 예외를 던지지 않는다', async () => {
    await addQuestion('queued', 'none');
    const original = db.transaction.bind(db) as (...args: unknown[]) => Promise<unknown>;
    vi.spyOn(db, 'transaction').mockImplementation(((...args: unknown[]) => {
      if (String(args[0]).includes('lease_expired')) {
        return Promise.reject(new Error('relation "qa_question" does not exist'));
      }
      return original(...args);
    }) as unknown as typeof db.transaction);
    try {
      const cap = await runTick();
      const warn = cap.records.find((r) => r.msg === 'scheduler.qa_sweep_failed');
      expect(warn).toBeDefined();
      expect(warn!.level).toBe('warn');
    } finally {
      vi.restoreAllMocks();
    }
  });
});

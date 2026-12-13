// P2-M5 M5-9 (PD-54, ADR-079): 실제 DB 왕복에서 난 쿼리 실패(22P02)가 jobs.last_error 와 작업 로그에 값·쿼리를 남기지 않는다.
// 질문 텍스트가 매개변수로 묶인 쿼리가 실패하면 drizzle 의 DrizzleQueryError.message 에 "Failed query: <sql> params: <값>" 이,
// pg 오류 메시지에 입력값이 들어간다. 실제 오류 객체로 그 둘이 모두 가려지는지 확인한다.
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { getJob } from '@/core/jobs/queue';
import { enqueueJob } from '@/core/jobs/queues';
import { processNextJob } from '@/core/jobs/runner';
import { clearRegisteredSecrets, createLogger, type LogLevel } from '@/core/shared/logger';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';

const { db, close } = createTestDb();
const clock = createFakeClock('2026-03-02T00:00:00.000Z');
const SENTINEL = '질문-센티널-9f3a';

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
  clock.set('2026-03-02T00:00:00.000Z');
  logs = [];
  await truncateAll(db);
});
afterAll(async () => {
  clearRegisteredSecrets();
  await close();
});

const deps = (handlers: Parameters<typeof processNextJob>[0]['handlers']) => ({
  db,
  clock,
  logger,
  workerId: 'redaction-worker',
  handlers,
});

describe('DB 쿼리 실패의 last_error·로그 가리기', () => {
  it('전제: 실제 22P02 오류는 원본 메시지에 값과 쿼리를 담고 있다 (가리기가 의미 있는 상황)', async () => {
    let caught: unknown;
    try {
      await db.execute(sql`SELECT ${SENTINEL}::int AS x`);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Error);
    const err = caught as Error & { cause?: { code?: string; message?: string } };
    expect(err.name).toBe('Error');
    expect(err.constructor.name).toBe('DrizzleQueryError');
    expect(err.message).toContain('Failed query');
    expect(err.message).toContain(SENTINEL);
    expect(err.cause?.code).toBe('22P02');
    expect(err.cause?.message).toContain(SENTINEL);
  });

  it('핸들러의 쿼리가 22P02 로 실패하면 last_error 에는 이름·SQLSTATE·고정 문구만 있고, 매개변수·쿼리는 없다', async () => {
    const { id } = await enqueueJob(db, 'master.sync', {}, { now: clock.now(), maxAttempts: 1 });
    const result = await processNextJob(
      deps({
        'master.sync': async (ctx) => {
          await db.execute(sql`SELECT ${SENTINEL}::int AS x`);
          void ctx;
        },
      }),
      ['master.sync'],
    );
    expect(result).toBe('processed');
    const job = (await getJob(db, id!))!;
    expect(job.status).toBe('dead');
    expect(job.lastError).toBe('DrizzleQueryError[22P02]: 쿼리 실패(쿼리·매개변수 생략)');
    expect(job.lastError).not.toContain(SENTINEL);
    expect(job.lastError).not.toContain('SELECT');
    expect(job.lastError).not.toContain('Failed query');
  });

  it('작업 로그 어디에도 센티널·쿼리가 없고, 진단용 SQLSTATE 는 남는다', async () => {
    await enqueueJob(db, 'master.sync', {}, { now: clock.now(), maxAttempts: 1 });
    await processNextJob(
      deps({
        'master.sync': async () => {
          await db.execute(sql`SELECT ${SENTINEL}::int AS x`);
        },
      }),
      ['master.sync'],
    );
    const all = logs.map((l) => l.raw).join('\n');
    expect(all.length).toBeGreaterThan(0);
    expect(all).not.toContain(SENTINEL);
    expect(all).not.toContain('Failed query');
    expect(all).not.toContain('SELECT');
    expect(all).toContain('22P02');
  });

  it('유일성 위반(23505)은 제약 이름을 남기고 키 값은 남기지 않는다', async () => {
    const { id } = await enqueueJob(db, 'master.sync', {}, { now: clock.now(), maxAttempts: 1 });
    await processNextJob(
      deps({
        'master.sync': async () => {
          // 활성 작업의 dedupe 키는 유일하다: 같은 키를 두 번 넣으면 jobs 의 유일 제약이 걸린다
          const key = `dup-${SENTINEL}`;
          const ins = () =>
            db.execute(sql`
              INSERT INTO jobs (queue, payload, priority, run_after, max_attempts, dedupe_key, created_at, updated_at)
              VALUES ('poll.run', '{"kind":"manual"}'::jsonb, 0, now(), 1, ${key}, now(), now())`);
          await ins();
          await ins();
        },
      }),
      ['master.sync'],
    );
    const job = (await getJob(db, id!))!;
    expect(job.lastError).toMatch(
      /^DrizzleQueryError\[23505\]: 쿼리 실패\(쿼리·매개변수 생략\)( \(\w+\))?$/,
    );
    expect(job.lastError).not.toContain(SENTINEL);
    expect(job.lastError).not.toContain('Key (');
    expect(logs.map((l) => l.raw).join('\n')).not.toContain(SENTINEL);
  });

  it('회귀: DB 오류가 아닌 핸들러 오류는 예전 형식 그대로 저장된다', async () => {
    const { id } = await enqueueJob(db, 'master.sync', {}, { now: clock.now(), maxAttempts: 1 });
    await processNextJob(
      deps({
        'master.sync': async () => {
          throw new Error('일반 오류 메시지');
        },
      }),
      ['master.sync'],
    );
    expect((await getJob(db, id!))!.lastError).toBe('Error: 일반 오류 메시지');
  });
});

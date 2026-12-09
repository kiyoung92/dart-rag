// H5/H19e (ADR-034): assertRateLimit — db.execute 를 대체한 스텁으로 429 변환과 fail closed 를 검증한다.
// (실제 DB 동작은 tests/integration/rate-limit/bucket.test.ts, tests/integration/auth/admin-rate-limit.test.ts)
import { describe, expect, it, vi } from 'vitest';
import type { Db } from '@/db/client';
import { createFakeClock } from '../../support/clock';
import { createCapturedLogger } from '../../support/capture-logger';
import {
  ADMIN_MUTATION_WINDOW_MS,
  LLM_CONNECTION_TEST_WINDOW_MS,
  RATE_LIMITED_MESSAGE,
  assertRateLimit,
} from '@/server/rate-limit';
import { HttpError } from '@/server/http';

function setup(execute: (q: unknown) => Promise<unknown>) {
  const clock = createFakeClock('2026-03-02T00:00:00.000Z');
  const captured = createCapturedLogger();
  const db = { execute: vi.fn(execute) } as unknown as Db;
  return { deps: { db, clock, logger: captured.logger }, captured, execute: db.execute as never };
}
/** upsert RETURNING 행: 횟수와 window_end(ms) */
const row = (count: number, windowEndMs: number) => ({
  rows: [{ count, window_end_ms: windowEndMs }],
});
const T0 = Date.parse('2026-03-02T00:00:00.000Z');

describe('assertRateLimit', () => {
  it('허용(count <= limit)이면 아무것도 던지지 않고 로그도 남기지 않는다', async () => {
    const { deps, captured } = setup(async () => row(3, T0 + 60_000));
    await expect(
      assertRateLimit(deps, 'admin.mutation', 3, ADMIN_MUTATION_WINDOW_MS),
    ).resolves.toBeUndefined();
    expect(captured.records).toHaveLength(0);
  });

  it('거부(count > limit)이면 HttpError(429, rate_limited, 한국어 메시지, Retry-After)', async () => {
    const { deps, captured } = setup(async () => row(4, T0 + 41_200));
    const err = await assertRateLimit(deps, 'admin.mutation', 3, ADMIN_MUTATION_WINDOW_MS).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(HttpError);
    expect(err).toMatchObject({
      status: 429,
      code: 'rate_limited',
      message: RATE_LIMITED_MESSAGE,
      headers: { 'Retry-After': '42' }, // 41.2s 올림
    });
    expect(captured.records.find((r) => r.msg === 'http.rate_limited')).toMatchObject({
      level: 'warn',
      bucket: 'admin.mutation',
      retryAfterSec: 42,
    });
  });

  it('Retry-After 는 최소 1초', async () => {
    const { deps } = setup(async () => row(2, T0 + 1));
    const err = (await assertRateLimit(deps, 'admin.mutation', 1, 60_000).catch(
      (e: unknown) => e,
    )) as HttpError;
    expect(err.headers).toEqual({ 'Retry-After': '1' });
  });

  it('시계는 deps.clock 이고 창 길이는 인자로 전달된다 (DB now() 가 아님)', async () => {
    const { deps, execute } = setup(async () => row(1, T0 + LLM_CONNECTION_TEST_WINDOW_MS));
    deps.clock.set('2026-03-02T05:00:00.000Z');
    await assertRateLimit(deps, 'llm.connection_test:openai', 10, LLM_CONNECTION_TEST_WINDOW_MS);
    const query = JSON.stringify(
      (execute as unknown as { mock: { calls: unknown[][] } }).mock.calls[0]![0],
    );
    expect(query).toContain('2026-03-02T05:00:00.000Z');
    expect(query).toContain('2026-03-02T06:00:00.000Z'); // + 1시간
    expect(query).toContain('llm.connection_test:openai');
  });

  it('H19e: execute 가 거부하면 원래 오류가 그대로 전파된다 (HttpError 로 바뀌지 않음 → 라우트가 500)', async () => {
    const boom = new Error('connection terminated');
    const { deps, captured } = setup(async () => {
      throw boom;
    });
    const err = await assertRateLimit(deps, 'admin.mutation', 3, 60_000).catch((e: unknown) => e);
    expect(err).toBe(boom);
    expect(err).not.toBeInstanceOf(HttpError);
    expect(captured.records.some((r) => r.msg === 'http.rate_limited')).toBe(false);
  });

  it('H19e: 행이 반환되지 않으면 통과시키지 않고 오류를 던진다', async () => {
    const { deps } = setup(async () => ({ rows: [] }));
    await expect(assertRateLimit(deps, 'admin.mutation', 3, 60_000)).rejects.toThrow();
  });

  it('윈도우 상수: 관리자 60초, 연결 테스트 1시간', () => {
    expect(ADMIN_MUTATION_WINDOW_MS).toBe(60_000);
    expect(LLM_CONNECTION_TEST_WINDOW_MS).toBe(3_600_000);
    expect(RATE_LIMITED_MESSAGE).toBe('요청이 너무 많습니다. 잠시 후 다시 시도하세요.');
  });
});

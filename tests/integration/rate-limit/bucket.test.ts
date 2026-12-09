// H5/H6/H19a,b,d (ADR-034): DB 기반 고정 윈도우 요청 상한 — 실제 테스트 DB 와 가짜 시계로 검증한다.
// - 윈도우 안 허용/거부, Retry-After, 경계(window_end 정확히), 거부 횟수 상한(limit+1), 버킷 독립성
// - 동시성: 풀 10 연결에서 L+5 건을 동시에 소비해도 허용은 정확히 L 건
// - 정리: window_end <= now 인 행만 삭제
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { consumeRateLimit, purgeExpiredRateLimits } from '@/core/rate-limit/bucket';
import { rateLimitBucket } from '@/db/schema/ops';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';

const { db, close } = createTestDb({ max: 10 });
const clock = createFakeClock('2026-03-02T00:00:00.000Z');
const WINDOW = 60_000;

beforeEach(async () => {
  clock.set('2026-03-02T00:00:00.000Z');
  await truncateAll(db);
});
afterAll(async () => close());

const consume = (
  limit: number,
  bucket: 'admin.mutation' | 'llm.connection_test:anthropic' = 'admin.mutation',
) => consumeRateLimit(db, { bucket, limit, windowMs: WINDOW, now: clock.now() });
const rows = () => db.select().from(rateLimitBucket).orderBy(rateLimitBucket.bucket);

describe('consumeRateLimit: 윈도우 안', () => {
  it('limit 번까지 허용하고 다음부터 거부한다. 거부에는 Retry-After(초) 가 있다', async () => {
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await consume(3));
    expect(results.map((r) => r.allowed)).toEqual([true, true, true, false]);
    expect(results.map((r) => r.count)).toEqual([1, 2, 3, 4]);
    expect(results.slice(0, 3).every((r) => r.retryAfterSec === 0)).toBe(true);
    expect(results[3]!.retryAfterSec).toBe(60);
    expect(results[3]!.windowEnd.toISOString()).toBe('2026-03-02T00:01:00.000Z');
  });

  it('Retry-After 는 window_end 까지 남은 시간을 올림한 초이고 최소 1', async () => {
    await consume(1);
    clock.advance(25_300); // 남은 34.7s → 35
    const r = await consume(1);
    expect(r).toMatchObject({ allowed: false, retryAfterSec: 35 });
    clock.set('2026-03-02T00:00:59.999Z'); // 남은 1ms → 1
    expect((await consume(1)).retryAfterSec).toBe(1);
  });

  it('거부가 많아도 저장된 횟수는 limit+1 에서 멈추고 윈도우를 늘리지 않는다 (H19b)', async () => {
    for (let i = 0; i < 30; i++) await consume(5); // 3×limit 보다 많이
    const [row] = await rows();
    expect(row!.count).toBe(6);
    expect(row!.windowStart.toISOString()).toBe('2026-03-02T00:00:00.000Z');
    expect(row!.windowEnd.toISOString()).toBe('2026-03-02T00:01:00.000Z');
  });

  it('limit=1 이면 첫 요청만 허용한다', async () => {
    expect((await consume(1)).allowed).toBe(true);
    expect((await consume(1)).allowed).toBe(false);
  });
});

describe('consumeRateLimit: 윈도우 경계와 롤오버', () => {
  it('window_end 1ms 전까지는 거부, 정확히 window_end 에서 새 윈도우가 시작되어 허용한다', async () => {
    for (let i = 0; i < 3; i++) await consume(2);
    clock.set('2026-03-02T00:00:59.999Z');
    expect((await consume(2)).allowed).toBe(false);
    clock.set('2026-03-02T00:01:00.000Z');
    const r = await consume(2);
    expect(r).toMatchObject({ allowed: true, count: 1 });
    expect(r.windowEnd.toISOString()).toBe('2026-03-02T00:02:00.000Z');
    const [row] = await rows();
    expect(row).toMatchObject({ count: 1 });
    expect(row!.windowStart.toISOString()).toBe('2026-03-02T00:01:00.000Z');
  });

  it('롤오버 뒤에는 다시 limit 번까지 허용한다', async () => {
    for (let i = 0; i < 3; i++) await consume(2);
    clock.advance(WINDOW);
    expect((await consume(2)).allowed).toBe(true);
    expect((await consume(2)).allowed).toBe(true);
    expect((await consume(2)).allowed).toBe(false);
  });

  it('정리가 없어도(만료 행이 남아 있어도) 만료된 윈도우는 제자리에서 초기화된다', async () => {
    await consume(2);
    clock.advance(10 * WINDOW);
    expect(await rows()).toHaveLength(1); // 정리 안 함
    expect(await consume(2)).toMatchObject({ allowed: true, count: 1 });
    expect(await rows()).toHaveLength(1);
  });
});

describe('consumeRateLimit: 버킷 독립성과 입력 검증', () => {
  it('서로 다른 버킷은 횟수를 공유하지 않는다 (제공자별 버킷)', async () => {
    await consume(1, 'llm.connection_test:anthropic');
    expect((await consume(1, 'llm.connection_test:anthropic')).allowed).toBe(false);
    expect((await consume(1, 'admin.mutation')).allowed).toBe(true);
    const other = await consumeRateLimit(db, {
      bucket: 'llm.connection_test:openai',
      limit: 1,
      windowMs: 3_600_000,
      now: clock.now(),
    });
    expect(other.allowed).toBe(true);
    expect((await rows()).map((r) => r.bucket)).toEqual([
      'admin.mutation',
      'llm.connection_test:anthropic',
      'llm.connection_test:openai',
    ]);
  });

  it('limit < 1, 정수가 아닌 limit, windowMs <= 0 은 RangeError (DB 접근 없음)', async () => {
    await expect(consume(0)).rejects.toThrow(RangeError);
    await expect(consume(1.5)).rejects.toThrow(RangeError);
    await expect(
      consumeRateLimit(db, { bucket: 'admin.mutation', limit: 1, windowMs: 0, now: clock.now() }),
    ).rejects.toThrow(RangeError);
    expect(await rows()).toHaveLength(0);
  });
});

describe('H19a: 동시성', () => {
  it.each([3, 10, 25])(
    'limit=%i 일 때 L+5 건 동시 소비 → 허용은 정확히 L, 저장 횟수는 L+1',
    async (limit) => {
      const results = await Promise.all(Array.from({ length: limit + 5 }, () => consume(limit)));
      expect(results.filter((r) => r.allowed)).toHaveLength(limit);
      expect(results.filter((r) => !r.allowed)).toHaveLength(5);
      const stored = await rows();
      expect(stored).toHaveLength(1);
      expect(stored[0]!.count).toBe(limit + 1);
      // 반환된 횟수들은 1..limit+1 로 빠짐없이 증가한다 (증가분 유실 없음)
      const counts = results.map((r) => r.count).sort((a, b) => a - b);
      expect(counts.slice(0, limit)).toEqual(Array.from({ length: limit }, (_, i) => i + 1));
    },
  );

  it('행이 아직 없는 첫 소비가 동시에 몰려도 PK 에서 직렬화되어 정확히 1행·정확한 허용 수', async () => {
    for (let round = 0; round < 5; round++) {
      await truncateAll(db);
      const results = await Promise.all(Array.from({ length: 12 }, () => consume(4)));
      expect(results.filter((r) => r.allowed)).toHaveLength(4);
      expect(await rows()).toHaveLength(1);
    }
  });
});

describe('purgeExpiredRateLimits (H19d)', () => {
  async function seed(bucket: string, endOffsetMs: number) {
    const end = new Date(clock.now().getTime() + endOffsetMs);
    await db.execute(sql`
      INSERT INTO rate_limit_bucket (bucket, window_start, window_end, count)
      VALUES (${bucket}, ${new Date(end.getTime() - WINDOW).toISOString()}::timestamptz,
              ${end.toISOString()}::timestamptz, 1)`);
  }

  it('window_end <= now 인 행만 삭제하고 정확히 now 인 경계도 삭제한다. 삭제 수를 돌려준다', async () => {
    await seed('llm.connection_test:anthropic', -1_000); // 만료
    await seed('llm.connection_test:openai', 0); // 경계: window_end == now → 삭제
    await seed('admin.mutation', 1); // 1ms 남음 → 유지
    const deleted = await purgeExpiredRateLimits(db, clock.now());
    expect(deleted).toBe(2);
    expect((await rows()).map((r) => r.bucket)).toEqual(['admin.mutation']);
  });

  it('삭제할 행이 없으면 0 이고 아무것도 지우지 않는다', async () => {
    await seed('admin.mutation', 30_000);
    expect(await purgeExpiredRateLimits(db, clock.now())).toBe(0);
    expect(await rows()).toHaveLength(1);
  });

  it('정리 후 다음 소비는 새 행을 만들어 1부터 센다', async () => {
    await consume(2);
    clock.advance(WINDOW);
    expect(await purgeExpiredRateLimits(db, clock.now())).toBe(1);
    expect(await consume(2)).toMatchObject({ allowed: true, count: 1 });
  });
});

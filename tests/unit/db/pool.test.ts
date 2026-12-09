// createPool 의 유휴 커넥션 오류 처리 (연결하지 않으므로 DB 불필요)
import { afterEach, describe, expect, it, vi } from 'vitest';
import type pg from 'pg';
import { createPool } from '@/db/client';

const URL = 'postgres://dart:pw@localhost:1/none';
const pools: pg.Pool[] = [];
const make = (options?: Parameters<typeof createPool>[1]) => {
  const pool = createPool(URL, options);
  pools.push(pool);
  return pool;
};

afterEach(async () => {
  await Promise.all(pools.splice(0).map((p) => p.end()));
});

describe('createPool onError', () => {
  it('풀 error 이벤트가 onError 로 전달된다', () => {
    const onError = vi.fn();
    const pool = make({ onError });
    const err = new Error('idle client error');
    pool.emit('error', err);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(err);
  });

  it('onError 가 없어도 error 이벤트로 프로세스가 죽지 않는다 (리스너가 항상 등록됨)', () => {
    const pool = make();
    expect(pool.listenerCount('error')).toBeGreaterThanOrEqual(1);
    expect(() => pool.emit('error', new Error('boom'))).not.toThrow();
  });

  it('onError 가 예외를 던져도 삼킨다', () => {
    const pool = make({
      onError: () => {
        throw new Error('handler failed');
      },
    });
    expect(() => pool.emit('error', new Error('boom'))).not.toThrow();
  });

  it('여러 번 발생해도 매번 onError 를 호출한다', () => {
    const onError = vi.fn();
    const pool = make({ onError });
    pool.emit('error', new Error('1'));
    pool.emit('error', new Error('2'));
    expect(onError).toHaveBeenCalledTimes(2);
  });
});

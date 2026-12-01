// 재시도 유틸 (AC17): 지수 백오프 + 지터, sleep 주입, 최대 횟수
import { describe, expect, it, vi } from 'vitest';
import { retryDelayMs, withRetry } from '@/core/opendart/retry';
import { rateLimitHaltUntil } from '@/core/opendart/guard';

describe('retryDelayMs', () => {
  it('지터 0 이면 base·2^(n-1)', () => {
    expect([1, 2, 3, 4].map((n) => retryDelayMs(n, 1000, 60_000, () => 0))).toEqual([
      1000, 2000, 4000, 8000,
    ]);
  });

  it('지터는 최대 +20% 이며 항상 증가한다 (지터 최댓값에서도 다음 단계보다 작다)', () => {
    const max = () => 0.999999;
    const delays = [1, 2, 3, 4, 5].map((n) => retryDelayMs(n, 1000, 1_000_000, max));
    for (let i = 1; i < delays.length; i++) expect(delays[i]!).toBeGreaterThan(delays[i - 1]!);
    expect(delays[0]!).toBeLessThanOrEqual(1200);
  });

  it('상한을 넘지 않는다', () => {
    expect(retryDelayMs(20, 1000, 60_000, () => 0.5)).toBe(60_000);
  });

  it('난수가 범위를 벗어나도 안전하다', () => {
    expect(retryDelayMs(1, 1000, 60_000, () => -5)).toBe(1000);
    expect(retryDelayMs(1, 1000, 60_000, () => 7)).toBeLessThanOrEqual(1200);
  });
});

describe('withRetry', () => {
  const retryable = (e: unknown) => e instanceof Error && e.message === 'retry';

  it('성공하면 한 번만 실행한다', async () => {
    const fn = vi.fn(async () => 'ok');
    const sleep = vi.fn(async () => {});
    await expect(withRetry(fn, retryable, { maxRetries: 3, baseMs: 10, sleep })).resolves.toBe(
      'ok',
    );
    expect(fn).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('최대 maxRetries 회 재시도(총 1+maxRetries 회)하고 지연이 증가한다', async () => {
    const fn = vi.fn(async () => {
      throw new Error('retry');
    });
    const delays: number[] = [];
    await expect(
      withRetry(fn, retryable, {
        maxRetries: 3,
        baseMs: 1000,
        random: () => 0,
        sleep: async (ms) => {
          delays.push(ms);
        },
      }),
    ).rejects.toThrow('retry');
    expect(fn).toHaveBeenCalledTimes(4);
    expect(delays).toEqual([1000, 2000, 4000]);
  });

  it('재시도 불가 오류는 즉시 던진다', async () => {
    const fn = vi.fn(async () => {
      throw new Error('fatal');
    });
    const sleep = vi.fn(async () => {});
    await expect(withRetry(fn, retryable, { maxRetries: 3, baseMs: 10, sleep })).rejects.toThrow(
      'fatal',
    );
    expect(fn).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('maxRetries=0 이면 재시도하지 않는다', async () => {
    const fn = vi.fn(async () => {
      throw new Error('retry');
    });
    await expect(
      withRetry(fn, retryable, { maxRetries: 0, baseMs: 10, sleep: async () => {} }),
    ).rejects.toThrow('retry');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('중간에 성공하면 거기서 멈춘다', async () => {
    let n = 0;
    const fn = async (attempt: number) => {
      n = attempt;
      if (attempt < 3) throw new Error('retry');
      return attempt;
    };
    await expect(
      withRetry(fn, retryable, { maxRetries: 5, baseMs: 1, sleep: async () => {} }),
    ).resolves.toBe(3);
    expect(n).toBe(3);
  });

  it('signal 이 abort 되면 재시도하지 않는다', async () => {
    const ac = new AbortController();
    const fn = vi.fn(async () => {
      ac.abort();
      throw new Error('retry');
    });
    await expect(
      withRetry(fn, retryable, {
        maxRetries: 3,
        baseMs: 1,
        sleep: async () => {},
        signal: ac.signal,
      }),
    ).rejects.toThrow('retry');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('onRetry 콜백에 시도 번호와 지연이 전달된다', async () => {
    const infos: Array<{ attempt: number; delayMs: number }> = [];
    await expect(
      withRetry(
        async () => {
          throw new Error('retry');
        },
        retryable,
        {
          maxRetries: 2,
          baseMs: 100,
          random: () => 0,
          sleep: async () => {},
          onRetry: ({ attempt, delayMs }) => infos.push({ attempt, delayMs }),
        },
      ),
    ).rejects.toThrow();
    expect(infos).toEqual([
      { attempt: 1, delayMs: 100 },
      { attempt: 2, delayMs: 200 },
    ]);
  });
});

describe('rateLimitHaltUntil (AC14 core)', () => {
  it('초기화 시각이 오늘 이미 지났으면 다음 날 초기화 시각 + 5분', () => {
    // 2026-03-02 09:00 KST, 리셋 00시 → 2026-03-03 00:05 KST = 2026-03-02T15:05Z
    expect(rateLimitHaltUntil(new Date('2026-03-02T00:00:00Z'), 0).toISOString()).toBe(
      '2026-03-02T15:05:00.000Z',
    );
  });

  it('초기화 시각이 오늘 아직 남아 있으면 당일 초기화 시각 + 5분', () => {
    // 2026-03-02 09:00 KST, 리셋 18시 → 18:05 KST = 09:05Z
    expect(rateLimitHaltUntil(new Date('2026-03-02T00:00:00Z'), 18).toISOString()).toBe(
      '2026-03-02T09:05:00.000Z',
    );
  });

  it('여유 5분 안(00:02 KST)이면 같은 날 00:05 KST', () => {
    // 2026-03-02 00:02 KST = 2026-03-01T15:02Z → 00:05 KST = 15:05Z
    expect(rateLimitHaltUntil(new Date('2026-03-01T15:02:00Z'), 0).toISOString()).toBe(
      '2026-03-01T15:05:00.000Z',
    );
  });

  it('정확히 경계 시각이면 다음 날로 넘어간다', () => {
    expect(rateLimitHaltUntil(new Date('2026-03-01T15:05:00Z'), 0).toISOString()).toBe(
      '2026-03-02T15:05:00.000Z',
    );
  });
});

// 재시도 유틸: 지수 백오프 + 지터, sleep 주입 (AC17).
// 재시도 대상: 네트워크 오류, 타임아웃, HTTP 5xx, OpenDART 900. 최대 maxRetries 회 (총 시도 = 1 + maxRetries).

import type { Sleep } from '../shared/sleep';

export interface RetryOptions {
  /** 최대 재시도 횟수 (0 이면 재시도 없음) */
  maxRetries: number;
  /** 첫 재시도 지연 기준값 */
  baseMs: number;
  /** 지연 상한 (기본 60초) */
  maxDelayMs?: number;
  sleep: Sleep;
  /** 0 이상 1 미만 난수 (테스트에서 고정) */
  random?: () => number;
  signal?: AbortSignal;
  /** 재시도 직전 콜백 (로그용) */
  onRetry?: (info: { attempt: number; delayMs: number; error: unknown }) => void;
}

/**
 * n 번째 재시도(1부터) 지연: base·2^(n-1) 에 최대 +20% 지터. 상한 maxMs.
 * 지터가 다음 단계의 증가분보다 작으므로 지연은 항상 증가한다 (상한 도달 전까지).
 */
export function retryDelayMs(
  retry: number,
  baseMs: number,
  maxMs: number,
  random: () => number = Math.random,
): number {
  const exp = baseMs * 2 ** Math.max(0, retry - 1);
  const jitter = exp * 0.2 * Math.min(Math.max(random(), 0), 0.999_999);
  return Math.min(maxMs, Math.round(exp + jitter));
}

/**
 * fn 을 실행하고 isRetryable(err) 가 참이면 지연 후 다시 실행한다.
 * fn 은 시도 번호(1부터)를 받는다. signal 이 abort 되면 더 이상 재시도하지 않는다.
 */
export async function withRetry<T>(
  fn: (attempt: number) => Promise<T>,
  isRetryable: (err: unknown) => boolean,
  options: RetryOptions,
): Promise<T> {
  const maxDelayMs = options.maxDelayMs ?? 60_000;
  const maxRetries = Math.max(0, Math.floor(options.maxRetries));
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      const retriesUsed = attempt - 1;
      if (retriesUsed >= maxRetries || options.signal?.aborted || !isRetryable(err)) throw err;
      const delayMs = retryDelayMs(attempt, options.baseMs, maxDelayMs, options.random);
      options.onRetry?.({ attempt, delayMs, error: err });
      await options.sleep(delayMs, options.signal);
      if (options.signal?.aborted) throw err;
    }
  }
}

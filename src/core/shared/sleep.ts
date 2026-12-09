// 주입형 sleep. 테스트에서는 즉시 반환하는 가짜 구현으로 교체한다.

export type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>;

/**
 * 실제 타이머 기반 sleep.
 * signal 이 abort 되면 즉시 resolve 한다(종료 처리 시 대기 루프를 빠르게 깨우기 위함).
 */
export const realSleep: Sleep = (ms, signal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted || ms <= 0) {
      resolve();
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });

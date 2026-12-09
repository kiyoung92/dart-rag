// 테스트용 가짜 시계와 즉시 반환 sleep.
import type { Clock } from '@/core/shared/clock';
import type { Sleep } from '@/core/shared/sleep';

export interface FakeClock extends Clock {
  /** 시각을 ms 만큼 앞으로 이동 */
  advance(ms: number): Date;
  /** 시각을 지정한 값으로 설정 */
  set(at: Date | string): Date;
}

/** 고정된 시작 시각(기본: 2026-03-02T00:00:00Z)에서 수동으로만 흐르는 시계 */
export function createFakeClock(start: Date | string = '2026-03-02T00:00:00.000Z'): FakeClock {
  let current = new Date(start);
  return {
    now: () => new Date(current.getTime()),
    advance(ms) {
      current = new Date(current.getTime() + ms);
      return new Date(current.getTime());
    },
    set(at) {
      current = new Date(at);
      return new Date(current.getTime());
    },
  };
}

export interface FakeSleep {
  sleep: Sleep;
  /** 요청된 대기 시간 기록 */
  calls: number[];
}

/** 실제로 기다리지 않고 요청만 기록하는 sleep (선택적으로 가짜 시계를 함께 전진) */
export function createFakeSleep(clock?: FakeClock): FakeSleep {
  const calls: number[] = [];
  return {
    calls,
    sleep: async (ms) => {
      calls.push(ms);
      clock?.advance(ms);
    },
  };
}

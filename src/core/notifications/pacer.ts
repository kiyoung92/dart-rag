// Slack 전송 간격 조절기 (프로세스당 1개, side 레인의 모든 슬롯이 공유).
// Slack incoming webhook 은 웹훅당 초당 약 1건까지 허용하므로, 알림이 한꺼번에 생겨도(M4 D2: 묶지 않고 개별 전송)
// 전송 시작 간격을 minIntervalMs 이상으로 벌린다. 호출 순서대로 전송 슬롯을 동기적으로 예약하므로
// 동시에 기다리는 호출자들도 서로 minIntervalMs 이상 떨어진다. 429 는 별도로 Retry-After 를 따른다.

import type { Clock } from '../shared/clock';
import type { Sleep } from '../shared/sleep';

/** Slack 전송 최소 간격 기본값 (초당 1건 제한보다 약간 여유) */
export const DEFAULT_SLACK_MIN_INTERVAL_MS = 1100;

export interface SlackPacer {
  /** 다음 전송 슬롯까지 기다린다. signal 이 abort 되면 SlackPacerAbortedError */
  wait(signal?: AbortSignal): Promise<void>;
}

export class SlackPacerAbortedError extends Error {
  constructor() {
    super('Slack 전송 대기 중 작업이 중단되었습니다.');
    this.name = 'SlackPacerAbortedError';
  }
}

export interface SlackPacerOptions {
  minIntervalMs?: number;
  clock: Clock;
  sleep: Sleep;
}

export function createSlackPacer(options: SlackPacerOptions): SlackPacer {
  const interval = options.minIntervalMs ?? DEFAULT_SLACK_MIN_INTERVAL_MS;
  // 마지막으로 예약한 전송 시각 (epoch ms). 아직 없으면 -Infinity
  let lastSlot = Number.NEGATIVE_INFINITY;
  return {
    async wait(signal) {
      if (signal?.aborted) throw new SlackPacerAbortedError();
      const now = options.clock.now().getTime();
      // 동기적으로 슬롯을 예약한다 (await 전에 갱신하므로 동시 호출자끼리 겹치지 않는다)
      const slot = Math.max(now, lastSlot + interval);
      lastSlot = slot;
      const delay = slot - now;
      if (delay > 0) await options.sleep(delay, signal);
      if (signal?.aborted) throw new SlackPacerAbortedError();
    },
  };
}

/** 간격 조절 없음 (Slack 비활성 기본 의존성·테스트용) */
export const noopSlackPacer: SlackPacer = {
  async wait(signal) {
    if (signal?.aborted) throw new SlackPacerAbortedError();
  },
};

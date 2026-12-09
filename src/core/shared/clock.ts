// 시간 의존 로직을 결정적으로 테스트하기 위한 주입형 시계.
// 도메인 코드는 Date.now()/new Date() 대신 항상 Clock 을 주입받아 사용한다.

export interface Clock {
  /** 현재 시각 (UTC 기준 Date) */
  now(): Date;
}

/** 실제 시스템 시계 */
export const systemClock: Clock = {
  now: () => new Date(),
};

// P2-M2 F1: failureOrdinal — 양보(yield)로 늘어난 attempts·max_attempts 를 빼고 "이번 실행을 포함한 실패 시도 수"를 구한다
import { describe, expect, it } from 'vitest';
import { exponentialBackoffMs, failureOrdinal } from '@/core/jobs/queue';

const MIN = 60_000;

describe('failureOrdinal', () => {
  it('양보가 없으면 attempts 그대로다', () => {
    expect(failureOrdinal({ attempts: 1, maxAttempts: 3 }, 3)).toBe(1);
    expect(failureOrdinal({ attempts: 2, maxAttempts: 3 }, 3)).toBe(2);
    expect(failureOrdinal({ attempts: 3, maxAttempts: 3 }, 3)).toBe(3);
  });

  it('양보 n 번은 attempts 와 max_attempts 를 함께 n 씩 올리므로 실패 순번에 영향이 없다', () => {
    for (const yields of [1, 4, 9, 50]) {
      expect(
        failureOrdinal({ attempts: yields + 1, maxAttempts: 3 + yields }, 3),
        `${yields}`,
      ).toBe(1);
      expect(
        failureOrdinal({ attempts: yields + 2, maxAttempts: 3 + yields }, 3),
        `${yields}`,
      ).toBe(2);
      expect(
        failureOrdinal({ attempts: yields + 3, maxAttempts: 3 + yields }, 3),
        `${yields}`,
      ).toBe(3);
    }
  });

  it('1 미만으로 내려가지 않는다 (클램프)', () => {
    // 양보 직후 재클레임 전(attempts 가 아직 기준보다 작은 값) 이나 비정상 입력
    expect(failureOrdinal({ attempts: 0, maxAttempts: 3 }, 3)).toBe(1);
    expect(failureOrdinal({ attempts: 1, maxAttempts: 8 }, 3)).toBe(1);
    expect(failureOrdinal({ attempts: 2, maxAttempts: 10 }, 3)).toBe(1);
    expect(failureOrdinal({ attempts: -5, maxAttempts: 3 }, 3)).toBe(1);
  });

  it('기준 max_attempts 가 다르면 그 기준으로 센다 (큐마다 등록 때 값이 다르다)', () => {
    expect(failureOrdinal({ attempts: 6, maxAttempts: 8 }, 5)).toBe(3);
    expect(failureOrdinal({ attempts: 5, maxAttempts: 5 }, 5)).toBe(5);
  });

  it('exponentialBackoffMs 와 이으면 report.index 의 1분 → 2분 → 4분(상한 10분) 이 양보 횟수와 무관하다', () => {
    for (const yields of [0, 3, 19]) {
      const d = (n: number) =>
        exponentialBackoffMs(
          failureOrdinal({ attempts: yields + n, maxAttempts: 3 + yields }, 3),
          MIN,
          10 * MIN,
        );
      expect([d(1), d(2), d(3)], `${yields}`).toEqual([1 * MIN, 2 * MIN, 4 * MIN]);
    }
  });
});

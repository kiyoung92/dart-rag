// formatBytes (M6 Q6): 1024 단위, B 는 정수·그 외 소수 첫째 자리(ko-KR), 잘못된 값은 0 B, 반올림 올림 처리
import { describe, expect, it } from 'vitest';
import { formatBytes } from '@/lib/format-bytes';

describe('formatBytes', () => {
  it('B 단위는 정수', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1)).toBe('1 B');
    expect(formatBytes(1023)).toBe('1,023 B');
  });

  it('KB / MB / GB / TB 는 1024 단위, 소수 첫째 자리까지(끝자리 0 은 생략)', () => {
    expect(formatBytes(1024)).toBe('1 KB');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(1024 * 1024)).toBe('1 MB');
    expect(formatBytes(2.25 * 1024 * 1024)).toBe('2.3 MB'); // 반올림(2.25 → 2.3)
    expect(formatBytes(1024 ** 3)).toBe('1 GB');
    expect(formatBytes(5 * 1024 ** 3)).toBe('5 GB');
    expect(formatBytes(1024 ** 4)).toBe('1 TB');
  });

  it('반올림 결과가 1024 가 되면 다음 단위로 올린다', () => {
    expect(formatBytes(1024 * 1024 - 1)).toBe('1 MB');
    expect(formatBytes(1024 ** 3 - 1)).toBe('1 GB');
  });

  it('음수·NaN·Infinity 는 0 B', () => {
    expect(formatBytes(-5)).toBe('0 B');
    expect(formatBytes(Number.NaN)).toBe('0 B');
    expect(formatBytes(Number.POSITIVE_INFINITY)).toBe('0 B');
  });

  it('TB 를 넘는 값도 TB 단위로 표시한다 (단위 배열을 벗어나지 않음)', () => {
    expect(formatBytes(2048 * 1024 ** 4)).toBe('2,048 TB');
  });
});

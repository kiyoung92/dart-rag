// ownership_run 저장 값 스키마(src/lib/ownership.ts): 이전 형식(pendingManual 없음)과 새 형식(보류된 수동 요청 기록)을 모두 읽고,
// 잘못된 값은 null 로 거른다. 키 집합은 strict 이다.
import { describe, expect, it } from 'vitest';
import { parseOwnershipRunValue } from '@/lib/ownership';

const BASE = {
  at: '2026-12-15T03:00:00.000Z',
  corpCode: '00000007',
  outcome: 'deferred',
  stopReason: 'soft_cap',
  deferredSince: '2026-12-15T02:00:00.000Z',
};

describe('parseOwnershipRunValue', () => {
  it('pendingManual 이 없는 이전 형식도 읽고 키를 만들어 넣지 않는다', () => {
    const v = parseOwnershipRunValue(BASE);
    expect(v).toEqual(BASE);
    expect(v && 'pendingManual' in v).toBe(false);
  });

  it('pendingManual: 회사 코드 → ISO 시각 기록을 읽는다', () => {
    const pending = {
      '00000007': '2026-12-15T01:00:00.000Z',
      '00000009': '2026-12-15T02:00:00.000Z',
    };
    expect(parseOwnershipRunValue({ ...BASE, pendingManual: pending })?.pendingManual).toEqual(
      pending,
    );
  });

  it('빈 pendingManual 객체도 허용한다', () => {
    expect(parseOwnershipRunValue({ ...BASE, pendingManual: {} })).not.toBeNull();
  });

  it.each([
    ['회사 코드가 8자리 숫자가 아님', { pendingManual: { abc: '2026-12-15T01:00:00.000Z' } }],
    ['시각이 ISO 형식이 아님', { pendingManual: { '00000007': 'yesterday' } }],
    ['값이 문자열이 아님', { pendingManual: { '00000007': 123 } }],
    ['pendingManual 이 객체가 아님', { pendingManual: ['00000007'] }],
    ['모르는 키', { extra: 1 }],
  ])('잘못된 값(%s)은 null 이다', (_label, patch) => {
    expect(parseOwnershipRunValue({ ...BASE, ...patch })).toBeNull();
  });

  it('필수 필드가 빠지거나 값이 틀리면 null 이다', () => {
    expect(parseOwnershipRunValue({ ...BASE, outcome: 'weird' })).toBeNull();
    expect(parseOwnershipRunValue({ ...BASE, stopReason: 'nope' })).toBeNull();
    expect(parseOwnershipRunValue(null)).toBeNull();
    expect(parseOwnershipRunValue('x')).toBeNull();
  });
});

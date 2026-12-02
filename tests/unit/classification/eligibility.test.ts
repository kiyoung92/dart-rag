// AC4, AC10, AC11 (단위): 알림 대상 판단 isAlertEligible
// 알림 = 알림 카테고리 AND (카테고리 ≠ 5% 대량보유 OR 해당 관심 회사의 대량보유 알림 설정 켜짐) AND 활성 관심 회사 AND 백필 아님
import { describe, expect, it } from 'vitest';
import { isAlertEligible } from '@/core/classify/classify';
import { CATEGORY_DEFS } from '@/lib/categories';

const ON = { largeHoldingAlert: true };
const OFF = { largeHoldingAlert: false };

describe('isAlertEligible', () => {
  const alertKeys = CATEGORY_DEFS.filter((d) => d.isAlert && d.key !== 'large_holding').map(
    (d) => d.key,
  );
  const nonAlertKeys = CATEGORY_DEFS.filter((d) => !d.isAlert).map((d) => d.key);

  it.each(alertKeys)('%s: 대량보유 알림 설정과 무관하게 모든 관심 회사에서 알림', (category) => {
    expect(isAlertEligible({ category, member: ON, isBackfill: false })).toBe(true);
    expect(isAlertEligible({ category, member: OFF, isBackfill: false })).toBe(true);
  });

  it.each(nonAlertKeys)('%s: 알림 대상이 아니다 (기타 포함)', (category) => {
    expect(isAlertEligible({ category, member: ON, isBackfill: false })).toBe(false);
    expect(isAlertEligible({ category, member: OFF, isBackfill: false })).toBe(false);
  });

  it('AC11: 5% 대량보유는 해당 관심 회사의 대량보유 알림이 켜져 있을 때만 알림', () => {
    expect(isAlertEligible({ category: 'large_holding', member: ON, isBackfill: false })).toBe(
      true,
    );
    expect(isAlertEligible({ category: 'large_holding', member: OFF, isBackfill: false })).toBe(
      false,
    );
  });

  it('AC4: 백필은 어떤 카테고리·설정이어도 알림이 없다', () => {
    for (const d of CATEGORY_DEFS) {
      for (const member of [ON, OFF]) {
        expect(isAlertEligible({ category: d.key, member, isBackfill: true })).toBe(false);
      }
    }
  });

  it('활성 관심 회사가 아니면(이전 관심 회사·미등록) 알림이 없다', () => {
    for (const d of CATEGORY_DEFS) {
      expect(isAlertEligible({ category: d.key, member: null, isBackfill: false })).toBe(false);
    }
  });

  it('알 수 없는 카테고리 값은 알림이 없다', () => {
    expect(isAlertEligible({ category: 'legacy_unknown', member: ON, isBackfill: false })).toBe(
      false,
    );
  });

  it('입력 객체에 role 같은 추가 속성이 있어도 판단에 영향을 주지 않는다', () => {
    const withExtra = { largeHoldingAlert: false, role: 'our' } as unknown as typeof OFF;
    expect(
      isAlertEligible({ category: 'large_holding', member: withExtra, isBackfill: false }),
    ).toBe(false);
  });
});

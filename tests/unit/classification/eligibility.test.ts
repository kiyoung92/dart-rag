// AC4, AC10, AC11 (단위): 알림 대상 판단 isAlertEligible
// 알림 = 알림 카테고리 AND (카테고리 ≠ 5% 대량보유 OR 역할 = our) AND 활성 구성원 AND 백필 아님
import { describe, expect, it } from 'vitest';
import { isAlertEligible } from '@/core/classify/classify';
import { CATEGORY_DEFS } from '@/lib/categories';

describe('isAlertEligible', () => {
  const alertKeys = CATEGORY_DEFS.filter((d) => d.isAlert && d.key !== 'large_holding').map(
    (d) => d.key,
  );
  const nonAlertKeys = CATEGORY_DEFS.filter((d) => !d.isAlert).map((d) => d.key);

  it.each(alertKeys)('%s: 우리 회사·경쟁사 모두 알림', (category) => {
    expect(isAlertEligible({ category, activeRole: 'our', isBackfill: false })).toBe(true);
    expect(isAlertEligible({ category, activeRole: 'peer', isBackfill: false })).toBe(true);
  });

  it.each(nonAlertKeys)('%s: 알림 대상이 아니다 (기타 포함)', (category) => {
    expect(isAlertEligible({ category, activeRole: 'our', isBackfill: false })).toBe(false);
    expect(isAlertEligible({ category, activeRole: 'peer', isBackfill: false })).toBe(false);
  });

  it('AC11: 5% 대량보유는 우리 회사일 때만 알림', () => {
    expect(
      isAlertEligible({ category: 'large_holding', activeRole: 'our', isBackfill: false }),
    ).toBe(true);
    expect(
      isAlertEligible({ category: 'large_holding', activeRole: 'peer', isBackfill: false }),
    ).toBe(false);
  });

  it('AC4: 백필은 어떤 카테고리·역할이어도 알림이 없다', () => {
    for (const d of CATEGORY_DEFS) {
      for (const activeRole of ['our', 'peer'] as const) {
        expect(isAlertEligible({ category: d.key, activeRole, isBackfill: true })).toBe(false);
      }
    }
  });

  it('활성 구성원이 아니면(이전 구성원·미등록) 알림이 없다', () => {
    for (const d of CATEGORY_DEFS) {
      expect(isAlertEligible({ category: d.key, activeRole: null, isBackfill: false })).toBe(false);
    }
  });

  it('알 수 없는 카테고리 값은 알림이 없다', () => {
    expect(
      isAlertEligible({ category: 'legacy_unknown', activeRole: 'our', isBackfill: false }),
    ).toBe(false);
  });
});

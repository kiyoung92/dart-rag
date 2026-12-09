// 공시 분류: report_nm 원문 → 정규화 결과 + 카테고리 (순수 함수).
// 알림 여부 판단(eligibility)도 순수 함수로 여기에 둔다:
//   알림 = 알림 대상 카테고리 AND (카테고리 ≠ 5% 대량보유 OR 역할 = 우리 회사) AND 활성 구성원 AND 백필 아님

import {
  LARGE_HOLDING_CATEGORY,
  OTHER_CATEGORY,
  isAlertCategory,
  type CategoryKey,
} from '../../lib/categories';
import { normalizeReportName, type NormalizedReportName } from './normalize';
import { CLASSIFICATION_RULES, CLASSIFIER_VERSION, type ClassificationRule } from './rules';

export interface Classification extends NormalizedReportName {
  category: CategoryKey;
  /** 일치한 규칙 ID (없으면 null) */
  ruleId: string | null;
  classifierVersion: number;
}

/** 기본 이름(base)에 규칙 표를 적용한다. 일치하지 않으면 'other' */
export function classifyBaseName(
  base: string,
  rules: readonly ClassificationRule[] = CLASSIFICATION_RULES,
): { category: CategoryKey; ruleId: string | null } {
  const compact = base.replace(/[\s 　]+/g, '');
  for (const rule of rules) {
    if (rule.pattern.test(compact)) return { category: rule.category, ruleId: rule.id };
  }
  return { category: OTHER_CATEGORY, ruleId: null };
}

/** report_nm 원문을 정규화하고 분류한다 */
export function classifyReportName(raw: string): Classification {
  const normalized = normalizeReportName(raw);
  const { category, ruleId } = classifyBaseName(normalized.base);
  return { ...normalized, category, ruleId, classifierVersion: CLASSIFIER_VERSION };
}

export interface AlertEligibilityInput {
  category: string;
  /** 처리 시점의 활성 구성원 역할 (구성원이 아니면 null) */
  activeRole: 'our' | 'peer' | null;
  isBackfill: boolean;
}

/** 알림 생성 대상인지 (AC4, AC10, AC11) */
export function isAlertEligible(input: AlertEligibilityInput): boolean {
  if (input.isBackfill) return false;
  if (input.activeRole === null) return false;
  if (!isAlertCategory(input.category)) return false;
  if (input.category === LARGE_HOLDING_CATEGORY && input.activeRole !== 'our') return false;
  return true;
}

// 공시 카테고리 표 (브라우저·서버 공용, isomorphic).
// - 키는 저장값(filing.category, alert.category)이므로 바꾸지 않는다. 라벨은 화면 표시용 한국어.
// - isAlert: 알림 대상 카테고리 여부. 'large_holding'(5% 대량보유)은 해당 관심 회사의 대량보유 알림이 켜져 있을 때만 알림한다.
// - 실제 분류 규칙(보고서명 → 카테고리)은 src/core/classify/rules.ts 에 있다.
// 서버 모듈(src/core, src/db 등)을 import 하지 않는다.

export const CATEGORY_DEFS = [
  { key: 'split_merger', label: '분할합병', isAlert: true },
  { key: 'split', label: '회사분할', isAlert: true },
  { key: 'merger', label: '합병', isAlert: true },
  { key: 'share_exchange', label: '주식교환·이전', isAlert: true },
  { key: 'treasury_stock', label: '자기주식', isAlert: true },
  { key: 'distress', label: '회생·부도·영업정지', isAlert: true },
  { key: 'capital_reduction', label: '감자', isAlert: true },
  { key: 'dissolution', label: '해산', isAlert: true },
  { key: 'rights_offering', label: '유상증자', isAlert: true },
  { key: 'convertible_bond', label: '전환사채·신주인수권부사채·교환사채', isAlert: true },
  { key: 'large_holding', label: '5% 대량보유', isAlert: true },
  { key: 'periodic_report', label: '정기보고서', isAlert: false },
  { key: 'insider_ownership', label: '임원·주요주주 지분', isAlert: false },
  { key: 'investor_relations', label: '기업설명회(IR)', isAlert: false },
  { key: 'other', label: '기타', isAlert: false },
] as const;

export type CategoryDef = (typeof CATEGORY_DEFS)[number];
export type CategoryKey = CategoryDef['key'];

export const CATEGORY_KEYS: readonly CategoryKey[] = CATEGORY_DEFS.map((d) => d.key);

/** 분류 규칙에 걸리지 않은 공시의 카테고리 */
export const OTHER_CATEGORY: CategoryKey = 'other';
/** 관심 회사별 대량보유 알림이 켜져 있을 때만 알림하는 카테고리 (AC11) */
export const LARGE_HOLDING_CATEGORY: CategoryKey = 'large_holding';

const byKey = new Map<string, CategoryDef>(CATEGORY_DEFS.map((d) => [d.key, d]));

export function isCategoryKey(value: unknown): value is CategoryKey {
  return typeof value === 'string' && byKey.has(value);
}

/** 카테고리 라벨. 알 수 없는 키(이전 분류기 버전의 값 등)는 '기타' */
export function categoryLabel(key: string): string {
  return byKey.get(key)?.label ?? '기타';
}

/** 알림 대상 카테고리인지 (알 수 없는 키는 false) */
export function isAlertCategory(key: string): boolean {
  return byKey.get(key)?.isAlert ?? false;
}

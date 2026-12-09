// 공시 분류 규칙 표 (데이터 기반, 위에서부터 처음 일치한 규칙이 이긴다).
// - 입력은 normalizeReportName() 의 base(접두 제거, 공백·가운뎃점 정규화)이며, 비교 전에 공백을 모두 제거한다.
//   (예: '(자회사의 주요경영사항)' 처럼 공백이 섞인 표기도 같은 규칙에 걸리도록)
// - 순서가 중요하다: '분할합병'은 '분할'·'합병'보다 먼저, 자기주식은 사채보다 먼저 둔다.
// - 일치하는 규칙이 없으면 'other'(기타, 알림 없음).
// - 규칙을 바꾸면 CLASSIFIER_VERSION 을 올린다 (filing.classifier_version 에 기록됨).

import type { CategoryKey } from '../../lib/categories';

/** 분류기 버전 (규칙 표를 바꾸면 1 증가) */
export const CLASSIFIER_VERSION = 1;

export interface ClassificationRule {
  /** 규칙 식별자 (테스트·디버깅용) */
  id: string;
  category: CategoryKey;
  /** 공백을 제거한 기본 이름에 대해 검사 */
  pattern: RegExp;
}

export const CLASSIFICATION_RULES: readonly ClassificationRule[] = [
  // 5% 대량보유: 주식등의대량보유상황보고서(일반/약식)
  { id: 'large_holding', category: 'large_holding', pattern: /주식등의대량보유상황보고서/ },
  // 분할합병은 분할/합병보다 먼저
  { id: 'split_merger', category: 'split_merger', pattern: /분할합병/ },
  // '주식분할결정'(액면분할)은 회사분할이 아니므로 '회사분할결정'만 본다
  { id: 'split', category: 'split', pattern: /회사분할결정/ },
  { id: 'merger', category: 'merger', pattern: /회사합병결정/ },
  // 주식교환·이전결정 (가운뎃점은 정규화되어 있음)
  { id: 'share_exchange', category: 'share_exchange', pattern: /주식교환|주식이전결정/ },
  // 자기주식: '결정' 공시만 알림 대상 (취득·처분 결정, 취득 신탁계약 체결·해지 결정).
  // 취득결과보고서·처분결과보고서 등 후속 보고는 기타로 남긴다 (제품 결정, M2 리뷰)
  {
    id: 'treasury_stock',
    category: 'treasury_stock',
    pattern: /자기주식(취득|처분)결정|자기주식취득신탁계약(체결|해지)결정/,
  },
  // 회생·부도·영업정지·파산
  {
    id: 'distress',
    category: 'distress',
    pattern: /회생절차|부도발생|영업정지|파산신청|은행거래정지|당좌거래정지/,
  },
  { id: 'capital_reduction', category: 'capital_reduction', pattern: /감자결정/ },
  { id: 'dissolution', category: 'dissolution', pattern: /해산사유발생|해산결정/ },
  // 유상증자, 유무상증자 ('무상증자결정'은 제외)
  { id: 'rights_offering', category: 'rights_offering', pattern: /유상증자결정|유무상증자결정/ },
  // 전환사채·신주인수권부사채·교환사채 발행결정 ('사채권발행결정'과 '권' 없는 '사채발행결정' 표기 모두 존재, S2)
  // 만기전취득·발행후만기전사채취득 등은 '발행결정'이 바로 뒤따르지 않으므로 기타로 남는다
  {
    id: 'convertible_bond',
    category: 'convertible_bond',
    pattern: /(전환사채|신주인수권부사채|교환사채)권?발행결정/,
  },
  // --- 알림 대상이 아닌 피드 분류 ---
  {
    id: 'periodic_report',
    category: 'periodic_report',
    pattern: /^(사업보고서|반기보고서|분기보고서)/,
  },
  {
    id: 'insider_ownership',
    category: 'insider_ownership',
    pattern: /임원·주요주주특정증권등소유상황보고서|최대주주등소유주식변동신고서/,
  },
  { id: 'investor_relations', category: 'investor_relations', pattern: /기업설명회/ },
];

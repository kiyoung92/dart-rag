// AC10: 실제 report_nm 40건 이상(사람이 라벨링)이 기대 카테고리로 100% 분류된다.
// 픽스처: tests/fixtures/classification/report-names.json (스파이크 S2 에서 선별, 키 없음)
import { describe, expect, it } from 'vitest';
import { classifyReportName } from '@/core/classify/classify';
import { CATEGORY_KEYS, isAlertCategory, type CategoryKey } from '@/lib/categories';
import fixture from '../../fixtures/classification/report-names.json';

interface Row {
  reportNm: string;
  category: CategoryKey;
  isAmendment: boolean;
  isSubsidiary: boolean;
  prefixes: string[];
}
const rows = fixture.items as Row[];

describe('AC10: 분류 픽스처', () => {
  it('실제 report_nm 이 40건 이상이고 사람이 라벨링했다고 명시되어 있다', () => {
    expect(rows.length).toBeGreaterThanOrEqual(40);
    expect(fixture.labelledBy).toBe('human');
    expect(new Set(rows.map((r) => r.reportNm)).size).toBe(rows.length);
  });

  it('정정 접두 변형이 5건 이상, 알림 대상 카테고리가 모두 포함되어 있다', () => {
    expect(rows.filter((r) => r.isAmendment).length).toBeGreaterThanOrEqual(5);
    const alertCategories = CATEGORY_KEYS.filter((k) => isAlertCategory(k));
    const covered = new Set(rows.map((r) => r.category));
    for (const key of alertCategories) expect(covered.has(key), key).toBe(true);
    expect(covered.has('other')).toBe(true);
  });

  it('픽스처에는 인증키 형태가 없다', () => {
    expect(JSON.stringify(fixture)).not.toMatch(/crtfc_key|[A-Za-z0-9]{40}/);
  });

  it.each(rows.map((r) => [JSON.stringify(r.reportNm), r] as const))('%s', (_label, row) => {
    const c = classifyReportName(row.reportNm);
    expect(c.category).toBe(row.category);
    expect(c.isAmendment).toBe(row.isAmendment);
    expect(c.isSubsidiary).toBe(row.isSubsidiary);
    expect(c.prefixes).toEqual(row.prefixes);
  });

  it('전체 일치율 100%', () => {
    const mismatches = rows.filter((r) => classifyReportName(r.reportNm).category !== r.category);
    expect(mismatches).toEqual([]);
  });
});

describe('분류 규칙 경계', () => {
  it('규칙에 없는 이름은 기타(other)이고 알림 대상이 아니다', () => {
    for (const name of ['', '   ', '알 수 없는 공시', '주식분할결정', '무상증자결정']) {
      const c = classifyReportName(name);
      expect(c.category, name).toBe('other');
      expect(c.ruleId).toBeNull();
      expect(isAlertCategory(c.category)).toBe(false);
    }
  });

  it('분할합병은 분할/합병보다 먼저 일치한다 (규칙 순서)', () => {
    expect(classifyReportName('회사분할합병결정').category).toBe('split_merger');
    expect(classifyReportName('회사분할결정').category).toBe('split');
    expect(classifyReportName('회사합병결정').category).toBe('merger');
  });

  it('가운뎃점 변형(ㆍ ·) 은 같은 규칙에 걸린다', () => {
    expect(classifyReportName('주식교환ㆍ이전결정').category).toBe('share_exchange');
    expect(classifyReportName('주식교환·이전결정').category).toBe('share_exchange');
    expect(classifyReportName('임원ㆍ주요주주특정증권등소유상황보고서').category).toBe(
      'insider_ownership',
    );
    expect(classifyReportName('임원·주요주주특정증권등소유상황보고서').category).toBe(
      'insider_ownership',
    );
  });

  it('정정 접두는 카테고리를 바꾸지 않는다', () => {
    const plain = classifyReportName('주요사항보고서(유상증자결정)');
    const amended = classifyReportName('[기재정정]주요사항보고서(유상증자결정)');
    expect(amended.category).toBe(plain.category);
    expect(amended.base).toBe(plain.base);
    expect(amended.isAmendment).toBe(true);
    expect(plain.isAmendment).toBe(false);
  });

  it('종속회사 변형은 같은 카테고리 + isSubsidiary 플래그 (공백 유무 무관)', () => {
    const a = classifyReportName('유상증자결정(종속회사의주요경영사항)');
    const b = classifyReportName('유상증자결정(자회사의 주요경영사항)');
    expect(a).toMatchObject({ category: 'rights_offering', isSubsidiary: true });
    expect(b).toMatchObject({ category: 'rights_offering', isSubsidiary: true });
  });

  it('분류기 버전이 결과에 포함된다', () => {
    expect(classifyReportName('감자결정').classifierVersion).toBeGreaterThanOrEqual(1);
  });

  // B1: 접두 뒤 공백 때문에 기타로 떨어져 알림을 놓치던 사례
  it('[기재정정] 뒤 공백이 넓어도 원래 카테고리로 분류된다 (B1)', () => {
    for (const [raw, category] of [
      ['[기재정정]  주요사항보고서(유상증자결정)', 'rights_offering'],
      ['[첨부정정]              주요사항보고서(회사합병결정)              (정정)', 'merger'],
      ['[정정명령부과]  [기재정정]  주요사항보고서(감자결정)', 'capital_reduction'],
    ] as const) {
      const c = classifyReportName(raw);
      expect(c.category, raw).toBe(category);
      expect(c.isAmendment).toBe(true);
    }
  });

  // B2: 자기주식은 '결정' 공시만 알림 대상, 결과보고서 등 후속 보고는 기타
  describe('자기주식 분류 (B2)', () => {
    it.each([
      '주요사항보고서(자기주식취득결정)',
      '주요사항보고서(자기주식처분결정)',
      '주요사항보고서(자기주식취득신탁계약체결결정)',
      '주요사항보고서(자기주식취득신탁계약해지결정)',
      '[기재정정]주요사항보고서(자기주식취득결정)',
      '[연장결정]주요사항보고서(자기주식취득신탁계약체결결정)',
    ])('%s → treasury_stock', (name) => {
      const c = classifyReportName(name);
      expect(c.category).toBe('treasury_stock');
      expect(isAlertCategory(c.category)).toBe(true);
    });

    it.each([
      '자기주식취득결과보고서',
      '자기주식처분결과보고서',
      '[기재정정]자기주식취득결과보고서',
      '자기주식취득신탁계약체결결과보고서',
      '주요사항보고서(자기전환사채매도결정)',
    ])('%s → other (알림 없음)', (name) => {
      const c = classifyReportName(name);
      expect(c.category).toBe('other');
      expect(isAlertCategory(c.category)).toBe(false);
    });
  });
});

// 이슈 #99 (CR F3): 회사 검색 빈 결과 안내 문구 선택 — 결과가 제외된 회사뿐일 때와 진짜 빈 결과를 구분한다
import { describe, expect, it } from 'vitest';
import { companySearchEmptyText } from '@/components/CompanySearch';

const EMPTY = '검색 결과가 없습니다. 사업보고서 재무 데이터가 있는 회사만 검색됩니다.';
const EXCLUDED = '회사 A에서 이미 고른 회사입니다. 다른 회사를 검색하세요.';

describe('companySearchEmptyText', () => {
  it('보이는 결과가 있으면 안내가 없다 (null)', () => {
    expect(companySearchEmptyText(3, 3, EMPTY, EXCLUDED)).toBeNull();
    // 일부만 제외돼도 남은 결과가 있으면 안내하지 않는다
    expect(companySearchEmptyText(3, 2, EMPTY, EXCLUDED)).toBeNull();
    expect(companySearchEmptyText(1, 1, EMPTY, EXCLUDED)).toBeNull();
  });

  it('검색은 일치했지만 모두 제외됐으면 excludedHint 를 돌려준다', () => {
    expect(companySearchEmptyText(1, 0, EMPTY, EXCLUDED)).toBe(EXCLUDED);
    expect(companySearchEmptyText(5, 0, EMPTY, EXCLUDED)).toBe(EXCLUDED);
  });

  it('검색 결과 자체가 없으면 emptyHint 를 돌려준다 (재무 데이터가 있는 회사만 검색됨 안내 유지)', () => {
    expect(companySearchEmptyText(0, 0, EMPTY, EXCLUDED)).toBe(EMPTY);
  });

  it('excludedHint 를 emptyHint 와 같게 넘기면(관리자 검색 기본값) 어느 경우든 같은 문구이다', () => {
    expect(companySearchEmptyText(1, 0, EMPTY, EMPTY)).toBe(EMPTY);
    expect(companySearchEmptyText(0, 0, EMPTY, EMPTY)).toBe(EMPTY);
    expect(companySearchEmptyText(2, 2, EMPTY, EMPTY)).toBeNull();
  });
});

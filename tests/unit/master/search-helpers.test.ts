// 회사 검색 보조 함수 (AC1): LIKE 이스케이프, 검색어 정규화
import { describe, expect, it } from 'vitest';
import {
  SEARCH_MAX_LIMIT,
  SEARCH_QUERY_MAX_LENGTH,
  escapeLike,
  normalizeSearchQuery,
} from '@/core/master/search';

describe('escapeLike', () => {
  it('%, _, \\ 를 이스케이프한다', () => {
    expect(escapeLike('100%')).toBe('100\\%');
    expect(escapeLike('a_b')).toBe('a\\_b');
    expect(escapeLike('a\\b')).toBe('a\\\\b');
    expect(escapeLike('%_\\')).toBe('\\%\\_\\\\');
  });

  it('일반 문자열은 그대로 둔다', () => {
    expect(escapeLike('엘앤에프 LG화학')).toBe('엘앤에프 LG화학');
  });
});

describe('normalizeSearchQuery', () => {
  it('공백을 정리하고 NFC 로 정규화한다', () => {
    expect(normalizeSearchQuery('  엘앤   에프  ')).toBe('엘앤 에프');
    // NFD 한글 → NFC
    expect(normalizeSearchQuery('삼')).toBe('삼');
  });

  it('빈 문자열/공백만이면 null', () => {
    expect(normalizeSearchQuery('')).toBeNull();
    expect(normalizeSearchQuery('   \t ')).toBeNull();
  });

  it(`${SEARCH_QUERY_MAX_LENGTH}자로 자른다`, () => {
    expect(normalizeSearchQuery('가'.repeat(200))).toHaveLength(SEARCH_QUERY_MAX_LENGTH);
  });

  it('최대 결과 수는 20', () => {
    expect(SEARCH_MAX_LIMIT).toBe(20);
  });
});

// P2-M3-4: 질문 키워드 추출(스파이크 이식)과 RRF 결합 — 순수 함수
import { describe, expect, it } from 'vitest';
import { KEYWORD_MAX_CHARS, QA_MAX_KEYWORDS, extractKeywords } from '@/core/qa/keywords';
import { RRF_K, fuseRrf } from '@/core/qa/rrf';

describe('extractKeywords', () => {
  it('스파이크 예시: 문장부호·조사·의문 어미·불용어를 떼고 핵심 명사를 남긴다', () => {
    expect(extractKeywords('반도체 부문의 매출 비중과 영업이익은 어떻게 되나요?')).toEqual([
      '반도체',
      '부문',
      '매출',
      '비중',
      '영업이익',
    ]);
  });

  it('1자 단어는 버린다', () => {
    expect(extractKeywords('몇 개 인가요 가 나')).toEqual([]);
    expect(extractKeywords('주 매출')).toEqual(['매출']);
  });

  it('불용어(무엇·얼마·어떻게·현재 등)는 제외한다', () => {
    expect(extractKeywords('현재 무엇 얼마 어떻게 알려주세요 각각')).toEqual([]);
  });

  it('중복은 처음 것만 남긴다', () => {
    expect(extractKeywords('매출 매출 영업이익 매출')).toEqual(['매출', '영업이익']);
  });

  it(`최대 ${QA_MAX_KEYWORDS}개까지만 앞에서부터 남긴다`, () => {
    const q = Array.from({ length: 12 }, (_, i) => `키워드${i}`).join(' ');
    const out = extractKeywords(q);
    expect(out).toHaveLength(QA_MAX_KEYWORDS);
    expect(out[0]).toBe('키워드0');
    expect(out.at(-1)).toBe(`키워드${QA_MAX_KEYWORDS - 1}`);
  });

  it(`키워드 하나는 최대 ${KEYWORD_MAX_CHARS}자로 자른다`, () => {
    const out = extractKeywords('가'.repeat(120));
    expect(out).toHaveLength(1);
    expect(out[0]!.length).toBe(KEYWORD_MAX_CHARS);
  });

  it('빈 질문·공백·문장부호만 있으면 빈 배열', () => {
    expect(extractKeywords('')).toEqual([]);
    expect(extractKeywords('   ')).toEqual([]);
    expect(extractKeywords('?.,"')).toEqual([]);
  });

  it('SQL·구분자 모양 문자열도 그대로 키워드 후보가 된다 (이스케이프는 파라미터 바인딩 몫)', () => {
    const out = extractKeywords("'; DROP TABLE report; --  <document>");
    expect(out.every((k) => typeof k === 'string' && k.length >= 2)).toBe(true);
  });

  it('결정적이다', () => {
    const q = '유상증자 규모와 발행가액은 얼마인가요?';
    expect(extractKeywords(q)).toEqual(extractKeywords(q));
  });
});

describe('fuseRrf', () => {
  it('두 목록 모두에 있는 청크가 한 목록에만 있는 청크보다 앞선다', () => {
    // vec: 1,2,3 / kw: 3,4 → 3 은 두 목록, 1 은 vec 1위
    expect(fuseRrf([1, 2, 3], [3, 4])[0]).toBe(3);
  });

  it('점수는 Σ 1/(60 + rank + 1) 이다 (rank 0부터)', () => {
    expect(RRF_K).toBe(60);
    // a 는 vec 0위(1/61), b 는 kw 0위(1/61) → 동점이면 chunk_no 오름차순
    expect(fuseRrf([9], [4])).toEqual([4, 9]);
    // vec [10, 20], kw [20]: 20 = 1/62 + 1/61, 10 = 1/61 → 20 이 앞
    expect(fuseRrf([10, 20], [20])).toEqual([20, 10]);
  });

  it('동점이면 chunk_no 오름차순', () => {
    expect(fuseRrf([5, 3], [3, 5])).toEqual([3, 5]);
  });

  it('한 쪽이 비어도 다른 쪽 순서를 유지한다 (키워드 없음 → 벡터만)', () => {
    expect(fuseRrf([7, 2, 9], [])).toEqual([7, 2, 9]);
    expect(fuseRrf([], [8, 1])).toEqual([8, 1]);
    expect(fuseRrf([], [])).toEqual([]);
  });

  it('한 목록 안의 중복은 첫 순위만 센다', () => {
    expect(fuseRrf([1, 1, 2], [])).toEqual([1, 2]);
  });

  it('결과에는 각 chunk_no 가 한 번만 나온다', () => {
    const out = fuseRrf([1, 2, 3, 4], [4, 3, 5]);
    expect(new Set(out).size).toBe(out.length);
    expect([...out].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);
  });

  it('입력 배열을 바꾸지 않는다', () => {
    const v = [3, 1, 2];
    const k = [2, 3];
    fuseRrf(v, k);
    expect(v).toEqual([3, 1, 2]);
    expect(k).toEqual([2, 3]);
  });
});

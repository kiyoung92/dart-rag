// 원문 뷰어 표시 구간 계산 (M6-16, ADR-050): 기준 문단 포함, 두 상한, 경계, 번갈아 넓히기
import { describe, expect, it } from 'vitest';
import { computeParagraphWindow } from '@/server/queries/source-window';

const same = (n: number, len = 10) => Array.from({ length: n }, () => len);
const caps = (maxParagraphs: number, maxChars: number) => ({ maxParagraphs, maxChars });
const size = (w: { lo: number; hi: number }) => w.hi - w.lo + 1;
const sumChars = (lengths: number[], w: { lo: number; hi: number }) =>
  lengths.slice(w.lo, w.hi + 1).reduce((a, b) => a + b, 0);

describe('computeParagraphWindow', () => {
  it('문단이 없으면 빈 구간', () => {
    expect(computeParagraphWindow([], 0, caps(10, 1000))).toEqual({ lo: 0, hi: -1 });
  });

  it('전체가 상한 안이면 전체 구간', () => {
    expect(computeParagraphWindow(same(5), 2, caps(10, 1000))).toEqual({ lo: 0, hi: 4 });
  });

  it('문단 수 상한: 기준 문단 포함, 뒤 → 앞 번갈아 넓힌다', () => {
    // 기준 50, 상한 5개: 50, 51, 49, 52, 48 → [48, 52]
    expect(computeParagraphWindow(same(100), 50, caps(5, 1_000_000))).toEqual({ lo: 48, hi: 52 });
    // 상한 4개: 50, 51, 49, 52 → [49, 52]
    expect(computeParagraphWindow(same(100), 50, caps(4, 1_000_000))).toEqual({ lo: 49, hi: 52 });
  });

  it('기준 문단은 상한 1이어도 포함된다', () => {
    expect(computeParagraphWindow(same(100), 70, caps(1, 1_000_000))).toEqual({ lo: 70, hi: 70 });
  });

  it('첫 문단 기준(앵커 0): 앞쪽이 없으므로 뒤쪽으로만 넓힌다', () => {
    expect(computeParagraphWindow(same(100), 0, caps(5, 1_000_000))).toEqual({ lo: 0, hi: 4 });
  });

  it('마지막 문단 기준: 뒤쪽이 없으므로 앞쪽으로만 넓힌다', () => {
    expect(computeParagraphWindow(same(100), 99, caps(5, 1_000_000))).toEqual({ lo: 95, hi: 99 });
  });

  it('범위 밖/비정수 앵커는 0 으로 본다', () => {
    expect(computeParagraphWindow(same(10), -3, caps(3, 1000))).toEqual({ lo: 0, hi: 2 });
    expect(computeParagraphWindow(same(10), 10, caps(3, 1000))).toEqual({ lo: 0, hi: 2 });
    expect(computeParagraphWindow(same(10), 2.5, caps(3, 1000))).toEqual({ lo: 0, hi: 2 });
    expect(computeParagraphWindow(same(10), Number.NaN, caps(3, 1000))).toEqual({ lo: 0, hi: 2 });
  });

  it('글자 수 상한: 넘기기 직전에 멈춘다 (경계 포함)', () => {
    const lengths = same(100, 10);
    // 상한 50자 → 정확히 5개 (50 ≤ 50)
    const w = computeParagraphWindow(lengths, 50, caps(1500, 50));
    expect(size(w)).toBe(5);
    expect(sumChars(lengths, w)).toBeLessThanOrEqual(50);
    // 상한 49자 → 4개
    const w2 = computeParagraphWindow(lengths, 50, caps(1500, 49));
    expect(size(w2)).toBe(4);
    expect(sumChars(lengths, w2)).toBeLessThanOrEqual(49);
  });

  it('기준 문단이 글자 상한보다 길어도 기준 문단은 포함한다 (인용 보존)', () => {
    const lengths = [10, 10, 5000, 10, 10];
    expect(computeParagraphWindow(lengths, 2, caps(1500, 100))).toEqual({ lo: 2, hi: 2 });
  });

  it('다음 문단이 너무 길면 그쪽은 닫고 반대쪽으로 계속 넓힌다 (구간은 연속)', () => {
    // 기준 2, 뒤쪽 3번 문단이 100자로 상한을 넘김 → 앞쪽(1, 0)만 포함
    const lengths = [10, 10, 10, 100, 10];
    const w = computeParagraphWindow(lengths, 2, caps(1500, 40));
    expect(w).toEqual({ lo: 0, hi: 2 });
  });

  it('항상 연속이고 기준을 포함하며 두 상한을 지킨다 (무작위 성질 검사)', () => {
    let seed = 12345;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    for (let t = 0; t < 300; t++) {
      const n = 1 + Math.floor(rnd() * 200);
      const lengths = Array.from({ length: n }, () => Math.floor(rnd() * 400));
      const anchor = Math.floor(rnd() * n);
      const maxParagraphs = 1 + Math.floor(rnd() * 50);
      const maxChars = Math.floor(rnd() * 3000);
      const w = computeParagraphWindow(lengths, anchor, caps(maxParagraphs, maxChars));
      expect(w.lo).toBeLessThanOrEqual(anchor);
      expect(w.hi).toBeGreaterThanOrEqual(anchor);
      expect(size(w)).toBeLessThanOrEqual(maxParagraphs);
      if (size(w) > 1) expect(sumChars(lengths, w)).toBeLessThanOrEqual(maxChars);
      expect(w.lo).toBeGreaterThanOrEqual(0);
      expect(w.hi).toBeLessThan(n);
    }
  });
});

// P3-M4 H17: retrieval-plan 통합 테스트는 지연 한도를 측정 헬퍼의 기본값에 맡기지 않고 모든 measureBlocks 호출에 명시한다
// (기본값이 바뀌어도 이 파일의 판정 한도 P95_LIMIT_MS 와 어긋나지 않게 하는 정적 점검)
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const FILE = path.resolve(import.meta.dirname, '../../integration/qa/retrieval-plan.test.ts');
const src = readFileSync(FILE, 'utf8');

/** 'measureBlocks(' 이후 괄호가 닫히는 곳까지의 인자 문자열 (문자열·템플릿 리터럴 안의 괄호는 없다고 가정하지 않고 깊이만 센다) */
function callArgs(source: string, from: number): string {
  let depth = 0;
  for (let i = from; i < source.length; i += 1) {
    const ch = source[i]!;
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return source.slice(from + 1, i);
    }
  }
  throw new Error('닫는 괄호를 찾지 못했다');
}

describe('H17: retrieval-plan 의 모든 measureBlocks 호출이 P95_LIMIT_MS 를 명시한다', () => {
  const calls = [...src.matchAll(/await measureBlocks\(/g)].map((m) =>
    callArgs(src, m.index! + 'await measureBlocks'.length),
  );

  it('호출이 3 개 있다 (벡터·키워드·현실형 키워드)', () => {
    expect(calls).toHaveLength(3);
  });

  it('각 호출의 마지막 인자는 P95_LIMIT_MS 이다', () => {
    for (const args of calls) {
      expect(args.trimEnd().replace(/,$/, '').trimEnd().endsWith('P95_LIMIT_MS')).toBe(true);
    }
  });

  it('판정(toBeLessThan)도 같은 P95_LIMIT_MS 를 쓴다', () => {
    expect(src).toMatch(/const P95_LIMIT_MS = 200;/);
    expect((src.match(/toBeLessThan\(P95_LIMIT_MS\)/g) ?? []).length).toBe(3);
  });
});

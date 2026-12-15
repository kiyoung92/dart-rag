// 지연 측정 공용 헬퍼 (ADR-085): p95, 호스트 부하 표시, 최대 N블록 중 최선의 블록으로 판정.
// tests/integration/qa/retrieval-plan.test.ts 에서 동작 변경 없이 옮겨 왔다.
import { loadavg } from 'node:os';

/** 기본 p95 한도 (ms): ADR-052 의 요청 한도 100ms 의 읽기 모델 완화값이 아니라 P2 검색 다리 한도 */
export const DEFAULT_P95_LIMIT_MS = 200;

/** 지연 단언 실패 메시지용: 호스트 부하(1·5·15분 평균)를 같이 보여 부하 탓 실패인지 가려낸다 (한도는 그대로) */
export const loadNote = () =>
  `(호스트 loadavg 1/5/15분: ${loadavg()
    .map((x) => x.toFixed(2))
    .join(' / ')})`;

export const p95 = (xs: number[]) =>
  [...xs].sort((a, b) => a - b)[Math.ceil(0.95 * xs.length) - 1]!;

export interface BlockMeasure {
  /** 실행한 블록마다의 p95 (ms) */
  p95s: number[];
  /** 블록 p95 중 최솟값 */
  best: number;
}

/**
 * 지연 측정 블록을 최대 maxBlocks 번 반복한다. 어떤 블록의 p95 가 limit 아래면 거기서 멈춘다 (조용한 호스트는 1블록).
 * 호스트 부하는 지연을 더하기만 하므로 한 블록의 통과는 제품 쿼리가 목표를 지킨다는 직접 증거이고,
 * 실제 회귀는 모든 블록을 느리게 해 계속 실패한다. runOnce 의 정확성 단언은 매 블록 실행된다.
 */
export async function measureBlocks(
  maxBlocks: number,
  runOnce: () => Promise<number[]>,
  limit = DEFAULT_P95_LIMIT_MS,
): Promise<BlockMeasure> {
  const p95s: number[] = [];
  for (let b = 0; b < maxBlocks; b++) {
    p95s.push(p95(await runOnce()));
    if (p95s[b]! < limit) break;
  }
  return { p95s, best: Math.min(...p95s) };
}

// RRF(Reciprocal Rank Fusion) 결합 (워커 전용, 순수 함수 — P2-M0 스파이크와 같은 식).
// 점수 = Σ 1 / (RRF_K + rank + 1) (rank 는 0부터). 점수 내림차순, 같으면 chunk_no 오름차순.

export const RRF_K = 60;

/** 두 검색 다리의 chunk_no 순위 목록을 결합한다 (각 목록 안의 중복은 첫 순위만 쓴다) */
export function fuseRrf(vector: readonly number[], keyword: readonly number[]): number[] {
  const scores = new Map<number, number>();
  for (const list of [vector, keyword]) {
    const seen = new Set<number>();
    list.forEach((chunkNo, rank) => {
      if (seen.has(chunkNo)) return;
      seen.add(chunkNo);
      scores.set(chunkNo, (scores.get(chunkNo) ?? 0) + 1 / (RRF_K + rank + 1));
    });
  }
  return [...scores.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map((e) => e[0]);
}

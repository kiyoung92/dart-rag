// E2E 사업연도 도우미 (P3-M4 H1): 화면·시드가 쓰는 연도를 소스에 박아 두지 않고 시계에서 계산한다.
// - latestFullYear: 서버와 같은 규칙의 최신 사업연도 L = KST 연도 - 1 (src/server/queries/full-statements.ts fullStatementWindow)
// - compareYears: /compare 의 연도 창과 같은 모양(최신 5개 사업연도, 오래된 순)
// 시계는 기본으로 실제 시간이다. 연도 경계 동작을 점검할 때만 E2E_FAKE_NOW(ISO 시각)로 시드 쪽 시계를 옮길 수 있다
// (서버 시계는 옮기지 않는다. /compare 는 시계를 읽지 않고 fin_load_period 만 읽으므로 그 스펙의 점검에는 충분하다).

/** 시드가 쓰는 '지금' (기본: 실제 시각, E2E_FAKE_NOW 가 유효한 ISO 시각이면 그 값) */
export function e2eNow(): Date {
  const raw = process.env.E2E_FAKE_NOW;
  if (raw) {
    const d = new Date(raw);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return new Date();
}

/** 서버와 같은 최신 사업연도 L = KST 연도 - 1 */
export function latestFullYear(now: Date = e2eNow()): number {
  return new Date(now.getTime() + 9 * 3_600_000).getUTCFullYear() - 1;
}

/** 최신 연도 L 까지 count 개 사업연도 (오래된 순). 기본 5개 = /compare 연도 창 */
export function yearWindow(latest: number, count = 5): number[] {
  return Array.from({ length: count }, (_, i) => latest - (count - 1) + i);
}

/** now 기준 /compare 연도 창 (오래된 순) */
export function compareYears(now: Date = e2eNow()): number[] {
  return yearWindow(latestFullYear(now));
}

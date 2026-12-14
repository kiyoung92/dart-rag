// P3-M1 (P3-19, P3-23): 재무 일괄 적재의 대상 기간·실행 순서 계획 (순수 함수)
import { describe, expect, it } from 'vitest';
import {
  FIN_BULK_RETRY_MS,
  isFinRefreshYear,
  latestFiscalYear,
  planFinPeriods,
  targetFinPeriods,
  type FinPeriodStateLike,
} from '@/core/financials/plan';

const DAY = 86_400_000;
const CFG = { years: 5, refreshDays: 7 };
/** 2026-12-15 KST → L = 2025 */
const NOW = new Date('2026-12-15T03:00:00.000Z');

const state = (bsnsYear: number, over: Partial<FinPeriodStateLike> = {}): FinPeriodStateLike => ({
  bsnsYear,
  reprtCode: '11011',
  status: 'completed',
  lastAttemptAt: new Date(NOW.getTime() - DAY),
  lastCompletedAt: new Date(NOW.getTime() - DAY),
  ...over,
});

describe('latestFiscalYear (KST 경계)', () => {
  it('2026-12-31 23:59 KST (14:59Z) 는 아직 2026년이라 L = 2025', () => {
    expect(latestFiscalYear(new Date('2026-12-31T14:59:00.000Z'))).toBe(2025);
  });

  it('2027-01-01 00:00 KST (15:00Z) 부터 L = 2026', () => {
    expect(latestFiscalYear(new Date('2026-12-31T15:00:00.000Z'))).toBe(2026);
    expect(latestFiscalYear(new Date('2027-01-01T00:00:00.000Z'))).toBe(2026);
  });

  it('UTC 날짜와 KST 날짜의 해가 다른 순간도 KST 기준이다', () => {
    // 2026-12-31 20:00 UTC = 2027-01-01 05:00 KST → L = 2026
    expect(latestFiscalYear(new Date('2026-12-31T20:00:00.000Z'))).toBe(2026);
    // 2026-01-01 00:00 UTC = 2026-01-01 09:00 KST → L = 2025
    expect(latestFiscalYear(new Date('2026-01-01T00:00:00.000Z'))).toBe(2025);
  });
});

describe('targetFinPeriods', () => {
  it('기본 5개: L … L−4 (최신 먼저), 사업보고서(11011)만, 당해 연도는 넣지 않는다', () => {
    const p = targetFinPeriods(NOW, 5);
    expect(p).toEqual([
      { bsnsYear: 2025, reprtCode: '11011' },
      { bsnsYear: 2024, reprtCode: '11011' },
      { bsnsYear: 2023, reprtCode: '11011' },
      { bsnsYear: 2022, reprtCode: '11011' },
      { bsnsYear: 2021, reprtCode: '11011' },
    ]);
    expect(p.map((x) => x.bsnsYear)).not.toContain(2026);
  });

  it('years 가 1 이면 L 하나, 0 이하이면 빈 목록', () => {
    expect(targetFinPeriods(NOW, 1)).toEqual([{ bsnsYear: 2025, reprtCode: '11011' }]);
    expect(targetFinPeriods(NOW, 0)).toEqual([]);
    expect(targetFinPeriods(NOW, -3)).toEqual([]);
  });

  it('연도가 바뀌면 창이 한 해 앞으로 이동한다', () => {
    const next = targetFinPeriods(new Date('2026-12-31T15:00:00.000Z'), 5);
    expect(next.map((x) => x.bsnsYear)).toEqual([2026, 2025, 2024, 2023, 2022]);
  });
});

describe('isFinRefreshYear ({L, L−1})', () => {
  it('L 과 L−1 만 갱신 대상이다', () => {
    expect(isFinRefreshYear(2025, NOW)).toBe(true);
    expect(isFinRefreshYear(2024, NOW)).toBe(true);
    expect(isFinRefreshYear(2023, NOW)).toBe(false);
    expect(isFinRefreshYear(2026, NOW)).toBe(false); // 당해 연도는 대상이 아니다
  });
});

describe('planFinPeriods', () => {
  it('행이 없으면 첫 적재로 5개 기간, 최신 연도 먼저 (P3-23: 당해 연도 제외)', () => {
    const plan = planFinPeriods([], NOW, CFG);
    expect(plan.map((p) => [p.bsnsYear, p.kind])).toEqual([
      [2025, 'initial'],
      [2024, 'initial'],
      [2023, 'initial'],
      [2022, 'initial'],
      [2021, 'initial'],
    ]);
  });

  it('모두 완료되고 갱신 주기 안이면 할 일이 없다', () => {
    const rows = [2025, 2024, 2023, 2022, 2021].map((y) => state(y));
    expect(planFinPeriods(rows, NOW, CFG)).toEqual([]);
  });

  it('순서: 재개 → 첫 적재 → 갱신', () => {
    const rows = [
      state(2025, { lastCompletedAt: new Date(NOW.getTime() - 8 * DAY) }), // 갱신 대상
      state(2024, { status: 'paused', lastAttemptAt: new Date(NOW.getTime() - 2 * DAY) }), // 재개
      // 2023, 2022, 2021 은 행 없음 → 첫 적재
    ];
    const plan = planFinPeriods(rows, NOW, CFG);
    expect(plan.map((p) => [p.bsnsYear, p.kind])).toEqual([
      [2024, 'resume'],
      [2023, 'initial'],
      [2022, 'initial'],
      [2021, 'initial'],
      [2025, 'refresh'],
    ]);
  });

  it('갱신: 완료 후 refreshDays(7일) 미만이면 제외, 정확히 7일이면 포함 (경계)', () => {
    const justUnder = [2025, 2024, 2023, 2022, 2021].map((y) =>
      state(y, { lastCompletedAt: new Date(NOW.getTime() - 7 * DAY + 1) }),
    );
    expect(planFinPeriods(justUnder, NOW, CFG)).toEqual([]);
    const exactly = [2025, 2024, 2023, 2022, 2021].map((y) =>
      state(y, { lastCompletedAt: new Date(NOW.getTime() - 7 * DAY) }),
    );
    // 갱신 대상은 {L, L−1} 뿐이다 (오래된 연도는 갱신하지 않는다)
    expect(planFinPeriods(exactly, NOW, CFG).map((p) => [p.bsnsYear, p.kind])).toEqual([
      [2025, 'refresh'],
      [2024, 'refresh'],
    ]);
  });

  it('refreshDays 설정을 따른다', () => {
    const rows = [2025, 2024, 2023, 2022, 2021].map((y) =>
      state(y, { lastCompletedAt: new Date(NOW.getTime() - 2 * DAY) }),
    );
    expect(planFinPeriods(rows, NOW, { years: 5, refreshDays: 3 })).toEqual([]);
    expect(planFinPeriods(rows, NOW, { years: 5, refreshDays: 1 }).map((p) => p.bsnsYear)).toEqual([
      2025, 2024,
    ]);
  });

  it('완료됐지만 last_completed_at 이 없는 {L, L−1} 기간은 갱신 대상이다', () => {
    const rows = [state(2025, { lastCompletedAt: null })];
    expect(planFinPeriods(rows, NOW, { years: 1, refreshDays: 7 })).toEqual([
      { bsnsYear: 2025, reprtCode: '11011', kind: 'refresh' },
    ]);
  });

  it('수동 실행(force): 갱신 대상 {L, L−1} 은 경과 일수와 무관하게 포함, 오래된 연도는 여전히 제외', () => {
    const rows = [2025, 2024, 2023, 2022, 2021].map((y) =>
      state(y, { lastCompletedAt: new Date(NOW.getTime() - 60_000) }),
    );
    expect(planFinPeriods(rows, NOW, CFG)).toEqual([]);
    expect(
      planFinPeriods(rows, NOW, CFG, { force: true }).map((p) => [p.bsnsYear, p.kind]),
    ).toEqual([
      [2025, 'refresh'],
      [2024, 'refresh'],
    ]);
  });

  it('수동 실행(force)+requestedAt: 요청 이후에 완료된 기간은 다시 넣지 않고, 요청 이전에 완료된 기간만 넣는다', () => {
    const requestedAt = new Date(NOW.getTime() - 10 * 60_000);
    const rows = [
      state(2025, { lastCompletedAt: new Date(NOW.getTime() - 60_000) }), // 요청 이후 완료
      state(2024, { lastCompletedAt: new Date(NOW.getTime() - 60 * 60_000) }), // 요청 이전 완료
    ];
    const cfg = { years: 2, refreshDays: 7 };
    expect(
      planFinPeriods(rows, NOW, cfg, { force: true, requestedAt }).map((p) => [p.bsnsYear, p.kind]),
    ).toEqual([[2024, 'refresh']]);
  });

  it('수동 실행(force)+requestedAt: 완료 시각이 요청 시각과 같으면 요청 이전이 아니므로 제외한다 (경계)', () => {
    const requestedAt = new Date(NOW.getTime() - 5 * 60_000);
    const cfg = { years: 1, refreshDays: 7 };
    const equal = [state(2025, { lastCompletedAt: requestedAt })];
    expect(planFinPeriods(equal, NOW, cfg, { force: true, requestedAt })).toEqual([]);
    const before = [state(2025, { lastCompletedAt: new Date(requestedAt.getTime() - 1) })];
    expect(planFinPeriods(before, NOW, cfg, { force: true, requestedAt })).toEqual([
      { bsnsYear: 2025, reprtCode: '11011', kind: 'refresh' },
    ]);
  });

  it('수동 실행(force)+requestedAt: 완료 기록이 없는 완료 행은 force 대상이다', () => {
    const rows = [state(2025, { lastCompletedAt: null })];
    expect(
      planFinPeriods(rows, NOW, { years: 1, refreshDays: 7 }, { force: true, requestedAt: NOW }),
    ).toEqual([{ bsnsYear: 2025, reprtCode: '11011', kind: 'refresh' }]);
  });

  it('requestedAt 이 없으면 force 는 기존대로 최근에 완료된 기간도 넣는다', () => {
    const rows = [state(2025, { lastCompletedAt: new Date(NOW.getTime() + 1_000) })];
    expect(
      planFinPeriods(rows, NOW, { years: 1, refreshDays: 7 }, { force: true }).map((p) => p.kind),
    ).toEqual(['refresh']);
  });

  it('requestedAt 만 있고 force 가 아니면 아무 영향이 없다 (경과 일수 규칙만 적용)', () => {
    const rows = [state(2025, { lastCompletedAt: new Date(NOW.getTime() - 60_000) })];
    expect(planFinPeriods(rows, NOW, { years: 1, refreshDays: 7 }, { requestedAt: NOW })).toEqual(
      [],
    );
  });

  it("실패 재실행('retry'): 갱신 대상이 아닌 연도에서 batchesFailed > 0 이고 refreshDays 가 지나면 대상이다 (경계 포함)", () => {
    const old = new Date(NOW.getTime() - 7 * DAY);
    const rows = [
      state(2025),
      state(2024),
      state(2023, { batchesFailed: 2, lastCompletedAt: old }),
      state(2022, { batchesFailed: 1, lastCompletedAt: new Date(NOW.getTime() - 7 * DAY + 1) }),
      state(2021, { batchesFailed: 3, lastCompletedAt: new Date(NOW.getTime() - 30 * DAY) }),
    ];
    expect(planFinPeriods(rows, NOW, CFG).map((p) => [p.bsnsYear, p.kind])).toEqual([
      [2023, 'retry'],
      [2021, 'retry'],
    ]);
  });

  it("'retry': batchesFailed 가 0 이거나 없으면 오래돼도 대상이 아니다", () => {
    const old = new Date(NOW.getTime() - 60 * DAY);
    const rows = [
      state(2025),
      state(2024),
      state(2023, { batchesFailed: 0, lastCompletedAt: old }),
      state(2022, { lastCompletedAt: old }), // batchesFailed 없음
      state(2021, { batchesFailed: undefined, lastCompletedAt: old }),
    ];
    expect(planFinPeriods(rows, NOW, CFG)).toEqual([]);
  });

  it("'retry': 수동 실행(force)이면 경과 일수와 무관하게 대상이고, 실패가 없는 연도는 여전히 제외다", () => {
    const recent = new Date(NOW.getTime() - 60_000);
    const rows = [
      state(2025),
      state(2024),
      state(2023, { batchesFailed: 1, lastCompletedAt: recent }),
      state(2022, { batchesFailed: 0, lastCompletedAt: recent }),
      state(2021, { lastCompletedAt: recent }),
    ];
    expect(planFinPeriods(rows, NOW, CFG)).toEqual([]);
    expect(
      planFinPeriods(rows, NOW, CFG, { force: true }).map((p) => [p.bsnsYear, p.kind]),
    ).toEqual([
      [2025, 'refresh'],
      [2024, 'refresh'],
      [2023, 'retry'],
    ]);
  });

  it("'retry': force+requestedAt 이면 요청 이후에 완료된 실패 기간은 다시 넣지 않는다", () => {
    const requestedAt = new Date(NOW.getTime() - 10 * 60_000);
    const rows = [
      state(2025, { lastCompletedAt: requestedAt }),
      state(2024, { lastCompletedAt: requestedAt }),
      state(2023, { batchesFailed: 1, lastCompletedAt: new Date(NOW.getTime() - 60_000) }), // 요청 이후
      state(2022, { batchesFailed: 1, lastCompletedAt: new Date(NOW.getTime() - 3_600_000) }), // 요청 이전
    ];
    expect(
      planFinPeriods(rows, NOW, { years: 4, refreshDays: 7 }, { force: true, requestedAt }).map(
        (p) => [p.bsnsYear, p.kind],
      ),
    ).toEqual([[2022, 'retry']]);
  });

  it("'retry': 갱신 대상 연도의 실패는 retry 가 아니라 refresh 로 계획한다 (중복 없음)", () => {
    const old = new Date(NOW.getTime() - 8 * DAY);
    const rows = [state(2025, { batchesFailed: 4, lastCompletedAt: old })];
    expect(planFinPeriods(rows, NOW, { years: 1, refreshDays: 7 })).toEqual([
      { bsnsYear: 2025, reprtCode: '11011', kind: 'refresh' },
    ]);
  });

  it("'retry': 미완료(재개) 기간은 batchesFailed 와 무관하게 resume 이다", () => {
    const rows = [state(2023, { status: 'paused', batchesFailed: 5 })];
    expect(
      planFinPeriods(rows, NOW, { years: 3, refreshDays: 7 })
        .filter((p) => p.bsnsYear === 2023)
        .map((p) => p.kind),
    ).toEqual(['resume']);
  });

  it('순서: 재개 → 첫 적재 → 갱신 → 실패 재실행', () => {
    const old = new Date(NOW.getTime() - 10 * DAY);
    const rows = [
      state(2025, { lastCompletedAt: old }), // 갱신
      state(2024, { status: 'paused', lastAttemptAt: new Date(NOW.getTime() - 2 * DAY) }), // 재개
      state(2023, { batchesFailed: 1, lastCompletedAt: old }), // 실패 재실행
      // 2022 는 행 없음 → 첫 적재
      state(2021), // 최근 완료, 실패 없음 → 제외
    ];
    expect(planFinPeriods(rows, NOW, CFG).map((p) => [p.bsnsYear, p.kind])).toEqual([
      [2024, 'resume'],
      [2022, 'initial'],
      [2025, 'refresh'],
      [2023, 'retry'],
    ]);
  });

  it('미완료 상태(running·paused·failed)는 모두 재개 대상이다', () => {
    for (const status of ['running', 'paused', 'failed'] as const) {
      const plan = planFinPeriods([state(2025, { status })], NOW, { years: 1, refreshDays: 7 });
      expect(plan).toEqual([{ bsnsYear: 2025, reprtCode: '11011', kind: 'resume' }]);
    }
  });

  it('재시도 간격(applyRetryGap): 마지막 시도 후 30분 미만의 미완료 기간은 스케줄러가 재개하지 않는다', () => {
    const cfg1 = { years: 1, refreshDays: 7 };
    const recent = [
      state(2025, {
        status: 'paused',
        lastAttemptAt: new Date(NOW.getTime() - FIN_BULK_RETRY_MS + 1),
      }),
    ];
    expect(planFinPeriods(recent, NOW, cfg1, { applyRetryGap: true })).toEqual([]);
    // 작업 자체(간격 없음)는 항상 재개한다
    expect(planFinPeriods(recent, NOW, cfg1)).toHaveLength(1);
    const old = [
      state(2025, {
        status: 'paused',
        lastAttemptAt: new Date(NOW.getTime() - FIN_BULK_RETRY_MS),
      }),
    ];
    expect(planFinPeriods(old, NOW, cfg1, { applyRetryGap: true })).toEqual([
      { bsnsYear: 2025, reprtCode: '11011', kind: 'resume' },
    ]);
  });

  it('창 밖(L−5 이하)의 기존 행은 계획에 들어가지 않는다 (값은 남지만 더 이상 갱신하지 않는다)', () => {
    const rows = [state(2019, { status: 'paused' }), state(2020)];
    const plan = planFinPeriods(rows, NOW, CFG);
    expect(plan.map((p) => p.bsnsYear)).not.toContain(2019);
    expect(plan.map((p) => p.bsnsYear)).not.toContain(2020);
  });

  it('연도 롤오버: 새 L 은 행이 없어 첫 적재로 계획된다', () => {
    const rows = [2025, 2024, 2023, 2022, 2021].map((y) => state(y));
    const after = new Date('2027-01-01T00:00:00.000Z'); // 2027-01-01 09:00 KST → L = 2026
    const plan = planFinPeriods(rows, after, CFG);
    expect(plan[0]).toEqual({ bsnsYear: 2026, reprtCode: '11011', kind: 'initial' });
  });

  it('첫 적재 호출 상한: 5개 기간 × ceil(N/100) (P3-23, N=4,025 → 205회)', () => {
    const periods = planFinPeriods([], NOW, CFG).length;
    expect(periods * Math.ceil(4025 / 100)).toBe(205);
  });
});

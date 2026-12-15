// P3-M3 (D7): 전체 재무제표 조회의 대상 항목·실행 여부 계획 (순수 함수)
// scheduled(첫 조회, 실패 쿨다운, 최근 2개 연도 주간 갱신), manual(requestedAt 이후 시도 항목 제외), 항목 순서와 상한
import { describe, expect, it } from 'vitest';
import {
  FIN_FULL_FS_DIVS,
  FIN_FULL_REPRT,
  finFullRetryCooldownMs,
  planFullItems,
  targetFullItems,
  type FullItemStateLike,
} from '@/core/financials/full-plan';

const MIN = 60_000;
const DAY = 86_400_000;
const CFG = { years: 5, refreshDays: 7 };
/** 2026-12-15 KST → L = 2025 */
const NOW = new Date('2026-12-15T03:00:00.000Z');

const state = (
  bsnsYear: number,
  fsDiv: string,
  over: Partial<FullItemStateLike> = {},
): FullItemStateLike => ({
  bsnsYear,
  fsDiv,
  fetchedAt: new Date(NOW.getTime() - DAY),
  attemptedAt: new Date(NOW.getTime() - DAY),
  consecutiveFailures: 0,
  ...over,
});

/** 대상 10개 항목 모두의 상태 (최근에 성공) */
const allFresh = (over: Partial<FullItemStateLike> = {}) =>
  [2025, 2024, 2023, 2022, 2021].flatMap((y) => ['CFS', 'OFS'].map((fs) => state(y, fs, over)));

const keys = (items: Array<{ bsnsYear: number; fsDiv: string }>) =>
  items.map((i) => `${i.bsnsYear}/${i.fsDiv}`);

describe('대상 항목', () => {
  it('사업보고서(11011)만, 연도 창 L … L−4 × {CFS, OFS} = 10개이고 최신 연도 먼저 CFS 다음 OFS', () => {
    expect(FIN_FULL_REPRT).toBe('11011');
    expect(FIN_FULL_FS_DIVS).toEqual(['CFS', 'OFS']);
    const items = targetFullItems(NOW, 5);
    expect(keys(items)).toEqual([
      '2025/CFS',
      '2025/OFS',
      '2024/CFS',
      '2024/OFS',
      '2023/CFS',
      '2023/OFS',
      '2022/CFS',
      '2022/OFS',
      '2021/CFS',
      '2021/OFS',
    ]);
  });

  it('연도 수가 줄거나 0 이면 따라간다 (음수도 빈 목록)', () => {
    expect(targetFullItems(NOW, 1)).toHaveLength(2);
    expect(targetFullItems(NOW, 0)).toEqual([]);
    expect(targetFullItems(NOW, -3)).toEqual([]);
  });

  it('KST 연도 경계: 2026-12-31 23:59 KST 는 아직 L = 2025, 2027-01-01 00:00 KST 부터 L = 2026', () => {
    expect(targetFullItems(new Date('2026-12-31T14:59:00.000Z'), 1)[0]!.bsnsYear).toBe(2025);
    expect(targetFullItems(new Date('2026-12-31T15:00:00.000Z'), 1)[0]!.bsnsYear).toBe(2026);
  });
});

describe('scheduled: 첫 조회', () => {
  it('상태가 하나도 없으면 10개 모두 initial 이다 (최신 연도 먼저)', () => {
    const items = planFullItems([], NOW, CFG, { reason: 'scheduled' });
    expect(items).toHaveLength(10);
    expect(items.every((i) => i.kind === 'initial')).toBe(true);
    expect(keys(items)[0]).toBe('2025/CFS');
  });

  it('일부만 있으면 없는 항목만 initial 이다', () => {
    const states = allFresh().filter((s) => !(s.bsnsYear === 2022 && s.fsDiv === 'OFS'));
    const items = planFullItems(states, NOW, CFG, { reason: 'scheduled' });
    expect(items).toEqual([{ bsnsYear: 2022, fsDiv: 'OFS', kind: 'initial' }]);
  });

  it('fs_div 가 char(3) 공백 패딩이어도 같은 항목으로 본다', () => {
    const states = allFresh().map((s) => ({ ...s, fsDiv: `${s.fsDiv} ` }));
    expect(planFullItems(states, NOW, CFG, { reason: 'scheduled' })).toEqual([]);
  });

  it('할 일이 없으면 빈 배열이다 (최근에 모두 성공)', () => {
    expect(planFullItems(allFresh(), NOW, CFG, { reason: 'scheduled' })).toEqual([]);
  });
});

describe('scheduled: 갱신 (최근 2개 연도만)', () => {
  it('L, L−1 은 마지막 성공 후 refreshDays(7일)가 지나면 refresh 이다 (경계 포함)', () => {
    const at = (days: number) => new Date(NOW.getTime() - days * DAY);
    const mk = (days: number) =>
      allFresh().map((s) => ({ ...s, fetchedAt: at(days), attemptedAt: at(days) }));
    expect(planFullItems(mk(6.99), NOW, CFG, { reason: 'scheduled' })).toEqual([]);
    const due = planFullItems(mk(7), NOW, CFG, { reason: 'scheduled' });
    expect(keys(due)).toEqual(['2025/CFS', '2025/OFS', '2024/CFS', '2024/OFS']);
    expect(due.every((i) => i.kind === 'refresh')).toBe(true);
  });

  it('L−2 이전 연도는 아무리 오래돼도 다시 받지 않는다 (정정은 최근 2개 연도에 들어온다)', () => {
    const old = new Date(NOW.getTime() - 400 * DAY);
    const states = allFresh().map((s) =>
      s.bsnsYear <= 2023 ? { ...s, fetchedAt: old, attemptedAt: old } : s,
    );
    expect(planFullItems(states, NOW, CFG, { reason: 'scheduled' })).toEqual([]);
  });

  it('갱신 주기는 설정을 따른다 (refreshDays 1)', () => {
    const states = allFresh().map((s) => ({
      ...s,
      fetchedAt: new Date(NOW.getTime() - 2 * DAY),
    }));
    expect(
      planFullItems(states, NOW, { years: 5, refreshDays: 1 }, { reason: 'scheduled' }),
    ).toHaveLength(4);
    expect(
      planFullItems(states, NOW, { years: 5, refreshDays: 3 }, { reason: 'scheduled' }),
    ).toEqual([]);
  });

  it('성공 기록(fetchedAt)이 없는 갱신 연도 항목은 refresh 이다 (실패 없이 시도만 한 행)', () => {
    const states = allFresh().map((s) =>
      s.bsnsYear === 2025 && s.fsDiv === 'CFS' ? { ...s, fetchedAt: null } : s,
    );
    expect(planFullItems(states, NOW, CFG, { reason: 'scheduled' })).toEqual([
      { bsnsYear: 2025, fsDiv: 'CFS', kind: 'refresh' },
    ]);
  });
});

describe('scheduled: 실패 재시도 쿨다운', () => {
  it('쿨다운표: 1회 15분, 2회 1시간, 3회 6시간, 4회 이상 24시간', () => {
    expect(finFullRetryCooldownMs(0)).toBe(15 * MIN);
    expect(finFullRetryCooldownMs(1)).toBe(15 * MIN);
    expect(finFullRetryCooldownMs(2)).toBe(60 * MIN);
    expect(finFullRetryCooldownMs(3)).toBe(6 * 60 * MIN);
    expect(finFullRetryCooldownMs(4)).toBe(24 * 60 * MIN);
    expect(finFullRetryCooldownMs(50)).toBe(24 * 60 * MIN);
  });

  it.each([
    [1, 15 * MIN],
    [2, 60 * MIN],
    [3, 6 * 60 * MIN],
    [4, 24 * 60 * MIN],
    [9, 24 * 60 * MIN],
  ])('연속 실패 %i회: 마지막 시도 후 쿨다운 직전에는 건너뛰고 쿨다운이 지나면 retry', (n, ms) => {
    const failing = (ago: number): FullItemStateLike[] =>
      allFresh().map((s) =>
        s.bsnsYear === 2023 && s.fsDiv === 'CFS'
          ? { ...s, consecutiveFailures: n, attemptedAt: new Date(NOW.getTime() - ago) }
          : s,
      );
    expect(planFullItems(failing(ms - 1), NOW, CFG, { reason: 'scheduled' })).toEqual([]);
    expect(planFullItems(failing(ms), NOW, CFG, { reason: 'scheduled' })).toEqual([
      { bsnsYear: 2023, fsDiv: 'CFS', kind: 'retry' },
    ]);
  });

  it('연속 실패 중인 갱신 연도 항목은 주간 갱신이 아니라 쿨다운을 따른다 (매 틱 재시도 방지)', () => {
    const states = allFresh().map((s) =>
      s.bsnsYear === 2025 && s.fsDiv === 'CFS'
        ? {
            ...s,
            consecutiveFailures: 2,
            fetchedAt: new Date(NOW.getTime() - 30 * DAY),
            attemptedAt: new Date(NOW.getTime() - 10 * MIN),
          }
        : s,
    );
    expect(planFullItems(states, NOW, CFG, { reason: 'scheduled' })).toEqual([]);
  });

  it('한 번도 성공하지 못한 failed 행(fetchedAt null)도 쿨다운이 지나면 retry 이다', () => {
    const states = allFresh().map((s) =>
      s.bsnsYear === 2021 && s.fsDiv === 'OFS'
        ? {
            ...s,
            fetchedAt: null,
            consecutiveFailures: 1,
            attemptedAt: new Date(NOW.getTime() - 16 * MIN),
          }
        : s,
    );
    expect(planFullItems(states, NOW, CFG, { reason: 'scheduled' })).toEqual([
      { bsnsYear: 2021, fsDiv: 'OFS', kind: 'retry' },
    ]);
  });
});

describe('manual', () => {
  it('requestedAt 이 없으면 10개 항목 모두 manual 이다 (최근 성공 항목도 포함)', () => {
    const items = planFullItems(allFresh(), NOW, CFG, { reason: 'manual' });
    expect(items).toHaveLength(10);
    expect(items.every((i) => i.kind === 'manual')).toBe(true);
    expect(keys(items)[0]).toBe('2025/CFS');
  });

  it('requestedAt 이후에 시도한 항목은 뺀다 (양보 후 재실행에서 같은 항목을 두 번 부르지 않는다)', () => {
    const requestedAt = new Date(NOW.getTime() - 10 * MIN);
    const states = [
      state(2025, 'CFS', { attemptedAt: new Date(requestedAt.getTime() + 1) }),
      state(2025, 'OFS', { attemptedAt: requestedAt }), // 같은 시각 = 이미 시도 (경계 포함)
      state(2024, 'CFS', { attemptedAt: new Date(requestedAt.getTime() - 1) }), // 요청 전 시도 → 다시 한다
    ];
    const items = planFullItems(states, NOW, CFG, { reason: 'manual', requestedAt });
    expect(keys(items)).not.toContain('2025/CFS');
    expect(keys(items)).not.toContain('2025/OFS');
    expect(keys(items)).toContain('2024/CFS');
    expect(items).toHaveLength(8);
  });

  it('실패한 항목도 requestedAt 이후 시도했으면 같은 요청 안에서 다시 하지 않는다', () => {
    const requestedAt = new Date(NOW.getTime() - 5 * MIN);
    const states = [
      state(2025, 'CFS', {
        fetchedAt: null,
        consecutiveFailures: 1,
        attemptedAt: new Date(NOW.getTime() - MIN),
      }),
    ];
    expect(keys(planFullItems(states, NOW, CFG, { reason: 'manual', requestedAt }))).not.toContain(
      '2025/CFS',
    );
  });

  it('manual 은 쿨다운·갱신 연도 규칙과 무관하게 L−4 항목도 포함한다', () => {
    const items = planFullItems(allFresh(), NOW, CFG, { reason: 'manual' });
    expect(keys(items)).toContain('2021/OFS');
  });
});

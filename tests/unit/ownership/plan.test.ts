// P4-2·P4-7·P4-26: 지분 갱신 계획(plan.ts) — 대상 항목·순서·hyslr 해마다 조회(ADR-117, 결정 8), 첫 조회/재시도/주간 갱신/이벤트/수동,
// D7-B 이벤트 규칙(first_seen_at > fetched_at 이고 rcept_dt >= KST(fetched_at) − 1일), 연도 바뀜, requestedAt 양보 의미.
import { describe, expect, it } from 'vitest';
import {
  ownershipItemKey,
  planOwnershipItems,
  targetOwnershipItems,
  type OwnershipItemStateLike,
  type OwnershipTrigger,
} from '@/core/ownership/plan';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = new Date('2026-12-15T03:00:00.000Z'); // 2026-12-15 12:00 KST → L = 2025
const CFG = { years: 5, refreshDays: 7 };
const SCHED = { reason: 'scheduled' as const };

const ago = (ms: number) => new Date(NOW.getTime() - ms);

/** 모든 대상 항목이 방금 성공한 상태 */
function freshStates(fetchedAt = ago(MIN)): OwnershipItemStateLike[] {
  return targetOwnershipItems(NOW, 5).map((i) => ({
    source: i.source,
    bsnsYear: i.bsnsYear,
    fetchedAt,
    attemptedAt: fetchedAt,
    consecutiveFailures: 0,
  }));
}
const keys = (items: Array<{ source: string; bsnsYear: number | null }>) =>
  items.map(ownershipItemKey);

describe('대상 항목 (L = 2025)', () => {
  it('majorstock → d001_list → 연도별(최신 먼저) hyslr·hyslr_chg·stock_tot, hyslr 도 L … L−4 모든 해', () => {
    expect(keys(targetOwnershipItems(NOW, 5))).toEqual([
      'majorstock',
      'd001_list',
      'hyslr|2025',
      'hyslr_chg|2025',
      'stock_tot|2025',
      'hyslr|2024',
      'hyslr_chg|2024',
      'stock_tot|2024',
      'hyslr|2023',
      'hyslr_chg|2023',
      'stock_tot|2023',
      'hyslr|2022',
      'hyslr_chg|2022',
      'stock_tot|2022',
      'hyslr|2021',
      'hyslr_chg|2021',
      'stock_tot|2021',
    ]);
  });

  it('회사 1곳당 최대 17개 항목이다 (majorstock 1 + d001 1 + hyslr 5 + hyslr_chg 5 + stock_tot 5)', () => {
    const items = targetOwnershipItems(NOW, 5);
    expect(items).toHaveLength(17);
    const by = (s: string) => items.filter((i) => i.source === s).length;
    expect([
      by('majorstock'),
      by('d001_list'),
      by('hyslr'),
      by('hyslr_chg'),
      by('stock_tot'),
    ]).toEqual([1, 1, 5, 5, 5]);
  });

  it('L … L−4 의 모든 연도에 hyslr 가 있다 (격년 조회 없음, 결정 8)', () => {
    const items = targetOwnershipItems(NOW, 5);
    for (const y of [2025, 2024, 2023, 2022, 2021]) {
      expect(items.filter((i) => i.bsnsYear === y).map((i) => i.source)).toEqual([
        'hyslr',
        'hyslr_chg',
        'stock_tot',
      ]);
    }
    expect(items.filter((i) => i.source === 'hyslr').map((i) => i.bsnsYear)).toEqual([
      2025, 2024, 2023, 2022, 2021,
    ]);
  });

  it('연도 창은 KST 새해에 한 해 이동한다 (새 L 항목 등장)', () => {
    const jan = new Date('2026-12-31T15:00:00.000Z'); // 2027-01-01 00:00 KST
    const dec = new Date('2026-12-31T14:59:59.000Z'); // 2026-12-31 23:59:59 KST
    expect(keys(targetOwnershipItems(dec, 5)).filter((k) => k.endsWith('|2025'))).toHaveLength(3);
    const next = keys(targetOwnershipItems(jan, 5));
    expect(next).toContain('hyslr|2026');
    expect(next).toContain('hyslr|2025'); // 격년 조회가 없으므로 L−1 도 hyslr 대상이다
    expect(next).toContain('hyslr|2024');
    expect(next).not.toContain('hyslr|2021'); // 창 밖
    expect(next).toContain('hyslr_chg|2025');
    expect(next).not.toContain('hyslr_chg|2021');
  });
});

describe('scheduled: 첫 조회·재시도·주간 갱신', () => {
  it('상태가 하나도 없으면 17개 항목 모두 initial', () => {
    const plan = planOwnershipItems([], [], NOW, CFG, SCHED);
    expect(plan).toHaveLength(17);
    expect(plan.every((p) => p.kind === 'initial')).toBe(true);
    expect(keys(plan)).toEqual(keys(targetOwnershipItems(NOW, 5)));
  });

  it('모든 항목이 방금 성공했고 새 공시가 없으면 할 일이 없다', () => {
    expect(planOwnershipItems(freshStates(), [], NOW, CFG, SCHED)).toEqual([]);
  });

  it('배포 전(격년 조회 시절) 15개 상태만 있는 회사는 hyslr|2024·hyslr|2022 두 항목만 initial 로 받는다 (결정 8 롤아웃)', () => {
    // 옛 15개: hyslr 는 2025·2023·2021 뿐이고 hyslr_chg·stock_tot 는 5개 연도 모두
    const oldKeys = new Set(keys(targetOwnershipItems(NOW, 5)));
    oldKeys.delete('hyslr|2024');
    oldKeys.delete('hyslr|2022');
    const states = freshStates().filter((s) => oldKeys.has(ownershipItemKey(s)));
    expect(states).toHaveLength(15);
    expect(states.filter((s) => s.source === 'hyslr').map((s) => s.bsnsYear)).toEqual([
      2025, 2023, 2021,
    ]);

    const plan = planOwnershipItems(states, [], NOW, CFG, SCHED);
    expect(plan).toEqual([
      { source: 'hyslr', bsnsYear: 2024, kind: 'initial' },
      { source: 'hyslr', bsnsYear: 2022, kind: 'initial' },
    ]);
  });

  it('일부 항목만 비어 있으면 그 항목만 initial', () => {
    const states = freshStates().filter((s) => !(s.source === 'stock_tot' && s.bsnsYear === 2022));
    const plan = planOwnershipItems(states, [], NOW, CFG, SCHED);
    expect(plan).toEqual([{ source: 'stock_tot', bsnsYear: 2022, kind: 'initial' }]);
  });

  it('majorstock 은 마지막 성공 후 7일이 지나면 refresh (6일 23시간 59분은 아님)', () => {
    const base = (ms: number) =>
      freshStates().map((s) => (s.source === 'majorstock' ? { ...s, fetchedAt: ago(ms) } : s));
    expect(planOwnershipItems(base(7 * DAY - MIN), [], NOW, CFG, SCHED)).toEqual([]);
    expect(planOwnershipItems(base(7 * DAY), [], NOW, CFG, SCHED)).toEqual([
      { source: 'majorstock', bsnsYear: null, kind: 'refresh' },
    ]);
  });

  it('refreshDays 설정을 따른다 (1일)', () => {
    const states = freshStates().map((s) =>
      s.source === 'majorstock' ? { ...s, fetchedAt: ago(DAY) } : s,
    );
    expect(planOwnershipItems(states, [], NOW, { years: 5, refreshDays: 1 }, SCHED)).toHaveLength(
      1,
    );
    expect(planOwnershipItems(states, [], NOW, { years: 5, refreshDays: 2 }, SCHED)).toHaveLength(
      0,
    );
  });

  it('d001_list 와 다른 연도의 DS002 항목은 오래돼도 자동으로 다시 받지 않는다', () => {
    const states = freshStates(ago(400 * DAY));
    // majorstock 만 7일이 지나 refresh 이고, 나머지는 한 번 성공하면 수동·재시도 때만
    const plan = planOwnershipItems(states, [], NOW, CFG, SCHED);
    expect(plan).toEqual([{ source: 'majorstock', bsnsYear: null, kind: 'refresh' }]);
  });

  it.each([
    [1, 15 * MIN],
    [2, HOUR],
    [3, 6 * HOUR],
    [4, 24 * HOUR],
    [9, 24 * HOUR], // 이후는 24시간 유지
  ])('연속 실패 %i회 항목은 마지막 시도 후 %i ms 가 지나야 retry 다', (n, ms) => {
    const mk = (ageMs: number) =>
      freshStates().map((s) =>
        s.source === 'hyslr_chg' && s.bsnsYear === 2023
          ? { ...s, consecutiveFailures: n, attemptedAt: ago(ageMs) }
          : s,
      );
    expect(planOwnershipItems(mk(ms - 1), [], NOW, CFG, SCHED)).toEqual([]);
    expect(planOwnershipItems(mk(ms), [], NOW, CFG, SCHED)).toEqual([
      { source: 'hyslr_chg', bsnsYear: 2023, kind: 'retry' },
    ]);
  });

  it('성공한 적 없이 실패만 있는 항목도 재시도 간격을 따른다 (간격 안에는 initial 로 다시 받지 않는다)', () => {
    const failedOnly: OwnershipItemStateLike = {
      source: 'majorstock',
      bsnsYear: null,
      fetchedAt: null,
      attemptedAt: ago(5 * MIN),
      consecutiveFailures: 1,
    };
    const states = [failedOnly, ...freshStates().filter((s) => s.source !== 'majorstock')];
    expect(planOwnershipItems(states, [], NOW, CFG, SCHED)).toEqual([]);
    const later = [{ ...failedOnly, attemptedAt: ago(16 * MIN) }, ...states.slice(1)];
    expect(planOwnershipItems(later, [], NOW, CFG, SCHED)).toEqual([
      { source: 'majorstock', bsnsYear: null, kind: 'retry' },
    ]);
  });

  it('재시도 규칙은 7일 주기·이벤트보다 우선한다 (간격 전이면 refresh 도 하지 않는다)', () => {
    const states = freshStates().map((s) =>
      s.source === 'majorstock'
        ? { ...s, fetchedAt: ago(30 * DAY), consecutiveFailures: 2, attemptedAt: ago(10 * MIN) }
        : s,
    );
    expect(planOwnershipItems(states, [], NOW, CFG, SCHED)).toEqual([]);
  });
});

describe('scheduled: D7-B 이벤트 규칙 (P4-26)', () => {
  const trig = (
    category: OwnershipTrigger['category'],
    firstSeenAt: Date,
    rceptDt: string,
  ): OwnershipTrigger => ({ category, firstSeenAt, rceptDt });
  // 항목의 fetched_at = ago(1h) = 2026-12-15 11:00 KST → KST 날짜 2026-12-15, 하한 2026-12-14
  const states = () => freshStates(ago(HOUR));

  it('새 대량보유 공시(first_seen_at > fetched_at, 접수일 최근) → majorstock event', () => {
    const plan = planOwnershipItems(
      states(),
      [trig('large_holding', ago(MIN), '2026-12-15')],
      NOW,
      CFG,
      SCHED,
    );
    expect(plan).toEqual([{ source: 'majorstock', bsnsYear: null, kind: 'event' }]);
  });

  it('first_seen_at 이 fetched_at 이전이면 트리거가 아니다 (이미 반영된 공시)', () => {
    expect(
      planOwnershipItems(
        states(),
        [trig('large_holding', ago(2 * HOUR), '2026-12-15')],
        NOW,
        CFG,
        SCHED,
      ),
    ).toEqual([]);
  });

  it('조회 직후 같은 시각에 본 공시도 트리거가 아니다 (엄격한 > 비교)', () => {
    expect(
      planOwnershipItems(
        states(),
        [trig('large_holding', ago(HOUR), '2026-12-15')],
        NOW,
        CFG,
        SCHED,
      ),
    ).toEqual([]);
  });

  it('백필로 뒤늦게 들어온 옛 접수일(KST(fetched_at) − 1일 보다 이전)은 트리거가 아니다', () => {
    expect(
      planOwnershipItems(
        states(),
        [trig('large_holding', ago(MIN), '2026-12-13')],
        NOW,
        CFG,
        SCHED,
      ),
    ).toEqual([]);
    // 경계: 하루 전 접수일(2026-12-14)은 트리거
    expect(
      planOwnershipItems(
        states(),
        [trig('large_holding', ago(MIN), '2026-12-14')],
        NOW,
        CFG,
        SCHED,
      ),
    ).toHaveLength(1);
  });

  it('조회 직후 보고된 사업보고서는 연도 L 의 DS002 항목 3개(hyslr·hyslr_chg·stock_tot)만 event 로 다시 받는다', () => {
    const plan = planOwnershipItems(
      states(),
      [trig('periodic_report', ago(MIN), '2026-12-15')],
      NOW,
      CFG,
      SCHED,
    );
    expect(plan.map((p) => `${p.source}|${p.bsnsYear}|${p.kind}`).sort()).toEqual(
      ['hyslr_chg|2025|event', 'hyslr|2025|event', 'stock_tot|2025|event'].sort(),
    );
  });

  it('대량보유 공시는 DS002 항목을, 사업보고서는 majorstock 을 일으키지 않는다', () => {
    expect(
      planOwnershipItems(
        states(),
        [trig('large_holding', ago(MIN), '2026-12-15')],
        NOW,
        CFG,
        SCHED,
      ).every((p) => p.source === 'majorstock'),
    ).toBe(true);
    expect(
      planOwnershipItems(
        states(),
        [trig('periodic_report', ago(MIN), '2026-12-15')],
        NOW,
        CFG,
        SCHED,
      ).some((p) => p.source === 'majorstock'),
    ).toBe(false);
  });

  it('성공한 적 없는 항목(fetched_at 없음)은 트리거를 따지지 않는다 (initial 이 이미 다룬다)', () => {
    const s = states().map((x) => (x.source === 'majorstock' ? { ...x, fetchedAt: null } : x));
    const plan = planOwnershipItems(
      s,
      [trig('large_holding', ago(MIN), '2026-12-15')],
      NOW,
      CFG,
      SCHED,
    );
    expect(plan).toEqual([{ source: 'majorstock', bsnsYear: null, kind: 'initial' }]);
  });

  it('조회 후에는(fetched_at 갱신) 같은 공시가 다시 트리거가 되지 않는다 (공시 1건 = 등록 1번)', () => {
    const t = trig('large_holding', ago(MIN), '2026-12-15');
    expect(planOwnershipItems(states(), [t], NOW, CFG, SCHED)).toHaveLength(1);
    const refreshed = freshStates(new Date(NOW.getTime())); // 조회가 끝나 fetched_at = 지금
    expect(planOwnershipItems(refreshed, [t], NOW, CFG, SCHED)).toEqual([]);
  });

  it('KST 날짜 경계: fetched_at 이 KST 자정 직후여도 하한은 KST 날짜 − 1일이다 (UTC 날짜가 아니다)', () => {
    // fetched_at = 2026-12-15 00:30 KST = 2026-12-14T15:30Z → KST 날짜 2026-12-15, 하한 2026-12-14
    const fetched = new Date('2026-12-14T15:30:00.000Z');
    const s = freshStates(fetched);
    const seen = new Date('2026-12-14T16:00:00.000Z');
    expect(
      planOwnershipItems(s, [trig('large_holding', seen, '2026-12-14')], NOW, CFG, SCHED),
    ).toHaveLength(1);
    expect(
      planOwnershipItems(s, [trig('large_holding', seen, '2026-12-13')], NOW, CFG, SCHED),
    ).toHaveLength(0);
  });
});

describe('scheduled: 연도 L 의 no_data 항목 느린 재확인 (공시 직후 DS002 지연 대비)', () => {
  const L_PERIOD = ['hyslr|2025', 'hyslr_chg|2025', 'stock_tot|2025'];
  /** 지정한 항목의 상태를 바꾼 상태 목록 (나머지는 방금 성공) */
  const withState = (
    match: (s: OwnershipItemStateLike) => boolean,
    patch: Partial<OwnershipItemStateLike>,
    base = freshStates(ago(MIN)),
  ) => base.map((s) => (match(s) ? { ...s, ...patch } : s));
  const isLPeriod = (s: OwnershipItemStateLike) =>
    s.bsnsYear === 2025 && s.source !== 'majorstock' && s.source !== 'd001_list';
  const fmt = (plan: Array<{ source: string; bsnsYear: number | null; kind: string }>) =>
    plan.map((p) => `${p.source}|${p.bsnsYear}|${p.kind}`).sort();

  it('연도 L 의 no_data 항목은 마지막 조회 후 refreshDays 가 지나야 refresh 다 (6일 23시간 59분은 아님)', () => {
    const at = (ageMs: number) =>
      withState(isLPeriod, { status: 'no_data', fetchedAt: ago(ageMs), attemptedAt: ago(ageMs) });
    // majorstock 은 이 테스트의 관심이 아니므로 방금 성공으로 둔다 (freshStates 기본)
    expect(planOwnershipItems(at(7 * DAY - MIN), [], NOW, CFG, SCHED)).toEqual([]);
    expect(fmt(planOwnershipItems(at(7 * DAY), [], NOW, CFG, SCHED))).toEqual(
      L_PERIOD.map((k) => `${k}|refresh`).sort(),
    );
  });

  it('refreshDays 설정을 따른다 (1일)', () => {
    const states = withState(isLPeriod, {
      status: 'no_data',
      fetchedAt: ago(DAY),
      attemptedAt: ago(DAY),
    });
    expect(planOwnershipItems(states, [], NOW, { years: 5, refreshDays: 2 }, SCHED)).toEqual([]);
    expect(planOwnershipItems(states, [], NOW, { years: 5, refreshDays: 1 }, SCHED)).toHaveLength(
      3,
    );
  });

  it('상태가 ok 이거나 status 가 없으면 오래돼도 다시 받지 않는다', () => {
    const old = { fetchedAt: ago(30 * DAY), attemptedAt: ago(30 * DAY) };
    expect(
      planOwnershipItems(withState(isLPeriod, { status: 'ok', ...old }), [], NOW, CFG, SCHED),
    ).toEqual([]);
    expect(planOwnershipItems(withState(isLPeriod, { ...old }), [], NOW, CFG, SCHED)).toEqual([]);
  });

  it('연도 L 이 아닌 해의 no_data 항목과 d001_list 의 no_data 는 다시 받지 않는다', () => {
    const old = { status: 'no_data', fetchedAt: ago(60 * DAY), attemptedAt: ago(60 * DAY) };
    const states = withState(
      (s) => (s.bsnsYear !== null && s.bsnsYear < 2025) || s.source === 'd001_list',
      old,
    );
    expect(planOwnershipItems(states, [], NOW, CFG, SCHED)).toEqual([]);
  });

  it('이벤트가 우선한다: 같은 항목에 새 사업보고서가 있으면 kind 는 event 다 (refresh 가 아니다)', () => {
    const states = withState(isLPeriod, {
      status: 'no_data',
      fetchedAt: ago(8 * DAY),
      attemptedAt: ago(8 * DAY),
    });
    const plan = planOwnershipItems(
      states,
      [{ category: 'periodic_report', rceptDt: '2026-12-14', firstSeenAt: ago(MIN) }],
      NOW,
      CFG,
      SCHED,
    );
    expect(fmt(plan)).toEqual(L_PERIOD.map((k) => `${k}|event`).sort());
  });

  it('연속 실패가 있는 no_data 항목은 재시도 간격을 따르고 refresh 로 앞지르지 않는다', () => {
    const mk = (ageMs: number) =>
      withState((s) => s.source === 'hyslr_chg' && s.bsnsYear === 2025, {
        status: 'no_data',
        consecutiveFailures: 2,
        fetchedAt: ago(10 * DAY),
        attemptedAt: ago(ageMs),
      });
    expect(planOwnershipItems(mk(HOUR - 1), [], NOW, CFG, SCHED)).toEqual([]);
    expect(planOwnershipItems(mk(HOUR), [], NOW, CFG, SCHED)).toEqual([
      { source: 'hyslr_chg', bsnsYear: 2025, kind: 'retry' },
    ]);
  });

  it('주간 호출 상한: majorstock 1 + 연도 L 의 no_data 항목 수(0~3) 만큼만 자동 대상이다', () => {
    for (let nd = 0; nd <= 3; nd++) {
      const targets = L_PERIOD.slice(0, nd);
      const states = freshStates(ago(7 * DAY)).map((s) =>
        targets.includes(`${s.source}|${s.bsnsYear}`) ? { ...s, status: 'no_data' } : s,
      );
      const plan = planOwnershipItems(states, [], NOW, CFG, SCHED);
      // majorstock refresh 1 + no_data 항목. ok 항목(다른 연도·d001)은 포함되지 않는다
      expect(plan).toHaveLength(1 + nd);
      expect(plan.every((p) => p.kind === 'refresh')).toBe(true);
    }
  });

  it('수동 실행은 status 와 무관하게 모든 항목을 다시 받는다', () => {
    const states = withState(isLPeriod, { status: 'no_data' });
    const plan = planOwnershipItems(states, [], NOW, CFG, { reason: 'manual' });
    expect(plan).toHaveLength(17);
    expect(plan.every((p) => p.kind === 'manual')).toBe(true);
  });
});

describe('manual', () => {
  it('requestedAt 이 없으면 모든 대상 항목을 manual 로 다시 받는다 (17개)', () => {
    const plan = planOwnershipItems(freshStates(), [], NOW, CFG, { reason: 'manual' });
    expect(plan).toHaveLength(17);
    expect(plan.every((p) => p.kind === 'manual')).toBe(true);
  });

  it('requestedAt 이후에 이미 시도한 항목은 뺀다 (양보 후 재실행에서 중복 호출 방지)', () => {
    const requestedAt = ago(30 * MIN);
    const states = freshStates(ago(HOUR)).map((s, i) =>
      i < 4 ? { ...s, attemptedAt: ago(10 * MIN), fetchedAt: ago(10 * MIN) } : s,
    );
    const plan = planOwnershipItems(states, [], NOW, CFG, { reason: 'manual', requestedAt });
    expect(plan).toHaveLength(13);
    expect(keys(plan)).toEqual(keys(targetOwnershipItems(NOW, 5).slice(4)));
  });

  it('requestedAt 이전의 시도는 다시 받는다 (경계: 같은 시각은 이미 한 것으로 본다)', () => {
    const requestedAt = ago(30 * MIN);
    const old = freshStates(ago(HOUR));
    expect(planOwnershipItems(old, [], NOW, CFG, { reason: 'manual', requestedAt })).toHaveLength(
      17,
    );
    const same = old.map((s, i) => (i === 0 ? { ...s, attemptedAt: requestedAt } : s));
    expect(planOwnershipItems(same, [], NOW, CFG, { reason: 'manual', requestedAt })).toHaveLength(
      16,
    );
  });

  it('수동은 재시도 간격·연속 실패를 무시하고 실패 항목도 다시 받는다', () => {
    const states = freshStates().map((s) =>
      s.source === 'stock_tot' ? { ...s, consecutiveFailures: 3, attemptedAt: ago(MIN) } : s,
    );
    const plan = planOwnershipItems(states, [], NOW, CFG, { reason: 'manual' });
    expect(plan.filter((p) => p.source === 'stock_tot')).toHaveLength(5);
  });
});

describe('연도 바뀜 (P4-7: 새 L 항목은 initial)', () => {
  it('KST 새해에는 새 L(2026)의 DS002 항목 3개(hyslr·hyslr_chg·stock_tot)만 initial 로 나타난다', () => {
    const jan = new Date('2027-01-01T01:00:00.000Z'); // 2027-01-01 10:00 KST → L = 2026
    // 이전 해(L=2025) 기준으로 모두 성공한 상태에서 2021 은 창 밖이라 뺀다
    const states = freshStates(new Date(jan.getTime() - MIN)).filter(
      (s) => s.bsnsYear === null || s.bsnsYear >= 2022,
    );
    const plan = planOwnershipItems(states, [], jan, CFG, SCHED);
    expect(plan.every((p) => p.kind === 'initial')).toBe(true);
    // 새 L 의 3개뿐이다. hyslr 가 해마다 조회되므로 2024·2022 는 이미 상태가 있어 initial 이 아니다
    expect(plan.map((p) => `${p.source}|${p.bsnsYear}`).sort()).toEqual(
      ['hyslr|2026', 'hyslr_chg|2026', 'stock_tot|2026'].sort(),
    );
  });
});

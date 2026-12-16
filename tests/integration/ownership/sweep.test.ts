// P4-7·P4-25·P4-26: 스케줄러 스윕 enqueueDueOwnershipRefreshes — 활성 관심 회사만(상장 여부 무관), 회사당 활성 작업 최대 1건(dedupe),
// 첫 조회 호출 수 ≤ 16 + P (N 곳), 관심 회사에서 뺀 회사는 데이터를 남기고 호출 0, 이벤트(새 대량보유·사업보고서)는 공시 1건당 정확히 1번 등록,
// 백필로 뒤늦게 들어온 옛 접수일은 트리거가 아님, 신규 공시가 없으면 주 1회 상한(회사당 1호출/주).
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { claim } from '@/core/jobs/queue';
import { enqueueJob } from '@/core/jobs/queues';
import { processNextJob } from '@/core/jobs/runner';
import { writeOwnershipRun } from '@/core/ownership/run-state';
import {
  enqueueDueOwnershipRefreshes,
  enqueuePendingManualOwnershipRefreshes,
} from '@/core/ownership/sweep';
import { jobs } from '@/db/schema/ops';
import { createHandlers } from '@/worker/handlers';
import { createTestDb, truncateAll } from '../../support/db';
import { seedListed } from '../../support/fin-bulk';
import { queuedJobs, seedMember } from '../../support/ingestion';
import {
  callKey,
  code,
  createOwnHarness,
  d001Item,
  defaultPolicy,
  ownMajors,
  ownMetas,
  ownPeriods,
  ownSnapshot,
  ownershipLedgerCount,
  seedFilingRow,
  type OwnHarness,
  type OwnPolicy,
} from '../../support/ownership';

const { db, close } = createTestDb({ max: 12 });
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const CFG = { refreshDays: 7 };

beforeEach(async () => {
  await truncateAll(db);
  await seedListed(db, 12);
});
afterAll(async () => close());

/** 연도 L(2025) 의 DS002 3개 출처만 013(공시 직후 아직 비어 있음), 나머지는 기본 응답 */
function emptyLatestYear(): OwnPolicy {
  const d = defaultPolicy();
  const gate =
    (f: typeof d.holder): typeof d.holder =>
    (q) =>
      q.bsnsYear === 2025 ? null : f(q);
  return { holder: gate(d.holder), change: gate(d.change), total: gate(d.total) };
}

const sweep = (h: OwnHarness, cfg = CFG) =>
  enqueueDueOwnershipRefreshes(db, h.clock.now(), cfg, h.captured.logger);
const ownJobs = () => queuedJobs(db, 'ownership.refresh');
const corpsOf = async () =>
  (await ownJobs()).map((j) => (j.payload as { corpCode: string }).corpCode).sort();

/** 큐에 있는 ownership.refresh 작업을 모두 실행한다 (정기 폴링은 없다) */
async function drain(h: OwnHarness, max = 50, cfg = CFG): Promise<number> {
  const handlers = createHandlers({ db, client: h.client, ownership: cfg });
  let n = 0;
  for (let i = 0; i < max; i++) {
    const r = await processNextJob(
      {
        db,
        clock: h.clock,
        logger: h.captured.logger,
        workerId: 'w-own',
        handlers: { 'ownership.refresh': handlers['ownership.refresh']! },
      },
      ['ownership.refresh'],
    );
    if (r === 'idle') return n;
    n++;
  }
  throw new Error('drain: 작업이 끝나지 않습니다');
}

describe('대상 회사와 등록 형태 (P4-7)', () => {
  it('관심 회사가 없으면 등록하지 않는다', async () => {
    const h = createOwnHarness({ db });
    expect(await sweep(h)).toBe(0);
    expect(await ownJobs()).toHaveLength(0);
  });

  it('활성 관심 회사만 등록한다: 관심 회사가 아닌 회사·제외한 회사(effective_to)는 대상이 아니고 비상장 회사도 대상이다 (D1)', async () => {
    const h = createOwnHarness({ db });
    await db.execute(sql`UPDATE corp SET stock_code = NULL WHERE corp_code = ${code(4)}`);
    await seedMember(db, { n: 1 });
    await seedMember(db, { n: 2 });
    await seedMember(db, { n: 3, to: '2026-06-01T00:00:00Z' }); // 제외한 회사
    await seedMember(db, { n: 4 }); // 비상장
    // 5 는 관심 회사가 아니다
    expect(await sweep(h)).toBe(3);
    expect(await corpsOf()).toEqual([code(1), code(2), code(4)]);
  });

  it('등록된 작업: 큐 ownership.refresh, payload {corpCode, reason scheduled}, dedupe ownership.refresh:<corp>, 우선순위 −10', async () => {
    const h = createOwnHarness({ db });
    await seedMember(db, { n: 1 });
    await sweep(h);
    const rows = await ownJobs();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      queue: 'ownership.refresh',
      status: 'queued',
      dedupe_key: `ownership.refresh:${code(1)}`,
      payload: { corpCode: code(1), reason: 'scheduled' },
    });
    const [job] = await db
      .select()
      .from(jobs)
      .where(sql`queue = 'ownership.refresh'`);
    expect(job!.priority).toBe(-10);
  });

  it('여러 번 돌려도 회사마다 한 건뿐이다 (dedupe), 실행 중에도 두 번째를 만들지 않는다', async () => {
    const h = createOwnHarness({ db });
    await seedMember(db, { n: 1 });
    await seedMember(db, { n: 2 });
    expect(await sweep(h)).toBe(2);
    expect(await sweep(h)).toBe(0);
    h.clock.advance(MIN);
    expect(await sweep(h)).toBe(0);
    await claim(db, {
      queues: ['ownership.refresh'],
      workerId: 'w',
      now: h.clock.now(),
      leaseMs: 10 * MIN,
      limit: 1,
    });
    expect(await sweep(h)).toBe(0);
    expect(await ownJobs()).toHaveLength(2);
  });

  it('관리자 수동 등록이 먼저여도 스윕은 같은 회사의 두 번째 작업을 만들지 않고 다른 회사는 등록한다', async () => {
    const h = createOwnHarness({ db });
    await seedMember(db, { n: 1 });
    await seedMember(db, { n: 2 });
    await enqueueJob(
      db,
      'ownership.refresh',
      { corpCode: code(1), reason: 'manual' },
      { now: h.clock.now() },
    );
    expect(await sweep(h)).toBe(1);
    const rows = await ownJobs();
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.dedupe_key === `ownership.refresh:${code(1)}`)!.payload).toEqual({
      corpCode: code(1),
      reason: 'manual',
    });
  });

  it('최근 15분 안에 실패(failed/dead)로 끝난 작업이 있으면 그 회사는 쉬었다가 15분 뒤 다시 등록한다', async () => {
    const h = createOwnHarness({ db });
    await seedMember(db, { n: 1 });
    await seedMember(db, { n: 2 });
    await sweep(h);
    await db.execute(
      sql`UPDATE jobs SET status = 'dead', finished_at = ${h.clock.now()} WHERE dedupe_key = ${`ownership.refresh:${code(1)}`}`,
    );
    h.clock.advance(14 * MIN);
    await sweep(h);
    expect(await corpsOf()).toEqual([code(2)]);
    h.clock.advance(1 * MIN + 1);
    await sweep(h);
    expect(await corpsOf()).toEqual([code(1), code(2)]);
  });

  it('모든 항목이 최근에 성공했으면 등록하지 않는다 (첫 조회 후 7일 안)', async () => {
    const h = createOwnHarness({ db });
    await seedMember(db, { n: 1 });
    await sweep(h);
    await drain(h);
    expect(await ownJobs()).toHaveLength(0);
    h.clock.advance(6 * DAY + 23 * HOUR);
    expect(await sweep(h)).toBe(0);
    h.clock.advance(HOUR);
    expect(await sweep(h)).toBe(1); // 7일 경과: majorstock 주간 갱신
  });
});

describe('P4-7 호출 수 ≤ 16 + P (N 곳 첫 조회, 원장 기준)', () => {
  it('활성 3곳(D001 페이지 1·2·1) + 이전 관심 1곳 + 관심 아님 1곳: 원장 ownership 행 = 16·3 + 4 = 52, 다른 회사는 0', async () => {
    const h = createOwnHarness({ db });
    for (const n of [1, 2, 3]) await seedMember(db, { n });
    await seedMember(db, { n: 4, to: '2026-06-01T00:00:00Z' });
    h.policy({
      d001: (q) => {
        const n = Number(q.corpCode);
        return n === 2 ? [[d001Item(n, 1), d001Item(n, 2)], [d001Item(n, 3)]] : [[d001Item(n, 1)]];
      },
    });
    expect(await sweep(h)).toBe(3);
    expect(await drain(h)).toBe(3);
    const total = await ownershipLedgerCount(db);
    const P = [1, 2, 1];
    const formula = P.reduce((sum, p) => sum + 16 + p, 0);
    expect(total).toBe(16 * 3 + 4);
    expect(total).toBeLessThanOrEqual(formula);
    expect(total).toBe(formula);
    // 대상이 아닌 회사(4: 이전 관심, 5: 관심 아님)는 호출·저장이 없다
    const byCorp = await db.execute(
      sql`SELECT corp_code, count(*)::int AS n FROM api_call_ledger WHERE purpose = 'ownership' GROUP BY corp_code ORDER BY corp_code`,
    );
    expect(byCorp.rows).toEqual([
      { corp_code: code(1), n: 17 },
      { corp_code: code(2), n: 18 },
      { corp_code: code(3), n: 17 },
    ]);
    expect(
      (await ownPeriods(db)).every((p) => [code(1), code(2), code(3)].includes(p.corpCode)),
    ).toBe(true);
  });

  it('관심 회사 11곳(최대)의 첫 조회는 176 + ΣP 번 이하이고(P=1 → 187), 모두 끝나면 더는 등록하지 않는다', async () => {
    const h = createOwnHarness({ db });
    for (let n = 1; n <= 11; n++) await seedMember(db, { n });
    expect(await sweep(h)).toBe(11);
    expect(await drain(h)).toBe(11);
    expect(await ownershipLedgerCount(db)).toBe(11 * 17);
    expect(await ownershipLedgerCount(db)).toBeLessThanOrEqual(176 + 11);
    h.clock.advance(HOUR);
    expect(await sweep(h)).toBe(0);
  });
});

describe('P4-25 관심 회사에서 뺀 회사: 데이터는 남고 다음 스윕은 호출 0', () => {
  it('제외하면 저장된 행은 그대로이고 스윕은 등록하지 않으며 작업이 이미 등록돼 있었어도 호출 0 noop 이다', async () => {
    const h = createOwnHarness({ db });
    const memberId = await seedMember(db, { n: 1 });
    await seedMember(db, { n: 2 });
    await sweep(h);
    await drain(h);
    const before = await ownSnapshot(db);
    const calls = h.fetch.calls.length;
    const ledger = await ownershipLedgerCount(db);

    // 1 번을 제외하기 직전에 7일이 지나 작업이 등록된 상황
    h.clock.advance(7 * DAY);
    await sweep(h);
    expect(await corpsOf()).toEqual([code(1), code(2)]);
    await db.execute(
      sql`UPDATE workspace_member SET effective_to = ${h.clock.now()} WHERE id = ${memberId}`,
    );
    await drain(h); // 이미 등록된 작업을 실행: 1 번은 noop, 2 번만 majorstock 1회
    expect(h.fetch.calls.length - calls).toBe(1);
    expect((await ownershipLedgerCount(db)) - ledger).toBe(1);
    const afterRun = await ownSnapshot(db);
    // 제외한 회사의 행은 한 칸도 바뀌지 않았다 (xmin 포함)
    for (const t of Object.keys(before)) {
      const rowsOf = (snap: Record<string, unknown[]>, c: string) =>
        (snap[t] as Array<{ corp_code: string }>).filter((r) => r.corp_code === c);
      expect(rowsOf(afterRun, code(1)), t).toEqual(rowsOf(before, code(1)));
    }
    expect((await ownMajors(db)).filter((m) => m.corpCode === code(1)).length).toBeGreaterThan(0);

    // 이후 스윕: 제외한 회사는 7일이 더 지나도 등록하지 않는다
    h.clock.advance(8 * DAY);
    await sweep(h);
    expect(await corpsOf()).toEqual([code(2)]);
  });

  it('다시 관심 회사로 추가하면(새 멤버십 행) 저장된 값을 이어 받아 필요한 항목만 갱신한다', async () => {
    const h = createOwnHarness({ db });
    await seedMember(db, { n: 1, to: '2026-06-01T00:00:00Z' });
    expect(await sweep(h)).toBe(0);
    await seedMember(db, { n: 1 });
    expect(await sweep(h)).toBe(1);
  });
});

describe('P4-26 이벤트 트리거: 새 관련 공시 1건 = 등록 1번', () => {
  /** 회사 1 의 첫 조회를 끝내고 fetched_at 을 기준 시각으로 둔다 */
  async function primed() {
    const h = createOwnHarness({ db });
    await seedMember(db, { n: 1 });
    await sweep(h);
    await drain(h);
    h.clock.advance(HOUR);
    return h;
  }

  it('공시가 없으면 조회 직후에는 등록하지 않는다 (7일이 되기 전)', async () => {
    const h = await primed();
    expect(await sweep(h)).toBe(0);
  });

  it('새 대량보유 공시(origin list)가 들어오면 majorstock 한 항목만 event 로 정확히 한 번 등록하고, 실행 후에는 다시 등록하지 않는다', async () => {
    const h = await primed();
    await seedFilingRow(db, {
      n: 1,
      serial: 1,
      category: 'large_holding',
      rceptDt: '2026-12-15',
      firstSeenAt: h.clock.now(),
    });
    expect(await sweep(h)).toBe(1);
    expect(await sweep(h)).toBe(0); // 같은 tick 에 다시 돌려도 dedupe
    const before = h.queries().length;
    await drain(h);
    expect(h.queries().slice(before).map(callKey)).toEqual(['majorstock']);
    // 실행 뒤 fetched_at > first_seen_at 이므로 같은 공시가 다시 일으키지 않는다
    h.clock.advance(HOUR);
    expect(await sweep(h)).toBe(0);
    expect(await drain(h)).toBe(0);
  });

  it('새 사업보고서 공시는 연도 L(2025)의 DS002 항목 3개(hyslr·hyslr_chg·stock_tot)만 3번 호출한다', async () => {
    const h = await primed();
    await seedFilingRow(db, {
      n: 1,
      serial: 2,
      category: 'periodic_report',
      rceptDt: '2026-12-15',
      firstSeenAt: h.clock.now(),
    });
    expect(await sweep(h)).toBe(1);
    const before = h.queries().length;
    await drain(h);
    expect(h.queries().slice(before).map(callKey).sort()).toEqual(
      ['hyslr/2025', 'hyslr_chg/2025', 'stock_tot/2025'].sort(),
    );
    h.clock.advance(HOUR);
    expect(await sweep(h)).toBe(0);
  });

  it('공시 2건이 연달아 들어와도 작업은 1건이고 한 번의 실행으로 둘 다 반영된다 (등록 1 · 호출 1)', async () => {
    const h = await primed();
    for (const serial of [3, 4]) {
      await seedFilingRow(db, {
        n: 1,
        serial,
        category: 'large_holding',
        rceptDt: '2026-12-15',
        firstSeenAt: h.clock.now(),
      });
    }
    expect(await sweep(h)).toBe(1);
    expect(await sweep(h)).toBe(0);
    const before = h.queries().length;
    await drain(h);
    expect(h.queries().length - before).toBe(1);
  });

  it('백필로 뒤늦게 들어온 옛 접수일(조회 하루 전보다 이전)의 공시는 트리거가 아니다', async () => {
    const h = await primed();
    await seedFilingRow(db, {
      n: 1,
      serial: 5,
      category: 'large_holding',
      rceptDt: '2026-12-01', // 90일 백필이 조회 뒤에 끝나며 들어온 옛 공시
      firstSeenAt: h.clock.now(),
      isBackfill: true,
    });
    expect(await sweep(h)).toBe(0);
  });

  it('origin 이 list 가 아닌 공시(report_discovery)와 다른 카테고리 공시는 트리거가 아니다', async () => {
    const h = await primed();
    await seedFilingRow(db, {
      n: 1,
      serial: 6,
      category: 'large_holding',
      rceptDt: '2026-12-15',
      firstSeenAt: h.clock.now(),
      origin: 'report_discovery',
    });
    await seedFilingRow(db, {
      n: 1,
      serial: 7,
      category: 'merger',
      rceptDt: '2026-12-15',
      firstSeenAt: h.clock.now(),
    });
    expect(await sweep(h)).toBe(0);
  });

  it('다른 회사의 공시는 이 회사의 트리거가 아니다', async () => {
    const h = createOwnHarness({ db });
    await seedMember(db, { n: 1 });
    await seedMember(db, { n: 2 });
    await sweep(h);
    await drain(h);
    h.clock.advance(HOUR);
    await seedFilingRow(db, {
      n: 2,
      serial: 8,
      category: 'large_holding',
      rceptDt: '2026-12-15',
      firstSeenAt: h.clock.now(),
    });
    expect(await sweep(h)).toBe(1);
    expect(await corpsOf()).toEqual([code(2)]);
  });

  it('조회가 끝나기 전에 이미 본 공시(first_seen_at < fetched_at)는 트리거가 아니다', async () => {
    const h = createOwnHarness({ db });
    await seedMember(db, { n: 1 });
    const seen = new Date(h.clock.now().getTime() - HOUR);
    await seedFilingRow(db, {
      n: 1,
      serial: 9,
      category: 'large_holding',
      rceptDt: '2026-12-15',
      firstSeenAt: seen,
    });
    await sweep(h);
    await drain(h);
    h.clock.advance(HOUR);
    expect(await sweep(h)).toBe(0);
  });
});

describe('P4-26 주간 상한: 신규 공시가 없으면 회사당 주 1호출', () => {
  it('11곳을 처음 받은 뒤 7일 동안 하루 4번 스윕해도(신규 공시 없음) 호출은 0, 7일째에 회사당 majorstock 1건씩 총 11건', async () => {
    const h = createOwnHarness({ db });
    for (let n = 1; n <= 11; n++) await seedMember(db, { n });
    await sweep(h);
    await drain(h);
    const base = await ownershipLedgerCount(db);
    expect(base).toBe(11 * 17);
    const start = h.clock.now().getTime();
    // 7일 − 1시간까지 6시간 간격으로 스윕
    for (let t = 6 * HOUR; t < 7 * DAY - HOUR; t += 6 * HOUR) {
      h.clock.set(new Date(start + t));
      expect(await sweep(h)).toBe(0);
    }
    expect(await ownershipLedgerCount(db)).toBe(base);
    // 7일째
    h.clock.set(new Date(start + 7 * DAY));
    expect(await sweep(h)).toBe(11);
    await drain(h);
    expect((await ownershipLedgerCount(db)) - base).toBe(11);
    // 이어지는 같은 주에는 더 호출하지 않는다
    h.clock.set(new Date(start + 7 * DAY + 3 * DAY));
    expect(await sweep(h)).toBe(0);
    expect((await ownershipLedgerCount(db)) - base).toBe(11);
  });

  it('주간 상한 공식: W ≤ ceil(7 / refreshDays) + E_5% + 3·E_annual — 이번 한 주에 새 대량보유 1건·새 사업보고서 1건이면 상한 5, 실제 4', async () => {
    const h = createOwnHarness({ db });
    await seedMember(db, { n: 1 });
    await sweep(h);
    await drain(h);
    const base = await ownershipLedgerCount(db);
    const start = h.clock.now().getTime();
    h.clock.set(new Date(start + 2 * DAY));
    await seedFilingRow(db, {
      n: 1,
      serial: 1,
      category: 'large_holding',
      rceptDt: '2026-12-17',
      firstSeenAt: h.clock.now(),
    });
    await sweep(h);
    await drain(h);
    h.clock.set(new Date(start + 4 * DAY));
    await seedFilingRow(db, {
      n: 1,
      serial: 2,
      category: 'periodic_report',
      rceptDt: '2026-12-19',
      firstSeenAt: h.clock.now(),
    });
    await sweep(h);
    await drain(h);
    h.clock.set(new Date(start + 7 * DAY));
    await sweep(h);
    await drain(h);
    const weekly = (await ownershipLedgerCount(db)) - base;
    // 이벤트 1(majorstock, 2일째) + 이벤트 3(DS002 L, 4일째). 이벤트 갱신이 majorstock 의 마지막 성공 시각을 옮기므로
    // 7일째에는 주간 갱신이 아직 필요 없다 (2일째로부터 5일). 상한 5 안에서 4번이다
    expect(weekly).toBe(1 + 3);
    const ceil = Math.ceil(7 / CFG.refreshDays) + 1 + 3 * 1;
    expect(weekly).toBeLessThanOrEqual(ceil);
  });

  it('연도 L 의 DS002 가 no_data 인 회사는 refreshDays 마다 그 항목(최대 3개)만 다시 확인한다: 주기마다 majorstock 1 + 3 = 4호출, 자료가 오면 이후는 majorstock 만 (공시 직후 지연 대비)', async () => {
    const h = createOwnHarness({ db });
    const cfg = { refreshDays: 3 }; // 연말(KST 새해)을 넘기지 않도록 짧은 주기로 본다
    await seedMember(db, { n: 1 });
    // 연도 L(2025) 의 DS002 3개는 아직 비어 있다 (013), 다른 연도는 정상
    h.policy(emptyLatestYear());
    await sweep(h, cfg);
    await drain(h, 50, cfg);
    const first = await ownershipLedgerCount(db);
    expect(first).toBe(17);
    expect(
      (await ownPeriods(db))
        .filter((p) => p.bsnsYear === 2025)
        .map((p) => p.status)
        .sort(),
    ).toEqual(['no_data', 'no_data', 'no_data']);
    const start = h.clock.now().getTime();

    // 주기가 되기 전에는 스윕해도 등록하지 않는다
    h.clock.set(new Date(start + 3 * DAY - HOUR));
    expect(await sweep(h, cfg)).toBe(0);
    expect(await ownershipLedgerCount(db)).toBe(first);

    // 3일째: majorstock 1 + 연도 L no_data 3 = 4호출 (ok 인 다른 연도·D001 은 받지 않는다)
    h.clock.set(new Date(start + 3 * DAY));
    expect(await sweep(h, cfg)).toBe(1);
    let before = h.queries().length;
    await drain(h, 50, cfg);
    expect(h.queries().slice(before).map(callKey).sort()).toEqual([
      'hyslr/2025',
      'hyslr_chg/2025',
      'majorstock',
      'stock_tot/2025',
    ]);
    expect((await ownershipLedgerCount(db)) - first).toBe(4);

    // 이번에도 비어 있었으니 다시 한 주기를 기다린다 (그 전에는 등록 없음)
    h.clock.set(new Date(start + 5 * DAY));
    expect(await sweep(h, cfg)).toBe(0);

    // 자료가 오기 시작하면(ok) 한 번 더 받고, 그 다음 주기부터는 majorstock 만
    h.policy(defaultPolicy());
    h.clock.set(new Date(start + 6 * DAY));
    expect(await sweep(h, cfg)).toBe(1);
    before = h.queries().length;
    await drain(h, 50, cfg);
    expect(h.queries().slice(before)).toHaveLength(4);
    expect(
      (await ownPeriods(db)).filter((p) => p.bsnsYear === 2025).every((p) => p.status === 'ok'),
    ).toBe(true);
    h.clock.set(new Date(start + 9 * DAY));
    expect(await sweep(h, cfg)).toBe(1);
    before = h.queries().length;
    await drain(h, 50, cfg);
    expect(h.queries().slice(before).map(callKey)).toEqual(['majorstock']);
  });

  it('새 사업보고서 이벤트가 no_data 재확인보다 우선한다 (같은 3개 항목을 한 번만 받는다)', async () => {
    const h = createOwnHarness({ db });
    await seedMember(db, { n: 1 });
    h.policy(emptyLatestYear());
    await sweep(h);
    await drain(h);
    const start = h.clock.now().getTime();
    // 1일째 사업보고서 공시가 새로 들어와 이벤트로 3개 항목을 받는다 (이때도 비어 있다)
    h.clock.set(new Date(start + DAY));
    await seedFilingRow(db, {
      n: 1,
      serial: 1,
      category: 'periodic_report',
      rceptDt: '2026-12-16',
      firstSeenAt: h.clock.now(),
    });
    expect(await sweep(h)).toBe(1);
    const before = h.queries().length;
    await drain(h);
    expect(h.queries().slice(before).map(callKey).sort()).toEqual([
      'hyslr/2025',
      'hyslr_chg/2025',
      'stock_tot/2025',
    ]);
    // 조회 직후에는 이벤트도 no_data 재확인도 해당이 없다
    h.clock.set(new Date(start + 2 * DAY));
    expect(await sweep(h)).toBe(0);
  });

  it('refreshDays 를 줄이면(1일) 주기가 그만큼 빨라진다 (설정 반영)', async () => {
    const h = createOwnHarness({ db });
    await seedMember(db, { n: 1 });
    await sweep(h, { refreshDays: 1 });
    await drain(h);
    h.clock.advance(DAY);
    expect(await sweep(h, { refreshDays: 1 })).toBe(1);
    expect(await sweep(h, { refreshDays: 7 })).toBe(0);
  });
});

describe('실행 후 상태', () => {
  it('첫 조회를 끝낸 뒤 D001 메타·대량보유가 저장되고 정지한 작업은 모두 succeeded 이다', async () => {
    const h = createOwnHarness({ db });
    await seedMember(db, { n: 1 });
    await sweep(h);
    await drain(h);
    expect((await ownMetas(db)).length).toBeGreaterThan(0);
    const rows = await db.select().from(jobs);
    expect(rows.map((r) => r.status)).toEqual(['succeeded']);
  });
});

describe('보류된 수동 요청(ownership_run.pendingManual)의 스윕 재등록 (P4-2)', () => {
  const REQ = '2026-12-15T02:00:00.000Z';
  const mark = (corp: string, at = REQ) =>
    writeOwnershipRun(
      db,
      {
        corpCode: corp,
        outcome: 'deferred',
        stopReason: 'maintenance',
        pendingManual: { set: at },
      },
      new Date('2026-12-15T03:00:00.000Z'),
    );

  it('기록이 있는 활성 회사는 같은 requestedAt 의 수동 작업으로 등록하고(계획이 비어 있어도), 기록이 없는 회사는 scheduled 로 등록한다', async () => {
    const h = createOwnHarness({ db });
    await seedMember(db, { n: 1 });
    await seedMember(db, { n: 2 });
    await sweep(h); // 두 회사 첫 조회 등록
    await drain(h);
    expect(await ownershipLedgerCount(db)).toBe(34);
    await mark(code(1));
    h.clock.advance(HOUR); // 할 일이 있는 scheduled 계획은 없다
    expect(await sweep(h)).toBe(1);
    const queued = await ownJobs();
    expect(queued).toHaveLength(1);
    expect(queued[0]!.payload).toEqual({ corpCode: code(1), reason: 'manual', requestedAt: REQ });
    expect(queued[0]!.dedupe_key).toBe(`ownership.refresh:${code(1)}`);
  });

  it('기록이 있으면 첫 조회가 필요한 회사도 scheduled 대신 수동 작업으로 등록한다', async () => {
    const h = createOwnHarness({ db });
    await seedMember(db, { n: 1 });
    await mark(code(1));
    expect(await sweep(h)).toBe(1);
    expect((await ownJobs())[0]!.payload).toEqual({
      corpCode: code(1),
      reason: 'manual',
      requestedAt: REQ,
    });
  });

  it('이미 활성 작업이 있으면 두 번째를 만들지 않는다 (dedupe, 반환 0)', async () => {
    const h = createOwnHarness({ db });
    await seedMember(db, { n: 1 });
    await mark(code(1));
    expect(await sweep(h)).toBe(1);
    expect(await sweep(h)).toBe(0);
    expect(await ownJobs()).toHaveLength(1);
    expect(await enqueuePendingManualOwnershipRefreshes(db, h.clock.now(), h.captured.logger)).toBe(
      0,
    );
    expect(await ownJobs()).toHaveLength(1);
  });

  it('관심 회사에서 뺀 회사나 관심 회사가 아닌 회사의 기록은 등록하지 않는다', async () => {
    const h = createOwnHarness({ db });
    const memberId = await seedMember(db, { n: 1 });
    await seedMember(db, { n: 2 });
    await mark(code(1));
    await mark(code(3)); // 멤버십이 없는 회사
    await db.execute(
      sql`UPDATE workspace_member SET effective_to = ${h.clock.now()} WHERE id = ${memberId}`,
    );
    await sweep(h);
    expect(await corpsOf()).toEqual([code(2)]);
    expect((await ownJobs())[0]!.payload).toEqual({ corpCode: code(2), reason: 'scheduled' });
    expect(await enqueuePendingManualOwnershipRefreshes(db, h.clock.now(), h.captured.logger)).toBe(
      0,
    );
  });

  it('회사별 기록이 독립이다: 두 회사 모두 기록이 있으면 각자 자기 requestedAt 으로 등록한다', async () => {
    const h = createOwnHarness({ db });
    await seedMember(db, { n: 1 });
    await seedMember(db, { n: 2 });
    await mark(code(1), '2026-12-15T01:00:00.000Z');
    await mark(code(2), '2026-12-15T02:00:00.000Z');
    expect(await sweep(h)).toBe(2);
    const byCorp = Object.fromEntries(
      (await ownJobs()).map((j) => [
        (j.payload as { corpCode: string }).corpCode,
        (j.payload as { requestedAt: string }).requestedAt,
      ]),
    );
    expect(byCorp).toEqual({
      [code(1)]: '2026-12-15T01:00:00.000Z',
      [code(2)]: '2026-12-15T02:00:00.000Z',
    });
  });

  it('enqueuePendingManualOwnershipRefreshes: 기록이 없으면 0이고 scheduled 작업은 등록하지 않는다 (자동 등록이 꺼진 경우의 경로)', async () => {
    const h = createOwnHarness({ db });
    await seedMember(db, { n: 1 });
    expect(await enqueuePendingManualOwnershipRefreshes(db, h.clock.now())).toBe(0);
    expect(await ownJobs()).toHaveLength(0);
    await mark(code(1));
    expect(await enqueuePendingManualOwnershipRefreshes(db, h.clock.now())).toBe(1);
    expect((await ownJobs())[0]!.payload).toEqual({
      corpCode: code(1),
      reason: 'manual',
      requestedAt: REQ,
    });
  });
});

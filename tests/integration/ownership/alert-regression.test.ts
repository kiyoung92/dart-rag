// P4-M3 (P4-20): 폴링 → 알림 → D7-B 트리거 → 스윕 → 지분 갱신 사슬 회귀
// - 대량보유 알림 설정 켬 → 알림(+ 전달 행), 끔 → 알림 없음 (Phase 1 분류·알림 규칙이 지분 기능 때문에 바뀌지 않았다)
// - 지분 갱신(트리거로 등록된 ownership.refresh)은 alert·notification_delivery·notify.slack 작업·filing 을 한 칸도 바꾸지 않는다
//   (행 전체와 xmin 까지 같다), 분류기 버전도 그대로다
// - 토글 변경은 이후 공시에만 적용되고 이미 만들어진 알림은 그대로다
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { CLASSIFIER_VERSION } from '@/core/classify/rules';
import { runPoll } from '@/core/ingestion/poll';
import { claim } from '@/core/jobs/queue';
import { processNextJob } from '@/core/jobs/runner';
import { createAlertOutboxHook } from '@/core/notifications/outbox';
import { enqueueDueOwnershipRefreshes } from '@/core/ownership/sweep';
import { setLargeHoldingAlert } from '@/core/workspace/service';
import { alert } from '@/db/schema/alerts';
import { filing } from '@/db/schema/filings';
import { createHandlers } from '@/worker/handlers';
import { createTestDb, truncateAll } from '../../support/db';
import { seedListed } from '../../support/fin-bulk';
import {
  createIngestHarness,
  listItem,
  paged,
  queuedJobs,
  seedMember,
} from '../../support/ingestion';
import {
  alertCounts,
  callKey,
  code,
  createOwnHarness,
  ownMajors,
  ownershipLedgerCount,
  type OwnHarness,
} from '../../support/ownership';

const { db, close } = createTestDb({ max: 12 });
const HOUR = 3_600_000;
const POLL = { lookbackDays: 7, pageCount: 100 };
const CFG = { refreshDays: 7 };
const LARGE = '주식등의대량보유상황보고서(일반)';
const hook = createAlertOutboxHook({ slackEnabled: true, slackMaxRetries: 3 });

beforeEach(async () => {
  await truncateAll(db);
  await seedListed(db, 12);
  await seedMember(db, { n: 1, largeHoldingAlert: true }); // A: 켬
  await seedMember(db, { n: 2, largeHoldingAlert: false }); // B: 끔
});
afterAll(async () => close());

const sweep = (h: OwnHarness) =>
  enqueueDueOwnershipRefreshes(db, h.clock.now(), CFG, h.captured.logger);

/** 큐에 있는 ownership.refresh 작업을 모두 실행한다 */
async function drain(h: OwnHarness): Promise<number> {
  const handlers = createHandlers({ db, client: h.client, ownership: CFG });
  let n = 0;
  for (let i = 0; i < 50; i++) {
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

/** 폴링 하네스: 지분 하네스와 같은 시각을 쓰도록 맞춘다 */
function pollWith(own: OwnHarness, filings: () => Array<[number, string]>) {
  const ing = createIngestHarness({ db, start: own.clock.now().toISOString() });
  ing.onList((q) =>
    paged([
      filings()
        .filter(([n]) => code(n) === q.corpCode)
        .map(([n, no]) => listItem(n, { report_nm: LARGE, rcept_no: no, rcept_dt: '20261215' })),
    ])(q),
  );
  return async () => {
    ing.clock.set(own.clock.now());
    return runPoll(
      {
        db,
        client: ing.client,
        clock: ing.clock,
        logger: ing.captured.logger,
        onAlertCreated: hook,
      },
      POLL,
      { kind: 'manual' },
    );
  };
}

/** 알림·전달·공시·알림 전송 작업의 전체 행 + xmin (한 글자도 바뀌지 않았는지 보려고) */
async function snapshot() {
  const rows = async (q: ReturnType<typeof sql>) => (await db.execute(q)).rows;
  return {
    alert: await rows(sql`SELECT a.*, a.xmin::text AS xmin FROM alert a ORDER BY a.id`),
    delivery: await rows(
      sql`SELECT d.*, d.xmin::text AS xmin FROM notification_delivery d ORDER BY d.id`,
    ),
    filing: await rows(sql`SELECT f.*, f.xmin::text AS xmin FROM filing f ORDER BY f.rcept_no`),
    slackJobs: await rows(
      sql`SELECT j.id, j.status, j.payload, j.xmin::text AS xmin FROM jobs j WHERE j.queue = 'notify.slack' ORDER BY j.id`,
    ),
  };
}

/** 첫 조회를 끝내 둔다 (이후의 새 대량보유 공시가 이벤트 트리거가 되게) */
async function primed() {
  const h = createOwnHarness({ db });
  expect(await sweep(h)).toBe(2);
  expect(await drain(h)).toBe(2);
  h.clock.advance(HOUR);
  return h;
}

describe('P4-20: 폴링 → 알림 → 트리거 → 지분 갱신 사슬에서 알림은 바뀌지 않는다', () => {
  it('설정 켬은 알림(+ 전달 행), 끔은 알림 없음이고, 이후 지분 갱신은 알림·전달·공시·작업을 한 칸도 바꾸지 않는다', async () => {
    const h = await primed();
    const baseline = await alertCounts(db);
    expect(baseline).toEqual({ alerts: 0, deliveries: 0 });

    // 1) 폴링: 같은 5% 보고가 두 회사에 새로 들어온다
    const poll = pollWith(h, () => [
      [1, '20261215000001'],
      [2, '20261215000002'],
    ]);
    const res = await poll();
    expect(res).toMatchObject({ status: 'success', itemsNew: 2, alerts: 1 });
    const alerts = await db.select().from(alert);
    expect(alerts.map((a) => [a.corpCode, a.category, a.readAt])).toEqual([
      [code(1), 'large_holding', null],
    ]);
    expect(await alertCounts(db)).toEqual({ alerts: 1, deliveries: 1 });
    const filings = await db.select().from(filing);
    expect(filings).toHaveLength(2);
    expect(new Set(filings.map((f) => f.category))).toEqual(new Set(['large_holding']));
    expect(new Set(filings.map((f) => f.classifierVersion))).toEqual(new Set([CLASSIFIER_VERSION]));

    // 2) 알림 상태를 고정한다
    const before = await snapshot();
    expect(before.alert).toHaveLength(1);
    expect(before.delivery).toHaveLength(1);
    expect(before.slackJobs).toHaveLength(1);

    // 3) 스윕: D7-B 트리거가 두 회사 모두에 majorstock 한 항목을 등록한다 (알림 설정과 무관)
    expect(await sweep(h)).toBe(2);
    expect((await queuedJobs(db, 'ownership.refresh')).map((j) => j.status)).toEqual([
      'queued',
      'queued',
    ]);
    const queriesBefore = h.queries().length;
    const ledgerBefore = await ownershipLedgerCount(db);
    expect(await drain(h)).toBe(2);
    expect(h.queries().slice(queriesBefore).map(callKey).sort()).toEqual([
      'majorstock',
      'majorstock',
    ]);
    expect(await ownershipLedgerCount(db)).toBeGreaterThan(ledgerBefore);
    expect((await ownMajors(db)).length).toBeGreaterThan(0);

    // 4) 지분 갱신 뒤에도 알림·전달·공시·전송 작업은 바이트까지 같다
    const after = await snapshot();
    expect(after).toEqual(before);
    expect(await alertCounts(db)).toEqual({ alerts: 1, deliveries: 1 });
    // A 의 알림은 그대로 남아 있고 안 읽음이다
    const [a] = await db
      .select()
      .from(alert)
      .where(eq(alert.corpCode, code(1)));
    expect(a).toBeDefined();
    expect(a!.readAt).toBeNull();
    // 분류기 버전은 그대로다
    expect(
      (await db.select().from(filing)).every((f) => f.classifierVersion === CLASSIFIER_VERSION),
    ).toBe(true);
    // 지분 갱신이 알림 전송 작업을 만들지 않았다 (notify.slack 은 폴링이 만든 1건뿐)
    expect(await queuedJobs(db, 'notify.slack')).toHaveLength(1);
  });

  it('토글 변경은 이후 공시에만 적용된다: 끔→켬은 새 공시만 알림, 켬→끔은 기존 알림을 지우지 않는다', async () => {
    const h = await primed();
    const filings: Array<[number, string]> = [[2, '20261215000011']];
    const poll = pollWith(h, () => filings);
    const ctx = () => ({ now: h.clock.now(), actor: 'admin' });

    // B(끔): 공시는 저장되지만 알림은 없다
    await poll();
    expect(await db.select().from(alert)).toHaveLength(0);
    expect(await db.select().from(filing)).toHaveLength(1);

    // 지분 갱신(트리거)이 돌아도 여전히 알림은 없다
    expect(await sweep(h)).toBeGreaterThan(0);
    await drain(h);
    expect(await alertCounts(db)).toEqual({ alerts: 0, deliveries: 0 });

    // B 를 켜면: 이미 저장된 공시는 재평가되지 않고, 새 공시만 알림이다
    h.clock.advance(HOUR);
    await setLargeHoldingAlert(db, code(2), true, ctx());
    filings.push([2, '20261215000012']);
    await poll();
    let alerts = await db.select().from(alert).orderBy(alert.rceptNo);
    expect(alerts.map((x) => x.rceptNo)).toEqual(['20261215000012']);
    const kept = alerts[0]!;
    const snap = await snapshot();

    // 새 이벤트 → 지분 갱신 → 알림은 그대로
    h.clock.advance(HOUR);
    expect(await sweep(h)).toBeGreaterThan(0);
    await drain(h);
    expect(await snapshot()).toEqual(snap);

    // B 를 다시 끄면: 이미 만든 알림은 그대로, 이후 공시는 알림 없음
    h.clock.advance(HOUR);
    await setLargeHoldingAlert(db, code(2), false, ctx());
    filings.push([2, '20261215000013']);
    await poll();
    alerts = await db.select().from(alert).orderBy(alert.rceptNo);
    expect(alerts).toEqual([kept]);
    expect(await db.select().from(filing)).toHaveLength(3);
  });

  it('대조: 트리거가 없으면 지분 갱신 작업이 등록되지 않는다 (사슬의 실제 입력이 폴링이다)', async () => {
    const h = await primed();
    expect(await sweep(h)).toBe(0);
    expect(await queuedJobs(db, 'ownership.refresh')).toHaveLength(0);
  });

  it('대조: 실행 중인 작업이 있어도 알림 전송 큐(notify.slack)는 지분 작업이 건드리지 않는다', async () => {
    const h = await primed();
    const poll = pollWith(h, () => [[1, '20261215000021']]);
    await poll();
    const slackBefore = await queuedJobs(db, 'notify.slack');
    expect(slackBefore).toHaveLength(1);
    expect(await sweep(h)).toBeGreaterThan(0);
    // 지분 작업을 하나 잡아 실행 중으로 만들어도 전송 큐 작업은 그대로 대기다
    await claim(db, {
      queues: ['ownership.refresh'],
      workerId: 'w-x',
      now: h.clock.now(),
      leaseMs: 10 * 60_000,
      limit: 1,
    });
    expect(await queuedJobs(db, 'notify.slack')).toEqual(slackBefore);
  });
});

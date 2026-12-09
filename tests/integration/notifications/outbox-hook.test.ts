// M4-1, M4-2: 트랜잭셔널 아웃박스 — poll.run 이 알림을 만들 때 같은 트랜잭션에서 전송 행 + notify.slack 작업을 만든다.
// - 훅 오류는 공시·알림·전송 행·작업을 함께 롤백한다 (다음 폴링이 다시 처리)
// - 웹훅이 없으면 skipped/webhook_unset 행만 만들고 작업은 없다
// - 백필·따라잡기 백필은 알림을 만들지 않으므로 훅이 호출되지 않는다. M4 이전 알림에는 행·작업·POST 가 생기지 않는다
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { runPoll } from '@/core/ingestion/poll';
import { processNextJob, queuesForLane } from '@/core/jobs/runner';
import { enqueueJob } from '@/core/jobs/queues';
import {
  composeAlertHooks,
  createAlertOutboxHook,
  slackJobMaxAttempts,
} from '@/core/notifications/outbox';
import { addCompany } from '@/core/workspace/service';
import { alert, notificationDelivery } from '@/db/schema/alerts';
import { filing } from '@/db/schema/filings';
import { jobs } from '@/db/schema/ops';
import { tick } from '@/worker/scheduler';
import { createHandlers } from '@/worker/handlers';
import { createTestDb, truncateAll } from '../../support/db';
import {
  SCHEDULE,
  createIngestHarness,
  listItem,
  markMasterAndMarketFresh,
  paged,
  queuedJobs,
  seedCorps,
  seedMember,
} from '../../support/ingestion';
import { createSlackHarness, seedAlert, slackJobs, WEBHOOK_URL } from '../../support/slack';
import { createFakeFetch } from '../../support/fake-fetch';
import { noopSlackPacer } from '@/core/notifications/pacer';
import type { SlackWorkerDeps } from '@/core/notifications/types';

const { db, close } = createTestDb();
const POLL = { lookbackDays: 7, pageCount: 100 };
const MERGER = '주요사항보고서(회사합병결정)';
const IR = '기업설명회(IR)개최';

beforeEach(async () => {
  await truncateAll(db);
  await seedCorps(db, 3);
  await seedMember(db, { n: 1 });
  await seedMember(db, { n: 2 });
});
afterAll(async () => close());

type Harness = ReturnType<typeof createIngestHarness>;
const poll = (h: Harness, hook?: Parameters<typeof runPoll>[0]['onAlertCreated']) =>
  runPoll(
    { db, client: h.client, clock: h.clock, logger: h.captured.logger, onAlertCreated: hook },
    POLL,
    { kind: 'manual' },
  );

const slackDeps = (webhookUrl: string | undefined, maxRetries = 3): SlackWorkerDeps => {
  const fake = createFakeFetch();
  return {
    fetch: fake.fetch,
    ...(webhookUrl ? { webhookUrl } : {}),
    maxRetries,
    appBaseUrl: 'https://app.example.test',
    dartViewerTemplate: 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo={rcept_no}',
    timeoutMs: 5000,
    pacer: noopSlackPacer,
  };
};

describe('M4-1: 새 알림 → 전송 행 + 작업 (같은 트랜잭션)', () => {
  it('알림 1건당 notification_delivery(slack, pending, attempts 0) 1행과 notify.slack 작업 1건이 생긴다', async () => {
    const h = createIngestHarness({ db });
    h.onList(paged([[listItem(1, { rcept_no: '20260302000001', report_nm: MERGER })]]));
    await poll(h, createAlertOutboxHook({ slackEnabled: true, slackMaxRetries: 3 }));

    const [a] = await db.select().from(alert);
    const deliveries = await db.select().from(notificationDelivery);
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({
      alertId: a!.id,
      channel: 'slack',
      status: 'pending',
      attempts: 0,
      lastError: null,
      sentAt: null,
    });
    // 알림 생성 시각(가짜 시계)과 같은 시각으로 기록된다
    expect(deliveries[0]!.createdAt.getTime()).toBe(a!.createdAt.getTime());
    expect(deliveries[0]!.updatedAt.getTime()).toBe(a!.createdAt.getTime());

    const queued = await slackJobs(db);
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({
      queue: 'notify.slack',
      status: 'queued',
      payload: { alertId: a!.id },
      dedupeKey: `notify.slack:${a!.id}`,
      maxAttempts: 5, // SLACK_MAX_RETRIES(3) + 2
    });
    expect(queued[0]!.runAfter.getTime()).toBe(a!.createdAt.getTime());
  });

  it('작업의 max_attempts 는 SLACK_MAX_RETRIES + 2 (0 → 2, 10 → 12)', async () => {
    expect(slackJobMaxAttempts(0)).toBe(2);
    expect(slackJobMaxAttempts(3)).toBe(5);
    expect(slackJobMaxAttempts(10)).toBe(12);
    const h = createIngestHarness({ db });
    h.onList(paged([[listItem(1, { rcept_no: '20260302000001', report_nm: MERGER })]]));
    await poll(h, createAlertOutboxHook({ slackEnabled: true, slackMaxRetries: 0 }));
    expect((await slackJobs(db))[0]!.maxAttempts).toBe(2);
  });

  it('여러 알림은 알림마다 하나씩 (개별 전송, 묶지 않음)', async () => {
    const h = createIngestHarness({ db });
    h.onList((q) =>
      paged([
        [
          listItem(Number(q.corpCode), {
            rcept_no: `2026030200000${Number(q.corpCode)}`,
            report_nm: MERGER,
          }),
        ],
      ])(q),
    );
    await poll(h, createAlertOutboxHook({ slackEnabled: true, slackMaxRetries: 3 }));
    expect(await db.select().from(alert)).toHaveLength(2);
    expect(await db.select().from(notificationDelivery)).toHaveLength(2);
    const queued = await slackJobs(db);
    expect(queued).toHaveLength(2);
    expect(new Set(queued.map((j) => j.dedupeKey)).size).toBe(2);
  });

  it('알림 대상이 아닌 공시(IR)는 전송 행도 작업도 없다', async () => {
    const h = createIngestHarness({ db });
    h.onList(paged([[listItem(1, { rcept_no: '20260302000001', report_nm: IR })]]));
    await poll(h, createAlertOutboxHook({ slackEnabled: true, slackMaxRetries: 3 }));
    expect(await db.select().from(filing)).toHaveLength(1);
    expect(await db.select().from(alert)).toHaveLength(0);
    expect(await db.select().from(notificationDelivery)).toHaveLength(0);
    expect(await slackJobs(db)).toHaveLength(0);
  });

  it('같은 응답을 다시 폴링해도 새 알림이 아니므로 행·작업이 늘지 않는다', async () => {
    const h = createIngestHarness({ db });
    h.onList(paged([[listItem(1, { rcept_no: '20260302000001', report_nm: MERGER })]]));
    const hook = createAlertOutboxHook({ slackEnabled: true, slackMaxRetries: 3 });
    for (let i = 0; i < 4; i++) await poll(h, hook);
    expect(await db.select().from(alert)).toHaveLength(1);
    expect(await db.select().from(notificationDelivery)).toHaveLength(1);
    expect(await slackJobs(db)).toHaveLength(1);
  });

  it('훅을 직접 두 번 호출해도(같은 알림) 전송 행은 1개, 작업은 dedupe 로 1건이다', async () => {
    const { alertId, rceptNo } = await seedAlert(db, createIngestHarness({ db }).clock);
    const hook = createAlertOutboxHook({ slackEnabled: true, slackMaxRetries: 3 });
    const created = {
      alertId,
      rceptNo,
      corpCode: '00000001',
      category: 'rights_offering',
      createdAt: new Date('2026-03-02T01:00:00.000Z'),
    };
    await db.transaction((tx) => hook(tx, created));
    await db.transaction((tx) => hook(tx, created));
    expect(await db.select().from(notificationDelivery)).toHaveLength(1);
    expect(await slackJobs(db)).toHaveLength(1);
  });

  it('훅이 오류를 던지면 그 공시·알림·전송 행·작업이 모두 롤백되고, 다음 폴링이 다시 처리한다', async () => {
    const h = createIngestHarness({ db });
    h.onList(paged([[listItem(1, { rcept_no: '20260302000001', report_nm: MERGER })]]));
    const outbox = createAlertOutboxHook({ slackEnabled: true, slackMaxRetries: 3 });
    // 전송 행·작업을 실제로 쓴 뒤에 실패해도 전부 되돌려져야 한다
    const failing = composeAlertHooks(outbox, async () => {
      throw new Error('hook failed after outbox writes');
    });
    await poll(h, failing).catch(() => undefined);
    expect(await db.select().from(filing)).toHaveLength(0);
    expect(await db.select().from(alert)).toHaveLength(0);
    expect(await db.select().from(notificationDelivery)).toHaveLength(0);
    expect(await slackJobs(db)).toHaveLength(0);

    // 정상 훅으로 다시 폴링하면 한 번에 모두 생긴다
    await poll(h, outbox);
    expect(await db.select().from(filing)).toHaveLength(1);
    expect(await db.select().from(alert)).toHaveLength(1);
    expect(await db.select().from(notificationDelivery)).toHaveLength(1);
    expect(await slackJobs(db)).toHaveLength(1);
  });

  it('composeAlertHooks 는 훅을 순서대로 같은 트랜잭션에서 실행한다', async () => {
    const calls: string[] = [];
    const hook = composeAlertHooks(
      async () => void calls.push('a'),
      async () => void calls.push('b'),
    );
    const { alertId, rceptNo } = await seedAlert(db, createIngestHarness({ db }).clock);
    await db.transaction((tx) =>
      hook(tx, { alertId, rceptNo, corpCode: '00000001', category: 'x', createdAt: new Date() }),
    );
    expect(calls).toEqual(['a', 'b']);
  });
});

describe('Slack 비활성(웹훅 없음)', () => {
  it('skipped/webhook_unset 행만 만들고 작업은 만들지 않는다', async () => {
    const h = createIngestHarness({ db });
    h.onList(paged([[listItem(1, { rcept_no: '20260302000001', report_nm: MERGER })]]));
    await poll(h, createAlertOutboxHook({ slackEnabled: false, slackMaxRetries: 3 }));
    const [d] = await db.select().from(notificationDelivery);
    expect(d).toMatchObject({
      channel: 'slack',
      status: 'skipped',
      attempts: 0,
      lastError: 'webhook_unset',
    });
    expect(await slackJobs(db)).toHaveLength(0);
    expect(await queuedJobs(db)).toHaveLength(0);
  });
});

describe('핸들러 연결 (createHandlers)', () => {
  /** poll.run 작업을 등록해 dart 레인으로 1건 처리한다 */
  async function runPollJob(h: Harness, handlers: ReturnType<typeof createHandlers>) {
    await enqueueJob(db, 'poll.run', { kind: 'manual' }, { now: h.clock.now() });
    await processNextJob(
      { db, clock: h.clock, logger: h.captured.logger, workerId: 'w', handlers },
      queuesForLane('dart', handlers),
    );
  }

  it('deps.slack(웹훅 있음)이면 poll.run 이 아웃박스 훅을 쓴다: 전송 행 pending + 작업 등록', async () => {
    const h = createIngestHarness({ db });
    h.onList(paged([[listItem(1, { rcept_no: '20260302000001', report_nm: MERGER })]]));
    const handlers = createHandlers({ db, client: h.client, slack: slackDeps(WEBHOOK_URL, 2) });
    await runPollJob(h, handlers);
    expect((await db.select().from(notificationDelivery))[0]).toMatchObject({ status: 'pending' });
    const queued = await slackJobs(db);
    expect(queued).toHaveLength(1);
    expect(queued[0]!.maxAttempts).toBe(4); // SLACK_MAX_RETRIES(2) + 2
  });

  it('deps.slack 에 웹훅이 없으면 skipped 행만 만들고 작업은 없다', async () => {
    const h = createIngestHarness({ db });
    h.onList(paged([[listItem(1, { rcept_no: '20260302000001', report_nm: MERGER })]]));
    const handlers = createHandlers({ db, client: h.client, slack: slackDeps(undefined) });
    await runPollJob(h, handlers);
    expect((await db.select().from(notificationDelivery))[0]).toMatchObject({
      status: 'skipped',
      lastError: 'webhook_unset',
    });
    expect(await slackJobs(db)).toHaveLength(0);
  });

  it('deps.slack 도 deps.onAlertCreated 도 없으면 훅이 없다 (알림 행만 생성, 기존 호출부 호환)', async () => {
    const h = createIngestHarness({ db });
    h.onList(paged([[listItem(1, { rcept_no: '20260302000001', report_nm: MERGER })]]));
    await runPollJob(h, createHandlers({ db, client: h.client }));
    expect(await db.select().from(alert)).toHaveLength(1);
    expect(await db.select().from(notificationDelivery)).toHaveLength(0);
    expect(await slackJobs(db)).toHaveLength(0);
  });

  it('deps.onAlertCreated 가 있으면 그것이 우선한다 (Slack 훅 대신)', async () => {
    const h = createIngestHarness({ db });
    h.onList(paged([[listItem(1, { rcept_no: '20260302000001', report_nm: MERGER })]]));
    const seen: number[] = [];
    const handlers = createHandlers({
      db,
      client: h.client,
      slack: slackDeps(WEBHOOK_URL),
      onAlertCreated: async (_tx, created) => void seen.push(created.alertId),
    });
    await runPollJob(h, handlers);
    expect(seen).toHaveLength(1);
    expect(await db.select().from(notificationDelivery)).toHaveLength(0);
  });
});

describe('M4-1: 백필·따라잡기 백필은 전송 행·작업을 만들지 않는다', () => {
  it('관심 회사 추가 → backfill.company 실행: 공시는 저장되지만 알림·전송 행·notify.slack 작업은 0', async () => {
    const h = createIngestHarness({ db });
    h.onList(paged([[listItem(3, { rcept_no: '20260301000009', report_nm: MERGER })]]));
    const handlers = createHandlers({ db, client: h.client, slack: slackDeps(WEBHOOK_URL) });
    await addCompany(db, '00000003', { now: h.clock.now(), actor: 'test' });
    const deps = { db, clock: h.clock, logger: h.captured.logger, workerId: 'w', handlers };
    const dartQueues = queuesForLane('dart', handlers);
    for (let i = 0; i < 5; i++) {
      if ((await processNextJob(deps, dartQueues)) === 'idle') break;
    }
    const filings = await db.select().from(filing).where(eq(filing.corpCode, '00000003'));
    expect(filings).toHaveLength(1);
    expect(filings[0]!.isBackfill).toBe(true);
    expect(await db.select().from(alert)).toHaveLength(0);
    expect(await db.select().from(notificationDelivery)).toHaveLength(0);
    expect(await slackJobs(db)).toHaveLength(0);
  });
});

describe('M4-2: M4 이전 알림은 전송되지 않는다', () => {
  it('전송 행이 없는 기존 알림이 있어도 스케줄러 tick·side 레인 실행에서 행·작업·POST 가 생기지 않는다', async () => {
    const h = createIngestHarness({ db });
    await markMasterAndMarketFresh(db, h.clock.now());
    // 전송 행 없이 만들어진 알림 3건 (M4 배포 전 상태)
    for (let i = 0; i < 3; i++) await seedAlert(db, h.clock);
    const fake = createFakeFetch();
    const slack = { ...slackDeps(WEBHOOK_URL), fetch: fake.fetch };
    const handlers = createHandlers({ db, client: h.client, slack });
    for (let i = 0; i < 5; i++) {
      h.clock.advance(30_000);
      await tick({ db, clock: h.clock, logger: h.captured.logger, schedule: SCHEDULE });
      for (const lane of ['dart', 'side'] as const) {
        const deps = { db, clock: h.clock, logger: h.captured.logger, workerId: 'w', handlers };
        while ((await processNextJob(deps, queuesForLane(lane, handlers))) !== 'idle') {
          // 소진
        }
      }
    }
    expect(fake.calls).toHaveLength(0);
    expect(await db.select().from(notificationDelivery)).toHaveLength(0);
    expect(await slackJobs(db)).toHaveLength(0);
    // 알림 자체는 그대로
    expect(await db.select().from(alert)).toHaveLength(3);
  });

  it('M4 이전 알림 ID 로 notify.slack 작업이 들어와도 POST 하지 않는다 (슬랙 하네스)', async () => {
    const h = createIngestHarness({ db });
    const sh = createSlackHarness({ db, clock: h.clock });
    const { alertId } = await seedAlert(db, h.clock);
    await enqueueJob(db, 'notify.slack', { alertId }, { now: h.clock.now() });
    await sh.drain();
    expect(sh.fake.calls).toHaveLength(0);
    expect(await db.select().from(notificationDelivery)).toHaveLength(0);
    expect((await db.select().from(jobs).where(eq(jobs.queue, 'notify.slack')))[0]).toMatchObject({
      status: 'succeeded',
    });
  });
});

// P2-M1 M1-11: dart 레인의 클레임 순서
// poll.run(10) > 이벤트 document.fetch(5) > backfill.company(0) > 사업보고서 작업(report.discover, 보고서 document.fetch: -5) > master.market_sync(-10)
// 사업보고서 작업이 정기 폴링·이벤트 공시 원문·백필을 절대 앞서지 않는다.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { claim, complete } from '@/core/jobs/queue';
import {
  REPORT_JOB_PRIORITY,
  enqueueJob,
  queueDefinitions,
  reportDiscoverDedupeKey,
} from '@/core/jobs/queues';
import { queuesForLane } from '@/core/jobs/runner';
import { createHandlers } from '@/worker/handlers';
import { createTestDb, truncateAll } from '../../support/db';
import { createDartHarness } from '../../support/dart-client';

const { db, close } = createTestDb();
const NOW = new Date('2026-03-03T01:00:00.000Z');

beforeEach(async () => truncateAll(db));
afterAll(async () => close());

describe('정의된 우선순위', () => {
  it('poll 10 > 이벤트 원문 5 > 백필 0 > 보고서 작업 -5 > 시장 구분 갱신 -10', () => {
    expect(queueDefinitions['poll.run'].priority).toBe(10);
    expect(queueDefinitions['document.fetch'].priority).toBe(5);
    // 백필은 우선순위를 지정하지 않아 기본값 0 이다
    expect(queueDefinitions['backfill.company'].priority ?? 0).toBe(0);
    expect(queueDefinitions['report.discover'].priority).toBe(REPORT_JOB_PRIORITY);
    expect(REPORT_JOB_PRIORITY).toBe(-5);
    expect(queueDefinitions['master.market_sync'].priority).toBe(-10);
  });

  it('report.discover: dart 레인, maxAttempts 1, 리스 5분, dedupe 키 report-discover:{corp}', () => {
    const def = queueDefinitions['report.discover'];
    expect(def).toMatchObject({ lane: 'dart', maxAttempts: 1, leaseMs: 5 * 60_000 });
    expect(def.dedupeKey({ corpCode: '00126380' })).toBe('report-discover:00126380');
    expect(reportDiscoverDedupeKey('00126380')).toBe('report-discover:00126380');
  });

  it('report.discover 페이로드는 8자리 corp_code 만 받는다', async () => {
    for (const bad of ['', '1234567', 'abcdefgh', '123456789']) {
      await expect(
        enqueueJob(db, 'report.discover', { corpCode: bad }, { now: NOW }),
      ).rejects.toThrow();
    }
    expect(
      (await enqueueJob(db, 'report.discover', { corpCode: '00126380' }, { now: NOW })).deduped,
    ).toBe(false);
  });
});

describe('실제 클레임 순서', () => {
  it('큐에 섞어 넣어도 poll > 이벤트 원문 > 백필 > (보고서 작업) > 시장 구분 갱신 순으로 클레임된다', async () => {
    // 일부러 낮은 우선순위부터 넣는다
    await enqueueJob(db, 'master.market_sync', { reason: 'scheduled' }, { now: NOW });
    await enqueueJob(db, 'report.discover', { corpCode: '00126380' }, { now: NOW });
    await enqueueJob(
      db,
      'document.fetch',
      { rceptNo: '20250310000001' },
      { now: NOW, priority: REPORT_JOB_PRIORITY }, // 보고서 원문
    );
    await enqueueJob(db, 'backfill.company', { corpCode: '00000002', memberId: 1 }, { now: NOW });
    await enqueueJob(db, 'document.fetch', { rceptNo: '20260302000009' }, { now: NOW }); // 이벤트 원문
    await enqueueJob(db, 'poll.run', { kind: 'scheduled' }, { now: NOW });

    const queues = queuesForLane(
      'dart',
      createHandlers({
        db,
        client: createDartHarness({ db }).client,
        documents: {
          notFoundRetryMin: [10],
          maxZipBytes: 1,
          maxUnzippedBytes: 1,
          maxEntries: 1,
          maxParagraphs: 1,
        },
        reports: { lookbackDays: 730, pageCount: 100 },
      }),
    );
    expect(queues).toEqual(
      expect.arrayContaining(['report.discover', 'document.fetch', 'poll.run']),
    );

    const order: Array<{ queue: string; priority: number; payload: unknown }> = [];
    for (let i = 0; i < 6; i++) {
      const [job] = await claim(db, { queues, workerId: 'w', now: NOW, leaseMs: 60_000 });
      expect(job, `${i + 1}번째 클레임`).toBeDefined();
      order.push({ queue: job!.queue, priority: job!.priority, payload: job!.payload });
      await complete(db, job!.id, { workerId: 'w', attempt: job!.attempts, now: NOW });
    }
    expect(order.map((o) => o.priority)).toEqual([10, 5, 0, -5, -5, -10]);
    expect(order[0]!.queue).toBe('poll.run');
    expect(order[1]).toMatchObject({
      queue: 'document.fetch',
      payload: { rceptNo: '20260302000009' },
    });
    expect(order[2]!.queue).toBe('backfill.company');
    // 같은 우선순위(-5)의 두 보고서 작업은 등록 순서(id)를 따른다
    expect(order.slice(3, 5).map((o) => o.queue)).toEqual(['report.discover', 'document.fetch']);
    expect(order[4]!.payload).toEqual({ rceptNo: '20250310000001' });
    expect(order[5]!.queue).toBe('master.market_sync');
  });

  it('보고서 작업이 먼저 등록되어 있어도 나중에 들어온 poll·이벤트 원문이 먼저 클레임된다', async () => {
    await enqueueJob(db, 'report.discover', { corpCode: '00126380' }, { now: NOW });
    await enqueueJob(
      db,
      'document.fetch',
      { rceptNo: '20250310000001' },
      { now: NOW, priority: REPORT_JOB_PRIORITY },
    );
    await enqueueJob(db, 'poll.run', { kind: 'scheduled' }, { now: NOW });
    await enqueueJob(db, 'document.fetch', { rceptNo: '20260302000009' }, { now: NOW });
    const queues = ['poll.run', 'document.fetch', 'report.discover'];
    const first = await claim(db, { queues, workerId: 'w', now: NOW, leaseMs: 60_000, limit: 4 });
    expect(first.map((j) => j.priority)).toEqual([10, 5, -5, -5]);
  });
});

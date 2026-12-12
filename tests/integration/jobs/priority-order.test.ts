// P2-M1 M1-11: dart 레인의 클레임 순서
// poll.run(10) > 이벤트 document.fetch(5) > backfill.company(0) > 사업보고서 작업(report.discover, 보고서 document.fetch: -5) > master.market_sync(-10)
// 사업보고서 작업이 정기 폴링·이벤트 공시 원문·백필을 절대 앞서지 않는다.
// P2-M2 M2-7 (D10): llm 레인은 질의 응답(20, P2-M3) > summary.generate(10) > report.index(0)
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { claim, complete } from '@/core/jobs/queue';
import {
  QA_ANSWER_PRIORITY,
  qaAnswerDedupeKey,
  REPORT_INDEX_PRIORITY,
  REPORT_JOB_PRIORITY,
  SUMMARY_GENERATE_PRIORITY,
  enqueueJob,
  queueDefinitions,
  reportDiscoverDedupeKey,
  reportIndexDedupeKey,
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

describe('P2-M2 M2-7 (D10): llm 레인 우선순위와 report.index 정의', () => {
  it('summary.generate 10, report.index 0, qa.answer 용 상수 20 (질의 응답 > 요약 > 색인)', () => {
    expect(SUMMARY_GENERATE_PRIORITY).toBe(10);
    expect(REPORT_INDEX_PRIORITY).toBe(0);
    expect(QA_ANSWER_PRIORITY).toBe(20);
    expect(queueDefinitions['summary.generate'].priority).toBe(10);
    expect(queueDefinitions['report.index'].priority).toBe(0);
    expect(QA_ANSWER_PRIORITY).toBeGreaterThan(SUMMARY_GENERATE_PRIORITY);
    expect(SUMMARY_GENERATE_PRIORITY).toBeGreaterThan(REPORT_INDEX_PRIORITY);
  });

  it('report.index: llm 레인, maxAttempts 3, 리스 5분, 백오프 1~10분, dedupe 키 report-index:{reportId}', () => {
    const def = queueDefinitions['report.index'];
    expect(def).toMatchObject({
      lane: 'llm',
      maxAttempts: 3,
      leaseMs: 5 * 60_000,
      backoffBaseMs: 60_000,
      backoffMaxMs: 10 * 60_000,
    });
    expect(def.dedupeKey({ reportId: 42 })).toBe('report-index:42');
    expect(reportIndexDedupeKey(42)).toBe('report-index:42');
    // summary.generate 와 같은 레인 (동시성 1 로 직렬화)
    expect(queueDefinitions['summary.generate'].lane).toBe('llm');
  });

  it('report.index 페이로드는 양의 정수 reportId 만 받는다', async () => {
    for (const bad of [0, -1, 1.5, '1', null, undefined, Number.NaN]) {
      await expect(
        enqueueJob(db, 'report.index', { reportId: bad as never }, { now: NOW }),
      ).rejects.toThrow();
    }
    await expect(enqueueJob(db, 'report.index', {} as never, { now: NOW })).rejects.toThrow();
    const ok = await enqueueJob(db, 'report.index', { reportId: 7 }, { now: NOW });
    expect(ok.deduped).toBe(false);
    expect((await enqueueJob(db, 'report.index', { reportId: 7 }, { now: NOW })).deduped).toBe(
      true,
    );
    expect((await enqueueJob(db, 'report.index', { reportId: 8 }, { now: NOW })).deduped).toBe(
      false,
    );
  });

  it('새로 등록한 summary.generate 행은 priority 10, report.index 행은 0 으로 저장된다', async () => {
    await enqueueJob(db, 'summary.generate', { rceptNo: '20260302000001' }, { now: NOW });
    await enqueueJob(db, 'report.index', { reportId: 1 }, { now: NOW });
    const rows = (await db.execute(sql`SELECT queue, priority FROM jobs ORDER BY id`))
      .rows as Array<{ queue: string; priority: number }>;
    expect(rows).toEqual([
      { queue: 'summary.generate', priority: 10 },
      { queue: 'report.index', priority: 0 },
    ]);
  });

  it('llm 레인 실제 클레임 순서: 색인이 먼저 등록되어 있어도 요약(10)이 먼저, 색인끼리는 등록 순서', async () => {
    await enqueueJob(db, 'report.index', { reportId: 1 }, { now: NOW });
    await enqueueJob(db, 'report.index', { reportId: 2 }, { now: NOW });
    await enqueueJob(db, 'summary.generate', { rceptNo: '20260302000001' }, { now: NOW });
    await enqueueJob(db, 'summary.generate', { rceptNo: '20260302000002' }, { now: NOW });
    const queues = ['summary.generate', 'report.index'];
    const order: Array<{ queue: string; priority: number; payload: unknown }> = [];
    for (let i = 0; i < 4; i++) {
      const [job] = await claim(db, { queues, workerId: 'w', now: NOW, leaseMs: 60_000 });
      expect(job, `${i + 1}번째 클레임`).toBeDefined();
      order.push({ queue: job!.queue, priority: job!.priority, payload: job!.payload });
      await complete(db, job!.id, { workerId: 'w', attempt: job!.attempts, now: NOW });
    }
    expect(order.map((o) => [o.queue, o.priority])).toEqual([
      ['summary.generate', 10],
      ['summary.generate', 10],
      ['report.index', 0],
      ['report.index', 0],
    ]);
    expect(order[2]!.payload).toEqual({ reportId: 1 });
    expect(order[3]!.payload).toEqual({ reportId: 2 });
  });

  it('업그레이드 전에 대기 중이던 summary.generate(priority 0)는 색인과 같은 우선순위라 run_after·id 순서를 따른다 (일시적, 문서화된 동작)', async () => {
    // 업그레이드 시점의 옛 행을 흉내낸다: 같은 큐지만 priority 0
    await enqueueJob(
      db,
      'summary.generate',
      { rceptNo: '20260302000001' },
      { now: NOW, priority: 0 },
    );
    await enqueueJob(db, 'report.index', { reportId: 1 }, { now: NOW });
    const queues = ['summary.generate', 'report.index'];
    const [first] = await claim(db, { queues, workerId: 'w', now: NOW, leaseMs: 60_000 });
    expect(first!.queue).toBe('summary.generate'); // id 가 더 작다
    // 그 뒤 새로 등록되는 요약(10)은 항상 색인보다 먼저다
    await enqueueJob(db, 'summary.generate', { rceptNo: '20260302000002' }, { now: NOW });
    const [second] = await claim(db, { queues, workerId: 'w', now: NOW, leaseMs: 60_000 });
    expect(second).toMatchObject({ queue: 'summary.generate', priority: 10 });
  });
});

describe('P2-M3 (D10): qa.answer 정의와 llm 레인 우선순위 20 > 10 > 0', () => {
  it('qa.answer: llm 레인, 우선순위 20, maxAttempts 1(숨은 재시도 없음), 리스 5분, dedupe 키 qa-answer:{id}', () => {
    const def = queueDefinitions['qa.answer'];
    expect(def).toMatchObject({ lane: 'llm', maxAttempts: 1, leaseMs: 5 * 60_000, priority: 20 });
    expect(def.dedupeKey({ questionId: 42 })).toBe('qa-answer:42');
    expect(qaAnswerDedupeKey(42)).toBe('qa-answer:42');
    expect(QA_ANSWER_PRIORITY).toBe(20);
  });

  it('qa.answer 페이로드는 양의 정수 questionId 만 받는다, 같은 질문은 중복 등록되지 않는다', async () => {
    for (const bad of [0, -1, 1.5, '1', null, undefined, Number.NaN]) {
      await expect(
        enqueueJob(db, 'qa.answer', { questionId: bad as never }, { now: NOW }),
      ).rejects.toThrow();
    }
    await expect(enqueueJob(db, 'qa.answer', {} as never, { now: NOW })).rejects.toThrow();
    expect((await enqueueJob(db, 'qa.answer', { questionId: 7 }, { now: NOW })).deduped).toBe(
      false,
    );
    expect((await enqueueJob(db, 'qa.answer', { questionId: 7 }, { now: NOW })).deduped).toBe(true);
    expect((await enqueueJob(db, 'qa.answer', { questionId: 8 }, { now: NOW })).deduped).toBe(
      false,
    );
  });

  it('새로 등록한 qa.answer 행은 priority 20, max_attempts 1 로 저장된다', async () => {
    await enqueueJob(db, 'qa.answer', { questionId: 3 }, { now: NOW });
    const rows = (await db.execute(sql`SELECT queue, priority, max_attempts, dedupe_key FROM jobs`))
      .rows;
    expect(rows).toEqual([
      { queue: 'qa.answer', priority: 20, max_attempts: 1, dedupe_key: 'qa-answer:3' },
    ]);
  });

  it('llm 레인 실제 클레임 순서: 색인·요약이 먼저 등록되어 있어도 질의 응답(20) > 요약(10) > 색인(0)', async () => {
    await enqueueJob(db, 'report.index', { reportId: 1 }, { now: NOW });
    await enqueueJob(db, 'summary.generate', { rceptNo: '20260302000001' }, { now: NOW });
    await enqueueJob(db, 'qa.answer', { questionId: 1 }, { now: NOW });
    const queues = ['summary.generate', 'report.index', 'qa.answer'];
    const order: Array<[string, number]> = [];
    for (let i = 0; i < 3; i++) {
      const [job] = await claim(db, { queues, workerId: 'w', now: NOW, leaseMs: 60_000 });
      expect(job, `${i + 1}번째 클레임`).toBeDefined();
      order.push([job!.queue, job!.priority]);
      await complete(db, job!.id, { workerId: 'w', attempt: job!.attempts, now: NOW });
    }
    expect(order).toEqual([
      ['qa.answer', 20],
      ['summary.generate', 10],
      ['report.index', 0],
    ]);
  });
});

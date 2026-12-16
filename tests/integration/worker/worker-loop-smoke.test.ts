// D11-c: 같은 dart 레인(동시성 1)을 공유하는 fin.fetch_full 과 ownership.refresh 를 실제 createRunner 루프와 진짜 createHandlers 로 통과시킨다.
// 가짜 fetch 가 fnlttSinglAcntAll 과 지분 엔드포인트를 함께 제공한다. 두 작업 모두 성공하고, 동시에 실행되는 핸들러는 1개이며,
// 용도별 원장 행 수(fin_full 10, ownership 15)가 맞고 알림 행이 없으며 루프가 깨끗이 멈춘다. 실제 OpenDART 는 호출하지 않는다.
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { enqueueJob, queueDefinitions } from '@/core/jobs/queues';
import { queuesForLane } from '@/core/jobs/runner';
import { jobs } from '@/db/schema/ops';
import { createHandlers } from '@/worker/handlers';
import { createTestDb, truncateAll } from '../../support/db';
import { fullRowsFor, fullStatements, parseFullQuery } from '../../support/fin-full';
import { seedListed } from '../../support/fin-bulk';
import { jsonResponse } from '../../support/fake-fetch';
import { seedMember } from '../../support/ingestion';
import {
  alertCounts,
  code,
  createOwnHarness,
  ownMajors,
  ownPeriods,
  ownSourceStates,
  ownershipLedgerCount,
} from '../../support/ownership';
import { probeHandlers, startWorkerLoop } from '../../support/worker-loop';
import { statusJson } from '../../support/dart-client';

const { db, close } = createTestDb({ max: 12 });
const CORP = code(3);

beforeEach(async () => {
  await truncateAll(db);
  await seedListed(db, 6);
});
afterAll(async () => close());

/** 한 가짜 fetch 가 전체 재무제표와 지분 엔드포인트를 함께 서빙한다 */
function createCombinedHarness() {
  const own = createOwnHarness({ db, start: new Date().toISOString() });
  own.fetch.route({
    match: '/fnlttSinglAcntAll.json',
    respond: (c) => {
      const q = parseFullQuery(c.url);
      const list = fullRowsFor(Number(q.corpCode), { year: q.bsnsYear, currency: 'KRW' });
      return list.length === 0
        ? statusJson('013', '조회된 데이터가 없습니다.')
        : jsonResponse({ status: '000', message: '정상', list });
    },
  });
  return own;
}

describe('D11-c 워커 루프 스모크', () => {
  it('두 큐는 같은 dart 레인이며 createHandlers 가 둘 다 등록한다', () => {
    expect(queueDefinitions['fin.fetch_full'].lane).toBe('dart');
    expect(queueDefinitions['ownership.refresh'].lane).toBe('dart');
    const h = createCombinedHarness();
    const handlers = createHandlers({ db, client: h.client });
    const dart = queuesForLane('dart', handlers);
    expect(dart).toContain('fin.fetch_full');
    expect(dart).toContain('ownership.refresh');
  });

  it('fin.fetch_full 1건과 ownership.refresh 1건을 실제 루프로 처리한다: 둘 다 succeeded, 데이터·원장·알림', async () => {
    await seedMember(db, { n: 3 });
    const h = createCombinedHarness();
    const { handlers, probe } = probeHandlers(createHandlers({ db, client: h.client }));
    const now = new Date();
    await enqueueJob(db, 'fin.fetch_full', { corpCode: CORP, reason: 'manual' }, { now });
    await enqueueJob(db, 'ownership.refresh', { corpCode: CORP, reason: 'manual' }, { now });

    const loop = startWorkerLoop({ db, handlers, lanes: [{ name: 'dart', concurrency: 1 }] });
    try {
      await loop.waitForJobs(['fin.fetch_full', 'ownership.refresh']);
    } finally {
      await loop.stop();
    }
    expect(loop.runner.running).toBe(false);

    const rows = await db.select().from(jobs);
    expect(rows.map((r) => `${r.queue}:${r.status}`).sort()).toEqual([
      'fin.fetch_full:succeeded',
      'ownership.refresh:succeeded',
    ]);
    // dart 레인 동시성 1: 두 핸들러가 겹쳐 실행되지 않는다
    expect(probe.maxActive).toBe(1);
    expect([...probe.started].sort()).toEqual(['fin.fetch_full', 'ownership.refresh']);

    // 저장
    expect((await fullStatements(db)).length).toBe(10);
    expect((await ownMajors(db)).length).toBeGreaterThan(0);
    expect((await ownPeriods(db)).filter((p) => p.status === 'ok')).toHaveLength(13);
    expect((await ownSourceStates(db)).every((s) => s.status === 'ok')).toBe(true);

    // 용도별 원장
    const byPurpose = await db.execute(
      sql`SELECT purpose, count(*)::int AS n FROM api_call_ledger GROUP BY purpose ORDER BY purpose`,
    );
    expect(byPurpose.rows).toEqual([
      { purpose: 'fin_full', n: 10 },
      { purpose: 'ownership', n: 15 },
    ]);
    expect(await ownershipLedgerCount(db)).toBe(15);

    // 알림은 만들지 않는다 (P4-20)
    expect(await alertCounts(db)).toEqual({ alerts: 0, deliveries: 0 });
  });

  it('여러 회사·두 큐를 섞어 넣어도 모두 끝나고 한 번에 한 핸들러만 실행된다', async () => {
    for (const n of [1, 2, 3]) await seedMember(db, { n });
    const h = createCombinedHarness();
    const { handlers, probe } = probeHandlers(createHandlers({ db, client: h.client }));
    const now = new Date();
    for (const n of [1, 2, 3]) {
      await enqueueJob(db, 'ownership.refresh', { corpCode: code(n), reason: 'manual' }, { now });
      await enqueueJob(db, 'fin.fetch_full', { corpCode: code(n), reason: 'manual' }, { now });
    }
    const loop = startWorkerLoop({ db, handlers, lanes: [{ name: 'dart', concurrency: 1 }] });
    try {
      await loop.waitForJobs(['fin.fetch_full', 'ownership.refresh'], 60_000);
    } finally {
      await loop.stop();
    }
    expect((await db.select().from(jobs)).every((r) => r.status === 'succeeded')).toBe(true);
    expect(probe.started).toHaveLength(6);
    expect(probe.maxActive).toBe(1);
    expect(await ownershipLedgerCount(db)).toBe(3 * 15);
  });

  it('지분 작업이 항목 실패(HTML 200)를 만나도 큐 작업은 succeeded 이고 루프는 계속 돈다 (항목 상태에만 실패 기록)', async () => {
    await seedMember(db, { n: 3 });
    await seedMember(db, { n: 4 });
    const h = createCombinedHarness();
    h.onCall((q) =>
      q.endpoint === 'majorstock' && q.corpCode === code(3)
        ? new Response('<html>점검 중</html>', {
            status: 200,
            headers: { 'content-type': 'text/html' },
          })
        : undefined,
    );
    const { handlers } = probeHandlers(createHandlers({ db, client: h.client }));
    const now = new Date();
    await enqueueJob(db, 'ownership.refresh', { corpCode: code(3), reason: 'manual' }, { now });
    await enqueueJob(db, 'ownership.refresh', { corpCode: code(4), reason: 'manual' }, { now });
    const loop = startWorkerLoop({ db, handlers, lanes: [{ name: 'dart', concurrency: 1 }] });
    try {
      await loop.waitForJobs(['ownership.refresh']);
    } finally {
      await loop.stop();
    }
    expect((await db.select().from(jobs)).map((r) => r.status)).toEqual(['succeeded', 'succeeded']);
    const failed = (await ownSourceStates(db)).filter((s) => s.status === 'failed');
    expect(failed.map((s) => s.corpCode)).toEqual([code(3)]);
  });

  it('stop() 은 새 클레임을 멈추고 대기 중이던 작업은 그대로 둔다 (루프 정리 후 running=false)', async () => {
    await seedMember(db, { n: 3 });
    const h = createCombinedHarness();
    const { handlers } = probeHandlers(createHandlers({ db, client: h.client }));
    const loop = startWorkerLoop({ db, handlers, lanes: [{ name: 'dart', concurrency: 1 }] });
    await loop.stop();
    expect(loop.runner.running).toBe(false);
    await enqueueJob(
      db,
      'ownership.refresh',
      { corpCode: CORP, reason: 'manual' },
      { now: new Date() },
    );
    await new Promise((r) => setTimeout(r, 100));
    expect((await db.select().from(jobs))[0]!.status).toBe('queued');
    expect(h.fetch.calls).toHaveLength(0);
  });
});

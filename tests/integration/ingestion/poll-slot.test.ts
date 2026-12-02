// B5: 같은 슬롯의 정기 폴링은 한 번만 실행한다 (poll_run.slot_start + started_at >= slot_start 조건으로 인덱스 사용).
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { runPoll } from '@/core/ingestion/poll';
import { pollRun } from '@/db/schema/filings';
import { createTestDb, truncateAll } from '../../support/db';
import { createIngestHarness, seedCorps, seedMember } from '../../support/ingestion';

const { db, close } = createTestDb();
const POLL = { lookbackDays: 7, pageCount: 100 };
const SLOT = new Date('2026-03-03T01:00:00.000Z'); // 10:00 KST

beforeEach(async () => {
  await truncateAll(db);
  await seedCorps(db, 1);
  await seedMember(db, { n: 1, largeHoldingAlert: true });
});
afterAll(async () => close());

const run = (h: ReturnType<typeof createIngestHarness>, input: Parameters<typeof runPoll>[2]) =>
  runPoll({ db, client: h.client, clock: h.clock, logger: h.captured.logger }, POLL, input);

describe('정기 폴링 슬롯 중복 방지', () => {
  it('같은 슬롯을 다시 실행하면 건너뛰고(OpenDART 호출 0, poll_run 1건 유지) 기존 실행 ID 를 돌려준다', async () => {
    const h = createIngestHarness({ db, start: '2026-03-03T01:02:00.000Z' });
    const first = await run(h, { kind: 'scheduled', slotStart: SLOT });
    expect(first.status).toBe('success');
    const calls = h.fetch.calls.length;
    h.clock.advance(3 * 60_000);
    const second = await run(h, { kind: 'scheduled', slotStart: SLOT });
    expect(second).toMatchObject({ status: 'skipped', pollRunId: first.pollRunId, companies: 0 });
    expect(h.fetch.calls).toHaveLength(calls);
    expect(await db.select().from(pollRun)).toHaveLength(1);
    expect(h.captured.records.some((r) => r.msg === 'poll.slot_already_run')).toBe(true);
  });

  it('다른 슬롯은 실행한다', async () => {
    const h = createIngestHarness({ db, start: '2026-03-03T01:02:00.000Z' });
    await run(h, { kind: 'scheduled', slotStart: SLOT });
    h.clock.set('2026-03-03T01:12:00.000Z');
    const next = await run(h, {
      kind: 'scheduled',
      slotStart: new Date('2026-03-03T01:10:00.000Z'),
    });
    expect(next.status).toBe('success');
    expect(await db.select().from(pollRun)).toHaveLength(2);
  });

  it('수동 폴링은 슬롯 검사를 받지 않고, 슬롯 없는 정기 호출도 건너뛰지 않는다', async () => {
    const h = createIngestHarness({ db, start: '2026-03-03T01:02:00.000Z' });
    await run(h, { kind: 'scheduled', slotStart: SLOT });
    expect((await run(h, { kind: 'manual' })).status).toBe('success');
    expect((await run(h, { kind: 'manual', slotStart: SLOT })).status).toBe('success');
  });

  it('슬롯 시작 이전에 시작된 같은 slot_start 기록은 실행 완료로 보지 않는다 (started_at >= slot_start)', async () => {
    const h = createIngestHarness({ db, start: '2026-03-03T01:02:00.000Z' });
    await db.insert(pollRun).values({
      kind: 'scheduled',
      slotStart: SLOT,
      startedAt: new Date(SLOT.getTime() - 60 * 60_000),
      status: 'success',
    });
    const res = await run(h, { kind: 'scheduled', slotStart: SLOT });
    expect(res.status).toBe('success');
    expect(await db.select().from(pollRun).where(eq(pollRun.slotStart, SLOT))).toHaveLength(2);
  });

  it('슬롯 시작 직후 시작된(정상) 기록은 중복으로 본다 (경계: started_at == slot_start)', async () => {
    const h = createIngestHarness({ db, start: '2026-03-03T01:05:00.000Z' });
    await db
      .insert(pollRun)
      .values({ kind: 'scheduled', slotStart: SLOT, startedAt: SLOT, status: 'running' });
    expect((await run(h, { kind: 'scheduled', slotStart: SLOT })).status).toBe('skipped');
  });

  it('실패한 슬롯 실행도 같은 슬롯에서 다시 실행하지 않는다 (재시도는 다음 슬롯)', async () => {
    const h = createIngestHarness({ db, start: '2026-03-03T01:02:00.000Z' });
    h.onList(() => new Response('x', { status: 500 }));
    expect((await run(h, { kind: 'scheduled', slotStart: SLOT })).status).toBe('failed');
    expect((await run(h, { kind: 'scheduled', slotStart: SLOT })).status).toBe('skipped');
  });
});

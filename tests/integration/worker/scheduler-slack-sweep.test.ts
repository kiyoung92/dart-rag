// M4-5: 스케줄러 tick 의 Slack 스테일 전송 정리 — DART halt 중에도 실행되고, 정리 실패가 tick 을 막지 않는다
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setDartHalt } from '@/core/opendart/guard';
import { SLACK_STALE_DELIVERY_MS } from '@/core/notifications/slack-delivery';
import { notificationDelivery } from '@/db/schema/alerts';
import { workspaceMember } from '@/db/schema/workspace';
import { tick } from '@/worker/scheduler';
import { createCapturedLogger } from '../../support/capture-logger';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import {
  SCHEDULE,
  markMasterAndMarketFresh,
  queuedJobs,
  seedCorps,
  seedMember,
} from '../../support/ingestion';
import { deliveryOf, seedAlert, seedDelivery } from '../../support/slack';

const { db, close } = createTestDb();
const clock = createFakeClock('2026-03-03T01:00:00.000Z');
const MIN = 60_000;
let captured = createCapturedLogger();

beforeEach(async () => {
  clock.set('2026-03-03T01:00:00.000Z');
  captured = createCapturedLogger();
  await truncateAll(db);
});
afterAll(async () => close());

const staleAt = () => new Date(clock.now().getTime() - SLACK_STALE_DELIVERY_MS - MIN);
const runTick = (withSchedule = true) =>
  tick({ db, clock, logger: captured.logger, ...(withSchedule ? { schedule: SCHEDULE } : {}) });

/** SQL 객체의 문자열 조각만 이어 붙인다 (어떤 테이블을 건드리는 문장인지 판별용) */
function sqlText(q: unknown): string {
  if (typeof q === 'string') return q;
  if (q === null || typeof q !== 'object') return '';
  const chunks = (q as { queryChunks?: unknown[] }).queryChunks;
  if (Array.isArray(chunks)) return chunks.map(sqlText).join('');
  const value = (q as { value?: unknown }).value;
  if (Array.isArray(value)) return value.map(String).join('');
  return '';
}

describe('tick 의 Slack 스테일 전송 정리', () => {
  it('활성 작업 없이 15분 넘게 남은 sending/pending 행을 정리하고 경고 로그를 남긴다', async () => {
    const a = await seedAlert(db, clock);
    const b = await seedAlert(db, clock);
    await seedDelivery(db, a.alertId, { status: 'sending', attempts: 1, updatedAt: staleAt() });
    await seedDelivery(db, b.alertId, { status: 'pending', attempts: 1, updatedAt: staleAt() });
    await runTick(false);
    expect(await deliveryOf(db, a.alertId)).toMatchObject({
      status: 'unknown',
      lastError: 'lease_expired',
    });
    expect(await deliveryOf(db, b.alertId)).toMatchObject({
      status: 'failed',
      lastError: 'job_exhausted',
    });
    const log = captured.records.find((r) => r.msg === 'scheduler.slack_deliveries_swept');
    expect(log).toMatchObject({ unknown: 1, failed: 1 });
  });

  it('정리할 것이 없으면 조용하다 (정리 로그 없음)', async () => {
    await runTick(false);
    expect(captured.records.some((r) => r.msg === 'scheduler.slack_deliveries_swept')).toBe(false);
  });

  it('DART halt 가 유효한 동안에도 정리가 실행된다 (scheduleJobs 는 halt 중 바로 반환)', async () => {
    await seedCorps(db, 1);
    await seedMember(db, { n: 1 });
    await markMasterAndMarketFresh(db, clock.now());
    await setDartHalt(db, {
      reason: 'config_error',
      until: null,
      dartStatus: '010',
      dartMessage: 'x',
      keyFingerprint: null,
      now: clock.now(),
    });
    const a = await seedAlert(db, clock);
    await seedDelivery(db, a.alertId, { status: 'sending', attempts: 1, updatedAt: staleAt() });
    await runTick();
    // halt 로 정기 폴링은 등록되지 않았지만 정리는 수행되었다
    expect(await queuedJobs(db, 'poll.run')).toHaveLength(0);
    expect(await deliveryOf(db, a.alertId)).toMatchObject({
      status: 'unknown',
      lastError: 'lease_expired',
    });
  });

  it('정리가 실패해도 tick 은 계속된다: 경고만 남기고 작업 등록은 진행한다', async () => {
    await seedCorps(db, 1);
    await seedMember(db, { n: 1 });
    await markMasterAndMarketFresh(db, clock.now());
    const original = db.execute.bind(db);
    vi.spyOn(db, 'execute').mockImplementation(((q: Parameters<typeof db.execute>[0]) => {
      if (sqlText(q).includes('notification_delivery')) {
        return Promise.reject(new Error('relation "notification_delivery" does not exist'));
      }
      return original(q);
    }) as typeof db.execute);
    await expect(runTick()).resolves.toBeUndefined();
    expect(captured.records.some((r) => r.msg === 'scheduler.slack_sweep_failed')).toBe(true);
    // 정리 실패와 무관하게 정기 폴링이 등록되었다
    expect(await queuedJobs(db, 'poll.run')).toHaveLength(1);
  });

  it('활성 notify.slack 작업이 있는 오래된 행은 tick 이 건드리지 않는다', async () => {
    const a = await seedAlert(db, clock);
    await seedDelivery(db, a.alertId, { status: 'pending', attempts: 1, updatedAt: staleAt() });
    await db.execute(sql`
      INSERT INTO jobs (queue, payload, status, dedupe_key, run_after, max_attempts, created_at, updated_at)
      VALUES ('notify.slack', ${JSON.stringify({ alertId: a.alertId })}::jsonb, 'queued',
              ${'notify.slack:' + a.alertId}, ${clock.now()}, 5, ${clock.now()}, ${clock.now()})
    `);
    await runTick(false);
    expect((await deliveryOf(db, a.alertId))!.status).toBe('pending');
  });

  it('M4 이전 알림(전송 행 없음)과 workspace 상태는 tick 에서 바뀌지 않는다', async () => {
    await seedAlert(db, clock);
    await runTick(false);
    expect(await db.select().from(notificationDelivery)).toHaveLength(0);
    expect(await db.select().from(workspaceMember)).toHaveLength(0);
  });
});

// D7: 프로세스가 도중에 죽어 'running' 으로 남은 동기화 이력은 1시간이 지나면 failed(abandoned)로 정리된다.
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { failAbandonedMasterSyncs, syncCorpMasterFromZip } from '@/core/master/sync';
import { noopLogger } from '@/core/shared/logger';
import { corpMasterSync } from '@/db/schema/master';
import { createCapturedLogger } from '../../support/capture-logger';
import { createFakeClock } from '../../support/clock';
import { buildCorpCodeZip } from '../../support/corp-zip';
import { createTestDb, truncateAll } from '../../support/db';

const { db, close } = createTestDb();
const clock = createFakeClock('2026-03-02T12:00:00.000Z');
const NOW = clock.now();
const MIN = 60_000;
const at = (deltaMs: number) => new Date(NOW.getTime() + deltaMs);

beforeEach(async () => {
  clock.set('2026-03-02T12:00:00.000Z');
  await truncateAll(db);
});
afterAll(async () => close());

async function seedRows() {
  const rows = await db
    .insert(corpMasterSync)
    .values([
      { startedAt: at(-2 * 60 * MIN), status: 'running' }, // 2시간 전, 방치
      { startedAt: at(-61 * MIN), status: 'running' }, // 61분 전, 방치
      { startedAt: at(-59 * MIN), status: 'running' }, // 59분 전, 아직 진행 중일 수 있음
      { startedAt: at(-5 * MIN), status: 'running' }, // 5분 전
      { startedAt: at(-3 * 60 * MIN), finishedAt: at(-170 * MIN), status: 'success', rowsTotal: 1 },
      { startedAt: at(-3 * 60 * MIN), finishedAt: at(-170 * MIN), status: 'skipped' },
      {
        startedAt: at(-3 * 60 * MIN),
        finishedAt: at(-170 * MIN),
        status: 'failed',
        errorCode: 'parse_error',
      },
    ])
    .returning({ id: corpMasterSync.id });
  return rows.map((r) => r.id);
}

describe('failAbandonedMasterSyncs', () => {
  it('1시간이 지난 running 행만 failed/abandoned 로 바꾸고 finished_at 을 채운다', async () => {
    const ids = await seedRows();
    expect(await failAbandonedMasterSyncs(db, NOW)).toBe(2);
    const by = Object.fromEntries((await db.select().from(corpMasterSync)).map((r) => [r.id, r]));
    for (const id of ids.slice(0, 2)) {
      expect(by[id]).toMatchObject({ status: 'failed', errorCode: 'abandoned' });
      expect(by[id]!.finishedAt).toEqual(NOW);
    }
    for (const id of ids.slice(2, 4))
      expect(by[id]).toMatchObject({ status: 'running', errorCode: null, finishedAt: null });
    expect(by[ids[4]!]).toMatchObject({ status: 'success', errorCode: null });
    expect(by[ids[5]!]).toMatchObject({ status: 'skipped' });
    expect(by[ids[6]!]).toMatchObject({ status: 'failed', errorCode: 'parse_error' });
  });

  it('정확히 1시간 경과(경계)는 아직 방치로 보지 않고, 1ms 지나면 정리한다', async () => {
    await db.insert(corpMasterSync).values({ startedAt: at(-60 * MIN), status: 'running' });
    expect(await failAbandonedMasterSyncs(db, NOW)).toBe(0);
    expect(await failAbandonedMasterSyncs(db, at(1))).toBe(1);
  });

  it('두 번 실행해도 멱등이고 이미 failed 가 된 행은 다시 건드리지 않는다', async () => {
    await seedRows();
    expect(await failAbandonedMasterSyncs(db, NOW)).toBe(2);
    expect(await failAbandonedMasterSyncs(db, at(MIN))).toBe(0);
  });

  it('새 동기화를 시작하면 먼저 방치된 running 행을 정리한다 (로그 포함)', async () => {
    const [stale] = await db
      .insert(corpMasterSync)
      .values({ startedAt: at(-3 * 60 * MIN), status: 'running' })
      .returning({ id: corpMasterSync.id });
    const captured = createCapturedLogger();
    const res = await syncCorpMasterFromZip(
      { db, clock, logger: captured.logger },
      buildCorpCodeZip([{ corpCode: '00000001', corpName: '가' }]),
    );
    expect(res.status).toBe('success');
    const [row] = await db.select().from(corpMasterSync).where(eq(corpMasterSync.id, stale!.id));
    expect(row).toMatchObject({ status: 'failed', errorCode: 'abandoned' });
    expect(captured.records.find((r) => r.msg === 'master.sync_abandoned_cleared')).toMatchObject({
      count: 1,
    });
  });

  it('진행 중(1시간 미만)인 running 행은 새 동기화가 건드리지 않는다', async () => {
    const [fresh] = await db
      .insert(corpMasterSync)
      .values({ startedAt: at(-10 * MIN), status: 'running' })
      .returning({ id: corpMasterSync.id });
    await syncCorpMasterFromZip(
      { db, clock, logger: noopLogger },
      buildCorpCodeZip([{ corpCode: '00000001', corpName: '가' }]),
    );
    const [row] = await db.select().from(corpMasterSync).where(eq(corpMasterSync.id, fresh!.id));
    expect(row!.status).toBe('running');
  });
});

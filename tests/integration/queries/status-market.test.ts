// MK1/MK3 (상태 표시): getStatus 의 marketLastSyncAt / marketUnknownListedCount / marketSync
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeMarketSyncState } from '@/core/master/market-state';
import { getStatus } from '@/server/queries/status';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { installWebDeps, uninstallWebDeps } from '../../support/web';
import { seedCorps } from '../../support/ingestion';

// M6: 상태·배너 읽기는 기본이 방문자 형태라 관리자 상세(진단 정보·설정 배너)가 필요한 단언은 관리자 옵션으로 호출한다
const ADMIN = { includeAdminDetails: true };

const { db, close } = createTestDb();
const clock = createFakeClock('2026-03-03T01:00:00.000Z');

beforeEach(async () => {
  clock.set('2026-03-03T01:00:00.000Z');
  await truncateAll(db);
  await installWebDeps({ db, clock });
});
afterEach(() => uninstallWebDeps());
afterAll(async () => close());

describe('getStatus: 시장 구분 일괄 갱신', () => {
  it('실행한 적이 없으면 마지막 갱신 null, marketSync null, 미확인 수는 상장사 중 corp_cls 없는 수', async () => {
    // 4곳 상장(2곳 시장 확인), 1곳 비상장(미확인이어도 세지 않음)
    await seedCorps(db, 5, (n) => ({
      stockCode: n === 5 ? null : String(100_000 + n),
      corpCls: n <= 2 ? 'K' : null,
    }));
    const s = await getStatus(ADMIN, db);
    expect(s.marketLastSyncAt).toBeNull();
    expect(s.marketSync).toBeNull();
    expect(s.marketUnknownListedCount).toBe(2);
  });

  it('마지막 실행 정보와 마지막 성공 시각을 돌려준다 (실패 후에도 마지막 성공 유지)', async () => {
    await seedCorps(db, 2);
    const ok = '2026-03-01T00:00:00.000Z';
    await writeMarketSyncState(
      db,
      {
        status: 'partial',
        startedAt: '2026-03-03T00:00:00.000Z',
        finishedAt: '2026-03-03T00:05:00.000Z',
        updatedCount: 42,
        remainingUnknown: 7,
        error: 'soft_cap',
        lastSuccessAt: ok,
      },
      clock.now(),
    );
    const s = await getStatus(ADMIN, db);
    expect(s.marketLastSyncAt).toBe(ok);
    expect(s.marketSync).toEqual({
      status: 'partial',
      startedAt: '2026-03-03T00:00:00.000Z',
      finishedAt: '2026-03-03T00:05:00.000Z',
      updatedCount: 42,
      remainingUnknown: 7,
      error: 'soft_cap',
    });
  });

  it('system_state 값이 깨져 있으면 null 로 취급한다 (예외 없음)', async () => {
    await db.execute(
      sql`INSERT INTO system_state (key, value, updated_at) VALUES ('market_sync', '{"status":"bogus"}'::jsonb, now())`,
    );
    const s = await getStatus(ADMIN, db);
    expect(s.marketSync).toBeNull();
    expect(s.marketLastSyncAt).toBeNull();
  });
});

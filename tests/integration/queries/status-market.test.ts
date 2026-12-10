// MK1/MK3 (상태 표시): getStatus 의 marketLastSyncAt / marketUnknownListedCount / marketSync
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeMarketSyncState } from '@/core/master/market-state';
import { corpMasterSync } from '@/db/schema/master';
import { getMasterMarketStatus, getStatus } from '@/server/queries/status';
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

// M6 이월(DB LOW 4): /settings 가 쓰는 좁은 읽기(getMasterMarketStatus)는 getStatus 의 같은 다섯 필드와 모든 상태에서 같다
describe('getMasterMarketStatus: getStatus 의 마스터·시장 구분 필드와 동일', () => {
  const pick = (s: Awaited<ReturnType<typeof getStatus>>) => ({
    masterRowCount: s.masterRowCount,
    masterLastSyncAt: s.masterLastSyncAt,
    marketLastSyncAt: s.marketLastSyncAt,
    marketUnknownListedCount: s.marketUnknownListedCount,
    marketSync: s.marketSync,
  });

  async function expectSame() {
    const narrow = await getMasterMarketStatus(db);
    // 방문자·관리자 어느 쪽 getStatus 와도 같다 (이 다섯 필드에는 관리자 전용 값이 없다)
    expect(narrow).toEqual(pick(await getStatus(undefined, db)));
    expect(narrow).toEqual(pick(await getStatus(ADMIN, db)));
    // 기본 db(설치된 서버 의존성)로 호출해도 같다
    expect(await getMasterMarketStatus()).toEqual(narrow);
    expect(Object.keys(narrow).sort()).toEqual([
      'marketLastSyncAt',
      'marketSync',
      'marketUnknownListedCount',
      'masterLastSyncAt',
      'masterRowCount',
    ]);
    return narrow;
  }

  it('빈 DB: 회사 0, 동기화 이력 없음, 시장 구분 상태 없음', async () => {
    expect(await expectSame()).toEqual({
      masterRowCount: 0,
      masterLastSyncAt: null,
      marketLastSyncAt: null,
      marketUnknownListedCount: 0,
      marketSync: null,
    });
  });

  it('회사·마스터 동기화·시장 구분 상태가 모두 있으면 같은 값을 돌려준다 (마지막 성공만 반영)', async () => {
    await seedCorps(db, 5, (n) => ({
      stockCode: n === 5 ? null : String(100_000 + n),
      corpCls: n <= 2 ? 'K' : null,
    }));
    const okAt = new Date('2026-03-02T00:00:00.000Z');
    await db.insert(corpMasterSync).values([
      { startedAt: new Date('2026-03-01T00:00:00.000Z'), finishedAt: okAt, status: 'success' },
      {
        startedAt: new Date('2026-03-03T00:00:00.000Z'),
        finishedAt: new Date('2026-03-03T00:01:00.000Z'),
        status: 'failed',
      },
    ]);
    await writeMarketSyncState(
      db,
      {
        status: 'partial',
        startedAt: '2026-03-03T00:00:00.000Z',
        finishedAt: '2026-03-03T00:05:00.000Z',
        updatedCount: 42,
        remainingUnknown: 7,
        error: 'soft_cap',
        lastSuccessAt: '2026-03-01T00:00:00.000Z',
      },
      clock.now(),
    );
    const narrow = await expectSame();
    expect(narrow.masterRowCount).toBe(5);
    expect(narrow.masterLastSyncAt).toBe(okAt.toISOString());
    expect(narrow.marketLastSyncAt).toBe('2026-03-01T00:00:00.000Z');
    expect(narrow.marketUnknownListedCount).toBe(2);
    expect(narrow.marketSync).toMatchObject({ status: 'partial', updatedCount: 42 });
  });

  it('system_state 값이 깨져 있어도 getStatus 와 같이 null 로 취급한다 (예외 없음)', async () => {
    await seedCorps(db, 2);
    await db.execute(
      sql`INSERT INTO system_state (key, value, updated_at) VALUES ('market_sync', '{"status":"bogus"}'::jsonb, now())`,
    );
    const narrow = await expectSame();
    expect(narrow.marketSync).toBeNull();
    expect(narrow.marketLastSyncAt).toBeNull();
  });
});

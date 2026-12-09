// D5: clearExpiredDartHalt 는 단일 조건부 DELETE. until 이 지난 halt 만 지우고 config_error(until 없음)는 지우지 않는다.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { clearExpiredDartHalt, getDartHalt, setDartHalt } from '@/core/opendart/guard';
import { SYSTEM_STATE_KEYS, systemState } from '@/db/schema/ops';
import { createTestDb, truncateAll } from '../../support/db';

const { db, close } = createTestDb();
const NOW = new Date('2026-03-02T00:00:00.000Z');
const base = { dartStatus: '020', dartMessage: null, keyFingerprint: null, now: NOW } as const;

beforeEach(async () => truncateAll(db));
afterAll(async () => close());

describe('clearExpiredDartHalt', () => {
  it('halt 가 없으면 false', async () => {
    expect(await clearExpiredDartHalt(db, NOW)).toBe(false);
  });

  it('until 이 지났거나 같으면 지우고(true), 미래면 유지한다', async () => {
    await setDartHalt(db, { ...base, reason: 'rate_limited', until: new Date(NOW.getTime() + 1) });
    expect(await clearExpiredDartHalt(db, NOW)).toBe(false);
    expect((await getDartHalt(db))?.reason).toBe('rate_limited');
    expect(await clearExpiredDartHalt(db, new Date(NOW.getTime() + 1))).toBe(true);
    expect(await getDartHalt(db)).toBeNull();
  });

  it('maintenance 도 만료되면 지운다', async () => {
    await setDartHalt(db, {
      ...base,
      reason: 'maintenance',
      dartStatus: '800',
      until: new Date(NOW.getTime() - 1),
    });
    expect(await clearExpiredDartHalt(db, NOW)).toBe(true);
  });

  it('config_error(until 없음)는 시간이 아무리 지나도 지우지 않는다', async () => {
    await setDartHalt(db, { ...base, reason: 'config_error', dartStatus: '010', until: null });
    expect(await clearExpiredDartHalt(db, new Date('2099-01-01T00:00:00.000Z'))).toBe(false);
    expect((await getDartHalt(db))?.reason).toBe('config_error');
  });

  it('여러 번 호출해도 멱등이고 dart_halt 이외의 system_state 키는 건드리지 않는다', async () => {
    await db
      .insert(systemState)
      .values({ key: SYSTEM_STATE_KEYS.softCapPausedDate, value: { date: '2026-03-01' } });
    await setDartHalt(db, {
      ...base,
      reason: 'rate_limited',
      until: new Date(NOW.getTime() - 1000),
    });
    expect(await clearExpiredDartHalt(db, NOW)).toBe(true);
    expect(await clearExpiredDartHalt(db, NOW)).toBe(false);
    const rows = await db.select().from(systemState);
    expect(rows.map((r) => r.key)).toEqual([SYSTEM_STATE_KEYS.softCapPausedDate]);
  });

  it('동시에 새 halt 가 기록되어도 만료되지 않은 새 halt 를 지우지 않는다 (조건부 DELETE)', async () => {
    await setDartHalt(db, {
      ...base,
      reason: 'rate_limited',
      until: new Date(NOW.getTime() - 1000),
    });
    // 정리 직전에 새 halt 로 덮어쓴 상황
    await setDartHalt(db, {
      ...base,
      reason: 'rate_limited',
      until: new Date(NOW.getTime() + 3_600_000),
    });
    expect(await clearExpiredDartHalt(db, NOW)).toBe(false);
    expect((await getDartHalt(db))?.until).toBe(new Date(NOW.getTime() + 3_600_000).toISOString());
  });
});

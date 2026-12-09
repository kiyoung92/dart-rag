// M6-23 (M4 DB LOW 1): getAlerts 는 목록·전체 수·최대 id·미읽음 수를 같은 스냅숏(REPEATABLE READ, 읽기 전용)에서 읽는다.
// 문장 사이에 다른 연결이 알림을 추가해도 total / latestAlertId / unreadCount 가 목록과 어긋나지 않는다.
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAlerts } from '@/server/queries/alerts';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { seedAlert } from '../../support/slack';
import { installWebDeps, uninstallWebDeps } from '../../support/web';

const { db, close } = createTestDb({ max: 10 });
const clock = createFakeClock('2026-12-10T01:00:00.000Z');

beforeEach(async () => {
  clock.set('2026-12-10T01:00:00.000Z');
  await truncateAll(db);
  await installWebDeps({ db, clock });
});
afterEach(() => {
  uninstallWebDeps();
  vi.restoreAllMocks();
});
afterAll(async () => close());

const ADMIN = { includeReadState: true };

/**
 * db.transaction 을 감싸 트랜잭션 안의 첫 execute(목록 쿼리)가 끝난 직후, 풀의 다른 연결에서 알림 1건을 커밋한다.
 * 그 시점의 격리 수준·읽기 전용 여부도 기록한다.
 */
function interposeInsertAfterFirstStatement() {
  const state = { inserted: false, isolation: '', readOnly: '', statements: 0, txCount: 0 };
  const original = db.transaction.bind(db) as (
    cb: (tx: unknown) => unknown,
    cfg?: unknown,
  ) => unknown;
  vi.spyOn(db, 'transaction').mockImplementation(((cb: (tx: unknown) => unknown, cfg?: unknown) => {
    state.txCount += 1;
    return original((tx: unknown) => {
      const t = tx as { execute: (...a: unknown[]) => Promise<unknown> };
      const exec = t.execute.bind(t);
      const wrapped = new Proxy(t, {
        get(target, prop, receiver) {
          if (prop !== 'execute') return Reflect.get(target, prop, receiver);
          return async (...args: unknown[]) => {
            const result = await exec(...args);
            state.statements += 1;
            if (!state.inserted) {
              state.inserted = true;
              const iso = (await exec(sql`SHOW transaction_isolation`)) as {
                rows: Array<Record<string, string>>;
              };
              const ro = (await exec(sql`SHOW transaction_read_only`)) as {
                rows: Array<Record<string, string>>;
              };
              state.isolation = Object.values(iso.rows[0]!)[0]!;
              state.readOnly = Object.values(ro.rows[0]!)[0]!;
              // 다른 연결(풀)에서 알림을 추가하고 커밋한다
              await seedAlert(db, clock, { corpCode: '00000001' });
            }
            return result;
          };
        },
      });
      return cb(wrapped);
    }, cfg);
  }) as unknown as typeof db.transaction);
  return state;
}

describe('M6-23: getAlerts 단일 스냅숏', () => {
  it('db 를 넘기지 않으면 REPEATABLE READ + READ ONLY 트랜잭션 1개에서 읽는다', async () => {
    await seedAlert(db, clock, { corpCode: '00000001' });
    const state = interposeInsertAfterFirstStatement();
    await getAlerts({ page: 1, unreadOnly: false }, ADMIN);
    expect(state.txCount).toBe(1);
    expect(state.isolation).toBe('repeatable read');
    expect(state.readOnly).toBe('on');
    // 목록 + 전체 수 + 최대 id + 미읽음 수 = 4문장 (+ 검증용 SHOW 2개는 wrapped 가 아닌 raw exec 라 세지 않는다)
    expect(state.statements).toBe(4);
  });

  it('문장 사이에 다른 연결이 알림을 추가해도 목록·total·latestAlertId·unreadCount 가 서로 맞는다', async () => {
    const a1 = await seedAlert(db, clock, { corpCode: '00000001' });
    const a2 = await seedAlert(db, clock, { corpCode: '00000001' });
    const a3 = await seedAlert(db, clock, { corpCode: '00000001' });
    const state = interposeInsertAfterFirstStatement();
    const page = await getAlerts({ page: 1, unreadOnly: false }, ADMIN);
    expect(state.inserted).toBe(true);

    // 스냅숏 시점(알림 3건) 기준으로 모두 일치한다
    expect(page.items).toHaveLength(3);
    expect(page.total).toBe(3);
    expect(page.latestAlertId).toBe(Math.max(a1.alertId, a2.alertId, a3.alertId));
    expect(page.unreadCount).toBe(3);

    // 이어지는 새 요청은 새 알림을 본다 (스냅숏이 요청 단위일 뿐 상태가 굳은 것은 아님)
    vi.restoreAllMocks();
    const next = await getAlerts({ page: 1, unreadOnly: false }, ADMIN);
    expect(next.items).toHaveLength(4);
    expect(next.total).toBe(4);
    expect(next.latestAlertId).toBeGreaterThan(page.latestAlertId!);
    expect(next.unreadCount).toBe(4);
  });

  it('방문자(읽음 상태 비공개)도 같은 스냅숏: unreadCount 는 null, 나머지는 일관', async () => {
    const a1 = await seedAlert(db, clock, { corpCode: '00000001' });
    const state = interposeInsertAfterFirstStatement();
    const page = await getAlerts({ page: 1, unreadOnly: false }, { includeReadState: false });
    expect(state.inserted).toBe(true);
    expect(page.items).toHaveLength(1);
    expect(page.total).toBe(1);
    expect(page.latestAlertId).toBe(a1.alertId);
    expect(page.unreadCount).toBeNull();
    expect(state.statements).toBe(3); // 미읽음 수 쿼리는 실행하지 않는다
  });

  it('unreadOnly(관리자): 필터된 목록·total 도 같은 스냅숏', async () => {
    const read = await seedAlert(db, clock, { corpCode: '00000001' });
    await db.execute(sql`UPDATE alert SET read_at = now() WHERE id = ${read.alertId}`);
    const unread = await seedAlert(db, clock, { corpCode: '00000001' });
    const state = interposeInsertAfterFirstStatement();
    const page = await getAlerts({ page: 1, unreadOnly: true }, ADMIN);
    expect(state.inserted).toBe(true);
    expect(page.items.map((i) => i.id)).toEqual([unread.alertId]);
    expect(page.total).toBe(1);
    expect(page.unreadCount).toBe(1);
  });
});

describe('M6-23: db 를 넘기면 트랜잭션을 열지 않고 그 연결에서 순서대로 실행', () => {
  it('db.transaction 이 호출되지 않고 결과 형태는 같다', async () => {
    await seedAlert(db, clock, { corpCode: '00000001' });
    const spy = vi.spyOn(db, 'transaction');
    const page = await getAlerts({ page: 1, unreadOnly: false }, ADMIN, db);
    expect(spy).not.toHaveBeenCalled();
    expect(page).toMatchObject({ page: 1, pageSize: 50, total: 1, unreadCount: 1 });
    expect(page.items).toHaveLength(1);
  });

  it('호출자가 연 트랜잭션 안에서도 동작한다 (중첩 트랜잭션 없음)', async () => {
    await seedAlert(db, clock, { corpCode: '00000001' });
    const page = await db.transaction((tx) => getAlerts({ page: 1, unreadOnly: false }, ADMIN, tx));
    expect(page.total).toBe(1);
  });

  it('빈 DB: 항목 0, total 0, latestAlertId null, unreadCount 0 (오류 없음)', async () => {
    const page = await getAlerts({ page: 1, unreadOnly: false }, ADMIN);
    expect(page).toMatchObject({ items: [], total: 0, latestAlertId: null, unreadCount: 0 });
  });
});

// M4-9..M4-12 (AC9', AC11', AC26): 알림함·읽지 않은 알림 수·읽음 처리 읽기/쓰기 모델
// - 모든 알림 created_at DESC, id DESC, 50건씩 (이전 관심 회사 포함, D7)
// - 읽음 상태는 관리자에게만: 방문자는 readAt·unreadCount 가 null 이고 unreadOnly 는 무시 (D3/D4)
// - 읽음 처리: 처음 읽은 시각 유지(멱등), "모두 읽음" 은 upToId 이하만
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { alert } from '@/db/schema/alerts';
import { markAlertRead, markAllAlertsRead } from '@/server/alerts';
import { PAGE_SIZE } from '@/server/contracts';
import { getAlerts, getUnreadCount } from '@/server/queries/alerts';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { seedCorps, seedMember } from '../../support/ingestion';
import { deliveryOf, seedAlert, seedDelivery } from '../../support/slack';
import { installWebDeps, uninstallWebDeps } from '../../support/web';

const { db, close } = createTestDb();
const clock = createFakeClock('2026-03-03T01:00:00.000Z');
const MIN = 60_000;
const admin = { includeReadState: true };
const visitor = { includeReadState: false };
const q = (page = 1, unreadOnly = false) => ({ page, unreadOnly });

beforeEach(async () => {
  clock.set('2026-03-03T01:00:00.000Z');
  await truncateAll(db);
  await installWebDeps({ db, clock });
  await seedCorps(db, 3);
});
afterEach(() => uninstallWebDeps());
afterAll(async () => close());

/** n 분 전에 생성된 알림 */
const seedAt = (minAgo: number, o: Parameters<typeof seedAlert>[2] = {}) =>
  seedAlert(db, clock, { createdAt: new Date(clock.now().getTime() - minAgo * MIN), ...o });

describe('getAlerts: 목록 (M4-10)', () => {
  it('알림이 없으면 빈 목록, total 0, latestAlertId null (방문자는 unreadCount null, 관리자는 0)', async () => {
    expect(await getAlerts(q(), visitor)).toEqual({
      items: [],
      page: 1,
      pageSize: PAGE_SIZE,
      total: 0,
      unreadCount: null,
      latestAlertId: null,
    });
    expect(await getAlerts(q(), admin)).toMatchObject({
      total: 0,
      unreadCount: 0,
      latestAlertId: null,
    });
  });

  it('created_at 내림차순, 같으면 id 내림차순', async () => {
    const a = await seedAt(30);
    const b = await seedAt(10);
    const c1 = await seedAt(20);
    const c2 = await seedAt(20);
    const page = await getAlerts(q(), admin);
    expect(page.items.map((i) => i.id)).toEqual([b.alertId, c2.alertId, c1.alertId, a.alertId]);
    expect(page.latestAlertId).toBe(c2.alertId); // 가장 큰 id (시각이 아니라 id 기준)
    expect(page.total).toBe(4);
  });

  it('페이지당 50건: 120건이면 50/50/20 이고 범위를 넘으면 빈 items 에 total 은 그대로', async () => {
    for (let i = 0; i < 120; i++) await seedAt(i);
    const p1 = await getAlerts(q(1), admin);
    const p2 = await getAlerts(q(2), admin);
    const p3 = await getAlerts(q(3), admin);
    const p4 = await getAlerts(q(4), admin);
    expect([p1.items.length, p2.items.length, p3.items.length, p4.items.length]).toEqual([
      50, 50, 20, 0,
    ]);
    expect(p1.pageSize).toBe(50);
    expect(p4).toMatchObject({ page: 4, total: 120 });
    // 페이지 간 중복 없음
    const ids = [...p1.items, ...p2.items, ...p3.items].map((i) => i.id);
    expect(new Set(ids).size).toBe(120);
  });

  it('항목에는 회사·카테고리 라벨·보고서명·접수일·정정·제출인·DART 링크·알림 시각이 있다', async () => {
    await seedMember(db, { n: 1 });
    const a = await seedAt(5, {
      corpCode: '00000001',
      corpName: '공시시점이름',
      reportNm: '[기재정정]주요사항보고서(유상증자결정)',
      rceptDt: '2026-03-02',
      flrNm: '엘앤에프',
      originalRceptNo: '20260101000001',
    });
    const [item] = (await getAlerts(q(), admin)).items;
    expect(item).toMatchObject({
      id: a.alertId,
      rceptNo: a.rceptNo,
      corpCode: '00000001',
      corpName: '회사1', // 마스터 우선
      isFormer: false,
      category: 'rights_offering',
      categoryLabel: '유상증자',
      isAmendment: true,
      originalRceptNo: '20260101000001',
      rceptDt: '2026-03-02',
      flrNm: '엘앤에프',
      summaryStatus: null, // 요약 행이 없는 알림은 null (M5-22: 행이 있으면 상태 값)
      dartViewerUrl: `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${a.rceptNo}`,
    });
    expect(item!.createdAt).toBe(new Date(clock.now().getTime() - 5 * MIN).toISOString());
  });

  it('이전 관심 회사(구성원 기간 종료)의 알림도 포함하고 isFormer=true, 활성 회사는 false, 이력 없는 회사도 포함하되 isFormer=false (#120 ADR-130)', async () => {
    await seedMember(db, { n: 1 });
    await seedMember(db, { n: 2, from: '2026-01-01T00:00:00Z', to: '2026-02-01T00:00:00Z' });
    const active = await seedAt(1, { corpCode: '00000001' });
    const former = await seedAt(2, { corpCode: '00000002' });
    const noHistory = await seedAt(3, { corpCode: '00000003' });
    const { items } = await getAlerts(q(), visitor);
    expect(items.map((i) => [i.id, i.isFormer])).toEqual([
      [active.alertId, false],
      [former.alertId, true],
      [noHistory.alertId, false], // 관심 회사였던 적이 없으면 이전 관심 회사 배지가 없다 (#120 ADR-130)
    ]);
  });

  it('재추가된 회사(과거 종료 구성원 + 현재 활성 구성원)는 isFormer=false', async () => {
    await seedMember(db, { n: 1, from: '2026-01-01T00:00:00Z', to: '2026-02-01T00:00:00Z' });
    await seedMember(db, { n: 1, from: '2026-02-15T00:00:00Z' });
    await seedAt(1, { corpCode: '00000001' });
    expect((await getAlerts(q(), admin)).items[0]!.isFormer).toBe(false);
  });
});

describe('방문자는 읽음 상태를 볼 수 없다 (M4-11)', () => {
  it('readAt 은 모두 null, unreadCount 는 null, 응답 JSON 에 읽은 시각이 없다 (DB 에는 읽은 알림이 있어도)', async () => {
    await seedAt(3, { readAt: new Date('2026-03-02T00:00:00Z') });
    await seedAt(2);
    const page = await getAlerts(q(), visitor);
    expect(page.items).toHaveLength(2);
    expect(page.items.every((i) => i.readAt === null)).toBe(true);
    expect(page.unreadCount).toBeNull();
    expect(JSON.stringify(page)).not.toContain('2026-03-02T00:00:00.000Z');
  });

  it('unreadOnly 를 요청해도 방문자에게는 무시되어 전체가 나온다 (필터로 읽음 여부를 추측할 수 없다)', async () => {
    await seedAt(3, { readAt: new Date('2026-03-02T00:00:00Z') });
    await seedAt(2);
    await seedAt(1);
    const filtered = await getAlerts(q(1, true), visitor);
    expect(filtered.total).toBe(3);
    expect(filtered.items).toHaveLength(3);
    const all = await getAlerts(q(1, false), visitor);
    expect(filtered.items.map((i) => i.id)).toEqual(all.items.map((i) => i.id));
  });
});

describe('관리자: 읽음 상태와 필터 (M4-12)', () => {
  it('readAt 과 unreadCount 가 채워진다', async () => {
    const read = await seedAt(3, { readAt: new Date('2026-03-03T00:30:00Z') });
    await seedAt(2);
    await seedAt(1);
    const page = await getAlerts(q(), admin);
    expect(page.unreadCount).toBe(2);
    expect(page.items.find((i) => i.id === read.alertId)!.readAt).toBe('2026-03-03T00:30:00.000Z');
    expect(page.items.filter((i) => i.readAt === null)).toHaveLength(2);
  });

  it('"안 읽음만" 은 읽지 않은 알림만, total 도 그 건수이고 이전 관심 회사 알림도 포함한다', async () => {
    await seedMember(db, { n: 1 });
    const readOne = await seedAt(4, {
      corpCode: '00000001',
      readAt: new Date('2026-03-03T00:00:00Z'),
    });
    const u1 = await seedAt(3, { corpCode: '00000001' });
    const u2 = await seedAt(2, { corpCode: '00000002' }); // 이전 관심 회사
    const page = await getAlerts(q(1, true), admin);
    expect(page.items.map((i) => i.id)).toEqual([u2.alertId, u1.alertId]);
    expect(page.items.map((i) => i.id)).not.toContain(readOne.alertId);
    expect(page.total).toBe(2);
    expect(page.unreadCount).toBe(2);
  });

  it('"안 읽음만" 의 페이지 분할: 120건 중 읽지 않은 60건은 50 + 10', async () => {
    for (let i = 0; i < 120; i++) {
      await seedAt(i, i % 2 === 0 ? {} : { readAt: new Date('2026-03-03T00:00:00Z') });
    }
    const p1 = await getAlerts(q(1, true), admin);
    const p2 = await getAlerts(q(2, true), admin);
    expect([p1.total, p1.items.length, p2.items.length]).toEqual([60, 50, 10]);
    expect(p1.unreadCount).toBe(60);
  });

  it('latestAlertId 는 읽음 여부와 무관한 최댓값이다 ("모두 읽음" 의 upToId)', async () => {
    await seedAt(3);
    const last = await seedAt(2, { readAt: new Date('2026-03-03T00:00:00Z') });
    expect((await getAlerts(q(1, true), admin)).latestAlertId).toBe(last.alertId);
    expect((await getAlerts(q(), visitor)).latestAlertId).toBe(last.alertId);
  });
});

describe('getUnreadCount', () => {
  it('읽지 않은 알림 수 (이전 관심 회사 포함, 읽은 것 제외)', async () => {
    expect(await getUnreadCount(db)).toBe(0);
    await seedMember(db, { n: 1 });
    await seedAt(3, { corpCode: '00000001' });
    await seedAt(2, { corpCode: '00000002' }); // 이전 관심 회사
    await seedAt(1, { corpCode: '00000001', readAt: new Date('2026-03-03T00:00:00Z') });
    expect(await getUnreadCount(db)).toBe(2);
    expect((await getAlerts(q(), admin)).unreadCount).toBe(2);
  });
});

describe('M4-9: Slack 전송 상태와 무관하게 알림함에 보인다 (AC33: in-app 영향 없음)', () => {
  it('sent/failed/unknown/skipped/pending/전송 행 없음 모두 목록에 나온다', async () => {
    const created = [];
    for (const st of ['sent', 'failed', 'unknown', 'skipped', 'pending', 'sending'] as const) {
      const a = await seedAt(created.length + 1);
      await seedDelivery(db, a.alertId, { status: st, attempts: 1, updatedAt: clock.now() });
      created.push(a.alertId);
    }
    created.push((await seedAt(created.length + 1)).alertId); // M4 이전 알림 (행 없음)
    const page = await getAlerts(q(), admin);
    expect(page.items.map((i) => i.id).sort((x, y) => x - y)).toEqual(
      [...created].sort((x, y) => x - y),
    );
    expect(page.total).toBe(7);
    expect(await deliveryOf(db, created[0]!)).toBeDefined();
  });
});

describe('markAlertRead', () => {
  it('읽음 처리하고 true, 처음 읽은 시각을 유지한다 (멱등)', async () => {
    const a = await seedAt(1);
    const t1 = new Date('2026-03-03T01:10:00.000Z');
    const t2 = new Date('2026-03-03T01:20:00.000Z');
    expect(await markAlertRead(db, a.alertId, t1)).toBe(true);
    expect(await markAlertRead(db, a.alertId, t2)).toBe(true);
    const [row] = await db.select().from(alert).where(eq(alert.id, a.alertId));
    expect(row!.readAt!.toISOString()).toBe(t1.toISOString());
  });

  it('없는 알림이면 false 이고 다른 알림은 바뀌지 않는다', async () => {
    const a = await seedAt(1);
    expect(await markAlertRead(db, a.alertId + 1000, clock.now())).toBe(false);
    expect((await db.select().from(alert))[0]!.readAt).toBeNull();
  });

  it('한 건만 읽음 처리하고 나머지는 그대로다', async () => {
    const a = await seedAt(2);
    const b = await seedAt(1);
    await markAlertRead(db, a.alertId, clock.now());
    expect(await getUnreadCount(db)).toBe(1);
    const rows = await db.select().from(alert).where(eq(alert.id, b.alertId));
    expect(rows[0]!.readAt).toBeNull();
  });
});

describe('markAllAlertsRead', () => {
  it('읽지 않은 알림을 모두 읽음 처리하고 처리한 건수를 돌려준다 (이미 읽은 것의 시각은 유지)', async () => {
    const early = new Date('2026-03-03T00:00:00.000Z');
    const already = await seedAt(3, { readAt: early });
    await seedAt(2);
    await seedAt(1);
    const now = new Date('2026-03-03T02:00:00.000Z');
    expect(await markAllAlertsRead(db, now)).toBe(2);
    expect(await getUnreadCount(db)).toBe(0);
    const [row] = await db.select().from(alert).where(eq(alert.id, already.alertId));
    expect(row!.readAt!.toISOString()).toBe(early.toISOString());
    // 다시 호출하면 0건
    expect(await markAllAlertsRead(db, now)).toBe(0);
  });

  it('upToId 이하만 처리한다: 그 뒤에 도착한 알림은 안 읽음으로 남는다', async () => {
    const a = await seedAt(3);
    const b = await seedAt(2);
    const late = await seedAt(1); // 화면을 본 뒤 도착
    expect(await markAllAlertsRead(db, clock.now(), b.alertId)).toBe(2);
    const rows = await db.select().from(alert).orderBy(alert.id);
    expect(rows.map((r) => [r.id, r.readAt !== null])).toEqual([
      [a.alertId, true],
      [b.alertId, true],
      [late.alertId, false],
    ]);
    expect(await getUnreadCount(db)).toBe(1);
  });

  it('upToId 가 0건에 해당하면 0', async () => {
    const a = await seedAt(1);
    expect(await markAllAlertsRead(db, clock.now(), a.alertId - 1)).toBe(0);
    expect(await getUnreadCount(db)).toBe(1);
  });

  it('알림이 없으면 0', async () => {
    expect(await markAllAlertsRead(db, clock.now())).toBe(0);
  });
});

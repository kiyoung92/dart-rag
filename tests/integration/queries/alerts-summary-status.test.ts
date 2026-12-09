// M5-22: 알림함 항목의 summaryStatus — 요약 행이 있으면 상태, 없으면 null (P6: 상태 문구만). 방문자·관리자 동일.
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getAlerts } from '@/server/queries/alerts';
import { SUMMARY_STATUS_LABELS } from '@/server/contracts';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { seedCorps } from '../../support/ingestion';
import { seedAlert } from '../../support/slack';
import { seedSummary } from '../../support/summary-seed';
import { SUMMARY_STATUSES } from '@/db/schema/summaries';
import { installWebDeps, uninstallWebDeps } from '../../support/web';

const { db, close } = createTestDb();
const clock = createFakeClock('2026-03-03T01:00:00.000Z');
const admin = { includeReadState: true };
const visitor = { includeReadState: false };
const q = { page: 1, unreadOnly: false };
const MIN = 60_000;

beforeEach(async () => {
  clock.set('2026-03-03T01:00:00.000Z');
  await truncateAll(db);
  await installWebDeps({ db, clock });
  await seedCorps(db, 2);
});
afterEach(() => uninstallWebDeps());
afterAll(async () => close());

describe('getAlerts: summaryStatus (M5-22)', () => {
  it('요약 행이 없는 알림은 null (M5 이전·비활성 전 알림)', async () => {
    await seedAlert(db, clock, { corpCode: '00000001' });
    const [item] = (await getAlerts(q, admin)).items;
    expect(item!.summaryStatus).toBeNull();
  });

  it.each(SUMMARY_STATUSES.map((s) => [s]))(
    '요약 상태 %s 가 그대로 담기고 화면 문구가 정의돼 있다',
    async (status) => {
      const a = await seedAlert(db, clock, { corpCode: '00000001' });
      await seedSummary(db, a.rceptNo, { status });
      const [item] = (await getAlerts(q, visitor)).items;
      expect(item!.summaryStatus).toBe(status);
      expect(SUMMARY_STATUS_LABELS[status]).toBeTruthy();
    },
  );

  it('요약이 있는 알림과 없는 알림이 섞여 있어도 각자 자기 상태이고 목록 순서·개수는 같다', async () => {
    const old = await seedAlert(db, clock, {
      corpCode: '00000001',
      createdAt: new Date(clock.now().getTime() - 30 * MIN),
    });
    const mid = await seedAlert(db, clock, {
      corpCode: '00000001',
      createdAt: new Date(clock.now().getTime() - 20 * MIN),
    });
    const recent = await seedAlert(db, clock, {
      corpCode: '00000001',
      createdAt: new Date(clock.now().getTime() - 10 * MIN),
    });
    await seedSummary(db, old.rceptNo, { status: 'ready' });
    await seedSummary(db, recent.rceptNo, { status: 'generating' });
    const page = await getAlerts(q, admin);
    expect(page.total).toBe(3);
    expect(page.items.map((i) => [i.id, i.summaryStatus])).toEqual([
      [recent.alertId, 'generating'],
      [mid.alertId, null],
      [old.alertId, 'ready'],
    ]);
  });

  it('방문자와 관리자에게 같은 summaryStatus 가 나간다 (읽음 상태만 다르다)', async () => {
    const a = await seedAlert(db, clock, { corpCode: '00000001' });
    await seedSummary(db, a.rceptNo, { status: 'cap_exceeded' });
    expect((await getAlerts(q, visitor)).items[0]!.summaryStatus).toBe('cap_exceeded');
    expect((await getAlerts(q, admin)).items[0]!.summaryStatus).toBe('cap_exceeded');
  });

  it('요약 상태 때문에 알림이 중복되거나 빠지지 않는다 (공시당 요약 1행, 120건 페이징)', async () => {
    for (let i = 0; i < 60; i++) {
      const a = await seedAlert(db, clock, {
        corpCode: '00000001',
        createdAt: new Date(clock.now().getTime() - i * MIN),
      });
      if (i % 2 === 0) await seedSummary(db, a.rceptNo, { status: 'ready' });
    }
    const p1 = await getAlerts({ page: 1, unreadOnly: false }, admin);
    const p2 = await getAlerts({ page: 2, unreadOnly: false }, admin);
    expect(p1.total).toBe(60);
    expect(p1.items.length + p2.items.length).toBe(60);
    expect(new Set([...p1.items, ...p2.items].map((i) => i.id)).size).toBe(60);
  });

  it('요약 읽기 모델은 DTO 에 요약 본문을 싣지 않는다 (상태만)', async () => {
    const a = await seedAlert(db, clock, { corpCode: '00000001' });
    await seedSummary(db, a.rceptNo, {
      status: 'ready',
      outputRaw: { v: 1, text: 'RAW_SECRET_TEXT' },
      bullets: [
        {
          text: '비공개 글머리표 텍스트',
          citations: [
            { fileName: 'a.xml', paraId: 'p00000', charStart: 0, charEnd: 5, quote: '인용 구절' },
          ],
        },
      ],
    });
    const page = await getAlerts(q, visitor);
    expect(JSON.stringify(page)).not.toContain('비공개 글머리표 텍스트');
    expect(JSON.stringify(page)).not.toContain('RAW_SECRET_TEXT');
  });
});

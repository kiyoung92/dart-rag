// AC8: 모의 시계로 스케줄러 tick + 워커 실행을 돌려, 새 알림 카테고리 공시가 처음 나타난 시각부터
// 알림 생성(first_seen)까지의 지연이 폴링 간격 + 5분 이내이고 알림은 정확히 1건임을 보인다. (알림 행만; Slack 은 M4)
import { asc } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { tick } from '@/worker/scheduler';
import { alert } from '@/db/schema/alerts';
import { filing, pollRun } from '@/db/schema/filings';
import { listJson } from '../../support/dart-client';
import { createTestDb, truncateAll } from '../../support/db';
import {
  SCHEDULE,
  createDrain,
  createIngestHarness,
  listItem,
  markMasterAndMarketFresh,
  queuedJobs,
  seedCorps,
  seedMember,
} from '../../support/ingestion';

const { db, close } = createTestDb();

beforeEach(async () => {
  await truncateAll(db);
  await seedCorps(db, 2);
  await seedMember(db, { n: 1, largeHoldingAlert: true });
});
afterAll(async () => close());

const kst = (iso: string) => new Date(`${iso}+09:00`);

/** startKst 부터 endKst 까지 30초 간격으로 tick + 작업 소진을 반복한다 */
async function simulate(opts: { start: string; end: string; appearsAt: string }) {
  const startAt = kst(opts.start);
  const h = createIngestHarness({ db, start: startAt.toISOString() });
  await markMasterAndMarketFresh(db, startAt);
  const appears = kst(opts.appearsAt);
  h.onList((q) => {
    // 공시는 appears 이후에만 API 응답에 나타난다
    if (h.clock.now() < appears) return listJson([], { total_count: 0, total_page: 1 });
    return listJson(
      [
        listItem(1, {
          report_nm: '주요사항보고서(유상증자결정)',
          rcept_no: '20260303000777',
          rcept_dt: '20260303',
        }),
      ],
      { page_no: q.pageNo, total_page: 1, total_count: 1 },
    );
  });
  const drain = createDrain(h, db);
  const schedule = {
    ...SCHEDULE,
    softCap: 10_000,
  };
  for (let t = startAt.getTime(); t <= kst(opts.end).getTime(); t += 30_000) {
    h.clock.set(new Date(t));
    await tick({ db, clock: h.clock, logger: h.captured.logger, schedule });
    await drain();
  }
  return h;
}

describe('AC8: 알림 지연 ≤ 폴링 간격 + 5분', () => {
  it('피크(평일 10분): 10:03 에 올라온 공시는 다음 슬롯에서 정확히 1건의 알림이 된다', async () => {
    const h = await simulate({
      start: '2026-03-03T09:50:00',
      end: '2026-03-03T10:40:00',
      appearsAt: '2026-03-03T10:03:00',
    });
    const alerts = await db.select().from(alert);
    expect(alerts).toHaveLength(1);
    const latencyMin =
      (alerts[0]!.createdAt.getTime() - kst('2026-03-03T10:03:00').getTime()) / 60_000;
    expect(latencyMin).toBeGreaterThan(0);
    expect(latencyMin).toBeLessThanOrEqual(10 + 5);
    // 첫 감지는 10:10 슬롯 (tick 30초 단위)
    expect(alerts[0]!.createdAt.getTime()).toBe(kst('2026-03-03T10:10:00').getTime());
    // 이후 슬롯에서 같은 공시를 다시 봐도 공시/알림은 1건
    expect(await db.select().from(filing)).toHaveLength(1);
    // 슬롯당 정기 폴링 1회: 09:50~10:40 = 6개 슬롯
    const runs = await db.select().from(pollRun).orderBy(asc(pollRun.slotStart));
    expect(runs.map((r) => r.slotStart!.toISOString())).toEqual(
      ['09:50', '10:00', '10:10', '10:20', '10:30', '10:40'].map((m) =>
        kst(`2026-03-03T${m}:00`).toISOString(),
      ),
    );
    expect(h.captured.records.filter((r) => r.msg === 'poll.slot_already_run')).toHaveLength(0);
  });

  it('비피크(토요일 60분): 10:05 에 올라온 공시는 11:00 슬롯에서 알림, 지연 ≤ 65분', async () => {
    await simulate({
      start: '2026-03-07T09:40:00',
      end: '2026-03-07T12:10:00',
      appearsAt: '2026-03-07T10:05:00',
    });
    const alerts = await db.select().from(alert);
    expect(alerts).toHaveLength(1);
    const latencyMin =
      (alerts[0]!.createdAt.getTime() - kst('2026-03-07T10:05:00').getTime()) / 60_000;
    expect(latencyMin).toBeLessThanOrEqual(60 + 5);
    expect(alerts[0]!.createdAt.getTime()).toBe(kst('2026-03-07T11:00:00').getTime());
  });

  it('같은 슬롯에서 tick 을 여러 번 호출해도 poll.run 은 한 번만 등록된다', async () => {
    const startAt = kst('2026-03-03T10:00:00');
    const h = createIngestHarness({ db, start: startAt.toISOString() });
    await markMasterAndMarketFresh(db, startAt);
    for (let i = 0; i < 5; i++) {
      h.clock.set(new Date(startAt.getTime() + i * 30_000));
      await tick({ db, clock: h.clock, logger: h.captured.logger, schedule: SCHEDULE });
    }
    expect(await queuedJobs(db, 'poll.run')).toHaveLength(1);
  });
});

// AC4: 구성원 추가는 설정 기간(기본 90일) 백필을 등록한다. 백필 공시는 is_backfill=true, 알림 0건.
// AC18(백필 부분): 소프트 상한에서 백필은 paused_cap 으로 멈추고 상한이 풀리면(다음 KST 날) 재개된다.
// 핸들러 계약: 비활성 구성원은 no-op, running/paused_cap 은 pending 으로 되돌리지 않는다.
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { runBackfill } from '@/core/ingestion/backfill';
import { getJob } from '@/core/jobs/queue';
import { recordDartCall } from '@/core/opendart/ledger';
import { addCompany, removeCompany, setLargeHoldingAlert } from '@/core/workspace/service';
import { tick } from '@/worker/scheduler';
import { alert } from '@/db/schema/alerts';
import { filing, pollRun } from '@/db/schema/filings';
import { apiCallLedger } from '@/db/schema/ops';
import { workspaceMember } from '@/db/schema/workspace';
import { listJson, statusJson } from '../../support/dart-client';
import { createTestDb, truncateAll } from '../../support/db';
import {
  SCHEDULE,
  code,
  createDrain,
  createIngestHarness,
  listItem,
  markMasterAndMarketFresh,
  members,
  paged,
  queuedJobs,
  seedCorps,
  seedMember,
} from '../../support/ingestion';

const { db, close } = createTestDb();
const BACKFILL = { backfillDays: 90, pageCount: 100 };

beforeEach(async () => {
  await truncateAll(db);
  await seedCorps(db, 3);
});
afterAll(async () => close());

const ctx = (h: { clock: { now(): Date } }) => ({ now: h.clock.now(), actor: 'admin' });

describe('AC4: 구성원 추가 → 백필', () => {
  it('90일 창으로 호출하고 공시는 is_backfill=true, 알림은 0건 (알림 카테고리·대량보유 알림이 켜진 회사의 대량보유 포함)', async () => {
    const h = createIngestHarness({ db });
    await addCompany(db, code(1), ctx(h));
    await addCompany(db, code(2), ctx(h));
    await setLargeHoldingAlert(db, code(1), true, ctx(h)); // 설정이 켜져 있어도 백필은 알림 0
    h.onList((q) => {
      const n = Number(q.corpCode);
      return paged([
        [
          listItem(n, {
            rcept_no: `2026012${n}000001`,
            rcept_dt: `2026012${n}`,
            report_nm: '주요사항보고서(회사합병결정)',
          }),
          listItem(n, {
            rcept_no: `2026012${n}000002`,
            rcept_dt: `2026012${n}`,
            report_nm: '주식등의대량보유상황보고서(일반)',
            flr_nm: '국민연금공단',
          }),
        ],
      ])(q);
    });
    const drain = createDrain(h, db);
    expect(await drain()).toBe(2);

    const calls = h.listCalls();
    expect(calls).toHaveLength(2);
    for (const c of calls) {
      // 2026-03-03 − 90일 = 2025-12-03
      expect(c).toMatchObject({ bgnDe: '20251203', endDe: '20260303', pageNo: 1, pageCount: 100 });
    }
    expect((await members(db)).map((m) => m.backfillStatus)).toEqual(['done', 'done']);
    const rows = await db.select().from(filing);
    expect(rows).toHaveLength(4);
    expect(rows.every((r) => r.isBackfill)).toBe(true);
    expect(await db.select().from(alert)).toHaveLength(0);
    // 원장 용도는 backfill, 백필 실행 이력은 kind='backfill'
    expect((await db.select().from(apiCallLedger)).every((l) => l.purpose === 'backfill')).toBe(
      true,
    );
    expect((await db.select().from(pollRun)).map((r) => [r.kind, r.status])).toEqual([
      ['backfill', 'success'],
      ['backfill', 'success'],
    ]);
  });

  it('여러 페이지 백필도 전부 저장한다', async () => {
    const h = createIngestHarness({ db });
    await addCompany(db, code(2), ctx(h));
    const mk = (i: number) => listItem(2, { rcept_no: `2026020100000${i}`, rcept_dt: '20260201' });
    h.onList(paged([[mk(1), mk(2)], [mk(3)]]));
    await createDrain(h, db)();
    expect(h.listCalls().map((c) => c.pageNo)).toEqual([1, 2]);
    expect(await db.select().from(filing)).toHaveLength(3);
  });

  it('013(데이터 없음)도 백필 완료다', async () => {
    const h = createIngestHarness({ db });
    await addCompany(db, code(2), ctx(h));
    await createDrain(h, db)();
    expect((await members(db))[0]!.backfillStatus).toBe('done');
    expect((await members(db))[0]!.backfillCompletedAt).not.toBeNull();
  });

  it('백필이 끝나기 전에는 정기 폴링 대상이 아니다 (tick 이 poll.run 을 등록하지 않는다)', async () => {
    const h = createIngestHarness({ db });
    await markMasterAndMarketFresh(db, h.clock.now());
    await addCompany(db, code(2), ctx(h));
    await tick({ db, clock: h.clock, logger: h.captured.logger, schedule: SCHEDULE });
    expect((await queuedJobs(db, 'poll.run')).length).toBe(0);
    await createDrain(h, db)();
    h.clock.advance(11 * 60_000);
    await tick({ db, clock: h.clock, logger: h.captured.logger, schedule: SCHEDULE });
    expect((await queuedJobs(db, 'poll.run')).length).toBe(1);
  });
});

describe('백필 핸들러 계약', () => {
  it('비활성(제거된) 구성원의 백필 작업은 OpenDART 호출 없이 성공 처리되고 상태를 바꾸지 않는다', async () => {
    const h = createIngestHarness({ db });
    const added = await addCompany(db, code(2), ctx(h));
    h.clock.advance(1000);
    await removeCompany(db, code(2), ctx(h));
    await createDrain(h, db)();
    expect(h.fetch.calls).toHaveLength(0);
    expect((await getJob(db, added.backfillJobId!))?.status).toBe('succeeded');
    expect((await members(db))[0]!.backfillStatus).toBe('pending');
    expect(await db.select().from(pollRun)).toHaveLength(0);
  });

  it('이미 done 인 구성원은 다시 호출하지 않는다', async () => {
    const h = createIngestHarness({ db });
    const id = await seedMember(db, { n: 2, backfill: 'done' });
    const res = await runBackfill(
      { db, client: h.client, clock: h.clock, logger: h.captured.logger },
      BACKFILL,
      { corpCode: code(2), memberId: id },
    );
    expect(res.outcome).toBe('skipped_done');
    expect(h.fetch.calls).toHaveLength(0);
  });

  it('작업의 corp_code 가 구성원과 다르면 건너뛴다', async () => {
    const h = createIngestHarness({ db });
    const id = await seedMember(db, { n: 2, backfill: 'pending' });
    const res = await runBackfill(
      { db, client: h.client, clock: h.clock, logger: h.captured.logger },
      BACKFILL,
      { corpCode: code(3), memberId: id },
    );
    expect(res.outcome).toBe('skipped_mismatch');
    expect(h.fetch.calls).toHaveLength(0);
    expect((await members(db))[0]!.backfillStatus).toBe('pending');
  });

  it('존재하지 않는 구성원 ID 는 no-op', async () => {
    const h = createIngestHarness({ db });
    const res = await runBackfill(
      { db, client: h.client, clock: h.clock, logger: h.captured.logger },
      BACKFILL,
      { corpCode: code(2), memberId: 99_999 },
    );
    expect(res.outcome).toBe('skipped_inactive');
  });

  it('running 상태에서 재실행해도 pending 으로 돌아가지 않고 done 으로 끝난다', async () => {
    const h = createIngestHarness({ db });
    const id = await seedMember(db, { n: 2, backfill: 'running' });
    const res = await runBackfill(
      { db, client: h.client, clock: h.clock, logger: h.captured.logger },
      BACKFILL,
      { corpCode: code(2), memberId: id },
    );
    expect(res.outcome).toBe('done');
    expect((await members(db))[0]!.backfillStatus).toBe('done');
  });

  it('실패(5xx)하면 running 을 유지하고(pending 으로 되돌리지 않음) 작업은 재시도된다', async () => {
    const h = createIngestHarness({ db });
    const added = await addCompany(db, code(2), ctx(h));
    h.onList(() => new Response('err', { status: 500 }));
    await createDrain(h, db)();
    expect((await members(db))[0]!.backfillStatus).toBe('running');
    const job = (await getJob(db, added.backfillJobId!))!;
    expect(job.status).toBe('queued'); // 큐 백오프 후 재시도 대기
    expect(job.attempts).toBe(1);
    expect((await db.select().from(pollRun))[0]!.status).toBe('failed');
  });

  it('halt(020) 시 running 으로 남기고, 해제 후 스케줄러가 다시 등록해 완료한다', async () => {
    const h = createIngestHarness({ db });
    await markMasterAndMarketFresh(db, h.clock.now());
    await addCompany(db, code(2), ctx(h));
    h.onList(() => statusJson('020', '한도 초과'));
    const drain = createDrain(h, db);
    await drain();
    expect((await members(db))[0]!.backfillStatus).toBe('running');
    const callsAfterHalt = h.fetch.calls.length;
    // halt 중에는 tick 이 아무것도 등록하지 않는다
    h.clock.advance(30 * 60_000);
    await tick({ db, clock: h.clock, logger: h.captured.logger, schedule: SCHEDULE });
    expect(await queuedJobs(db)).toHaveLength(0);
    expect(h.fetch.calls).toHaveLength(callsAfterHalt);
    // 다음 KST 날 00:06 에 halt 해제 → 백필 재등록 → 완료
    h.onList(paged([[listItem(2, { rcept_no: '20260301000001' })]]));
    h.clock.set('2026-03-03T15:06:00.000Z');
    await tick({ db, clock: h.clock, logger: h.captured.logger, schedule: SCHEDULE });
    await drain();
    expect((await members(db))[0]!.backfillStatus).toBe('done');
  });
});

describe('AC18: 소프트 상한에서 백필 일시 중지와 재개', () => {
  async function capped() {
    const h = createIngestHarness({ db, overrides: { softCap: 1 } });
    await markMasterAndMarketFresh(db, h.clock.now());
    await addCompany(db, code(1), ctx(h));
    await addCompany(db, code(2), ctx(h));
    await recordDartCall(db, {
      calledAt: h.clock.now(),
      endpoint: 'list.json',
      purpose: 'poll',
      httpStatus: 200,
      dartStatus: '000',
      durationMs: 1,
      errorClass: null,
    });
    return h;
  }

  it('상한에 도달하면 OpenDART 호출 없이 모든 대기 구성원이 paused_cap 이 된다', async () => {
    const h = await capped();
    await createDrain(h, db)();
    expect((await members(db)).map((m) => m.backfillStatus)).toEqual(['paused_cap', 'paused_cap']);
    expect(h.fetch.calls).toHaveLength(0);
  });

  it('상한이 풀리기 전에는 tick 이 백필을 다시 등록하지 않고, 다음 KST 날 재개해 완료한다', async () => {
    const h = await capped();
    h.onList(paged([[listItem(1, { rcept_no: '20260301000001', rcept_dt: '20260301' })]]));
    const drain = createDrain(h, db);
    await drain();
    const sched = { ...SCHEDULE, softCap: 1 };
    await tick({ db, clock: h.clock, logger: h.captured.logger, schedule: sched });
    expect(await queuedJobs(db, 'backfill.company')).toHaveLength(0);

    h.clock.set('2026-03-03T15:30:00.000Z'); // 다음 KST 날 00:30
    await markMasterAndMarketFresh(db, h.clock.now());
    await tick({ db, clock: h.clock, logger: h.captured.logger, schedule: sched });
    expect(await queuedJobs(db, 'backfill.company')).toHaveLength(2);
    await drain();
    // 새 날의 상한(1건)을 첫 구성원 백필이 소진하므로 두 번째는 다시 paused_cap (상한 재적용)
    expect((await members(db)).map((m) => m.backfillStatus)).toEqual(['done', 'paused_cap']);
    const [f] = await db.select().from(filing);
    expect(f!.isBackfill).toBe(true);
    expect(await db.select().from(alert)).toHaveLength(0);
  });

  it('paused_cap 구성원에 대한 재실행이 상한 중이면 paused_cap 을 유지한다 (pending 으로 후퇴 없음)', async () => {
    const h = await capped();
    const [m] = await members(db);
    for (let i = 0; i < 2; i++) {
      await runBackfill(
        { db, client: h.client, clock: h.clock, logger: h.captured.logger },
        BACKFILL,
        { corpCode: code(1), memberId: m!.id },
      );
      expect((await members(db))[0]!.backfillStatus).toBe('paused_cap');
    }
  });

  it('부분 수집 후 상한에 걸리면 받은 항목은 저장하고 paused_cap', async () => {
    const h = createIngestHarness({ db, overrides: { softCap: 2 } });
    await addCompany(db, code(2), ctx(h));
    const mk = (i: number) => listItem(2, { rcept_no: `2026020100000${i}`, rcept_dt: '20260201' });
    h.onList((q) => listJson([mk(q.pageNo)], { page_no: q.pageNo, total_page: 3, total_count: 3 }));
    await createDrain(h, db)();
    expect((await members(db))[0]!.backfillStatus).toBe('paused_cap');
    expect((await db.select().from(filing)).map((f) => f.rceptNo).sort()).toEqual([
      '20260201000001',
      '20260201000002',
    ]);
    expect(await db.select().from(alert)).toHaveLength(0);
  });

  it('정기 폴링은 같은 상한에서도 계속된다 (백필/시장 갱신만 막힌다)', async () => {
    const h = await capped();
    await db
      .update(workspaceMember)
      .set({ backfillStatus: 'done' })
      .where(eq(workspaceMember.corpCode, code(1)));
    h.onList(
      paged([[listItem(1, { rcept_no: '20260303000001', report_nm: '주요사항보고서(감자결정)' })]]),
    );
    await tick({
      db,
      clock: h.clock,
      logger: h.captured.logger,
      schedule: { ...SCHEDULE, softCap: 1 },
    });
    await createDrain(h, db)();
    expect(await db.select().from(alert)).toHaveLength(1);
    const purposes = (await db.select().from(apiCallLedger)).map((l) => l.purpose);
    expect(purposes.filter((p) => p === 'poll').length).toBeGreaterThanOrEqual(2);
  });
});

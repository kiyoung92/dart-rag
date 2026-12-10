// P2-M1 M1-6: filing.origin 승격 의미
// - 탐색(origin=report_discovery)이 넣은 숨은 행을 폴링·백필이 나중에 같은 rcept_no 로 보면 origin='list' 로 승격한다
//   (중복 행 없음, 알림 없음, first_seen_at 유지, is_backfill 은 이번 수집 값, first_seen_poll_run_id 는 비어 있을 때만 채움)
// - 탐색이 이미 Phase 1 이 저장한 행(origin=list)을 만나면 아무것도 바꾸지 않는다
// - 숨은 행은 알림을 만들지 않는다 (탐색이 넣는 행은 periodic_report 뿐)
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { DartListItem } from '@/core/opendart/types';
import { runBackfill } from '@/core/ingestion/backfill';
import { persistFiling, toFilingRecord } from '@/core/ingestion/persist';
import { runPoll } from '@/core/ingestion/poll';
import { alert } from '@/db/schema/alerts';
import { filing, pollRun } from '@/db/schema/filings';
import { workspaceMember } from '@/db/schema/workspace';
import { createTestDb, truncateAll } from '../../support/db';
import {
  code,
  createIngestHarness,
  listItem,
  paged,
  seedCorps,
  seedMember,
} from '../../support/ingestion';

const { db, close } = createTestDb();
const POLL = { lookbackDays: 7, pageCount: 100 };
const BACKFILL = { backfillDays: 90, pageCount: 100, catchUpOverlapDays: 7 };
const RCEPT = '20260302000001';
const DISCOVERED_AT = new Date('2026-03-02T05:00:00.000Z');
const LATER = new Date('2026-03-03T01:00:00.000Z');

const REPORT_NM = '사업보고서 (2025.12)';
const item = (over: Record<string, string> = {}) =>
  listItem(1, {
    rcept_no: RCEPT,
    report_nm: REPORT_NM,
    rcept_dt: '20260302',
    ...over,
  }) as Record<string, string> & DartListItem;

beforeEach(async () => {
  await truncateAll(db);
  await seedCorps(db, 2);
  await seedMember(db, { n: 1, largeHoldingAlert: true });
});
afterAll(async () => close());

const row = async () => (await db.select().from(filing).where(eq(filing.rceptNo, RCEPT)))[0]!;
const discover = (over: Record<string, string> = {}) =>
  persistFiling(db, toFilingRecord(item(over))!, {
    now: DISCOVERED_AT,
    pollRunId: null,
    isBackfill: true,
    origin: 'report_discovery',
  });

const poll = (h: ReturnType<typeof createIngestHarness>) =>
  runPoll({ db, client: h.client, clock: h.clock, logger: h.captured.logger }, POLL, {
    kind: 'manual',
  });

describe('탐색 저장', () => {
  it('origin=report_discovery, is_backfill=true 로 저장되고 알림이 없다', async () => {
    const res = await discover();
    expect(res).toEqual({ inserted: true, alertId: null });
    expect(await row()).toMatchObject({
      origin: 'report_discovery',
      isBackfill: true,
      category: 'periodic_report',
      firstSeenPollRunId: null,
    });
    expect(await db.select().from(alert)).toHaveLength(0);
  });

  it('같은 rcept_no 를 탐색이 다시 저장해도 행은 1개, 변화 없음', async () => {
    await discover();
    const before = await row();
    expect(await discover()).toEqual({ inserted: false, alertId: null });
    expect(await row()).toEqual(before);
  });

  it('origin 을 생략하면 기본 list 로 저장된다 (Phase 1 호출부 호환)', async () => {
    await persistFiling(db, toFilingRecord(item())!, {
      now: DISCOVERED_AT,
      pollRunId: null,
      isBackfill: false,
    });
    expect((await row()).origin).toBe('list');
  });
});

describe('승격: 폴링이 숨은 행을 나중에 본다', () => {
  it('origin=list 로 승격되고 중복·알림 없음, first_seen_at 유지, is_backfill=false, first_seen_poll_run_id 채움', async () => {
    await discover();
    const h = createIngestHarness({ db });
    h.clock.set(LATER);
    h.onList(paged([[item()]]));
    const result = await poll(h);
    const f = await row();
    expect(await db.select().from(filing)).toHaveLength(1);
    expect(f.origin).toBe('list');
    expect(f.isBackfill).toBe(false);
    expect(f.firstSeenAt).toEqual(DISCOVERED_AT); // 최초 발견 시각은 유지
    expect(f.firstSeenPollRunId).not.toBeNull();
    const runs = await db.select().from(pollRun);
    expect(f.firstSeenPollRunId).toBe(runs[0]!.id);
    // 알림 없음 (periodic_report 는 알림 비대상)
    expect(await db.select().from(alert)).toHaveLength(0);
    expect(result.alerts).toBe(0);
    // 승격된 행은 신규로 세지 않는다 (items_new 과소 집계, 문서화된 동작)
    expect(result.itemsNew).toBe(0);
  });

  it('승격 뒤 같은 응답을 다시 폴링해도 변화 없음', async () => {
    await discover();
    const h = createIngestHarness({ db });
    h.clock.set(LATER);
    h.onList(paged([[item()]]));
    await poll(h);
    const after = await row();
    h.clock.advance(60_000);
    await poll(h);
    expect(await row()).toEqual(after);
    expect(await db.select().from(alert)).toHaveLength(0);
  });

  it('이미 first_seen_poll_run_id 가 있는 숨은 행은 그 값을 덮어쓰지 않는다 (coalesce)', async () => {
    const h = createIngestHarness({ db });
    h.onList(paged([[]]));
    await poll(h); // poll_run 1건 생성
    const [run] = await db.select().from(pollRun);
    await discover();
    await db.update(filing).set({ firstSeenPollRunId: run!.id }).where(eq(filing.rceptNo, RCEPT));
    h.clock.set(LATER);
    h.onList(paged([[item()]]));
    await poll(h);
    const f = await row();
    expect(f.origin).toBe('list');
    expect(f.firstSeenPollRunId).toBe(run!.id);
  });
});

describe('승격: 백필이 숨은 행을 나중에 본다', () => {
  it('origin=list, is_backfill=true 로 승격되고 알림 없음', async () => {
    await discover();
    const h = createIngestHarness({ db });
    h.clock.set(LATER);
    h.onList(paged([[item()]]));
    // 백필 대상 구성원(회사 1)을 pending 으로 되돌린다
    const [member] = await db
      .update(workspaceMember)
      .set({ backfillStatus: 'pending' })
      .where(eq(workspaceMember.corpCode, code(1)))
      .returning({ id: workspaceMember.id });
    const res = await runBackfill(
      { db, client: h.client, clock: h.clock, logger: h.captured.logger },
      BACKFILL,
      { corpCode: code(1), memberId: member!.id },
    );
    expect(res.outcome).toBe('done');
    const f = await row();
    expect(f).toMatchObject({ origin: 'list', isBackfill: true });
    expect(f.firstSeenAt).toEqual(DISCOVERED_AT);
    expect(await db.select().from(filing)).toHaveLength(1);
    expect(await db.select().from(alert)).toHaveLength(0);
  });
});

describe('Phase 1 이 먼저 저장한 행을 탐색이 만날 때', () => {
  it('origin=list 는 그대로 list 이고 is_backfill·first_seen 도 바뀌지 않는다 (피드에 계속 보임)', async () => {
    await persistFiling(db, toFilingRecord(item())!, {
      now: LATER,
      pollRunId: null,
      isBackfill: false,
    });
    const before = await row();
    expect(await discover()).toEqual({ inserted: false, alertId: null });
    expect(await row()).toEqual(before);
    expect((await row()).origin).toBe('list');
  });

  it('list 로 저장된 행을 list 가 다시 저장해도 변화 없음 (승격 UPDATE 는 report_discovery 행에만 적용)', async () => {
    await persistFiling(db, toFilingRecord(item())!, {
      now: LATER,
      pollRunId: null,
      isBackfill: false,
    });
    const before = await row();
    await persistFiling(db, toFilingRecord(item())!, {
      now: new Date(LATER.getTime() + 60_000),
      pollRunId: null,
      isBackfill: true,
    });
    expect(await row()).toEqual(before); // is_backfill 도 true 로 바뀌지 않는다
  });
});

describe('알림 불변식: 숨은 행 승격은 알림을 만들지 않는다', () => {
  it('대량보유 알림이 켜진 구성원이 있어도 승격된 사업보고서에는 알림이 없다', async () => {
    await discover();
    const h = createIngestHarness({ db });
    h.clock.set(LATER);
    h.onList(paged([[item()]]));
    await poll(h);
    expect((await row()).category).toBe('periodic_report');
    expect(await db.select().from(alert)).toHaveLength(0);
  });

  it('같은 응답에 새 알림 대상 공시가 함께 있으면 그 공시만 알림이 생긴다 (승격 행은 영향 없음)', async () => {
    await discover();
    const h = createIngestHarness({ db });
    h.clock.set(LATER);
    h.onList(
      paged([
        [
          item(),
          listItem(1, {
            rcept_no: '20260302000009',
            report_nm: '주요사항보고서(회사합병결정)',
            rcept_dt: '20260302',
          }),
        ],
      ]),
    );
    const result = await poll(h);
    expect(result.alerts).toBe(1);
    const alerts = await db.select().from(alert);
    expect(alerts.map((a) => a.rceptNo)).toEqual(['20260302000009']);
    expect((await row()).origin).toBe('list');
  });
});

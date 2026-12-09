// AC6: 폴링은 감시 중인 corp_code 마다 list.json 을 bgn_de = 오늘(KST) − lookback, end_de = 오늘(KST),
// page_count=100 으로 total_page 까지 모두 가져온다. G14: total_count 가 도중에 바뀌면 1페이지를 한 번만 다시 읽는다.
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { runPoll } from '@/core/ingestion/poll';
import { filing, pollCompanyRun, pollRun } from '@/db/schema/filings';
import { apiCallLedger } from '@/db/schema/ops';
import { listJson } from '../../support/dart-client';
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

beforeEach(async () => {
  await truncateAll(db);
  await seedCorps(db, 4);
});
afterAll(async () => close());

const run = (h: ReturnType<typeof createIngestHarness>, cfg = POLL) =>
  runPoll({ db, client: h.client, clock: h.clock, logger: h.captured.logger }, cfg, {
    kind: 'manual',
  });

describe('AC6: 회사별 호출 형태', () => {
  it('활성 구성원마다 corp_code, bgn_de(오늘−7일), end_de(오늘), page_count=100 으로 호출한다', async () => {
    await seedMember(db, { n: 1 });
    await seedMember(db, { n: 2 });
    const h = createIngestHarness({ db });
    const res = await run(h);
    expect(res).toMatchObject({ status: 'success', companies: 2, succeeded: 2, failed: 0 });
    const calls = h.listCalls();
    expect(calls.map((c) => c.corpCode)).toEqual([code(1), code(2)]);
    for (const c of calls) {
      expect(c).toMatchObject({ bgnDe: '20260224', endDe: '20260303', pageNo: 1, pageCount: 100 });
    }
  });

  it('WL16: 폴링 순서는 설정과 무관하게 등록 시각(effective_from), 같으면 id 순이다', async () => {
    await seedMember(db, { n: 3, from: '2026-01-03T00:00:00Z' });
    await seedMember(db, { n: 2, from: '2026-01-02T00:00:00Z', largeHoldingAlert: true });
    await seedMember(db, { n: 4, from: '2026-01-02T00:00:00Z' }); // 같은 시각: id(삽입 순) 순
    await seedMember(db, { n: 1, from: '2026-01-01T00:00:00Z' });
    const h = createIngestHarness({ db });
    await run(h);
    expect(h.listCalls().map((c) => c.corpCode)).toEqual([code(1), code(2), code(4), code(3)]);
  });

  it('조회 기간은 KST 날짜 기준이다 (UTC 날짜와 다른 시각)', async () => {
    await seedMember(db, { n: 1, largeHoldingAlert: true });
    // 2026-03-03T16:30Z = KST 2026-03-04 01:30
    const h = createIngestHarness({ db, start: '2026-03-03T16:30:00.000Z' });
    await run(h);
    expect(h.listCalls()[0]).toMatchObject({ bgnDe: '20260225', endDe: '20260304' });
  });

  it('lookbackDays 설정을 따른다', async () => {
    await seedMember(db, { n: 1, largeHoldingAlert: true });
    const h = createIngestHarness({ db });
    await run(h, { lookbackDays: 3, pageCount: 50 });
    expect(h.listCalls()[0]).toMatchObject({ bgnDe: '20260228', endDe: '20260303', pageCount: 50 });
  });

  it('폴링 대상은 활성 + 백필 완료 구성원뿐이다 (종료·백필 전·paused_cap 제외)', async () => {
    await seedMember(db, { n: 1, largeHoldingAlert: true });
    await seedMember(db, { n: 2, backfill: 'pending' });
    await seedMember(db, { n: 3, to: '2026-02-01T00:00:00Z' }); // 종료된 구성원
    await seedMember(db, { n: 4, backfill: 'paused_cap' });
    const h = createIngestHarness({ db });
    const res = await run(h);
    expect(res.companies).toBe(1);
    expect(h.listCalls().map((c) => c.corpCode)).toEqual([code(1)]);
  });

  it('구성원이 없으면 호출 0회, 실행 기록은 성공', async () => {
    const h = createIngestHarness({ db });
    const res = await run(h);
    expect(res).toMatchObject({ status: 'success', companies: 0 });
    expect(h.fetch.calls).toHaveLength(0);
  });
});

describe('AC6: 3페이지 응답 전체 수집', () => {
  it('total_page=3 이면 1,2,3 페이지를 순서대로 모두 가져와 전 항목을 저장한다', async () => {
    await seedMember(db, { n: 1, largeHoldingAlert: true });
    const h = createIngestHarness({ db });
    const mk = (i: number) => listItem(1, { rcept_no: `2026030200000${i}`, rcept_dt: '20260302' });
    h.onList(paged([[mk(1), mk(2)], [mk(3), mk(4)], [mk(5)]]));
    const res = await run(h);
    expect(res.itemsNew).toBe(5);
    expect(h.listCalls().map((c) => c.pageNo)).toEqual([1, 2, 3]);
    expect(await db.select().from(filing)).toHaveLength(5);
    const [cr] = await db.select().from(pollCompanyRun);
    expect(cr).toMatchObject({ pages: 3, itemsSeen: 5, itemsNew: 5, status: 'success' });
  });

  it('API 순서와 무관하게 저장한다 (같은 날 rcept_no 순서가 뒤섞여도 전부 저장)', async () => {
    await seedMember(db, { n: 1, largeHoldingAlert: true });
    const h = createIngestHarness({ db });
    h.onList(
      paged([
        [
          listItem(1, { rcept_no: '20260302000005' }),
          listItem(1, { rcept_no: '20260302000009' }),
          listItem(1, { rcept_no: '20260302000002' }),
        ],
      ]),
    );
    await run(h);
    const rows = await db.select().from(filing).orderBy(asc(filing.rceptNo));
    expect(rows.map((r) => r.rceptNo)).toEqual([
      '20260302000002',
      '20260302000005',
      '20260302000009',
    ]);
  });

  it('페이지 사이에 같은 rcept_no 가 겹쳐도 한 번만 저장한다', async () => {
    await seedMember(db, { n: 1, largeHoldingAlert: true });
    const h = createIngestHarness({ db });
    const a = listItem(1, { rcept_no: '20260302000001' });
    const b = listItem(1, { rcept_no: '20260302000002' });
    h.onList(paged([[a, b], [b]], 3));
    const res = await run(h);
    expect(res.itemsNew).toBe(2);
  });

  it('rcept_dt 는 API 값이 권위다 (rcept_no 날짜와 달라도 그대로 저장, 조회 창에도 rcept_dt 를 쓴다)', async () => {
    await seedMember(db, { n: 1, largeHoldingAlert: true });
    const h = createIngestHarness({ db });
    h.onList(paged([[listItem(1, { rcept_no: '20260301000440', rcept_dt: '20260303' })]]));
    await run(h);
    const [row] = await db.select().from(filing);
    expect(row!.rceptDt).toBe('2026-03-03');
  });

  it('형식이 잘못된 항목은 버리고 나머지는 저장한다 (회사 수집은 성공)', async () => {
    await seedMember(db, { n: 1, largeHoldingAlert: true });
    const h = createIngestHarness({ db });
    h.onList(
      paged([
        [
          listItem(1, { rcept_no: 'bad' }),
          listItem(1, { rcept_no: '20260302000003', rcept_dt: '20260230' }),
          listItem(1, { rcept_no: '20260302000004' }),
        ],
      ]),
    );
    const res = await run(h);
    expect(res).toMatchObject({ status: 'success', itemsNew: 1 });
    expect((await db.select().from(filing)).map((r) => r.rceptNo)).toEqual(['20260302000004']);
  });
});

describe('G14: total_count 변동 시 1페이지 재읽기', () => {
  it('페이징 도중 total_count 가 바뀌면 1페이지를 한 번만 다시 읽고 이어서 끝까지 읽는다', async () => {
    await seedMember(db, { n: 1, largeHoldingAlert: true });
    const h = createIngestHarness({ db });
    let call = 0;
    h.onList((q) => {
      call++;
      const item = (i: number) =>
        listItem(1, { rcept_no: `202603020000${String(i).padStart(2, '0')}` });
      if (call === 1) return listJson([item(1)], { total_page: 3, total_count: 201 });
      if (call === 2) return listJson([item(2)], { page_no: 2, total_page: 3, total_count: 202 });
      return listJson([item(10 + q.pageNo)], {
        page_no: q.pageNo,
        total_page: 3,
        total_count: 202,
      });
    });
    await run(h);
    expect(h.listCalls().map((c) => c.pageNo)).toEqual([1, 2, 1, 3]);
    const stored = (await db.select().from(filing)).map((r) => r.rceptNo).sort();
    expect(stored).toEqual([
      '20260302000001',
      '20260302000002',
      '20260302000011',
      '20260302000013',
    ]);
  });

  it('total_count 가 계속 바뀌어도 재읽기는 1회뿐이다 (무한 루프 없음)', async () => {
    await seedMember(db, { n: 1, largeHoldingAlert: true });
    const h = createIngestHarness({ db });
    let total = 300;
    h.onList((q) => {
      total += 1;
      return listJson(
        [listItem(1, { rcept_no: `2026030200${String(q.pageNo).padStart(4, '0')}${total % 10}` })],
        {
          page_no: q.pageNo,
          total_page: 3,
          total_count: total,
        },
      );
    });
    await run(h);
    const pages = h.listCalls().map((c) => c.pageNo);
    expect(pages.filter((p) => p === 1)).toHaveLength(2);
    expect(pages.length).toBeLessThanOrEqual(5);
  });
});

describe('페이징 도중 실패', () => {
  it('2페이지가 계속 5xx 면 1페이지 항목은 저장하고 그 회사만 실패로 기록한다', async () => {
    await seedMember(db, { n: 1, largeHoldingAlert: true });
    await seedMember(db, { n: 2 });
    const h = createIngestHarness({ db });
    h.onList((q) => {
      if (q.corpCode === code(1) && q.pageNo === 2) return new Response('err', { status: 500 });
      return listJson(
        [listItem(Number(q.corpCode), { rcept_no: `2026030200000${Number(q.corpCode)}` })],
        {
          page_no: q.pageNo,
          total_page: 2,
          total_count: 2,
        },
      );
    });
    const res = await run(h);
    expect(res).toMatchObject({ status: 'partial', succeeded: 1, failed: 1 });
    expect((await db.select().from(filing)).map((r) => r.rceptNo).sort()).toEqual([
      '20260302000001',
      '20260302000002',
    ]);
    const runs = await db.select().from(pollRun);
    expect(runs[0]!.status).toBe('partial');
  });
});

describe('원장 용도', () => {
  it('정기 폴링 호출은 purpose=poll, corp_code 가 기록된다', async () => {
    await seedMember(db, { n: 1, largeHoldingAlert: true });
    const h = createIngestHarness({ db });
    await run(h);
    const rows = await db
      .select()
      .from(apiCallLedger)
      .where(eq(apiCallLedger.endpoint, 'list.json'));
    expect(rows.map((r) => [r.purpose, r.corpCode])).toEqual([['poll', code(1)]]);
  });
});

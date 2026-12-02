// AC7: 같은 list.json 응답을 N 번 재생해도 rcept_no 당 공시 1행, 알림 최대 1건 (DB 유니크 제약).
// AC10(기타 알림 없음), AC11(5% 대량보유: 우리 회사만 알림), ADR-019(빈 stock_code → NULL), corp_cls 갱신.
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { persistFiling, toFilingRecord } from '@/core/ingestion/persist';
import type { DartListItem } from '@/core/opendart/types';
import { runPoll } from '@/core/ingestion/poll';
import { alert } from '@/db/schema/alerts';
import { filing, pollRun } from '@/db/schema/filings';
import { corp } from '@/db/schema/master';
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
  await seedCorps(db, 3);
  await seedMember(db, { n: 1, role: 'our' });
  await seedMember(db, { n: 2, role: 'peer' });
});
afterAll(async () => close());

const poll = (h: ReturnType<typeof createIngestHarness>) =>
  runPoll({ db, client: h.client, clock: h.clock, logger: h.captured.logger }, POLL, {
    kind: 'manual',
  });

const MERGER = '주요사항보고서(회사합병결정)';
const LARGE = '주식등의대량보유상황보고서(일반)';

describe('AC7: 재생해도 중복 없음', () => {
  it('같은 응답을 5회 재생: 공시 1행/알림 1건, 이후 재생은 새 항목 0', async () => {
    const h = createIngestHarness({ db });
    h.onList((q) =>
      paged([
        [
          listItem(Number(q.corpCode), {
            rcept_no: `2026030200000${Number(q.corpCode)}`,
            report_nm: MERGER,
          }),
        ],
      ])(q),
    );
    const results = [];
    for (let i = 0; i < 5; i++) results.push(await poll(h));
    expect(results.map((r) => r.itemsNew)).toEqual([2, 0, 0, 0, 0]);
    expect(results.map((r) => r.alerts)).toEqual([2, 0, 0, 0, 0]);
    expect(await db.select().from(filing)).toHaveLength(2);
    expect(await db.select().from(alert)).toHaveLength(2);
  });

  it('DB 제약: 같은 rcept_no 의 두 번째 알림 INSERT 는 거부된다', async () => {
    const h = createIngestHarness({ db });
    h.onList(paged([[listItem(1, { report_nm: MERGER })]]));
    await poll(h);
    await expect(
      db.insert(alert).values({
        rceptNo: '20260302000001',
        corpCode: code(1),
        roleAtDetection: 'our',
        category: 'merger',
        createdAt: new Date(),
      }),
    ).rejects.toThrow();
    expect(await db.select().from(alert)).toHaveLength(1);
  });

  it('동시 저장: 같은 공시를 10개 연결에서 동시에 저장해도 공시 1행, 알림 1건, 신규 판정 1회', async () => {
    const record = toFilingRecord(listItem(1, { report_nm: MERGER }) as unknown as DartListItem)!;
    const ctx = { now: new Date('2026-03-03T01:00:00Z'), pollRunId: null, isBackfill: false };
    const results = await Promise.all(
      Array.from({ length: 10 }, () => persistFiling(db, record, ctx)),
    );
    expect(results.filter((r) => r.inserted)).toHaveLength(1);
    expect(results.filter((r) => r.alertId !== null)).toHaveLength(1);
    expect(await db.select().from(filing)).toHaveLength(1);
    expect(await db.select().from(alert)).toHaveLength(1);
  });

  it('이미 저장된 공시는 변경되지 않는다 (first_seen_at, is_backfill, report_nm 유지)', async () => {
    const h = createIngestHarness({ db });
    h.onList(paged([[listItem(1, { report_nm: MERGER })]]));
    await poll(h);
    const [before] = await db.select().from(filing);
    h.clock.advance(3600_000);
    h.onList(paged([[listItem(1, { report_nm: '다른 이름으로 바뀜', flr_nm: '바뀐 제출인' })]]));
    await poll(h);
    const [after] = await db.select().from(filing);
    expect(after).toEqual(before);
  });
});

describe('AC10: 기타/비알림 카테고리는 알림이 없다', () => {
  it('기타·정기보고서·IR·임원소유 공시는 공시만 저장되고 알림 0', async () => {
    const h = createIngestHarness({ db });
    h.onList(
      paged([
        [
          listItem(1, { rcept_no: '20260302000001', report_nm: '알 수 없는 공시              ' }),
          listItem(1, { rcept_no: '20260302000002', report_nm: '사업보고서 (2025.12)' }),
          listItem(1, { rcept_no: '20260302000003', report_nm: '기업설명회(IR)개최' }),
          listItem(1, {
            rcept_no: '20260302000004',
            report_nm: '임원ㆍ주요주주특정증권등소유상황보고서',
          }),
          listItem(1, { rcept_no: '20260302000005', report_nm: '주요사항보고서(무상증자결정)' }),
        ],
      ]),
    );
    const res = await poll(h);
    expect(res).toMatchObject({ itemsNew: 5, alerts: 0 });
    expect(await db.select().from(alert)).toHaveLength(0);
    const rows = await db.select().from(filing);
    expect(rows.map((r) => r.category).sort()).toEqual([
      'insider_ownership',
      'investor_relations',
      'other',
      'other',
      'periodic_report',
    ]);
  });
});

describe('AC11: 5% 대량보유', () => {
  it('우리 회사 대량보유: 알림 생성, flr_nm(제출인) 저장', async () => {
    const h = createIngestHarness({ db });
    h.onList(
      paged([
        [listItem(1, { report_nm: LARGE, flr_nm: '국민연금공단', rcept_no: '20260302000010' })],
      ]),
    );
    await poll(h);
    const [a] = await db.select().from(alert);
    expect(a).toMatchObject({
      rceptNo: '20260302000010',
      corpCode: code(1),
      roleAtDetection: 'our',
      category: 'large_holding',
      readAt: null,
    });
    const [f] = await db.select().from(filing).where(eq(filing.rceptNo, '20260302000010'));
    expect(f!.flrNm).toBe('국민연금공단');
    expect(f!.category).toBe('large_holding');
  });

  it('경쟁사 대량보유: 공시만 저장, 알림 없음. 같은 경쟁사의 합병결정은 알림', async () => {
    const h = createIngestHarness({ db });
    h.onList(
      paged([
        [
          listItem(2, { report_nm: LARGE, flr_nm: '국민연금공단', rcept_no: '20260302000020' }),
          listItem(2, { report_nm: MERGER, rcept_no: '20260302000021' }),
        ],
      ]),
    );
    await poll(h);
    const alerts = await db.select().from(alert);
    expect(alerts.map((a) => [a.rceptNo, a.roleAtDetection, a.category])).toEqual([
      ['20260302000021', 'peer', 'merger'],
    ]);
    expect(
      (await db.select().from(filing).where(eq(filing.rceptNo, '20260302000020'))).length,
    ).toBe(1);
  });

  it('정정된 우리 회사 대량보유도 알림 (정정 접두는 카테고리를 바꾸지 않음)', async () => {
    const h = createIngestHarness({ db });
    h.onList(
      paged([[listItem(1, { report_nm: `[기재정정]${LARGE}`, rcept_no: '20260302000030' })]]),
    );
    await poll(h);
    expect((await db.select().from(alert)).map((a) => a.category)).toEqual(['large_holding']);
  });
});

describe('저장 필드와 알림 행', () => {
  it('분류 결과·원본·수집 정보가 저장되고 알림은 감지 시각과 역할을 기록한다', async () => {
    const h = createIngestHarness({ db });
    const padded = '[기재정정]주요사항보고서(유상증자결정)              (정정 안내)';
    h.onList(paged([[listItem(1, { report_nm: padded, rcept_no: '20260302000040' })]]));
    const res = await poll(h);
    const [f] = await db.select().from(filing);
    expect(f).toMatchObject({
      rceptNo: '20260302000040',
      corpCode: code(1),
      reportNm: padded,
      reportNmDetail: '(정정 안내)',
      baseReportNm: '주요사항보고서(유상증자결정)',
      prefixes: ['기재정정'],
      isAmendment: true,
      category: 'rights_offering',
      isBackfill: false,
      rceptDt: '2026-03-02',
      firstSeenPollRunId: res.pollRunId,
      firstSeenAt: h.clock.now(),
    });
    expect(f!.classifierVersion).toBeGreaterThanOrEqual(1);
    expect(f!.raw).toMatchObject({ report_nm: padded, rcept_no: '20260302000040' });
    const [a] = await db.select().from(alert);
    expect(a).toMatchObject({ roleAtDetection: 'our', createdAt: h.clock.now() });
  });

  it('빈 stock_code(공백 한 칸)는 filing.stock_code 에 NULL 로 저장된다', async () => {
    const h = createIngestHarness({ db });
    h.onList(
      paged([
        [
          listItem(1, { stock_code: ' ', rcept_no: '20260302000051' }),
          listItem(1, { stock_code: '', rcept_no: '20260302000052' }),
          listItem(1, { stock_code: '0001a0', rcept_no: '20260302000053' }),
        ],
      ]),
    );
    await poll(h);
    const rows = await db.select().from(filing).orderBy(filing.rceptNo);
    expect(rows.map((r) => r.stockCode)).toEqual([null, null, '0001A0']);
  });

  it('폴링 실행 기록: 회사별 상태와 신규 건수가 남는다', async () => {
    const h = createIngestHarness({ db });
    h.onList(paged([[listItem(1, { report_nm: MERGER })]]));
    const res = await poll(h);
    const [run] = await db.select().from(pollRun);
    expect(run).toMatchObject({ id: res.pollRunId, kind: 'manual', status: 'success' });
    expect(run!.finishedAt).not.toBeNull();
  });
});

describe('corp.corp_cls 갱신 (list.json 항목에서)', () => {
  it('폴링 항목의 corp_cls 로 회사 마스터를 채우고, 같은 데이터 재실행은 변경 없음', async () => {
    const h = createIngestHarness({ db });
    h.onList(paged([[listItem(1, { corp_cls: 'K', rcept_no: '20260302000061' })]]));
    await poll(h);
    const cls = async () =>
      (
        await db
          .select()
          .from(corp)
          .where(eq(corp.corpCode, code(1)))
      )[0]!.corpCls;
    expect(await cls()).toBe('K');
    h.captured.clear();
    await poll(h);
    expect(await cls()).toBe('K');
    expect(h.captured.records.some((r) => r.msg === 'ingest.corp_cls_updated')).toBe(false);
  });

  it('가장 최근 공시의 값으로 갱신된다 (옛 공시의 값은 최신 값을 덮지 않는다)', async () => {
    const h = createIngestHarness({ db });
    h.onList(
      paged([
        [
          listItem(1, { corp_cls: 'Y', rcept_no: '20260301000001', rcept_dt: '20260301' }),
          listItem(1, { corp_cls: 'K', rcept_no: '20260302000001', rcept_dt: '20260302' }),
        ],
      ]),
    );
    await poll(h);
    expect(
      (
        await db
          .select()
          .from(corp)
          .where(eq(corp.corpCode, code(1)))
      )[0]!.corpCls,
    ).toBe('K');
    // 이후 더 최근 공시가 다른 시장으로 나오면 갱신
    h.onList(
      paged([[listItem(1, { corp_cls: 'Y', rcept_no: '20260303000001', rcept_dt: '20260303' })]]),
    );
    await poll(h);
    expect(
      (
        await db
          .select()
          .from(corp)
          .where(eq(corp.corpCode, code(1)))
      )[0]!.corpCls,
    ).toBe('Y');
  });

  it('허용되지 않은 corp_cls 값은 무시하고 기존 값을 유지한다', async () => {
    await db
      .update(corp)
      .set({ corpCls: 'N' })
      .where(eq(corp.corpCode, code(1)));
    const h = createIngestHarness({ db });
    h.onList(paged([[listItem(1, { corp_cls: 'Z', rcept_no: '20260302000071' })]]));
    await poll(h);
    expect(
      (
        await db
          .select()
          .from(corp)
          .where(eq(corp.corpCode, code(1)))
      )[0]!.corpCls,
    ).toBe('N');
  });
});

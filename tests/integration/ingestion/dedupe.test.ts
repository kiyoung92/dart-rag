// AC7: 같은 list.json 응답을 N 번 재생해도 rcept_no 당 공시 1행, 알림 최대 1건 (DB 유니크 제약).
// AC10(기타 알림 없음), AC11(5% 대량보유: 관심 회사별 대량보유 알림 설정이 켜진 회사만 알림, WL9), ADR-019(빈 stock_code → NULL), corp_cls 갱신.
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { persistFiling, toFilingRecord } from '@/core/ingestion/persist';
import type { DartListItem } from '@/core/opendart/types';
import { runPoll } from '@/core/ingestion/poll';
import { removeCompany, setLargeHoldingAlert } from '@/core/workspace/service';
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
  await seedMember(db, { n: 1, largeHoldingAlert: true });
  await seedMember(db, { n: 2 });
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

describe('AC11: 5% 대량보유 (관심 회사별 설정)', () => {
  it('대량보유 알림이 켜진 관심 회사: 알림 생성, flr_nm(제출인) 저장', async () => {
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
      category: 'large_holding',
      readAt: null,
    });
    expect(a).not.toHaveProperty('roleAtDetection');
    const [f] = await db.select().from(filing).where(eq(filing.rceptNo, '20260302000010'));
    expect(f!.flrNm).toBe('국민연금공단');
    expect(f!.category).toBe('large_holding');
  });

  it('대량보유 알림이 꺼진 관심 회사: 공시만 저장, 알림 없음. 같은 회사의 합병결정은 알림', async () => {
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
    expect(alerts.map((a) => [a.rceptNo, a.category])).toEqual([['20260302000021', 'merger']]);
    expect(
      (await db.select().from(filing).where(eq(filing.rceptNo, '20260302000020'))).length,
    ).toBe(1);
  });

  it('정정된 대량보유도 설정이 켜져 있으면 알림 (정정 접두는 카테고리를 바꾸지 않음)', async () => {
    const h = createIngestHarness({ db });
    h.onList(
      paged([[listItem(1, { report_nm: `[기재정정]${LARGE}`, rcept_no: '20260302000030' })]]),
    );
    await poll(h);
    expect((await db.select().from(alert)).map((a) => a.category)).toEqual(['large_holding']);
  });

  it('WL9: 알림이 아닌 카테고리(대량보유 제외)는 설정과 무관하게 모든 관심 회사가 알림', async () => {
    const h = createIngestHarness({ db });
    h.onList((q) =>
      paged([
        [
          listItem(Number(q.corpCode), {
            rcept_no: `2026030200010${Number(q.corpCode)}`,
            report_nm: MERGER,
          }),
        ],
      ])(q),
    );
    await poll(h);
    const alerts = await db.select().from(alert);
    expect(alerts.map((a) => a.corpCode).sort()).toEqual([code(1), code(2)]); // 켜짐 1곳 + 꺼짐 1곳
  });

  it('WL9: 토글 변경은 이후 처리되는 공시에만 적용되고 이미 만든 알림은 건드리지 않는다', async () => {
    const h = createIngestHarness({ db });
    const ctx = () => ({ now: h.clock.now(), actor: 'admin' });
    const filings: Record<string, string> = {};
    h.onList((q) =>
      paged([
        Object.entries(filings).map(([no, nm]) => listItem(2, { rcept_no: no, report_nm: nm })),
      ])(q),
    );

    // 1) 회사 2 는 꺼짐: 대량보유 공시는 저장만
    filings['20260302000101'] = LARGE;
    await poll(h);
    expect(await db.select().from(alert)).toHaveLength(0);
    expect(await db.select().from(filing)).toHaveLength(1);

    // 2) 켬: 이미 저장된 공시는 재평가되지 않고, 새 공시만 알림
    h.clock.advance(60_000);
    await setLargeHoldingAlert(db, code(2), true, ctx());
    filings['20260302000102'] = LARGE;
    await poll(h);
    let alerts = await db.select().from(alert).orderBy(alert.rceptNo);
    expect(alerts.map((a) => a.rceptNo)).toEqual(['20260302000102']);
    const alertBefore = alerts[0]!;

    // 3) 끔: 이미 만들어진 알림은 그대로, 이후 공시는 알림 없음
    h.clock.advance(60_000);
    await setLargeHoldingAlert(db, code(2), false, ctx());
    filings['20260302000103'] = LARGE;
    await poll(h);
    alerts = await db.select().from(alert).orderBy(alert.rceptNo);
    expect(alerts).toEqual([alertBefore]);
    expect(await db.select().from(filing)).toHaveLength(3);
  });

  it('WL9: 켜진 회사를 제외하면(이전 관심 회사) 이후 대량보유 공시는 알림이 없다', async () => {
    const h = createIngestHarness({ db });
    await removeCompanyForTest(h);
    h.onList(paged([[listItem(1, { report_nm: LARGE, rcept_no: '20260302000201' })]]));
    await poll(h);
    expect(await db.select().from(alert)).toHaveLength(0);
  });

  it('WL9: 같은 대량보유 공시도 회사 설정에 따라 결과가 갈린다 (켜짐 1곳 / 꺼짐 1곳 동시 처리)', async () => {
    const h = createIngestHarness({ db });
    h.onList((q) =>
      paged([
        [
          listItem(Number(q.corpCode), {
            rcept_no: `2026030200030${Number(q.corpCode)}`,
            report_nm: LARGE,
          }),
        ],
      ])(q),
    );
    const res = await poll(h);
    expect(res).toMatchObject({ itemsNew: 2, alerts: 1 });
    expect((await db.select().from(alert)).map((a) => a.corpCode)).toEqual([code(1)]);
  });

  it('WL9: alert 테이블에는 역할 컬럼이 없다', async () => {
    const res = await db.execute(
      sql`SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'alert'`,
    );
    const cols = (res.rows as Array<{ column_name: string }>).map((r) => r.column_name);
    expect(cols).not.toContain('role_at_detection');
    expect(cols.sort()).toEqual([
      'category',
      'corp_code',
      'created_at',
      'id',
      'rcept_no',
      'read_at',
    ]);
  });
});

async function removeCompanyForTest(h: ReturnType<typeof createIngestHarness>) {
  h.clock.advance(60_000);
  await removeCompany(db, code(1), { now: h.clock.now(), actor: 'admin' });
}

describe('저장 필드와 알림 행', () => {
  it('분류 결과·원본·수집 정보가 저장되고 알림은 감지 시각을 기록한다 (역할 없음)', async () => {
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
    expect(a).toMatchObject({ createdAt: h.clock.now() });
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

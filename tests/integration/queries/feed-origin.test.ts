// P2-M1 M1-6: 피드 불변식 — 사업보고서 탐색만 넣은 숨은 행(origin='report_discovery')은 피드에 보이지 않는다
// - getFeed: 기본·former·카테고리·기간·회사 필터 모두에서 제외, total·페이지 수에도 포함되지 않음
// - getFeedCompanies.filingCount 에서 제외
// - 승격(폴링·백필이 같은 rcept_no 를 봄) 후에는 보인다. Phase 1 이 저장한 행은 그대로 보인다
// - 숨은 행도 rcept_no 로는 조회된다 (공시 상세·원문 보기, P2-M4 인용용)
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { classifyReportName } from '@/core/classify/classify';
import { persistFiling, toFilingRecord } from '@/core/ingestion/persist';
import type { DartListItem } from '@/core/opendart/types';
import { alert } from '@/db/schema/alerts';
import { filing } from '@/db/schema/filings';
import { parseFeedQuery } from '@/lib/feed-query';
import { getFeed, getFeedCompanies } from '@/server/queries/feed';
import { getFilingDetail } from '@/server/queries/filing';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { code, listItem, seedCorps, seedMember } from '../../support/ingestion';
import { installWebDeps, uninstallWebDeps } from '../../support/web';

const { db, close } = createTestDb();
const clock = createFakeClock('2026-03-03T01:00:00.000Z');
const q = (s = '') => parseFeedQuery(new URLSearchParams(s));

const HIDDEN = '20250310000001'; // 접수일 2025-03-10 (피드 기간보다 오래된 보고서)
const VISIBLE = '20260302000002';

beforeEach(async () => {
  clock.set('2026-03-03T01:00:00.000Z');
  await truncateAll(db);
  await installWebDeps({ db, clock });
  await seedCorps(db, 3);
  await seedMember(db, { n: 1 });
  await seedMember(db, { n: 2, to: '2026-02-20T00:00:00Z' }); // 이전 관심 회사
});
afterEach(() => uninstallWebDeps());
afterAll(async () => close());

const item = (n: number, rceptNo: string, reportNm: string, rceptDt: string) =>
  listItem(n, {
    rcept_no: rceptNo,
    report_nm: reportNm,
    rcept_dt: rceptDt.replaceAll('-', ''),
  }) as DartListItem;

async function save(
  n: number,
  rceptNo: string,
  reportNm: string,
  rceptDt: string,
  origin: 'list' | 'report_discovery',
) {
  await persistFiling(db, toFilingRecord(item(n, rceptNo, reportNm, rceptDt))!, {
    now: clock.now(),
    pollRunId: null,
    isBackfill: origin === 'report_discovery',
    origin,
  });
}

const feedNos = async (query = '') => (await getFeed(q(query))).items.map((i) => i.rceptNo);

describe('숨은 행은 피드에 나타나지 않는다', () => {
  beforeEach(async () => {
    await save(1, HIDDEN, '사업보고서 (2024.12)', '2025-03-10', 'report_discovery');
    await save(1, VISIBLE, '기업설명회(IR)개최', '2026-03-02', 'list');
  });

  it('기본 피드: 숨은 행 제외, total 에도 불포함', async () => {
    const feed = await getFeed(q());
    expect(feed.items.map((i) => i.rceptNo)).toEqual([VISIBLE]);
    expect(feed.total).toBe(1);
  });

  it('former 포함 피드, 카테고리(periodic_report), 기간, 회사 필터에서도 제외', async () => {
    expect(await feedNos('former=1')).toEqual([VISIBLE]);
    expect(await feedNos('category=periodic_report')).toEqual([]);
    expect((await getFeed(q('category=periodic_report'))).total).toBe(0);
    expect(await feedNos('from=2025-03-01&to=2025-03-31')).toEqual([]);
    expect(await feedNos(`company=${code(1)}`)).toEqual([VISIBLE]);
    expect(await feedNos('amend=1')).toEqual([]);
    expect(await feedNos('alertOnly=1')).toEqual([]);
  });

  it('정정([기재정정]) 숨은 행도 amend 필터에 나타나지 않는다', async () => {
    await save(
      1,
      '20250420000003',
      '[기재정정]사업보고서 (2024.12)',
      '2025-04-20',
      'report_discovery',
    );
    expect(await feedNos('amend=1')).toEqual([]);
    expect(await feedNos()).toEqual([VISIBLE]);
  });

  it('getFeedCompanies.filingCount 는 origin=list 행만 센다 (활성·이전 회사 모두)', async () => {
    await save(2, '20250311000004', '사업보고서 (2024.12)', '2025-03-11', 'report_discovery');
    await save(2, '20260101000005', '기업설명회(IR)개최', '2026-01-01', 'list');
    const companies = await getFeedCompanies(db, clock.now(), true);
    const byCode = new Map(companies.map((c) => [c.corpCode, c.filingCount]));
    expect(byCode.get(code(1))).toBe(1);
    expect(byCode.get(code(2))).toBe(1);
    const viaFeed = (await getFeed(q('former=1'))).companies;
    expect(viaFeed.find((c) => c.corpCode === code(1))!.filingCount).toBe(1);
  });

  it('숨은 행만 있는 회사의 filingCount 는 0 이다 (빈 피드 안내가 유지된다)', async () => {
    await truncateAll(db);
    await seedCorps(db, 2);
    await seedMember(db, { n: 1 });
    await save(1, HIDDEN, '사업보고서 (2024.12)', '2025-03-10', 'report_discovery');
    const feed = await getFeed(q());
    expect(feed.items).toEqual([]);
    expect(feed.total).toBe(0);
    expect(feed.companies.find((c) => c.corpCode === code(1))!.filingCount).toBe(0);
  });

  it('숨은 행에는 알림이 없다', async () => {
    expect(await db.select().from(alert)).toHaveLength(0);
  });
});

describe('승격 후에는 보인다', () => {
  it('폴링·백필이 같은 rcept_no 를 보면(origin=list) 피드와 filingCount 에 나타난다 (중복 없음)', async () => {
    await save(1, HIDDEN, '사업보고서 (2024.12)', '2025-03-10', 'report_discovery');
    expect(await feedNos()).toEqual([]);
    await save(1, HIDDEN, '사업보고서 (2024.12)', '2025-03-10', 'list'); // 승격
    const feed = await getFeed(q());
    expect(feed.items.map((i) => i.rceptNo)).toEqual([HIDDEN]);
    expect(feed.total).toBe(1);
    expect(feed.companies.find((c) => c.corpCode === code(1))!.filingCount).toBe(1);
    expect(feed.items[0]).toMatchObject({ category: 'periodic_report', hasAlert: false });
    expect(await feedNos('category=periodic_report')).toEqual([HIDDEN]);
  });

  it('Phase 1 이 이미 저장한 사업보고서는 탐색이 지나가도 계속 보인다', async () => {
    await save(1, HIDDEN, '사업보고서 (2024.12)', '2025-03-10', 'list');
    await save(1, HIDDEN, '사업보고서 (2024.12)', '2025-03-10', 'report_discovery');
    expect(await feedNos()).toEqual([HIDDEN]);
    expect((await db.select().from(filing).where(eq(filing.rceptNo, HIDDEN)))[0]!.origin).toBe(
      'list',
    );
  });
});

describe('숨은 행도 rcept_no 로는 조회된다 (P2-M4 인용)', () => {
  it('getFilingDetail: 숨은 사업보고서의 상세가 조회되고 hasAlert=false', async () => {
    await save(1, HIDDEN, '사업보고서 (2024.12)', '2025-03-10', 'report_discovery');
    const detail = await getFilingDetail(HIDDEN, { includeReadState: false });
    expect(detail).not.toBeNull();
    expect(detail!.filing).toMatchObject({
      rceptNo: HIDDEN,
      category: 'periodic_report',
      hasAlert: false,
    });
    expect(classifyReportName('사업보고서 (2024.12)').category).toBe('periodic_report');
  });
});

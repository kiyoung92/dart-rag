// P3-14: 방문자가 /compare 를 보거나 검색해도 작업(jobs)·API 원장·LLM 호출 기록·감사·상한 버킷 등 어떤 행도 생기지 않고
// 외부 호출(fetch)도 없다. 행 수를 세는 대상은 public 스키마의 모든 테이블이다 (세어 보는 작업이 실제로 센다는 대조 포함).
import { jobs } from '@/db/schema/ops';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as publicSearch } from '@/app/api/compare/companies/search/route';
import { buildCompareTable } from '@/lib/compare-metrics';
import { parseCompareQuery } from '@/lib/compare-query';
import { getCompare } from '@/server/queries/compare';
import { createFakeClock } from '../../support/clock';
import {
  seedCompany,
  seedFin,
  seedFinPeriod,
  seedWatch,
  tableCounts,
} from '../../support/compare-seed';
import { createTestDb, truncateAll } from '../../support/db';
import { installWebDeps, makeRequest, uninstallWebDeps } from '../../support/web';

const { db, close } = createTestDb();
const clock = createFakeClock('2026-12-15T03:00:00.000Z');

beforeEach(async () => {
  await truncateAll(db);
  await installWebDeps({ db, clock });
});
afterEach(() => {
  uninstallWebDeps();
  vi.restoreAllMocks();
});
afterAll(async () => close());

/** 화면이 하는 일: 쿼리 파싱 → 읽기 → 표 만들기 */
async function renderLike(qs: string) {
  const { query, problems } = parseCompareQuery(new URLSearchParams(qs));
  const data = await getCompare(query);
  return buildCompareTable(data, query, problems);
}

describe('P3-14: 읽기만 한다', () => {
  it('대조: 행 수 세기가 실제로 변화를 감지한다 (작업 1건 추가 → jobs 증가)', async () => {
    const before = await tableCounts(db);
    await db.insert(jobs).values({ queue: 'poll.run', payload: {}, dedupeKey: 'control' });
    const after = await tableCounts(db);
    expect(after.jobs).toBe(before.jobs! + 1);
    expect(after).not.toEqual(before);
  });

  it('모든 시나리오의 getCompare·표 만들기·공개 검색 후에도 모든 테이블의 행 수가 같다 (fetch 호출 0)', async () => {
    const a = await seedCompany(db, 1, { corpName: '가나다' });
    const b = await seedCompany(db, 2, { corpName: '라마바' });
    const nodata = await seedCompany(db, 3, { corpName: '자료없음' });
    for (const y of [2023, 2024, 2025]) {
      await seedFinPeriod(db, y);
      await seedFin(db, { corp: a, year: y, values: { revenue: 100n, net_income: 10n } });
      await seedFin(db, { corp: b, year: y, fs: 'OFS', values: { revenue: 50n, net_income: 5n } });
    }
    await seedWatch(db, a);
    // 대기 중인 작업 1건 (세는 대상이 비어 있지 않음을 보장)
    await db.insert(jobs).values({ queue: 'poll.run', payload: {}, dedupeKey: 'pending-1' });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('외부 호출 금지: fetch 가 호출되었다');
    });
    const before = await tableCounts(db);
    expect(before.jobs).toBe(1);

    const scenarios = [
      `a=${a}&b=${b}`, // 유효한 두 회사
      `a=${a}&b=${b}&basis=cfs`, // 엄격한 연결
      `a=${a}&b=${b}&basis=ofs&unit=won`,
      `a=${a}`, // 한 회사
      `a=${a}&b=99999999`, // 모르는 회사
      `a=${nodata}&b=${a}`, // 데이터 없는 회사
      `a=abc&b=${a}&unit=zz`, // 형식 오류
      `a=${a}&b=${a}`, // 같은 회사
      '', // 아무것도 선택 안 함
    ];
    for (const qs of scenarios) {
      const view = await renderLike(qs);
      expect(view.rows.length === 0 || view.rows.length === 21).toBe(true);
    }
    for (const qs of ['q=가나다', 'q=005930', 'q=없음', 'q=', 'limit=1']) {
      await (await publicSearch(makeRequest('GET', `/api/compare/companies/search?${qs}`))).text();
    }
    await (
      await publicSearch(
        makeRequest('GET', '/api/compare/companies/search?q=가나다', {
          secFetchSite: 'cross-site',
        }),
      )
    ).text();

    expect(fetchSpy).not.toHaveBeenCalled();
    const after = await tableCounts(db);
    expect(after).toEqual(before);
    expect(after.jobs).toBe(1);
    expect(after.api_call_ledger).toBe(0);
    expect(after.llm_call).toBe(0);
    expect(after.admin_audit_log).toBe(0);
    expect(after.rate_limit_bucket).toBe(0);
  });

  it('연도가 비어 있는 DB 에서도 읽기만 한다', async () => {
    const before = await tableCounts(db);
    await renderLike('');
    await renderLike('a=00000001&b=00000002');
    expect(await tableCounts(db)).toEqual(before);
  });
});

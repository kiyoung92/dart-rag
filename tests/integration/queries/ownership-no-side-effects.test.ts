// P4-M2 (P4-10): 방문자가 /ownership, /ownership/{corpCode} 를 보는 데 필요한 읽기(getOwnershipOverview / getOwnershipDetail → 뷰 모델)는
// 작업(jobs)·API 원장·LLM 호출 기록·감사·상한 버킷·지분 표 등 어떤 행도 만들지 않고 외부 호출(fetch)도 없다.
// 행 수를 세는 대상은 public 스키마의 모든 테이블이다 (세어 보는 작업이 실제로 센다는 대조 포함).
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enqueueJob } from '@/core/jobs/queues';
import { jobs } from '@/db/schema/ops';
import { buildOwnershipDetailView, buildOwnershipOverviewView } from '@/lib/ownership-view';
import { getOwnershipDetail, getOwnershipOverview } from '@/server/queries/ownership';
import { createFakeClock } from '../../support/clock';
import { seedCompany, tableCounts } from '../../support/compare-seed';
import { createTestDb, truncateAll } from '../../support/db';
import {
  seedChange,
  seedHolder,
  seedMajor,
  seedMember,
  seedMeta,
  seedPeriod,
  seedRefreshJob,
  seedShare,
  seedSourceState,
} from '../../support/ownership-seed';
import { installWebDeps, uninstallWebDeps } from '../../support/web';

const { db, close } = createTestDb();
const clock = createFakeClock('2026-12-17T03:00:00.000Z');

beforeEach(async () => {
  clock.set('2026-12-17T03:00:00.000Z');
  await truncateAll(db);
  await installWebDeps({ db, clock });
});
afterEach(() => {
  uninstallWebDeps();
  vi.restoreAllMocks();
});
afterAll(async () => close());

/** 화면(page.tsx)이 하는 일: 읽기 → 뷰 모델 (방문자와 관리자 둘 다) */
async function renderOverviewLike(admin: boolean) {
  return buildOwnershipOverviewView(await getOwnershipOverview(), { isAdmin: admin });
}
async function renderDetailLike(code: string, admin: boolean) {
  return buildOwnershipDetailView(await getOwnershipDetail(code), { isAdmin: admin });
}

describe('P4-10: 읽기만 한다', () => {
  it('대조: 행 수 세기가 실제로 변화를 감지한다 (작업 1건 추가 → jobs 증가)', async () => {
    const before = await tableCounts(db);
    await db.insert(jobs).values({ queue: 'poll.run', payload: {}, dedupeKey: 'control' });
    const after = await tableCounts(db);
    expect(after.jobs).toBe(before.jobs! + 1);
    expect(after).not.toEqual(before);
    // 지분 표 7개와 작업·원장·LLM·감사·상한 버킷이 모두 세는 대상에 들어 있다
    expect(Object.keys(after)).toEqual(
      expect.arrayContaining([
        'own_source_state',
        'own_major_holding',
        'own_filing_meta',
        'own_period_report',
        'own_holder',
        'own_holder_change',
        'own_share_total',
        'jobs',
        'api_call_ledger',
        'llm_call',
        'admin_audit_log',
        'rate_limit_bucket',
      ]),
    );
  });

  it('모든 시나리오(없음·대기 중·no_data·실패·정상·이전 관심 회사·정정 대체·잘못된 코드·없는 회사)의 읽기 후에도 모든 테이블의 행 수가 같고 fetch 호출은 0이다', async () => {
    const empty = await seedCompany(db, 1, { corpName: '자료없음' });
    const pending = await seedCompany(db, 2, { corpName: '갱신중' });
    const noData = await seedCompany(db, 3, { corpName: '없음' });
    const failed = await seedCompany(db, 4, { corpName: '실패' });
    const ok = await seedCompany(db, 5, { corpName: '정상' });
    const former = await seedCompany(db, 6, { corpName: '이전' });
    const unwatched = await seedCompany(db, 7, { corpName: '비관심' });
    for (const [i, c] of [empty, pending, noData, failed, ok].entries()) {
      await seedMember(db, c, { from: `2026-01-0${i + 1}T00:00:00.000Z` });
    }
    await seedMember(db, former, {
      from: '2026-01-01T00:00:00.000Z',
      to: '2026-06-01T00:00:00.000Z',
    });

    // 갱신 대기 중 (자료 없음 + 대기 작업)
    await seedRefreshJob(db, pending, 'queued');
    // no_data
    await seedSourceState(db, noData, 'majorstock', 'no_data');
    await seedPeriod(db, { corp: noData, source: 'hyslr', year: 2025, status: 'no_data' });
    // 실패 (관리자 전용 값이 들어 있어도 읽기가 쓰지 않는다)
    await seedSourceState(db, failed, 'majorstock', 'failed', {
      errorClass: 'own_x',
      dartStatus: '020',
    });
    await seedPeriod(db, {
      corp: failed,
      source: 'stock_tot',
      year: 2025,
      status: 'failed',
      errorClass: 'own_y',
    });
    // 정상 + 정정 대체 + D001 + 모든 구획
    await seedSourceState(db, ok, 'majorstock', 'ok');
    await seedSourceState(db, ok, 'd001_list', 'ok');
    for (const src of ['hyslr', 'hyslr_chg', 'stock_tot'] as const) {
      await seedPeriod(db, { corp: ok, source: src, year: 2025 });
    }
    await seedHolder(db, { corp: ok, year: 2025, seq: 0 });
    await seedHolder(db, { corp: ok, year: 2025, seq: 1, isTotal: true });
    await seedChange(db, { corp: ok, year: 2025, seq: 0 });
    await seedShare(db, { corp: ok, year: 2025, seq: 0 });
    await seedMajor(db, { corp: ok, rceptNo: '20261101000001', rceptDt: '2026-11-01' });
    await seedMajor(db, {
      corp: ok,
      rceptNo: '20261001000001',
      rceptDt: '2026-10-01',
      supersededAt: '2026-10-05T00:00:00.000Z',
    });
    await seedMeta(db, { corp: ok, rceptNo: '20190305000001', rceptDt: '2019-03-05' });
    // 이전 관심 회사 (자료 있음)
    await seedSourceState(db, former, 'majorstock', 'ok');
    // 세는 대상이 비어 있지 않음을 보장하는 대기 작업 1건 더 (다른 큐)
    await enqueueJob(db, 'poll.run', { kind: 'manual' }, { now: clock.now() });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('외부 호출 금지: fetch 가 호출되었다');
    });
    const before = await tableCounts(db);
    expect(before.jobs).toBe(2);
    expect(before.own_major_holding).toBe(2);
    expect(before.own_filing_meta).toBe(1);
    expect(before.own_holder).toBe(2);

    for (const admin of [false, true]) {
      await renderOverviewLike(admin);
      for (const code of [
        empty,
        pending,
        noData,
        failed,
        ok,
        former,
        unwatched, // 관심 회사가 아니고 자료도 없음
        '99999999', // 없는 회사
        'abc', // 형식 오류
        '1234567',
        '',
      ]) {
        await renderDetailLike(code, admin);
      }
    }

    expect(fetchSpy).not.toHaveBeenCalled();
    const after = await tableCounts(db);
    expect(after).toEqual(before);
    expect(after.jobs).toBe(2); // 방문자·관리자 읽기는 갱신 작업을 만들지 않는다
    expect(after.api_call_ledger).toBe(0);
    expect(after.llm_call).toBe(0);
    expect(after.admin_audit_log).toBe(0);
    expect(after.rate_limit_bucket).toBe(0);
  });

  it('데이터가 전혀 없는 DB 와 관심 회사가 있어도 자료 없음인 DB 에서도 읽기만 한다 (대기 작업을 만들지 않는다: 보기만 해서 조회가 시작되지 않는다)', async () => {
    const a = await seedCompany(db, 1);
    await seedMember(db, a); // 관심 회사여도 화면이 작업을 등록하지 않는다 (등록은 워커 스윕·관리자 요청의 일)
    const before = await tableCounts(db);
    await renderOverviewLike(false);
    await renderOverviewLike(true);
    await renderDetailLike(a, false);
    await renderDetailLike(a, true);
    expect(await tableCounts(db)).toEqual(before);
    expect((await tableCounts(db)).jobs).toBe(0);
    expect((await tableCounts(db)).api_call_ledger).toBe(0);
  });

  it('같은 읽기를 여러 번 반복해도 같은 결과이고 아무것도 늘지 않는다 (멱등)', async () => {
    const a = await seedCompany(db, 1);
    await seedMember(db, a);
    await seedSourceState(db, a, 'majorstock', 'ok');
    await seedMajor(db, { corp: a, rceptNo: '20261101000001', rceptDt: '2026-11-01' });
    const before = await tableCounts(db);
    const first = JSON.stringify([await getOwnershipOverview(), await getOwnershipDetail(a)]);
    for (let i = 0; i < 5; i++) {
      expect(JSON.stringify([await getOwnershipOverview(), await getOwnershipDetail(a)])).toBe(
        first,
      );
    }
    expect(await tableCounts(db)).toEqual(before);
  });

  it('지분 표 행의 내용도 읽기 전후 그대로다 (updated_at·xmin 포함: 행을 다시 쓰지 않는다)', async () => {
    const a = await seedCompany(db, 1);
    await seedMember(db, a);
    await seedSourceState(db, a, 'majorstock', 'ok');
    await seedPeriod(db, { corp: a, source: 'hyslr', year: 2025 });
    await seedHolder(db, { corp: a, year: 2025, seq: 0, isTotal: true });
    await seedMajor(db, { corp: a, rceptNo: '20261101000001', rceptDt: '2026-11-01' });
    const dump = () =>
      db.execute(sql`
        SELECT (SELECT md5(string_agg(t::text || t.xmin::text, ',' ORDER BY t.corp_code, t.source)) FROM own_source_state t) AS s,
               (SELECT md5(string_agg(t::text || t.xmin::text, ',' ORDER BY t.corp_code, t.rcept_no)) FROM own_major_holding t) AS m,
               (SELECT md5(string_agg(t::text || t.xmin::text, ',' ORDER BY t.corp_code, t.source, t.bsns_year)) FROM own_period_report t) AS p,
               (SELECT md5(string_agg(t::text || t.xmin::text, ',' ORDER BY t.corp_code, t.bsns_year, t.seq)) FROM own_holder t) AS h`);
    const before = await dump();
    await getOwnershipOverview();
    await getOwnershipDetail(a);
    expect((await dump()).rows).toEqual(before.rows);
  });
});

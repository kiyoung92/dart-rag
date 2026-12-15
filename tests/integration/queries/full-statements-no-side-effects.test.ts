// P3-14 (전체 재무제표 화면): 방문자가 /compare/statements 를 보는 데 필요한 읽기(쿼리 파싱 → getFullStatements → 뷰 모델)는
// 작업(jobs)·API 원장·LLM 호출 기록·감사·상한 버킷·스냅숏·원본 등 어떤 행도 만들지 않고 외부 호출(fetch)도 없다.
// 행 수를 세는 대상은 public 스키마의 모든 테이블이다 (세어 보는 작업이 실제로 센다는 대조 포함).
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enqueueJob } from '@/core/jobs/queues';
import { jobs } from '@/db/schema/ops';
import { parseFullStatementQuery } from '@/lib/full-statement-query';
import { buildFullStatementView } from '@/lib/full-statement-view';
import { getFullStatements } from '@/server/queries/full-statements';
import { createFakeClock } from '../../support/clock';
import { seedCompany, seedFin, seedWatch, tableCounts } from '../../support/compare-seed';
import { createTestDb, truncateAll } from '../../support/db';
import { seedSnapshot } from '../../support/fin-full';
import { installWebDeps, uninstallWebDeps } from '../../support/web';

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

/** 화면(page.tsx)이 하는 일: 쿼리 파싱 → 읽기 → 뷰 모델 (방문자와 관리자 둘 다) */
async function renderLike(qs: string, admin = false) {
  const { query, problems } = parseFullStatementQuery(new URLSearchParams(qs));
  const data = await getFullStatements(query, { includeAdminDetails: admin });
  return buildFullStatementView(data, query, problems);
}

describe('P3-14: 읽기만 한다', () => {
  it('대조: 행 수 세기가 실제로 변화를 감지한다 (작업 1건 추가 → jobs 증가)', async () => {
    const before = await tableCounts(db);
    await db.insert(jobs).values({ queue: 'poll.run', payload: {}, dedupeKey: 'control' });
    const after = await tableCounts(db);
    expect(after.jobs).toBe(before.jobs! + 1);
    expect(after).not.toEqual(before);
    // 새 테이블도 세는 대상에 들어 있다
    expect(Object.keys(after)).toEqual(
      expect.arrayContaining(['fin_full_statement', 'fin_raw_statement']),
    );
  });

  it('모든 시나리오(없음·대기 중·실패·no_data·ok·정정·다른 기준·통화 다름·잘못된 입력)의 읽기 후에도 모든 테이블의 행 수가 같고 fetch 호출은 0이다', async () => {
    const a = await seedCompany(db, 1, { corpName: '가나다' });
    const b = await seedCompany(db, 2, { corpName: '라마바' });
    const c = await seedCompany(db, 3, { corpName: '자료없음' });
    await seedWatch(db, a);
    await seedFin(db, { corp: a, year: 2025, values: { revenue: 1n } });
    const rows = [
      { sj: 'BS' as const, id: 'ifrs-full_Assets', nm: '자산총계', amt: '123456789012' },
      { sj: 'BS' as const, id: '-표준계정코드 미사용-', nm: '기타', amt: null },
    ];
    await seedSnapshot(db, { corp: a, year: 2025, fs: 'CFS', rows });
    await seedSnapshot(db, { corp: a, year: 2025, fs: 'OFS', rows });
    await seedSnapshot(db, { corp: b, year: 2025, fs: 'OFS', rows, currency: 'USD' });
    await seedSnapshot(db, {
      corp: b,
      year: 2025,
      fs: 'CFS',
      status: 'failed',
      consecutiveFailures: 2,
      lastErrorClass: 'invalid_response',
    });
    await seedSnapshot(db, { corp: a, year: 2024, fs: 'CFS', status: 'no_data' });
    // 대기 중인 작업과 원본 1건 (세는 대상이 비어 있지 않음을 보장)
    await enqueueJob(db, 'fin.fetch_full', { corpCode: c, reason: 'manual' }, { now: clock.now() });
    await db.execute(
      sql`INSERT INTO fin_raw_statement VALUES (${a}, 2025, '11011', 'CFS', '20260301000011', '{"status":"000"}'::jsonb, 16, now(), now())`,
    );

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('외부 호출 금지: fetch 가 호출되었다');
    });
    const before = await tableCounts(db);
    expect(before.jobs).toBe(1);
    expect(before.fin_full_statement).toBe(5);
    expect(before.fin_raw_statement).toBe(1);

    const scenarios = [
      `a=${a}&b=${b}`, // 유효한 두 회사 (통화·기준 다름)
      `a=${a}&b=${b}&basis=cfs`, // 엄격한 연결 (b 는 other_basis_only/failed)
      `a=${a}&b=${b}&basis=ofs&unit=won&sj=pl`,
      `a=${a}&b=${b}&year=2024&sj=cf`, // no_data 연도
      `a=${a}`, // 한 회사
      `a=${a}&b=99999999`, // 모르는 회사
      `a=${c}&b=${a}`, // 대기 중 + 데이터 없음
      `a=abc&b=${a}&unit=zz&year=zzzz&sj=zz`, // 형식 오류
      `a=${a}&b=${a}`, // 같은 회사
      `a=${a}&b=${b}&year=1999`, // 창 밖 연도
      '', // 아무것도 선택 안 함
    ];
    for (const qs of scenarios) {
      await renderLike(qs, false);
      await renderLike(qs, true); // 관리자 읽기도 쓰지 않는다
    }

    expect(fetchSpy).not.toHaveBeenCalled();
    const after = await tableCounts(db);
    expect(after).toEqual(before);
    expect(after.jobs).toBe(1);
    expect(after.api_call_ledger).toBe(0);
    expect(after.llm_call).toBe(0);
    expect(after.admin_audit_log).toBe(0);
    expect(after.rate_limit_bucket).toBe(0);
    expect(after.fin_full_statement).toBe(5);
    expect(after.fin_raw_statement).toBe(1);
  });

  it('데이터가 전혀 없는 DB 에서도 읽기만 한다 (대기 작업을 만들지 않는다: 방문자가 보기만 해서 조회가 시작되지 않는다)', async () => {
    const a = await seedCompany(db, 1);
    await seedCompany(db, 2);
    await seedWatch(db, a); // 관심 회사여도 화면이 작업을 등록하지 않는다 (등록은 워커 스윕의 일)
    const before = await tableCounts(db);
    await renderLike('');
    await renderLike(`a=${a}&b=00000002`);
    await renderLike(`a=${a}&b=00000002`, true);
    expect(await tableCounts(db)).toEqual(before);
    expect((await tableCounts(db)).jobs).toBe(0);
  });
});

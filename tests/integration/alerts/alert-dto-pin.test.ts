// M6 이월(DB LOW 3): getAlerts 의 has_alert 를 상수 true 로 바꿔도 AlertDTO 가 한 글자도 달라지지 않는다.
// - 전체 DTO(키 집합·모든 필드)를 고정 시계·방문자/관리자·unreadOnly·이전 관심 회사·정정·요약 상태로 못 박는다
// - 계획 보증: 알림 목록 쿼리에는 alert 를 다시 훑는 EXISTS 서브플랜(별칭 a0)이 없다 (피드·상세의 EXISTS 는 그대로 있다)
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getAlerts } from '@/server/queries/alerts';
import { FEED_ITEM_COLUMNS, filingJoins } from '@/server/queries/feed';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { seedCorps, seedMember } from '../../support/ingestion';
import { seedAlert } from '../../support/slack';
import { seedSummary } from '../../support/summary-seed';
import { installWebDeps, uninstallWebDeps } from '../../support/web';

const { db, close } = createTestDb();
const clock = createFakeClock('2026-03-03T01:00:00.000Z');
const MIN = 60_000;
const admin = { includeReadState: true };
const visitor = { includeReadState: false };

beforeEach(async () => {
  clock.set('2026-03-03T01:00:00.000Z');
  await truncateAll(db);
  await installWebDeps({ db, clock });
  await seedCorps(db, 3);
  await seedMember(db, { n: 1 }); // 현재 관심 회사
  await seedMember(db, { n: 2, from: '2026-01-01T00:00:00Z', to: '2026-02-01T00:00:00Z' }); // 이전 관심 회사
  // 3번 회사는 구성원 이력이 없다 (#120 ADR-130: 관심 회사였던 적이 없으므로 isFormer=false, 이전 관심 회사 배지 없음)
});
afterEach(() => {
  uninstallWebDeps();
  vi.restoreAllMocks();
});
afterAll(async () => close());

const at = (minAgo: number) => new Date(clock.now().getTime() - minAgo * MIN);

/** 현재 회사(읽음·요약 ready), 이전 회사(정정, 안 읽음), 구성원 이력 없는 회사(요약 queued, 안 읽음) 알림 3건 */
async function seed() {
  const a = await seedAlert(db, clock, {
    rceptNo: '20260302000001',
    corpCode: '00000001',
    corpName: '회사1',
    createdAt: at(10),
    readAt: at(5),
    flrNm: '회사1',
  });
  await seedSummary(db, a.rceptNo, { status: 'ready' });
  const b = await seedAlert(db, clock, {
    rceptNo: '20260302000002',
    corpCode: '00000002',
    corpName: '회사2',
    reportNm: '[기재정정]주요사항보고서(유상증자결정)',
    originalRceptNo: '20260301000009',
    createdAt: at(20),
    flrNm: '회사2',
  });
  const c = await seedAlert(db, clock, {
    rceptNo: '20260302000003',
    corpCode: '00000003',
    corpName: '회사3',
    reportNm: '임원ㆍ주요주주특정증권등소유상황보고서',
    createdAt: at(30),
    flrNm: '홍길동',
  });
  await seedSummary(db, c.rceptNo, { status: 'queued' });
  return { a, b, c };
}

const DTO_KEYS = [
  'category',
  'categoryLabel',
  'corpCode',
  'corpName',
  'createdAt',
  'dartViewerUrl',
  'flrNm',
  'id',
  'isAmendment',
  'isFormer',
  'isSubsidiary',
  'originalRceptNo',
  // P4-M3 (P4-28): 의도된 키 추가. 지분 현황 화면이 있는 회사(현재 관심 회사 또는 지분 데이터가 있는 회사)만 링크가 있다
  'ownershipHref',
  'prefixes',
  'rceptDt',
  'rceptNo',
  'readAt',
  'reportNm',
  'reportNmDetail',
  'summaryStatus',
];

const VIEWER = 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=';

/** 시드 3건의 기대 DTO (읽음 상태는 관리자 기준) */
function expected(ids: { a: number; b: number; c: number }) {
  return {
    a: {
      id: ids.a,
      rceptNo: '20260302000001',
      corpCode: '00000001',
      corpName: '회사1',
      isFormer: false,
      category: 'rights_offering',
      categoryLabel: '유상증자',
      reportNm: '주요사항보고서(유상증자결정)',
      reportNmDetail: null,
      prefixes: [],
      isAmendment: false,
      isSubsidiary: false,
      originalRceptNo: null,
      rceptDt: '2026-03-02',
      flrNm: '회사1',
      createdAt: '2026-03-03T00:50:00.000Z',
      readAt: '2026-03-03T00:55:00.000Z',
      summaryStatus: 'ready',
      dartViewerUrl: `${VIEWER}20260302000001`,
      // 현재 관심 회사(지분 데이터 없음)는 화면이 있다 → 링크
      ownershipHref: '/ownership/00000001',
    },
    b: {
      id: ids.b,
      rceptNo: '20260302000002',
      corpCode: '00000002',
      corpName: '회사2',
      isFormer: true,
      category: 'rights_offering',
      categoryLabel: '유상증자',
      reportNm: '[기재정정]주요사항보고서(유상증자결정)',
      reportNmDetail: null,
      prefixes: ['기재정정'],
      isAmendment: true,
      isSubsidiary: false,
      originalRceptNo: '20260301000009',
      rceptDt: '2026-03-02',
      flrNm: '회사2',
      createdAt: '2026-03-03T00:40:00.000Z',
      readAt: null,
      summaryStatus: null,
      dartViewerUrl: `${VIEWER}20260302000002`,
      // 이전 관심 회사이고 지분 데이터가 없다 → 화면이 없다 (링크 없음)
      ownershipHref: null,
    },
    c: {
      id: ids.c,
      rceptNo: '20260302000003',
      corpCode: '00000003',
      corpName: '회사3',
      isFormer: false,
      category: 'insider_ownership',
      categoryLabel: '임원·주요주주 지분',
      reportNm: '임원·주요주주특정증권등소유상황보고서',
      reportNmDetail: null,
      prefixes: [],
      isAmendment: false,
      isSubsidiary: false,
      originalRceptNo: null,
      rceptDt: '2026-03-02',
      flrNm: '홍길동',
      createdAt: '2026-03-03T00:30:00.000Z',
      readAt: null,
      summaryStatus: 'queued',
      dartViewerUrl: `${VIEWER}20260302000003`,
      // 관심 회사였던 적이 없고 지분 데이터도 없다 → 링크 없음
      ownershipHref: null,
    },
  };
}

describe('getAlerts: AlertDTO 전체 고정 (has_alert 상수화 전후 동일)', () => {
  it('관리자: 키 집합과 모든 필드·페이지 메타가 고정되어 있다', async () => {
    const s = await seed();
    const e = expected({ a: s.a.alertId, b: s.b.alertId, c: s.c.alertId });
    const page = await getAlerts({ page: 1, unreadOnly: false }, admin);
    for (const item of page.items) expect(Object.keys(item).sort()).toEqual(DTO_KEYS);
    expect(page).toEqual({
      items: [e.a, e.b, e.c],
      page: 1,
      pageSize: 50,
      total: 3,
      unreadCount: 2,
      latestAlertId: s.c.alertId,
    });
  });

  it('방문자: 같은 항목이되 읽음 상태(readAt·unreadCount)만 비공개이고 unreadOnly 는 무시된다', async () => {
    const s = await seed();
    const e = expected({ a: s.a.alertId, b: s.b.alertId, c: s.c.alertId });
    const page = await getAlerts({ page: 1, unreadOnly: true }, visitor);
    for (const item of page.items) expect(Object.keys(item).sort()).toEqual(DTO_KEYS);
    expect(page).toEqual({
      items: [{ ...e.a, readAt: null }, e.b, e.c],
      page: 1,
      pageSize: 50,
      total: 3,
      unreadCount: null,
      latestAlertId: s.c.alertId,
    });
  });

  it('관리자 unreadOnly: 안 읽은 알림만, 전체 수·미읽음 수가 같다', async () => {
    const s = await seed();
    const e = expected({ a: s.a.alertId, b: s.b.alertId, c: s.c.alertId });
    const page = await getAlerts({ page: 1, unreadOnly: true }, admin);
    expect(page).toEqual({
      items: [e.b, e.c],
      page: 1,
      pageSize: 50,
      total: 2,
      unreadCount: 2,
      latestAlertId: s.c.alertId,
    });
  });

  it('알림이 없으면 빈 목록이다', async () => {
    const page = await getAlerts({ page: 1, unreadOnly: false }, admin);
    expect(page).toEqual({
      items: [],
      page: 1,
      pageSize: 50,
      total: 0,
      unreadCount: 0,
      latestAlertId: null,
    });
  });
});

interface PlanNode {
  'Node Type': string;
  Alias?: string;
  Plans?: PlanNode[];
}

function collect(node: PlanNode, out: PlanNode[] = []): PlanNode[] {
  out.push(node);
  for (const child of node.Plans ?? []) collect(child, out);
  return out;
}

async function planAliases(query: SQL): Promise<string[]> {
  const res = await db.execute(sql`EXPLAIN (VERBOSE, FORMAT JSON) ${query}`);
  const row = res.rows[0] as { 'QUERY PLAN': Array<{ Plan: PlanNode }> | string };
  const doc = (
    typeof row['QUERY PLAN'] === 'string' ? JSON.parse(row['QUERY PLAN']) : row['QUERY PLAN']
  ) as Array<{ Plan: PlanNode }>;
  return collect(doc[0]!.Plan).flatMap((n) => (n.Alias ? [n.Alias] : []));
}

describe('getAlerts: 계획 — alert 를 다시 훑는 EXISTS 서브플랜이 없다', () => {
  it('알림 목록 쿼리 계획에는 별칭 a0(EXISTS 서브플랜)이 없다', async () => {
    await seed();
    const spy = vi.spyOn(db, 'execute');
    await getAlerts({ page: 1, unreadOnly: false }, admin, db);
    const rowsQuery = spy.mock.calls[0]![0] as SQL;
    spy.mockRestore();
    const aliases = await planAliases(rowsQuery);
    expect(aliases).toContain('a'); // 비어 있는 검사로 통과하지 않게: 본 alert 스캔은 있다
    expect(aliases).not.toContain('a0');
  });

  it('음성 대조: 피드·상세가 쓰는 FEED_ITEM_COLUMNS 는 EXISTS 서브플랜(a0)을 가진다', async () => {
    await seed();
    const control = sql`
      SELECT ${FEED_ITEM_COLUMNS}
      FROM alert a
      JOIN filing f ON f.rcept_no = a.rcept_no
      ${filingJoins(clock.now())}
    `;
    expect(await planAliases(control)).toContain('a0');
  });
});

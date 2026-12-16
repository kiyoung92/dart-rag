// P4-M2 (P4-10/11/12/13/14/25, ADR-099, ADR-120/121/122): 지분 현황 읽기 모델 getOwnershipOverview / getOwnershipDetail
// 관심 목록 순서, 최근 ok 최대주주 현황 선택(더 새로운 no_data·실패보다 우선), 합계 행, 365일 경계(KST·가짜 시계),
// 대체된 행 제외, D001 메타데이터 규칙(대체된 원본이 되살아나지 않음), 출처 링크(저장 공시 vs DART), 이전 관심 회사,
// 대기 작업, 관리자 진단 비노출, 2^53 정확성, REPEATABLE READ 읽기 전용
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dartViewerUrl } from '@/lib/dart-viewer';
import {
  buildOwnershipDetailView,
  buildOwnershipOverviewView,
  OWNERSHIP_FORMER_LIMIT,
  OWNERSHIP_TIMELINE_LIMIT,
  type OwnershipDetailDTO,
} from '@/lib/ownership-view';
import {
  getOwnershipDetail,
  getOwnershipOverview,
  ownershipRecentCutoff,
} from '@/server/queries/ownership';
import { createFakeClock } from '../../support/clock';
import { seedCompany, seedStoredFiling, tableCounts } from '../../support/compare-seed';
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
import { installWebDeps, uninstallWebDeps, type WebTestContext } from '../../support/web';

const { db, close } = createTestDb();
// KST 2026-12-17 12:00 → 최근 365일 경계(rcept_dt > 값) = 2025-12-17
const clock = createFakeClock('2026-12-17T03:00:00.000Z');
let ctx: WebTestContext;

beforeEach(async () => {
  clock.set('2026-12-17T03:00:00.000Z');
  await truncateAll(db);
  ctx = await installWebDeps({ db, clock });
});
afterEach(() => {
  uninstallWebDeps();
  vi.restoreAllMocks();
});
afterAll(async () => close());

const viewerUrl = (rceptNo: string) =>
  dartViewerUrl(ctx.commonEnv.DART_VIEWER_URL_TEMPLATE, rceptNo);
type Found = Extract<OwnershipDetailDTO, { kind: 'found' }>;
async function detail(code: string): Promise<Found> {
  const d = await getOwnershipDetail(code);
  if (d.kind !== 'found') throw new Error(`found 가 아니다: ${d.kind}`);
  return d;
}

describe('목록: 관심 회사와 순서 (P4-11)', () => {
  it('아무 회사도 없으면 빈 목록이고 기준 날짜(KST)와 경계를 담는다', async () => {
    const d = await getOwnershipOverview();
    expect(d).toEqual({
      asOfDate: '2026-12-17',
      recentCutoff: '2025-12-17',
      active: [],
      former: [],
    });
  });

  it('관심 회사는 관심 목록 순서(effective_from, id)이고 이름순·코드순이 아니다', async () => {
    const c1 = await seedCompany(db, 1, { corpName: '가' });
    const c2 = await seedCompany(db, 2, { corpName: '나' });
    const c3 = await seedCompany(db, 3, { corpName: '다' });
    const c4 = await seedCompany(db, 4, { corpName: '라' });
    await seedMember(db, c3, { from: '2026-01-01T00:00:00.000Z' });
    await seedMember(db, c1, { from: '2026-03-01T00:00:00.000Z' });
    await seedMember(db, c4, { from: '2026-03-01T00:00:00.000Z' }); // 같은 시각 → id 순
    await seedMember(db, c2, { from: '2026-02-01T00:00:00.000Z' });
    const d = await getOwnershipOverview();
    expect(d.active.map((c) => c.corpCode)).toEqual([c3, c2, c1, c4]);
    expect(d.active.every((c) => c.isWatched)).toBe(true);
  });

  it('데이터 없는 관심 회사도 목록에 있고 hasAnyData=false, 값은 비어 있다', async () => {
    const c1 = await seedCompany(db, 1);
    await seedMember(db, c1);
    const [row] = (await getOwnershipOverview()).active;
    expect(row).toMatchObject({
      corpCode: c1,
      corpName: '회사1',
      stockCode: '100001',
      isWatched: true,
      pending: false,
      hasAnyData: false,
      majorstockStatus: null,
      latestHyslr: null,
      recentMajorCount: 0,
      latestMajorDt: null,
    });
  });

  it('출처 상태 행만 있어도(기간 머리 없음) hasAnyData 이고, 기간 머리만 있어도 hasAnyData 이다', async () => {
    const c1 = await seedCompany(db, 1);
    const c2 = await seedCompany(db, 2);
    await seedMember(db, c1, { from: '2026-01-01T00:00:00.000Z' });
    await seedMember(db, c2, { from: '2026-01-02T00:00:00.000Z' });
    await seedSourceState(db, c1, 'majorstock', 'no_data');
    await seedPeriod(db, { corp: c2, source: 'stock_tot', year: 2025, status: 'failed' });
    const d = await getOwnershipOverview();
    expect(d.active.map((x) => [x.corpCode, x.hasAnyData])).toEqual([
      [c1, true],
      [c2, true],
    ]);
  });
});

describe('목록: 최근 ok 최대주주 현황과 합계 행 (P4-11/15)', () => {
  it('가장 최근 ok 보고를 고른다 (더 새로운 no_data·failed 는 건너뛴다) 그리고 그 보고의 합계 행만 읽는다', async () => {
    const c = await seedCompany(db, 1);
    await seedMember(db, c);
    await seedPeriod(db, { corp: c, source: 'hyslr', year: 2025, status: 'no_data' });
    await seedPeriod(db, {
      corp: c,
      source: 'hyslr',
      year: 2024,
      status: 'ok',
      rceptNo: '20250315000001',
      stlmDt: '2024-12-31',
    });
    await seedPeriod(db, { corp: c, source: 'hyslr', year: 2023, status: 'ok' });
    // 2024 보고: 합계 행 2개(보통주·우선주)와 일반 행
    await seedHolder(db, { corp: c, year: 2024, seq: 0, nm: '홍길동' });
    await seedHolder(db, {
      corp: c,
      year: 2024,
      seq: 1,
      isTotal: true,
      stockKnd: '보통주',
      trmendRt: '20.25',
    });
    await seedHolder(db, {
      corp: c,
      year: 2024,
      seq: 2,
      isTotal: true,
      stockKnd: '우선주',
      trmendRt: '3.00',
    });
    // 다른 연도·다른 보고서(11012) 의 합계 행은 섞이지 않는다
    await seedHolder(db, { corp: c, year: 2023, seq: 0, isTotal: true, trmendRt: '99.99' });
    await seedHolder(db, {
      corp: c,
      year: 2024,
      seq: 5,
      isTotal: true,
      trmendRt: '88.88',
      reprt: '11012',
    });
    const [row] = (await getOwnershipOverview()).active;
    expect(row!.latestHyslr).toMatchObject({ bsnsYear: 2024, stlmDt: '2024-12-31' });
    expect(row!.latestHyslr!.totals).toEqual([
      { stockKnd: '보통주', bsisRate: '10.50', trmendRate: '20.25' },
      { stockKnd: '우선주', bsisRate: '10.50', trmendRate: '3.00' },
    ]);
    // 뷰: 보통주 합계 행이 하나 → 20.25%
    const v = buildOwnershipOverviewView(await getOwnershipOverview(), { isAdmin: false });
    expect(v.active[0]!.groupRate).toEqual({ kind: 'value', text: '20.25%' });
    expect(v.active[0]!.baseDate).toEqual({ kind: 'value', text: '2024.12.31' });
  });

  it('ok 보고가 없으면(no_data·실패뿐) latestHyslr 는 null 이다', async () => {
    const c = await seedCompany(db, 1);
    await seedMember(db, c);
    await seedPeriod(db, {
      corp: c,
      source: 'hyslr',
      year: 2025,
      status: 'failed',
      errorClass: 'own_x',
    });
    await seedPeriod(db, { corp: c, source: 'hyslr', year: 2024, status: 'no_data' });
    const [row] = (await getOwnershipOverview()).active;
    expect(row!.latestHyslr).toBeNull();
    expect(row!.hasAnyData).toBe(true);
  });

  it('합계 행이 없으면 totals 가 비고 뷰는 합계 행 없음 사유를 보인다 (행을 더하지 않는다)', async () => {
    const c = await seedCompany(db, 1);
    await seedMember(db, c);
    await seedPeriod(db, { corp: c, source: 'hyslr', year: 2025 });
    await seedHolder(db, { corp: c, year: 2025, seq: 0, trmendRt: '10.00' });
    await seedHolder(db, { corp: c, year: 2025, seq: 1, trmendRt: '5.00' });
    const dto = await getOwnershipOverview();
    expect(dto.active[0]!.latestHyslr!.totals).toEqual([]);
    const v = buildOwnershipOverviewView(dto, { isAdmin: false });
    expect(v.active[0]!.groupRate).toEqual({ kind: 'empty', text: '—', srLabel: '합계 행 없음' });
  });

  it('지분율 numeric 은 보고된 소수 자릿수 그대로 문자열이다 (5.250 → "5.250%")', async () => {
    const c = await seedCompany(db, 1);
    await seedMember(db, c);
    await seedPeriod(db, { corp: c, source: 'hyslr', year: 2025 });
    await seedHolder(db, { corp: c, year: 2025, seq: 0, isTotal: true, trmendRt: '5.250' });
    const v = buildOwnershipOverviewView(await getOwnershipOverview(), { isAdmin: false });
    expect(v.active[0]!.groupRate).toEqual({ kind: 'value', text: '5.250%' });
  });
});

describe('목록: 최근 365일 5% 보고 건수 (P4-11, 가짜 시계)', () => {
  async function recentFor(): Promise<{ n: number; latest: string | null }> {
    const [row] = (await getOwnershipOverview()).active;
    return { n: row!.recentMajorCount, latest: row!.latestMajorDt };
  }

  it('경계: 경계일(2025-12-17)은 제외, 다음 날(2025-12-18)과 오늘(2026-12-17)은 포함', async () => {
    const c = await seedCompany(db, 1);
    await seedMember(db, c);
    await seedMajor(db, { corp: c, rceptNo: '20251216000001', rceptDt: '2025-12-16' });
    await seedMajor(db, { corp: c, rceptNo: '20251217000001', rceptDt: '2025-12-17' });
    await seedMajor(db, { corp: c, rceptNo: '20251218000001', rceptDt: '2025-12-18' });
    await seedMajor(db, { corp: c, rceptNo: '20261217000001', rceptDt: '2026-12-17' });
    expect(ownershipRecentCutoff(clock.now())).toBe('2025-12-17');
    expect(await recentFor()).toEqual({ n: 2, latest: '2026-12-17' });
  });

  it('KST 날짜로 센다: UTC 로는 어제여도 KST 로 오늘이면 경계가 하루 앞으로 간다', async () => {
    const c = await seedCompany(db, 1);
    await seedMember(db, c);
    await seedMajor(db, { corp: c, rceptNo: '20251216000001', rceptDt: '2025-12-16' });
    await seedMajor(db, { corp: c, rceptNo: '20251217000001', rceptDt: '2025-12-17' });
    // 2026-12-16 14:59:59Z = KST 2026-12-16 23:59:59 → 경계 2025-12-16: 12-17 은 포함, 12-16 은 제외
    clock.set('2026-12-16T14:59:59.000Z');
    expect((await getOwnershipOverview()).recentCutoff).toBe('2025-12-16');
    expect((await recentFor()).n).toBe(1);
    // 2026-12-16 15:00:00Z = KST 2026-12-17 00:00:00 → 경계 2025-12-17: 12-17 도 제외
    clock.set('2026-12-16T15:00:00.000Z');
    expect((await getOwnershipOverview()).recentCutoff).toBe('2025-12-17');
    expect((await recentFor()).n).toBe(0);
  });

  it('정정으로 대체된 행은 건수와 최근 보고일에서 빠진다 (ADR-120)', async () => {
    const c = await seedCompany(db, 1);
    await seedMember(db, c);
    await seedMajor(db, { corp: c, rceptNo: '20261101000001', rceptDt: '2026-11-01' });
    await seedMajor(db, {
      corp: c,
      rceptNo: '20261201000001',
      rceptDt: '2026-12-01',
      supersededAt: '2026-12-02T00:00:00.000Z',
    });
    expect(await recentFor()).toEqual({ n: 1, latest: '2026-11-01' });
  });

  it('최근 건수가 0 이어도 최근 보고일은 오래된 보고의 날짜일 수 있다 (건수와 날짜는 별개)', async () => {
    const c = await seedCompany(db, 1);
    await seedMember(db, c);
    await seedSourceState(db, c, 'majorstock', 'ok');
    await seedMajor(db, { corp: c, rceptNo: '20240101000001', rceptDt: '2024-01-01' });
    expect(await recentFor()).toEqual({ n: 0, latest: '2024-01-01' });
    const v = buildOwnershipOverviewView(await getOwnershipOverview(), { isAdmin: false });
    expect(v.active[0]!.recentMajorCount).toEqual({ kind: 'value', text: '0건' });
  });

  it('회사별로 따로 센다 (다른 회사의 보고가 섞이지 않는다)', async () => {
    const c1 = await seedCompany(db, 1);
    const c2 = await seedCompany(db, 2);
    await seedMember(db, c1);
    await seedMember(db, c2);
    await seedMajor(db, { corp: c1, rceptNo: '20261101000001', rceptDt: '2026-11-01' });
    await seedMajor(db, { corp: c1, rceptNo: '20261102000001', rceptDt: '2026-11-02' });
    await seedMajor(db, { corp: c2, rceptNo: '20261103000001', rceptDt: '2026-11-03' });
    const d = await getOwnershipOverview();
    expect(d.active.map((x) => [x.corpCode, x.recentMajorCount, x.latestMajorDt])).toEqual([
      [c1, 2, '2026-11-02'],
      [c2, 1, '2026-11-03'],
    ]);
  });

  it('대량보유 출처 상태가 목록 DTO 에 들어간다 (ok / no_data / failed / 없음)', async () => {
    const codes = [] as string[];
    for (let i = 1; i <= 4; i++) {
      const c = await seedCompany(db, i);
      codes.push(c);
      await seedMember(db, c, { from: `2026-01-0${i}T00:00:00.000Z` });
    }
    await seedSourceState(db, codes[0]!, 'majorstock', 'ok');
    await seedSourceState(db, codes[1]!, 'majorstock', 'no_data');
    await seedSourceState(db, codes[2]!, 'majorstock', 'failed');
    const d = await getOwnershipOverview();
    expect(d.active.map((x) => x.majorstockStatus)).toEqual(['ok', 'no_data', 'failed', null]);
    const v = buildOwnershipOverviewView(d, { isAdmin: false });
    expect(
      v.active.map((r) => (r.recentMajorCount.kind === 'value' ? r.recentMajorCount.text : '—')),
    ).toEqual(['0건', '0건', '—', '—']);
  });
});

describe('목록: 이전 관심 회사 (P4-25)', () => {
  it('데이터가 있는 이전 관심 회사만 나열하고 데이터 없는 이전 회사는 뺀다. 관심 회사는 이전 목록에 없다', async () => {
    const act = await seedCompany(db, 1);
    const formerData = await seedCompany(db, 2);
    const formerNoData = await seedCompany(db, 3);
    const reAdded = await seedCompany(db, 4);
    await seedMember(db, act);
    await seedMember(db, formerData, {
      from: '2026-01-01T00:00:00.000Z',
      to: '2026-06-01T00:00:00.000Z',
    });
    await seedMember(db, formerNoData, {
      from: '2026-01-01T00:00:00.000Z',
      to: '2026-06-01T00:00:00.000Z',
    });
    // 해제됐다가 다시 추가된 회사는 관심 회사다
    await seedMember(db, reAdded, {
      from: '2026-01-01T00:00:00.000Z',
      to: '2026-02-01T00:00:00.000Z',
    });
    await seedMember(db, reAdded, { from: '2026-03-01T00:00:00.000Z' });
    for (const c of [act, formerData, reAdded]) await seedSourceState(db, c, 'majorstock', 'ok');
    const d = await getOwnershipOverview();
    expect(d.active.map((x) => x.corpCode)).toEqual([act, reAdded]);
    expect(d.former.map((x) => x.corpCode)).toEqual([formerData]);
    expect(d.former[0]).toMatchObject({ isWatched: false, hasAnyData: true });
    expect(d.active.every((x) => x.isWatched)).toBe(true);
    const v = buildOwnershipOverviewView(d, { isAdmin: true });
    expect(v.former[0]!.isFormer).toBe(true);
    expect(v.active.every((r) => !r.isFormer)).toBe(true);
  });

  it('기간 머리(no_data·실패 포함)만 있어도 데이터가 있는 것으로 센다', async () => {
    const c = await seedCompany(db, 1);
    await seedMember(db, c, { from: '2026-01-01T00:00:00.000Z', to: '2026-06-01T00:00:00.000Z' });
    await seedPeriod(db, { corp: c, source: 'stock_tot', year: 2025, status: 'no_data' });
    expect((await getOwnershipOverview()).former.map((x) => x.corpCode)).toEqual([c]);
  });

  it('해제 시각 내림차순이고(여러 이력은 가장 늦은 해제), 최대 OWNERSHIP_FORMER_LIMIT 곳이다', async () => {
    const a = await seedCompany(db, 1);
    const b = await seedCompany(db, 2);
    await seedMember(db, a, { from: '2026-01-01T00:00:00.000Z', to: '2026-03-01T00:00:00.000Z' });
    await seedMember(db, a, { from: '2026-03-02T00:00:00.000Z', to: '2026-09-01T00:00:00.000Z' });
    await seedMember(db, b, { from: '2026-01-01T00:00:00.000Z', to: '2026-06-01T00:00:00.000Z' });
    await seedSourceState(db, a, 'majorstock', 'ok');
    await seedSourceState(db, b, 'majorstock', 'ok');
    expect((await getOwnershipOverview()).former.map((x) => x.corpCode)).toEqual([a, b]);

    for (let i = 3; i <= OWNERSHIP_FORMER_LIMIT + 4; i++) {
      const c = await seedCompany(db, i);
      await seedMember(db, c, { from: '2026-01-01T00:00:00.000Z', to: '2026-02-01T00:00:00.000Z' });
      await seedSourceState(db, c, 'majorstock', 'ok');
    }
    const d = await getOwnershipOverview();
    expect(d.former).toHaveLength(OWNERSHIP_FORMER_LIMIT);
    expect(d.former.slice(0, 2).map((x) => x.corpCode)).toEqual([a, b]);
  });

  it('이전 관심 회사의 최대주주·5% 값도 회사별로 읽는다', async () => {
    const c = await seedCompany(db, 1);
    await seedMember(db, c, { from: '2026-01-01T00:00:00.000Z', to: '2026-06-01T00:00:00.000Z' });
    await seedSourceState(db, c, 'majorstock', 'ok');
    await seedPeriod(db, { corp: c, source: 'hyslr', year: 2025 });
    await seedHolder(db, { corp: c, year: 2025, seq: 0, isTotal: true, trmendRt: '7.00' });
    await seedMajor(db, { corp: c, rceptNo: '20261101000001', rceptDt: '2026-11-01' });
    const [row] = (await getOwnershipOverview()).former;
    expect(row!.latestHyslr!.totals).toHaveLength(1);
    expect(row!.recentMajorCount).toBe(1);
  });
});

describe('대기 중인 갱신 작업', () => {
  it('queued·running 만 pending 이고 끝난 작업과 다른 회사의 작업은 아니다', async () => {
    const codes = [] as string[];
    for (let i = 1; i <= 5; i++) {
      const c = await seedCompany(db, i);
      codes.push(c);
      await seedMember(db, c, { from: `2026-01-0${i}T00:00:00.000Z` });
    }
    await seedRefreshJob(db, codes[0]!, 'queued');
    await seedRefreshJob(db, codes[1]!, 'running');
    await seedRefreshJob(db, codes[2]!, 'succeeded');
    await seedRefreshJob(db, codes[3]!, 'failed');
    // 다섯 번째 회사에는 작업이 없다. 다른 큐의 작업은 세지 않는다
    await db.execute(
      sql`INSERT INTO jobs (queue, payload, dedupe_key) VALUES ('poll.run', '{}'::jsonb, ${`fin.fetch_full:${codes[4]}`})`,
    );
    const d = await getOwnershipOverview();
    expect(d.active.map((x) => x.pending)).toEqual([true, true, false, false, false]);
    const v = buildOwnershipOverviewView(d, { isAdmin: false });
    expect(v.anyPending).toBe(true);
    expect(v.active[0]!.statusLabel).toBe('갱신 중');
    // 상세도 같은 규칙
    expect((await detail(codes[0]!)).pending).toBe(true);
    expect((await detail(codes[2]!)).pending).toBe(false);
    expect((await detail(codes[4]!)).pending).toBe(false);
  });
});

describe('출처 링크 (P4-13)', () => {
  it('저장된 공시면 /filings/{접수번호}, 아니면 DART 뷰어 URL 이다 (목록·상세 모두)', async () => {
    const c = await seedCompany(db, 1);
    await seedMember(db, c);
    const stored = '20260315000001';
    await seedStoredFiling(db, stored, c);
    await seedPeriod(db, { corp: c, source: 'hyslr', year: 2025, rceptNo: stored });
    await seedPeriod(db, { corp: c, source: 'stock_tot', year: 2025, rceptNo: '20260315000009' });
    await seedHolder(db, { corp: c, year: 2025, seq: 0, isTotal: true });
    await seedMajor(db, { corp: c, rceptNo: '20260310000001', rceptDt: '2026-03-10' });
    const storedMajor = '20260311000001';
    await seedStoredFiling(db, storedMajor, c);
    await seedMajor(db, { corp: c, rceptNo: storedMajor, rceptDt: '2026-03-11' });
    await seedMeta(db, { corp: c, rceptNo: '20190305000001', rceptDt: '2019-03-05' });

    const o = (await getOwnershipOverview()).active[0]!;
    expect(o.latestHyslr!.link).toEqual({
      rceptNo: stored,
      href: `/filings/${stored}`,
      kind: 'filing',
    });

    const d = await detail(c);
    const byKey = (src: string) => d.periodReports.find((p) => p.source === src)!.link!;
    expect(byKey('hyslr')).toEqual({ rceptNo: stored, href: `/filings/${stored}`, kind: 'filing' });
    expect(byKey('stock_tot')).toEqual({
      rceptNo: '20260315000009',
      href: viewerUrl('20260315000009'),
      kind: 'dart',
    });
    expect(d.majors.map((m) => [m.rceptNo, m.link.kind, m.link.href])).toEqual([
      [storedMajor, 'filing', `/filings/${storedMajor}`],
      ['20260310000001', 'dart', viewerUrl('20260310000001')],
    ]);
    expect(d.metas[0]!.link).toEqual({
      rceptNo: '20190305000001',
      href: viewerUrl('20190305000001'),
      kind: 'dart',
    });
    // 뷰: DART 링크만 external
    const v = buildOwnershipDetailView(d, { isAdmin: false });
    if (v.kind !== 'ok') throw new Error('ok 가 아니다');
    expect(v.large.timeline.map((r) => [r.rceptNo, r.source!.external])).toEqual([
      [storedMajor, false],
      ['20260310000001', true],
      ['20190305000001', true],
    ]);
  });

  it('접수번호가 없는 실패 머리는 링크가 없다', async () => {
    const c = await seedCompany(db, 1);
    await seedMember(db, c);
    await seedPeriod(db, { corp: c, source: 'hyslr', year: 2025, status: 'failed' });
    expect((await detail(c)).periodReports[0]!.link).toBeNull();
  });
});

describe('상세: 입력 처리 (P4-14)', () => {
  it('8자리 숫자가 아니면 조회하지 않고 invalid 이다 (SQL 한 줄도 실행하지 않는다)', async () => {
    const spy = vi.spyOn(db, 'transaction');
    const exec = vi.spyOn(db, 'execute');
    for (const bad of [
      'abc',
      '1234567',
      '123456789',
      '0000001a',
      '',
      ' 00000001',
      '0000000１',
      "1'; DROP TABLE corp;--",
    ]) {
      expect(await getOwnershipDetail(bad), bad).toEqual({ kind: 'invalid' });
    }
    expect(spy).not.toHaveBeenCalled();
    expect(exec).not.toHaveBeenCalled();
  });

  it('형식은 맞지만 corp 에 없으면 unknown 이다', async () => {
    expect(await getOwnershipDetail('99999999')).toEqual({ kind: 'unknown', corpCode: '99999999' });
  });

  it('관심 회사가 아니고 지분 데이터도 없는 회사는 뷰가 not_watched_no_data 다', async () => {
    const c = await seedCompany(db, 1);
    const d = await detail(c);
    expect(d.corp).toMatchObject({ isWatched: false, wasWatched: false });
    expect(buildOwnershipDetailView(d, { isAdmin: true }).kind).toBe('not_watched_no_data');
  });

  it('관심 목록에 한 번도 없었지만 데이터가 남아 있으면 데이터를 보이고 이전 관심 회사 표지는 없다', async () => {
    const c = await seedCompany(db, 1);
    await seedSourceState(db, c, 'majorstock', 'ok');
    const v = buildOwnershipDetailView(await detail(c), { isAdmin: true });
    if (v.kind !== 'ok') throw new Error(v.kind);
    expect(v.header.isFormer).toBe(false);
    expect(v.header.showRefreshButton).toBe(false);
  });
});

describe('상세: 이전 관심 회사 (P4-25)', () => {
  it('이전 관심 회사는 데이터를 그대로 보이고 표지·안내가 있으며 관리자여도 갱신 버튼이 없다', async () => {
    const c = await seedCompany(db, 1);
    await seedMember(db, c, { from: '2026-01-01T00:00:00.000Z', to: '2026-06-01T00:00:00.000Z' });
    await seedSourceState(db, c, 'majorstock', 'ok');
    await seedMajor(db, { corp: c, rceptNo: '20260310000001', rceptDt: '2026-03-10' });
    const d = await detail(c);
    expect(d.corp).toMatchObject({ isWatched: false, wasWatched: true });
    for (const isAdmin of [false, true]) {
      const v = buildOwnershipDetailView(d, { isAdmin });
      if (v.kind !== 'ok') throw new Error(v.kind);
      expect(v.header.isFormer).toBe(true);
      expect(v.header.formerNote).toBe('이전 관심 회사라 더 이상 자동으로 갱신하지 않습니다.');
      expect(v.header.showRefreshButton).toBe(false);
      expect(v.large.timeline).toHaveLength(1);
    }
  });

  it('활성 관심 회사는 이전 관심 회사 표지가 없고 관리자에게만 갱신 버튼 플래그가 켜진다', async () => {
    const c = await seedCompany(db, 1);
    await seedMember(db, c);
    const d = await detail(c);
    const admin = buildOwnershipDetailView(d, { isAdmin: true });
    const visitor = buildOwnershipDetailView(d, { isAdmin: false });
    if (admin.kind !== 'ok' || visitor.kind !== 'ok') throw new Error('ok 가 아니다');
    expect(admin.header.isFormer).toBe(false);
    expect(admin.header.showRefreshButton).toBe(true);
    expect(visitor.header.showRefreshButton).toBe(false);
  });
});

describe('상세: 구획 데이터 (P4-12)', () => {
  it('ok 연도의 행만 읽는다 (no_data·실패 연도의 행은 읽지 않고, 다른 보고서 11012 행은 섞이지 않는다)', async () => {
    const c = await seedCompany(db, 1);
    await seedMember(db, c);
    await seedPeriod(db, { corp: c, source: 'hyslr', year: 2025 });
    await seedPeriod(db, { corp: c, source: 'hyslr', year: 2024, status: 'failed' });
    await seedPeriod(db, { corp: c, source: 'hyslr', year: 2023 });
    await seedHolder(db, { corp: c, year: 2025, seq: 0, nm: 'A' });
    await seedHolder(db, { corp: c, year: 2025, seq: 1, nm: 'B' });
    await seedHolder(db, { corp: c, year: 2024, seq: 0, nm: '실패연도잔여' }); // 있어도 보이지 않는다
    await seedHolder(db, { corp: c, year: 2023, seq: 0, nm: 'C' });
    await seedHolder(db, { corp: c, year: 2025, seq: 9, nm: '반기', reprt: '11012' });
    const d = await detail(c);
    expect(d.holders.map((h) => `${h.bsnsYear}-${h.seq}-${h.nm}`)).toEqual([
      '2025-0-A',
      '2025-1-B',
      '2023-0-C',
    ]);
    expect(d.periodReports.map((p) => `${p.source}/${p.bsnsYear}/${p.status}`)).toEqual([
      'hyslr/2025/ok',
      'hyslr/2024/failed',
      'hyslr/2023/ok',
    ]);
  });

  it('행은 보고된 순서(seq)를 지키고 숫자는 정확한 문자열이다 (2^53 초과, 음수, 0, null)', async () => {
    const c = await seedCompany(db, 1);
    await seedMember(db, c);
    await seedPeriod(db, { corp: c, source: 'hyslr', year: 2025 });
    await seedHolder(db, {
      corp: c,
      year: 2025,
      seq: 1,
      nm: '둘째',
      trmendCo: '9007199254740993',
      trmendRt: '0.000',
    });
    await seedHolder(db, {
      corp: c,
      year: 2025,
      seq: 0,
      nm: '첫째',
      bsisCo: null,
      bsisRt: null,
      trmendCo: '0',
    });
    const d = await detail(c);
    expect(d.holders.map((h) => h.nm)).toEqual(['첫째', '둘째']);
    expect(d.holders[1]).toMatchObject({ trmendCount: '9007199254740993', trmendRate: '0.000' });
    expect(d.holders[0]).toMatchObject({ bsisCount: null, bsisRate: null, trmendCount: '0' });
    const v = buildOwnershipDetailView(d, { isAdmin: false });
    if (v.kind !== 'ok') throw new Error(v.kind);
    expect(v.major.reports[0]!.rows[1]!.trmendCount).toEqual({
      kind: 'value',
      text: '9,007,199,254,740,993',
    });
    expect(v.major.reports[0]!.rows[0]!.bsisCount).toMatchObject({ kind: 'empty' });
    expect(v.major.reports[0]!.rows[0]!.trmendCount).toEqual({ kind: 'value', text: '0' });
  });

  it('변동 내역·주식 수는 연도 내림차순·seq 순이다', async () => {
    const c = await seedCompany(db, 1);
    await seedMember(db, c);
    await seedPeriod(db, { corp: c, source: 'hyslr_chg', year: 2024 });
    await seedPeriod(db, { corp: c, source: 'hyslr_chg', year: 2025 });
    await seedPeriod(db, { corp: c, source: 'stock_tot', year: 2025 });
    await seedChange(db, { corp: c, year: 2024, seq: 0, name: '이전' });
    await seedChange(db, { corp: c, year: 2025, seq: 1, name: '둘째' });
    await seedChange(db, { corp: c, year: 2025, seq: 0, name: '첫째', changeOn: null });
    await seedShare(db, { corp: c, year: 2025, seq: 1, se: '합계' });
    await seedShare(db, { corp: c, year: 2025, seq: 0, se: '보통주', istc: null });
    const d = await detail(c);
    expect(d.changes.map((x) => `${x.bsnsYear}-${x.seq}-${x.holderName}`)).toEqual([
      '2025-0-첫째',
      '2025-1-둘째',
      '2024-0-이전',
    ]);
    expect(d.changes[0]!.changeOn).toBeNull();
    expect(d.changes[1]).toMatchObject({ changeOn: '2025-06-01', count: '2000000', rate: '12.5' });
    expect(d.shareTotals.map((s) => s.se)).toEqual(['보통주', '합계']);
    expect(d.shareTotals[0]!.istcTotqy).toBeNull();
    expect(d.shareTotals[1]!.istcTotqy).toBe('9500000');
  });

  it('출처 상태와 마지막 갱신 시각은 ISO 문자열이고 뷰가 KST 로 보인다', async () => {
    const c = await seedCompany(db, 1);
    await seedMember(db, c);
    await seedSourceState(db, c, 'majorstock', 'ok', { fetchedAt: '2026-12-16T14:30:00.000Z' });
    const d = await detail(c);
    expect(d.sourceStates).toEqual([
      { source: 'majorstock', status: 'ok', fetchedAt: '2026-12-16T14:30:00.000Z' },
    ]);
    const v = buildOwnershipDetailView(d, { isAdmin: false });
    if (v.kind !== 'ok') throw new Error(v.kind);
    expect(v.header.lastUpdatedLabel).toBe('마지막 갱신 2026-12-16 23:30');
  });
});

describe('상세: 5% 대량보유 보고와 D001 메타데이터 (ADR-120, 타임라인)', () => {
  it('대체되지 않은 행만 보이고 최신순(rcept_dt, rcept_no 내림차순)이며 대체 건수·창 시작을 센다', async () => {
    const c = await seedCompany(db, 1);
    await seedMember(db, c);
    await seedMajor(db, { corp: c, rceptNo: '20260310000002', rceptDt: '2026-03-10' });
    await seedMajor(db, { corp: c, rceptNo: '20260310000009', rceptDt: '2026-03-10' });
    await seedMajor(db, { corp: c, rceptNo: '20260401000001', rceptDt: '2026-04-01' });
    await seedMajor(db, {
      corp: c,
      rceptNo: '20250101000001',
      rceptDt: '2025-01-01',
      supersededAt: '2025-02-01T00:00:00.000Z',
    });
    await seedMajor(db, {
      corp: c,
      rceptNo: '20260201000001',
      rceptDt: '2026-02-01',
      supersededAt: '2026-02-05T00:00:00.000Z',
    });
    const d = await detail(c);
    expect(d.majors.map((m) => m.rceptNo)).toEqual([
      '20260401000001',
      '20260310000009',
      '20260310000002',
    ]);
    expect(d.majorStats).toEqual({
      supersededCount: 2,
      windowStart: '2025-01-01', // 대체된 행도 창 시작 계산에 든다
      recentCount: 3,
    });
  });

  it('수치는 정확 문자열이다 (보유 주식 수 2^53 초과, 증감 음수·0, 지분율 -0.00 → 뷰 0.00%p)', async () => {
    const c = await seedCompany(db, 1);
    await seedMember(db, c);
    await seedMajor(db, {
      corp: c,
      rceptNo: '20260310000001',
      rceptDt: '2026-03-10',
      stkqy: '12345678901234567',
      stkqyIrds: '-9007199254740993',
      stkrt: '5.250',
      stkrtIrds: '-0.00', // numeric 은 음의 0 을 저장하지 않는다 → 읽으면 '0.00'
    });
    await seedMajor(db, {
      corp: c,
      rceptNo: '20260309000001',
      rceptDt: '2026-03-09',
      stkqy: null,
      stkqyIrds: null,
      stkrt: null,
      stkrtIrds: null,
      reportResn: null,
      reportTp: null,
    });
    const d = await detail(c);
    expect(d.majors[0]).toMatchObject({
      stkqy: '12345678901234567',
      stkqyIrds: '-9007199254740993',
      stkrt: '5.250',
      stkrtIrds: '0.00',
    });
    expect(d.majors[1]).toMatchObject({
      stkqy: null,
      stkrt: null,
      reportResn: null,
      reportTp: null,
    });
    const v = buildOwnershipDetailView(d, { isAdmin: false });
    if (v.kind !== 'ok') throw new Error(v.kind);
    const [a, b] = v.large.timeline;
    expect(a!.shares).toEqual({ kind: 'value', text: '12,345,678,901,234,567' });
    expect(a!.sharesDelta).toEqual({
      kind: 'value',
      text: '-9,007,199,254,740,993',
      negative: true,
    });
    expect(a!.rate).toEqual({ kind: 'value', text: '5.250%' });
    expect(a!.rateDelta).toEqual({ kind: 'value', text: '0.00%p' });
    expect(b!.shares).toMatchObject({ kind: 'empty', srLabel: '데이터 없음' });
  });

  it('D001 메타데이터: 대량보유에 없는 접수번호만 읽는다. 대체된 대량보유 원본의 접수번호는 되살아나지 않는다', async () => {
    const c = await seedCompany(db, 1);
    await seedMember(db, c);
    await seedMajor(db, { corp: c, rceptNo: '20260310000001', rceptDt: '2026-03-10' }); // 목록에도 있음 → 중복 아님
    await seedMajor(db, {
      corp: c,
      rceptNo: '20260201000001',
      rceptDt: '2026-02-01',
      supersededAt: '2026-02-05T00:00:00.000Z',
    });
    await seedMeta(db, { corp: c, rceptNo: '20260310000001', rceptDt: '2026-03-10' });
    await seedMeta(db, { corp: c, rceptNo: '20260201000001', rceptDt: '2026-02-01' }); // 대체된 원본: 숨김
    await seedMeta(db, { corp: c, rceptNo: '20190305000001', rceptDt: '2019-03-05' }); // 오래된 목록 행
    await seedMeta(db, {
      corp: c,
      rceptNo: '20200305000001',
      rceptDt: '2020-03-05',
      supersededAt: '2020-04-01T00:00:00.000Z',
    }); // 목록에서 대체됨
    const d = await detail(c);
    expect(d.metas.map((m) => m.rceptNo)).toEqual(['20190305000001']);
    expect(d.majors.map((m) => m.rceptNo)).toEqual(['20260310000001']);
    const v = buildOwnershipDetailView(d, { isAdmin: false });
    if (v.kind !== 'ok') throw new Error(v.kind);
    expect(v.large.timeline.map((r) => [r.rceptNo, r.kind])).toEqual([
      ['20260310000001', 'figure'],
      ['20190305000001', 'meta'],
    ]);
    expect(v.large.timeline[1]!.rowLabel).toBe('2년 이전 보고 (수치 미제공)');
    expect(v.large.notes).toContain('정정으로 대체된 보고 1건은 표시하지 않습니다');
  });

  it('같은 접수번호가 다른 회사의 대량보유 행에 있어도 이 회사의 D001 행은 숨기지 않는다', async () => {
    const c1 = await seedCompany(db, 1);
    const c2 = await seedCompany(db, 2);
    await seedMember(db, c1);
    await seedMember(db, c2);
    await seedMajor(db, { corp: c2, rceptNo: '20260310000001', rceptDt: '2026-03-10' });
    await seedMeta(db, { corp: c1, rceptNo: '20260310000001', rceptDt: '2026-03-10' });
    expect((await detail(c1)).metas.map((m) => m.rceptNo)).toEqual(['20260310000001']);
    expect((await detail(c2)).metas).toEqual([]);
  });

  it('회사별로만 읽는다 (다른 회사의 보고·행이 섞이지 않는다)', async () => {
    const c1 = await seedCompany(db, 1);
    const c2 = await seedCompany(db, 2);
    await seedMember(db, c1);
    await seedMember(db, c2);
    await seedMajor(db, { corp: c1, rceptNo: '20260310000001', rceptDt: '2026-03-10' });
    await seedMajor(db, { corp: c2, rceptNo: '20260311000001', rceptDt: '2026-03-11' });
    await seedHolder(db, { corp: c2, year: 2025, seq: 0 });
    await seedPeriod(db, { corp: c2, source: 'hyslr', year: 2025 });
    const d = await detail(c1);
    expect(d.majors.map((m) => m.rceptNo)).toEqual(['20260310000001']);
    expect(d.holders).toEqual([]);
    expect(d.periodReports).toEqual([]);
  });

  it(`타임라인은 각 출처에서 ${OWNERSHIP_TIMELINE_LIMIT + 1}행까지 읽고 뷰가 ${OWNERSHIP_TIMELINE_LIMIT}건으로 자른다`, async () => {
    const c = await seedCompany(db, 1);
    await seedMember(db, c);
    await db.execute(sql`
      INSERT INTO own_major_holding (corp_code, rcept_no, rcept_dt, repror, repror_key, raw, first_seen_at, updated_at)
      SELECT ${c}, '2026' || lpad(i::text, 10, '0'), DATE '2026-01-01' + (i % 300), '보고자' || i, '보고자' || i,
             '{}'::jsonb, now(), now()
      FROM generate_series(1, 350) AS i`);
    const d = await detail(c);
    expect(d.majors).toHaveLength(OWNERSHIP_TIMELINE_LIMIT + 1);
    // 가장 최근 순
    const keys = d.majors.map((m) => `${m.rceptDt}|${m.rceptNo}`);
    expect(keys).toEqual([...keys].sort().reverse());
    const v = buildOwnershipDetailView(d, { isAdmin: false });
    if (v.kind !== 'ok') throw new Error(v.kind);
    expect(v.large.timeline).toHaveLength(OWNERSHIP_TIMELINE_LIMIT);
    expect(v.large.notes).toContain('가장 최근 300건만 표시합니다');
    // 건수 집계는 잘림과 상관없이 전체를 센다
    expect(d.majorStats.recentCount).toBe(350); // 모두 2026-01-01 이후라 경계(2025-12-17) 이후
  });
});

describe('관리자 진단은 읽기 모델에서 선택하지 않는다 (P4-9, ADR-047)', () => {
  it('실패 행에 오류 분류·DART 상태·연속 실패가 있어도 목록·상세 DTO JSON 어디에도 나오지 않는다', async () => {
    const c = await seedCompany(db, 1);
    await seedMember(db, c);
    await seedSourceState(db, c, 'majorstock', 'failed', {
      errorClass: 'own_e2e_sentinel_a',
      dartStatus: '020',
      failures: 7,
    });
    await seedPeriod(db, {
      corp: c,
      source: 'hyslr',
      year: 2025,
      status: 'failed',
      errorClass: 'own_e2e_sentinel_b',
      dartStatus: '021',
      failures: 9,
    });
    const o = JSON.stringify(await getOwnershipOverview());
    const d = JSON.stringify(await getOwnershipDetail(c));
    for (const json of [o, d]) {
      expect(json).not.toContain('own_e2e_sentinel');
      expect(json).not.toMatch(/errorClass|error_class|dartStatus|dart_status|consecutive/i);
    }
    for (const isAdmin of [false, true]) {
      const view = JSON.stringify([
        buildOwnershipOverviewView(await getOwnershipOverview(), { isAdmin }),
        buildOwnershipDetailView(await getOwnershipDetail(c), { isAdmin }),
      ]);
      expect(view).not.toContain('own_e2e_sentinel');
    }
  });

  it('읽기 모델이 실행한 SQL 에 진단 열·원본 열 이름이 없다', async () => {
    const c = await seedCompany(db, 1);
    await seedMember(db, c);
    const { PgDialect } = await import('drizzle-orm/pg-core');
    const dialect = new PgDialect();
    const seen: string[] = [];
    const wrapped = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === 'execute') {
          return (q: Parameters<typeof db.execute>[0]) => {
            seen.push(dialect.sqlToQuery(q as never).sql);
            return target.execute(q);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    }) as typeof db;
    await getOwnershipOverview(wrapped);
    await getOwnershipDetail(c, wrapped);
    expect(seen.length).toBeGreaterThan(8);
    for (const s of seen) {
      expect(s).not.toMatch(
        /last_error_class|last_dart_status|consecutive_failures|content_sha256|\braw\b/,
      );
    }
  });
});

describe('읽기 전용 스냅숏 (ADR-099)', () => {
  it('db 를 넘기지 않으면 REPEATABLE READ 읽기 전용 트랜잭션 하나에서 읽는다 (목록·상세)', async () => {
    const c = await seedCompany(db, 1);
    await seedMember(db, c);
    const spy = vi.spyOn(db, 'transaction');
    await getOwnershipOverview();
    await getOwnershipDetail(c);
    expect(spy).toHaveBeenCalledTimes(2);
    for (const call of spy.mock.calls) {
      expect(call[1]).toEqual({ isolationLevel: 'repeatable read', accessMode: 'read only' });
    }
  });

  it('읽은 뒤에도 모든 테이블의 행 수가 그대로다 (읽기 전용 트랜잭션은 쓰기를 거부한다)', async () => {
    const c = await seedCompany(db, 1);
    await seedMember(db, c);
    await seedMajor(db, { corp: c, rceptNo: '20260310000001', rceptDt: '2026-03-10' });
    const before = await tableCounts(db);
    await getOwnershipOverview();
    await getOwnershipDetail(c);
    expect(await tableCounts(db)).toEqual(before);
    // 읽기 전용 트랜잭션에서는 쓰기가 실제로 거부된다 (대조)
    const err = await db
      .transaction(
        async (tx) => {
          await tx.execute(sql`DELETE FROM own_major_holding`);
        },
        { isolationLevel: 'repeatable read', accessMode: 'read only' },
      )
      .then(
        () => null,
        (e: unknown) => e as { cause?: { message?: string } },
      );
    expect(err, '읽기 전용 트랜잭션의 쓰기는 거부되어야 한다').not.toBeNull();
    expect(String(err!.cause?.message)).toMatch(/read-only transaction/i);
  });
});

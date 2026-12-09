// AC25: 피드는 rcept_dt DESC, rcept_no DESC 로 정렬, 회사/카테고리/정정/기간/알림 필터(역할 필터 없음), 페이지당 50건, 필터는 URL 에 보존.
// AC5(이전 관심 회사 포함 필터, isFormer), AC4("과거" 표시 데이터), AC12(정정/추정 원본 데이터), AC13(빈 피드 안내 데이터), MK4(시장 구분).
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { classifyReportName } from '@/core/classify/classify';
import { alert } from '@/db/schema/alerts';
import { companyPollState, filing } from '@/db/schema/filings';
import { corp } from '@/db/schema/master';
import { CATEGORY_KEYS } from '@/lib/categories';
import { parseFeedQuery, serializeFeedQuery, type FeedQueryShape } from '@/lib/feed-query';
import { PAGE_SIZE } from '@/server/contracts';
import { getFeed } from '@/server/queries/feed';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { installWebDeps, uninstallWebDeps } from '../../support/web';
import { code, seedCorps, seedMember } from '../../support/ingestion';

const { db, close } = createTestDb();
const clock = createFakeClock('2026-03-03T01:00:00.000Z');
const q = (s = '') => parseFeedQuery(new URLSearchParams(s));

let seq = 0;
async function addFiling(
  n: number,
  over: Partial<typeof filing.$inferInsert> & { reportNm?: string; alerted?: boolean } = {},
) {
  seq += 1;
  const rceptDt = over.rceptDt ?? '2026-03-02';
  const rceptNo = over.rceptNo ?? `${rceptDt.replaceAll('-', '')}${String(seq).padStart(6, '0')}`;
  const reportNm = over.reportNm ?? '기업설명회(IR)개최';
  const c = classifyReportName(reportNm);
  const { alerted, reportNm: _r, ...rest } = over;
  await db.insert(filing).values({
    rceptNo,
    corpCode: code(n),
    corpName: `회사${n}`,
    stockCode: null,
    reportNm,
    reportNmDetail: c.detail,
    baseReportNm: c.base,
    prefixes: c.prefixes,
    isAmendment: c.isAmendment,
    category: c.category,
    classifierVersion: c.classifierVersion,
    flrNm: '제출인',
    rceptDt,
    firstSeenAt: clock.now(),
    raw: {},
    ...rest,
  });
  if (alerted) {
    await db.insert(alert).values({
      rceptNo,
      corpCode: code(n),
      category: c.category,
      createdAt: clock.now(),
    });
  }
  return rceptNo;
}

beforeEach(async () => {
  seq = 0;
  clock.set('2026-03-03T01:00:00.000Z');
  await truncateAll(db);
  await installWebDeps({ db, clock });
  await seedCorps(db, 5);
});
afterEach(() => uninstallWebDeps());
afterAll(async () => close());

/** 1=관심 회사(대량보유 알림 켜짐), 2=관심 회사, 3=종료된 관심 회사(이전), 4=비구성원 */
async function seedWorkspace() {
  await seedMember(db, { n: 1, largeHoldingAlert: true });
  await seedMember(db, { n: 2 });
  await seedMember(db, { n: 3, to: '2026-02-20T00:00:00Z' });
}

describe('AC25: 정렬', () => {
  it('rcept_dt DESC → rcept_no DESC (API 순서와 무관, rcept_no 날짜 접두와 rcept_dt 가 달라도 rcept_dt 우선)', async () => {
    await seedWorkspace();
    await addFiling(1, { rceptNo: '20260301000009', rceptDt: '2026-03-01' });
    await addFiling(1, { rceptNo: '20260302000001', rceptDt: '2026-03-02' });
    await addFiling(1, { rceptNo: '20260302000007', rceptDt: '2026-03-02' });
    // 접수번호는 11/30 이지만 rcept_dt 가 03-03 (시간 외 접수)
    await addFiling(2, { rceptNo: '20260228000500', rceptDt: '2026-03-03' });
    await addFiling(2, { rceptNo: '20260302000004', rceptDt: '2026-03-02' });
    const feed = await getFeed(q());
    expect(feed.items.map((i) => i.rceptNo)).toEqual([
      '20260228000500',
      '20260302000007',
      '20260302000004',
      '20260302000001',
      '20260301000009',
    ]);
    expect(feed.items.map((i) => i.rceptDt)).toEqual([
      '2026-03-03',
      '2026-03-02',
      '2026-03-02',
      '2026-03-02',
      '2026-03-01',
    ]);
  });
});

describe('AC25: 페이지네이션 (50건)', () => {
  it('120건: 50/50/20, total 120, 범위를 넘는 페이지는 빈 목록, 페이지 사이 중복·누락 없음', async () => {
    await seedWorkspace();
    for (let i = 0; i < 120; i++) {
      await addFiling(1, {
        rceptNo: `2026030200${String(i).padStart(4, '0')}`,
        rceptDt: '2026-03-02',
      });
    }
    expect(PAGE_SIZE).toBe(50);
    const pages = [];
    for (const p of [1, 2, 3, 4]) pages.push(await getFeed({ ...q(), page: p }));
    expect(pages.map((p) => p.items.length)).toEqual([50, 50, 20, 0]);
    expect(pages.every((p) => p.total === 120 && p.pageSize === 50)).toBe(true);
    expect(pages.map((p) => p.page)).toEqual([1, 2, 3, 4]);
    const all = pages.flatMap((p) => p.items.map((i) => i.rceptNo));
    expect(new Set(all).size).toBe(120);
    expect(all).toEqual([...all].sort().reverse());
  });

  it('page 가 잘못되면(0, 음수, 소수) 1 페이지로 취급한다', async () => {
    await seedWorkspace();
    await addFiling(1);
    for (const page of [0, -1, 1.5]) {
      expect((await getFeed({ ...q(), page })).page).toBe(1);
    }
  });
});

describe('AC25: 필터', () => {
  async function seedMixed() {
    await seedWorkspace();
    await addFiling(1, {
      rceptDt: '2026-03-01',
      reportNm: '주요사항보고서(회사합병결정)',
      alerted: true,
    });
    await addFiling(1, {
      rceptDt: '2026-03-02',
      reportNm: '[기재정정]주요사항보고서(회사합병결정)',
      alerted: true,
    });
    await addFiling(1, { rceptDt: '2026-03-03', reportNm: '기업설명회(IR)개최' });
    await addFiling(2, {
      rceptDt: '2026-02-20',
      reportNm: '주요사항보고서(감자결정)',
      alerted: true,
    });
    await addFiling(2, { rceptDt: '2026-03-02', reportNm: '주식등의대량보유상황보고서(일반)' });
    await addFiling(3, { rceptDt: '2026-02-10', reportNm: '주요사항보고서(유상증자결정)' }); // 이전 관심 회사
    await addFiling(4, { rceptDt: '2026-03-02', reportNm: '주요사항보고서(회사분할결정)' }); // 비구성원
  }
  const total = async (s: string) => (await getFeed(q(s))).total;

  it('기본: 활성 관심 회사 공시만 (이전 관심 회사·비구성원 제외)', async () => {
    await seedMixed();
    const feed = await getFeed(q());
    expect(feed.total).toBe(5);
    expect(new Set(feed.items.map((i) => i.corpCode))).toEqual(new Set([code(1), code(2)]));
  });

  it('former=1: 이전 관심 회사 공시를 포함하고 isFormer=true 로 표시, 비구성원은 계속 제외 (WL10)', async () => {
    await seedMixed();
    const feed = await getFeed(q('former=1'));
    expect(feed.total).toBe(6);
    const former = feed.items.filter((i) => i.corpCode === code(3));
    expect(former).toHaveLength(1);
    expect(former[0]!.isFormer).toBe(true);
    expect(
      feed.items.filter((i) => i.corpCode !== code(3)).every((i) => i.isFormer === false),
    ).toBe(true);
    for (const i of feed.items) expect(i).not.toHaveProperty('role');
    expect(feed.items.some((i) => i.corpCode === code(4))).toBe(false);
  });

  it('회사 필터: 단일/복수', async () => {
    await seedMixed();
    expect(await total(`company=${code(2)}`)).toBe(2);
    expect(await total(`company=${code(1)}&company=${code(2)}`)).toBe(5);
    expect(await total(`company=${code(3)}`)).toBe(0); // 이전 구성원은 former=1 없이는 제외
    expect(await total(`company=${code(3)}&former=1`)).toBe(1);
  });

  it('WL10: 예전 role 파라미터는 무시되어 필터로 동작하지 않는다 (결과가 role 없는 질의와 같다)', async () => {
    await seedMixed();
    const base = await getFeed(q());
    for (const v of ['our', 'peer', 'former', 'bogus']) {
      expect(await getFeed(q(`role=${v}`))).toEqual(base);
    }
    expect(await total('role=peer&former=1')).toBe(await total('former=1'));
    // 쿼리 객체에도 role 키가 없다
    expect(q('role=our')).not.toHaveProperty('role');
  });

  it('카테고리 필터: 단일/복수', async () => {
    await seedMixed();
    expect(await total('category=merger')).toBe(2);
    expect(await total('category=merger&category=capital_reduction')).toBe(3);
    expect(await total('category=investor_relations')).toBe(1);
  });

  it('정정 필터: amend=1 은 정정 공시만', async () => {
    await seedMixed();
    const feed = await getFeed(q('amend=1'));
    expect(feed.total).toBe(1);
    expect(feed.items[0]).toMatchObject({ isAmendment: true, prefixes: ['기재정정'] });
  });

  it('기간 필터: from/to 는 양 끝 포함 (rcept_dt 기준)', async () => {
    await seedMixed();
    expect(await total('from=2026-03-02&to=2026-03-02')).toBe(2);
    expect(await total('from=2026-03-02')).toBe(3);
    expect(await total('to=2026-02-28')).toBe(1);
    expect(await total('from=2026-03-01&to=2026-03-03')).toBe(4);
  });

  it('alertOnly=1: 알림이 생성된 공시만', async () => {
    await seedMixed();
    const feed = await getFeed(q('alertOnly=1'));
    expect(feed.total).toBe(3);
    expect(feed.items.every((i) => i.hasAlert)).toBe(true);
    expect((await getFeed(q())).items.filter((i) => !i.hasAlert)).toHaveLength(2);
  });

  it('필터 조합은 AND: 회사 + 합병 + 정정 + 알림', async () => {
    await seedMixed();
    const feed = await getFeed(q(`company=${code(1)}&category=merger&amend=1&alertOnly=1`));
    expect(feed.total).toBe(1);
    expect(feed.items[0]!.rceptDt).toBe('2026-03-02');
  });

  it('파싱→직렬화→파싱 왕복 후에도 같은 결과 (URL 에 필터가 보존된다)', async () => {
    await seedMixed();
    const original = q(
      `company=${code(2)}&company=${code(1)}&category=merger&from=2026-03-01&alertOnly=1&page=1`,
    );
    const reparsed = parseFeedQuery(new URLSearchParams(serializeFeedQuery(original)));
    expect(reparsed).toEqual(original);
    expect(await getFeed(reparsed)).toEqual(await getFeed(original));
  });

  it('모든 카테고리 키가 필터 값으로 동작한다 (데이터가 없으면 0건, 오류 없음)', async () => {
    await seedWorkspace();
    for (const key of CATEGORY_KEYS) expect((await getFeed(q(`category=${key}`))).total).toBe(0);
  });

  it('SQL 주입 시도 값은 파라미터로 처리되어 0건이고 테이블은 그대로다', async () => {
    await seedWorkspace();
    await addFiling(1);
    const evil = {
      ...q(),
      companies: ["00000001'; DROP TABLE filing; --"],
      categories: ["x') OR 1=1 --" as never],
      from: "2026-01-01'; DELETE FROM alert; --",
    } as FeedQueryShape;
    await expect(getFeed(evil)).rejects.toThrow(); // from 이 날짜 캐스팅에 실패
    const safe = { ...evil, from: null } as FeedQueryShape;
    expect((await getFeed(safe)).total).toBe(0);
    expect((await getFeed(q())).total).toBe(1);
  });
});

describe('이전 관심 회사 계산 (반개구간 effective_from <= now < effective_to)', () => {
  it('종료 시각이 정확히 now 이면 이미 이전 관심 회사다', async () => {
    await seedMember(db, { n: 1 });
    await seedMember(db, { n: 2, to: clock.now().toISOString() });
    await addFiling(2);
    expect((await getFeed(q())).total).toBe(0);
    expect((await getFeed(q('former=1'))).items[0]!.isFormer).toBe(true);
  });

  it('종료 시각이 now 직후면 아직 활성이다', async () => {
    await seedMember(db, {
      n: 2,
      to: new Date(clock.now().getTime() + 1).toISOString(),
    });
    await addFiling(2);
    expect((await getFeed(q())).items[0]!.isFormer).toBe(false);
  });

  it('아직 시작하지 않은(미래) 구성원은 포함하지 않는다', async () => {
    await seedMember(db, { n: 2, from: '2026-03-04T00:00:00Z' });
    await addFiling(2);
    expect((await getFeed(q('former=1'))).total).toBe(0);
  });

  it('재추가된 관심 회사: 종료된 행과 활성 행이 함께 있으면 활성(isFormer=false)으로 본다 (중복 행 없음)', async () => {
    await seedMember(db, {
      n: 2,
      from: '2026-01-01T00:00:00Z',
      to: '2026-02-01T00:00:00Z',
    });
    await seedMember(db, { n: 2, from: '2026-02-15T00:00:00Z' });
    await addFiling(2);
    const feed = await getFeed(q());
    expect(feed.total).toBe(1);
    expect(feed.items[0]!.isFormer).toBe(false);
    expect((await getFeed(q('former=1'))).total).toBe(1);
  });

  it('예전에 대량보유 알림이 켜져 있던 회사도 제외되면 isFormer, 다른 활성 회사는 아님', async () => {
    await seedMember(db, { n: 1, largeHoldingAlert: true, to: '2026-02-01T00:00:00Z' });
    await seedMember(db, { n: 3, largeHoldingAlert: true, from: '2026-02-01T00:00:00Z' });
    await addFiling(1);
    await addFiling(3);
    const feed = await getFeed(q('former=1'));
    expect(Object.fromEntries(feed.items.map((i) => [i.corpCode, i.isFormer]))).toEqual({
      [code(1)]: true,
      [code(3)]: false,
    });
  });
});

describe('FeedItemDTO 필드', () => {
  it('정정·추정 원본·과거·알림·종속회사·시장 구분·DART 링크·보고서명 정규화', async () => {
    await seedWorkspace();
    await db.update(corp).set({ corpCls: 'K' }).where(corpEq(1));
    const original = await addFiling(1, {
      rceptDt: '2026-03-01',
      reportNm: '주요사항보고서(유상증자결정)',
    });
    const amend = await addFiling(1, {
      rceptDt: '2026-03-02',
      reportNm: '[기재정정]주요사항보고서(유상증자결정)              (정정 안내)',
      originalRceptNo: original,
      alerted: true,
    });
    const past = await addFiling(2, {
      rceptDt: '2026-02-01',
      reportNm: '유상증자결정(종속회사의주요경영사항)',
      isBackfill: true,
      corpCls: 'Y',
    });
    const feed = await getFeed(q());
    const byNo = Object.fromEntries(feed.items.map((i) => [i.rceptNo, i]));
    expect(byNo[amend]).toMatchObject({
      corpCode: code(1),
      corpName: '회사1',
      isFormer: false,
      category: 'rights_offering',
      categoryLabel: '유상증자',
      isAlertCategory: true,
      reportNm: '[기재정정]주요사항보고서(유상증자결정)',
      reportNmDetail: '(정정 안내)',
      prefixes: ['기재정정'],
      isAmendment: true,
      isSubsidiary: false,
      originalRceptNo: original,
      rceptDt: '2026-03-02',
      flrNm: '제출인',
      corpCls: 'K', // 회사 마스터 값 우선
      hasAlert: true,
      isBackfill: false,
      dartViewerUrl: `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${amend}`,
    });
    expect(byNo[original]).toMatchObject({
      isAmendment: false,
      originalRceptNo: null,
      hasAlert: false,
    });
    expect(byNo[past]).toMatchObject({
      isFormer: false,
      isBackfill: true,
      isSubsidiary: true,
      corpCls: 'Y', // 마스터 값이 없으면 공시 시점 값
      hasAlert: false,
    });
  });

  it('corp_cls 가 어디에도 없으면 null (시장 미확인)', async () => {
    await seedWorkspace();
    await addFiling(1);
    expect((await getFeed(q())).items[0]!.corpCls).toBeNull();
  });

  it('알 수 없는 카테고리 키(이전 분류기 버전)는 기타로 표시된다', async () => {
    await seedWorkspace();
    await addFiling(1, { category: 'legacy_removed' });
    expect((await getFeed(q())).items[0]).toMatchObject({
      category: 'other',
      categoryLabel: '기타',
      isAlertCategory: false,
    });
  });

  it('dartViewerUrl 은 rcept_no 만 URL 인코딩해 넣는다', async () => {
    await seedWorkspace();
    await addFiling(1, { rceptNo: '20260302000123' });
    expect((await getFeed(q())).items[0]!.dartViewerUrl).toBe(
      'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=20260302000123',
    );
  });
});

describe('피드 회사 목록 (AC13 빈 피드 안내, 필터 선택지)', () => {
  it('활성 구성원: 활성 우선·이름순, 마지막 성공 시각, 공시 건수, 백필 상태, 시장 구분 (역할 없음)', async () => {
    await seedWorkspace();
    await seedMember(db, { n: 5, backfill: 'pending' });
    await db.update(corp).set({ corpCls: 'Y' }).where(corpEq(2));
    await db.insert(companyPollState).values({
      corpCode: code(1),
      lastSuccessAt: new Date('2026-03-03T00:50:00Z'),
      lastAttemptAt: new Date('2026-03-03T00:50:00Z'),
      consecutiveFailures: 0,
    });
    await addFiling(1);
    await addFiling(1);
    const feed = await getFeed(q());
    expect(feed.companies.map((c) => [c.corpCode, c.isFormer])).toEqual([
      [code(1), false],
      [code(2), false],
      [code(5), false],
    ]);
    for (const c of feed.companies) expect(c).not.toHaveProperty('role');
    expect(feed.companies[0]).toMatchObject({
      filingCount: 2,
      lastSuccessAt: '2026-03-03T00:50:00.000Z',
      backfillStatus: 'done',
    });
    expect(feed.companies[1]).toMatchObject({ filingCount: 0, lastSuccessAt: null, corpCls: 'Y' });
    expect(feed.companies[2]).toMatchObject({ backfillStatus: 'pending' });
    expect(feed.coverageDays).toBe(90);
  });

  it('former=1 이면 이전 관심 회사가 isFormer=true 로 포함되고 활성 회사보다 뒤에 정렬된다', async () => {
    await seedWorkspace();
    expect((await getFeed(q())).companies.map((c) => c.corpCode)).toEqual([code(1), code(2)]);
    const withFormer = await getFeed(q('former=1'));
    const former = withFormer.companies.find((c) => c.corpCode === code(3))!;
    expect(former).toMatchObject({ isFormer: true, backfillStatus: null });
    expect(withFormer.companies.map((c) => c.corpCode)).toEqual([code(1), code(2), code(3)]);
  });

  it('이름이 앞서는 이전 관심 회사도 활성 회사 뒤에 온다 (활성 우선 정렬)', async () => {
    await db.update(corp).set({ corpName: '가가' }).where(corpEq(3)); // 이전 회사가 이름순으로 가장 앞
    await seedWorkspace();
    const withFormer = await getFeed(q('former=1'));
    expect(withFormer.companies.map((c) => [c.corpCode, c.isFormer])).toEqual([
      [code(1), false],
      [code(2), false],
      [code(3), true],
    ]);
  });

  it('활성 관심 회사가 11곳이어도 모두 회사 목록에 포함된다', async () => {
    await db.insert(corp).values(
      Array.from({ length: 6 }, (_, i) => ({
        corpCode: code(i + 6),
        corpName: `회사${i + 6}`,
        stockCode: String(100_000 + i + 6),
      })),
    );
    for (let n = 1; n <= 11; n++) await seedMember(db, { n });
    const feed = await getFeed(q());
    expect(feed.companies).toHaveLength(11);
    expect(feed.companies.every((c) => !c.isFormer)).toBe(true);
  });

  it('구성원이 없고 공시도 없으면 빈 결과', async () => {
    const feed = await getFeed(q());
    expect(feed).toMatchObject({ items: [], total: 0, companies: [], page: 1 });
  });

  it('필터와 무관하게 회사의 전체 공시 건수를 센다', async () => {
    await seedWorkspace();
    await addFiling(1, { reportNm: '주요사항보고서(감자결정)' });
    await addFiling(1);
    const feed = await getFeed(q('category=capital_reduction'));
    expect(feed.total).toBe(1);
    expect(feed.companies.find((c) => c.corpCode === code(1))!.filingCount).toBe(2);
  });
});

function corpEq(n: number) {
  return eq(corp.corpCode, code(n));
}

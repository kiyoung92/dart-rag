// M4-13 (D5, D6): 공시 상세 읽기 모델 — 저장된 모든 공시(알림 여부 무관), 정정·원본, 읽음 상태는 관리자에게만, 요약 없음
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getFilingDetail } from '@/server/queries/filing';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { seedCorps, seedMember } from '../../support/ingestion';
import { seedAlert } from '../../support/slack';
import { installWebDeps, uninstallWebDeps } from '../../support/web';

const { db, close } = createTestDb();
const clock = createFakeClock('2026-03-03T01:00:00.000Z');
const admin = { includeReadState: true };
const visitor = { includeReadState: false };

beforeEach(async () => {
  clock.set('2026-03-03T01:00:00.000Z');
  await truncateAll(db);
  await installWebDeps({ db, clock });
  await seedCorps(db, 2);
  await seedMember(db, { n: 1 });
});
afterEach(() => uninstallWebDeps());
afterAll(async () => close());

describe('getFilingDetail', () => {
  it('알림이 있는 공시: filing(피드 항목) + alert{id,createdAt,readAt}, summary 는 null', async () => {
    const a = await seedAlert(db, clock, {
      corpCode: '00000001',
      reportNm: '주요사항보고서(유상증자결정)',
      flrNm: '엘앤에프',
      rceptDt: '2026-03-02',
    });
    const detail = await getFilingDetail(a.rceptNo, admin);
    expect(detail).not.toBeNull();
    expect(detail!.filing).toMatchObject({
      rceptNo: a.rceptNo,
      corpCode: '00000001',
      corpName: '회사1',
      isFormer: false,
      category: 'rights_offering',
      categoryLabel: '유상증자',
      reportNm: '주요사항보고서(유상증자결정)',
      rceptDt: '2026-03-02',
      flrNm: '엘앤에프',
      hasAlert: true,
      dartViewerUrl: `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${a.rceptNo}`,
    });
    expect(detail!.alert).toEqual({
      id: a.alertId,
      createdAt: clock.now().toISOString(),
      readAt: null,
    });
    expect(detail!.summary).toBeNull();
    expect(detail!.original).toBeNull();
  });

  it('알림이 없는 공시(알림 대상 아님·백필)도 상세가 있고 alert 는 null', async () => {
    const { rceptNo } = await seedAlert(db, clock, { corpCode: '00000001' });
    // 알림이 없는 공시를 별도로 만든다 (알림 행 삭제)
    await db.execute(sql`DELETE FROM alert WHERE rcept_no = ${rceptNo}`);
    const detail = await getFilingDetail(rceptNo, admin);
    expect(detail!.alert).toBeNull();
    expect(detail!.filing.hasAlert).toBe(false);
    expect(detail!.summary).toBeNull();
  });

  it('방문자에게는 alert.readAt 이 null 이다 (DB 에는 읽은 시각이 있어도). 관리자에게는 보인다', async () => {
    const readAt = new Date('2026-03-03T00:30:00.000Z');
    const a = await seedAlert(db, clock, { corpCode: '00000001', readAt });
    const asVisitor = await getFilingDetail(a.rceptNo, visitor);
    expect(asVisitor!.alert).toMatchObject({ id: a.alertId, readAt: null });
    expect(JSON.stringify(asVisitor)).not.toContain(readAt.toISOString());
    const asAdmin = await getFilingDetail(a.rceptNo, admin);
    expect(asAdmin!.alert!.readAt).toBe(readAt.toISOString());
  });

  it('정정 공시 + 저장된 원본: original 에 접수번호·정규화된 보고서명·접수일이 있다', async () => {
    const orig = await seedAlert(db, clock, {
      corpCode: '00000001',
      reportNm: '주요사항보고서(유상증자결정)',
      rceptDt: '2026-02-10',
    });
    const amend = await seedAlert(db, clock, {
      corpCode: '00000001',
      reportNm: '[기재정정]주요사항보고서(유상증자결정)',
      rceptDt: '2026-02-12',
      originalRceptNo: orig.rceptNo,
    });
    const detail = await getFilingDetail(amend.rceptNo, visitor);
    expect(detail!.filing.isAmendment).toBe(true);
    expect(detail!.filing.originalRceptNo).toBe(orig.rceptNo);
    expect(detail!.original).toEqual({
      rceptNo: orig.rceptNo,
      reportNm: '주요사항보고서(유상증자결정)',
      rceptDt: '2026-02-10',
    });
  });

  it('정정 공시인데 원본이 저장되어 있지 않으면 original 은 null, originalRceptNo 는 유지된다', async () => {
    const amend = await seedAlert(db, clock, {
      corpCode: '00000001',
      reportNm: '[기재정정]주요사항보고서(유상증자결정)',
      originalRceptNo: '20250101000001',
    });
    const detail = await getFilingDetail(amend.rceptNo, visitor);
    expect(detail!.original).toBeNull();
    expect(detail!.filing.originalRceptNo).toBe('20250101000001');
  });

  it('정정 공시이고 원본 번호도 모르면 original null / originalRceptNo null', async () => {
    const amend = await seedAlert(db, clock, {
      corpCode: '00000001',
      reportNm: '[기재정정]주요사항보고서(유상증자결정)',
    });
    const detail = await getFilingDetail(amend.rceptNo, visitor);
    expect(detail!.original).toBeNull();
    expect(detail!.filing.originalRceptNo).toBeNull();
  });

  it('이전 관심 회사의 공시는 isFormer=true 로 상세가 열린다', async () => {
    const a = await seedAlert(db, clock, { corpCode: '00000002' });
    expect((await getFilingDetail(a.rceptNo, visitor))!.filing.isFormer).toBe(true);
  });

  it('없는 접수번호는 null', async () => {
    expect(await getFilingDetail('20260302999999', admin)).toBeNull();
  });

  it.each([
    '',
    'abc',
    '2026030200012',
    '202603020001234',
    '2026030200012a',
    "20260302000123'; --",
    ' 20260302000123',
  ])('형식이 틀린 접수번호 %j 는 DB 조회 없이 null', async (bad) => {
    expect(await getFilingDetail(bad, admin)).toBeNull();
  });
});

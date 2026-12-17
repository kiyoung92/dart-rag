// #120 (ADR-130): "이전 관심 회사" 배지는 구성원 이력이 있고 현재 관심 회사가 아닐 때만 보인다.
// - 현재 관심 회사(엘앤에프): 배지 없음 / 종료된 관심 회사(코스모신소재): 배지 있음 / 관심 회사였던 적 없는 회사(에코프로): 배지 없음
// 알림함·공시 상세에서 확인하고, 피드(former=1)에는 이력 없는 회사가 여전히 나오지 않는다.
// 데이터는 테스트 DB 에 직접 시드한다 (실제 외부 호출 없음).
import { expect, test, type Page } from '@playwright/test';
import { createTestDb } from '../support/db';
import { addAlert, resetAlertData } from './support/alerts-data';
import { FORMER, LNF, OUTSIDER, addMember, rno } from './support/feed-data';

const { db, close } = createTestDb({ max: 2 });

test.afterAll(async () => {
  await resetAlertData(db);
  await close();
});

const MIN = 60_000;
const ids = {
  member: rno('2026-02-10', 1), // 현재 관심 회사
  former: rno('2026-01-05', 1), // 종료된 관심 회사
  never: rno('2026-02-12', 1), // 관심 회사였던 적 없음
};
const agoMin = (m: number) => new Date(Date.now() - m * MIN);
const item = (page: Page, rceptNo: string) =>
  page.locator(`[data-testid="alert-item"][data-rcept-no="${rceptNo}"]`);
const BADGE = '이전 관심 회사';

test.beforeEach(async () => {
  await resetAlertData(db);
  await addMember(db, LNF.code, { largeHoldingAlert: true });
  await addMember(db, FORMER.code, { ended: true });
  // OUTSIDER 는 구성원 이력이 없다
  await addAlert(db, {
    rceptNo: ids.member,
    corpCode: LNF.code,
    corpName: LNF.name,
    reportNm: '주요사항보고서(유상증자결정)',
    rceptDt: '2026-02-10',
    createdAt: agoMin(30),
  });
  await addAlert(db, {
    rceptNo: ids.former,
    corpCode: FORMER.code,
    corpName: FORMER.name,
    reportNm: '주요사항보고서(감자결정)',
    rceptDt: '2026-01-05',
    createdAt: agoMin(20),
  });
  await addAlert(db, {
    rceptNo: ids.never,
    corpCode: OUTSIDER.code,
    corpName: OUTSIDER.name,
    reportNm: '주요사항보고서(회사합병결정)',
    rceptDt: '2026-02-12',
    createdAt: agoMin(10),
  });
});

test('알림함: 종료된 관심 회사에만 배지가 있고 이력 없는 회사·현재 관심 회사에는 없다', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByTestId('alert-item')).toHaveCount(3);
  await expect(item(page, ids.former).getByText(BADGE)).toBeVisible();
  await expect(item(page, ids.never).getByText(OUTSIDER.name, { exact: true })).toBeVisible();
  await expect(item(page, ids.never).getByText(BADGE)).toHaveCount(0);
  await expect(item(page, ids.member).getByText(BADGE)).toHaveCount(0);
  // 화면 전체에서도 배지는 정확히 한 번
  await expect(page.getByText(BADGE, { exact: true })).toHaveCount(1);
});

test('공시 상세: 종료된 관심 회사에만 배지가 있다', async ({ page }) => {
  const detail = page.getByTestId('filing-detail');
  await page.goto(`/filings/${ids.former}`);
  await expect(detail.getByText(BADGE)).toBeVisible();
  await page.goto(`/filings/${ids.never}`);
  await expect(detail).toBeVisible();
  await expect(detail.getByText(BADGE)).toHaveCount(0);
  await page.goto(`/filings/${ids.member}`);
  await expect(detail).toBeVisible();
  await expect(detail.getByText(BADGE)).toHaveCount(0);
});

test('피드: former=1 에도 이력 없는 회사는 나오지 않고 종료된 회사에만 배지가 있다 (결과 불변)', async ({
  page,
}) => {
  await page.goto('/feed?former=1');
  await expect(page.getByText(OUTSIDER.name, { exact: true })).toHaveCount(0);
  await expect(page.getByText(BADGE, { exact: true }).first()).toBeVisible();
  await page.goto('/feed');
  await expect(page.getByText(BADGE, { exact: true })).toHaveCount(0);
});

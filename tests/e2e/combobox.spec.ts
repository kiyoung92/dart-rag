// M1 이월: 회사 검색 콤보박스를 마우스 클릭으로 선택한다 (브라우저 QA 에서는 확장 프로그램 오버레이 때문에 확인하지 못했던 동작).
// 실제 마우스 좌표 클릭(page.mouse)과 요소 클릭 모두를 검사한다.
import { expect, test } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { createTestDb } from '../support/db';
import { expectResultDialog, loginViaUi } from './support/ui';

const { db, close } = createTestDb({ max: 2 });

test.beforeEach(async ({ page }) => {
  await db.execute(
    sql`TRUNCATE TABLE workspace_member, jobs, admin_session, login_attempt RESTART IDENTITY CASCADE`,
  );
  await loginViaUi(page);
});
test.afterAll(async () => close());

const combo = (page: import('@playwright/test').Page) =>
  page.getByRole('combobox', { name: '회사명 또는 종목코드' });

test.describe('회사 검색 콤보박스: 마우스 선택', () => {
  test('두 번째 옵션을 실제 마우스 좌표로 클릭하면 그 회사가 선택되고 목록이 닫힌다', async ({
    page,
  }) => {
    await combo(page).fill('후보회사');
    const options = page.getByRole('option');
    await expect(options.nth(1)).toBeVisible();
    const target = options.nth(1);
    const name = /후보회사\d+/.exec((await target.textContent()) ?? '')![0];
    const box = (await target.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);

    const selected = page.getByRole('group', { name: '선택한 회사' });
    await expect(selected).toBeVisible();
    await expect(selected).toContainText(name);
    await expect(page.getByRole('listbox')).toHaveCount(0);
    await expect(combo(page)).toHaveAttribute('aria-expanded', 'false');
  });

  test('옵션에 마우스를 올리면 강조되고, 클릭하면 선택된다 (입력창이 블러되어도 목록이 먼저 닫히지 않는다)', async ({
    page,
  }) => {
    await combo(page).fill('엘앤에프');
    const option = page.getByRole('option').filter({ hasText: '엘앤에프' }).first();
    await expect(option).toBeVisible();
    await option.hover();
    await option.click();
    await expect(page.getByRole('group', { name: '선택한 회사' })).toContainText('엘앤에프');
  });

  test('마우스로 선택한 뒤 관심 회사로 추가할 수 있다 (마우스만 사용)', async ({ page }) => {
    await combo(page).fill('066970');
    await page.getByRole('option').filter({ hasText: '엘앤에프' }).first().click();
    await page.getByRole('button', { name: '관심 회사로 추가' }).click();
    await expectResultDialog(page, '완료', '관심 회사로 추가했습니다: 엘앤에프', {
      title: '관심 회사 추가',
    });
  });

  test('WL13: 이미 관심 회사인 회사는 목록 옵션과 선택 패널에 "관심 회사" 배지가 보이고, 아닌 회사에는 없다', async ({
    page,
  }) => {
    await combo(page).fill('066970');
    await page.getByRole('option').filter({ hasText: '엘앤에프' }).first().click();
    await page.getByRole('button', { name: '관심 회사로 추가' }).click();
    await expectResultDialog(page, '완료', '관심 회사로 추가했습니다: 엘앤에프');

    await combo(page).fill('엘앤에프');
    const watched = page.getByRole('option').filter({ hasText: '066970' }).first();
    await expect(watched).toBeVisible();
    await expect(watched.getByText('관심 회사', { exact: true })).toBeVisible();
    const other = page.getByRole('option').filter({ hasText: '엘앤에프플러스' }).first();
    await expect(other).toBeVisible();
    await expect(other.getByText('관심 회사', { exact: true })).toHaveCount(0);

    await watched.click();
    const panel = page.getByRole('group', { name: '선택한 회사' });
    await expect(panel.getByText('관심 회사', { exact: true })).toBeVisible();
    // 예전 상태 용어가 선택 패널에 남지 않는다
    await expect(panel).not.toContainText(/현재 (우리 회사|경쟁사)/);
  });

  test('검색창 바깥을 클릭하면 목록이 닫히고 선택은 일어나지 않는다', async ({ page }) => {
    await combo(page).fill('후보회사');
    await expect(page.getByRole('option').first()).toBeVisible();
    await page.getByRole('heading', { name: '설정', level: 1 }).click();
    await expect(page.getByRole('listbox')).toHaveCount(0);
    await expect(page.getByRole('group', { name: '선택한 회사' })).toHaveCount(0);
  });
});

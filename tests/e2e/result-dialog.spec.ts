// F4: 동작 결과 모달(ResultDialog, 네이티브 <dialog> + showModal).
// 열림/수준 라벨/설명, 확인 버튼 포커스, Esc 로 닫기, 포커스 복원, 375px 에 맞는 크기, window.alert/confirm/prompt 미사용.
import { expect, test, type Page } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { createTestDb } from '../support/db';
import { loginViaUi } from './support/ui';

const { db, close } = createTestDb({ max: 2 });

/** 브라우저 기본 대화상자(alert/confirm/prompt/beforeunload) 발생 횟수 */
let nativeDialogs: string[] = [];

test.beforeEach(async ({ page }) => {
  nativeDialogs = [];
  page.on('dialog', async (d) => {
    nativeDialogs.push(`${d.type()}: ${d.message()}`);
    await d.dismiss();
  });
  await db.execute(
    sql`TRUNCATE TABLE workspace_member, jobs, admin_session, login_attempt RESTART IDENTITY CASCADE`,
  );
  await loginViaUi(page);
});
test.afterEach(() => {
  expect(nativeDialogs).toEqual([]);
});
test.afterAll(async () => close());

const syncButton = (page: Page) => page.getByRole('button', { name: '마스터 동기화 실행' });

test.describe('결과 대화상자', () => {
  test('동작 결과가 모달로 열린다: 수준 라벨+제목이 이름, 본문이 설명, 확인 버튼에 포커스', async ({
    page,
  }) => {
    await syncButton(page).click();
    const dialog = page.getByRole('dialog', { name: /^완료 회사 마스터 동기화/ });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('완료', { exact: true })).toBeVisible(); // 색뿐 아니라 텍스트 라벨
    await expect(
      dialog.getByRole('heading', { level: 2, name: '회사 마스터 동기화' }),
    ).toBeVisible();
    await expect(dialog).toContainText('회사 마스터 동기화 작업을 등록했습니다');
    await expect(dialog).toHaveAccessibleDescription(/회사 마스터 동기화 작업을 등록했습니다/);
    await expect(dialog.getByRole('button', { name: '확인' })).toBeFocused();
    // 모달이므로 :modal 이고 안에 role=alert 는 없다
    expect(await dialog.evaluate((el) => el.matches(':modal'))).toBe(true);
    await expect(dialog.getByRole('alert')).toHaveCount(0);
  });

  test('Esc 로 닫히고 포커스가 동작을 시작한 버튼으로 돌아온다', async ({ page }) => {
    await syncButton(page).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(syncButton(page)).toBeFocused();
  });

  test('확인 버튼으로 닫으면 포커스가 버튼으로 돌아오고, 오류 대화상자도 같다', async ({
    page,
  }) => {
    await syncButton(page).click();
    await page.getByRole('dialog').getByRole('button', { name: '확인' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(syncButton(page)).toBeFocused();

    // 이미 대기 중 → 오류 (수준 라벨 "오류")
    await syncButton(page).click();
    const err = page.getByRole('dialog', { name: /^오류/ });
    await expect(err).toBeVisible();
    await expect(err.getByText('오류', { exact: true })).toBeVisible();
    await expect(err).toContainText('이미 대기 중이거나 실행 중');
    await expect(err.getByRole('button', { name: '확인' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(syncButton(page)).toBeFocused();
  });

  test('키보드만으로 버튼 실행 → 모달 확인(Enter) → 포커스 복원', async ({ page }) => {
    await syncButton(page).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Enter'); // 확인 버튼에 포커스가 있다
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(syncButton(page)).toBeFocused();
  });

  test('모달이 열려 있는 동안 Tab/Shift+Tab 으로 페이지의 다른 컨트롤에 포커스가 가지 않는다', async ({
    page,
  }) => {
    await syncButton(page).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    // 브라우저 UI 로 빠져나가면 activeElement 는 body 가 되지만, 대화상자 밖 페이지 요소가 포커스를 받으면 안 된다
    const insideOrNone = () =>
      page.evaluate(() => {
        const el = document.activeElement;
        return el === null || el === document.body || el.closest('dialog') !== null;
      });
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press('Tab');
      expect(await insideOrNone()).toBe(true);
    }
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press('Shift+Tab');
      expect(await insideOrNone()).toBe(true);
    }
    await expect(syncButton(page)).not.toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('데모 구성: 결과 모달 + 인라인 상세 목록은 그대로, 닫은 뒤 포커스 복원', async ({
    page,
  }) => {
    await page.getByRole('button', { name: '데모 구성 적용' }).click();
    const dialog = page.getByRole('dialog', { name: /^완료 데모 워크스페이스/ });
    await expect(dialog).toContainText('데모 워크스페이스를 구성했습니다: 6곳 등록, 0곳 미확인');
    await dialog.getByRole('button', { name: '확인' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByText('엘앤에프').first()).toBeVisible();
  });

  test('동작 버튼이 사라져도(선택 해제) 닫은 뒤 포커스가 body 로 빠지지 않고 페이지 안의 컨트롤로 간다', async ({
    page,
  }) => {
    const combo = page.getByRole('combobox', { name: '회사명 또는 종목코드' });
    await combo.fill('200000');
    await page.getByRole('option').filter({ hasText: '후보회사1' }).first().click();
    await page.getByRole('button', { name: '관심 회사로 추가' }).click();
    await page.getByRole('dialog').getByRole('button', { name: '확인' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // 새로고침(router.refresh)이 끝난 뒤 포커스가 정해지므로 잠시 기다린다
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.tagName ?? 'NONE'), { timeout: 5000 })
      .not.toMatch(/^(BODY|NONE)$/);
  });

  test('WL12: 대량보유 알림 토글 결과도 모달로 알리고 닫으면 토글 버튼으로 포커스가 돌아온다 (ADR-029)', async ({
    page,
  }) => {
    await page.request.post('/api/admin/workspace/companies', {
      headers: { 'x-requested-with': 'fetch' },
      data: { corpCode: '00398701' },
    });
    await page.reload();
    const toggle = page.getByRole('button', { name: '엘앤에프 대량보유 알림' });
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await toggle.click();
    const dialog = page.getByRole('dialog', { name: /^완료 대량보유 알림 설정/ });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('엘앤에프의 대량보유(5%) 보고 알림을 켰습니다');
    await dialog.getByRole('button', { name: '확인' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(toggle).toBeFocused();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  });

  test('WL12: 제외 확인 후 카드가 사라져도 포커스가 body 로 빠지지 않는다', async ({ page }) => {
    await page.request.post('/api/admin/workspace/companies', {
      headers: { 'x-requested-with': 'fetch' },
      data: { corpCode: '00398701' },
    });
    await page.reload();
    await page.getByRole('button', { name: '엘앤에프 관심 회사에서 제외', exact: true }).click();
    await page.getByRole('button', { name: '엘앤에프 관심 회사에서 제외 확인' }).click();
    const dialog = page.getByRole('dialog', { name: /^완료 관심 회사 제외/ });
    await expect(dialog).toContainText('관심 회사에서 제외했습니다: 엘앤에프');
    await dialog.getByRole('button', { name: '확인' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.tagName ?? 'NONE'), { timeout: 5000 })
      .not.toMatch(/^(BODY|NONE)$/);
  });

  test('뷰포트 안에 들어가고(가로 스크롤 없음) 긴 메시지도 잘리지 않는다', async ({ page }) => {
    await syncButton(page).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    const vp = page.viewportSize()!;
    const box = (await dialog.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(vp.width);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(vp.height);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await expect(dialog.getByRole('button', { name: '확인' })).toBeInViewport();
  });

  test('로그아웃 실패는 "로그아웃" 제목의 오류 모달로 알리고 로그아웃 버튼으로 포커스를 돌려준다', async ({
    page,
  }) => {
    await page.route('**/api/auth/logout', (route) =>
      route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({
          error: { code: 'internal', message: '일시적인 오류가 발생했습니다.' },
        }),
      }),
    );
    const logout = page.getByRole('button', { name: '로그아웃' });
    await logout.click();
    const dialog = page.getByRole('dialog', { name: /^오류 로그아웃/ });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('일시적인 오류');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(logout).toBeFocused();
  });

  test('모든 결과 알림이 인라인 role=alert/status 가 아니라 모달로만 나타난다', async ({
    page,
  }) => {
    await syncButton(page).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    // 페이지 본문(대화상자 제외)에 결과 문구가 남아 있지 않다
    await expect(page.locator('main').getByText('작업을 등록했습니다')).toHaveCount(0);
  });
});

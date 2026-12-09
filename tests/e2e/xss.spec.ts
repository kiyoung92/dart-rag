// M6 XSS 교차 점검 (T2): 외부에서 오는 문자열(공시 보고서명, OpenDART 응답 메시지, Slack 오류, 수집 오류 코드)에
// <script>·이벤트 핸들러가 들어 있어도 화면은 그대로 글자로만 보여 주고 아무것도 실행하지 않는다.
import { expect, test } from '@playwright/test';
import { createTestDb } from '../support/db';
import { addAlert, addDelivery, resetAlertData, setSlackReport } from './support/alerts-data';
import { loginAsAdminApi } from './support/audit';
import { LNF, addMember, rno } from './support/feed-data';
import { resetStatusData, setHalt, setPollState } from './support/status-data';

const { db, close } = createTestDb({ max: 2 });
test.afterAll(async () => {
  await resetStatusData(db);
  await resetAlertData(db);
  await close();
});

const XSS =
  '<script>window.__xss=1</script><img src=x onerror=window.__xss=2><svg onload=window.__xss=3>';
const REPORT = `주요사항보고서(유상증자결정) ${XSS}`;

test.beforeEach(async () => {
  await resetStatusData(db);
  await addMember(db, LNF.code);
  await setHalt(db, { reason: 'config_error', dartStatus: '010', dartMessage: `응답 ${XSS}` });
  await setPollState(db, LNF.code, { errorClass: `dart_${XSS}`, dartStatus: '020', failures: 1 });
  await setSlackReport(db, { enabled: true });
  const id = await addAlert(db, {
    rceptNo: rno('2026-02-11', 1),
    corpCode: LNF.code,
    corpName: LNF.name,
    reportNm: REPORT,
    rceptDt: '2026-02-11',
    createdAt: new Date(Date.now() - 60_000),
  });
  await addDelivery(db, id, {
    status: 'failed',
    lastError: `http_404:${XSS}`,
    updatedAt: new Date(),
  });
});

for (const path of ['/status', '/', '/feed']) {
  test(`${path}: 주입한 문자열이 실행되지 않고 요소로 만들어지지 않는다 (관리자)`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await loginAsAdminApi(page);
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    expect(
      await page.evaluate(() => (window as unknown as { __xss?: number }).__xss),
    ).toBeUndefined();
    // 본문 영역에 주입된 요소가 없다 (Next 자체 스크립트는 body 의 script 로 있으나 data-xss 류가 아니다)
    expect(await page.locator('main img[src="x"], main svg[onload], main [onerror]').count()).toBe(
      0,
    );
    expect(await page.locator('main script').count()).toBe(0);
    expect(errors).toEqual([]);
  });
}

test('/status(관리자): 응답 메시지·오류 문구가 글자 그대로 보인다', async ({ page }) => {
  await loginAsAdminApi(page);
  await page.goto('/status');
  await expect(page.getByTestId('halt-dart-message')).toContainText(
    '<script>window.__xss=1</script>',
  );
  await expect(page.getByTestId('slack-issue').first()).toContainText('<script>');
});

test('/(방문자): 보고서명의 태그가 글자로만 보인다', async ({ page }) => {
  await page.goto('/feed');
  await page.waitForLoadState('networkidle');
  expect(
    await page.evaluate(() => (window as unknown as { __xss?: number }).__xss),
  ).toBeUndefined();
  await expect(page.getByText('<script>window.__xss=1</script>').first()).toBeVisible();
});

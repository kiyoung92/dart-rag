// M6 전 화면 반응형 점검 (T2): 375px(모바일)과 1280px(데스크톱)에서 모든 화면 × (방문자/관리자)에
// 페이지 수준 가로 스크롤이 없고, 가로로 잘리는 본문이 없는지 확인한다. 긴 보고서명·긴 오류 메시지·11개 회사를 시드한다.
import { test } from '@playwright/test';
import { createTestDb } from '../support/db';
import { resetAlertData } from './support/alerts-data';
import { becomeVisitor, expectNoHorizontalScroll, loginAsAdminApi } from './support/audit';
import { matrixCells, seedMatrix, type MatrixData } from './support/matrix';
import { resetStatusData } from './support/status-data';

const { db, close } = createTestDb({ max: 2 });
let data: MatrixData;

test.beforeAll(async () => {
  data = await seedMatrix(db, { halt: true, stale: true });
});
test.afterAll(async () => {
  await resetStatusData(db);
  await resetAlertData(db);
  await close();
});

for (const width of [375, 1280]) {
  test(`가로 스크롤 없음 @${width}px (전 화면 × 방문자/관리자)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    for (const audience of ['visitor', 'admin'] as const) {
      await becomeVisitor(page);
      if (audience === 'admin') await loginAsAdminApi(page);
      for (const { page: p, audience: a } of matrixCells(data.pages)) {
        if (a !== audience) continue;
        await page.goto(p.path);
        await page.locator(p.ready).first().waitFor({ state: 'visible' });
        await expectNoHorizontalScroll(page, `[${p.name} / ${audience} / ${width}px]`);
      }
    }
  });
}

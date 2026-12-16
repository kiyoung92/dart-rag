// M6 전 화면 접근성 점검 (T2): 모든 화면 × (방문자 / 관리자)에 axe(심각·치명 0건), 키보드 탭 순서·포커스 표시·트랩 없음을 확인한다.
// 배너(중단 + 수집 지연)와 결과 대화상자가 열린 상태도 점검한다. 1280 / 375 프로젝트에서 모두 실행된다.
// 화면별 스펙(summary.spec 등)의 개별 점검은 그대로 두고, 여기서는 교차 점검만 한다.
import { expect, test, type Page } from '@playwright/test';
import { createTestDb } from '../support/db';
import { markAlertUnread, resetAlertData } from './support/alerts-data';
import {
  becomeVisitor,
  expectKeyboardNavigable,
  expectNoHorizontalScroll,
  expectNoSeriousAxe,
  loginAsAdminApi,
} from './support/audit';
import {
  matrixCells,
  pagesOfSuite,
  seedMatrix,
  type Audience,
  type MatrixData,
  type MatrixPage,
} from './support/matrix';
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

/**
 * 화면으로 이동해 "그려지고 안정된" 뒤에 돌려준다 (axe·키보드 점검 공용).
 * 관리자가 안 읽은 알림의 상세를 열면 MarkReadOnView 가 마운트 직후 읽음 POST → 목록 갱신 이벤트 → router.refresh()(RSC 재요청)를
 * 비동기로 일으킨다. 이 갱신이 끝나기 전에 점검하면 화면이 다시 그려지는 도중의 상태를 보게 되어 결과가 흔들린다.
 * 그래서 이런 화면은 매 방문마다 안 읽음으로 되돌린 뒤 방문하고, 읽음 응답(204)과 RSC 갱신 응답, 네트워크 유휴를 모두 기다린다.
 * 점검 규칙·임계값은 그대로이며 재시도로 위반을 가리지 않는다.
 */
async function gotoCell(page: Page, p: MatrixPage, audience: Audience): Promise<void> {
  const settles = audience === 'admin' && p.marksReadOnView === true;
  if (!settles) {
    await page.goto(p.path);
    await page.locator(p.ready).first().waitFor({ state: 'visible' });
    return;
  }
  await markAlertUnread(db, data.detailAlertId);
  // 응답 대기는 이동 전에 등록해야 놓치지 않는다
  const readDone = page.waitForResponse(
    (r) =>
      r.request().method() === 'POST' &&
      /^\/api\/admin\/alerts\/\d+\/read$/.test(new URL(r.url()).pathname),
  );
  const refreshDone = page.waitForResponse((r) => {
    const h = r.request().headers();
    return new URL(r.url()).pathname === p.path && h['rsc'] === '1' && !h['next-router-prefetch'];
  });
  await page.goto(p.path);
  await page.locator(p.ready).first().waitFor({ state: 'visible' });
  expect((await readDone).status(), '자동 읽음 응답').toBe(204);
  // 헤더만이 아니라 본문까지 받은 뒤(새로고침 반영 완료) 검사한다
  await (await refreshDone).finished();
  await page.waitForLoadState('networkidle');
  await page.locator(p.ready).first().waitFor({ state: 'visible' });
}

test.describe('전 화면 × 방문자/관리자', () => {
  // 화면 목록은 시드 후에야 알 수 있으므로 테스트 안에서 반복한다
  test('axe: 심각·치명 위반 0건, 가로 스크롤 없음 (배너 표시 상태)', async ({ page }) => {
    // 한 테스트에서 전 화면 × 방문자/관리자를 돈다. 화면이 늘어(P4-M1 /status 지분 섹션) 평소 소요가
    // 기본 30초에 닿으므로 제한만 늘린다 (검사 항목·기준은 그대로)
    test.setTimeout(90_000);
    for (const audience of ['visitor', 'admin'] as const) {
      await becomeVisitor(page);
      if (audience === 'admin') await loginAsAdminApi(page);
      for (const { page: p, audience: a } of matrixCells(pagesOfSuite(data.pages, undefined))) {
        if (a !== audience) continue;
        const label = `[${p.name} / ${audience}]`;
        await gotoCell(page, p, audience);
        // 스트리밍 메타데이터(제목)가 반영된 뒤 점검한다 (document-title 오탐 방지)
        await expect(page).toHaveTitle(/.+/);
        // 중단·수집 지연 배너가 있는 상태에서 점검한다 (404 는 배너 없이도 레이아웃은 같다)
        await expectNoSeriousAxe(page, label);
        await expectNoHorizontalScroll(page, label);
      }
    }
  });

  test('키보드: Tab 순서가 DOM 순서와 같고 포커스 표시가 있으며 트랩이 없다', async ({ page }) => {
    for (const audience of ['visitor', 'admin'] as const) {
      await becomeVisitor(page);
      if (audience === 'admin') await loginAsAdminApi(page);
      for (const { page: p, audience: a } of matrixCells(pagesOfSuite(data.pages, undefined))) {
        if (a !== audience) continue;
        await gotoCell(page, p, audience);
        await expectKeyboardNavigable(page, `[${p.name} / ${audience}]`);
      }
    }
  });
});

// P4-M2: 지분 화면은 전 화면 점검(제한 90초)을 늘리지 않도록 별도 테스트로 점검한다 (점검 항목·기준은 같다)
test.describe('지분 화면 × 방문자/관리자', () => {
  test('axe: 심각·치명 위반 0건, 가로 스크롤 없음', async ({ page }) => {
    for (const audience of ['visitor', 'admin'] as const) {
      await becomeVisitor(page);
      if (audience === 'admin') await loginAsAdminApi(page);
      for (const { page: p, audience: a } of matrixCells(pagesOfSuite(data.pages, 'ownership'))) {
        if (a !== audience) continue;
        const label = `[${p.name} / ${audience}]`;
        await gotoCell(page, p, audience);
        await expect(page).toHaveTitle(/.+/);
        await expectNoSeriousAxe(page, label);
        await expectNoHorizontalScroll(page, label);
      }
    }
  });

  test('키보드: Tab 순서가 DOM 순서와 같고 포커스 표시가 있으며 트랩이 없다', async ({ page }) => {
    for (const audience of ['visitor', 'admin'] as const) {
      await becomeVisitor(page);
      if (audience === 'admin') await loginAsAdminApi(page);
      for (const { page: p, audience: a } of matrixCells(pagesOfSuite(data.pages, 'ownership'))) {
        if (a !== audience) continue;
        await gotoCell(page, p, audience);
        await expectKeyboardNavigable(page, `[${p.name} / ${audience}]`);
      }
    }
  });
});

test.describe('상태 화면 동적 상태', () => {
  test('결과 대화상자(오류)가 열린 상태도 axe 위반이 없고 Tab 이 대화상자 안에 머문다', async ({
    page,
  }) => {
    await loginAsAdminApi(page);
    await page.goto('/status');
    // config_error 중단 상태이므로 지금 폴링은 423 오류 대화상자를 연다
    await page.getByTestId('admin-run-now').click();
    const dialog = page.getByRole('dialog', { name: /^오류/ });
    await expect(dialog).toBeVisible();
    await expectNoSeriousAxe(page, '[결과 대화상자]');
    // 네이티브 모달 대화상자: 바깥 내용은 inert 라서 Tab 이 페이지의 다른 요소로 가지 않는다
    // (포커스는 대화상자 안에 있거나, 순환 끝에서 브라우저 UI 로 나가 body 가 된다)
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('Tab');
      const where = await page.evaluate(() => {
        const el = document.activeElement;
        if (!el || el === document.body) return 'browser';
        return el.closest('dialog') !== null ? 'dialog' : `outside:${el.tagName}`;
      });
      expect(['dialog', 'browser'], `Tab ${i + 1}번째 포커스 위치: ${where}`).toContain(where);
    }
    // 포커스가 브라우저 UI 로 나갔더라도 Esc 로 닫으면 호출한 버튼으로 돌아온다
    await page
      .locator('dialog[open]')
      .focus()
      .catch(() => {});
    await dialog.getByRole('button', { name: '확인' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByTestId('admin-run-now')).toBeFocused();
  });

  test('관리자 상태 화면: 관리 작업 섹션 제목이 h2 이고 제목 단계가 건너뛰지 않는다', async ({
    page,
  }) => {
    await loginAsAdminApi(page);
    await page.goto('/status');
    const levels = await page.evaluate(() =>
      Array.from(document.querySelectorAll('h1,h2,h3,h4')).map((h) => Number(h.tagName[1])),
    );
    expect(levels[0]).toBe(1);
    for (let i = 1; i < levels.length; i++) {
      expect(
        levels[i]! - levels[i - 1]!,
        `제목 단계 점프 (${levels.join(',')})`,
      ).toBeLessThanOrEqual(1);
    }
    await expect(page.getByRole('heading', { name: '관리 작업', level: 2 })).toBeVisible();
  });
});

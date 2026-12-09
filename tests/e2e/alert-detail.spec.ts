// M4 E2E: 공시 상세 /filings/{rcept_no} (M4-13, M4-14, M4-18) — 저장된 모든 공시, 정정·원본 링크, 알림 상태,
// 관리자 자동 읽음(요청 1회) / 방문자 무변경, 요약 행이 없으면 요약 섹션 없음(M5 P3), 404, 1280 / 375 레이아웃.
// 데이터는 테스트 DB 에 직접 시드한다 (실제 OpenDART·Slack 호출 없음).
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { createTestDb } from '../support/db';
import { addAlert, alertReadAt, resetAlertData, unreadCountInDb } from './support/alerts-data';
import { ECO_BM, FORMER, LNF, POSCO, addFiling, addMember, rno } from './support/feed-data';
import { loginViaUi } from './support/ui';

const { db, close } = createTestDb({ max: 2 });

test.afterAll(async () => {
  await resetAlertData(db);
  await close();
});

const MIN = 60_000;
const VIEWER = 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=';
const READ_AT = new Date('2031-05-06T07:08:09.000Z');
const XSS_TITLE = '<img src=x onerror=window.__xss=1>주요사항보고서(회사합병결정)';
const ids = {
  orig: rno('2026-02-10', 1), // 알림 있음, 안 읽음 (정정의 저장된 원본)
  amend: rno('2026-02-12', 1), // 원본이 저장된 정정, 알림 있음
  orphan: rno('2026-02-13', 1), // 원본이 저장되지 않은 정정, 알림 없음
  plain: rno('2026-02-11', 1), // 알림 대상 아님 (IR)
  read: rno('2026-02-09', 1), // 이미 읽은 알림 (5% 대량보유)
  former: rno('2026-01-05', 1), // 이전 관심 회사
  xss: rno('2026-02-14', 1),
};
const agoMin = (m: number) => new Date(Date.now() - m * MIN);
const detail = (page: Page) => page.getByTestId('filing-detail');
const readState = (page: Page) => page.getByTestId('filing-read-state');
const badge = (page: Page) => page.getByTestId('unread-badge');

/** /api/admin/alerts/{id}/read POST 를 센다 */
function countReadPosts(page: Page) {
  const urls: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && /\/api\/admin\/alerts\/\d+\/read$/.test(r.url()))
      urls.push(r.url());
  });
  return urls;
}

async function seed() {
  await resetAlertData(db);
  await addMember(db, LNF.code, { largeHoldingAlert: true });
  await addMember(db, ECO_BM.code, { largeHoldingAlert: true });
  await addMember(db, POSCO.code);
  await addMember(db, FORMER.code, { ended: true });
  const origAlert = await addAlert(db, {
    rceptNo: ids.orig,
    corpCode: LNF.code,
    corpName: LNF.name,
    reportNm: '주요사항보고서(유상증자결정)',
    rceptDt: '2026-02-10',
    createdAt: agoMin(50),
    flrNm: '엘앤에프',
  });
  const amendAlert = await addAlert(db, {
    rceptNo: ids.amend,
    corpCode: LNF.code,
    corpName: LNF.name,
    reportNm: '[기재정정]주요사항보고서(유상증자결정)              (정정 안내)',
    rceptDt: '2026-02-12',
    createdAt: agoMin(40),
    originalRceptNo: ids.orig,
  });
  await addFiling(db, {
    rceptNo: ids.orphan,
    corpCode: LNF.code,
    corpName: LNF.name,
    reportNm: '[기재정정]주요사항보고서(회사합병결정)',
    rceptDt: '2026-02-13',
    originalRceptNo: '20250101000001',
  });
  await addFiling(db, {
    rceptNo: ids.plain,
    corpCode: LNF.code,
    corpName: LNF.name,
    reportNm: '기업설명회(IR)개최',
    rceptDt: '2026-02-11',
  });
  const readAlert = await addAlert(db, {
    rceptNo: ids.read,
    corpCode: ECO_BM.code,
    corpName: ECO_BM.name,
    reportNm: '주식등의대량보유상황보고서(일반)',
    rceptDt: '2026-02-09',
    createdAt: agoMin(30),
    readAt: READ_AT,
    flrNm: '국민연금공단',
  });
  const formerAlert = await addAlert(db, {
    rceptNo: ids.former,
    corpCode: FORMER.code,
    corpName: FORMER.name,
    reportNm: '주요사항보고서(감자결정)',
    rceptDt: '2026-01-05',
    createdAt: agoMin(20),
  });
  const xssAlert = await addAlert(db, {
    rceptNo: ids.xss,
    corpCode: POSCO.code,
    corpName: POSCO.name,
    reportNm: XSS_TITLE,
    rceptDt: '2026-02-14',
    createdAt: agoMin(10),
  });
  return { origAlert, amendAlert, readAlert, formerAlert, xssAlert };
}

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, '가로 스크롤 폭').toBeLessThanOrEqual(0);
}

test.describe('방문자 (M4-13, M4-14)', () => {
  let seeded: Awaited<ReturnType<typeof seed>>;
  test.beforeEach(async () => {
    seeded = await seed();
  });

  test('알림이 있는 공시: 회사·구분·제목·접수일·제출인·접수번호·DART 링크·알림 생성 시각이 보인다', async ({
    page,
  }) => {
    await page.goto(`/filings/${ids.orig}`);
    await expect(detail(page)).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      '주요사항보고서(유상증자결정)',
    );
    await expect(page).toHaveTitle(/주요사항보고서\(유상증자결정\)/);
    await expect(detail(page).getByText('엘앤에프').first()).toBeVisible();
    await expect(detail(page).getByRole('list', { name: '공시 구분' })).toContainText('유상증자');
    await expect(detail(page).locator('time').first()).toHaveText('2026.02.10');
    await expect(detail(page)).toContainText('제출인');
    await expect(detail(page)).toContainText('엘앤에프');
    await expect(detail(page)).toContainText(ids.orig);
    await expect(detail(page)).toContainText('알림 생성');
    await expect(detail(page)).toContainText('(KST)');
    const dart = detail(page).getByRole('link', { name: /^DART 원문 보기/ });
    await expect(dart).toHaveAttribute('href', `${VIEWER}${ids.orig}`);
    await expect(dart).toHaveAttribute('target', '_blank');
    await expect(dart).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(page.getByText('출처: 금융감독원 DART')).toBeVisible();
  });

  test('방문자 방문은 읽음 요청을 보내지 않고 DB 의 읽음 상태도 바뀌지 않는다 (M4-14)', async ({
    page,
  }) => {
    const posts = countReadPosts(page);
    await page.goto(`/filings/${ids.orig}`);
    await expect(detail(page)).toBeVisible();
    await page.waitForTimeout(500);
    expect(posts).toHaveLength(0);
    expect(await alertReadAt(db, seeded.origAlert)).toBeNull();
    expect(await unreadCountInDb(db)).toBe(4); // orig, amend, former, xss (읽은 알림 1건 제외)
  });

  test('읽음 상태 행·배지가 없고, 요약 행이 없는 공시에는 요약 섹션도 없다 (M5 P3)', async ({
    page,
  }) => {
    for (const no of [ids.orig, ids.read]) {
      await page.goto(`/filings/${no}`);
      await expect(detail(page)).toBeVisible();
      await expect(readState(page)).toHaveCount(0);
      await expect(page.getByText('읽음 상태')).toHaveCount(0);
      await expect(page.getByText('안 읽음', { exact: true })).toHaveCount(0);
      await expect(badge(page)).toHaveCount(0);
      // M5 P3: filing_summary 행이 없으면 요약 섹션을 그리지 않는다 (M4 의 "M5 전까지 숨김"을 대체)
      await expect(page.getByTestId('summary-section')).toHaveCount(0);
      await expect(page.getByRole('heading', { name: /요약|AI|summary/i })).toHaveCount(0);
      await expect(detail(page)).not.toContainText('요약');
    }
  });

  test('HTML 에 읽은 시각이 실리지 않는다', async ({ page }) => {
    const html = await (await page.request.get(`/filings/${ids.read}`)).text();
    expect(html).not.toContain('2031-05-06');
    expect(html).not.toContain(READ_AT.toISOString());
    expect(html).not.toMatch(/"readAt":\s*"/);
  });

  test('알림 대상이 아닌 저장된 공시도 상세가 열리고 "알림 대상 아님" 이 표시된다', async ({
    page,
  }) => {
    await page.goto(`/filings/${ids.plain}`);
    await expect(detail(page)).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('기업설명회(IR)개최');
    await expect(detail(page)).toContainText('알림 대상 아님');
    await expect(detail(page)).not.toContainText('알림 생성');
  });

  test('저장된 원본이 있는 정정 공시: 정정 배지와 원본 상세 링크·원본 DART 링크, 링크로 이동한다', async ({
    page,
  }) => {
    await page.goto(`/filings/${ids.amend}`);
    await expect(detail(page).getByRole('list', { name: '공시 구분' })).toContainText('정정');
    const original = detail(page)
      .getByRole('link', { name: /상세 보기/ })
      .first();
    await expect(original).toHaveAttribute('href', `/filings/${ids.orig}`);
    const origDart = detail(page).getByRole('link', { name: /^원본 DART 원문/ });
    await expect(origDart).toHaveAttribute('href', `${VIEWER}${ids.orig}`);
    await expect(origDart).toHaveAttribute('target', '_blank');
    await expect(origDart).toHaveAttribute('rel', 'noopener noreferrer');
    await original.click();
    await expect(page).toHaveURL(new RegExp(`/filings/${ids.orig}$`));
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      '주요사항보고서(유상증자결정)',
    );
  });

  test('저장되지 않은 원본의 정정 공시: 안내 문구와 원본 DART 링크만 있다', async ({ page }) => {
    await page.goto(`/filings/${ids.orphan}`);
    await expect(detail(page)).toContainText('앱에 저장되지 않은 공시');
    await expect(detail(page)).toContainText('20250101000001');
    await expect(detail(page).getByRole('link', { name: /^원본 DART 원문/ })).toHaveAttribute(
      'href',
      `${VIEWER}20250101000001`,
    );
    await expect(detail(page).locator('a[href="/filings/20250101000001"]')).toHaveCount(0);
  });

  test('이전 관심 회사의 공시에는 "이전 관심 회사" 배지가 있다', async ({ page }) => {
    await page.goto(`/filings/${ids.former}`);
    await expect(detail(page).getByText('이전 관심 회사')).toBeVisible();
  });

  test('목록으로 돌아가는 링크가 있다', async ({ page }) => {
    await page.goto(`/filings/${ids.orig}`);
    await page.getByRole('link', { name: '알림함으로' }).click();
    await expect(page).toHaveURL(/\/$/);
    await page.goto(`/filings/${ids.orig}`);
    await page.getByRole('link', { name: '공시 피드로' }).click();
    await expect(page).toHaveURL(/\/feed$/);
  });

  test('보고서명의 HTML 은 실행되지 않고 문자 그대로 보인다 (AC28)', async ({ page }) => {
    await page.goto(`/filings/${ids.xss}`);
    await expect(page.getByRole('heading', { level: 1 })).toContainText(
      '<img src=x onerror=window.__xss=1>',
    );
    expect(
      await page.evaluate(() => (window as unknown as { __xss?: number }).__xss),
    ).toBeUndefined();
    await expect(detail(page).locator('img')).toHaveCount(0);
    await expect(page).toHaveTitle(/<img src=x onerror=window\.__xss=1>/);
  });

  test('가로 스크롤이 없고 axe 심각·치명 위반이 없다', async ({ page }) => {
    for (const no of [ids.amend, ids.xss]) {
      await page.goto(`/filings/${no}`);
      await expect(detail(page)).toBeVisible();
      await expectNoHorizontalScroll(page);
      const results = await new AxeBuilder({ page }).analyze();
      const serious = results.violations.filter(
        (v) => v.impact === 'serious' || v.impact === 'critical',
      );
      expect(
        serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
      ).toEqual([]);
    }
  });
});

test.describe('404 (M4-13)', () => {
  test.beforeEach(seed);

  for (const [name, url] of [
    ['형식이 틀린 접수번호', '/filings/abc'],
    ['숫자지만 13자리', '/filings/2026021000001'],
    ['15자리', '/filings/202602100000011'],
    ['저장되지 않은 접수번호', '/filings/20260101999999'],
    ['SQL 문자 포함', "/filings/20260210000001'--"],
  ] as const) {
    test(`${name} → 404 페이지`, async ({ page }) => {
      const res = await page.goto(url);
      expect(res?.status()).toBe(404);
      await expect(page.getByRole('heading', { name: '페이지를 찾을 수 없습니다' })).toBeVisible();
      await expect(page.getByRole('link', { name: '알림함으로 이동' })).toBeVisible();
    });
  }
});

test.describe('관리자 자동 읽음 (M4-14)', () => {
  let seeded: Awaited<ReturnType<typeof seed>>;
  test.beforeEach(async ({ page }) => {
    seeded = await seed();
    await loginViaUi(page);
  });

  test('안 읽은 알림의 상세를 열면 읽음 요청이 정확히 1회 가고 화면이 "읽음" 으로 바뀌며 헤더 배지가 줄어든다', async ({
    page,
  }) => {
    // 안 읽은 알림: orig, amend, former, xss (4건)
    await page.goto('/');
    await expect(badge(page)).toHaveText('4');
    const posts = countReadPosts(page);
    await page.goto(`/filings/${ids.orig}`);
    await expect(detail(page)).toBeVisible();
    await expect(readState(page)).toContainText('읽음');
    await expect(readState(page)).not.toContainText('안 읽음');
    await expect(badge(page)).toHaveText('3');
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatch(new RegExp(`/api/admin/alerts/${seeded.origAlert}/read$`));
    expect(await alertReadAt(db, seeded.origAlert)).not.toBeNull();
    // 새로고침해도 다시 요청하지 않는다
    await page.reload();
    await expect(readState(page)).toContainText('읽음');
    await page.waitForTimeout(300);
    expect(posts).toHaveLength(1);
  });

  test('이미 읽은 알림의 상세는 요청을 보내지 않고 읽은 시각(KST)을 보여 준다', async ({
    page,
  }) => {
    const posts = countReadPosts(page);
    await page.goto(`/filings/${ids.read}`);
    await expect(readState(page)).toContainText('읽음');
    await expect(readState(page)).toContainText('(KST)');
    await page.waitForTimeout(500);
    expect(posts).toHaveLength(0);
    expect((await alertReadAt(db, seeded.readAlert))?.toISOString()).toBe(READ_AT.toISOString());
  });

  test('알림이 없는 공시의 상세는 요청도 읽음 상태 행도 없다', async ({ page }) => {
    const posts = countReadPosts(page);
    await page.goto(`/filings/${ids.plain}`);
    await expect(detail(page)).toContainText('알림 대상 아님');
    await expect(page.getByText('읽음 상태')).toHaveCount(0);
    await page.waitForTimeout(500);
    expect(posts).toHaveLength(0);
  });

  test('관리자에게는 읽지 않은 알림의 상세에서 읽음 상태 행이 "읽음" 으로 바뀐 뒤 보인다', async ({
    page,
  }) => {
    await page.goto(`/filings/${ids.former}`);
    await expect(page.getByText('읽음 상태')).toBeVisible();
    await expect(readState(page)).toContainText('읽음');
    expect(await alertReadAt(db, seeded.formerAlert)).not.toBeNull();
  });

  test('자동 읽음 요청이 거부돼도(429) 조용히 무시한다: 대화상자 없음, 알림은 안 읽음으로 남는다', async ({
    page,
  }) => {
    await page.route('**/api/admin/alerts/*/read', (route) =>
      route.fulfill({
        status: 429,
        contentType: 'application/json',
        headers: { 'retry-after': '60' },
        body: JSON.stringify({
          error: {
            code: 'rate_limited',
            message: '요청이 너무 많습니다. 잠시 후 다시 시도하세요.',
          },
        }),
      }),
    );
    await page.goto(`/filings/${ids.amend}`);
    await expect(detail(page)).toBeVisible();
    await page.waitForTimeout(800);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(readState(page)).toContainText('안 읽음');
    expect(await alertReadAt(db, seeded.amendAlert)).toBeNull();
  });

  test('알림함에서 상세 보기로 들어가 읽은 뒤 뒤로 가면 목록에서도 읽음이 반영된다', async ({
    page,
  }) => {
    await page.goto('/');
    const target = page.locator(`[data-testid="alert-item"][data-rcept-no="${ids.xss}"]`);
    await expect(target.getByText('안 읽음', { exact: true })).toBeVisible();
    await target.getByRole('link', { name: /^상세 보기/ }).click();
    await expect(readState(page)).toContainText('읽음');
    await page.goto('/');
    await expect(
      page
        .locator(`[data-testid="alert-item"][data-rcept-no="${ids.xss}"]`)
        .getByText('안 읽음', { exact: true }),
    ).toHaveCount(0);
  });

  test('가로 스크롤이 없다 (관리자 상세)', async ({ page }) => {
    await page.goto(`/filings/${ids.amend}`);
    await expect(readState(page)).toContainText('읽음');
    await expectNoHorizontalScroll(page);
  });
});

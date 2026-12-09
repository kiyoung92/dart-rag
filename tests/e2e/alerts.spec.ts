// M4 E2E: 알림함 / (M4-10, M4-11, M4-12, M4-15, M4-18) — 방문자와 관리자, 읽음 처리, 헤더 배지.
// 데이터는 테스트 DB 에 직접 시드한다 (실제 OpenDART·Slack 호출 없음). 1280 / 375 프로젝트에서 모두 실행된다.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { createTestDb } from '../support/db';
import {
  addAlert,
  alertReadAt,
  expireAdminSessions,
  resetAlertData,
  unreadCountInDb,
} from './support/alerts-data';
import { ECO_BM, FORMER, LNF, POSCO, addMember, rno } from './support/feed-data';
import { expectResultDialog, loginViaUi } from './support/ui';

const { db, close } = createTestDb({ max: 2 });

test.afterAll(async () => {
  await resetAlertData(db);
  await close();
});

const MIN = 60_000;
const VIEWER = 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=';
/** 읽은 시각 (방문자 응답에 절대 나타나면 안 되는 고유 값) */
const READ_AT = new Date('2031-05-06T07:08:09.000Z');
const XSS_TITLE = '<img src=x onerror=window.__xss=1>주요사항보고서(회사합병결정)';

const ids = {
  a1: rno('2026-02-10', 1), // 엘앤에프 유상증자 (안 읽음, 가장 오래됨)
  a2: rno('2026-02-12', 1), // 엘앤에프 정정 (안 읽음)
  a3: rno('2026-02-09', 1), // 에코프로비엠 5% 대량보유 (읽음)
  a4: rno('2026-01-05', 1), // 코스모신소재(이전 관심 회사) 감자 (안 읽음)
  a5: rno('2026-02-14', 1), // 포스코퓨처엠 XSS 보고서명 (안 읽음, 가장 최신)
};
/** 알림 생성 순서(오래된 → 최신)와 같은 접수번호 목록 */
const NEWEST_FIRST = [ids.a5, ids.a4, ids.a3, ids.a2, ids.a1];
const UNREAD_IDS = [ids.a5, ids.a4, ids.a2, ids.a1];

const agoMin = (m: number) => new Date(Date.now() - m * MIN);
const items = (page: Page) => page.getByTestId('alert-item');
const item = (page: Page, rceptNo: string) =>
  page.locator(`[data-testid="alert-item"][data-rcept-no="${rceptNo}"]`);
const order = (page: Page) =>
  items(page).evaluateAll((els) => els.map((e) => e.getAttribute('data-rcept-no')));
const badge = (page: Page) => page.getByTestId('unread-badge');

async function seed() {
  await resetAlertData(db);
  await addMember(db, LNF.code, { largeHoldingAlert: true });
  await addMember(db, ECO_BM.code, { largeHoldingAlert: true });
  await addMember(db, POSCO.code);
  await addMember(db, FORMER.code, { ended: true });
  const mk = (
    rceptNo: string,
    c: { code: string; name: string },
    reportNm: string,
    dt: string,
    createdMinAgo: number,
    extra: { readAt?: Date; originalRceptNo?: string; flrNm?: string } = {},
  ) =>
    addAlert(db, {
      rceptNo,
      corpCode: c.code,
      corpName: c.name,
      reportNm,
      rceptDt: dt,
      createdAt: agoMin(createdMinAgo),
      ...extra,
    });
  const a1 = await mk(ids.a1, LNF, '주요사항보고서(유상증자결정)', '2026-02-10', 50);
  const a2 = await mk(
    ids.a2,
    LNF,
    '[기재정정]주요사항보고서(유상증자결정)              (정정 안내)',
    '2026-02-12',
    40,
    { originalRceptNo: ids.a1 },
  );
  const a3 = await mk(ids.a3, ECO_BM, '주식등의대량보유상황보고서(일반)', '2026-02-09', 30, {
    readAt: READ_AT,
    flrNm: '국민연금공단',
  });
  const a4 = await mk(ids.a4, FORMER, '주요사항보고서(감자결정)', '2026-01-05', 20);
  const a5 = await mk(ids.a5, POSCO, XSS_TITLE, '2026-02-14', 10);
  return { a1, a2, a3, a4, a5 };
}

/** 가로 스크롤이 없는지 (문서가 뷰포트보다 넓지 않다) */
async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow, '가로 스크롤 폭').toBeLessThanOrEqual(0);
}

test.describe('방문자 (M4-10, M4-11)', () => {
  test.beforeEach(seed);

  test('모든 알림이 생성 시각 최신순으로 보이고 이전 관심 회사 알림에는 배지가 있다', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: '알림함', level: 1 })).toBeVisible();
    await expect(page.getByRole('list', { name: '알림 목록' })).toBeVisible();
    expect(await order(page)).toEqual(NEWEST_FIRST);
    await expect(page.getByTestId('alerts-summary')).toHaveText('총 5건 중 1–5번째');
    // M5-22: 요약 행이 없는 항목에는 요약 상태 문구가 없다 (이 시드에는 filing_summary 행이 없다)
    await expect(page.getByTestId('alert-summary-status')).toHaveCount(0);
    await expect(item(page, ids.a4).getByText('이전 관심 회사')).toBeVisible();
    for (const no of [ids.a1, ids.a2, ids.a3, ids.a5]) {
      await expect(item(page, no).getByText('이전 관심 회사')).toHaveCount(0);
    }
    await expect(page.getByText('출처: 금융감독원 DART')).toBeVisible();
  });

  test('항목에는 회사, 카테고리, 보고서명, 접수일(KST), 정정 배지, 대량보유 제출인, 두 링크가 있다', async ({
    page,
  }) => {
    await page.goto('/');
    const a2 = item(page, ids.a2);
    await expect(a2.getByText('엘앤에프', { exact: true })).toBeVisible();
    await expect(a2.getByRole('list', { name: '공시 구분' }).getByRole('listitem')).toHaveText([
      '유상증자',
      '정정',
    ]);
    await expect(a2.getByRole('heading', { level: 3 })).toContainText(
      '[기재정정]주요사항보고서(유상증자결정)',
    );
    await expect(a2.getByRole('heading', { level: 3 })).toContainText('(정정 안내)');
    expect(await a2.getByRole('heading', { level: 3 }).innerText()).not.toMatch(/ {3,}/);
    await expect(a2.locator('time').first()).toHaveText('2026.02.12');
    await expect(a2).toContainText('알림 생성');
    await expect(a2).toContainText('(KST)');
    // 5% 대량보유에는 제출인이 보이고, 다른 카테고리에는 없다
    await expect(item(page, ids.a3)).toContainText('제출인 국민연금공단');
    await expect(item(page, ids.a3).getByRole('list', { name: '공시 구분' })).toContainText(
      '5% 대량보유',
    );
    await expect(a2).not.toContainText('제출인');

    const detail = a2.getByRole('link', { name: /^상세 보기/ });
    await expect(detail).toHaveAttribute('href', `/filings/${ids.a2}`);
    const dart = a2.getByRole('link', { name: /^DART 원문/ });
    await expect(dart).toHaveAttribute('href', `${VIEWER}${ids.a2}`);
    await expect(dart).toHaveAttribute('target', '_blank');
    await expect(dart).toHaveAttribute('rel', 'noopener noreferrer');
  });

  test('"상세 보기" 링크로 공시 상세로 이동한다', async ({ page }) => {
    await page.goto('/');
    await item(page, ids.a1)
      .getByRole('link', { name: /^상세 보기/ })
      .click();
    await expect(page).toHaveURL(new RegExp(`/filings/${ids.a1}$`));
    await expect(page.getByTestId('filing-detail')).toBeVisible();
  });

  test('읽음 상태 UI 가 없다: 안 읽음 표시·읽음 버튼·안 읽음만 필터·모두 읽음·헤더 배지·개수', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(items(page)).toHaveCount(5);
    await expect(page.getByText('안 읽음', { exact: false })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /읽음/ })).toHaveCount(0);
    await expect(page.getByRole('link', { name: '안 읽음만' })).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: '알림 보기' })).toHaveCount(0);
    await expect(page.getByTestId('alerts-unread-count')).toHaveCount(0);
    await expect(badge(page)).toHaveCount(0);
    await expect(page.getByRole('img', { name: /읽지 않은 알림/ })).toHaveCount(0);
  });

  test('HTML·RSC 페이로드 어디에도 읽은 시각이나 읽지 않은 개수가 실리지 않는다', async ({
    page,
  }) => {
    const res = await page.request.get('/');
    const html = await res.text();
    expect(html).not.toContain('2031-05-06');
    expect(html).not.toContain(READ_AT.toISOString());
    expect(html).not.toMatch(/"unreadCount":\s*\d/);
    expect(html).not.toMatch(/"readAt":\s*"/);
    expect(html).not.toContain('안 읽음');
  });

  test('/?unread=1 은 정규 URL "/" 로 이동하고 전체 목록을 보여 준다', async ({ page }) => {
    await page.goto('/?unread=1');
    await expect(page).toHaveURL(/\/$/);
    expect(await order(page)).toEqual(NEWEST_FIRST);
    await page.goto('/?unread=1&page=1&junk=1');
    await expect(page).toHaveURL(/\/$/);
  });

  test('관리자 전용 API 는 방문자에게 401 이다 (개수·읽음 처리 모두)', async ({ page }) => {
    const count = await page.request.get('/api/admin/alerts/unread-count');
    expect(count.status()).toBe(401);
    const read = await page.request.post('/api/admin/alerts/1/read', {
      headers: { 'x-requested-with': 'fetch' },
    });
    expect(read.status()).toBe(401);
    expect(await unreadCountInDb(db)).toBe(4);
  });

  test('보고서명의 HTML 은 실행되지 않고 문자 그대로 보인다 (AC28)', async ({ page }) => {
    await page.goto('/');
    await expect(item(page, ids.a5).getByRole('heading', { level: 3 })).toContainText(
      '<img src=x onerror=window.__xss=1>',
    );
    expect(
      await page.evaluate(() => (window as unknown as { __xss?: number }).__xss),
    ).toBeUndefined();
    await expect(item(page, ids.a5).locator('img')).toHaveCount(0);
  });

  test('가로 스크롤이 없고 axe 심각·치명 위반이 없다 (방문자)', async ({ page }) => {
    await page.goto('/');
    await expect(items(page)).toHaveCount(5);
    await expectNoHorizontalScroll(page);
    const results = await new AxeBuilder({ page }).analyze();
    const serious = results.violations.filter(
      (v) => v.impact === 'serious' || v.impact === 'critical',
    );
    expect(
      serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
    ).toEqual([]);
  });
});

test.describe('빈 상태와 페이지네이션 (M4-10)', () => {
  test('알림이 없으면 안내 문구와 피드 링크를 보여 준다', async ({ page }) => {
    await resetAlertData(db);
    await page.goto('/');
    await expect(page.getByText('아직 알림이 없습니다.')).toBeVisible();
    await expect(page.getByTestId('alerts-summary')).toHaveText('총 0건');
    await expect(items(page)).toHaveCount(0);
    await expect(page.getByRole('link', { name: '공시 피드' }).first()).toBeVisible();
  });

  test('120건: 50건씩 3페이지, 2페이지 요약과 페이지 링크, 범위를 넘는 페이지 안내', async ({
    page,
  }) => {
    await resetAlertData(db);
    await addMember(db, LNF.code);
    for (let i = 1; i <= 120; i++) {
      await addAlert(db, {
        rceptNo: rno('2026-02-10', i),
        corpCode: LNF.code,
        corpName: LNF.name,
        reportNm: '주요사항보고서(유상증자결정)',
        rceptDt: '2026-02-10',
        createdAt: agoMin(200 - i), // i 가 클수록 최신
      });
    }
    await page.goto('/');
    await expect(items(page)).toHaveCount(50);
    await expect(page.getByTestId('alerts-summary')).toHaveText('총 120건 중 1–50번째');
    expect((await order(page))[0]).toBe(rno('2026-02-10', 120));
    await page.goto('/?page=3');
    await expect(items(page)).toHaveCount(20);
    await expect(page.getByTestId('alerts-summary')).toHaveText('총 120건 중 101–120번째');
    await page.goto('/?page=2');
    await expect(page.getByTestId('alerts-summary')).toHaveText('총 120건 중 51–100번째');
    await page.goto('/?page=9');
    await expect(items(page)).toHaveCount(0);
    await expect(page.getByRole('link', { name: /마지막 페이지/ })).toBeVisible();
  });
});

test.describe('관리자 (M4-12, M4-15)', () => {
  test.beforeEach(async ({ page }) => {
    await seed();
    await loginViaUi(page);
    await page.goto('/');
    await expect(items(page)).toHaveCount(5);
  });

  test('안 읽은 알림에는 "안 읽음" 배지와 "읽음" 버튼, 읽은 알림에는 없다. 개수와 헤더 배지가 일치한다', async ({
    page,
  }) => {
    for (const no of UNREAD_IDS) {
      await expect(item(page, no).getByText('안 읽음', { exact: true })).toBeVisible();
      await expect(item(page, no).getByRole('button', { name: /^읽음/ })).toBeVisible();
    }
    await expect(item(page, ids.a3).getByText('안 읽음', { exact: true })).toHaveCount(0);
    await expect(item(page, ids.a3).getByRole('button', { name: /^읽음/ })).toHaveCount(0);
    await expect(page.getByTestId('alerts-unread-count')).toHaveText('안 읽은 알림 4건');
    await expect(badge(page)).toHaveText('4');
    await expect(page.getByRole('img', { name: '읽지 않은 알림 4건' })).toBeVisible();
    await expect(page.getByRole('link', { name: /알림함/ }).first()).toContainText('4');
  });

  test('"안 읽음만" 필터: URL 에 보존되고 읽지 않은 알림만(이전 관심 회사 포함) 보인다', async ({
    page,
  }) => {
    await page.getByRole('link', { name: '안 읽음만' }).click();
    await expect(page).toHaveURL(/\/\?unread=1$/);
    expect(await order(page)).toEqual(UNREAD_IDS);
    await expect(page.getByTestId('alerts-summary')).toHaveText('총 4건 중 1–4번째');
    await expect(page.getByRole('link', { name: '안 읽음만' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(item(page, ids.a3)).toHaveCount(0);
    // 새로고침해도 유지
    await page.reload();
    expect(await order(page)).toEqual(UNREAD_IDS);
    // 전체로 돌아가기
    await page.getByRole('link', { name: '전체', exact: true }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(items(page)).toHaveCount(5);
  });

  test('"안 읽음만" 에 읽지 않은 알림이 없으면 빈 상태 안내가 나온다', async ({ page }) => {
    await page.getByRole('button', { name: '모두 읽음' }).click();
    await expectResultDialog(page, '완료', '4건을 읽음 처리했습니다.', { focus: 'none' });
    await page.goto('/?unread=1');
    await expect(page.getByText('안 읽은 알림이 없습니다.')).toBeVisible();
    await expect(page.getByRole('link', { name: '전체 알림 보기' })).toBeVisible();
  });

  test('항목의 "읽음" 버튼: 요청 1회, 대화상자 없이 표시가 사라지고 배지가 줄며 새로고침해도 유지된다', async ({
    page,
  }) => {
    const reads: string[] = [];
    page.on('request', (r) => {
      if (r.method() === 'POST' && /\/api\/admin\/alerts\/\d+\/read$/.test(r.url()))
        reads.push(r.url());
    });
    const target = item(page, ids.a1);
    const alertId = Number(await target.getAttribute('data-alert-id'));
    await target.getByRole('button', { name: /^읽음/ }).click();
    await expect(target.getByText('안 읽음', { exact: true })).toHaveCount(0);
    await expect(target.getByRole('button', { name: /^읽음/ })).toHaveCount(0);
    await expect(page.getByTestId('alerts-unread-count')).toHaveText('안 읽은 알림 3건');
    await expect(badge(page)).toHaveText('3');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // 버튼이 사라진 뒤 같은 항목의 상세 링크로 포커스가 옮겨진다
    await expect(target.getByRole('link', { name: /^상세 보기/ })).toBeFocused();
    expect(reads).toHaveLength(1);
    expect(await alertReadAt(db, alertId)).not.toBeNull();
    await page.reload();
    await expect(item(page, ids.a1).getByText('안 읽음', { exact: true })).toHaveCount(0);
    await expect(badge(page)).toHaveText('3');
  });

  test('"안 읽음만" 보기에서 "읽음" 후 포커스: 다음 항목의 상세 링크 → 이전 항목 → 목록 제목 (사라지는 항목으로 가지 않는다)', async ({
    page,
  }) => {
    await page.goto('/?unread=1');
    expect(await order(page)).toEqual([ids.a5, ids.a4, ids.a2, ids.a1]);
    const detailLink = (no: string) => item(page, no).getByRole('link', { name: /^상세 보기/ });
    const readButton = (no: string) => item(page, no).getByRole('button', { name: /^읽음/ });
    const expectNotInBody = async () => {
      const tag = await page.evaluate(() => document.activeElement?.tagName);
      expect(tag, '포커스가 body 로 떨어지면 안 된다').not.toBe('BODY');
    };

    // 첫 항목: 다음 항목(a4)의 상세 링크로
    await readButton(ids.a5).click();
    await expect(item(page, ids.a5)).toHaveCount(0);
    await expect(detailLink(ids.a4)).toBeFocused();
    await expectNotInBody();
    await expect(page).toHaveURL(/\/\?unread=1$/);

    // 마지막 항목: 다음이 없으므로 이전 항목(a2)의 상세 링크로
    await readButton(ids.a1).click();
    await expect(item(page, ids.a1)).toHaveCount(0);
    await expect(detailLink(ids.a2)).toBeFocused();

    // 키보드(Enter)로 첫 항목(a4) 처리: 다음 항목(a2)의 상세 링크로
    const a4Button = readButton(ids.a4);
    await a4Button.focus();
    await page.keyboard.press('Enter');
    await expect(item(page, ids.a4)).toHaveCount(0);
    await expect(detailLink(ids.a2)).toBeFocused();

    // 남은 항목이 하나뿐: 목록 제목(#alerts-list-heading)으로
    await readButton(ids.a2).click();
    await expect(items(page)).toHaveCount(0);
    await expect(page.getByText('안 읽은 알림이 없습니다.')).toBeVisible();
    await expect(page.locator('#alerts-list-heading')).toBeFocused();
    await expectNotInBody();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await unreadCountInDb(db)).toBe(0);
  });

  test('키보드만으로 "읽음" 을 누를 수 있다 (포커스 + Enter)', async ({ page }) => {
    const button = item(page, ids.a2).getByRole('button', { name: /^읽음/ });
    await button.focus();
    await expect(button).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(item(page, ids.a2).getByText('안 읽음', { exact: true })).toHaveCount(0);
    await expect(badge(page)).toHaveText('3');
  });

  test('"읽음" 요청이 거부되면(429) 결과 대화상자로 오류를 알리고 알림은 안 읽음으로 남는다', async ({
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
    await item(page, ids.a1).getByRole('button', { name: /^읽음/ }).click();
    await expectResultDialog(page, '오류', '요청이 너무 많습니다', { title: '읽음 처리' });
    await expect(item(page, ids.a1).getByText('안 읽음', { exact: true })).toBeVisible();
    await expect(badge(page)).toHaveText('4');
  });

  test('"모두 읽음": 결과 대화상자에 처리 건수, 이후 표시·개수·헤더 배지가 없어지고 새로고침해도 유지된다', async ({
    page,
  }) => {
    await page.getByRole('button', { name: '모두 읽음' }).click();
    await expectResultDialog(page, '완료', '4건을 읽음 처리했습니다.', {
      title: '모두 읽음',
      focus: 'none',
    });
    await expect(page.getByTestId('alerts-unread-count')).toHaveText('안 읽은 알림 0건');
    await expect(page.getByText('안 읽음', { exact: true })).toHaveCount(0);
    await expect(badge(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: '모두 읽음' })).toBeDisabled();
    expect(await unreadCountInDb(db)).toBe(0);
    await page.reload();
    await expect(page.getByTestId('alerts-unread-count')).toHaveText('안 읽은 알림 0건');
    await expect(badge(page)).toHaveCount(0);
  });

  test('"모두 읽음" 은 화면을 연 뒤 새로 도착한 알림을 읽음 처리하지 않는다 (upToId)', async ({
    page,
  }) => {
    const late = await addAlert(db, {
      rceptNo: rno('2026-02-15', 1),
      corpCode: LNF.code,
      corpName: LNF.name,
      reportNm: '주요사항보고서(회사합병결정)',
      rceptDt: '2026-02-15',
      createdAt: new Date(),
    });
    // 화면은 새 알림이 생기기 전 상태(4건)이다
    await page.getByRole('button', { name: '모두 읽음' }).click();
    await expectResultDialog(page, '완료', '4건을 읽음 처리했습니다.', { focus: 'none' });
    expect(await alertReadAt(db, late)).toBeNull();
    await expect(page.getByTestId('alerts-unread-count')).toHaveText('안 읽은 알림 1건');
    await expect(badge(page)).toHaveText('1');
    await expect(
      item(page, rno('2026-02-15', 1)).getByText('안 읽음', { exact: true }),
    ).toBeVisible();
  });

  test('"모두 읽음" 이 거부되면 오류 대화상자가 뜨고 아무것도 바뀌지 않는다', async ({ page }) => {
    await page.route('**/api/admin/alerts/read-all', (route) =>
      route.fulfill({
        status: 429,
        contentType: 'application/json',
        body: JSON.stringify({
          error: {
            code: 'rate_limited',
            message: '요청이 너무 많습니다. 잠시 후 다시 시도하세요.',
          },
        }),
      }),
    );
    await page.getByRole('button', { name: '모두 읽음' }).click();
    await expectResultDialog(page, '오류', '요청이 너무 많습니다', {
      title: '모두 읽음',
      focus: 'none',
    });
    expect(await unreadCountInDb(db)).toBe(4);
    await expect(page.getByTestId('alerts-unread-count')).toHaveText('안 읽은 알림 4건');
  });

  test('보고서명의 HTML 은 관리자 화면에서도 실행되지 않는다', async ({ page }) => {
    await expect(item(page, ids.a5).getByRole('heading', { level: 3 })).toContainText(
      '<img src=x onerror=window.__xss=1>',
    );
    expect(
      await page.evaluate(() => (window as unknown as { __xss?: number }).__xss),
    ).toBeUndefined();
  });

  test('가로 스크롤이 없고 axe 심각·치명 위반이 없다 (관리자)', async ({ page }) => {
    await expectNoHorizontalScroll(page);
    const results = await new AxeBuilder({ page }).analyze();
    const serious = results.violations.filter(
      (v) => v.impact === 'serious' || v.impact === 'critical',
    );
    expect(
      serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
    ).toEqual([]);
  });
});

test.describe('헤더 배지 60초 폴링 (M4-15)', () => {
  test.beforeEach(async ({ page }) => {
    await seed();
    // 60초 폴링을 기다리지 않도록 브라우저 시계를 제어한다 (설치 후에도 시간은 흐른다)
    await page.clock.install();
    await loginViaUi(page);
    await page.goto('/');
    await expect(items(page)).toHaveCount(5);
    await expect(badge(page)).toHaveText('4');
  });

  test('DB 에서 새 알림이 생기면 60초 안에 새로고침 없이 배지가 갱신된다 (GET 폴링, 변경 요청 아님)', async ({
    page,
  }) => {
    const polls: Array<{ method: string; csrf: string | undefined }> = [];
    page.on('request', (r) => {
      if (r.url().endsWith('/api/admin/alerts/unread-count')) {
        polls.push({ method: r.method(), csrf: r.headers()['x-requested-with'] });
      }
    });
    await addAlert(db, {
      rceptNo: rno('2026-02-16', 1),
      corpCode: LNF.code,
      corpName: LNF.name,
      reportNm: '주요사항보고서(회사합병결정)',
      rceptDt: '2026-02-16',
    });
    await page.clock.fastForward(61_000);
    await expect(badge(page)).toHaveText('5');
    await expect(page.getByRole('img', { name: '읽지 않은 알림 5건' })).toBeVisible();
    expect(polls.length).toBeGreaterThanOrEqual(1);
    expect(polls.every((p) => p.method === 'GET')).toBe(true);
  });

  test('DB 에서 모두 읽음이 되면 폴링 후 배지가 사라진다 (0 은 표시하지 않음)', async ({
    page,
  }) => {
    await db.execute(sql`UPDATE alert SET read_at = now() WHERE read_at IS NULL`);
    await page.clock.fastForward(61_000);
    await expect(badge(page)).toHaveCount(0);
  });

  test('세션이 만료되면(401) 배지를 숨기고 폴링을 멈춘다', async ({ page }) => {
    let polls = 0;
    page.on('request', (r) => {
      if (r.url().endsWith('/api/admin/alerts/unread-count')) polls += 1;
    });
    await expireAdminSessions(db);
    await page.clock.fastForward(61_000);
    await expect(badge(page)).toHaveCount(0);
    const after401 = polls;
    expect(after401).toBeGreaterThanOrEqual(1);
    await page.clock.fastForward(180_000);
    await page.waitForTimeout(300);
    expect(polls).toBe(after401);
  });
});

test('방문자 헤더에는 어떤 경우에도 배지가 없다 (모바일/데스크톱)', async ({ page }) => {
  await seed();
  for (const path of ['/', '/feed', '/status']) {
    await page.goto(path);
    await expect(badge(page)).toHaveCount(0);
  }
});

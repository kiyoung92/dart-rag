// M2 E2E: 공시 피드 (AC25 필터/URL 보존/50건 페이지, AC5 이전 관심 회사, WL10 역할 필터 제거, AC4 과거, AC12 정정·추정 원본, AC13 공시 없는 회사).
// 데이터는 테스트 DB 에 직접 시드한다 (실제 OpenDART 호출 없음). 데스크톱 1280 과 모바일 375 프로젝트에서 모두 실행된다.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { createTestDb } from '../support/db';
import {
  CAND,
  ECO_BM,
  FORMER,
  LNF,
  OUTSIDER,
  POSCO,
  addFiling,
  addMember,
  resetFeedData,
  rno,
  setCorpCls,
  setPollSuccess,
} from './support/feed-data';

const { db, close } = createTestDb({ max: 2 });

test.afterAll(async () => {
  await resetFeedData(db);
  await close();
});

const VIEWER = 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo=';
const ids = {
  o1: rno('2026-02-10', 1),
  o2: rno('2026-02-12', 1),
  o3: rno('2026-02-11', 1),
  o4: rno('2026-02-13', 2),
  b1: rno('2026-02-09', 1),
  b2: rno('2025-12-20', 1),
  p1: rno('2026-02-14', 1),
  c1: rno('2026-02-08', 1),
  f1: rno('2026-01-05', 1),
  x1: rno('2026-02-15', 1),
};
/** 기본 목록의 기대 순서 (rcept_dt DESC, rcept_no DESC; 이전 관심 회사·비구성원 제외) */
const DEFAULT_ORDER = [ids.p1, ids.o4, ids.o2, ids.o3, ids.o1, ids.b1, ids.c1, ids.b2];

async function seedBase() {
  await resetFeedData(db);
  await addMember(db, LNF.code, { largeHoldingAlert: true });
  await addMember(db, ECO_BM.code);
  await addMember(db, POSCO.code);
  await addMember(db, CAND(3).code);
  await addMember(db, CAND(1).code);
  await addMember(db, CAND(2).code, { backfill: 'pending' });
  await addMember(db, FORMER.code, { ended: true });
  await setCorpCls(db, LNF.code, 'Y');
  await setCorpCls(db, ECO_BM.code, 'K');
  await setCorpCls(db, FORMER.code, 'N');
  await setCorpCls(db, CAND(3).code, 'E');
  // 포스코퓨처엠은 시장 구분 미확인 (null)

  const mk = (
    rceptNo: string,
    c: { code: string; name: string },
    reportNm: string,
    dt: string,
  ) => ({
    rceptNo,
    corpCode: c.code,
    corpName: c.name,
    reportNm,
    rceptDt: dt,
  });
  await addFiling(db, {
    ...mk(ids.o1, LNF, '주요사항보고서(유상증자결정)', '2026-02-10'),
    alerted: true,
  });
  await addFiling(db, {
    ...mk(
      ids.o2,
      LNF,
      '[기재정정]주요사항보고서(유상증자결정)              (정정 안내)',
      '2026-02-12',
    ),
    alerted: true,
    originalRceptNo: ids.o1,
  });
  await addFiling(db, mk(ids.o3, LNF, '기업설명회(IR)개최', '2026-02-11'));
  await addFiling(db, mk(ids.o4, LNF, '유상증자결정(종속회사의주요경영사항)', '2026-02-13'));
  await addFiling(db, {
    ...mk(ids.b1, ECO_BM, '주식등의대량보유상황보고서(일반)', '2026-02-09'),
    flrNm: '국민연금공단',
  });
  await addFiling(db, {
    ...mk(ids.b2, ECO_BM, '주요사항보고서(감자결정)', '2025-12-20'),
    isBackfill: true,
  });
  await addFiling(db, {
    ...mk(ids.p1, POSCO, '주요사항보고서(회사합병결정)', '2026-02-14'),
    alerted: true,
  });
  await addFiling(db, mk(ids.c1, CAND(3), '기업설명회(IR)개최', '2026-02-08'));
  await addFiling(db, mk(ids.f1, FORMER, '주요사항보고서(감자결정)', '2026-01-05'));
  await addFiling(db, mk(ids.x1, OUTSIDER, '주요사항보고서(회사분할결정)', '2026-02-15'));
  await setPollSuccess(db, CAND(1).code, new Date('2026-03-03T01:00:00Z'));
}

const items = (page: Page) => page.locator('[data-testid="feed-item"]');
const item = (page: Page, rceptNo: string) =>
  page.locator(`[data-testid="feed-item"][data-rcept-no="${rceptNo}"]`);
const order = async (page: Page) =>
  items(page).evaluateAll((els) => els.map((e) => e.getAttribute('data-rcept-no')));
const badges = (it: Locator) => it.getByRole('list', { name: '공시 구분' }).getByRole('listitem');

async function openGroup(page: Page, name: '회사' | '카테고리') {
  const summary = page.locator('summary').filter({ hasText: new RegExp(`^${name}`) });
  if ((await summary.locator('xpath=..').getAttribute('open')) === null) await summary.click();
}
const apply = (page: Page) => page.getByRole('button', { name: '필터 적용' }).click();

test.describe('기본 목록', () => {
  test.beforeEach(seedBase);

  test('방문자도 볼 수 있고, 활성 구성원 공시만 접수일·접수번호 내림차순으로 보인다', async ({
    page,
  }) => {
    await page.goto('/feed');
    await expect(page.getByRole('heading', { name: '공시 피드', level: 1 })).toBeVisible();
    await expect(page.getByRole('list', { name: '공시 목록' })).toBeVisible();
    expect(await order(page)).toEqual(DEFAULT_ORDER);
    await expect(page.getByTestId('feed-summary')).toHaveText('총 8건 중 1–8번째');
    // 이전 관심 회사(코스모신소재)와 비구성원(에코프로) 공시는 없다
    await expect(item(page, ids.f1)).toHaveCount(0);
    await expect(item(page, ids.x1)).toHaveCount(0);
    await expect(page.getByText('출처: 금융감독원 DART')).toBeVisible();
  });

  test('접수일(KST)과 보고서명, 정규화된 접두/세부 문구를 보여준다', async ({ page }) => {
    await page.goto('/feed');
    const o2 = item(page, ids.o2);
    await expect(o2.locator('time')).toHaveText('2026.02.12');
    await expect(o2.getByRole('heading', { level: 3 })).toContainText(
      '[기재정정]주요사항보고서(유상증자결정)',
    );
    await expect(o2.getByRole('heading', { level: 3 })).toContainText('(정정 안내)');
    // 패딩 공백은 화면에서 한 칸으로 정리된다 (원문 연속 공백이 그대로 남지 않는다)
    expect(await o2.getByRole('heading', { level: 3 }).innerText()).not.toMatch(/ {3,}/);
    await expect(o2).toContainText('제출인 제출인');
    await expect(item(page, ids.b1)).toContainText('제출인 국민연금공단');
  });

  test('시장 배지가 텍스트로 표시되고 활성 관심 회사에는 역할/이전 배지가 없다 (WL10)', async ({
    page,
  }) => {
    await page.goto('/feed');
    const cases: Array<[string, string]> = [
      [ids.o2, '유가증권'],
      [ids.b1, '코스닥'],
      [ids.p1, '시장 미확인'],
      [ids.c1, '기타'],
    ];
    for (const [no, market] of cases) {
      await expect(item(page, no).getByText(market, { exact: true }), `${no} market`).toBeVisible();
    }
    for (const no of DEFAULT_ORDER) {
      const it = item(page, no);
      await expect(it.getByText('이전 관심 회사'), `${no} former`).toHaveCount(0);
      await expect(it).not.toContainText(/자사|경쟁사|우리 회사/);
    }
  });

  test('WL10: 피드 화면에 역할 선택 컨트롤과 예전 용어가 없다', async ({ page }) => {
    await page.goto('/feed');
    await expect(page.getByLabel('역할')).toHaveCount(0);
    await expect(page.locator('#feed-filter-role')).toHaveCount(0);
    await expect(page.locator('select[name="role"]')).toHaveCount(0);
    await expect(page.getByRole('checkbox', { name: '이전 관심 회사 포함' })).toBeVisible();
    await expect(page.getByRole('checkbox', { name: '이전 경쟁사 포함' })).toHaveCount(0);
    await openGroup(page, '회사');
    await openGroup(page, '카테고리');
    const text = await page.locator('body').innerText();
    expect(text).not.toMatch(/우리 회사|경쟁사|자사/);
  });

  test('공시 구분 배지: 카테고리, 정정, 종속회사, 과거, 알림', async ({ page }) => {
    await page.goto('/feed');
    await expect(badges(item(page, ids.o2))).toHaveText(['유상증자', '정정', '알림']);
    await expect(badges(item(page, ids.o1))).toHaveText(['유상증자', '알림']);
    await expect(badges(item(page, ids.o4))).toHaveText(['유상증자', '종속회사']);
    await expect(badges(item(page, ids.b2))).toHaveText(['감자', '과거']);
    await expect(badges(item(page, ids.b1))).toHaveText(['5% 대량보유']); // 대량보유 알림이 꺼진 회사: 알림 없음
    await expect(badges(item(page, ids.p1))).toHaveText(['합병', '알림']);
    await expect(badges(item(page, ids.o3))).toHaveText(['기업설명회(IR)']);
  });

  test('M4-19: 각 항목의 "상세" 링크는 앱 안의 공시 상세로 이동한다 (알림 없는 공시 포함)', async ({
    page,
  }) => {
    await page.goto('/feed');
    // 모든 항목에 상세 링크가 있다
    for (const no of DEFAULT_ORDER) {
      await expect(
        item(page, no).getByRole('link', { name: /^상세/ }),
        `${no} detail link`,
      ).toHaveAttribute('href', `/filings/${no}`);
      // 앱 안의 링크이므로 새 탭이 아니다
      await expect(item(page, no).getByRole('link', { name: /^상세/ })).not.toHaveAttribute(
        'target',
        '_blank',
      );
    }
    // 알림이 있는 공시 → 상세
    await item(page, ids.o2).getByRole('link', { name: /^상세/ }).click();
    await expect(page).toHaveURL(new RegExp(`/filings/${ids.o2}$`));
    await expect(page.getByTestId('filing-detail')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toContainText(
      '[기재정정]주요사항보고서(유상증자결정)',
    );
    // 알림이 없는 공시(IR) → 상세
    await page.goto('/feed');
    await item(page, ids.o3).getByRole('link', { name: /^상세/ }).click();
    await expect(page).toHaveURL(new RegExp(`/filings/${ids.o3}$`));
    await expect(page.getByTestId('filing-detail')).toContainText('알림 대상 아님');
  });

  test('DART 원문 링크와 추정 원본 링크는 새 탭 + rel=noopener noreferrer', async ({ page }) => {
    await page.goto('/feed');
    const o2 = item(page, ids.o2);
    const dart = o2.getByRole('link', { name: /^DART 원문/ });
    await expect(dart).toHaveAttribute('href', `${VIEWER}${ids.o2}`);
    await expect(dart).toHaveAttribute('target', '_blank');
    const original = o2.getByRole('link', { name: /^추정 원본/ });
    await expect(original).toHaveAttribute('href', `${VIEWER}${ids.o1}`);
    await expect(original).toHaveAttribute('target', '_blank');
    for (const link of [dart, original]) {
      const rel = (await link.getAttribute('rel')) ?? '';
      expect(rel.split(/\s+/)).toEqual(expect.arrayContaining(['noopener', 'noreferrer']));
    }
    // 정정이 아닌 공시에는 추정 원본 링크가 없다
    await expect(item(page, ids.o1).getByRole('link', { name: /^추정 원본/ })).toHaveCount(0);
    // 모든 DART 링크가 안전 속성을 가진다
    const unsafe = await page.locator('a[target="_blank"]').evaluateAll(
      (as) =>
        as.filter((a) => {
          const rel = a.getAttribute('rel') ?? '';
          return !/noopener/.test(rel) || !/noreferrer/.test(rel);
        }).length,
    );
    expect(unsafe).toBe(0);
  });

  test('보고서명의 HTML 은 해석되지 않고 글자 그대로 표시된다 (AC31 일부)', async ({ page }) => {
    await addFiling(db, {
      rceptNo: rno('2026-02-16', 1),
      corpCode: LNF.code,
      corpName: LNF.name,
      reportNm: '<script>window.__xss=1</script><img src=x onerror="window.__xss=1">',
      rceptDt: '2026-02-16',
    });
    await page.goto('/feed');
    await expect(item(page, rno('2026-02-16', 1))).toContainText('<script>window.__xss=1</script>');
    expect(
      await page.evaluate(() => (window as unknown as { __xss?: number }).__xss),
    ).toBeUndefined();
    await expect(page.locator('[data-testid="feed-item"] img')).toHaveCount(0);
  });
});

test.describe('AC13: 공시가 없는 회사', () => {
  test.beforeEach(seedBase);

  test('저장된 공시가 없는 회사는 "최근 N일간 공시 없음"과 마지막 수집 성공 시각, 또는 수집 기록 없음으로 표시된다', async ({
    page,
  }) => {
    await page.goto('/feed');
    await expect(page.getByRole('heading', { name: '공시가 없는 회사' })).toBeVisible();
    const rows = page.getByTestId('feed-empty-company');
    await expect(rows).toHaveCount(2);
    const ok = page.locator(`[data-testid="feed-empty-company"][data-corp-code="${CAND(1).code}"]`);
    await expect(ok).toContainText('후보회사1');
    await expect(ok).toContainText(/최근 90일간 공시 없음/);
    await expect(ok).toContainText('마지막 수집 성공');
    await expect(ok.locator('time')).toHaveText('2026-03-03 10:00');
    await expect(ok.locator('time')).toHaveAttribute('datetime', '2026-03-03T01:00:00.000Z');
    await expect(ok).not.toContainText('이전 관심 회사');
    const never = page.locator(
      `[data-testid="feed-empty-company"][data-corp-code="${CAND(2).code}"]`,
    );
    await expect(never).toContainText('아직 수집 기록 없음');
    await expect(never).not.toContainText('공시 없음');
    await expect(never).toContainText('백필 대기');
  });

  test('필터 범위에 따라 안내 대상이 좁혀진다 (회사 선택)', async ({ page }) => {
    await page.goto(`/feed?company=${LNF.code}`);
    await expect(page.getByRole('heading', { name: '공시가 없는 회사' })).toHaveCount(0);
    await page.goto(`/feed?company=${CAND(2).code}`);
    await expect(page.getByTestId('feed-empty-company')).toHaveCount(1);
    await expect(page.getByText('조건에 맞는 공시가 없습니다.')).toBeVisible();
  });
});

test.describe('AC25: 필터와 URL 보존', () => {
  test.beforeEach(seedBase);

  test('WL10: 예전 role 파라미터가 붙은 링크는 role 없이 /feed 로 정규화되어 전체 목록을 보여 준다', async ({
    page,
  }) => {
    for (const url of ['/feed?role=peer', '/feed?role=our', '/feed?role=former']) {
      await page.goto(url);
      await expect(page, url).toHaveURL(/\/feed$/);
      expect(await order(page), url).toEqual(DEFAULT_ORDER);
      await expect(page.getByTestId('feed-summary')).toHaveText('총 8건 중 1–8번째');
      await expect(page.getByRole('link', { name: '필터 초기화' })).toHaveCount(0);
    }
    // 다른 필터는 유지하고 role 만 제거한다
    await page.goto('/feed?role=peer&alertOnly=1');
    await expect(page).toHaveURL(/\/feed\?alertOnly=1$/);
    expect(await order(page)).toEqual([ids.p1, ids.o2, ids.o1]);
  });

  test('회사 복수 선택', async ({ page }) => {
    await page.goto('/feed');
    await openGroup(page, '회사');
    await page.getByRole('checkbox', { name: /^엘앤에프/ }).check();
    await page.getByRole('checkbox', { name: /^포스코퓨처엠/ }).check();
    await apply(page);
    await expect(page).toHaveURL(new RegExp(`/feed\\?company=${POSCO.code}&company=${LNF.code}$`));
    expect(await order(page)).toEqual([ids.p1, ids.o4, ids.o2, ids.o3, ids.o1]);
    // 선택 상태가 새로고침 후에도 폼에 남고 그룹이 열려 있다
    await page.reload();
    await expect(page.getByRole('checkbox', { name: /^엘앤에프/ })).toBeChecked();
    await expect(page.getByRole('checkbox', { name: /^포스코퓨처엠/ })).toBeChecked();
    await expect(page.getByRole('checkbox', { name: /^에코프로비엠/ })).not.toBeChecked();
  });

  test('카테고리 복수 선택', async ({ page }) => {
    await page.goto('/feed');
    await openGroup(page, '카테고리');
    await page.getByRole('checkbox', { name: /^유상증자/ }).check();
    await page.getByRole('checkbox', { name: /^합병/ }).check();
    await apply(page);
    await expect(page).toHaveURL(/\/feed\?category=merger&category=rights_offering$/);
    expect(await order(page)).toEqual([ids.p1, ids.o4, ids.o2, ids.o1]);
  });

  test('정정 공시만 / 알림 공시만', async ({ page }) => {
    await page.goto('/feed');
    await page.getByRole('checkbox', { name: '정정 공시만' }).check();
    await apply(page);
    await expect(page).toHaveURL(/\/feed\?amend=1$/);
    expect(await order(page)).toEqual([ids.o2]);

    await page.goto('/feed');
    await page.getByRole('checkbox', { name: '알림 공시만' }).check();
    await apply(page);
    await expect(page).toHaveURL(/\/feed\?alertOnly=1$/);
    expect(await order(page)).toEqual([ids.p1, ids.o2, ids.o1]);
  });

  test('접수일 범위 (양 끝 포함)', async ({ page }) => {
    await page.goto('/feed');
    await page.getByLabel('접수일 시작').fill('2026-02-10');
    await page.getByLabel('접수일 종료').fill('2026-02-12');
    await apply(page);
    await expect(page).toHaveURL(/\/feed\?from=2026-02-10&to=2026-02-12$/);
    expect(await order(page)).toEqual([ids.o2, ids.o3, ids.o1]);
    await page.reload();
    await expect(page.getByLabel('접수일 시작')).toHaveValue('2026-02-10');
    await expect(page.getByLabel('접수일 종료')).toHaveValue('2026-02-12');
  });

  test('이전 관심 회사 포함: 이전 관심 회사 공시가 "이전 관심 회사" 배지로 나타난다 (AC5, WL10)', async ({
    page,
  }) => {
    await page.goto('/feed');
    await expect(item(page, ids.f1)).toHaveCount(0);
    await page.getByRole('checkbox', { name: '이전 관심 회사 포함' }).check();
    await apply(page);
    await expect(page).toHaveURL(/\/feed\?former=1$/);
    await expect(items(page)).toHaveCount(9);
    const f1 = item(page, ids.f1);
    await expect(f1.getByText('이전 관심 회사', { exact: true })).toBeVisible();
    // 활성 회사 공시에는 이전 관심 회사 배지가 없다
    await expect(page.getByText('이전 관심 회사', { exact: true })).toHaveCount(1);
    await expect(f1.getByText('코넥스', { exact: true })).toBeVisible();
    await expect(item(page, ids.x1)).toHaveCount(0); // 비구성원은 계속 제외
    // 회사 선택지에도 이전 관심 회사가 "(이전 관심 회사)" 접미와 함께 나타난다
    await openGroup(page, '회사');
    await expect(
      page.getByRole('checkbox', { name: '코스모신소재 (이전 관심 회사)' }),
    ).toBeVisible();
    await expect(page.getByRole('checkbox', { name: /^엘앤에프$/ })).toBeVisible(); // 활성 회사는 접미 없음
  });

  test('필터 조합과 초기화: 조건 없는 결과는 안내 문구, 초기화 링크로 /feed 로 돌아간다', async ({
    page,
  }) => {
    await page.goto(`/feed?company=${LNF.code}&category=merger`);
    await expect(page.getByText('조건에 맞는 공시가 없습니다.')).toBeVisible();
    await expect(page.getByTestId('feed-summary')).toHaveText('총 0건');
    await page.getByRole('link', { name: '필터 초기화' }).click();
    await expect(page).toHaveURL(/\/feed$/);
    await expect(items(page)).toHaveCount(8);
    // 필터가 없으면 초기화 링크도 없다
    await expect(page.getByRole('link', { name: '필터 초기화' })).toHaveCount(0);
  });

  test('F1: 필터 초기화(클라이언트 이동) 후 폼 컨트롤이 모두 비워진다', async ({ page }) => {
    await page.goto(
      `/feed?company=${LNF.code}&category=merger&amend=1&from=2026-02-10&to=2026-02-12&alertOnly=1&former=1`,
    );
    await expect(page.getByLabel('접수일 시작')).toHaveValue('2026-02-10');
    await expect(page.getByRole('checkbox', { name: '정정 공시만' })).toBeChecked();

    await page.getByRole('link', { name: '필터 초기화' }).click();
    await expect(page).toHaveURL(/\/feed$/);
    await expect(page.getByLabel('접수일 시작')).toHaveValue('');
    await expect(page.getByLabel('접수일 종료')).toHaveValue('');
    for (const name of ['정정 공시만', '알림 공시만', '이전 관심 회사 포함']) {
      await expect(page.getByRole('checkbox', { name })).not.toBeChecked();
    }
    await openGroup(page, '회사');
    await openGroup(page, '카테고리');
    await expect(page.getByRole('checkbox', { name: /^엘앤에프/ })).not.toBeChecked();
    await expect(page.getByRole('checkbox', { name: /^합병/ })).not.toBeChecked();
    await expect(page.locator('input[type="checkbox"]:checked')).toHaveCount(0);
    expect(await order(page)).toEqual(DEFAULT_ORDER);
  });

  test('F1: 필터 적용 후 뒤로 가기를 하면 URL 과 목록이 이전(필터 없음) 상태로 돌아간다', async ({
    page,
  }) => {
    // 폼 컨트롤 값 복원은 브라우저 기본 동작(뒤로 가기 시 입력 상태 복원)에 맡기므로 URL 과 목록만 확인한다
    await page.goto('/feed');
    await page.getByRole('checkbox', { name: '알림 공시만' }).check();
    await apply(page);
    await expect(page).toHaveURL(/\/feed\?alertOnly=1$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/feed$/);
    expect(await order(page)).toEqual(DEFAULT_ORDER);
  });

  test('H9: 필터 폼은 autocomplete="off" 이다 (브라우저가 제출하지 않은 입력값을 복원하지 않게 한다)', async ({
    page,
  }) => {
    await page.goto('/feed');
    const form = page.getByRole('search', { name: '공시 필터' });
    await expect(form).toHaveAttribute('autocomplete', 'off');
    await expect(form).toHaveAttribute('method', 'get');
    await expect(form).toHaveAttribute('action', '/feed');
  });

  test('H9: 날짜를 고치고 제출하지 않은 채 다른 화면에 다녀와 뒤로 가기를 해도 입력란에는 URL 의 값이 보인다', async ({
    page,
  }) => {
    await page.goto('/feed?from=2026-02-10&to=2026-02-12');
    const from = page.getByLabel('접수일 시작');
    const to = page.getByLabel('접수일 종료');
    await expect(from).toHaveValue('2026-02-10');
    // 하이드레이션 후 입력한다 (서버 렌더링 직후 입력이 유실되는 경합 방지)
    await expect
      .poll(() => from.evaluate((el) => Object.keys(el).some((k) => k.startsWith('__reactProps$'))))
      .toBe(true);
    await from.fill('2026-01-01');
    await to.fill('2026-01-31');
    await expect(from).toHaveValue('2026-01-01');
    // 제출하지 않고 다른 화면으로 이동했다가 뒤로 가기
    await page.goto('/status');
    await expect(page).toHaveURL(/\/status$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/feed\?from=2026-02-10&to=2026-02-12$/);
    await expect(page.getByLabel('접수일 시작')).toHaveValue('2026-02-10');
    await expect(page.getByLabel('접수일 종료')).toHaveValue('2026-02-12');
    // 목록도 URL 의 필터(2026-02-10 ~ 2026-02-12) 기준이다
    expect(await order(page)).toEqual([ids.o2, ids.o3, ids.o1]);
  });

  test('비정규 URL 은 정규 URL 로 한 번 이동한다', async ({ page }) => {
    const cases: Array<[string, RegExp]> = [
      ['/feed?page=1', /\/feed$/],
      ['/feed?role=bogus&category=nope&from=2026-02-30', /\/feed$/],
      ['/feed?role=peer', /\/feed$/],
      ['/feed?role=our&former=1', /\/feed\?former=1$/],
      ['/feed?amend=true', /\/feed\?amend=1$/],
      [
        `/feed?category=split&category=merger&company=${LNF.code}&role=our`,
        new RegExp(`/feed\\?company=${LNF.code}&category=merger&category=split$`),
      ],
      ['/feed?from=2026-02-12&to=2026-02-10', /\/feed\?from=2026-02-10&to=2026-02-12$/],
    ];
    for (const [url, expected] of cases) {
      await page.goto(url);
      await expect(page, url).toHaveURL(expected);
    }
  });
});

test.describe('AC25: 50건 페이지네이션', () => {
  test.beforeEach(async () => {
    await resetFeedData(db);
    await addMember(db, LNF.code);
    for (let i = 1; i <= 120; i++) {
      await addFiling(db, {
        rceptNo: rno('2026-02-01', i),
        corpCode: LNF.code,
        corpName: LNF.name,
        reportNm: '기업설명회(IR)개최',
        rceptDt: '2026-02-01',
      });
    }
  });

  test('120건은 50/50/20 으로 나뉘고, 이전/다음/번호 링크와 현재 페이지가 표시된다', async ({
    page,
  }) => {
    await page.goto('/feed');
    await expect(items(page)).toHaveCount(50);
    await expect(page.getByTestId('feed-summary')).toHaveText('총 120건 중 1–50번째');
    const first = await order(page);
    expect(first[0]).toBe(rno('2026-02-01', 120));
    expect(first[49]).toBe(rno('2026-02-01', 71));

    const nav = page.getByRole('navigation', { name: '공시 목록 페이지 이동' });
    await expect(nav.locator('[aria-current="page"]')).toContainText('1');
    await expect(nav.getByRole('link', { name: '이전 페이지' })).toHaveCount(0);

    await nav.getByRole('link', { name: '다음 페이지' }).click();
    await expect(page).toHaveURL(/\/feed\?page=2$/);
    await expect(items(page)).toHaveCount(50);
    await expect(page.getByTestId('feed-summary')).toHaveText('총 120건 중 51–100번째');
    const second = await order(page);
    expect(second[0]).toBe(rno('2026-02-01', 70));
    expect(new Set([...first, ...second]).size).toBe(100); // 페이지 간 중복 없음
    await expect(nav.locator('[aria-current="page"]')).toContainText('2');

    await nav.getByRole('link', { name: '3 페이지' }).click();
    await expect(page).toHaveURL(/\/feed\?page=3$/);
    await expect(items(page)).toHaveCount(20);
    await expect(page.getByTestId('feed-summary')).toHaveText('총 120건 중 101–120번째');
    await expect(nav.getByRole('link', { name: '다음 페이지' })).toHaveCount(0);

    await nav.getByRole('link', { name: '이전 페이지' }).click();
    await expect(page).toHaveURL(/\/feed\?page=2$/);
    await page.reload();
    await expect(items(page)).toHaveCount(50);
  });

  test('필터를 적용하면 페이지는 1 로 돌아간다 (page 파라미터 제거)', async ({ page }) => {
    await page.goto('/feed?page=2');
    await expect(items(page)).toHaveCount(50);
    await page.getByRole('checkbox', { name: '이전 관심 회사 포함' }).check();
    await apply(page);
    await expect(page).toHaveURL(/\/feed\?former=1$/);
    await expect(page.getByTestId('feed-summary')).toHaveText('총 120건 중 1–50번째');
  });

  test('필터를 유지한 채 페이지를 이동한다', async ({ page }) => {
    await page.goto('/feed?former=1');
    await page
      .getByRole('navigation', { name: '공시 목록 페이지 이동' })
      .getByRole('link', { name: '다음 페이지' })
      .click();
    await expect(page).toHaveURL(/\/feed\?former=1&page=2$/);
  });

  test('F1: 페이지를 이동해도 현재 필터 값이 폼에 그대로 남는다', async ({ page }) => {
    await page.goto('/feed?from=2026-01-01&former=1');
    await page
      .getByRole('navigation', { name: '공시 목록 페이지 이동' })
      .getByRole('link', { name: '다음 페이지' })
      .click();
    await expect(page).toHaveURL(/\/feed\?from=2026-01-01&former=1&page=2$/);
    await expect(page.getByRole('checkbox', { name: '이전 관심 회사 포함' })).toBeChecked();
    await expect(page.getByLabel('접수일 시작')).toHaveValue('2026-01-01');
    await expect(items(page)).toHaveCount(50);
  });

  test('범위를 넘는 페이지는 안내와 마지막 페이지 링크를 보여준다', async ({ page }) => {
    await page.goto('/feed?page=9');
    await expect(page.getByText('이 페이지에는 공시가 없습니다.')).toBeVisible();
    await page.getByRole('link', { name: /마지막 페이지\(3페이지\)로 이동/ }).click();
    await expect(page).toHaveURL(/\/feed\?page=3$/);
    await expect(items(page)).toHaveCount(20);
  });
});

test.describe('빈 상태', () => {
  test('구성원이 없으면 관심 회사 등록 안내', async ({ page }) => {
    await resetFeedData(db);
    await page.goto('/feed');
    await expect(page.getByText('워크스페이스에 등록된 회사가 없습니다.')).toBeVisible();
    await expect(
      page.getByText('설정에서 관심 회사를 추가하면 공시를 수집해 이곳에 보여 줍니다.'),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: '설정', exact: true }).first()).toBeVisible();
    await expect(items(page)).toHaveCount(0);
    await expect(page.getByText('출처: 금융감독원 DART')).toBeVisible();
  });

  test('구성원은 있으나 수집된 공시가 없으면 "아직 수집된 공시가 없습니다."', async ({ page }) => {
    await resetFeedData(db);
    await addMember(db, LNF.code);
    await page.goto('/feed');
    await expect(page.getByText('아직 수집된 공시가 없습니다.')).toBeVisible();
    await expect(page.getByTestId('feed-empty-company')).toHaveCount(1);
    await expect(page.getByTestId('feed-empty-company')).toContainText('아직 수집 기록 없음');
  });

  test('필터에 맞는 공시가 없으면 "조건에 맞는 공시가 없습니다." 와 초기화 링크', async ({
    page,
  }) => {
    await seedBase();
    await page.goto('/feed?from=2030-01-01');
    await expect(page.getByText('조건에 맞는 공시가 없습니다.')).toBeVisible();
    await expect(page.getByRole('link', { name: '필터를 초기화' })).toBeVisible();
  });
});

test.describe('반응형·키보드 (AC28/AC29 일부)', () => {
  test.beforeEach(seedBase);

  test('가로 스크롤이 없다 (현재 뷰포트: 1280 또는 375)', async ({ page }) => {
    await page.goto('/feed');
    await openGroup(page, '회사');
    await openGroup(page, '카테고리');
    const overflow = await page.evaluate(() => ({
      doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      body: document.body.scrollWidth - document.documentElement.clientWidth,
    }));
    expect(overflow.doc).toBeLessThanOrEqual(0);
    expect(overflow.body).toBeLessThanOrEqual(0);
    await expect(page.getByRole('button', { name: '필터 적용' })).toBeVisible();
  });

  test('필터 그룹과 적용 버튼을 키보드만으로 조작할 수 있다', async ({ page }) => {
    await page.goto('/feed');
    const summary = page.locator('summary').filter({ hasText: /^카테고리/ });
    await summary.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('checkbox', { name: /^합병/ })).toBeVisible();
    await page.getByRole('checkbox', { name: /^합병/ }).focus();
    await page.keyboard.press('Space');
    await expect(page.getByRole('checkbox', { name: /^합병/ })).toBeChecked();
    await page.getByRole('button', { name: '필터 적용' }).focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/feed\?category=merger$/);
    expect(await order(page)).toEqual([ids.p1]);
  });
});

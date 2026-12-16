// P3-M2 재무 비교(/compare) E2E: P3-7/8/9/10/11/12/13/14/17/21.
// - 시드: 일반(연결) 두 회사, 별도 전용, 금융업, USD, 자본잠식, 최근 상장, 3월 결산, 통화 변경, 흑자/적자 전환, 기준 전환, 데이터 없는 회사
// - 방문자(세션 없음)로 점검한다. 관리자 전용 힌트만 관리자로 확인한다
// - 모든 값은 시드에서 정확히 계산한 기대 문자열이다 (억원 소수 1자리, 반올림은 0 에서 먼 쪽)
// 열 순서(연도 우선): Y0 A, Y0 B, [Y0 차이], Y1 A, Y1 B, Y2 A, Y2 B, … 회사가 하나면 연도마다 1열이다.
// 연도는 소스에 박지 않는다 (P3-M4 H1): Y0 = 최신 연도, Y1 = 그 전년 … Y4 = 가장 오래된 연도 (support/compare-data.ts, years.ts).
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { createTestDb } from '../support/db';
import { parseCsvBytes } from '../support/csv';
import {
  becomeVisitor,
  expectNoHorizontalScroll,
  expectNoSeriousAxe,
  loginAsAdminApi,
} from './support/audit';
import {
  C,
  LNF_RCEPT_LATEST,
  NAMED,
  Y0,
  Y1,
  Y2,
  Y3,
  Y4,
  rceptOf,
  restoreNamedCompany,
  seedCompareData,
  seedCompareWatch,
  seedNamedCompany,
  sideEffectCounts,
} from './support/compare-data';
import { resetFeedData } from './support/feed-data';
import { resetStatusData } from './support/status-data';
import { waitForHydrated } from './support/ui';

const { db, close } = createTestDb({ max: 2 });

const A = C.LNF.code;
const B = C.POSCO.code;
const pair = `/compare?a=${A}&b=${B}`;

async function seedAll() {
  await resetStatusData(db);
  await seedCompareData(db);
  await seedCompareWatch(db);
}

test.beforeAll(seedAll);
test.afterAll(async () => {
  await resetStatusData(db);
  await resetFeedData(db);
  await close();
});

const row = (page: Page, key: string) => page.getByTestId(`compare-row-${key}`);
const cells = (page: Page, key: string) => row(page, key).locator('td');

const ROW_LABELS = [
  '매출액',
  '영업이익',
  '당기순이익',
  '자산총계',
  '유동자산',
  '비유동자산',
  '부채총계',
  '유동부채',
  '비유동부채',
  '자본총계',
  '자본금',
  '이익잉여금',
  '매출액 증감률',
  '영업이익 증감률',
  '당기순이익 증감률',
  '영업이익률',
  '순이익률',
  '부채비율',
  '유동비율',
  '자기자본비율',
  'ROE (기말 자본)',
  '출처 공시',
];

/** 표에 보이는 텍스트(innerText)에서 -0, NaN, Infinity 를 찾는다 */
async function expectNoBadNumbers(page: Page, label: string) {
  const main = page.locator('main');
  const html = await main.innerHTML();
  expect(html, `${label}: NaN`).not.toMatch(/\bNaN\b/);
  expect(html, `${label}: Infinity`).not.toMatch(/\bInfinity\b/);
  expect(html, `${label}: undefined`).not.toMatch(/\bundefined\b/);
  const text = await main.innerText();
  // 숫자 토큰으로서의 -0 / −0 / -0.0 (예: '-0.0', '-0%'). 날짜·코드의 하이픈은 앞뒤가 숫자·점이라 제외된다
  expect(text, `${label}: -0`).not.toMatch(/(?<![\d.])[-−]0(?:\.0+)?(?![\d.])/);
}

test.describe('P3-7: 고정 행·연도 우선 열·단위', () => {
  test('고정 21행 + 출처 행이 정해진 순서이고, 연도는 최신 순 묶음 머리글이다', async ({
    page,
  }) => {
    const resp = await page.goto(pair);
    expect(resp?.status()).toBe(200);
    await expect(page.getByRole('heading', { level: 1, name: '재무 비교' })).toBeVisible();
    const labels = await page
      .locator('[data-testid^="compare-row-"] > th[scope="row"]')
      .allTextContents();
    expect(labels.map((t) => t.trim())).toEqual(ROW_LABELS);

    const years = await page.locator('thead th[scope="colgroup"]').allTextContents();
    expect(years.map((t) => t.trim())).toEqual([
      `${Y0}년 사업연도`,
      `${Y1}년 사업연도`,
      `${Y2}년 사업연도`,
      `${Y3}년 사업연도`,
      `${Y4}년 사업연도`,
    ]);
    // 최신 연도 묶음은 A, B, 차이 (3열), 나머지는 A, B (2열)
    const spans = await page
      .locator('thead th[scope="colgroup"]')
      .evaluateAll((els) => els.map((e) => (e as HTMLTableCellElement).colSpan));
    expect(spans).toEqual([3, 2, 2, 2, 2]);
    await expect(page.getByTestId(`compare-col-${Y0}-${A}`)).toContainText('엘앤에프');
    await expect(page.getByTestId(`compare-col-${Y0}-${B}`)).toContainText('포스코퓨처엠');
    await expect(page.getByTestId(`compare-col-${Y0}-diff`)).toContainText('차이 (A − B)');
  });

  test('억원(기본): 소수 1자리 값, 차이 열은 정확한 차이에 부호', async ({ page }) => {
    await page.goto(pair);
    // [Y0 A, Y0 B, Y0 차이, Y1 A, Y1 B, ...]
    await expect(cells(page, 'revenue').nth(0)).toHaveText('2,500.0');
    await expect(cells(page, 'revenue').nth(1)).toHaveText('1,000.0');
    await expect(cells(page, 'revenue').nth(2)).toHaveText('+1,500.0');
    await expect(cells(page, 'revenue').nth(3)).toHaveText('2,000.0');
    await expect(cells(page, 'operating_income').nth(0)).toHaveText('250.0');
    await expect(cells(page, 'total_assets').nth(0)).toHaveText('5,000.0');
    await expect(cells(page, 'total_equity').nth(1)).toHaveText('1,000.0');
    await expect(page.getByRole('table')).toContainText('억원');
  });

  test('단위 선택은 URL 에 담기고(unit=mil, unit=won) 값이 바뀌며 새로고침해도 유지된다', async ({
    page,
  }) => {
    await page.goto(`${pair}&unit=won`);
    await expect(cells(page, 'revenue').nth(0)).toHaveText('250,000,000,000');
    await expect(cells(page, 'revenue').nth(2)).toHaveText('+150,000,000,000');
    await page.goto(`${pair}&unit=mil`);
    await expect(cells(page, 'revenue').nth(0)).toHaveText('250,000');
    await expect(page.getByRole('radio', { name: '백만원' })).toBeChecked();
    await page.reload();
    await expect(cells(page, 'revenue').nth(0)).toHaveText('250,000');
    await expect(page.getByRole('radio', { name: '백만원' })).toBeChecked();
  });

  test('옵션 폼으로 단위를 바꾸면 URL 이 갱신되고 값이 바뀐다', async ({ page }) => {
    await page.goto(pair);
    await page.getByRole('radio', { name: '원', exact: true }).check();
    await page.getByRole('button', { name: '적용' }).click();
    await expect(page).toHaveURL(/unit=won/);
    await expect(page).toHaveURL(new RegExp(`a=${A}`));
    await expect(page).toHaveURL(new RegExp(`b=${B}`));
    await expect(cells(page, 'revenue').nth(0)).toHaveText('250,000,000,000');
  });

  test('3월 결산 회사는 결산일을 헤더에 보여 주고 같은 연도 결산일이 다르면 각주가 있다', async ({
    page,
  }) => {
    await page.goto(`/compare?a=${A}&b=${C.MAR.code}`);
    await expect(page.getByTestId(`compare-col-${Y0}-${A}`)).toContainText(`${Y0}.12.31 결산`);
    await expect(page.getByTestId(`compare-col-${Y0}-${C.MAR.code}`)).toContainText(
      `${Y0}.03.31 결산`,
    );
    await expect(page.getByTestId(`compare-col-${Y0}-${C.MAR.code}`)).toContainText(
      '12월 결산 아님',
    );
    await expect(page.getByTestId('compare-footnotes')).toContainText('결산일이 다릅니다');
  });
});

test.describe('P3-8: 비율과 분모 규칙', () => {
  test('비율 6개는 정확한 값이다 (엘앤에프 최신 연도)', async ({ page }) => {
    await page.goto(pair);
    await expect(cells(page, 'operating_margin').nth(0)).toHaveText('10.0%');
    await expect(cells(page, 'net_margin').nth(0)).toHaveText('8.0%');
    await expect(cells(page, 'debt_ratio').nth(0)).toHaveText('66.7%');
    await expect(cells(page, 'current_ratio').nth(0)).toHaveText('150.0%');
    await expect(cells(page, 'equity_ratio').nth(0)).toHaveText('60.0%');
    await expect(cells(page, 'roe').nth(0)).toHaveText('6.7%');
    // 포스코퓨처엠: 부채비율 80.0%, 차이 열 -13.3%p (정확한 값에서 계산)
    await expect(cells(page, 'debt_ratio').nth(1)).toHaveText('80.0%');
    await expect(cells(page, 'debt_ratio').nth(2)).toHaveText('-13.3%p');
    await expect(cells(page, 'operating_margin').nth(2)).toHaveText('0.0%p');
  });

  test('자본잠식·매출 0·유동부채 0 은 "—" 과 사유이고 숫자가 아니다 (NaN/Infinity/-0 없음)', async ({
    page,
  }) => {
    await page.goto(`/compare?a=${C.NEG.code}&b=${A}`);
    await expect(page.getByTestId('compare-table')).toBeVisible();
    // 자본총계 < 0 → 부채비율·ROE 자본잠식
    for (const key of ['debt_ratio', 'roe']) {
      const c = cells(page, key).nth(0);
      await expect(c).toContainText('자본잠식');
      await expect(c).not.toContainText('%');
    }
    // 매출 0 → 영업이익률·순이익률 분모 0
    for (const key of ['operating_margin', 'net_margin']) {
      await expect(cells(page, key).nth(0)).toContainText('분모 0');
    }
    // 유동부채 0 → 유동비율 분모 0
    await expect(cells(page, 'current_ratio').nth(0)).toContainText('분모 0');
    // 음수 자본/자산 = 음수 % (분자가 음수일 뿐 분모는 양수)
    await expect(cells(page, 'equity_ratio').nth(0)).toHaveText('-33.3%');
    // 자본총계 -50.0억, 반올림 후 0 이 되는 -400,000 원은 부호 없는 0.0
    await expect(cells(page, 'total_equity').nth(0)).toHaveText('-50.0');
    await expect(cells(page, 'retained_earnings').nth(0)).toHaveText('0.0');
    await expectNoBadNumbers(page, '자본잠식 회사');
  });

  test('모든 시드 회사 조합·단위에서 화면에 NaN/Infinity/undefined/-0 이 없다', async ({
    page,
  }) => {
    const codes = Object.values(C).map((x) => x.code);
    for (const code of codes) {
      for (const unit of ['eok', 'mil', 'won']) {
        await page.goto(`/compare?a=${code}&b=${A}&unit=${unit}`);
        await expect(page.getByRole('heading', { level: 1, name: '재무 비교' })).toBeVisible();
        await expectNoBadNumbers(page, `${code}/${unit}`);
      }
    }
    // -0 가드가 실제로 작동하는 -400,000 원: 백만원에서도 '0'
    await page.goto(`/compare?a=${C.NEG.code}&unit=mil`);
    await expect(cells(page, 'retained_earnings').nth(0)).toHaveText('0');
  });
});

test.describe('P3-9: 증감률', () => {
  test('양수·양수는 부호 있는 %, 전환 라벨, 전년 없음은 데이터 없음', async ({ page }) => {
    // 엘앤에프 단독: 열 = Y0, Y1, Y2, Y3, Y4
    await page.goto(`/compare?a=${A}`);
    await expect(cells(page, 'revenue_yoy').nth(0)).toHaveText('+25.0%');
    await expect(cells(page, 'revenue_yoy').nth(1)).toHaveText('+33.3%');
    await expect(cells(page, 'revenue_yoy').nth(2)).toHaveText('+25.0%');
    await expect(cells(page, 'revenue_yoy').nth(3)).toHaveText('+20.0%');
    // Y4 의 전년 데이터는 없다 → 데이터 없음
    await expect(cells(page, 'revenue_yoy').nth(4)).toContainText('데이터 없음');
    await expect(cells(page, 'revenue_yoy').nth(4)).not.toContainText('%');
  });

  test('영업이익·당기순이익: 흑자전환·적자전환·적자지속과 매출 변화 없음(0.0%)', async ({
    page,
  }) => {
    // 전환 회사 단독 (영업이익·순이익 모두 +10, -5, -3, +4, +8 → 열 Y0..Y4)
    await page.goto(`/compare?a=${C.SWING.code}`);
    for (const key of ['operating_income_yoy', 'net_income_yoy']) {
      await expect(cells(page, key).nth(0)).toHaveText('+100.0%'); // +4 → +8
      await expect(cells(page, key).nth(1)).toHaveText('흑자전환'); // -3 → +4
      await expect(cells(page, key).nth(2)).toHaveText('적자지속'); // -5 → -3
      await expect(cells(page, key).nth(3)).toHaveText('적자전환'); // +10 → -5
      await expect(cells(page, key).nth(4)).toContainText('데이터 없음');
    }
    // 매출은 100 으로 고정이라 0.0% (0 이면 + 도 - 도 붙지 않는다)
    for (const i of [0, 1, 2, 3])
      await expect(cells(page, 'revenue_yoy').nth(i)).toHaveText('0.0%');
    await expectNoBadNumbers(page, '전환 회사');
  });

  test('최근 상장 회사: 전년이 없는 Y1 은 데이터 없음, Y0 는 %', async ({ page }) => {
    await page.goto(`/compare?a=${C.IPO.code}`);
    await expect(cells(page, 'revenue_yoy').nth(0)).toHaveText('+50.0%'); // 30 → 45
    await expect(cells(page, 'revenue_yoy').nth(1)).toContainText('데이터 없음');
  });

  test('기준이 바뀐 해의 증감률은 "기준 변경" 이다 (연결 → 별도)', async ({ page }) => {
    await page.goto(`/compare?a=${C.BASIS.code}`);
    await expect(cells(page, 'revenue_yoy').nth(0)).toContainText('기준 변경');
    await expect(cells(page, 'revenue_yoy').nth(0)).not.toContainText('%');
    // Y1 → Y2 는 둘 다 별도라 계산한다 (55 → 60... Y2: 60, Y1: 65 → +8.3%)
    await expect(cells(page, 'revenue_yoy').nth(1)).toHaveText('+8.3%');
  });
});

test.describe('P3-10: 연결/별도 기준', () => {
  test('열마다 연결/별도 배지, 기준 혼합 경고, 다른 기준 사이 차이는 "기준 다름"', async ({
    page,
  }) => {
    await page.goto(`/compare?a=${A}&b=${C.ECO_BM.code}`);
    await expect(page.getByTestId(`compare-col-${Y0}-${A}`)).toContainText('연결');
    await expect(page.getByTestId(`compare-col-${Y0}-${C.ECO_BM.code}`)).toContainText('별도');
    const notice = page.getByTestId('compare-notice-basis_mixed');
    await expect(notice).toBeVisible();
    await expect(notice).toContainText('경고');
    await expect(notice).toContainText('연결/별도');
    await expect(cells(page, 'revenue').nth(2)).toContainText('기준 다름');
  });

  test('"연결만" 은 URL 에 basis=cfs 로 담기고 새로고침해도 유지되며 별도 전용 회사는 데이터 없음', async ({
    page,
  }) => {
    await page.goto(`/compare?a=${A}&b=${C.ECO_BM.code}`);
    await page.getByRole('radio', { name: '연결만' }).check();
    await page.getByRole('button', { name: '적용' }).click();
    await expect(page).toHaveURL(/basis=cfs/);
    await expect(page.getByTestId('compare-notice-basis_missing')).toContainText('에코프로비엠');
    await expect(page.getByTestId('compare-notice-basis_mixed')).toHaveCount(0);
    // 에코프로비엠 열은 모두 데이터 없음
    await expect(cells(page, 'revenue').nth(1)).toContainText('데이터 없음');
    await page.reload();
    await expect(page).toHaveURL(/basis=cfs/);
    await expect(page.getByRole('radio', { name: '연결만' })).toBeChecked();
    await expect(cells(page, 'revenue').nth(0)).toHaveText('2,500.0');
  });

  test('"별도만": 연결 전용 회사의 열이 데이터 없음이고 URL 에 basis=ofs', async ({ page }) => {
    await page.goto(`/compare?a=${A}&b=${C.ECO_BM.code}&basis=ofs`);
    await expect(page.getByRole('radio', { name: '별도만' })).toBeChecked();
    await expect(cells(page, 'revenue').nth(0)).toContainText('데이터 없음');
    await expect(cells(page, 'revenue').nth(1)).toHaveText('1,000.0'); // 에코프로비엠 Y0 매출 1,000억 (100 × 10억 원)
  });
});

test.describe('P3-11: 없는 값과 데이터 없는 회사', () => {
  test('금융업: 매출액·유동자산은 "—" 와 접근 가능한 이름 "데이터 없음" 이고 0 이 아니다', async ({
    page,
  }) => {
    await page.goto(`/compare?a=${C.FIN.code}&b=${A}`);
    const revenueRow = row(page, 'revenue');
    const missing = revenueRow.getByRole('cell', { name: /데이터 없음/ });
    // 금융업 5개 연도 열 + 한쪽 값이 없는 차이 열 (모두 데이터 없음)
    await expect(missing).toHaveCount(6);
    for (const i of [0, 3, 5, 7, 9]) {
      await expect(cells(page, 'revenue').nth(i)).not.toHaveText('0');
      await expect(cells(page, 'revenue').nth(i)).not.toHaveText('0.0');
    }
    await expect(
      row(page, 'current_assets').getByRole('cell', { name: /데이터 없음/ }),
    ).toHaveCount(6);
    // 원문 계정 영업이익(손실) 각주와 값
    await expect(page.getByTestId('compare-footnotes')).toContainText("원문 계정 '영업이익(손실)'");
    await expect(cells(page, 'operating_income').nth(0)).toHaveText('500.0'); // Y0: 50 × 10억 원 = 500억
  });

  test('최근 상장: 시작 전 연도 열은 모두 데이터 없음', async ({ page }) => {
    await page.goto(`/compare?a=${C.IPO.code}`);
    for (const i of [2, 3, 4]) {
      await expect(cells(page, 'revenue').nth(i)).toContainText('데이터 없음');
      await expect(cells(page, 'total_assets').nth(i)).toContainText('데이터 없음');
    }
    await expect(cells(page, 'revenue').nth(0)).toHaveText('450.0');
  });

  test('재무 데이터가 없는 회사는 슬롯에 인라인 안내이고 상태 200, 표는 나머지 회사만', async ({
    page,
  }) => {
    const resp = await page.goto(`/compare?a=${C.NODATA.code}&b=${A}`);
    expect(resp?.status()).toBe(200);
    await expect(page.getByTestId('compare-slot-problem-a')).toContainText(
      '재무 데이터가 없습니다',
    );
    await expect(page.getByTestId('compare-table')).toBeVisible();
    await expect(page.getByTestId(`compare-col-${Y0}-${A}`)).toBeVisible();
    await expect(page.getByTestId(`compare-col-${Y0}-${C.NODATA.code}`)).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // 단독이면 표가 없다
    const only = await page.goto(`/compare?a=${C.NODATA.code}`);
    expect(only?.status()).toBe(200);
    await expect(page.getByTestId('compare-table')).toHaveCount(0);
  });

  test('연도가 하나도 적재되지 않았으면 안내하고, 관리자에게만 갱신 링크가 보인다', async ({
    page,
  }) => {
    await db.execute(sql`TRUNCATE TABLE fin_load_period`);
    try {
      const resp = await page.goto('/compare');
      expect(resp?.status()).toBe(200);
      await expect(page.getByTestId('compare-notice-no_years')).toContainText(
        '재무 데이터를 아직 불러오지 않았습니다',
      );
      await expect(page.getByTestId('compare-admin-hint')).toHaveCount(0);
      await loginAsAdminApi(page);
      await page.goto('/compare');
      await expect(page.getByTestId('compare-admin-hint')).toContainText(
        '상태 화면에서 재무 데이터 지금 갱신',
      );
      await expect(page.getByTestId('compare-admin-hint').getByRole('link')).toHaveAttribute(
        'href',
        '/status',
      );
    } finally {
      await becomeVisitor(page);
      await seedAll();
    }
  });
});

test.describe('P3-12: 통화', () => {
  test('USD 열은 통화 배지와 단위, 차이 열은 "—", 환산 없음 안내, 같은 회사 증감률은 계산', async ({
    page,
  }) => {
    await page.goto(`/compare?a=${C.USD.code}&b=${A}`);
    const head = page.getByTestId(`compare-col-${Y0}-${C.USD.code}`);
    await expect(head).toContainText('통화 USD');
    await expect(head).toContainText('단위: 억 USD');
    await expect(page.getByTestId(`compare-col-${Y0}-${A}`)).not.toContainText('USD');
    // 61.8억 USD
    await expect(cells(page, 'revenue').nth(0)).toHaveText('61.8');
    // 차이 열(Y0): 모든 금액·비율 행이 — (통화 다름)
    for (const key of ['revenue', 'total_assets', 'operating_margin', 'debt_ratio']) {
      await expect(cells(page, key).nth(2)).toContainText('통화 다름');
      await expect(cells(page, key).nth(2)).not.toContainText(/\d/);
    }
    await expect(page.getByTestId('compare-notice-non_krw')).toContainText('환산 없음');
    // 같은 회사의 증감률은 계산한다: 61.8 / 62.7 → -1.4%
    await expect(cells(page, 'revenue_yoy').nth(0)).toHaveText('-1.4%');
  });

  test('통화가 바뀐 해(원화 → USD)의 증감률은 "통화 변경" 이다', async ({ page }) => {
    await page.goto(`/compare?a=${C.CCY.code}`);
    // 열 = Y0, Y1, Y2, Y3, Y4. Y2 vs Y3 만 통화가 다르다
    await expect(cells(page, 'revenue_yoy').nth(2)).toContainText('통화 변경');
    await expect(cells(page, 'revenue_yoy').nth(0)).toHaveText('0.0%');
    await expect(cells(page, 'revenue_yoy').nth(1)).toHaveText('0.0%');
    await expect(page.getByTestId(`compare-col-${Y2}-${C.CCY.code}`)).toContainText('통화 USD');
    await expect(page.getByTestId(`compare-col-${Y3}-${C.CCY.code}`)).not.toContainText('USD');
  });
});

test.describe('P3-13: 회사 선택, 같은 회사 방지, URL 복원, 잘못된 입력', () => {
  test('키보드만으로 회사 A, B 를 고르고(검색 결과는 재무 데이터가 있는 회사만) B 결과에서 A 는 빠진다', async ({
    page,
  }) => {
    await page.goto('/compare');
    const comboA = page.getByRole('combobox', { name: '회사 A' });
    await waitForHydrated(comboA);
    await comboA.focus();
    await comboA.fill('엘앤에프');
    // 같은 이름의 비상장·'엘앤에프플러스' 는 재무 데이터가 없어 나오지 않는다
    // P3-M4: 추세 차트의 지표 <select> 도 role=option 을 18개 갖는다. 회사 검색 목록(listbox)으로 범위를 좁힌다
    const options = page.getByRole('listbox').getByRole('option');
    await expect(options).toHaveCount(1);
    await expect(options.first()).toContainText('엘앤에프');
    await expect(options.first()).toContainText('066970');
    await comboA.press('ArrowDown');
    await expect(options.first()).toHaveAttribute('aria-selected', 'true');
    await comboA.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/compare\\?a=${A}$`));
    await expect(page.getByText('선택됨: 엘앤에프')).toBeVisible();
    await expect(page.getByText('비교할 두 번째 회사를 선택하세요')).toBeVisible();

    const comboB = page.getByRole('combobox', { name: '회사 B' });
    await waitForHydrated(comboB);
    await comboB.fill('엘앤에프');
    // 이미 A 로 고른 회사는 결과에서 빠지고, "데이터 없음" 이 아니라 이미 고른 회사라는 안내가 보인다 (같은 회사 선택 불가)
    const excludedHint = '회사 A에서 이미 고른 회사입니다. 다른 회사를 검색하세요.';
    await expect(page.getByText(excludedHint).first()).toBeVisible();
    await expect(page.getByText('사업보고서 재무 데이터가 있는 회사만 검색됩니다')).toHaveCount(0);
    await expect(page.getByRole('listbox').getByRole('option')).toHaveCount(0);
    // 스크린 리더용 상태 문구도 같은 의미이다
    await expect(page.getByRole('status').filter({ hasText: excludedHint })).toHaveCount(1);

    await comboB.fill('포스코퓨처엠');
    await expect(page.getByRole('listbox').getByRole('option')).toHaveCount(1);
    await comboB.press('ArrowDown');
    await comboB.press('Enter');
    await expect(page).toHaveURL(new RegExp(`a=${A}&b=${B}`));
    await expect(page.getByTestId('compare-table')).toBeVisible();
    await expect(page.getByTestId(`compare-col-${Y0}-${B}`)).toContainText('포스코퓨처엠');
  });

  test('A 만 고르면 "두 번째 회사를 선택하세요" 는 오류가 아니라 안내 수준으로 표시된다', async ({
    page,
  }) => {
    await page.goto(`/compare?a=${A}`);
    const hint = page.getByText('비교할 두 번째 회사를 선택하세요');
    await expect(hint).toBeVisible();
    // 선택을 유도하는 안내이므로 "안내" 라벨이고 "오류" 라벨이 아니다 (색만이 아니라 텍스트 라벨로 수준을 전달)
    const box = page.getByTestId('compare-slot-problem-b');
    await expect(box).toContainText('안내');
    await expect(box).not.toContainText('오류');
    // 표는 A 한 회사만 그려지고 차이 열이 없다
    await expect(page.getByTestId(`compare-col-${Y0}-diff`)).toHaveCount(0);
  });

  test('재무 데이터가 없는 회사는 검색되지 않고 안내만 나온다', async ({ page }) => {
    await page.goto('/compare');
    const comboA = page.getByRole('combobox', { name: '회사 A' });
    await waitForHydrated(comboA);
    await comboA.fill(C.NODATA.name);
    await expect(
      page.getByText('사업보고서 재무 데이터가 있는 회사만 검색됩니다').first(),
    ).toBeVisible();
    await expect(page.getByRole('listbox').getByRole('option')).toHaveCount(0);
  });

  test('새로고침하면 URL 의 A, B, 단위, 기준이 그대로 복원된다', async ({ page }) => {
    await page.goto(`${pair}&unit=mil&basis=cfs`);
    await expect(page.getByText('선택됨: 엘앤에프')).toBeVisible();
    await expect(page.getByText('선택됨: 포스코퓨처엠')).toBeVisible();
    await expect(page.getByRole('radio', { name: '백만원' })).toBeChecked();
    await expect(page.getByRole('radio', { name: '연결만' })).toBeChecked();
    await expect(page.getByRole('table')).toContainText('백만원');
    await page.reload();
    await expect(page.getByText('선택됨: 엘앤에프')).toBeVisible();
    await expect(page.getByRole('radio', { name: '백만원' })).toBeChecked();
    await expect(cells(page, 'revenue').nth(0)).toHaveText('250,000');
    await expect(page.getByRole('combobox', { name: '회사 A' })).toHaveValue('엘앤에프');
    await expect(page.getByRole('combobox', { name: '회사 B' })).toHaveValue('포스코퓨처엠');
  });

  test('빠른 선택 칩(관심 회사), A·B 바꾸기, 지우기는 링크로 동작한다', async ({ page }) => {
    await page.goto('/compare');
    const quick = page.getByTestId('compare-quick-picks');
    await expect(quick.getByRole('link', { name: '엘앤에프' })).toBeVisible();
    await quick.getByRole('link', { name: '엘앤에프' }).click();
    await expect(page).toHaveURL(new RegExp(`a=${A}$`));
    // 이미 고른 회사는 링크가 아니라 "선택됨" 텍스트
    await expect(quick.getByRole('link', { name: '엘앤에프' })).toHaveCount(0);
    await expect(quick).toContainText('(선택됨)');
    await quick.getByRole('link', { name: '포스코퓨처엠' }).click();
    await expect(page).toHaveURL(new RegExp(`a=${A}&b=${B}`));
    await page.getByTestId('compare-swap').click();
    await expect(page).toHaveURL(new RegExp(`a=${B}&b=${A}`));
    await page.getByRole('link', { name: /지우기\s*:\s*회사 A/ }).click();
    await expect(page).toHaveURL(new RegExp(`/compare\\?b=${A}$`));
  });

  test('잘못된 입력은 상태 200 과 인라인 안내이며 오류 화면·결과 대화상자가 없다', async ({
    page,
  }) => {
    const cases: Array<{ url: string; text: RegExp; testId: string }> = [
      { url: '/compare?a=abc', text: /8자리 숫자.*abc/, testId: 'compare-slot-problem-a' },
      { url: '/compare?b=1234567', text: /8자리 숫자.*1234567/, testId: 'compare-slot-problem-b' },
      {
        url: '/compare?a=99999999',
        text: /99999999.*해당하는 회사가 없습니다/,
        testId: 'compare-slot-problem-a',
      },
      {
        url: `/compare?a=${A}&b=${A}`,
        text: /같은 회사를 두 번 선택할 수 없습니다/,
        testId: 'compare-slot-problem-b',
      },
    ];
    for (const c of cases) {
      const resp = await page.goto(c.url);
      expect(resp?.status(), c.url).toBe(200);
      await expect(page.getByTestId(c.testId), c.url).toContainText(c.text);
      await expect(page.getByRole('dialog'), c.url).toHaveCount(0);
      await expect(page.getByRole('heading', { level: 1, name: '재무 비교' }), c.url).toBeVisible();
    }
    // 같은 회사는 A 만 남아 표가 그려진다
    await expect(page.getByTestId('compare-table')).toBeVisible();
    // 알 수 없는 unit/basis 는 조용히 기본값
    const resp = await page.goto(`${pair}&unit=zz&basis=zz`);
    expect(resp?.status()).toBe(200);
    await expect(page.getByRole('radio', { name: '억원' })).toBeChecked();
    await expect(page.getByRole('radio', { name: '자동 (연결 우선)' })).toBeChecked();
    await expect(cells(page, 'revenue').nth(0)).toHaveText('2,500.0');
  });

  test('잘못된 입력의 스크립트 문자열은 글자로만 보이고 실행되지 않는다', async ({ page }) => {
    const payload = '<img src=x onerror=window.__xss=1>';
    await page.goto(`/compare?a=${encodeURIComponent(payload)}`);
    await expect(page.getByTestId('compare-slot-problem-a')).toContainText('<img src=x');
    expect(
      await page.evaluate(() => (window as unknown as { __xss?: number }).__xss),
    ).toBeUndefined();
    await expect(page.locator('main img')).toHaveCount(0);
  });

  test('주 메뉴에 "재무 비교" 가 방문자에게도 보이고 현재 위치로 표시된다', async ({ page }) => {
    await page.goto('/feed');
    const link = page.getByRole('link', { name: '재무 비교', exact: true });
    await expect(link).toBeVisible();
    await link.click();
    await expect(page).toHaveURL(/\/compare$/);
    await expect(page.getByRole('link', { name: '재무 비교', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });
});

test.describe('P3-14: 방문해도 아무것도 만들지 않는다', () => {
  test('보기·단위/기준 전환·검색 후에도 작업·원장·LLM 호출·감사·상한 버킷이 같고 외부 요청이 없다', async ({
    page,
  }) => {
    const before = await sideEffectCounts(db);
    const external: string[] = [];
    page.on('request', (r) => {
      const u = new URL(r.url());
      if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') external.push(r.url());
    });
    await page.goto(pair);
    await page.getByRole('radio', { name: '백만원' }).check();
    await page.getByRole('radio', { name: '연결만' }).check();
    await page.getByRole('button', { name: '적용' }).click();
    await expect(page).toHaveURL(/unit=mil/);
    const comboA = page.getByRole('combobox', { name: '회사 A' });
    await waitForHydrated(comboA);
    // B 로 고른 포스코퓨처엠은 A 결과에서 빠지므로 다른 회사(에코프로비엠)를 검색한다
    await comboA.fill('에코프로비엠');
    await expect(page.getByRole('listbox').getByRole('option').first()).toBeVisible();
    await page.goto(`/compare?a=${C.NODATA.code}&b=abc`);
    await page.goto('/compare?a=99999999');
    await expect(page.getByRole('heading', { level: 1, name: '재무 비교' })).toBeVisible();
    expect(external, '외부 도메인으로 나간 요청').toEqual([]);
    expect(await sideEffectCounts(db)).toEqual(before);
  });

  test('공개 검색 API 는 세션 없이 200 이고 재무 데이터 필터, 교차 사이트 403, 잘못된 입력 400', async ({
    page,
  }) => {
    const ok = await page.request.get('/api/compare/companies/search?q=엘앤에프');
    expect(ok.status()).toBe(200);
    const body = (await ok.json()) as { items: Array<{ corpCode: string }> };
    expect(body.items.map((i) => i.corpCode)).toEqual([A]);
    const cross = await page.request.get('/api/compare/companies/search?q=엘앤에프', {
      headers: { 'Sec-Fetch-Site': 'cross-site' },
    });
    expect(cross.status()).toBe(403);
    const bad = await page.request.get('/api/compare/companies/search?q=');
    expect(bad.status()).toBe(400);
  });
});

test.describe('P3-17: 출처 링크와 표기', () => {
  test('저장된 공시는 /filings/{rceptNo}, 나머지는 DART 뷰어(새 탭, noopener noreferrer)이고 출처가 표시된다', async ({
    page,
  }) => {
    await page.goto(pair);
    const sourceRow = page.getByTestId('compare-row-source');
    const stored = sourceRow.getByRole('link', { name: `엘앤에프 ${Y0} 사업보고서 출처` });
    await expect(stored).toHaveAttribute('href', `/filings/${LNF_RCEPT_LATEST}`);
    await expect(stored).not.toHaveAttribute('target', '_blank');
    // 접근 가능한 이름은 보이는 텍스트("보기")로 시작하고 회사·연도 설명을 포함한다 (label-content-name-mismatch 방지)
    await expect(stored).toHaveAccessibleName(new RegExp(`^보기.*엘앤에프 ${Y0} 사업보고서 출처`));
    await expect(stored).not.toHaveAttribute('aria-label', /.+/);

    const dart = sourceRow.getByRole('link', { name: `포스코퓨처엠 ${Y0} 사업보고서 출처` });
    await expect(dart).toHaveAttribute(
      'href',
      new RegExp(`dart\\.fss\\.or\\.kr.*${rceptOf(B, Y0)}`),
    );
    await expect(dart).toHaveAttribute('target', '_blank');
    await expect(dart).toHaveAccessibleName(
      new RegExp(`^보기.*포스코퓨처엠 ${Y0} 사업보고서 출처`),
    );
    await expect(dart).toHaveAttribute('rel', /noopener/);
    await expect(dart).toHaveAttribute('rel', /noreferrer/);
    // 같은 회사의 다른 연도(저장된 공시 아님)도 DART
    const lnfPrev = sourceRow.getByRole('link', { name: `엘앤에프 ${Y1} 사업보고서 출처` });
    await expect(lnfPrev).toHaveAttribute('href', new RegExp(`${rceptOf(A, Y1)}`));
    await expect(lnfPrev).toHaveAttribute('target', '_blank');
    // 차이 열은 출처 없음
    await expect(sourceRow.locator('td').nth(2)).toContainText('해당 없음');
    await expect(page.getByText('출처: 금융감독원 DART')).toBeVisible();

    // 저장된 공시 링크는 앱 안의 공시 상세로 이동한다
    await stored.click();
    await expect(page).toHaveURL(new RegExp(`/filings/${LNF_RCEPT_LATEST}$`));
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  });
});

test.describe('P3-21: 접근성·반응형 구조', () => {
  test('표는 이름 있는 포커스 가능한 스크롤 영역 안에 있고 머리글 scope 가 모두 지정된다', async ({
    page,
  }) => {
    await page.goto(pair);
    const region = page.getByRole('region', { name: '재무 비교 표 (가로 스크롤)' });
    await expect(region).toHaveAttribute('tabindex', '0');
    await region.focus();
    await expect(region).toBeFocused();
    // 캡션과 scope
    await expect(page.locator('table caption')).toContainText('엘앤에프 대 포스코퓨처엠');
    expect(await page.locator('table th:not([scope])').count()).toBe(0);
    expect(await page.locator('table th[scope="colgroup"]').count()).toBe(5);
    // 항목 머리글 1 + 회사·차이 열 11
    expect(await page.locator('table thead th[scope="col"]').count()).toBe(1 + 11);
    // 행 머리글: 21 행 + 출처 행
    expect(await page.locator('table th[scope="row"]').count()).toBe(22);
    expect(await page.locator('table th[scope="rowgroup"]').count()).toBe(4);
    // 숫자만이 아니라 표 안의 데이터 셀이 모두 텍스트를 가진다 ("—" 은 sr-only 사유 포함)
    const empty = await page
      .locator('td')
      .evaluateAll((els) => els.filter((e) => (e.textContent ?? '').trim() === '').length);
    expect(empty).toBe(0);
  });

  test('좁은 화면에서 페이지는 가로로 넘치지 않고 표 영역만 스크롤된다 (axe 심각·치명 0)', async ({
    page,
  }) => {
    await page.goto(pair);
    await expect(page.getByTestId('compare-table')).toBeVisible();
    await expectNoHorizontalScroll(page, '재무 비교');
    const width = page.viewportSize()!.width;
    const region = page.getByTestId('compare-table-region');
    const dims = await region.evaluate((e) => ({ sw: e.scrollWidth, cw: e.clientWidth }));
    if (width <= 400)
      expect(dims.sw, '375px 에서는 표 영역이 가로 스크롤된다').toBeGreaterThan(dims.cw);
    await expectNoSeriousAxe(page, `재무 비교 @${width}px`);
  });

  test('선택기·옵션·표가 있는 모든 상태에서 axe 심각·치명 위반이 없다', async ({ page }) => {
    for (const url of [
      '/compare',
      `/compare?a=${A}`,
      `/compare?a=${C.USD.code}&b=${C.ECO_BM.code}&unit=won`,
      `/compare?a=${C.NEG.code}&b=${C.FIN.code}`,
      `/compare?a=abc&b=${C.NODATA.code}`,
    ]) {
      await page.goto(url);
      await expect(page.getByRole('heading', { level: 1, name: '재무 비교' })).toBeVisible();
      await expectNoSeriousAxe(page, url);
    }
  });
});

// ---------------------------------------------------------------------------
// P3-M4: 추세 차트 (D8, P3-21, S13)
// ---------------------------------------------------------------------------

/** 현재 URL 의 쿼리를 객체로 (GET 폼 제출은 파라미터 순서가 정규형이 아니라 값으로 비교한다) */
const paramsOf = (page: Page) => Object.fromEntries(new URL(page.url()).searchParams);
const chart = (page: Page) => page.getByTestId('compare-chart');
const metricSelect = (page: Page) => page.getByTestId('compare-chart-metric');

test.describe('P3-M4 D8: 추세 차트', () => {
  test('기본 지표는 매출액이고, 표와 같은 값을 정확한 좌표에 그린다 (오래된 해 → 최신 해)', async ({
    page,
  }) => {
    const resp = await page.goto(pair);
    expect(resp?.status()).toBe(200);
    await expect(chart(page)).toHaveAttribute('data-state', 'ok');
    await expect(page.getByRole('heading', { level: 2, name: '추세 차트' })).toBeVisible();
    await expect(metricSelect(page)).toHaveValue('revenue');
    const svg = page.getByTestId('compare-chart-svg');
    await expect(svg).toHaveAttribute('role', 'img');
    await expect(svg).toHaveAttribute('viewBox', '0 0 400 240');
    // 엘앤에프 매출 100·120·150·200·250 (10억 × 100 = 1,000억 … 2,500억), 포스코퓨처엠 80·85·90·95·100
    // y = 200 − (값 ÷ 최댓값 250) × 170, x = 40 + 80 × 인덱스 (연도 오름차순)
    await expect(page.getByTestId('compare-chart-series-a').locator('path')).toHaveAttribute(
      'd',
      'M40.0 132.0 L120.0 118.4 L200.0 98.0 L280.0 64.0 L360.0 30.0',
    );
    await expect(page.getByTestId('compare-chart-series-b').locator('path')).toHaveAttribute(
      'd',
      'M40.0 145.6 L120.0 142.2 L200.0 138.8 L280.0 135.4 L360.0 132.0',
    );
    // 표식: A 는 원형 5개, B 는 사각형 5개 (색에만 의존하지 않는다)
    await expect(page.getByTestId('compare-chart-series-a').locator('circle')).toHaveCount(5);
    await expect(page.getByTestId('compare-chart-series-a').locator('rect')).toHaveCount(0);
    await expect(page.getByTestId('compare-chart-series-b').locator('rect')).toHaveCount(5);
    await expect(page.getByTestId('compare-chart-series-b').locator('circle')).toHaveCount(0);
    // 선 모양: B 만 점선
    await expect(page.getByTestId('compare-chart-series-a').locator('path')).not.toHaveAttribute(
      'stroke-dasharray',
      /.+/,
    );
    await expect(page.getByTestId('compare-chart-series-b').locator('path')).toHaveAttribute(
      'stroke-dasharray',
      '6 4',
    );
    // 연도 라벨은 왼쪽이 오래된 해
    await expect(svg.locator('text[text-anchor="middle"]')).toHaveText([
      String(Y4),
      String(Y3),
      String(Y2),
      String(Y1),
      String(Y0),
    ]);
    // 0 기준선(강조)과 최댓값 눈금 라벨
    await expect(page.getByTestId('compare-chart-zero-line')).toHaveAttribute('y1', '200.0');
    await expect(svg).toContainText('2,500.0');
    // 모바일에서 페이지가 넘치지 않는다
    await expectNoHorizontalScroll(page, '추세 차트');
  });

  test('텍스트 대안: 접근 가능한 이름·설명·캡션·범례가 값을 글자로 담고 표와 같은 값이다', async ({
    page,
  }) => {
    await page.goto(pair);
    const svg = page.getByTestId('compare-chart-svg');
    // aria-labelledby 가 제목과 설명 두 요소를 가리키므로 이름은 제목으로 시작하고 설명이 이어진다
    await expect(svg).toHaveAccessibleName(/^매출액 추세 \(억원\) 매출액, 사업연도별 추세\./);
    await expect(svg.locator('title')).toHaveText('매출액 추세 (억원)');
    // 표의 매출액 행(열 순서: Y0 A, Y0 B, Y0 차이, Y1 A, Y1 B, Y2 A, Y2 B, …)과 같은 값이 설명에 있다
    const tableA = [0, 3, 5, 7, 9].map((i) => cells(page, 'revenue').nth(i));
    const texts: string[] = [];
    for (const c of tableA) texts.push(((await c.innerText()) ?? '').trim());
    expect(texts).toEqual(['2,500.0', '2,000.0', '1,500.0', '1,200.0', '1,000.0']);
    const desc = await svg.evaluate((el) => {
      const id = el.getAttribute('aria-labelledby')!.split(' ')[1]!;
      return document.getElementById(id)!.textContent ?? '';
    });
    expect(desc).toContain(
      `회사 A 엘앤에프: ${Y4} 1,000.0억원, ${Y3} 1,200.0억원, ${Y2} 1,500.0억원, ${Y1} 2,000.0억원, ${Y0} 2,500.0억원.`,
    );
    expect(desc).toContain(`회사 B 포스코퓨처엠: ${Y4} 800.0억원`);
    expect(desc).toContain('결산일 차이는 표 머리글 참조');
    await expect(page.getByTestId('compare-chart-caption')).toHaveText(
      '매출액 추세, 단위 억원, 기준 자동 (연결 우선). 정확한 값은 위 비교 표에 있습니다.',
    );
    await expect(page.getByTestId('compare-chart-legend-a')).toHaveText(
      '회사 A 엘앤에프 — 실선·원형 표식',
    );
    await expect(page.getByTestId('compare-chart-legend-b')).toHaveText(
      '회사 B 포스코퓨처엠 — 점선·사각형 표식',
    );
    // 범례 견본은 보조기술에서 숨겨진다
    await expect(
      page.getByTestId('compare-chart-legend').locator('svg[aria-hidden="true"]'),
    ).toHaveCount(2);
    // 표가 먼저, 차트는 표 뒤·지표 산식 앞에 있다
    const order = await page.evaluate(() => {
      const idx = (sel: string) => {
        const el = document.querySelector(sel);
        return el ? [...document.querySelectorAll('main *')].indexOf(el) : -1;
      };
      return [
        idx('[data-testid="compare-table"]'),
        idx('[data-testid="compare-chart"]'),
        idx('#compare-formula-heading'),
      ];
    });
    expect(order[0]).toBeGreaterThan(-1);
    expect(order[0]).toBeLessThan(order[1]!);
    expect(order[1]).toBeLessThan(order[2]!);
  });

  test('지표 폼은 키보드만으로 동작한다: select 포커스 → Tab → 보기 버튼 → Enter, URL 에 metric 이 담긴다', async ({
    page,
  }) => {
    await page.goto(pair);
    const select = metricSelect(page);
    await select.focus();
    await expect(select).toBeFocused();
    // 값 고르기는 브라우저 기본 select 동작이라 플랫폼마다 키 동작이 다르다 (macOS 는 ArrowDown 이 목록을 연다).
    // 값은 selectOption 으로 정하고, 포커스 이동(Tab)과 제출(Enter)은 실제 키 입력으로 확인한다
    await select.selectOption('operating_income');
    await expect(select).toBeFocused();
    await page.keyboard.press('Tab');
    const submit = page.getByTestId('compare-chart-form').getByRole('button', { name: '보기' });
    await expect(submit).toBeFocused();
    await page.keyboard.press('Enter');
    await expect.poll(() => paramsOf(page)).toEqual({ a: A, b: B, metric: 'operating_income' });
    await expect(metricSelect(page)).toHaveValue('operating_income');
    await expect(page.getByTestId('compare-chart-svg').locator('title')).toHaveText(
      '영업이익 추세 (억원)',
    );
    // 새로고침해도 URL 이 기준이다
    await page.reload();
    await expect(metricSelect(page)).toHaveValue('operating_income');
    await expect(page.getByTestId('compare-chart-svg').locator('title')).toHaveText(
      '영업이익 추세 (억원)',
    );
  });

  test('기본 지표(매출액)로 되돌리면 화면은 매출액이고 a, b 가 유지된다 (GET 폼은 metric=revenue 를 그대로 제출)', async ({
    page,
  }) => {
    await page.goto(`${pair}&metric=debt_ratio`);
    await metricSelect(page).selectOption('revenue');
    await page.getByTestId('compare-chart-form').getByRole('button', { name: '보기' }).click();
    // 폼은 JavaScript 없이 GET 제출이라 기본값도 metric=revenue 로 실린다 (서버는 같은 화면으로 받는다)
    await expect(page).toHaveURL(new RegExp(`/compare\\?a=${A}&b=${B}(&metric=revenue)?$`));
    await expect(metricSelect(page)).toHaveValue('revenue');
    await expect(page.getByTestId('compare-chart-svg').locator('title')).toHaveText(
      '매출액 추세 (억원)',
    );
  });

  test('metric 은 단위·기준 옵션, 바꾸기, 빠른 선택에서도 유지된다', async ({ page }) => {
    await page.goto(`${pair}&metric=net_margin`);
    // 단위 옵션 적용
    await page.getByRole('radio', { name: '원', exact: true }).check();
    await page.getByRole('button', { name: '적용' }).click();
    // GET 폼 제출 URL 은 파라미터 순서가 정규형이 아니고 기본값(basis=auto)도 실린다 → 값으로 비교한다
    await expect
      .poll(() => paramsOf(page))
      .toMatchObject({ a: A, b: B, unit: 'won', metric: 'net_margin' });
    await expect(metricSelect(page)).toHaveValue('net_margin');
    // 바꾸기 링크
    await page.getByTestId('compare-swap').click();
    await expect(page).toHaveURL(
      new RegExp(`a=${B}&b=${A}&(metric=net_margin&)?unit=won(&basis=auto)?(&metric=net_margin)?$`),
    );
    await expect
      .poll(() => paramsOf(page))
      .toMatchObject({ a: B, b: A, unit: 'won', metric: 'net_margin' });
    // 지표 폼은 회사·단위를 보존한다
    await metricSelect(page).selectOption('roe');
    await page.getByTestId('compare-chart-form').getByRole('button', { name: '보기' }).click();
    await expect
      .poll(() => paramsOf(page))
      .toMatchObject({ a: B, b: A, unit: 'won', metric: 'roe' });
    // 기준 옵션
    await page.getByRole('radio', { name: '연결만' }).check();
    await page.getByRole('button', { name: '적용' }).click();
    await expect
      .poll(() => paramsOf(page))
      .toMatchObject({ a: B, b: A, unit: 'won', basis: 'cfs', metric: 'roe' });
    await expect(metricSelect(page)).toHaveValue('roe');
  });

  test('#108 회귀: 회사 선택기로 B 를 바꿔도 단위·기준·metric 이 유지되고 /compare 에 머문다', async ({
    page,
  }) => {
    await page.goto(`/compare?a=${A}&unit=mil&basis=cfs&metric=debt_ratio`);
    const comboB = page.getByRole('combobox', { name: '회사 B' });
    await waitForHydrated(comboB);
    await comboB.focus();
    await comboB.fill('포스코퓨처엠');
    await expect(page.getByRole('listbox').getByRole('option')).toHaveCount(1);
    await comboB.press('ArrowDown');
    await comboB.press('Enter');
    await expect(page).toHaveURL(
      new RegExp(`/compare\\?a=${A}&b=${B}&unit=mil&basis=cfs&metric=debt_ratio$`),
    );
    await expect(metricSelect(page)).toHaveValue('debt_ratio');
    // 옵션 폼 마크업에 화면 식별자(data-testid)가 있고 /compare 로 제출한다
    await expect(page.getByTestId('compare-options')).toBeVisible();
    await expect(page.getByTestId('full-options')).toHaveCount(0);
    await expect(page.getByRole('form', { name: '재무 비교 표시 옵션' })).toHaveAttribute(
      'action',
      '/compare',
    );
  });

  test('알 수 없는 metric 은 조용히 기본값(매출액)이다: 오류·결과 대화상자 없음', async ({
    page,
  }) => {
    const resp = await page.goto(`${pair}&metric=zzz`);
    expect(resp?.status()).toBe(200);
    await expect(metricSelect(page)).toHaveValue('revenue');
    await expect(page.getByTestId('compare-chart-svg').locator('title')).toHaveText(
      '매출액 추세 (억원)',
    );
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // 증감률은 차트로 고를 수 없다 (잘못된 값과 같이 기본값)
    await page.goto(`${pair}&metric=revenue_yoy`);
    await expect(metricSelect(page)).toHaveValue('revenue');
  });

  test('지표 선택 목록은 금액 12 + 재무비율 6 두 묶음이다 (증감률 없음)', async ({ page }) => {
    await page.goto(pair);
    const select = metricSelect(page);
    await expect(select.locator('optgroup')).toHaveCount(2);
    await expect(select.locator('optgroup').nth(0)).toHaveAttribute('label', '금액');
    await expect(select.locator('optgroup').nth(1)).toHaveAttribute('label', '재무비율');
    await expect(select.locator('optgroup').nth(0).locator('option')).toHaveCount(12);
    await expect(select.locator('optgroup').nth(1).locator('option')).toHaveCount(6);
    expect(await select.locator('option').allTextContents()).not.toContain('매출액 증감률');
    await expect(page.getByRole('combobox', { name: '차트 지표' })).toBeVisible();
  });

  test('통화가 섞이면 금액 차트를 그리지 않고 안내하며, 비율 지표는 그린다 (환산 없음)', async ({
    page,
  }) => {
    await page.goto(`/compare?a=${C.ECO_BM.code}&b=${C.USD.code}`);
    await expect(chart(page)).toHaveAttribute('data-state', 'currency_mixed');
    await expect(page.getByTestId('compare-chart-message')).toContainText(
      '보고 통화가 달라 금액 추세를 그리지 않습니다 (환산 없음). 비율 지표를 선택하세요.',
    );
    await expect(page.getByTestId('compare-chart-message')).toContainText('안내');
    await expect(page.getByTestId('compare-chart-svg')).toHaveCount(0);
    // 폼은 남아 있어 비율로 바꿀 수 있다
    await expect(metricSelect(page)).toBeVisible();
    await expectNoSeriousAxe(page, '통화 혼합 안내');
    await page.goto(`/compare?a=${C.ECO_BM.code}&b=${C.USD.code}&metric=debt_ratio`);
    await expect(chart(page)).toHaveAttribute('data-state', 'ok');
    await expect(page.getByTestId('compare-chart-svg').locator('title')).toHaveText(
      '부채비율 추세 (%)',
    );
    await expect(page.getByTestId('compare-chart-series-a').locator('circle')).toHaveCount(5);
    await expect(page.getByTestId('compare-chart-series-b').locator('rect')).toHaveCount(5);
  });

  test('음수만 있는 지표도 0 기준선이 있고 값은 그 아래에 놓인다 (자본잠식)', async ({ page }) => {
    await page.goto(`/compare?a=${C.NEG.code}&metric=total_equity`);
    await expect(chart(page)).toHaveAttribute('data-state', 'ok');
    // 자본총계 -5 × 10억 원 = -50.0억 이 전 연도, 범위 [-50, 0] → 0 기준선이 맨 위(30.0), 값은 맨 아래(200.0)
    await expect(page.getByTestId('compare-chart-zero-line')).toHaveAttribute('y1', '30.0');
    const circles = page.getByTestId('compare-chart-series-a').locator('circle');
    await expect(circles).toHaveCount(5);
    for (let i = 0; i < 5; i += 1) await expect(circles.nth(i)).toHaveAttribute('cy', '200.0');
    await expect(page.getByTestId('compare-chart-svg')).toContainText('-50.0');
    await expectNoSeriousAxe(page, '음수 차트');
  });

  test('값이 없는 지표는 안내만 보인다 (금융업 매출액 없음)', async ({ page }) => {
    await page.goto(`/compare?a=${C.FIN.code}`);
    await expect(chart(page)).toHaveAttribute('data-state', 'no_values');
    await expect(page.getByTestId('compare-chart-message')).toContainText(
      '선택한 지표의 값이 없습니다.',
    );
    await expect(page.getByTestId('compare-chart-svg')).toHaveCount(0);
  });

  test('값이 일부 연도에 없으면 점을 찍지 않고 설명에 사유가 남는다 (포스코퓨처엠 최신 연도 순이익 없음)', async ({
    page,
  }) => {
    await page.goto(`/compare?a=${B}&metric=net_income`);
    await expect(chart(page)).toHaveAttribute('data-state', 'ok');
    await expect(page.getByTestId('compare-chart-series-a').locator('circle')).toHaveCount(4);
    // 선은 값이 이어지는 구간 하나 (4점)
    const d = await page.getByTestId('compare-chart-series-a').locator('path').getAttribute('d');
    expect(d?.match(/L/g)).toHaveLength(3);
    const desc = await page
      .getByTestId('compare-chart-svg')
      .evaluate(
        (el) =>
          document.getElementById(el.getAttribute('aria-labelledby')!.split(' ')[1]!)!.textContent,
      );
    expect(desc).toContain(`${Y0} 데이터 없음`);
  });

  test('회사 하나만 고르면 범례도 하나다', async ({ page }) => {
    await page.goto(`/compare?a=${A}`);
    await expect(page.getByTestId('compare-chart-legend-a')).toBeVisible();
    await expect(page.getByTestId('compare-chart-legend-b')).toHaveCount(0);
    await expect(page.getByTestId('compare-chart-series-b')).toHaveCount(0);
  });

  test('표가 없는 상태(빈 선택·데이터 없음·잘못된 입력)에는 차트도 CSV 링크도 없다', async ({
    page,
  }) => {
    for (const url of ['/compare', `/compare?a=${C.NODATA.code}`, '/compare?a=abc']) {
      await page.goto(url);
      await expect(page.getByRole('heading', { level: 1, name: '재무 비교' })).toBeVisible();
      await expect(chart(page), url).toHaveCount(0);
      await expect(page.getByTestId('compare-export-link'), url).toHaveCount(0);
    }
  });

  test('차트 상태(정상·통화 혼합·음수·값 없음·비율)에서 axe 심각·치명 위반과 가로 스크롤이 없다', async ({
    page,
  }) => {
    for (const url of [
      pair,
      `${pair}&metric=debt_ratio`,
      `/compare?a=${C.ECO_BM.code}&b=${C.USD.code}`,
      `/compare?a=${C.NEG.code}&b=${C.FIN.code}&metric=total_equity`,
      `/compare?a=${C.FIN.code}`,
    ]) {
      await page.goto(url);
      await expect(chart(page)).toBeVisible();
      await expectNoSeriousAxe(page, `차트 ${url}`);
      await expectNoHorizontalScroll(page, `차트 ${url}`);
    }
  });

  test('CSP 위반이 없다: 인라인 style 속성이 없고 콘솔에 CSP 오류가 없다', async ({ page }) => {
    const messages: string[] = [];
    page.on('console', (m) => messages.push(m.text()));
    await page.goto(pair);
    await expect(page.getByTestId('compare-chart-svg')).toBeVisible();
    expect(await chart(page).locator('[style]').count()).toBe(0);
    expect(messages.filter((m) => /content security policy|refused to/i.test(m))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// P3-M4: CSV 내려받기 (D10, P3-20, S12)
// ---------------------------------------------------------------------------

const MONEY_ROWS = [
  'revenue',
  'operating_income',
  'net_income',
  'total_assets',
  'current_assets',
  'non_current_assets',
  'total_liabilities',
  'current_liabilities',
  'non_current_liabilities',
  'total_equity',
  'capital_stock',
  'retained_earnings',
];
const H12 = [
  '사업연도',
  '구분',
  '회사',
  '기준',
  '결산일',
  '통화',
  '지표 그룹',
  '지표',
  '값',
  '단위',
  '비고',
  '출처',
];

async function downloadCsv(page: Page, url: string) {
  await page.goto(url);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('compare-export-link').click(),
  ]);
  const bytes = new Uint8Array(await readFile((await download.path())!));
  return { download, bytes, ...parseCsvBytes(bytes) };
}

/** 표 한 행의 열 순서별 텍스트 (innerText, 공백 정리) */
async function tableRow(page: Page, key: string): Promise<string[]> {
  const out: string[] = [];
  const tds = cells(page, key);
  const n = await tds.count();
  for (let i = 0; i < n; i += 1)
    out.push(((await tds.nth(i).innerText()) ?? '').replace(/\s+/g, ' ').trim());
  return out;
}

test.describe('P3-M4 D10: CSV 내려받기', () => {
  test('링크: 표 구역 머리글 옆, download 속성, 단위·지표와 무관한 정규 href, 접근 가능한 이름, 키보드 포커스', async ({
    page,
  }) => {
    await page.goto(`${pair}&unit=won&metric=roe&basis=cfs`);
    const link = page.getByTestId('compare-export-link');
    await expect(link).toHaveAttribute('href', `/api/compare/export?a=${A}&b=${B}&basis=cfs`);
    await expect(link).toHaveAttribute('download', '');
    await expect(link).toHaveAccessibleName('CSV 내려받기 (정확한 금액)');
    await expect(link).toBeVisible();
    await link.focus();
    await expect(link).toBeFocused();
    // 기준이 기본(auto)이면 쿼리에 basis 가 없다
    await page.goto(`${pair}&unit=mil`);
    await expect(page.getByTestId('compare-export-link')).toHaveAttribute(
      'href',
      `/api/compare/export?a=${A}&b=${B}`,
    );
    await expectNoSeriousAxe(page, 'CSV 링크');
  });

  test('다운로드: 파일 이름, UTF-8 BOM 바이트, 12열 머리글, 줄 수 = 21행 × 11열', async ({
    page,
  }) => {
    const { download, bytes, hasBom, rows } = await downloadCsv(page, pair);
    expect(download.suggestedFilename()).toBe(`compare-${A}-${B}-auto.csv`);
    expect([bytes[0], bytes[1], bytes[2]]).toEqual([0xef, 0xbb, 0xbf]);
    expect(hasBom).toBe(true);
    expect([bytes.at(-2), bytes.at(-1)]).toEqual([0x0d, 0x0a]);
    expect(rows[0]).toEqual(H12);
    for (const r of rows) expect(r).toHaveLength(12);
    // 열 = 5 연도 × 2 회사 + 차이 1 = 11, 행 = 21
    expect(rows.length - 1).toBe(21 * 11);
    // 한글이 깨지지 않는다 (fatal 디코딩이 이미 통과했고 이름이 그대로 있다)
    expect(rows.some((r) => r[2] === '엘앤에프')).toBe(true);
    expect(rows.some((r) => r[2] === '포스코퓨처엠')).toBe(true);
    expect(rows.some((r) => r[2] === '엘앤에프 − 포스코퓨처엠')).toBe(true);
  });

  test('응답 헤더: text/csv; charset=utf-8, attachment, no-store, nosniff, 쿠키 없음', async ({
    page,
  }) => {
    const res = await page.request.get(`/api/compare/export?a=${A}&b=${B}&basis=cfs`);
    expect(res.status()).toBe(200);
    const h = res.headers();
    expect(h['content-type']).toBe('text/csv; charset=utf-8');
    expect(h['content-disposition']).toBe(`attachment; filename="compare-${A}-${B}-cfs.csv"`);
    expect(h['cache-control']).toBe('no-store');
    expect(h['x-content-type-options']).toBe('nosniff');
    expect(h['set-cookie']).toBeUndefined();
    expect(h['content-security-policy']).toBeTruthy();
    await res.body();
  });

  test('CSV 의 값은 단위=원 화면의 표 텍스트와 같다 (금액·비율·증감률·전환·빈 셀, 엘앤에프 대 포스코퓨처엠)', async ({
    page,
  }) => {
    const { rows } = await downloadCsv(page, `${pair}&unit=eok`); // 화면 단위와 무관한 CSV
    await page.goto(`${pair}&unit=won`);
    await expect(page.getByTestId('compare-table')).toBeVisible();
    await expectCsvMatchesTable(page, rows, [A, B]);
  });

  test('CSV 의 값은 표와 같다: 음수·자본잠식·금융업·전환 (자본잠식 대 금융업, unit=won)', async ({
    page,
  }) => {
    const url = `/compare?a=${C.NEG.code}&b=${C.FIN.code}`;
    const { rows } = await downloadCsv(page, url);
    await page.goto(`${url}&unit=won`);
    await expect(page.getByTestId('compare-table')).toBeVisible();
    await expectCsvMatchesTable(page, rows, [C.NEG.code, C.FIN.code]);
    // 음수 숫자는 접두어 없이 그대로다 (수식 주입 방지가 숫자를 망가뜨리지 않는다)
    const neg = rows.find(
      (r) => r[7] === '당기순이익' && r[1] === '회사 A' && r[0] === String(Y0),
    )!;
    expect(neg[8]).toBe('-2000000000');
    expect(neg[8]).not.toMatch(/^'/);
    // 억원 화면에서 0.0 으로 보이는 -400,000 원도 정확값이 있다
    const re = rows.find((r) => r[7] === '이익잉여금' && r[1] === '회사 A' && r[0] === String(Y0))!;
    expect(re[8]).toBe('-400000');
  });

  test('외화(USD) 열: 단위는 통화 코드, 통화가 다른 차이 열은 값이 비고 사유가 비고에 있다', async ({
    page,
  }) => {
    const { rows } = await downloadCsv(page, `/compare?a=${C.USD.code}&b=${A}`);
    const usd = rows.find((r) => r[7] === '매출액' && r[1] === '회사 A' && r[0] === String(Y0))!;
    expect(usd[5]).toBe('USD');
    expect(usd[8]).toBe('6180000000');
    expect(usd[9]).toBe('USD');
    const diff = rows.find(
      (r) => r[7] === '매출액' && r[1] === '차이 (A − B)' && r[0] === String(Y0),
    )!;
    expect(diff[8]).toBe('');
    expect(diff[10]).toBe('원화가 아닌 통화가 있어 차이를 계산하지 않음');
  });

  test('출처 열은 절대 DART 뷰어 URL 이다 (저장된 공시도 /filings 상대 경로가 아니다)', async ({
    page,
  }) => {
    const { rows } = await downloadCsv(page, pair);
    const a = rows.find((r) => r[7] === '매출액' && r[1] === '회사 A' && r[0] === String(Y0))!;
    expect(a[11]).toBe(`https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${LNF_RCEPT_LATEST}`);
    for (const r of rows.slice(1)) expect(r[11]).not.toContain('/filings/');
  });

  test('다운로드는 부수 효과가 없다 (작업·원장·LLM 호출·감사·상한 버킷 행 수 불변)', async ({
    page,
  }) => {
    const before = await sideEffectCounts(db);
    await downloadCsv(page, pair);
    const bad = await page.request.get('/api/compare/export?a=abc');
    expect(bad.status()).toBe(400);
    await bad.body();
    expect(await sideEffectCounts(db)).toEqual(before);
  });

  test('잘못된 요청은 400 JSON 이고 파일이 아니다 (형식 오류, 같은 회사, 표 없음)', async ({
    page,
  }) => {
    for (const qs of ['a=abc', `a=${A}&b=${A}`, '', `a=${C.NODATA.code}`]) {
      const res = await page.request.get(`/api/compare/export?${qs}`);
      expect(res.status(), qs).toBe(400);
      expect(res.headers()['content-type']).toMatch(/application\/json/);
      expect(res.headers()['content-disposition']).toBeUndefined();
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe('invalid_input');
    }
  });

  test('교차 사이트 요청은 403 이다 (Sec-Fetch-Site: cross-site)', async ({ page }) => {
    const res = await page.request.get(`/api/compare/export?a=${A}`, {
      headers: { 'Sec-Fetch-Site': 'cross-site' },
    });
    expect(res.status()).toBe(403);
    expect((await res.json()).error.code).toBe('forbidden');
  });

  test('GET 이외의 메서드는 거절된다 (405)', async ({ page }) => {
    for (const method of ['post', 'put', 'patch', 'delete'] as const) {
      const res = await page.request[method](`/api/compare/export?a=${A}`, {
        headers: { 'X-Requested-With': 'fetch' },
      });
      expect(res.status(), method).toBe(405);
      await res.body();
    }
  });
});

/** CSV 줄 ↔ 표 셀: 같은 (지표, 구분, 연도)의 값이 같다 (표는 unit=won 이라 정확값이다) */
async function expectCsvMatchesTable(page: Page, csv: string[][], codes: [string, string]) {
  const years = [Y0, Y1, Y2, Y3, Y4];
  // 열 순서: Y0 A, Y0 B, Y0 차이, Y1 A, Y1 B, … (회사 둘일 때)
  const columns: Array<{ year: number; slot: string }> = [];
  years.forEach((y, i) => {
    columns.push({ year: y, slot: '회사 A' }, { year: y, slot: '회사 B' });
    if (i === 0) columns.push({ year: y, slot: '차이 (A − B)' });
  });
  const keys = await page
    .locator('[data-testid^="compare-row-"]:not([data-testid="compare-row-source"])')
    .evaluateAll((els) =>
      els.map((e) => e.getAttribute('data-testid')!.replace('compare-row-', '')),
    );
  expect(keys).toHaveLength(21);
  void codes;
  let checked = 0;
  for (const key of keys) {
    const texts = await tableRow(page, key);
    expect(texts).toHaveLength(columns.length);
    const label = (
      await page.getByTestId(`compare-row-${key}`).locator('th[scope="row"]').innerText()
    ).trim();
    for (const [i, col] of columns.entries()) {
      const line = csv.find(
        (r) => r[7] === label && r[1] === col.slot && r[0] === String(col.year),
      );
      expect(line, `${label}/${col.slot}/${col.year}`).toBeDefined();
      const text = texts[i]!;
      const cellLabel = `${label}/${col.slot}/${col.year} 표 "${text}"`;
      if (text === '—' || /없음|다름|불가|해당|잠식|변경|분모/.test(text) || text === '') {
        // 빈 셀: 값이 비고 사유는 비고에 있다
        expect(line![8], cellLabel).toBe('');
        expect(line![10], cellLabel).not.toBe('');
      } else if (/전환|지속/.test(text)) {
        expect(line![8], cellLabel).toBe('');
        expect(line![10], cellLabel).toBe(text);
      } else {
        // 값: 쉼표·% 와 앞의 + 를 지운 화면 텍스트 = CSV 값 (U+2212 도 ASCII - 로)
        const plain = text
          .replace(/%p$/, '')
          .replace(/[,%\s]/g, '')
          .replace(/^\+/, '')
          .replace(/^−/, '-');
        expect(line![8], cellLabel).toBe(plain);
        expect(line![10], cellLabel).toBe('');
        checked += 1;
      }
    }
  }
  expect(checked, '값이 있는 셀 수').toBeGreaterThan(40);
  void MONEY_ROWS;
}

// ---------------------------------------------------------------------------
// P3-M4: 적대적 회사 이름 (수식 주입 방지, P3-20)
// ---------------------------------------------------------------------------

test.describe('P3-M4 P3-20: 회사 이름이 = 로 시작해도 CSV 에서 무력화된다', () => {
  const HOSTILE = '=HYPERLINK("http://evil.example","클릭")';
  test.beforeAll(async () => {
    await seedNamedCompany(db, HOSTILE);
  });
  test.afterAll(async () => {
    await restoreNamedCompany(db);
  });

  test('CSV 의 회사 열은 작은따옴표로 시작하고(RFC 4180 따옴표 포함), 숫자 셀은 그대로이며, 다른 필드는 수식 첫 글자로 시작하지 않는다', async ({
    page,
  }) => {
    const { rows, bytes } = await downloadCsv(page, `/compare?a=${NAMED.code}&b=${A}`);
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
    // 원문 바이트에서: 따옴표로 감싸고 안의 " 는 두 번
    expect(text).toContain(`"'=HYPERLINK(""http://evil.example"",""클릭"")"`);
    const r = rows.find((x) => x[7] === '매출액' && x[1] === '회사 A' && x[0] === String(Y0))!;
    expect(r[2]).toBe(`'${HOSTILE}`);
    // 음수 금액 숫자 셀은 접두어 없음
    const loss = rows.find((x) => x[7] === '영업이익' && x[1] === '회사 A' && x[0] === String(Y0))!;
    expect(loss[8]).toBe('-400000');
    // 차이 열의 회사 이름 쌍도 무력화
    const diff = rows.find(
      (x) => x[7] === '매출액' && x[1] === '차이 (A − B)' && x[0] === String(Y0),
    )!;
    expect(diff[2]!.startsWith("'=")).toBe(true);
    for (const row of rows) for (const f of row) expect(f).not.toMatch(/^[=+@\t\r]/);
  });

  test('화면(표·차트)에는 이름이 글자 그대로 보이고 실행되지 않는다', async ({ page }) => {
    await page.goto(`/compare?a=${NAMED.code}&b=${A}`);
    await expect(page.getByTestId('compare-chart-legend-a')).toContainText(HOSTILE);
    const svg = page.getByTestId('compare-chart-svg');
    // 제목·설명 요소의 텍스트에도 이름이 글자 그대로 들어 있다 (마크업으로 해석되지 않는다)
    await expect(svg.locator('desc')).toContainText(HOSTILE);
    expect(await svg.locator('a, script, foreignObject').count()).toBe(0);
    await expect(page.getByTestId(`compare-col-${Y0}-${NAMED.code}`)).toContainText(HOSTILE);
  });
});

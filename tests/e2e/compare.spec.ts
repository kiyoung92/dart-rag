// P3-M2 재무 비교(/compare) E2E: P3-7/8/9/10/11/12/13/14/17/21.
// - 시드: 일반(연결) 두 회사, 별도 전용, 금융업, USD, 자본잠식, 최근 상장, 3월 결산, 통화 변경, 흑자/적자 전환, 기준 전환, 데이터 없는 회사
// - 방문자(세션 없음)로 점검한다. 관리자 전용 힌트만 관리자로 확인한다
// - 모든 값은 시드에서 정확히 계산한 기대 문자열이다 (억원 소수 1자리, 반올림은 0 에서 먼 쪽)
// 열 순서(연도 우선): 2025 A, 2025 B, [2025 차이], 2024 A, 2024 B, 2023 A, 2023 B, … 회사가 하나면 연도마다 1열이다.
import { expect, test, type Page } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { createTestDb } from '../support/db';
import {
  becomeVisitor,
  expectNoHorizontalScroll,
  expectNoSeriousAxe,
  loginAsAdminApi,
} from './support/audit';
import {
  C,
  LNF_RCEPT_2025,
  rceptOf,
  seedCompareData,
  seedCompareWatch,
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
      '2025년 사업연도',
      '2024년 사업연도',
      '2023년 사업연도',
      '2022년 사업연도',
      '2021년 사업연도',
    ]);
    // 최신 연도 묶음은 A, B, 차이 (3열), 나머지는 A, B (2열)
    const spans = await page
      .locator('thead th[scope="colgroup"]')
      .evaluateAll((els) => els.map((e) => (e as HTMLTableCellElement).colSpan));
    expect(spans).toEqual([3, 2, 2, 2, 2]);
    await expect(page.getByTestId(`compare-col-2025-${A}`)).toContainText('엘앤에프');
    await expect(page.getByTestId(`compare-col-2025-${B}`)).toContainText('포스코퓨처엠');
    await expect(page.getByTestId('compare-col-2025-diff')).toContainText('차이 (A − B)');
  });

  test('억원(기본): 소수 1자리 값, 차이 열은 정확한 차이에 부호', async ({ page }) => {
    await page.goto(pair);
    // [2025 A, 2025 B, 2025 차이, 2024 A, 2024 B, ...]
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
    await expect(page.getByTestId(`compare-col-2025-${A}`)).toContainText('2025.12.31 결산');
    await expect(page.getByTestId(`compare-col-2025-${C.MAR.code}`)).toContainText(
      '2025.03.31 결산',
    );
    await expect(page.getByTestId(`compare-col-2025-${C.MAR.code}`)).toContainText(
      '12월 결산 아님',
    );
    await expect(page.getByTestId('compare-footnotes')).toContainText('결산일이 다릅니다');
  });
});

test.describe('P3-8: 비율과 분모 규칙', () => {
  test('비율 6개는 정확한 값이다 (엘앤에프 2025)', async ({ page }) => {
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
    // 엘앤에프 단독: 열 = 2025, 2024, 2023, 2022, 2021
    await page.goto(`/compare?a=${A}`);
    await expect(cells(page, 'revenue_yoy').nth(0)).toHaveText('+25.0%');
    await expect(cells(page, 'revenue_yoy').nth(1)).toHaveText('+33.3%');
    await expect(cells(page, 'revenue_yoy').nth(2)).toHaveText('+25.0%');
    await expect(cells(page, 'revenue_yoy').nth(3)).toHaveText('+20.0%');
    // 2021 의 전년(2020) 데이터는 없다 → 데이터 없음
    await expect(cells(page, 'revenue_yoy').nth(4)).toContainText('데이터 없음');
    await expect(cells(page, 'revenue_yoy').nth(4)).not.toContainText('%');
  });

  test('영업이익·당기순이익: 흑자전환·적자전환·적자지속과 매출 변화 없음(0.0%)', async ({
    page,
  }) => {
    // 전환 회사 단독 (영업이익·순이익 모두 +10, -5, -3, +4, +8 → 열 2025..2021)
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

  test('최근 상장 회사: 전년이 없는 2024 는 데이터 없음, 2025 는 %', async ({ page }) => {
    await page.goto(`/compare?a=${C.IPO.code}`);
    await expect(cells(page, 'revenue_yoy').nth(0)).toHaveText('+50.0%'); // 30 → 45
    await expect(cells(page, 'revenue_yoy').nth(1)).toContainText('데이터 없음');
  });

  test('기준이 바뀐 해의 증감률은 "기준 변경" 이다 (연결 → 별도)', async ({ page }) => {
    await page.goto(`/compare?a=${C.BASIS.code}`);
    await expect(cells(page, 'revenue_yoy').nth(0)).toContainText('기준 변경');
    await expect(cells(page, 'revenue_yoy').nth(0)).not.toContainText('%');
    // 2024 → 2023 은 둘 다 별도라 계산한다 (55 → 60... 2023: 60, 2024: 65 → +8.3%)
    await expect(cells(page, 'revenue_yoy').nth(1)).toHaveText('+8.3%');
  });
});

test.describe('P3-10: 연결/별도 기준', () => {
  test('열마다 연결/별도 배지, 기준 혼합 경고, 다른 기준 사이 차이는 "기준 다름"', async ({
    page,
  }) => {
    await page.goto(`/compare?a=${A}&b=${C.ECO_BM.code}`);
    await expect(page.getByTestId(`compare-col-2025-${A}`)).toContainText('연결');
    await expect(page.getByTestId(`compare-col-2025-${C.ECO_BM.code}`)).toContainText('별도');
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
    await expect(cells(page, 'revenue').nth(1)).toHaveText('1,000.0'); // 에코프로비엠 2025 매출 1,000억 (100 × 10억 원)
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
    await expect(cells(page, 'operating_income').nth(0)).toHaveText('500.0'); // 2025: 50 × 10억 원 = 500억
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
    await expect(page.getByTestId(`compare-col-2025-${A}`)).toBeVisible();
    await expect(page.getByTestId(`compare-col-2025-${C.NODATA.code}`)).toHaveCount(0);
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
    const head = page.getByTestId(`compare-col-2025-${C.USD.code}`);
    await expect(head).toContainText('통화 USD');
    await expect(head).toContainText('단위: 억 USD');
    await expect(page.getByTestId(`compare-col-2025-${A}`)).not.toContainText('USD');
    // 61.8억 USD
    await expect(cells(page, 'revenue').nth(0)).toHaveText('61.8');
    // 차이 열(2025): 모든 금액·비율 행이 — (통화 다름)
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
    // 열 = 2025, 2024, 2023, 2022, 2021. 2023 vs 2022 만 통화가 다르다
    await expect(cells(page, 'revenue_yoy').nth(2)).toContainText('통화 변경');
    await expect(cells(page, 'revenue_yoy').nth(0)).toHaveText('0.0%');
    await expect(cells(page, 'revenue_yoy').nth(1)).toHaveText('0.0%');
    await expect(page.getByTestId(`compare-col-2023-${C.CCY.code}`)).toContainText('통화 USD');
    await expect(page.getByTestId(`compare-col-2022-${C.CCY.code}`)).not.toContainText('USD');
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
    const options = page.getByRole('option');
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
    // 이미 A 로 고른 회사는 결과에서 빠지고 빈 안내가 보인다 (같은 회사 선택 불가)
    await expect(
      page.getByText('사업보고서 재무 데이터가 있는 회사만 검색됩니다').first(),
    ).toBeVisible();
    await expect(page.getByRole('option')).toHaveCount(0);

    await comboB.fill('포스코퓨처엠');
    await expect(page.getByRole('option')).toHaveCount(1);
    await comboB.press('ArrowDown');
    await comboB.press('Enter');
    await expect(page).toHaveURL(new RegExp(`a=${A}&b=${B}`));
    await expect(page.getByTestId('compare-table')).toBeVisible();
    await expect(page.getByTestId(`compare-col-2025-${B}`)).toContainText('포스코퓨처엠');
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
    await expect(page.getByTestId('compare-col-2025-diff')).toHaveCount(0);
  });

  test('재무 데이터가 없는 회사는 검색되지 않고 안내만 나온다', async ({ page }) => {
    await page.goto('/compare');
    const comboA = page.getByRole('combobox', { name: '회사 A' });
    await waitForHydrated(comboA);
    await comboA.fill(C.NODATA.name);
    await expect(
      page.getByText('사업보고서 재무 데이터가 있는 회사만 검색됩니다').first(),
    ).toBeVisible();
    await expect(page.getByRole('option')).toHaveCount(0);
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
    await expect(page.getByRole('option').first()).toBeVisible();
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
    const stored = sourceRow.getByRole('link', { name: '엘앤에프 2025 사업보고서 출처' });
    await expect(stored).toHaveAttribute('href', `/filings/${LNF_RCEPT_2025}`);
    await expect(stored).not.toHaveAttribute('target', '_blank');
    // 접근 가능한 이름은 보이는 텍스트("보기")로 시작하고 회사·연도 설명을 포함한다 (label-content-name-mismatch 방지)
    await expect(stored).toHaveAccessibleName(/^보기.*엘앤에프 2025 사업보고서 출처/);
    await expect(stored).not.toHaveAttribute('aria-label', /.+/);

    const dart = sourceRow.getByRole('link', { name: '포스코퓨처엠 2025 사업보고서 출처' });
    await expect(dart).toHaveAttribute(
      'href',
      new RegExp(`dart\\.fss\\.or\\.kr.*${rceptOf(B, 2025)}`),
    );
    await expect(dart).toHaveAttribute('target', '_blank');
    await expect(dart).toHaveAccessibleName(/^보기.*포스코퓨처엠 2025 사업보고서 출처/);
    await expect(dart).toHaveAttribute('rel', /noopener/);
    await expect(dart).toHaveAttribute('rel', /noreferrer/);
    // 같은 회사의 다른 연도(저장된 공시 아님)도 DART
    const lnf2024 = sourceRow.getByRole('link', { name: '엘앤에프 2024 사업보고서 출처' });
    await expect(lnf2024).toHaveAttribute('href', new RegExp(`${rceptOf(A, 2024)}`));
    await expect(lnf2024).toHaveAttribute('target', '_blank');
    // 차이 열은 출처 없음
    await expect(sourceRow.locator('td').nth(2)).toContainText('해당 없음');
    await expect(page.getByText('출처: 금융감독원 DART')).toBeVisible();

    // 저장된 공시 링크는 앱 안의 공시 상세로 이동한다
    await stored.click();
    await expect(page).toHaveURL(new RegExp(`/filings/${LNF_RCEPT_2025}$`));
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

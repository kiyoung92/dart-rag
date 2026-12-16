// P3-M3 전체 재무제표 비교(/compare/statements) E2E: P3-15(S11)/16a/16b/17/21, P3-14, ADR-047, ADR-096.
// - 시드: 연결 두 회사(A 는 L, L-1 연도 / B 는 L), 별도 전용(자동 기준), 외화(USD), 자료 없음, 조회 실패, 아직 없음
// - 방문자(세션 없음)로 점검한다. 관리자 버튼·오류 분류·등록 흐름만 관리자로 확인한다
// - 워커는 띄우지 않는다: 작업은 DB 에 등록만 되고, 완료는 테스트가 스냅숏을 직접 넣어 흉내 낸다 (실제 OpenDART 호출 없음)
// - 금액은 원 단위 정확 정수 문자열로 시드했으므로 unit=won 에서 한 글자도 바뀌지 않아야 한다 (2^53 + 1 포함)
import { expect, test, type Page } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { createTestDb } from '../support/db';
import {
  becomeVisitor,
  expectNoHorizontalScroll,
  expectNoSeriousAxe,
  loginAsAdminApi,
} from './support/audit';
import { C, rceptOf } from './support/compare-data';
import { E2E_ADMIN_PASSWORD } from './support/env';
import { addMember, resetFeedData } from './support/feed-data';
import {
  F,
  FULL_ADMIN_ONLY_STRINGS,
  FULL_API,
  L,
  dedupeOf,
  finishJob,
  fullJobs,
  fullLedgerCount,
  fullSideEffectCounts,
  seedFullStatements,
  seedPendingJob,
  seedSelectorSearchable,
  seedSnapshot,
  rowsA,
} from './support/full-statement-data';
import { resetStatusData } from './support/status-data';
import { expectResultDialog, waitForHydrated } from './support/ui';

const { db, close } = createTestDb({ max: 2 });

const A = F.A.code;
const B = F.B.code;
const pair = `/compare/statements?a=${A}&b=${B}`;
const pairWon = `${pair}&unit=won`;

test.beforeEach(async () => {
  await resetStatusData(db);
  await seedFullStatements(db);
});
test.afterAll(async () => {
  await resetStatusData(db);
  await resetFeedData(db);
  await close();
});

const row = (page: Page, accountId: string) =>
  page.locator(`[data-testid="full-row"][data-account-id="${accountId}"]`);
const cellsOf = (page: Page, accountId: string) => row(page, accountId).locator('td');
const accountIds = (page: Page, body = 'aligned') =>
  page
    .locator(`[data-testid="full-body-${body}"] [data-testid="full-row"]`)
    .evaluateAll((els) => els.map((e) => e.getAttribute('data-account-id')));

test.describe('P3-16a: 표준 계정 기준 정렬 표', () => {
  test('제목·캡션·열 머리글·정렬 순서·값이 정확하고 차이 열이 없다 (원 단위)', async ({ page }) => {
    const resp = await page.goto(pairWon);
    expect(resp?.status()).toBe(200);
    await expect(page).toHaveTitle(/전체 재무제표 비교/);
    await expect(page.getByRole('heading', { level: 1, name: '전체 재무제표 비교' })).toBeVisible();
    await expect(page.locator('table caption')).toHaveText(
      `엘앤에프 대 포스코퓨처엠 ${L}년 재무상태표 (단위: 원, 기준: 자동 (연결 우선))`,
    );
    // 열: 계정 + 회사 2개 (차이·비율 열이 없다)
    expect(await page.locator('thead th[scope="col"]').allTextContents()).toHaveLength(3);
    await expect(page.getByTestId('full-table')).not.toContainText('차이');
    await expect(page.getByTestId('full-col-a')).toContainText('엘앤에프');
    await expect(page.getByTestId('full-col-a')).toContainText('연결');
    await expect(page.getByTestId('full-col-a')).toContainText('단위: 원');
    await expect(page.getByTestId('full-col-a')).toContainText(`결산일 ${L}.12.31`);
    await expect(page.getByTestId('full-col-b')).toContainText('포스코퓨처엠');
    await expect(page.getByTestId('full-col-b')).toContainText('결산일 정보 없음');

    // A 순서에 B 에만 있는 표준 계정(dart_OnlyBeta)이 직전 공통 계정(유동자산) 바로 뒤에 끼워진다
    expect(await accountIds(page)).toEqual([
      'ifrs-full_Assets',
      'ifrs-full_CurrentAssets',
      'dart_OnlyBeta',
      'dart_OnlyAlpha',
      'ifrs-full_Liabilities',
      'ifrs-full_Equity',
    ]);
    await expect(cellsOf(page, 'ifrs-full_Assets').nth(0)).toHaveText('5,000,000,000,000');
    await expect(cellsOf(page, 'ifrs-full_Assets').nth(1)).toHaveText('2,000,000,000,000');
    // 계정명이 다르면 보조 라벨로 상대 이름을 보여 준다
    const assetsLabel = row(page, 'ifrs-full_Assets').locator('th[scope="row"]').first();
    await expect(assetsLabel).toContainText('자산총계');
    await expect(assetsLabel).toContainText('(포스코퓨처엠: 자산 총계)');
    // 정확한 정수: 2^53 + 1 이 반올림되지 않는다
    await expect(cellsOf(page, 'ifrs-full_Liabilities').nth(0)).toHaveText('9,007,199,254,740,993');
    await expect(cellsOf(page, 'ifrs-full_Liabilities').nth(1)).toHaveText('1,000,000,000,000');
    // 한쪽에만 있는 표준 계정: 없는 쪽은 "데이터 없음"
    await expect(cellsOf(page, 'dart_OnlyAlpha').nth(0)).toHaveText('123,456,789');
    await expect(cellsOf(page, 'dart_OnlyAlpha').nth(1)).toContainText('데이터 없음');
    await expect(cellsOf(page, 'dart_OnlyBeta').nth(0)).toContainText('데이터 없음');
    await expect(cellsOf(page, 'dart_OnlyBeta').nth(1)).toHaveText('42,000,000');
    // 자본변동표(SCE)는 저장만 하고 표시하지 않는다
    await expect(page.getByTestId('full-table')).not.toContainText('자본금 [member]');
    await expect(page.getByTestId('full-table')).not.toContainText('NaN');
  });

  test('표준 계정 코드가 없거나 중복된 행은 회사별 "표준 계정 코드 없음" 본문에 따로 나온다 (정렬하지 않음)', async ({
    page,
  }) => {
    await page.goto(pairWon);
    const bodyA = page.getByTestId('full-body-unaligned-a');
    await expect(bodyA.locator('th[scope="rowgroup"]')).toHaveText(
      '엘앤에프 — 표준 계정 코드 없음',
    );
    expect(await accountIds(page, 'unaligned-a')).toEqual([
      '-표준계정코드 미사용-',
      'ifrs-full_Assets',
    ]);
    const first = bodyA.locator('[data-testid="full-row"]').nth(0);
    await expect(first.locator('th[scope="row"]')).toContainText('엘앤에프 고유 계정');
    await expect(first.locator('td').nth(0)).toHaveText('777,000,000');
    await expect(first.locator('td').nth(1)).toContainText('비교 대상 아님');
    const dup = bodyA.locator('[data-testid="full-row"]').nth(1);
    await expect(dup.locator('th[scope="row"]')).toContainText('자산총계(재작성)');
    await expect(dup.locator('td').nth(0)).toHaveText('1');

    const bodyB = page.getByTestId('full-body-unaligned-b');
    await expect(bodyB.locator('th[scope="rowgroup"]')).toHaveText(
      '포스코퓨처엠 — 표준 계정 코드 없음',
    );
    const negative = bodyB.locator('[data-testid="full-row"]').first();
    await expect(negative.locator('td').nth(1)).toHaveText('-50,000,000');
    await expect(negative.locator('td').nth(1).locator('span')).toHaveClass(/text-red-800/);
    await expect(negative.locator('td').nth(0)).toContainText('비교 대상 아님');
  });

  test('기본 단위(억원)는 소수 1자리이고 반올림은 0 에서 먼 쪽이다. 백만원 단위도 값이 바뀐다', async ({
    page,
  }) => {
    await page.goto(pair);
    await expect(page.locator('table caption')).toContainText('단위: 억원');
    await expect(cellsOf(page, 'ifrs-full_Assets').nth(0)).toHaveText('50,000.0');
    await expect(cellsOf(page, 'ifrs-full_Assets').nth(1)).toHaveText('20,000.0');
    await expect(cellsOf(page, 'ifrs-full_Liabilities').nth(0)).toHaveText('90,071,992.5');
    await expect(cellsOf(page, 'dart_OnlyAlpha').nth(0)).toHaveText('1.2'); // 123,456,789 원
    await expect(page.getByTestId('full-body-unaligned-b').locator('td').nth(1)).toHaveText('-0.5'); // -50,000,000 원 → -0.5 억 (0 에서 먼 쪽)
    await page.goto(`${pair}&unit=mil`);
    await expect(cellsOf(page, 'ifrs-full_Assets').nth(0)).toHaveText('5,000,000');
    await expect(page.getByRole('radio', { name: '백만원' })).toBeChecked();
  });

  test('값이 없는 계정(null)은 "—" 이고 스크린 리더에는 "데이터 없음" 으로 읽힌다', async ({
    page,
  }) => {
    await page.goto(`${pairWon}&sj=pl`);
    const cell = cellsOf(page, 'ifrs-full_ProfitLoss').nth(1);
    await expect(cell).toContainText('데이터 없음');
    await expect(cell.locator('[aria-hidden="true"]')).toHaveText('—');
    await expect(cell.locator('.sr-only')).toHaveText('데이터 없음');
  });
});

test.describe('P3-16b: 탭·연도·기준·통화', () => {
  test('탭은 링크이고 손익계산서는 IS 다음에 CIS 를 합쳐 보여 준다. 현금흐름표의 음수는 부호와 함께 보인다', async ({
    page,
  }) => {
    await page.goto(pairWon);
    const tabs = page.getByTestId('full-tabs');
    await expect(tabs.getByRole('link', { name: '재무상태표' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await tabs.getByRole('link', { name: '손익계산서(포괄손익 포함)' }).click();
    await expect(page).toHaveURL(/sj=pl/);
    await expect(page.locator('table caption')).toContainText(`${L}년 손익계산서(포괄손익 포함)`);
    expect(await accountIds(page)).toEqual([
      'ifrs-full_Revenue',
      'ifrs-full_ProfitLoss',
      'ifrs-full_ComprehensiveIncome',
    ]);
    await expect(cellsOf(page, 'ifrs-full_Revenue').nth(0)).toHaveText('2,500,000,000,000');
    await expect(cellsOf(page, 'ifrs-full_ComprehensiveIncome').nth(1)).toContainText(
      '데이터 없음',
    );
    await tabs.getByRole('link', { name: '현금흐름표' }).click();
    await expect(page).toHaveURL(/sj=cf/);
    expect(await accountIds(page)).toEqual(['ifrs-full_CashFlowsFromUsedInOperatingActivities']);
    const cfCells = cellsOf(page, 'ifrs-full_CashFlowsFromUsedInOperatingActivities');
    await expect(cfCells.nth(0)).toHaveText('300,000,000,000');
    await expect(cfCells.nth(1)).toHaveText('-50,000,000,000');
    await expect(cfCells.nth(1).locator('span')).toHaveClass(/text-red-800/);
    await expect(
      page.getByRole('region', { name: '전체 재무제표 표 (가로 스크롤)' }),
    ).toBeVisible();
    // 옵션(단위)은 탭을 바꿔도 URL 에 유지된다
    await expect(page).toHaveURL(/unit=won/);
  });

  test('연도 링크: 최신 5개 연도가 최신 순이고 현재 연도에 aria-current 가 있다. 연도를 바꾸면 그 연도의 행이 보인다', async ({
    page,
  }) => {
    await page.goto(pairWon);
    const years = page.getByTestId('full-years').getByRole('link');
    expect((await years.allTextContents()).map((t) => t.trim())).toEqual(
      [0, 1, 2, 3, 4].map((i) => `${L - i}년`),
    );
    await expect(years.first()).toHaveAttribute('aria-current', 'page');
    await page
      .getByTestId('full-years')
      .getByRole('link', { name: `${L - 1}년` })
      .click();
    await expect(page).toHaveURL(new RegExp(`year=${L - 1}`));
    await expect(cellsOf(page, 'ifrs-full_Assets').nth(0)).toHaveText('4,000,000,000,000');
    // B 는 그 연도 스냅숏이 없다 → 열은 "아직 없음" 안내로 바뀌고 A 만 값이 있다
    await expect(page.getByTestId('full-col-b')).toContainText(
      '전체 재무제표를 아직 불러오지 않았습니다',
    );
    await expect(page.getByTestId('full-company-state-b')).toHaveText(
      '전체 재무제표를 아직 불러오지 않았습니다',
    );
    // seedFullStatements 는 관심 회사(workspace_member)를 넣지 않으므로 B 는 관심 회사가 아니다
    await expect(page.getByTestId('full-company-hint-b')).toHaveText(
      '관심 회사로 추가하면 자동으로 불러옵니다',
    );
    await expect(cellsOf(page, 'ifrs-full_Assets').nth(1)).toContainText('데이터 없음');
  });

  test('창 밖(오래된)·형식이 틀린 연도는 무시되어 최신 연도가 보인다 (리디렉트 없음)', async ({
    page,
  }) => {
    for (const y of [String(L - 10), '1999', 'zz', '20x5']) {
      const resp = await page.goto(`${pairWon}&year=${y}`);
      expect(resp?.status(), y).toBe(200);
      expect(new URL(page.url()).searchParams.get('year'), `리디렉트 없음 ${y}`).toBe(y);
      await expect(cellsOf(page, 'ifrs-full_Assets').nth(0)).toHaveText('5,000,000,000,000');
    }
  });

  test('연결·별도 혼합이면 경고, 연결만으로 바꾸면 "다른 기준만 있음" 안내가 나온다', async ({
    page,
  }) => {
    await page.goto(`/compare/statements?a=${F.ECO.code}&b=${A}&unit=won`);
    await expect(page.getByTestId('full-col-a')).toContainText('별도');
    await expect(page.getByTestId('full-col-b')).toContainText('연결');
    await expect(page.getByTestId('full-notice-basis_mixed')).toContainText(
      '두 회사의 재무제표 기준이 다릅니다',
    );
    await expect(page.getByTestId('full-notice-basis_mixed')).toContainText('경고');
    await expect(cellsOf(page, 'ifrs-full_Assets').nth(0)).toHaveText('800,000,000,000');
    // 기준을 연결만으로: 에코프로비엠은 연결 자료가 없고 별도만 있다
    await page.goto(`/compare/statements?a=${F.ECO.code}&b=${A}&unit=won&basis=cfs`);
    await expect(page.getByTestId('full-company-state-a')).toContainText(
      '연결 재무제표가 없습니다',
    );
    await expect(page.getByTestId('full-company-state-a')).toContainText(
      '별도 재무제표만 있습니다',
    );
    await expect(page.getByTestId('full-notice-basis_mixed')).toHaveCount(0);
    // 별도만: A 는 별도 자료가 없다 (연결만 있음)
    await page.goto(`/compare/statements?a=${A}&b=${F.ECO.code}&unit=won&basis=ofs`);
    await expect(page.getByTestId('full-company-state-a')).toContainText(
      '별도 재무제표가 없습니다',
    );
  });

  test('통화가 다르면 경고하고 환산하지 않는다 (열마다 통화·단위가 표시된다)', async ({ page }) => {
    await page.goto(`/compare/statements?a=${A}&b=${F.USD.code}&unit=won`);
    await expect(page.getByTestId('full-notice-currency_mismatch')).toContainText(
      '통화가 달라 값을 그대로 비교할 수 없습니다',
    );
    await expect(page.getByTestId('full-notice-currency_mismatch')).toContainText('환산 없음');
    await expect(page.getByTestId('full-col-b')).toContainText('USD');
    await expect(page.getByTestId('full-col-b')).toContainText('통화 USD');
    await expect(page.getByTestId('full-col-a')).toContainText('단위: 원');
    await expect(cellsOf(page, 'ifrs-full_Assets').nth(0)).toHaveText('5,000,000,000,000');
    await expect(cellsOf(page, 'ifrs-full_Assets').nth(1)).toHaveText('12,000,000,000'); // 환산 없이 그대로
    // 기본 단위 라벨은 통화를 따른다
    await page.goto(`/compare/statements?a=${A}&b=${F.USD.code}`);
    await expect(page.getByTestId('full-col-b')).toContainText('단위: 억 USD');
  });
});

test.describe('P3-16: 상태·입력 안내 (인라인, 상태 200, 리디렉트 없음 — ADR-096)', () => {
  test('자료 없음·조회 실패 열은 표 없이 상태 카드와 안내만 보이고 방문자에게는 관리자 정보가 없다', async ({
    page,
  }) => {
    await page.goto(`/compare/statements?a=${F.NODATA.code}&b=${F.FAILED.code}`);
    await expect(page.getByTestId('full-no-table')).toContainText(
      `${L}년 사업연도에 표시할 전체 재무제표가 없습니다`,
    );
    await expect(page.getByTestId('full-table')).toHaveCount(0);
    await expect(page.getByTestId('full-company-state-a')).toHaveText(
      'DART에 이 연도의 전체 재무제표가 없습니다',
    );
    await expect(page.getByTestId('full-company-a')).toContainText('DART 자료 없음');
    await expect(page.getByTestId('full-company-state-b')).toHaveText('불러오지 못했습니다');
    await expect(page.getByTestId('full-company-b')).toContainText('실패');
    await expect(page.getByTestId('full-admin-error-b')).toHaveCount(0);
    await expect(page.getByTestId('full-company-a').getByRole('button')).toHaveCount(0);
  });

  test('아직 불러오지 않은 관심 회사가 아닌 회사는 "아직 없음" + 관심 회사로 추가하면 자동 조회된다는 안내가 보인다', async ({
    page,
  }) => {
    await page.goto(`/compare/statements?a=${F.NONE.code}&b=${F.NONE2.code}`);
    for (const slot of ['a', 'b']) {
      await expect(page.getByTestId(`full-company-state-${slot}`)).toHaveText(
        '전체 재무제표를 아직 불러오지 않았습니다',
      );
      await expect(page.getByTestId(`full-company-hint-${slot}`)).toHaveText(
        '관심 회사로 추가하면 자동으로 불러옵니다',
      );
      await expect(page.getByTestId(`full-company-${slot}`)).toContainText('아직 없음');
    }
    await expect(page.getByTestId('full-no-table')).toBeVisible();
  });

  test('관심 회사는 "관심 회사는 자동으로 불러옵니다", 아닌 회사는 "추가하면" 안내가 각각 보인다', async ({
    page,
  }) => {
    await addMember(db, F.NONE.code); // a 만 관심 회사 (활성 구성원)
    await page.goto(`/compare/statements?a=${F.NONE.code}&b=${F.NONE2.code}`);
    await expect(page.getByTestId('full-company-hint-a')).toHaveText(
      '관심 회사는 자동으로 불러옵니다',
    );
    await expect(page.getByTestId('full-company-hint-b')).toHaveText(
      '관심 회사로 추가하면 자동으로 불러옵니다',
    );
    for (const slot of ['a', 'b']) {
      await expect(page.getByTestId(`full-company-state-${slot}`)).toHaveText(
        '전체 재무제표를 아직 불러오지 않았습니다',
      );
    }
  });

  test('회사 코드가 비었거나 하나뿐이거나 잘못되면 상태 200 으로 인라인 안내를 보여 준다 (URL 그대로)', async ({
    page,
  }) => {
    let resp = await page.goto('/compare/statements');
    expect(resp?.status()).toBe(200);
    await expect(page.getByTestId('full-notice-intro')).toContainText(
      '비교할 회사 두 곳을 선택하세요',
    );
    // #108: 회사 선택은 이 화면의 선택기에서 한다 (/compare 로 보내는 링크가 없다)
    await expect(page.getByTestId('compare-slot-a')).toBeVisible();
    await expect(page.getByTestId('compare-slot-b')).toBeVisible();
    await expect(page.getByTestId('full-select-companies-link')).toHaveCount(0);
    await expect(page.getByTestId('full-table')).toHaveCount(0);

    resp = await page.goto(`/compare/statements?a=${A}&unit=won`);
    expect(resp?.status()).toBe(200);
    // select_second 는 안내(info) 수준으로 B 슬롯 아래에 인라인으로 나온다 (오류 라벨 아님)
    const second = page.getByTestId('compare-slot-problem-b');
    await expect(second).toContainText('비교할 두 번째 회사를 선택하세요.');
    await expect(second).toContainText('안내');
    await expect(second).not.toContainText('오류');
    await expect(page.getByTestId('full-notice-select_second')).toHaveCount(0);
    await expect(page.getByTestId('full-col-a')).toContainText('엘앤에프'); // 한 회사만으로도 표가 나온다
    await expect(page.getByTestId('full-col-b')).toHaveCount(0);

    resp = await page.goto(`/compare/statements?a=abc&b=99999999&year=zz&sj=zz&unit=zz&basis=zz`);
    expect(resp?.status()).toBe(200);
    expect(new URL(page.url()).search).toBe('?a=abc&b=99999999&year=zz&sj=zz&unit=zz&basis=zz');
    const slotA = page.getByTestId('compare-slot-problem-a');
    await expect(slotA).toContainText('회사 A');
    await expect(slotA).toContainText('abc');
    await expect(slotA).toContainText('오류');
    const slotB = page.getByTestId('compare-slot-problem-b');
    await expect(slotB).toContainText('99999999');
    await expect(slotB).toContainText('오류');
    // 슬롯에 묶인 안내는 페이지 안내 목록에 중복해서 나오지 않는다 (이 URL 의 모든 안내가 슬롯 안내라 목록 자체가 없다)
    await expect(page.getByTestId('full-notice-invalid_format')).toHaveCount(0);
    await expect(page.getByTestId('full-notice-unknown_company')).toHaveCount(0);
    await expect(page.getByTestId('full-notices')).toHaveCount(0);
    // 선택기와 옵션 폼은 입력 오류 상태에서도 그대로 보인다
    await expect(page.getByTestId('compare-slot-a')).toBeVisible();
    await expect(page.getByTestId('full-options')).toBeVisible();

    resp = await page.goto(`/compare/statements?a=${A}&b=${A}`);
    expect(resp?.status()).toBe(200);
    expect(new URL(page.url()).search).toBe(`?a=${A}&b=${A}`);
    const same = page.getByTestId('compare-slot-problem-b');
    await expect(same).toContainText('같은 회사를 두 번 선택할 수 없습니다');
    await expect(same).toContainText('오류');
    await expect(page.getByTestId('full-notice-same_company')).toHaveCount(0);
  });

  test('/compare 에는 선택한 회사·옵션을 담은 "전체 재무제표 보기" 링크가 있고 누르면 이 화면으로 온다', async ({
    page,
  }) => {
    await page.goto(`/compare?a=${A}&b=${B}&unit=mil`);
    const link = page.getByTestId('compare-full-statements-link');
    await expect(link).toHaveText('전체 재무제표 보기');
    await expect(link).toHaveAttribute('href', `/compare/statements?a=${A}&b=${B}&unit=mil`);
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/compare/statements\\?a=${A}&b=${B}&unit=mil$`));
    await expect(page.getByRole('heading', { level: 1, name: '전체 재무제표 비교' })).toBeVisible();
    await expect(cellsOf(page, 'ifrs-full_Assets').nth(0)).toHaveText('5,000,000');
    // 돌아가기 링크는 같은 선택을 /compare 로 되돌린다
    await page.getByTestId('full-compare-link').click();
    await expect(page).toHaveURL(new RegExp(`/compare\\?a=${A}&b=${B}&unit=mil$`));
    // 회사를 하나도 못 고른 /compare 에는 링크가 없다
    await page.goto('/compare');
    await expect(page.getByTestId('compare-full-statements-link')).toHaveCount(0);
  });
});

test.describe('P3-17: 출처 링크와 표기', () => {
  test('저장된 공시는 /filings/{rceptNo}, 나머지는 DART 뷰어(새 탭, noopener noreferrer)이고 출처가 표시된다', async ({
    page,
  }) => {
    await page.goto(pairWon);
    const stored = page
      .getByTestId('full-col-a')
      .getByRole('link', { name: /엘앤에프 .* 사업보고서 출처/ });
    await expect(stored).toHaveAttribute('href', `/filings/${rceptOf(A, L)}`);
    await expect(stored).not.toHaveAttribute('target', '_blank');
    // 접근 가능한 이름은 보이는 텍스트("보기")로 시작한다 (label-content-name-mismatch 방지)
    await expect(stored).toHaveAccessibleName(new RegExp(`^보기.*엘앤에프 ${L} 사업보고서 출처`));
    await expect(stored).not.toHaveAttribute('aria-label', /.+/);

    const dart = page
      .getByTestId('full-col-b')
      .getByRole('link', { name: /포스코퓨처엠 .* 사업보고서 출처/ });
    await expect(dart).toHaveAttribute(
      'href',
      new RegExp(`dart\\.fss\\.or\\.kr.*${rceptOf(B, L)}`),
    );
    await expect(dart).toHaveAttribute('target', '_blank');
    await expect(dart).toHaveAttribute('rel', /noopener/);
    await expect(dart).toHaveAttribute('rel', /noreferrer/);
    await expect(dart).toHaveAccessibleName(
      new RegExp(`^보기.*포스코퓨처엠 ${L} 사업보고서 출처.*새 창`),
    );
    await expect(page.getByTestId('full-source-note')).toHaveText('출처: 금융감독원 DART');

    await stored.click();
    await expect(page).toHaveURL(new RegExp(`/filings/${rceptOf(A, L)}$`));
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  });
});

test.describe('P3-14: 방문해도 아무것도 만들지 않는다', () => {
  test('탭·연도·옵션 이동과 잘못된 입력 후에도 작업·원장·LLM 호출·감사·상한 버킷·스냅숏이 같고 외부 요청이 없다', async ({
    page,
  }) => {
    await seedSelectorSearchable(db, [B]); // 선택기 검색은 재무 데이터가 있는 회사만 돌려준다
    const before = await fullSideEffectCounts(db);
    const external: string[] = [];
    page.on('request', (r) => {
      const u = new URL(r.url());
      if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') external.push(r.url());
    });
    await page.goto(pair);
    await page.getByRole('radio', { name: '원', exact: true }).check();
    await page.getByRole('radio', { name: '연결만' }).check();
    await page.getByRole('button', { name: '적용' }).click();
    await expect(page).toHaveURL(/unit=won/);
    await page.getByTestId('full-tabs').getByRole('link', { name: '현금흐름표' }).click();
    await expect(page).toHaveURL(/sj=cf/);
    await page
      .getByTestId('full-years')
      .getByRole('link', { name: `${L - 1}년` })
      .click();
    await page.goto(`/compare/statements?a=${F.NONE.code}&b=${F.NONE2.code}`);
    await page.goto('/compare/statements?a=abc&b=99999999');
    await page.goto('/compare/statements');
    await expect(page.getByRole('heading', { level: 1, name: '전체 재무제표 비교' })).toBeVisible();
    // #108: 선택기로 검색하고 고르는 것(공개 읽기 전용 검색 + 화면 이동)도 아무것도 만들지 않는다
    const comboA = page.getByRole('combobox', { name: '회사 A' });
    await waitForHydrated(comboA);
    await comboA.fill(F.A.name);
    await expect(page.getByRole('listbox').getByRole('option')).toHaveCount(1);
    await comboA.press('ArrowDown');
    await comboA.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/compare/statements\\?a=${A}$`));
    const comboB = page.getByRole('combobox', { name: '회사 B' });
    await waitForHydrated(comboB);
    await comboB.fill(F.B.name);
    await expect(page.getByRole('listbox').getByRole('option')).toHaveCount(1);
    await comboB.press('ArrowDown');
    await comboB.press('Enter');
    await expect(page).toHaveURL(new RegExp(`a=${A}&b=${B}`));
    await expect(page.getByTestId('full-table')).toBeVisible();
    // 폴러가 돌 일도 없다 (조회 중인 회사가 없다)
    await page.waitForTimeout(1200);
    expect(external, '외부 도메인으로 나간 요청').toEqual([]);
    expect(await fullSideEffectCounts(db)).toEqual(before);
  });

  test('"아직 불러오지 않았습니다" 안내 화면(관심 회사 포함)을 열어 두어도 호출이 생기지 않는다 (원장 0)', async ({
    page,
  }) => {
    await addMember(db, F.NONE.code);
    await page.goto(`/compare/statements?a=${F.NONE.code}&b=${F.NONE2.code}`);
    await page.waitForTimeout(1200);
    expect(await fullLedgerCount(db)).toBe(0);
    expect(await fullJobs(db)).toEqual([]);
  });
});

test.describe('ADR-047 / P3-15c: 방문자 화면에는 관리자 컨트롤·경로·오류 분류가 없다', () => {
  test('방문자 HTML 과 RSC 응답에 관리자 전용 문자열이 없다 (조회 실패 회사 포함)', async ({
    page,
  }) => {
    await becomeVisitor(page);
    const url = `/compare/statements?a=${F.FAILED.code}&b=${F.NONE.code}`;
    const html = await (await page.context().request.get(url)).text();
    expect(html).toContain('__next_f');
    expect(html).toContain('불러오지 못했습니다'); // 실패 상태 자체는 공개
    for (const needle of FULL_ADMIN_ONLY_STRINGS) {
      expect(html, `방문자 HTML: ${needle}`).not.toContain(needle);
    }
    const rsc = await page.context().request.get(url, { headers: { RSC: '1' } });
    const rscText = await rsc.text();
    expect(rscText.length).toBeGreaterThan(0);
    for (const needle of FULL_ADMIN_ONLY_STRINGS) {
      expect(rscText, `방문자 RSC: ${needle}`).not.toContain(needle);
    }
    // 정상 표 화면도 같다
    const okHtml = await (await page.context().request.get(pairWon)).text();
    for (const needle of FULL_ADMIN_ONLY_STRINGS) {
      expect(okHtml, `방문자 HTML(표): ${needle}`).not.toContain(needle);
    }
    expect(okHtml).not.toContain(E2E_ADMIN_PASSWORD);
  });

  test('관리자에게는 버튼·오류 분류가 있다 (연결 조회 실패 회사: 상태 코드 020)', async ({
    page,
  }) => {
    await loginAsAdminApi(page);
    await page.goto(`/compare/statements?a=${F.FAILED.code}&b=${F.NONE.code}`);
    await expect(page.getByTestId('full-fetch-a')).toBeVisible();
    await expect(page.getByTestId('full-fetch-b')).toBeVisible();
    await expect(page.getByTestId('full-admin-error-a')).toHaveText(
      '최근 조회 오류: OpenDART 오류 (상태 코드 020)',
    );
    await expect(page.getByTestId('full-admin-error-b')).toHaveCount(0);
  });

  test('로그아웃(쿠키 삭제) 후 같은 화면에는 버튼이 다시 사라진다', async ({ page }) => {
    await loginAsAdminApi(page);
    await page.goto(pair);
    await expect(page.getByTestId('full-fetch-a')).toBeVisible();
    await becomeVisitor(page);
    await page.goto(pair);
    await expect(page.getByTestId('full-fetch-a')).toHaveCount(0);
  });
});

test.describe('P3-15 / S11: 관리자 "전체 재무제표 불러오기" 흐름', () => {
  const pending = `/compare/statements?a=${F.NONE.code}&b=${F.NONE2.code}&unit=won`;

  test('버튼 → 202 완료 대화상자 → 불러오는 중 표시 → 완료되면 자동으로 표가 나온다', async ({
    page,
  }) => {
    await loginAsAdminApi(page);
    await page.goto(pending);
    const buttonA = page.getByTestId('full-fetch-a');
    const buttonB = page.getByTestId('full-fetch-b');
    await expect(buttonA).toHaveText('전체 재무제표 불러오기: 후보회사4');
    await expect(buttonA).toBeEnabled();
    expect(await fullJobs(db)).toEqual([]);
    await waitForHydrated(buttonA);
    await buttonA.click();
    // 버튼이 비활성화되므로 포커스는 회사 제목으로 옮겨진다
    await expectResultDialog(page, '완료', '전체 재무제표 조회 작업을 등록했습니다', {
      title: '전체 재무제표 불러오기',
      focus: page.locator('#full-company-heading-a'),
    });
    expect(await fullJobs(db)).toEqual([{ status: 'queued', dedupe_key: dedupeOf(F.NONE.code) }]);
    // 대기 표시: 버튼 비활성·라벨 변경, 상태 문구, 라이브 영역
    await expect(buttonA).toBeDisabled();
    await expect(buttonA).toHaveText('불러오는 중: 후보회사4');
    await expect(page.getByTestId('full-company-state-a')).toHaveText(
      '전체 재무제표를 불러오는 중입니다',
    );
    await expect(page.getByTestId('full-company-hint-a')).toHaveCount(0);
    await expect(page.getByTestId('full-live-status')).toContainText(
      '불러오는 중입니다. 끝나면 화면이 자동으로 바뀝니다.',
    );
    // 다른 회사는 영향이 없다
    await expect(buttonB).toBeEnabled();
    await expect(page.getByTestId('full-company-state-b')).toHaveText(
      '전체 재무제표를 아직 불러오지 않았습니다',
    );
    // 등록만 했을 뿐 OpenDART 호출·원장·감사 기록은 없다
    expect(await fullLedgerCount(db)).toBe(0);
    expect((await fullSideEffectCounts(db)).admin_audit_log).toBe(0);

    // 워커가 끝낸 것처럼: 스냅숏을 넣고 작업을 완료로 바꾼다 → 폴러(5초)가 화면을 갱신한다
    await seedSnapshot(db, { corp: F.NONE.code, year: L, fs: 'CFS', rows: rowsA() });
    await finishJob(db, F.NONE.code);
    await expect(page.getByTestId('full-table')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('full-col-a')).toContainText('후보회사4');
    await expect(cellsOf(page, 'ifrs-full_Assets').nth(0)).toHaveText('5,000,000,000,000');
    await expect(page.getByTestId('full-company-state-a')).toHaveCount(0);
    await expect(buttonA).toBeEnabled();
    await expect(buttonA).toHaveText('전체 재무제표 불러오기: 후보회사4');
    await expect(page.getByTestId('full-live-status')).toHaveText(
      '전체 재무제표 조회가 끝났습니다.',
    );
    await expect(page.getByTestId('full-company-b')).toContainText('아직 없음');
  });

  test('이미 대기 중인 회사는 처음부터 "불러오는 중" 이고 비활성이다. 실행 중도 같다', async ({
    page,
  }) => {
    await seedPendingJob(db, F.NONE.code, 'queued');
    await seedPendingJob(db, F.NONE2.code, 'running');
    await loginAsAdminApi(page);
    await page.goto(pending);
    for (const slot of ['a', 'b']) {
      await expect(page.getByTestId(`full-fetch-${slot}`)).toBeDisabled();
      await expect(page.getByTestId(`full-fetch-${slot}`)).toContainText('불러오는 중');
      await expect(page.getByTestId(`full-company-state-${slot}`)).toHaveText(
        '전체 재무제표를 불러오는 중입니다',
      );
    }
    await expect(page.getByTestId('full-live-status')).toContainText('불러오는 중입니다');
    // 방문자에게도 대기 상태는 보인다 (버튼 없이)
    await becomeVisitor(page);
    await page.goto(pending);
    await expect(page.getByTestId('full-company-state-a')).toHaveText(
      '전체 재무제표를 불러오는 중입니다',
    );
    await expect(page.getByTestId('full-fetch-a')).toHaveCount(0);
  });

  test('키보드만으로 실행한다 (버튼 포커스 → Enter → 확인(Enter) → 포커스는 회사 제목)', async ({
    page,
  }) => {
    await loginAsAdminApi(page);
    await page.goto(pending);
    const buttonA = page.getByTestId('full-fetch-a');
    await waitForHydrated(buttonA);
    await buttonA.focus();
    await expect(buttonA).toBeFocused();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: /^완료/ });
    await expect(dialog).toContainText('전체 재무제표 조회 작업을 등록했습니다');
    await page.keyboard.press('Enter'); // 확인 버튼이 기본 포커스
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('#full-company-heading-a')).toBeFocused();
    expect(await fullJobs(db, F.NONE.code)).toHaveLength(1);
  });

  test('이미 등록된 작업이 있는 상태에서 다시 요청하면 409 오류 대화상자, 작업은 늘지 않는다 (화면 갱신 전 요청)', async ({
    page,
  }) => {
    await loginAsAdminApi(page);
    await page.goto(pending);
    const buttonA = page.getByTestId('full-fetch-a');
    await waitForHydrated(buttonA);
    // 화면을 연 뒤 다른 곳(관리자 다른 탭)에서 먼저 등록된 상황
    await seedPendingJob(db, F.NONE.code, 'queued');
    await buttonA.click();
    await expectResultDialog(
      page,
      '오류',
      '이 회사의 전체 재무제표 조회가 이미 대기 중이거나 실행 중입니다.',
      {
        focus: page.locator('#full-company-heading-a'),
      },
    );
    expect(await fullJobs(db, F.NONE.code)).toHaveLength(1);
    // 409 뒤에는 화면이 새로 읽혀 대기 상태가 반영된다
    await expect(buttonA).toBeDisabled();
    await expect(page.getByTestId('full-company-state-a')).toHaveText(
      '전체 재무제표를 불러오는 중입니다',
    );
  });

  test('상장사가 아닌 회사·네트워크 오류는 오류 대화상자로 서버 문구를 그대로 보여 준다 (404)', async ({
    page,
  }) => {
    await loginAsAdminApi(page);
    await page.goto(pending);
    const buttonA = page.getByTestId('full-fetch-a');
    await waitForHydrated(buttonA);
    // 요청을 가로채 404 로 응답한다 (화면의 오류 표시 경로 점검, 서버 404 자체는 아래 API 점검에서 확인한다)
    await page.route(`**${FULL_API}`, (route) =>
      route.fulfill({
        status: 404,
        contentType: 'application/json',
        body: JSON.stringify({
          error: {
            code: 'corp_not_found',
            message: '회사를 찾을 수 없습니다. 회사 마스터에 있는 상장사만 불러올 수 있습니다.',
          },
        }),
      }),
    );
    await buttonA.click();
    await expectResultDialog(
      page,
      '오류',
      '회사를 찾을 수 없습니다. 회사 마스터에 있는 상장사만 불러올 수 있습니다.',
      {
        focus: buttonA,
      },
    );
    await expect(buttonA).toBeEnabled();
    expect(await fullJobs(db)).toEqual([]);
  });
});

test.describe('P3-15: 등록 API (관리자 전용, 웹은 등록만)', () => {
  const post = (page: Page, data: unknown, headers: Record<string, string> = {}) =>
    page.context().request.fetch(FULL_API, {
      method: 'POST',
      headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'application/json', ...headers },
      data: typeof data === 'string' ? data : JSON.stringify(data),
    });

  test('세션 없음 401, CSRF 헤더 없음 403, 다른 출처 403 — 작업이 생기지 않는다', async ({
    page,
  }) => {
    await becomeVisitor(page);
    expect((await post(page, { corpCode: A })).status()).toBe(401);
    await loginAsAdminApi(page);
    expect((await post(page, { corpCode: A }, { 'X-Requested-With': '' })).status()).toBe(403);
    expect((await post(page, { corpCode: A }, { Origin: 'https://evil.example' })).status()).toBe(
      403,
    );
    expect(await fullJobs(db)).toEqual([]);
  });

  test('잘못된 본문은 400 invalid_input, 없는 회사는 404 corp_not_found 이고 작업이 생기지 않는다', async ({
    page,
  }) => {
    await loginAsAdminApi(page);
    for (const bad of [
      {},
      { corpCode: 'abc' },
      { corpCode: '1234567' },
      { corpCode: A, extra: 1 },
      { corpCode: 126380 },
      '{broken',
      '[]',
    ]) {
      const res = await post(page, bad);
      expect(res.status(), JSON.stringify(bad)).toBe(400);
      expect((await res.json()).error.code).toBe('invalid_input');
    }
    const missing = await post(page, { corpCode: '99999999' });
    expect(missing.status()).toBe(404);
    const body = (await missing.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('corp_not_found');
    expect(body.error.message).toContain('상장사만');
    expect(await fullJobs(db)).toEqual([]);
  });

  test('202 로 등록되고 같은 회사 두 번째 요청은 409 already_running 이다. 감사 기록·원장은 없다', async ({
    page,
  }) => {
    await loginAsAdminApi(page);
    const first = await post(page, { corpCode: A });
    expect(first.status()).toBe(202);
    const accepted = (await first.json()) as { jobId: number };
    expect(accepted.jobId).toBeGreaterThan(0);
    const payload = (await db.execute(sql`SELECT payload FROM jobs WHERE id = ${accepted.jobId}`))
      .rows[0] as { payload: { corpCode: string; reason: string; requestedAt: string } };
    expect(payload.payload).toMatchObject({ corpCode: A, reason: 'manual' });
    expect(Number.isNaN(Date.parse(payload.payload.requestedAt))).toBe(false);
    const second = await post(page, { corpCode: A });
    expect(second.status()).toBe(409);
    expect((await second.json()).error.code).toBe('already_running');
    // 다른 회사는 따로 등록된다
    expect((await post(page, { corpCode: B })).status()).toBe(202);
    expect((await fullJobs(db)).map((j) => j.dedupe_key).sort()).toEqual(
      [dedupeOf(A), dedupeOf(B)].sort(),
    );
    const counts = await fullSideEffectCounts(db);
    expect(counts.admin_audit_log).toBe(0);
    expect(counts.api_call_ledger).toBe(0);
  });

  test('작업이 끝나면 같은 회사를 다시 등록할 수 있다', async ({ page }) => {
    await loginAsAdminApi(page);
    expect((await post(page, { corpCode: A })).status()).toBe(202);
    await finishJob(db, A);
    expect((await post(page, { corpCode: A })).status()).toBe(202);
    expect((await fullJobs(db, A)).map((j) => j.status)).toEqual(['succeeded', 'queued']);
  });
});

test.describe('P3-21: 접근성·반응형 구조', () => {
  test('표는 이름 있는 포커스 가능한 스크롤 영역 안에 있고 머리글 scope 가 모두 지정된다', async ({
    page,
  }) => {
    await page.goto(pairWon);
    const region = page.getByRole('region', { name: '전체 재무제표 표 (가로 스크롤)' });
    await expect(region).toHaveAttribute('tabindex', '0');
    await region.focus();
    await expect(region).toBeFocused();
    expect(await page.locator('table th:not([scope])').count()).toBe(0);
    // 열 머리글: 계정 + 회사 2
    expect(await page.locator('table thead th[scope="col"]').count()).toBe(3);
    // 행 머리글: 정렬 본문 6 + 정렬하지 않은 본문 2 + 1
    expect(await page.locator('table th[scope="row"]').count()).toBe(6 + 2 + 1);
    expect(await page.locator('table th[scope="rowgroup"]').count()).toBe(2);
    // 모든 데이터 셀이 텍스트를 가진다 ("—" 은 sr-only 사유 포함)
    const empty = await page
      .locator('td')
      .evaluateAll((els) => els.filter((e) => (e.textContent ?? '').trim() === '').length);
    expect(empty).toBe(0);
    // 탭·연도는 이름 있는 nav 이고 현재 항목만 aria-current 를 가진다
    await expect(page.getByRole('navigation', { name: '재무제표 종류' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: '사업연도' })).toBeVisible();
    expect(await page.locator('[data-testid="full-tabs"] [aria-current="page"]').count()).toBe(1);
    expect(await page.locator('[data-testid="full-years"] [aria-current="page"]').count()).toBe(1);
  });

  test('좁은 화면에서 페이지는 가로로 넘치지 않고 표 영역만 스크롤된다 (axe 심각·치명 0)', async ({
    page,
  }) => {
    await page.goto(pairWon);
    await expect(page.getByTestId('full-table')).toBeVisible();
    await expectNoHorizontalScroll(page, '전체 재무제표');
    const width = page.viewportSize()!.width;
    const dims = await page
      .getByTestId('full-table-region')
      .evaluate((e) => ({ sw: e.scrollWidth, cw: e.clientWidth }));
    if (width <= 400) {
      expect(dims.sw, '375px 에서는 표 영역이 가로 스크롤된다').toBeGreaterThan(dims.cw);
    }
    await expectNoSeriousAxe(page, `전체 재무제표 @${width}px`);
  });

  test('모든 상태(빈 선택·표·자료 없음·입력 오류·외화·별도 혼합·대기 중)에서 axe 심각·치명 위반이 없다', async ({
    page,
  }) => {
    await seedPendingJob(db, F.NONE2.code, 'queued');
    for (const url of [
      '/compare/statements',
      `/compare/statements?a=${A}`,
      `${pairWon}&sj=pl`,
      `${pairWon}&sj=cf&year=${L - 1}`,
      `/compare/statements?a=${A}&b=${F.USD.code}`,
      `/compare/statements?a=${F.ECO.code}&b=${A}`,
      `/compare/statements?a=${F.NODATA.code}&b=${F.FAILED.code}`,
      `/compare/statements?a=${F.NONE.code}&b=${F.NONE2.code}`,
      '/compare/statements?a=abc&b=99999999&year=zz&sj=zz',
      `/compare/statements?a=${A}&b=${A}`, // #108: 같은 회사 입력 오류가 선택기 아래 인라인으로 나온다
    ]) {
      await page.goto(url);
      await expect(
        page.getByRole('heading', { level: 1, name: '전체 재무제표 비교' }),
      ).toBeVisible();
      await expectNoSeriousAxe(page, url);
    }
  });

  test('관리자 화면(버튼·대기 중·오류 분류)도 axe 심각·치명 위반이 없고 버튼 이름이 회사별로 구분된다', async ({
    page,
  }) => {
    await seedPendingJob(db, F.NONE2.code, 'queued');
    await loginAsAdminApi(page);
    await page.goto(`/compare/statements?a=${F.FAILED.code}&b=${F.NONE2.code}`);
    await expect(page.getByTestId('full-fetch-a')).toBeVisible();
    await expect(
      page.getByRole('button', { name: /^전체 재무제표 불러오기\s*:\s*후보회사3$/ }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: /^불러오는 중\s*:\s*후보회사5$/ }),
    ).toBeDisabled();
    await expectNoHorizontalScroll(page, '관리자 전체 재무제표');
    await expectNoSeriousAxe(page, '전체 재무제표 (관리자)');
  });
});

// ---------------------------------------------------------------------------
// #108: /compare/statements 의 회사 선택기와 공용 표시 옵션 폼
// ---------------------------------------------------------------------------
test.describe('#108: 전체 재무제표 회사 선택기와 표시 옵션', () => {
  const ECO = C.ECO_BM.code;
  const ECO_NAME = C.ECO_BM.name;
  const paramsOf = (page: Page) => Object.fromEntries(new URL(page.url()).searchParams);

  test.beforeEach(async () => {
    // 검색은 fin_key_account 가 있는 회사만 돌려준다: A 는 시드에 있고 B, 에코프로비엠(별도 전용)을 더한다
    await seedSelectorSearchable(db, [B, ECO]);
  });

  /** 콤보박스에서 검색어로 회사를 하나 골라 Enter 로 선택한다 (키보드만) */
  async function pick(page: Page, slot: 'A' | 'B', query: string) {
    const combo = page.getByRole('combobox', { name: `회사 ${slot}` });
    await waitForHydrated(combo);
    await combo.focus();
    await combo.fill(query);
    await expect(page.getByRole('listbox').getByRole('option')).toHaveCount(1);
    await combo.press('ArrowDown');
    await expect(page.getByRole('listbox').getByRole('option').first()).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await combo.press('Enter');
  }

  test('AC1/AC9: 회사가 없는 화면에서 키보드만으로 A, B 를 고르면 같은 화면(경로)에 정규 URL 로 이동하고 새로고침해도 복원된다', async ({
    page,
  }) => {
    await page.goto(`/compare/statements?sj=pl&unit=won&year=${L - 1}`);
    await expect(page.getByTestId('compare-slot-a')).toBeVisible();
    await pick(page, 'A', F.A.name);
    // 경로는 /compare/statements 이고 /compare 로 가지 않는다. 연도·탭·단위가 유지된다 (정규형 순서)
    await expect(page).toHaveURL(
      new RegExp(`/compare/statements\\?a=${A}&year=${L - 1}&sj=pl&unit=won$`),
    );
    await expect(page.getByText('선택됨: 엘앤에프')).toBeVisible();
    await pick(page, 'B', F.B.name);
    await expect(page).toHaveURL(
      new RegExp(`/compare/statements\\?a=${A}&b=${B}&year=${L - 1}&sj=pl&unit=won$`),
    );
    await expect(page.getByTestId('full-col-a')).toContainText('엘앤에프');
    await expect(page.getByTestId('full-col-b')).toContainText('포스코퓨처엠');

    await page.reload();
    await expect(page.getByRole('combobox', { name: '회사 A' })).toHaveValue('엘앤에프');
    await expect(page.getByRole('combobox', { name: '회사 B' })).toHaveValue('포스코퓨처엠');
    await expect(page.getByRole('radio', { name: '원', exact: true })).toBeChecked();
    await expect(page.getByTestId('full-years').locator('[aria-current="page"]')).toHaveText(
      `${L - 1}년`,
    );
    await expect(page.getByRole('link', { name: '손익계산서' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  test('AC2: 다른 슬롯에서 고른 회사는 결과에서 빠지고 안내가 보인다. URL 로 직접 입력한 같은 회사는 인라인 오류이며 상태 200 이다', async ({
    page,
  }) => {
    await page.goto(`/compare/statements?a=${A}`);
    const comboB = page.getByRole('combobox', { name: '회사 B' });
    await waitForHydrated(comboB);
    await comboB.fill(F.A.name);
    const excludedHint = '회사 A에서 이미 고른 회사입니다. 다른 회사를 검색하세요.';
    await expect(page.getByText(excludedHint).first()).toBeVisible();
    await expect(page.getByRole('listbox').getByRole('option')).toHaveCount(0);
    expect(new URL(page.url()).search).toBe(`?a=${A}`); // 이동하지 않았다

    const resp = await page.goto(`/compare/statements?a=${A}&b=${A}`);
    expect(resp?.status()).toBe(200);
    expect(new URL(page.url()).search).toBe(`?a=${A}&b=${A}`); // 리디렉트 없음 (ADR-096)
    await expect(page.getByTestId('compare-slot-problem-b')).toContainText(
      '같은 회사를 두 번 선택할 수 없습니다',
    );
  });

  test('AC3: URL 이 명시한 연도·탭·단위는 B 를 바꿔도 유지된다', async ({ page }) => {
    await page.goto(`${pair}&year=${L - 1}&sj=pl&unit=won`);
    await expect(page.getByTestId('full-years').locator('[aria-current="page"]')).toHaveText(
      `${L - 1}년`,
    );
    await pick(page, 'B', ECO_NAME);
    await expect(page).toHaveURL(
      new RegExp(`/compare/statements\\?a=${A}&b=${ECO}&year=${L - 1}&sj=pl&unit=won$`),
    );
    await expect(page.getByTestId('full-years').locator('[aria-current="page"]')).toHaveText(
      `${L - 1}년`,
    );
    await expect(page.getByRole('link', { name: '손익계산서' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  test('AC3: A 를 바꿀 때도 유지되고, 별도 전용 회사로 바꿔도 기준 설정(basis)이 유지된다', async ({
    page,
  }) => {
    await page.goto(`${pair}&year=${L}&sj=cf&unit=mil&basis=ofs`);
    await pick(page, 'A', ECO_NAME);
    await expect(page).toHaveURL(new RegExp(`a=${ECO}&b=${B}&year=${L}&sj=cf&unit=mil&basis=ofs$`));
  });

  test('AC3: URL 에 연도가 없으면 표시 중인 기본 연도를 넣지 않고(새 조합이 기본 연도를 다시 고른다) 탭·단위는 유지한다', async ({
    page,
  }) => {
    await page.goto(`${pair}&sj=pl&unit=won`);
    await pick(page, 'B', ECO_NAME);
    await expect(page).toHaveURL(
      new RegExp(`/compare/statements\\?a=${A}&b=${ECO}&sj=pl&unit=won$`),
    );
    expect(paramsOf(page)).not.toHaveProperty('year');
  });

  test('AC3: 창 밖(잘못된) 연도는 이동 URL 에 실리지 않는다', async ({ page }) => {
    await page.goto(`${pair}&year=1999&sj=pl`);
    await pick(page, 'B', ECO_NAME);
    await expect(page).toHaveURL(new RegExp(`/compare/statements\\?a=${A}&b=${ECO}&sj=pl$`));
  });

  test('AC3: 바꾸기·지우기 링크도 연도·탭·단위·기준을 유지하고 두 회사가 모두 있을 때만 바꾸기가 있다', async ({
    page,
  }) => {
    await page.goto(`${pair}&year=${L - 1}&sj=pl&unit=won&basis=cfs`);
    const tail = `year=${L - 1}&sj=pl&unit=won&basis=cfs`;
    await expect(page.getByTestId('compare-swap')).toHaveAttribute(
      'href',
      `/compare/statements?a=${B}&b=${A}&${tail}`,
    );
    await page.getByTestId('compare-swap').click();
    await expect(page).toHaveURL(new RegExp(`a=${B}&b=${A}&${tail}$`));

    await page.getByRole('link', { name: /지우기\s*:\s*회사 A/ }).click();
    await expect(page).toHaveURL(new RegExp(`/compare/statements\\?b=${A}&${tail}$`));
    await expect(page.getByTestId('compare-swap')).toHaveCount(0); // 한 회사만 남으면 바꾸기가 없다
    await expect(page.getByTestId('compare-slot-problem-a')).toContainText('안내');

    await page.getByRole('link', { name: /지우기\s*:\s*회사 B/ }).click();
    await expect(page).toHaveURL(new RegExp(`/compare/statements\\?${tail}$`));
    await expect(page.getByTestId('full-notice-intro')).toBeVisible();
    await expect(page.getByRole('link', { name: /지우기/ })).toHaveCount(0);
  });

  test('AC3: 탭·연도 링크를 한 번 누르면 연도가 URL 에 명시되어 이후 회사를 바꿔도 유지된다', async ({
    page,
  }) => {
    await page.goto(pair);
    await page
      .getByTestId('full-years')
      .getByRole('link', { name: `${L - 1}년` })
      .click();
    await expect(page).toHaveURL(new RegExp(`year=${L - 1}`));
    await pick(page, 'B', ECO_NAME);
    await expect(page).toHaveURL(new RegExp(`a=${A}&b=${ECO}&year=${L - 1}$`));
  });

  test('AC4: 표시 옵션 제출은 회사·표시 연도·탭을 유지한다 (공용 옵션 폼, 같은 화면으로 제출)', async ({
    page,
  }) => {
    await page.goto(`${pair}&sj=cf&year=${L - 1}`);
    const form = page.getByRole('form', { name: '전체 재무제표 표시 옵션' });
    await expect(form).toBeVisible();
    await expect(page.getByTestId('full-options')).toBeVisible();
    await expect(page.getByTestId('compare-options')).toHaveCount(0);
    await page.getByRole('radio', { name: '원', exact: true }).check();
    await page.getByRole('radio', { name: '별도만' }).check();
    await page.getByRole('button', { name: '적용' }).click();
    await expect.poll(() => new URL(page.url()).pathname).toBe('/compare/statements');
    await expect
      .poll(() => paramsOf(page))
      .toMatchObject({ a: A, b: B, year: String(L - 1), sj: 'cf', unit: 'won', basis: 'ofs' });
    await expect(page.getByTestId('full-years').locator('[aria-current="page"]')).toHaveText(
      `${L - 1}년`,
    );
    await expect(page.getByRole('radio', { name: '원', exact: true })).toBeChecked();
    await expect(page.getByRole('radio', { name: '별도만' })).toBeChecked();
  });

  test('AC4: URL 에 연도가 없어도 옵션 제출은 화면에 보이는 연도를 유지하고, 기본 탭(재무상태표)은 sj 를 보내지 않는다', async ({
    page,
  }) => {
    await page.goto(pair);
    await page.getByRole('radio', { name: '백만원' }).check();
    await page.getByRole('button', { name: '적용' }).click();
    await expect
      .poll(() => paramsOf(page))
      .toMatchObject({ a: A, b: B, unit: 'mil', year: String(L) });
    expect(paramsOf(page)).not.toHaveProperty('sj');
    expect(paramsOf(page)).not.toHaveProperty('metric');
  });

  test('AC4: 옵션 폼은 회사가 없는 화면·입력 오류 화면에도 보이고 제출해도 오류 없이 200 이다. 보이지 않는 연도는 URL 에 고정되지 않는다 (D1-a)', async ({
    page,
  }) => {
    // 안내(intro) 화면: 표시 중인 연도가 없으므로 제출해도 year 가 실리지 않는다
    await page.goto('/compare/statements');
    await expect(page.getByTestId('full-options')).toBeVisible();
    await expect(page.getByTestId('full-years')).toHaveCount(0);
    await page.getByRole('radio', { name: '원', exact: true }).check();
    await page.getByRole('button', { name: '적용' }).click();
    await expect.poll(() => paramsOf(page)).toMatchObject({ unit: 'won' });
    expect(paramsOf(page)).not.toHaveProperty('a');
    expect(paramsOf(page)).not.toHaveProperty('year');
    await expect(page.getByTestId('full-notice-intro')).toBeVisible();
    // 이어서 회사를 고르면 기본 연도가 다시 정해진다 (year 가 고정되지 않는다)
    await pick(page, 'A', F.A.name);
    await expect(page).toHaveURL(new RegExp(`/compare/statements\\?a=${A}&unit=won$`));
    expect(paramsOf(page)).not.toHaveProperty('year');

    // 두 슬롯이 모두 잘못된 화면도 같다
    const resp = await page.goto('/compare/statements?a=abc&b=99999999');
    expect(resp?.status()).toBe(200);
    await expect(page.getByTestId('full-options')).toBeVisible();
    await expect(page.getByTestId('full-years')).toHaveCount(0);
    await page.getByRole('radio', { name: '원', exact: true }).check();
    await page.getByRole('button', { name: '적용' }).click();
    await expect.poll(() => paramsOf(page)).toMatchObject({ unit: 'won' });
    expect(paramsOf(page)).not.toHaveProperty('year');
    await pick(page, 'A', F.A.name);
    await expect(page).toHaveURL(new RegExp(`a=${A}`));
    expect(paramsOf(page)).not.toHaveProperty('year');
  });

  test('AC4: 연도 링크가 없는 화면(입력 오류)에서는 URL 의 유효한 연도도 옵션 제출로 이어지지 않고, 표가 있는 화면은 표시 연도를 유지한다', async ({
    page,
  }) => {
    await page.goto(`/compare/statements?a=abc&b=99999999&year=${L - 1}`);
    await expect(page.getByTestId('full-years')).toHaveCount(0);
    await page.getByRole('radio', { name: '백만원' }).check();
    await page.getByRole('button', { name: '적용' }).click();
    await expect.poll(() => paramsOf(page)).toMatchObject({ unit: 'mil' });
    expect(paramsOf(page)).not.toHaveProperty('year');

    // 표가 보이는 화면은 화면에 보이는 연도가 유지된다 (연도 링크가 있다)
    await page.goto(`${pair}&year=${L - 1}`);
    await expect(page.getByTestId('full-years').locator('[aria-current="page"]')).toHaveText(
      `${L - 1}년`,
    );
    await page.getByRole('radio', { name: '백만원' }).check();
    await page.getByRole('button', { name: '적용' }).click();
    await expect
      .poll(() => paramsOf(page))
      .toMatchObject({ a: A, b: B, unit: 'mil', year: String(L - 1) });
  });

  test('AC6: 선택을 바꾸면 "재무 비교로 돌아가기" 링크가 새 회사 쌍과 단위·기준을 따라가고 /compare 로 일관되게 오간다', async ({
    page,
  }) => {
    await page.goto(`${pair}&unit=won&year=${L - 1}&sj=pl`);
    await expect(page.getByTestId('full-compare-link')).toHaveAttribute(
      'href',
      `/compare?a=${A}&b=${B}&unit=won`,
    );
    await pick(page, 'B', ECO_NAME);
    await expect(page).toHaveURL(new RegExp(`b=${ECO}`));
    await expect(page.getByTestId('full-compare-link')).toHaveAttribute(
      'href',
      `/compare?a=${A}&b=${ECO}&unit=won`,
    );
    await page.getByTestId('full-compare-link').click();
    await expect(page).toHaveURL(new RegExp(`/compare\\?a=${A}&b=${ECO}&unit=won$`));
    await expect(page.getByTestId('compare-full-statements-link')).toHaveAttribute(
      'href',
      `/compare/statements?a=${A}&b=${ECO}&unit=won`,
    );
  });

  test('AC8: 선택·옵션 제출·바꾸기·지우기를 해도 작업·원장·감사·스냅숏이 늘지 않는다', async ({
    page,
  }) => {
    const before = await fullSideEffectCounts(db);
    await page.goto(`${pair}&year=${L - 1}`);
    await pick(page, 'B', ECO_NAME);
    await expect(page).toHaveURL(new RegExp(`b=${ECO}`));
    await page.getByTestId('compare-swap').click();
    await page.getByRole('link', { name: /지우기\s*:\s*회사 B/ }).click();
    await page.getByRole('button', { name: '적용' }).click();
    await expect(page).toHaveURL(/unit=eok/);
    await page.waitForTimeout(800);
    expect(await fullSideEffectCounts(db)).toEqual(before);
    expect(await fullJobs(db)).toEqual([]);
  });

  test('AC9: 키보드만으로 옵션을 바꾼다: 라디오 포커스 → Space → Tab ×2 → 적용 → Enter', async ({
    page,
  }) => {
    await page.goto(`${pair}&sj=pl`);
    const won = page.getByRole('radio', { name: '원', exact: true });
    await waitForHydrated(page.getByRole('combobox', { name: '회사 A' }));
    await won.focus();
    await page.keyboard.press('Space');
    await expect(won).toBeChecked();
    await page.keyboard.press('Tab'); // 재무제표 기준 그룹(현재 선택 항목)
    await expect(page.getByRole('radio', { name: '자동 (연결 우선)' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: '적용' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect.poll(() => paramsOf(page)).toMatchObject({ a: A, b: B, sj: 'pl', unit: 'won' });
  });

  test('선택기는 안내/오류 수준을 텍스트 라벨로 전한다 (select_second 는 안내, 형식 오류는 오류)', async ({
    page,
  }) => {
    await page.goto(`/compare/statements?a=${A}`);
    await expect(page.getByTestId('compare-slot-problem-b')).toContainText('안내');
    await page.goto('/compare/statements?a=abc');
    await expect(page.getByTestId('compare-slot-problem-a')).toContainText('오류');
  });

  test('슬롯 안내가 아닌 안내(예: 통화 혼합·기준 혼합)는 페이지 안내 목록에 그대로 나온다', async ({
    page,
  }) => {
    await page.goto(`/compare/statements?a=${A}&b=${F.USD.code}`);
    await expect(page.getByTestId('full-notices')).toBeVisible();
    await expect(page.getByTestId('full-notice-currency_mismatch')).toBeVisible();
    await expect(page.getByTestId('compare-slot-problem-a')).toHaveCount(0);
    await expect(page.getByTestId('compare-slot-problem-b')).toHaveCount(0);
  });

  test('화면 순서: 돌아가기 링크 → 선택기 → 표시 옵션 → 상태 카드 (DOM 순서)', async ({ page }) => {
    await page.goto(pair);
    const order = await page.evaluate(() => {
      const ids = ['full-compare-link', 'compare-slot-a', 'full-options', 'full-company-a'];
      const nodes = ids.map((id) => document.querySelector(`[data-testid="${id}"]`));
      return nodes.map((n, i) => (n ? i : -1)).every((v) => v >= 0)
        ? nodes.every(
            (n, i) =>
              i === 0 ||
              Boolean(nodes[i - 1]!.compareDocumentPosition(n!) & Node.DOCUMENT_POSITION_FOLLOWING),
          )
        : false;
    });
    expect(order).toBe(true);
  });

  test('선택기·옵션이 있는 화면도 axe 심각·치명 위반이 없고 가로로 넘치지 않는다 (선택 후 상태 포함)', async ({
    page,
  }) => {
    await page.goto(`${pair}&year=${L - 1}&sj=pl`);
    await expectNoHorizontalScroll(page, '전체 재무제표 선택기');
    await expectNoSeriousAxe(page, '전체 재무제표 선택기 (선택됨)');
    await page.goto('/compare/statements');
    await expectNoHorizontalScroll(page, '전체 재무제표 선택기 (빈 선택)');
    await expectNoSeriousAxe(page, '전체 재무제표 선택기 (빈 선택)');
  });
});

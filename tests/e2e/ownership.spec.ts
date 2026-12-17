// P4-M2 지분 화면(/ownership, /ownership/{corpCode}) E2E: P4-9(방문자에게 관리자 컨트롤·오류 분류 없음), P4-10(읽기 전용),
// P4-11~16, P4-18, P4-23, P4-25 (이전 관심 회사 표시), S9~S11.
// - 시드: support/ownership-data.ts (관심 4곳 + 이전 관심 2곳, 정확 문자열 수치, 2^53 초과 값, XSS 문자열, 관리자 전용 오류 분류)
// - 워커는 띄우지 않는다: 갱신 작업은 DB 에 등록만 되고, 완료는 테스트가 작업 상태를 직접 바꿔 흉내 낸다 (실제 OpenDART 호출 없음)
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { createTestDb } from '../support/db';
import { parseCsv } from '../support/csv';
import { addAlert, alertReadAt, unreadCountInDb } from './support/alerts-data';
import {
  becomeVisitor,
  expectNoHorizontalScroll,
  expectNoSeriousAxe,
  loginAsAdminApi,
} from './support/audit';
import { resetFeedData, rno } from './support/feed-data';
import {
  CHART_RATES,
  HOSTILE,
  L,
  O,
  OWN_VISITOR_FORBIDDEN,
  REFRESH_API,
  SEED,
  XSS,
  dotted,
  finishRefreshJob,
  kstDay,
  majorNo,
  ownershipSideEffectCounts,
  refreshJobs,
  refreshDedupeOf,
  seedOwnershipE2E,
  seedRefreshPending,
} from './support/ownership-data';
import { OWN_ADMIN_ONLY_STRINGS, resetStatusData } from './support/status-data';
import { expectResultDialog, waitForHydrated } from './support/ui';

const { db, close } = createTestDb({ max: 2 });

test.beforeEach(async () => {
  await seedOwnershipE2E(db);
});
test.afterAll(async () => {
  await resetStatusData(db);
  await resetFeedData(db);
  await close();
});

const tid = (page: Page, id: string) => page.getByTestId(id);
const detail = (code: string) => `/ownership/${code}`;
const SUCCESS = '지분 데이터 갱신 작업을 등록했습니다. 워커가 곧 실행합니다.';

test.describe('P4-11: 목록 /ownership', () => {
  test('관심 회사 표: 목록 순서, 회사 링크, 그룹 지분율·기준일·최근 건수·최근 보고일이 정확하다', async ({
    page,
  }) => {
    const res = await page.goto('/ownership');
    expect(res?.status()).toBe(200);
    await expect(page).toHaveTitle(/지분 현황/);
    await expect(page.getByRole('heading', { level: 1, name: '지분 현황' })).toBeVisible();
    // 활성 관심 회사 4곳이 관심 목록 순서(추가 순)로 나온다
    const rows = await page
      .locator('[data-testid="ownership-overview-table"] [data-testid^="ownership-row-"]')
      .evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
    expect(rows).toEqual(
      [O.FULL, O.NODATA, O.EMPTY, O.FAILED].map((c) => `ownership-row-${c.code}`),
    );
    await expect(page.locator('table caption').first()).toHaveText('관심 회사 지분 현황');
    // 데이터가 있는 회사: 보통주 합계 행의 기말 지분율(보고된 값 그대로), 최근 365일 보고 4건(대체·1년 이전 제외), 최근 보고일
    await expect(tid(page, `ownership-link-${O.FULL.code}`)).toHaveText(O.FULL.name);
    await expect(tid(page, `ownership-group-rate-${O.FULL.code}`)).toContainText('20.250%');
    await expect(tid(page, `ownership-recent-count-${O.FULL.code}`)).toContainText('4');
    await expect(tid(page, `ownership-latest-major-${O.FULL.code}`)).toContainText(
      dotted(kstDay(SEED.m1.offset)),
    );
    // 열 머리글·행 머리글 scope
    expect(await page.locator('th:not([scope])').count()).toBe(0);
    await expect(
      page.locator('[data-testid="ownership-overview-table"] thead th[scope="col"]'),
    ).toHaveCount(6);
  });

  test('자료 없는 회사는 안내 행, 방문자에게는 관리자 안내 문구가 없다', async ({ page }) => {
    await page.goto('/ownership');
    await expect(tid(page, `ownership-empty-row-${O.EMPTY.code}`)).toContainText(
      '지분 데이터를 아직 불러오지 않았습니다.',
    );
    await expect(tid(page, `ownership-admin-hint-${O.EMPTY.code}`)).toHaveCount(0);
    await expect(page.getByText('상세 화면에서 지금 갱신할 수 있습니다.')).toHaveCount(0);
    // 목록 화면에는 관리자 컨트롤이 없다 (관리자여도)
    await expect(tid(page, 'ownership-refresh')).toHaveCount(0);
    await loginAsAdminApi(page);
    await page.goto('/ownership');
    await expect(tid(page, `ownership-admin-hint-${O.EMPTY.code}`)).toHaveText(
      '상세 화면에서 지금 갱신할 수 있습니다.',
    );
    await expect(tid(page, 'ownership-refresh')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /갱신/ })).toHaveCount(0);
  });

  test('이전 관심 회사 표: 자료 있는 이전 회사만 나오고 "이전 관심 회사" 배지가 붙는다 (P4-25)', async ({
    page,
  }) => {
    await page.goto('/ownership');
    await expect(page.getByRole('heading', { level: 2, name: '이전 관심 회사' })).toBeVisible();
    const former = page.getByTestId('ownership-former-table');
    await expect(former.locator(`[data-testid="ownership-row-${O.FORMER.code}"]`)).toHaveAttribute(
      'data-former',
      'true',
    );
    await expect(former.getByText('이전 관심 회사').first()).toBeVisible();
    // 자료 없는 이전 관심 회사는 표에 없다
    await expect(tid(page, `ownership-row-${O.FORMER_EMPTY.code}`)).toHaveCount(0);
    // 활성 표에는 이전 회사가 없다
    await expect(
      page
        .getByTestId('ownership-overview-table')
        .locator(`[data-testid="ownership-row-${O.FORMER.code}"]`),
    ).toHaveCount(0);
    await expect(tid(page, `ownership-group-rate-${O.FORMER.code}`)).toContainText('6.000%');
  });

  test('두 지분율을 섞지 않는다는 안내와 출처 표기가 있다', async ({ page }) => {
    await page.goto('/ownership');
    await expect(tid(page, 'ownership-basis-note')).toHaveText(
      '지분율은 출처마다 기준 시점과 산정 기준이 달라 서로 비교하거나 합산하지 않습니다.',
    );
    await expect(tid(page, 'ownership-source-note')).toContainText('출처: 금융감독원 DART');
  });

  test('관심 회사가 없으면 빈 상태 안내가 나온다', async ({ page }) => {
    await db.execute(sql`TRUNCATE TABLE workspace_member RESTART IDENTITY CASCADE`);
    await db.execute(
      sql`TRUNCATE TABLE own_source_state, own_major_holding, own_filing_meta, own_period_report, own_holder, own_holder_change, own_share_total`,
    );
    await page.goto('/ownership');
    await expect(tid(page, 'ownership-empty')).toContainText('관심 회사가 없습니다');
    await expect(page.getByTestId('ownership-overview-table')).toHaveCount(0);
  });

  test('갱신 대기 중인 회사에는 "갱신 중" 상태가 보이고 방문자도 본다', async ({ page }) => {
    await seedRefreshPending(db, O.EMPTY.code, 'queued');
    await page.goto('/ownership');
    await expect(tid(page, `ownership-status-${O.EMPTY.code}`)).toContainText('갱신 중');
    await expect(tid(page, `ownership-status-${O.FULL.code}`)).not.toContainText('갱신 중');
  });
});

test.describe('P4-12~16: 상세 /ownership/{corpCode}', () => {
  test('머리글·최대주주 현황: 합계 행·2^53 초과 값·그룹 지분율·라벨이 정확하다', async ({
    page,
  }) => {
    const res = await page.goto(detail(O.FULL.code));
    expect(res?.status()).toBe(200);
    await expect(page.getByRole('heading', { level: 1, name: O.FULL.name })).toBeVisible();
    await expect(tid(page, 'ownership-last-updated')).toContainText('마지막 갱신');
    const major = tid(page, 'ownership-major-section');
    await expect(major.getByRole('heading', { level: 2, name: '최대주주 현황' })).toBeVisible();
    // 보고된 합계 행(보통주)만 그룹 지분율로 쓴다 (우선주 합계와 섞지 않는다)
    const table = tid(page, `ownership-holders-table-${L}`);
    await expect(table).toContainText('홍길동');
    await expect(table).toContainText('11.250%');
    await expect(table).toContainText('20.250%');
    // 보유 주식 수는 정확한 정수 문자열 (2^53 + 1)
    await expect(table).toContainText('9,007,199,254,740,993');
    // 합계 행은 스크린리더용 표시가 있다
    await expect(table).toContainText('(합계 행)');
    // 라벨: 최대주주 지분율은 기말 기준 라벨
    await expect(major).toContainText(
      '최대주주 및 특수관계인 합계 지분율 (사업보고서 기말 기준, 출처: 최대주주 현황)',
    );
    // -0 이나 NaN 이 화면에 없다
    const body = await page.locator('main').innerText();
    expect(body).not.toMatch(/NaN|Infinity|-0(?:\.0+)?%/);
    // 최대주주 변동 내역
    await expect(tid(page, 'ownership-changes-table')).toContainText('변동대주주');
    await expect(tid(page, 'ownership-changes-table')).toContainText('장내매수');
    await expect(tid(page, 'ownership-changes-table')).toContainText('2,000,000');
    await expect(tid(page, 'ownership-changes-table')).toContainText('12.5%');
  });

  test('대량보유 보고: 보유자 묶음은 이름이 다르면 합치지 않고, 대체된 보고는 숨기며 건수를 알린다', async ({
    page,
  }) => {
    await page.goto(detail(O.FULL.code));
    const large = tid(page, 'ownership-large-section');
    await expect(large.getByRole('heading', { level: 2, name: '5% 대량보유 보고' })).toBeVisible();
    await expect(large).toContainText(
      '보유 비율 (주식등의 대량보유 보고 기준, 보고 시점, 특별관계자 포함)',
    );
    await expect(tid(page, 'ownership-large-recent-count')).toContainText('4');
    // 보유자별 최신 보고: '주식회사 가나'와 '(주)가나'는 같은 D4 키로 묶이고, '가나다'는 별개다
    const groups = tid(page, 'ownership-groups-table');
    await expect(groups.locator('tbody tr')).toHaveCount(4);
    await expect(groups).toContainText('가나다');
    await expect(groups).toContainText('12,345,678,901,234,567');
    await expect(groups).toContainText('5.250%');
    // 타임라인: 최신순, 대체된 보고는 없고 건수 안내
    const timeline = tid(page, 'ownership-timeline-table');
    await expect(
      timeline.locator('[data-testid^="ownership-timeline-row-"]').first(),
    ).toHaveAttribute('data-testid', /ownership-timeline-row-\d+/);
    await expect(timeline).not.toContainText('대체된보고자');
    await expect(tid(page, 'ownership-large-notes')).toContainText(
      '정정으로 대체된 보고 1건은 표시하지 않습니다',
    );
    // D001 목록 전용 행: 최근 보고는 수치 없음, 2년 이전 보고는 별도 표기, 대체된 접수번호의 목록 행은 되살아나지 않는다
    await expect(timeline).toContainText('수치 자료 없음');
    await expect(timeline).toContainText('2년 이전 보고 (수치 미제공)');
    await expect(timeline).not.toContainText('되살아나면안됨');
    // 변동 폭과 부호
    await expect(timeline).toContainText('-10,000');
    await expect(timeline).toContainText('-0.50%p');
  });

  test('출처 링크: 저장된 공시는 앱 안(/filings), 그 밖은 DART 새 창(rel noopener)', async ({
    page,
  }) => {
    await page.goto(detail(O.FULL.code));
    const stored = tid(page, `ownership-timeline-row-${SEED.stockFiling}`).getByRole('link', {
      name: /공시 보기/,
    });
    await expect(stored).toHaveAttribute('href', `/filings/${SEED.stockFiling}`);
    const other = tid(
      page,
      `ownership-timeline-row-${majorNo(kstDay(SEED.m2.offset), SEED.m2.serial)}`,
    ).getByRole('link', {
      name: /공시 보기/,
    });
    await expect(other).toHaveAttribute(
      'href',
      `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${majorNo(kstDay(SEED.m2.offset), SEED.m2.serial)}`,
    );
    await expect(other).toHaveAttribute('target', '_blank');
    await expect(other).toHaveAttribute('rel', /noopener/);
    await expect(other).toHaveAttribute('rel', /noreferrer/);
    await expect(tid(page, 'ownership-source-note')).toContainText('출처: 금융감독원 DART');
  });

  test('주식 수 이력: 사업연도별 표와 실패한 연도 안내 (오류 분류는 방문자에게 없다)', async ({
    page,
  }) => {
    await page.goto(detail(O.FULL.code));
    const shares = tid(page, 'ownership-shares-table');
    await expect(shares).toContainText('100,000,000');
    await expect(shares).toContainText('9,007,199,254,740,993');
    await expect(shares).toContainText('보통주');
    await expect(shares).toContainText('합계');
    const html = await page.content();
    for (const needle of OWN_ADMIN_ONLY_STRINGS) expect(html).not.toContain(needle);
  });

  test('자료 없는 관심 회사(상태 no_data/미적재)와 실패뿐인 회사의 안내', async ({ page }) => {
    await page.goto(detail(O.EMPTY.code));
    await expect(tid(page, 'ownership-no-data')).toContainText(
      '지분 데이터를 아직 불러오지 않았습니다.',
    );
    await expect(tid(page, 'ownership-refresh')).toHaveCount(0);
    await page.goto(detail(O.NODATA.code));
    await expect(page.getByRole('heading', { level: 1, name: O.NODATA.name })).toBeVisible();
    await expect(tid(page, 'ownership-major-section')).toContainText(
      'DART에 최대주주 현황 자료가 없습니다.',
    );
  });
});

test.describe('P4-13/S10: 잘못된 코드·없는 회사 — 상태 200 인라인 안내', () => {
  const cases: Array<[string, string, string]> = [
    ['/ownership/abc', 'invalid', '회사 코드는 8자리 숫자여야 합니다.'],
    ['/ownership/1234567', 'invalid', '회사 코드는 8자리 숫자여야 합니다.'],
    ['/ownership/123456789', 'invalid', '회사 코드는 8자리 숫자여야 합니다.'],
    ['/ownership/99999999', 'unknown', '회사를 찾을 수 없습니다.'],
  ];
  for (const [path, kind, text] of cases) {
    test(`${path} → 200 + ${kind}`, async ({ page }) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      const res = await page.goto(path);
      expect(res?.status()).toBe(200);
      const notice = tid(page, 'ownership-detail-notice');
      await expect(notice).toHaveAttribute('data-kind', kind);
      await expect(notice).toContainText(text);
      await expect(tid(page, 'ownership-back-link')).toHaveAttribute('href', '/ownership');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      expect(errors).toEqual([]);
    });
  }

  test('관심 회사가 아니고 지분 데이터가 없는 회사는 안내(not_watched_no_data), 갱신 버튼은 관리자여도 없다', async ({
    page,
  }) => {
    await loginAsAdminApi(page);
    const res = await page.goto(detail(O.OUTSIDER.code));
    expect(res?.status()).toBe(200);
    const notice = tid(page, 'ownership-detail-notice');
    await expect(notice).toHaveAttribute('data-kind', 'not_watched_no_data');
    await expect(notice).toContainText('관심 회사가 아니어서 지분 데이터가 없습니다');
    await expect(tid(page, 'ownership-refresh')).toHaveCount(0);
  });
});

test.describe('P4-25: 이전 관심 회사 상세', () => {
  test('이전 관심 회사는 보관된 자료와 안내가 보이고, 관리자도 갱신 버튼이 없다', async ({
    page,
  }) => {
    await page.goto(detail(O.FORMER.code));
    await expect(page.getByRole('heading', { level: 1, name: O.FORMER.name })).toBeVisible();
    await expect(page.getByText('이전 관심 회사').first()).toBeVisible();
    await expect(tid(page, 'ownership-former-note')).toHaveText(
      '이전 관심 회사라 더 이상 자동으로 갱신하지 않습니다.',
    );
    await expect(tid(page, 'ownership-large-section')).toContainText('이전회사보고자');
    await loginAsAdminApi(page);
    await page.goto(detail(O.FORMER.code));
    await expect(tid(page, 'ownership-former-note')).toBeVisible();
    await expect(tid(page, 'ownership-refresh')).toHaveCount(0);
  });
});

test.describe('P4-9 / ADR-047: 방문자 화면에는 관리자 컨트롤·경로·오류 분류가 없다', () => {
  const urls = () => [
    '/ownership',
    detail(O.FULL.code),
    detail(O.EMPTY.code),
    detail(O.FAILED.code),
    detail(O.FORMER.code),
    '/ownership/abc',
    '/ownership/99999999',
  ];

  test('방문자 HTML 과 RSC 응답에 관리자 전용 문자열이 없다 (실패 항목이 있는 회사 포함)', async ({
    page,
  }) => {
    await becomeVisitor(page);
    for (const url of urls()) {
      const html = await (await page.context().request.get(url)).text();
      expect(html, `${url} HTML`).toContain('__next_f');
      for (const needle of OWN_VISITOR_FORBIDDEN) {
        expect(html, `방문자 HTML ${url}: ${needle}`).not.toContain(needle);
      }
      const rsc = await page.context().request.get(url, { headers: { RSC: '1' } });
      const rscText = await rsc.text();
      expect(rscText.length, `${url} RSC`).toBeGreaterThan(0);
      for (const needle of OWN_VISITOR_FORBIDDEN) {
        expect(rscText, `방문자 RSC ${url}: ${needle}`).not.toContain(needle);
      }
    }
  });

  test('관리자 양성 대조군: 활성 관심 회사 상세에는 버튼과 경로가 있다 (위 검사가 헛돌지 않는다)', async ({
    page,
  }) => {
    await loginAsAdminApi(page);
    const html = await (await page.context().request.get(detail(O.EMPTY.code))).text();
    // 경로 문자열은 클라이언트 청크에 있어 HTML 에는 없다. 버튼 요소와 클라이언트 참조(OwnershipRefreshButton)로 확인한다
    expect(html).toContain('ownership-refresh');
    expect(html).toContain('지금 갱신');
    const rsc = await page.context().request.get(detail(O.EMPTY.code), { headers: { RSC: '1' } });
    expect(await rsc.text()).toContain('OwnershipRefreshButton');
    // 관리자에게도 실패 오류 분류는 목록·상세에 그려지지 않는다 (/status 에서만 본다)
    const adminHtml = await (await page.context().request.get(detail(O.FULL.code))).text();
    for (const needle of OWN_ADMIN_ONLY_STRINGS) {
      expect(adminHtml, `관리자 상세: ${needle}`).not.toContain(needle);
    }
  });
});

test.describe('S9/P4-18: 관리자 "지금 갱신"', () => {
  test('버튼 → 202 완료 대화상자 → "갱신 중" 비활성 → 중복은 409 → 작업이 끝나면 자동으로 풀린다', async ({
    page,
  }) => {
    await loginAsAdminApi(page);
    await page.goto(detail(O.EMPTY.code));
    const button = tid(page, 'ownership-refresh');
    await expect(button).toHaveText(/지금 갱신/);
    await expect(button).toBeEnabled();
    expect(await refreshJobs(db)).toEqual([]);
    await waitForHydrated(button);
    await button.click();
    await expectResultDialog(page, '완료', SUCCESS, {
      title: '지분 데이터 갱신',
      focus: page.locator('#ownership-corp-heading'),
    });
    expect(await refreshJobs(db)).toEqual([
      { status: 'queued', dedupe_key: refreshDedupeOf(O.EMPTY.code) },
    ]);
    await expect(button).toBeDisabled();
    await expect(button).toHaveText(/갱신 중/);
    await expect(tid(page, 'ownership-pending')).toHaveText('지분 데이터를 갱신하는 중입니다.');
    // 같은 회사 두 번째 요청: 409 already_running, 작업은 늘지 않는다
    const second = await page.context().request.fetch(REFRESH_API, {
      method: 'POST',
      headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' },
      data: JSON.stringify({ corpCode: O.EMPTY.code }),
    });
    expect(second.status()).toBe(409);
    expect((await second.json()).error.code).toBe('already_running');
    expect(await refreshJobs(db)).toHaveLength(1);
    // 워커가 끝낸 것처럼: 작업을 완료로 바꾼다 → 폴러가 화면을 갱신해 버튼이 다시 켜진다
    await finishRefreshJob(db, O.EMPTY.code);
    await expect(button).toBeEnabled({ timeout: 20_000 });
    await expect(button).toHaveText(/지금 갱신/);
    await expect(tid(page, 'ownership-pending')).toHaveCount(0);
  });

  test('이미 대기 중이면 처음부터 "갱신 중"이고 비활성이다. 방문자에게는 상태만 보인다', async ({
    page,
  }) => {
    await seedRefreshPending(db, O.EMPTY.code, 'running');
    await loginAsAdminApi(page);
    await page.goto(detail(O.EMPTY.code));
    await expect(tid(page, 'ownership-refresh')).toBeDisabled();
    await expect(tid(page, 'ownership-refresh')).toHaveText(/갱신 중/);
    await becomeVisitor(page);
    await page.goto(detail(O.EMPTY.code));
    await expect(tid(page, 'ownership-pending')).toBeVisible();
    await expect(tid(page, 'ownership-refresh')).toHaveCount(0);
  });

  test('키보드만으로 실행한다 (포커스 → Enter → 확인 → 포커스는 회사 제목)', async ({ page }) => {
    await loginAsAdminApi(page);
    await page.goto(detail(O.EMPTY.code));
    const button = tid(page, 'ownership-refresh');
    await waitForHydrated(button);
    await button.focus();
    await expect(button).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: /^완료/ })).toContainText(SUCCESS);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('#ownership-corp-heading')).toBeFocused();
    expect(await refreshJobs(db, O.EMPTY.code)).toHaveLength(1);
  });

  test('API: 세션 없음 401, CSRF 헤더 없음 403, 관심 회사 아님 404, 잘못된 본문 400 — 작업이 생기지 않는다', async ({
    page,
  }) => {
    const post = (data: unknown, headers: Record<string, string> = {}) =>
      page.context().request.fetch(REFRESH_API, {
        method: 'POST',
        headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'application/json', ...headers },
        data: typeof data === 'string' ? data : JSON.stringify(data),
      });
    await becomeVisitor(page);
    expect((await post({ corpCode: O.EMPTY.code })).status()).toBe(401);
    await loginAsAdminApi(page);
    expect((await post({ corpCode: O.EMPTY.code }, { 'X-Requested-With': '' })).status()).toBe(403);
    expect((await post({ corpCode: O.OUTSIDER.code })).status()).toBe(404);
    expect((await post({ corpCode: O.FORMER.code })).status()).toBe(404);
    expect((await post({ corpCode: 'abc' })).status()).toBe(400);
    expect((await post('{broken')).status()).toBe(400);
    expect(await refreshJobs(db)).toEqual([]);
  });
});

test.describe('P4-10: 화면을 열어도 아무것도 바뀌지 않는다', () => {
  test('방문자·관리자가 모든 지분 화면을 열어도 작업·원장·감사·지분 표의 행 수가 그대로다', async ({
    page,
  }) => {
    const before = await ownershipSideEffectCounts(db);
    for (const audience of ['visitor', 'admin'] as const) {
      await becomeVisitor(page);
      if (audience === 'admin') await loginAsAdminApi(page);
      for (const path of [
        '/ownership',
        detail(O.FULL.code),
        detail(O.EMPTY.code),
        detail(O.FAILED.code),
        detail(O.FORMER.code),
        detail(O.OUTSIDER.code),
        '/ownership/abc',
        '/ownership/99999999',
      ]) {
        const res = await page.goto(path);
        expect(res?.status(), path).toBe(200);
        await page.waitForLoadState('networkidle');
      }
    }
    const after = await ownershipSideEffectCounts(db);
    // 로그인은 관리자 감사 기록을 남길 수 있으므로 그 표만 따로 본다
    const { admin_audit_log: auditAfter, ...restAfter } = after;
    const { admin_audit_log: auditBefore, ...restBefore } = before;
    expect(restAfter).toEqual(restBefore);
    expect(restAfter.jobs).toBe(0);
    expect(restAfter.api_call_ledger).toBe(0);
    expect(restAfter.llm_call).toBe(0);
    expect(auditAfter ?? 0).toBeGreaterThanOrEqual(auditBefore ?? 0);
  });
});

test.describe('메뉴', () => {
  for (const audience of ['visitor', 'admin'] as const) {
    test(`${audience}: 메뉴 "지분 현황" 이 /ownership 과 /ownership/{code} 에서 현재 위치로 표시된다`, async ({
      page,
    }) => {
      if (audience === 'admin') await loginAsAdminApi(page);
      const nav = page.getByRole('navigation', { name: '주 메뉴' });
      const link = nav.getByRole('link', { name: '지분 현황' });
      await page.goto('/feed');
      await expect(link).toBeVisible();
      await expect(link).not.toHaveAttribute('aria-current', 'page');
      for (const path of ['/ownership', detail(O.FULL.code), '/ownership/abc']) {
        await page.goto(path);
        await expect(link).toHaveAttribute('aria-current', 'page');
        await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
      }
      await link.click();
      await expect(page).toHaveURL(/\/ownership$/);
    });
  }
});

test.describe('P4-23: 접근성·키보드·반응형·XSS', () => {
  test('표는 이름 있는 포커스 가능한 스크롤 영역 안에 있고 머리글 scope 가 모두 지정된다', async ({
    page,
  }) => {
    await page.goto('/ownership');
    const region = page.getByRole('region', {
      name: '관심 회사 지분 현황 표 (가로 스크롤)',
      exact: true,
    });
    await expect(region).toHaveAttribute('tabindex', '0');
    await region.focus();
    await expect(region).toBeFocused();
    await page.goto(detail(O.FULL.code));
    expect(await page.locator('table th:not([scope])').count()).toBe(0);
    // 모든 표는 이름 있고 포커스 가능한 스크롤 영역(role=region, tabindex=0, aria-label)의 안에 있다
    const unwrapped = await page.locator('main table').evaluateAll(
      (tables) =>
        tables.filter((t) => {
          const r = t.closest('[role="region"][tabindex="0"]');
          return r === null || !(r.getAttribute('aria-label') ?? '').trim();
        }).length,
    );
    expect(unwrapped).toBe(0);
    expect(await page.locator('main table').count()).toBeGreaterThan(3);
    await expectNoSeriousAxe(page, '[지분 상세]');
    await expectNoHorizontalScroll(page, '[지분 상세]');
  });

  test('"—" 칸은 스크린리더용 사유가 있고 화면에서는 대시로 보인다', async ({ page }) => {
    await page.goto(detail(O.FULL.code));
    const dashes = page.locator('[aria-hidden="true"]', { hasText: /^—$/ });
    expect(await dashes.count()).toBeGreaterThan(0);
    for (const d of await dashes.all()) {
      const sr = d.locator('xpath=following-sibling::*[contains(@class,"sr-only")]');
      await expect(sr.first()).not.toHaveText('');
    }
  });

  test("그룹 지분율을 고를 수 없으면 '—' 옆에 사유가 화면에 보이고 스크린리더용 사유도 그대로다", async ({
    page,
  }) => {
    await page.goto(detail(O.FULL.code));
    // 합계 행이 없는 연도(L-1)의 요약 행: 기초·기말 합계 지분율 칸마다 보이는 사유 + sr-only 사유
    const row = tid(page, `ownership-major-summary-row-${L - 1}`);
    const visibleReasons = row.locator('[aria-hidden="true"]', { hasText: /^합계 행 없음$/ });
    await expect(visibleReasons).toHaveCount(2);
    for (const r of await visibleReasons.all()) await expect(r).toBeVisible();
    // 스크린리더용 사유는 그대로 있다 (주식 종류 칸 포함 3곳). 같은 칸에서 중복 낭독되지 않도록 보이는 쪽은 aria-hidden 이다
    await expect(row.locator('.sr-only', { hasText: /^합계 행 없음$/ })).toHaveCount(3);
    // 값이 있는 연도에는 보이는 사유가 없다
    const latest = tid(page, `ownership-major-summary-row-${L}`);
    await expect(latest.locator('[aria-hidden="true"]', { hasText: /^합계 행/ })).toHaveCount(0);
  });

  test('375px: 이름 칸은 한 글자씩 줄바꿈되지 않고 페이지에는 가로 스크롤이 없다', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    const remPx = 16;
    // 목록: 회사 이름 칸
    await page.goto('/ownership');
    await expectNoHorizontalScroll(page, '[/ownership / 375px 이름 칸]');
    const nameCell = tid(page, `ownership-row-${O.FULL.code}`).locator('th[scope="row"]');
    const nameBox = await nameCell.boundingBox();
    expect(nameBox?.width ?? 0).toBeGreaterThanOrEqual(5 * remPx);
    // 한 글자씩 줄바꿈되면 이름 링크의 높이가 글자 수만큼 커진다 (한 줄 높이의 3배 미만)
    const link = tid(page, `ownership-link-${O.FULL.code}`);
    const linkBox = await link.boundingBox();
    const lineHeight = await link.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight));
    expect(linkBox?.height ?? 0).toBeLessThan(lineHeight * 3);
    // 상세: 보유자 이름 칸·최대주주 요약 사업연도 칸·대량보유 보고자 칸
    await page.goto(detail(O.FULL.code));
    await expectNoHorizontalScroll(page, '[상세 / 375px 이름 칸]');
    const cells = page.locator(
      '[data-testid^="ownership-holder-row-"] th[scope="row"], [data-testid^="ownership-group-row-"] th[scope="row"]',
    );
    expect(await cells.count()).toBeGreaterThan(0);
    for (const c of await cells.all()) {
      const box = await c.boundingBox();
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(5 * remPx);
    }
    // 관계·주식 종류 같은 라벨 칸(min-w-[5rem]) 도 5rem 이상이다
    const labelWidths = await page
      .locator('main table td')
      .evaluateAll((tds) =>
        tds
          .filter((td) => td.className.includes('min-w-[5rem]'))
          .map((td) => td.getBoundingClientRect().width),
      );
    expect(labelWidths.length).toBeGreaterThan(0);
    for (const w of labelWidths) expect(w).toBeGreaterThanOrEqual(5 * remPx - 1);
  });

  test('보고자 이름·사유에 든 스크립트·태그는 글자로만 보이고 실행되지 않는다', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await loginAsAdminApi(page);
    await page.goto(detail(O.FULL.code));
    await page.waitForLoadState('networkidle');
    expect(
      await page.evaluate(() => (window as unknown as { __xss?: number }).__xss),
    ).toBeUndefined();
    expect(await page.locator('main img[src="x"], main svg[onload], main [onerror]').count()).toBe(
      0,
    );
    await expect(page.locator('main')).toContainText('<script>window.__xss=1</script>');
    expect(errors).toEqual([]);
    expect(XSS.length).toBeGreaterThan(10);
  });

  test('375px: 가로 스크롤이 표 영역 안에만 있고 페이지에는 없다', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    for (const path of [
      '/ownership',
      detail(O.FULL.code),
      detail(O.EMPTY.code),
      '/ownership/abc',
    ]) {
      await page.goto(path);
      await expectNoHorizontalScroll(page, `[${path} / 375px]`);
    }
  });
});

// ─── P4-M3 추세 차트 (P4-17) ─────────────────────────────────────────────────

/** 화면에 보이는 지분율 칸 텍스트에서 공백을 정리한다 */
const clean = (t: string | null) => (t ?? '').replace(/\s+/g, ' ').trim();
/** 콘솔 오류(CSP 위반 포함)를 모은다 */
function collectConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));
  return errors;
}
const FORBIDDEN_TOKENS = /NaN|Infinity|undefined|\[object Object\]/;

test.describe('P4-17: 최대주주 그룹 지분율 추세 차트', () => {
  test('두 점 + 빈 칸 연도: 서버 렌더 SVG(role=img, title·desc), 계열 하나, 점은 사업연도 순, 합계 표가 바로 위에 있다', async ({
    page,
  }) => {
    const errors = collectConsoleErrors(page);
    await page.goto(detail(O.CHART.code));
    const chart = tid(page, 'ownership-chart');
    await expect(chart).toHaveAttribute('data-state', 'ok');
    const svg = tid(page, 'ownership-chart-svg');
    await expect(svg).toHaveAttribute('role', 'img');
    await expect(svg).toHaveAttribute(
      'aria-labelledby',
      'ownership-chart-title ownership-chart-desc',
    );
    expect(await svg.locator('title').textContent()).toBe('최대주주 그룹 지분율 추세 (%)');
    // desc 는 보고가 있는 모든 사업연도의 값 또는 빈 칸 사유를 오래된 순으로 나열한다
    expect(await svg.locator('desc').textContent()).toBe(
      `${L - 2} ${CHART_RATES.oldest}%, ${L - 1} 데이터 없음 (합계 행이 여러 개), ${L} ${CHART_RATES.latest}%.`,
    );
    await expect(tid(page, 'ownership-chart-series')).toHaveCount(1);
    const points = tid(page, 'ownership-chart-point');
    await expect(points).toHaveCount(2);
    await expect(points.nth(0)).toHaveAttribute('data-year', String(L - 2));
    await expect(points.nth(1)).toHaveAttribute('data-year', String(L));
    // 사업연도에 비례한 x: 빈 칸 연도 폭만큼 떨어져 있고 두 점 사이를 잇는 선은 없다 (빈 칸에서 끊긴다)
    const cx = await points.evaluateAll((els) => els.map((e) => Number(e.getAttribute('cx'))));
    expect(cx[1]! - cx[0]!).toBeGreaterThan(100);
    await expect(tid(page, 'ownership-chart-series').locator('path')).toHaveCount(0);
    // 캡션과 0 기준선
    await expect(tid(page, 'ownership-chart-caption')).toHaveText(
      '사업보고서 기말 기준, 출처: 최대주주 현황. 정확한 값은 위 사업연도별 합계 표에 있습니다. 수집하지 않은 사업연도는 점이 없습니다.',
    );
    await expect(tid(page, 'ownership-chart-zero-line')).toHaveCount(1);
    // 합계 표가 정확한 대안이고 차트 바로 위에 있다. 표의 기말 칸 = desc 의 값
    const table = tid(page, 'ownership-major-summary-table');
    const tb = (await table.boundingBox())!;
    const cb = (await chart.boundingBox())!;
    expect(tb.y + tb.height).toBeLessThanOrEqual(cb.y + 1);
    for (const [year, rate] of [
      [L - 2, CHART_RATES.oldest],
      [L, CHART_RATES.latest],
    ] as const) {
      const cell = tid(page, `ownership-major-summary-row-${year}`).locator('td').nth(2);
      expect(clean(await cell.textContent())).toContain(`${rate}%`);
    }
    // 빈 칸 연도는 표에서도 사유가 같다
    await expect(tid(page, `ownership-major-summary-row-${L - 1}`)).toContainText(
      '합계 행이 여러 개',
    );
    expect(errors).toEqual([]);
  });

  test('차트 HTML 에 NaN·Infinity·-0 이 없고 인라인 style 속성이 없다 (CSP), 좌표는 모두 비음수 소수 한 자리다', async ({
    page,
  }) => {
    const errors = collectConsoleErrors(page);
    for (const o of [O.CHART, O.SINGLE, O.FULL]) {
      await page.goto(detail(o.code));
      const outer = await tid(page, 'ownership-chart').evaluate((e) => e.outerHTML);
      expect(outer, o.name).not.toMatch(FORBIDDEN_TOKENS);
      expect(outer, o.name).not.toMatch(/(?<![\w.])-0(?![\d]*[1-9])/);
      expect(outer, o.name).not.toMatch(/\sstyle=/);
      expect(await page.locator('main svg [style]').count()).toBe(0);
      for (const m of outer.matchAll(/\b(?:cx|cy|x1|x2|y1|y2)="([^"]*)"/g)) {
        expect(m[1], `${o.name} ${m[0]}`).toMatch(/^\d+\.\d$/);
      }
    }
    expect(errors).toEqual([]);
  });

  test('한 해뿐이고 값이 0 이면 점 하나가 가운데에 놓이고 0% 라벨이 보인다 (-0.00 은 0 으로 보인다)', async ({
    page,
  }) => {
    await page.goto(detail(O.SINGLE.code));
    await expect(tid(page, 'ownership-chart')).toHaveAttribute('data-state', 'ok');
    const points = tid(page, 'ownership-chart-point');
    await expect(points).toHaveCount(1);
    await expect(points.first()).toHaveAttribute('cx', '200.0');
    expect(await tid(page, 'ownership-chart-svg').locator('desc').textContent()).toBe(
      `${L} 0.00%.`,
    );
    const body = await page.locator('main').innerText();
    expect(body).not.toMatch(/-0(?:\.0+)?%/);
  });

  test('합계 행이 없으면 그릴 점이 없다는 안내만 보이고 SVG 가 없다 (사유는 표에 있다)', async ({
    page,
  }) => {
    await page.goto(detail(O.NOPOINTS.code));
    await expect(tid(page, 'ownership-chart')).toHaveAttribute('data-state', 'no_points');
    await expect(tid(page, 'ownership-chart-empty')).toContainText(
      '그릴 수 있는 합계 지분율이 없습니다. 사유는 위 표를 참고하세요.',
    );
    await expect(tid(page, 'ownership-chart-svg')).toHaveCount(0);
    await expect(tid(page, `ownership-major-summary-row-${L}`)).toContainText('합계 행 없음');
  });

  test('전 구획 회사: 보통주 합계만 그리고(우선주 합계와 섞지 않음) 합계 행 없는 연도는 빈 칸이다', async ({
    page,
  }) => {
    await page.goto(detail(O.FULL.code));
    const svg = tid(page, 'ownership-chart-svg');
    expect(await svg.locator('desc').textContent()).toBe(
      `${L - 1} 데이터 없음 (합계 행 없음), ${L} 20.250%.`,
    );
    await expect(tid(page, 'ownership-chart-point')).toHaveCount(1);
  });

  test('자료 없는 회사에는 차트 영역이 없다', async ({ page }) => {
    await page.goto(detail(O.EMPTY.code));
    await expect(tid(page, 'ownership-chart')).toHaveCount(0);
  });

  test('접근성·반응형: axe 심각·치명 0건, 페이지 가로 스크롤 없음, 차트가 뷰포트를 넘지 않는다', async ({
    page,
  }) => {
    await page.goto(detail(O.CHART.code));
    await expectNoSeriousAxe(page, '[지분 차트]');
    await expectNoHorizontalScroll(page, '[지분 차트]');
    const box = (await tid(page, 'ownership-chart-svg').boundingBox())!;
    const vw = page.viewportSize()!.width;
    expect(box.x + box.width).toBeLessThanOrEqual(vw + 1);
    expect(box.width).toBeGreaterThan(100);
  });
});

// ─── #120 차트 크기·라벨 (L3, L4) ───────────────────────────────────────────

/** SVG 안 텍스트의 실제 화면 크기(px) = 계산된 글자 크기(viewBox 단위) × (SVG 렌더 너비 / viewBox 너비 400) */
async function chartMetrics(page: Page) {
  return tid(page, 'ownership-chart-svg').evaluate((svg) => {
    const box = svg.getBoundingClientRect();
    const scale = box.width / 400;
    const texts = [...svg.querySelectorAll('text')].map((t) => {
      const r = t.getBoundingClientRect();
      return {
        text: (t.textContent ?? '').trim(),
        isYLabel: !t.hasAttribute('text-anchor'),
        px: parseFloat(getComputedStyle(t).fontSize) * scale,
        left: r.left,
        right: r.right,
        top: r.top,
        bottom: r.bottom,
      };
    });
    return { width: box.width, left: box.left, right: box.right, texts };
  });
}

test.describe('#120: 지분 추세 차트 크기·라벨', () => {
  test('현재 뷰포트: 라벨 ≥ 11px, 1280 에서 SVG ≥ 640px·라벨 ≤ 16px, 가로 스크롤 없음, 라벨이 서로 겹치지 않는다', async ({
    page,
  }, testInfo) => {
    await page.goto(detail(O.CHART.code));
    await expect(tid(page, 'ownership-chart')).toHaveAttribute('data-state', 'ok');
    const vw = page.viewportSize()!.width;
    const m = await chartMetrics(page);
    expect(m.texts.length).toBeGreaterThanOrEqual(3); // y 라벨 + 연도 라벨
    for (const t of m.texts) expect(t.px, `${t.text} @${vw}`).toBeGreaterThanOrEqual(11);
    if (testInfo.project.name === 'desktop') {
      expect(vw).toBe(1280);
      expect(m.width).toBeGreaterThanOrEqual(640);
      for (const t of m.texts) expect(t.px, `${t.text} @${vw}`).toBeLessThanOrEqual(16);
    } else {
      expect(vw).toBe(375);
    }
    // 뷰포트 안에 있고 가로 스크롤이 없다
    expect(m.left).toBeGreaterThanOrEqual(0);
    expect(m.right).toBeLessThanOrEqual(vw + 1);
    await expectNoHorizontalScroll(page, '[지분 차트 크기]');
    // 글자 상자끼리 겹치지 않는다 (y 라벨끼리, y 라벨과 연도 라벨)
    for (let i = 0; i < m.texts.length; i++) {
      for (let j = i + 1; j < m.texts.length; j++) {
        const a = m.texts[i]!;
        const b = m.texts[j]!;
        const overlapX = a.left < b.right && b.left < a.right;
        const overlapY = a.top < b.bottom && b.top < a.bottom;
        expect(overlapX && overlapY, `${a.text} 와 ${b.text} 가 겹침 @${vw}`).toBe(false);
      }
    }
  });

  test('여러 뷰포트 너비(375~1280): 라벨 ≥ 11px, 차트가 뷰포트를 넘지 않고, 1024 이상에서는 SVG 가 672px 로 최대, 라벨이 겹치지 않는다', async ({
    page,
  }) => {
    const heightPx = 800;
    for (const width of [375, 414, 480, 540, 639, 640, 768, 1024, 1280]) {
      await page.setViewportSize({ width, height: heightPx });
      await page.goto(detail(O.CHART.code));
      await expect(tid(page, 'ownership-chart')).toHaveAttribute('data-state', 'ok');
      const m = await chartMetrics(page);
      for (const t of m.texts) expect(t.px, `${t.text} @${width}`).toBeGreaterThanOrEqual(11);
      expect(m.right, `@${width}`).toBeLessThanOrEqual(width + 1);
      expect(m.width, `@${width}`).toBeLessThanOrEqual(672 + 1);
      if (width >= 1024) expect(m.width, `@${width}`).toBeGreaterThanOrEqual(640);
      await expectNoHorizontalScroll(page, `[지분 차트 ${width}]`);
      for (let i = 0; i < m.texts.length; i++) {
        for (let j = i + 1; j < m.texts.length; j++) {
          const a = m.texts[i]!;
          const b = m.texts[j]!;
          const hit = a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
          expect(hit, `${a.text} 와 ${b.text} 가 겹침 @${width}`).toBe(false);
        }
      }
    }
  });
});

// ─── P4-M3 CSV 내려받기 (P4-27, S13) ────────────────────────────────────────

/** 화면의 주식 수 문자열('1,100,000')을 CSV 의 정확 정수('1100000')로 */
const unformat = (t: string) => t.replace(/,/g, '').replace(/%$/, '');

async function downloadCsv(page: Page, code: string) {
  await page.goto(detail(code));
  const link = tid(page, 'ownership-csv-link');
  const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
  const path = await download.path();
  const bytes = new Uint8Array(await readFile(path));
  return { download, bytes };
}

function decode(bytes: Uint8Array): { text: string; rows: string[][] } {
  expect([bytes[0], bytes[1], bytes[2]]).toEqual([0xef, 0xbb, 0xbf]);
  const text = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true }).decode(bytes);
  return { text, rows: parseCsv(text.slice(1)) };
}

const CSV_COLS = [
  '구획',
  '사업연도',
  '결산 기준일',
  '보고·변동일',
  '이름·구분',
  '관계',
  '주식 종류',
  '보고 구분',
  '항목',
  '값',
  '단위',
  '비고',
  '출처',
];
const ci = (name: string) => CSV_COLS.indexOf(name);

test.describe('P4-27: CSV 내려받기', () => {
  test('링크는 내보내기 라우트가 200 을 돌려줄 때만 보인다 (죽은 링크 없음, 모든 회사 상태)', async ({
    page,
  }) => {
    const states = [
      O.FULL,
      O.CHART,
      O.SINGLE,
      O.NOPOINTS,
      O.FORMER,
      O.NODATA,
      O.EMPTY,
      O.FAILED,
      O.FORMER_EMPTY,
      O.OUTSIDER,
    ];
    const seen: Record<string, [number, number]> = {};
    for (const o of states) {
      await page.goto(detail(o.code));
      const link = tid(page, 'ownership-csv-link');
      const shown = await link.count();
      const res = await page.context().request.get(`/api/ownership/export?corpCode=${o.code}`);
      seen[o.name] = [shown, res.status()];
      expect(shown, `${o.name} 링크 수`).toBeLessThanOrEqual(1);
      expect(res.status() === 200, `${o.name}: 링크 ${shown}, 응답 ${res.status()}`).toBe(
        shown === 1,
      );
      if (shown === 1) {
        await expect(link).toHaveAttribute('href', `/api/ownership/export?corpCode=${o.code}`);
        await expect(link).toHaveAttribute('download', '');
        await expect(link).toContainText('CSV 내려받기');
        // 접근 이름에 회사가 있다
        expect(clean(await link.textContent())).toContain(o.name);
      }
    }
    // 대조: 링크가 있는 회사도, 없는 회사도 있다
    const shownCount = Object.values(seen).filter(([n]) => n === 1).length;
    expect(shownCount).toBeGreaterThanOrEqual(5);
    expect(shownCount).toBeLessThan(states.length);
  });

  test('다운로드: 파일 이름·UTF-8 BOM·CRLF·13열 머리글, 값은 화면의 정확한 값과 같다 (2^53 초과 포함)', async ({
    page,
  }) => {
    const { download, bytes } = await downloadCsv(page, O.FULL.code);
    expect(download.suggestedFilename()).toBe(
      `ownership-${O.FULL.code}-${kstDay(0).replaceAll('-', '')}.csv`,
    );
    expect([bytes.at(-2), bytes.at(-1)]).toEqual([0x0d, 0x0a]);
    const { text, rows } = decode(bytes);
    // 모든 줄바꿈은 CRLF 이다 (CR 없는 LF 가 없다)
    expect(text).not.toMatch(/(?<!\r)\n/);
    expect(rows[0]).toEqual(CSV_COLS);
    for (const r of rows) expect(r).toHaveLength(13);

    // 화면 표의 홍길동·합계 행과 CSV 값을 대조한다
    const table = tid(page, `ownership-holders-table-${L}`);
    const screenRow = async (name: string) => {
      const tr = table.locator('tbody tr', { hasText: name }).first();
      return (await tr.locator('td').allTextContents()).map(clean);
    };
    const hong = await screenRow('홍길동');
    const csvHong = (item: string) =>
      rows.find(
        (r) =>
          r[ci('구획')] === '최대주주 현황' &&
          r[ci('사업연도')] === String(L) &&
          r[ci('이름·구분')] === '홍길동' &&
          r[ci('항목')] === item,
      )![ci('값')]!;
    const screenText = hong.join(' | ');
    for (const [item, exact] of [
      ['기초 주식 수', '1000000'],
      ['기말 주식 수', '1100000'],
    ] as const) {
      expect(csvHong(item)).toBe(exact);
      expect(screenText).toContain(exact.replace(/\B(?=(\d{3})+(?!\d))/g, ','));
    }
    expect(csvHong('기초 지분율')).toBe('10.500');
    expect(csvHong('기말 지분율')).toBe('11.250');
    expect(screenText).toContain('10.500%');
    expect(screenText).toContain('11.250%');
    expect(unformat('11.250%')).toBe(csvHong('기말 지분율'));
    // 2^53 + 1 은 반올림되지 않는다
    expect(text).toContain(`,${SEED.bigHolder},주,`);
    expect(text).toContain(`,${SEED.bigShares},주,`);
    expect(text).not.toContain('9007199254740992');
    // 네 구획이 화면 순서대로 있다
    const order: string[] = [];
    for (const r of rows.slice(1)) if (order.at(-1) !== r[0]) order.push(r[0]!);
    expect(order).toEqual(['최대주주 현황', '최대주주 변동', '5% 대량보유', '주식 수']);
    // 출처는 절대 DART 뷰어 URL, 저장된 공시여도 /filings 가 아니다
    for (const r of rows.slice(1)) {
      expect(r[ci('출처')]).toMatch(
        /^https:\/\/dart\.fss\.or\.kr\/dsaf001\/main\.do\?rcpNo=\d{14}$/,
      );
    }
    // 정정으로 대체된 보고는 내보내지 않는다
    expect(text).not.toContain('대체된보고자');
    expect(text).not.toContain('되살아나면안됨');
  });

  test('NULL 은 값·단위가 빈칸이다 (L-1 기말 값 없음은 0 이 아니다)', async ({ page }) => {
    const { rows } = decode((await downloadCsv(page, O.FULL.code)).bytes);
    const nulls = rows.filter(
      (r) =>
        r[ci('구획')] === '최대주주 현황' &&
        r[ci('사업연도')] === String(L - 1) &&
        r[ci('항목')] === '기말 주식 수',
    );
    expect(nulls).toHaveLength(1);
    expect(nulls[0]![ci('값')]).toBe('');
    expect(nulls[0]![ci('단위')]).toBe('');
  });

  test('수식으로 읽힐 이름·관계·비고는 따옴표 접두로 중화되고 RFC 4180 으로 왕복한다 (ADR-108)', async ({
    page,
  }) => {
    const { text, rows } = decode((await downloadCsv(page, O.CHART.code)).bytes);
    const hostile = rows.filter(
      (r) => r[ci('구획')] === '최대주주 현황' && r[ci('이름·구분')] === `'${HOSTILE.name}`,
    );
    expect(hostile).toHaveLength(4);
    for (const r of hostile) {
      expect(r[ci('관계')]).toBe(`'${HOSTILE.relate}`);
      expect(r[ci('비고')]).toBe(`'${HOSTILE.rm}`);
    }
    expect(text).toContain(`"'=HYPERLINK(""http://evil.example"",""x"")"`);
    // 수식 선두 문자로 시작하는 필드가 없다 (숫자 칸의 음수 제외)
    for (const r of rows) for (const f of r) expect(f, JSON.stringify(f)).not.toMatch(/^[=+@\t\r]/);
    for (const r of rows) expect(r).toHaveLength(13);
  });

  test('방문자와 관리자가 받은 파일은 바이트까지 같다', async ({ page }) => {
    await becomeVisitor(page);
    const visitor = (await downloadCsv(page, O.FULL.code)).bytes;
    await loginAsAdminApi(page);
    const admin = (await downloadCsv(page, O.FULL.code)).bytes;
    expect(Buffer.from(admin).equals(Buffer.from(visitor))).toBe(true);
  });

  test('라우트 계약: 400(형식)·404(자료 없음)·403(교차 사이트)·405(GET 만), 헤더, 방문자 읽기', async ({
    page,
  }) => {
    const req = page.context().request;
    const ok = await req.get(`/api/ownership/export?corpCode=${O.FULL.code}`);
    expect(ok.status()).toBe(200);
    expect(ok.headers()['content-type']).toBe('text/csv; charset=utf-8');
    expect(ok.headers()['content-disposition']).toBe(
      `attachment; filename="ownership-${O.FULL.code}-${kstDay(0).replaceAll('-', '')}.csv"`,
    );
    expect(ok.headers()['cache-control']).toBe('no-store');
    expect(ok.headers()['x-content-type-options']).toBe('nosniff');
    for (const qs of [
      '',
      'corpCode=abc',
      'corpCode=1234567',
      `corpCode=${O.FULL.code}%0d%0aX-A:1`,
    ]) {
      const r = await req.get(`/api/ownership/export?${qs}`);
      expect(r.status(), qs).toBe(400);
      expect((await r.json()).error.code).toBe('invalid_input');
    }
    for (const code of [O.OUTSIDER.code, O.EMPTY.code, '99999999']) {
      const r = await req.get(`/api/ownership/export?corpCode=${code}`);
      expect(r.status(), code).toBe(404);
      expect((await r.json()).error.code).toBe('not_found');
    }
    const cross = await req.get(`/api/ownership/export?corpCode=${O.FULL.code}`, {
      headers: { 'Sec-Fetch-Site': 'cross-site' },
    });
    expect(cross.status()).toBe(403);
    // 쓰기 메서드는 내보내지 않는다
    for (const method of ['post', 'put', 'delete'] as const) {
      const r = await req[method](`/api/ownership/export?corpCode=${O.FULL.code}`, {
        headers: { 'X-Requested-With': 'fetch' },
      });
      expect(r.status(), method).toBe(405);
    }
  });

  test('내려받기·링크 표시는 아무것도 바꾸지 않는다 (작업·원장·LLM·감사·상한·지분 표의 행 수)', async ({
    page,
  }) => {
    const before = await ownershipSideEffectCounts(db);
    await downloadCsv(page, O.FULL.code);
    await page.goto(detail(O.CHART.code));
    await page.context().request.get(`/api/ownership/export?corpCode=${O.CHART.code}`);
    await page.context().request.get(`/api/ownership/export?corpCode=${O.OUTSIDER.code}`);
    expect(await ownershipSideEffectCounts(db)).toEqual(before);
  });

  test('내려받은 CSV 에 인증 정보·키 문자열이 없다 (본문·헤더)', async ({ page }) => {
    const r = await page.context().request.get(`/api/ownership/export?corpCode=${O.FULL.code}`);
    const all = JSON.stringify(r.headers()) + (await r.text());
    expect(all).not.toMatch(/crtfc_key|OPENDART_API_KEY|set-cookie|dart_session/i);
  });
});

// ─── P4-M3 공시 상세·알림 행의 "지분 현황" 링크 (P4-28, P4-20) ────────────────

test.describe('P4-28: 알림 행·공시 상세의 지분 현황 링크', () => {
  /** 상태가 다른 다섯 회사의 알림: 관심 회사 · 한 번도 관심 아님 + 자료 있음 · 이전 관심 + 자료 있음 · 이전 관심 + 자료 없음 · 아무 자료 없음 */
  const A = {
    full: rno('2026-02-10', 1),
    chart: rno('2026-02-10', 2),
    former: rno('2026-02-10', 3),
    formerEmpty: rno('2026-02-10', 4),
    outsider: rno('2026-02-10', 5),
  };
  const CASES = [
    { key: 'full', o: O.FULL, link: true },
    { key: 'chart', o: O.CHART, link: true },
    { key: 'former', o: O.FORMER, link: true },
    { key: 'formerEmpty', o: O.FORMER_EMPTY, link: false },
    { key: 'outsider', o: O.OUTSIDER, link: false },
  ] as const;
  const ids: Record<string, number> = {};

  test.beforeEach(async () => {
    let i = 0;
    for (const c of CASES) {
      ids[c.key] = await addAlert(db, {
        rceptNo: A[c.key],
        corpCode: c.o.code,
        corpName: c.o.name,
        reportNm: '주요사항보고서(유상증자결정)',
        rceptDt: '2026-02-10',
        createdAt: new Date(Date.now() - (10 - i++) * 60_000),
      });
    }
  });

  const row = (page: Page, no: string) =>
    page.locator(`[data-testid="alert-item"][data-rcept-no="${no}"]`);

  for (const audience of ['visitor', 'admin'] as const) {
    test(`알림 행(${audience}): 지분 현황 화면이 있는 회사에만 링크가 있고 /ownership/{코드} 로 이동한다`, async ({
      page,
    }) => {
      await becomeVisitor(page);
      if (audience === 'admin') await loginAsAdminApi(page);
      await page.goto('/');
      for (const c of CASES) {
        const link = row(page, A[c.key]).getByTestId('alert-ownership-link');
        await expect(link, c.o.name).toHaveCount(c.link ? 1 : 0);
        if (c.link) {
          await expect(link).toHaveAttribute('href', `/ownership/${c.o.code}`);
          await expect(link).toContainText('지분 현황');
          expect(clean(await link.textContent())).toContain(c.o.name);
        }
      }
      // 기존 두 링크는 그대로다
      await expect(row(page, A.full).getByRole('link', { name: /^상세 보기/ })).toHaveAttribute(
        'href',
        `/filings/${A.full}`,
      );
      await row(page, A.chart).getByTestId('alert-ownership-link').click();
      await expect(page).toHaveURL(new RegExp(`/ownership/${O.CHART.code}$`));
      await expect(page.getByRole('heading', { level: 1, name: O.CHART.name })).toBeVisible();
    });

    test(`공시 상세(${audience}): "지분 현황" 행과 링크가 같은 조건으로 보이고 이동한다`, async ({
      page,
    }) => {
      await becomeVisitor(page);
      if (audience === 'admin') await loginAsAdminApi(page);
      for (const c of CASES) {
        await page.goto(`/filings/${A[c.key]}`);
        const link = tid(page, 'filing-ownership-link');
        await expect(link, c.o.name).toHaveCount(c.link ? 1 : 0);
        if (c.link) {
          await expect(link).toHaveAttribute('href', `/ownership/${c.o.code}`);
          await expect(link).toHaveText('지분 현황 보기');
          await expect(page.locator('dt', { hasText: /^지분 현황$/ })).toHaveCount(1);
        } else {
          await expect(page.locator('dt', { hasText: /^지분 현황$/ })).toHaveCount(0);
        }
      }
      await page.goto(`/filings/${A.former}`);
      await tid(page, 'filing-ownership-link').click();
      await expect(page).toHaveURL(new RegExp(`/ownership/${O.FORMER.code}$`));
    });
  }

  test('관리자: 알림 행의 링크를 눌러도 알림은 안 읽음으로 남고 안 읽음 개수와 헤더 배지가 같다 (읽음 처리 없음)', async ({
    page,
  }) => {
    await loginAsAdminApi(page);
    await page.goto('/');
    const unreadBefore = await unreadCountInDb(db);
    expect(unreadBefore).toBe(CASES.length);
    const badgeBefore = clean(await tid(page, 'unread-badge').textContent());
    // 링크가 있는 안 읽은 알림의 링크를 누른다 (읽음 요청은 가지 않는다)
    const readRequests: string[] = [];
    page.on('request', (r) => {
      if (/\/api\/admin\/alerts\/.*read/.test(r.url())) readRequests.push(r.url());
    });
    await expect(row(page, A.full)).toContainText('안 읽음');
    await row(page, A.full).getByTestId('alert-ownership-link').click();
    await expect(page).toHaveURL(new RegExp(`/ownership/${O.FULL.code}$`));
    expect(readRequests).toEqual([]);
    expect(await alertReadAt(db, ids.full!)).toBeNull();
    expect(await unreadCountInDb(db)).toBe(unreadBefore);
    // 알림함으로 돌아와도 같다
    await page.goto('/');
    await expect(row(page, A.full)).toContainText('안 읽음');
    expect(clean(await tid(page, 'unread-badge').textContent())).toBe(badgeBefore);
  });

  test('링크는 읽기만 한다: 알림함·공시 상세를 열어도 작업·원장·LLM·감사·상한·지분 표의 행 수가 그대로다 (방문자)', async ({
    page,
  }) => {
    await becomeVisitor(page);
    const before = await ownershipSideEffectCounts(db);
    await page.goto('/');
    await page.goto(`/filings/${A.full}`);
    await page.goto(`/filings/${A.chart}`);
    expect(await ownershipSideEffectCounts(db)).toEqual(before);
  });

  test('접근성·반응형: 링크가 있는 알림함과 공시 상세에 axe 심각·치명 위반이 없고 가로 스크롤이 없다', async ({
    page,
  }) => {
    await page.goto('/');
    await expectNoSeriousAxe(page, '[알림함 링크]');
    await expectNoHorizontalScroll(page, '[알림함 링크]');
    await page.goto(`/filings/${A.chart}`);
    await expectNoSeriousAxe(page, '[공시 상세 링크]');
    await expectNoHorizontalScroll(page, '[공시 상세 링크]');
  });
});

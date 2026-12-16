// P4-M2 지분 화면(/ownership, /ownership/{corpCode}) E2E: P4-9(방문자에게 관리자 컨트롤·오류 분류 없음), P4-10(읽기 전용),
// P4-11~16, P4-18, P4-23, P4-25 (이전 관심 회사 표시), S9~S11.
// - 시드: support/ownership-data.ts (관심 4곳 + 이전 관심 2곳, 정확 문자열 수치, 2^53 초과 값, XSS 문자열, 관리자 전용 오류 분류)
// - 워커는 띄우지 않는다: 갱신 작업은 DB 에 등록만 되고, 완료는 테스트가 작업 상태를 직접 바꿔 흉내 낸다 (실제 OpenDART 호출 없음)
import { expect, test, type Page } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { createTestDb } from '../support/db';
import {
  becomeVisitor,
  expectNoHorizontalScroll,
  expectNoSeriousAxe,
  loginAsAdminApi,
} from './support/audit';
import { resetFeedData } from './support/feed-data';
import {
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

// M6 XSS 교차 점검 (T2): 외부에서 오는 문자열(공시 보고서명, OpenDART 응답 메시지, Slack 오류, 수집 오류 코드)에
// <script>·이벤트 핸들러가 들어 있어도 화면은 그대로 글자로만 보여 주고 아무것도 실행하지 않는다.
// P2-M4: 사업보고서 Q&A 의 질문·답변 문장·인용문(저장된 비신뢰 텍스트)도 같은 방식으로 점검한다 (P2-20, M4-11).
import { expect, test } from '@playwright/test';
import { createTestDb } from '../support/db';
import { addAlert, addDelivery, resetAlertData, setSlackReport } from './support/alerts-data';
import { loginAsAdminApi } from './support/audit';
import { C, NAMED, seedCompareData, seedNamedCompany } from './support/compare-data';
import { LNF, addMember, rno } from './support/feed-data';
import { F, XSS_NAME, seedFullStatementXss } from './support/full-statement-data';
import { seedOwnershipRows, O } from './support/ownership-data';
import { QA_XSS, resetQaData, seedQaQuestion, seedQaReport } from './support/qa-data';
import { resetStatusData, setHalt, setPollState } from './support/status-data';

const { db, close } = createTestDb({ max: 2 });
test.afterAll(async () => {
  await resetStatusData(db);
  await resetAlertData(db);
  await close();
});

const XSS =
  '<script>window.__xss=1</script><img src=x onerror=window.__xss=2><svg onload=window.__xss=3>';
const REPORT = `주요사항보고서(유상증자결정) ${XSS}`;

let qaQuestionId = 0;

test.beforeEach(async () => {
  await resetStatusData(db);
  await resetQaData(db);
  await addMember(db, LNF.code);
  await setHalt(db, { reason: 'config_error', dartStatus: '010', dartMessage: `응답 ${XSS}` });
  await setPollState(db, LNF.code, { errorClass: `dart_${XSS}`, dartStatus: '020', failures: 1 });
  await setSlackReport(db, { enabled: true });
  const id = await addAlert(db, {
    rceptNo: rno('2026-02-11', 1),
    corpCode: LNF.code,
    corpName: LNF.name,
    reportNm: REPORT,
    rceptDt: '2026-02-11',
    createdAt: new Date(Date.now() - 60_000),
  });
  await addDelivery(db, id, {
    status: 'failed',
    lastError: `http_404:${XSS}`,
    updatedAt: new Date(),
  });
  // P2-M4: 질문·문장·인용문에 태그가 든 사업보고서 Q&A (인용문은 원문 문단 안의 구절이어야 한다)
  const report = await seedQaReport(db, {
    paragraphs: [
      { kind: 'heading', text: '사업의 내용' },
      { kind: 'para', text: `근거 문단 ${QA_XSS} 끝` },
    ],
  });
  const q = await seedQaQuestion(db, {
    reportId: report.reportId,
    question: `질문 ${QA_XSS}`,
    status: 'ready',
    statements: [{ text: `문장 ${QA_XSS}`, citations: [{ paraId: 'p00001', quote: QA_XSS }] }],
  });
  qaQuestionId = q.questionId;
});

// 'QA_DETAIL' 은 시드한 질문의 상세 경로로 바뀐다 (질문 ID 는 시드 뒤에 정해진다)
for (const route of ['/status', '/', '/feed', '/qa', 'QA_DETAIL']) {
  const path = route === 'QA_DETAIL' ? '/qa/{id}' : route;
  test(`${path}: 주입한 문자열이 실행되지 않고 요소로 만들어지지 않는다 (관리자)`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await loginAsAdminApi(page);
    await page.goto(route === 'QA_DETAIL' ? `/qa/${qaQuestionId}` : route);
    await page.waitForLoadState('networkidle');
    expect(
      await page.evaluate(() => (window as unknown as { __xss?: number }).__xss),
    ).toBeUndefined();
    // 본문 영역에 주입된 요소가 없다 (Next 자체 스크립트는 body 의 script 로 있으나 data-xss 류가 아니다)
    expect(await page.locator('main img[src="x"], main svg[onload], main [onerror]').count()).toBe(
      0,
    );
    expect(await page.locator('main script').count()).toBe(0);
    expect(errors).toEqual([]);
  });
}

test('/status(관리자): 응답 메시지·오류 문구가 글자 그대로 보인다', async ({ page }) => {
  await loginAsAdminApi(page);
  await page.goto('/status');
  await expect(page.getByTestId('halt-dart-message')).toContainText(
    '<script>window.__xss=1</script>',
  );
  await expect(page.getByTestId('slack-issue').first()).toContainText('<script>');
});

test('/(방문자): 보고서명의 태그가 글자로만 보인다', async ({ page }) => {
  await page.goto('/feed');
  await page.waitForLoadState('networkidle');
  expect(
    await page.evaluate(() => (window as unknown as { __xss?: number }).__xss),
  ).toBeUndefined();
  await expect(page.getByText('<script>window.__xss=1</script>').first()).toBeVisible();
});

test('/qa, /qa/{id}(방문자): 질문·답변 문장·인용문의 태그가 글자 그대로 보이고 실행되지 않는다', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const injected = 'main img[src="x"], main svg[onload], main [onerror]';
  const evaluateXss = () => page.evaluate(() => (window as unknown as { __xss?: number }).__xss);

  await page.goto('/qa');
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('qa-history-link')).toHaveText(`질문 ${QA_XSS}`);
  expect(await evaluateXss()).toBeUndefined();
  expect(await page.locator(injected).count()).toBe(0);
  expect(await page.locator('main script').count()).toBe(0);

  await page.goto(`/qa/${qaQuestionId}`);
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('qa-question')).toHaveText(`질문 ${QA_XSS}`);
  await expect(page.getByTestId('qa-statement')).toContainText(`문장 ${QA_XSS}`);
  await expect(page.getByTestId('qa-statement').locator('q')).toHaveText(QA_XSS);
  // 제목(<title>)에는 질문 본문을 넣지 않는다
  await expect(page).toHaveTitle(new RegExp(`^질문 ${qaQuestionId}`));
  expect(await page.title()).not.toContain('<script>');
  expect(await evaluateXss()).toBeUndefined();
  expect(await page.locator(injected).count()).toBe(0);
  expect(await page.locator('main script').count()).toBe(0);

  // 원문 뷰어의 인용 구절 강조도 글자로만 보인다
  await page.getByTestId('qa-citation-link').click();
  await expect(page.getByTestId('source-highlight')).toHaveText(QA_XSS);
  expect(await evaluateXss()).toBeUndefined();
  expect(await page.locator(injected).count()).toBe(0);
  expect(errors).toEqual([]);
});

// P3-M3: 전체 재무제표의 계정명(OpenDART 응답에서 온 비신뢰 텍스트)에 태그가 있어도 글자로만 보이고 실행되지 않는다 (P3-16, P3-21)
for (const audience of ['visitor', 'admin'] as const) {
  test(`/compare/statements(${audience}): 계정명의 태그가 글자 그대로 보이고 실행되지 않는다`, async ({
    page,
  }) => {
    await seedFullStatementXss(db);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    if (audience === 'admin') await loginAsAdminApi(page);
    const evaluateXss = () => page.evaluate(() => (window as unknown as { __xss?: number }).__xss);
    const injected = 'main img[src="x"], main svg[onload], main [onerror]';
    await page.goto(`/compare/statements?a=${F.XSS.code}&b=${F.A.code}&unit=won`);
    await page.waitForLoadState('networkidle');
    await expect(page.getByTestId('full-table')).toBeVisible();
    // 정렬 본문의 행 이름, 정렬하지 않은 본문의 행 이름 모두 글자 그대로다
    await expect(
      page
        .locator('[data-testid="full-row"][data-account-id="ifrs-full_Assets"] th[scope="row"]')
        .first(),
    ).toContainText(XSS_NAME);
    await expect(page.getByTestId('full-body-unaligned-a')).toContainText(`고유 ${XSS_NAME}`);
    await expect(
      page.locator('[data-testid="full-row"][data-account-id="dart_Injected"] th[scope="row"]'),
    ).toHaveText(XSS_NAME);
    expect(await evaluateXss()).toBeUndefined();
    expect(await page.locator(injected).count()).toBe(0);
    expect(await page.locator('main script').count()).toBe(0);
    // 다른 탭·연도로 이동해도 같다
    await page.goto(`/compare/statements?a=${F.XSS.code}&b=${F.A.code}&sj=pl`);
    await page.waitForLoadState('networkidle');
    expect(await evaluateXss()).toBeUndefined();
    expect(errors).toEqual([]);
  });
}

// P3-M4: 회사 이름(비신뢰 텍스트)이 추세 차트의 <title>·<desc>·범례와 CSV 응답에서 마크업으로 해석되지 않는다
for (const audience of ['visitor', 'admin'] as const) {
  test(`/compare 차트·CSV(${audience}): 회사 이름의 태그가 글자 그대로 보이고 실행되지 않는다`, async ({
    page,
  }) => {
    await seedCompareData(db);
    await seedNamedCompany(db, XSS_NAME);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    if (audience === 'admin') await loginAsAdminApi(page);
    const evaluateXss = () => page.evaluate(() => (window as unknown as { __xss?: number }).__xss);
    const injected = 'main img[src="x"], main svg[onload], main [onerror], main svg script';
    for (const metric of ['revenue', 'debt_ratio']) {
      await page.goto(`/compare?a=${NAMED.code}&b=${C.LNF.code}&metric=${metric}`);
      await page.waitForLoadState('networkidle');
      await expect(page.getByTestId('compare-chart-svg')).toBeVisible();
      // 범례·SVG 설명에는 이름이 글자 그대로 있다
      await expect(page.getByTestId('compare-chart-legend-a')).toContainText(XSS_NAME);
      await expect(page.getByTestId('compare-chart-svg').locator('desc')).toContainText(XSS_NAME);
      expect(await evaluateXss()).toBeUndefined();
      expect(await page.locator(injected).count()).toBe(0);
      expect(await page.locator('main script').count()).toBe(0);
    }
    // CSV 는 이름을 그대로 담되 text/csv + nosniff + attachment 라 화면으로 해석되지 않는다
    const res = await page
      .context()
      .request.get(`/api/compare/export?a=${NAMED.code}&b=${C.LNF.code}`);
    expect(res.status()).toBe(200);
    expect(res.headers()['content-type']).toBe('text/csv; charset=utf-8');
    expect(res.headers()['x-content-type-options']).toBe('nosniff');
    expect(res.headers()['content-disposition']).toMatch(
      /^attachment; filename="compare-[0-9a-z-]+\.csv"$/,
    );
    const body = await res.text();
    expect(body).toContain('<script>window.__xss=1</script>');
    expect(errors).toEqual([]);
  });
}

// P4-M2: 지분 화면의 대량보유 보고자·보유자·변동 사유(OpenDART 응답에서 온 비신뢰 텍스트)에 태그가 있어도 글자로만 보이고 실행되지 않는다 (P4-23)
for (const audience of ['visitor', 'admin'] as const) {
  test(`/ownership/{code}(${audience}): 보고자·보유자 이름의 태그가 글자 그대로 보이고 실행되지 않는다`, async ({
    page,
  }) => {
    // beforeEach 가 엘앤에프를 관심 회사로 넣었다. 그 회사에 지분 데이터를 시드한다
    await seedOwnershipRows(db);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    if (audience === 'admin') await loginAsAdminApi(page);
    const evaluateXss = () => page.evaluate(() => (window as unknown as { __xss?: number }).__xss);
    const injected = 'main img[src="x"], main svg[onload], main [onerror]';
    for (const path of ['/ownership', `/ownership/${O.FULL.code}`]) {
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      expect(await evaluateXss(), path).toBeUndefined();
      expect(await page.locator(injected).count(), path).toBe(0);
      expect(await page.locator('main script').count(), path).toBe(0);
    }
    await expect(page.locator('main')).toContainText('<script>window.__xss=1</script>');
    expect(errors).toEqual([]);
  });
}

// P4-M3: 차트 desc·CSV 에서도 비신뢰 텍스트는 글자로만 다뤄진다 (P4-17, P4-27)
for (const audience of ['visitor', 'admin'] as const) {
  test(`/ownership/{code} 차트·CSV(${audience}): 수식·태그 문자열이 실행되지 않고 CSV 는 text/csv 첨부로만 나간다`, async ({
    page,
  }) => {
    await seedOwnershipRows(db);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    if (audience === 'admin') await loginAsAdminApi(page);
    for (const o of [O.CHART, O.FULL]) {
      await page.goto(`/ownership/${o.code}`);
      await page.waitForLoadState('networkidle');
      expect(
        await page.evaluate(() => (window as unknown as { __xss?: number }).__xss),
      ).toBeUndefined();
      // 차트 안에는 보고자 이름 같은 비신뢰 텍스트가 들어가지 않는다 (수치와 연도만)
      const chart = await page.getByTestId('ownership-chart').innerHTML();
      expect(chart).not.toContain('<script');
      expect(chart).not.toContain('HYPERLINK');
      expect(
        await page.locator('main svg script, main svg [onload], main svg foreignObject').count(),
      ).toBe(0);
    }
    for (const o of [O.CHART, O.FULL]) {
      const res = await page.context().request.get(`/api/ownership/export?corpCode=${o.code}`);
      expect(res.status()).toBe(200);
      expect(res.headers()['content-type']).toBe('text/csv; charset=utf-8');
      expect(res.headers()['x-content-type-options']).toBe('nosniff');
      expect(res.headers()['content-disposition']).toMatch(
        /^attachment; filename="ownership-[0-9]{8}-[0-9]{8}\.csv"$/,
      );
      const body = await res.text();
      // 수식으로 읽힐 선두 문자는 따옴표로 중화돼 있다 (ADR-108)
      for (const line of body.split('\r\n')) expect(line).not.toMatch(/(^|,)"?[=@]/);
    }
    expect(errors).toEqual([]);
  });
}

// P2-M4 사업보고서 Q&A 화면 E2E (M4-1 … M4-10, M4-12).
// 데이터는 테스트 DB 에 직접 시드한다 (워커·Ollama·OpenDART 없음). 질문 상태 전이는 SQL 로 흉내 낸다.
// 관리자 질문 등록은 llm_settings 에 활성 제공자를 심어(setActiveProvider) 실제 POST 라우트를 통과시킨다.
// 1280 / 375 프로젝트에서 모두 실행된다.
import { expect, test, type Page, type Request } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { QA_FAILURE_DETAIL } from '../../src/components/qa/qa-text';
import { normalizeText } from '../../src/lib/normalize-text';
import {
  AI_ANSWER_LABEL,
  QA_DELETE_SUCCESS_MESSAGE,
  QA_ASK_SUCCESS_MESSAGE,
  QA_ERROR_LABELS,
  QA_NO_EVIDENCE_MESSAGE,
  QA_NUMBER_WARNING_LABEL,
  QA_PARTIAL_NOTICE,
  QA_STATUS_LABELS,
} from '../../src/server/contracts';
import { createTestDb } from '../support/db';
import { resetAlertData } from './support/alerts-data';
import { becomeVisitor, expectNoSeriousAxe, loginAsAdminApi } from './support/audit';
import { ECO_BM, FORMER, LNF, addMember } from './support/feed-data';
import { setActiveProvider } from './support/llm-data';
import {
  QA_ADMIN_ERROR_CODE,
  QA_ADMIN_INPUT_TOKENS,
  addQaLlmCalls,
  completeQaQuestion,
  qaScalar,
  resetQaData,
  seedQaQuestion,
  seedQaReport,
  setQaStatus,
  type SeedStatement,
} from './support/qa-data';
import { resetStatusData } from './support/status-data';
import { expectResultDialog, fillHydrated, waitForHydrated } from './support/ui';

const { db, close } = createTestDb({ max: 2 });

test.afterAll(async () => {
  await resetQaData(db);
  await resetStatusData(db);
  await resetAlertData(db);
  await close();
});
test.beforeEach(async () => {
  // 보고서·질문까지 CASCADE 로 비운다. resetStatusData 는 관심 회사와 관리자 세션도 비우므로 회사는 다시 만든다
  await resetStatusData(db);
  await resetQaData(db);
  await addMember(db, LNF.code);
});

/** 인용 구절은 DEFAULT_PARAGRAPHS(qa-data.ts)의 p00001, p00002 안에 있다 */
const QUOTE_1 = '매출액은 1,234억원';
const QUOTE_2 = '12% 증가';
const QUOTE_3 = '니켈의 가격은 톤당 1만 6천 달러';
const READY_STATEMENTS: SeedStatement[] = [
  {
    text: '2025년 매출액은 1,234억원이며 전년보다 12% 늘었습니다.',
    citations: [
      { paraId: 'p00001', quote: QUOTE_1 },
      { paraId: 'p00001', quote: QUOTE_2 },
    ],
  },
  {
    text: '니켈 가격은 톤당 2만 달러였습니다.',
    numberWarning: true,
    citations: [{ paraId: 'p00002', quote: QUOTE_3 }],
  },
];
const READY_QUESTION = '매출액과 니켈 가격은 어떻게 달라졌나요?';

async function seedReadyQuestion(reportId: number, over: { question?: string } = {}) {
  return seedQaQuestion(db, {
    reportId,
    question: over.question ?? READY_QUESTION,
    status: 'ready',
    droppedStatements: 1,
    statements: READY_STATEMENTS,
  });
}

/** 탭이 숨겨진 것으로 보이게 해 폴링 새로고침을 멈춘다 (화면을 조작하는 시나리오의 결정성) */
async function freezePolling(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { __qaHidden: boolean }).__qaHidden = true;
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => (window as unknown as { __qaHidden: boolean }).__qaHidden,
    });
  });
}

/** 다음 화면 데이터(RSC) 요청 수집 (프리페치 제외) */
function collectRscRequests(page: Page): Request[] {
  const found: Request[] = [];
  page.on('request', (r) => {
    const h = r.headers();
    if (h['rsc'] === '1' && !h['next-router-prefetch']) found.push(r);
  });
  return found;
}

const isRscRefresh = (r: Request) => {
  const h = r.headers();
  return h['rsc'] === '1' && !h['next-router-prefetch'];
};

const ask = {
  submit: (page: Page) => page.getByTestId('qa-ask-submit'),
  input: (page: Page) => page.getByTestId('qa-question-input'),
  select: (page: Page) => page.getByTestId('qa-report-select'),
  count: (page: Page) => page.getByTestId('qa-question-count'),
};

// ───────────────────────────── M4-1 이동·경로 ─────────────────────────────

test.describe('M4-1 메뉴와 경로', () => {
  for (const audience of ['visitor', 'admin'] as const) {
    test(`${audience}: 메뉴 "사업보고서 Q&A" 가 /qa 와 /qa/{id} 에서 현재 위치로 표시된다`, async ({
      page,
    }) => {
      const report = await seedQaReport(db);
      const q = await seedReadyQuestion(report.reportId);
      if (audience === 'admin') await loginAsAdminApi(page);
      const link = page
        .getByRole('navigation', { name: '주 메뉴' })
        .getByRole('link', { name: '사업보고서 Q&A' });
      await page.goto('/feed');
      await expect(link).toBeVisible();
      await expect(link).not.toHaveAttribute('aria-current', 'page');
      await page.goto('/qa');
      await expect(link).toHaveAttribute('aria-current', 'page');
      await expect(page.getByRole('heading', { name: '사업보고서 Q&A', level: 1 })).toBeVisible();
      await page.goto(`/qa/${q.questionId}`);
      await expect(link).toHaveAttribute('aria-current', 'page');
      // 다른 메뉴는 현재 위치가 아니다
      await expect(
        page.getByRole('navigation', { name: '주 메뉴' }).locator('[aria-current="page"]'),
      ).toHaveCount(1);
    });
  }

  test('잘못되거나 없는 질문 ID 는 404', async ({ page }) => {
    const report = await seedQaReport(db);
    await seedReadyQuestion(report.reportId);
    for (const id of ['abc', '0', '99999999', '-1', '1.5', '1e3', '9'.repeat(17), '9'.repeat(16)]) {
      const res = await page.goto(`/qa/${id}`);
      expect(res!.status(), `/qa/${id}`).toBe(404);
    }
    // 존재하는 질문은 200
    expect((await page.goto('/qa/1'))!.status()).toBe(200);
  });

  test('정규가 아닌 쿼리(?page=abc, ?page=1, 알 수 없는 파라미터)는 정규 URL 로 이동한다', async ({
    page,
  }) => {
    await page.goto('/qa?page=abc');
    await expect(page).toHaveURL(/\/qa$/);
    await page.goto('/qa?page=1');
    await expect(page).toHaveURL(/\/qa$/);
    await page.goto('/qa?foo=1');
    await expect(page).toHaveURL(/\/qa$/);
    // 질문이 없을 때 범위를 벗어난 페이지는 정규 URL 을 유지하고 안내한다
    await page.goto('/qa?page=2&foo=1');
    await expect(page).toHaveURL(/\/qa\?page=2$/);
    await expect(page.getByText('아직 질문이 없습니다')).toBeVisible();
  });

  test('이력 범위를 벗어난 페이지는 첫 페이지 링크를 보여 준다', async ({ page }) => {
    const report = await seedQaReport(db);
    await seedReadyQuestion(report.reportId);
    await page.goto('/qa?page=5');
    await expect(page.getByText('이 페이지에 질문이 없습니다')).toBeVisible();
    await page.getByRole('link', { name: '첫 페이지로 이동' }).click();
    await expect(page).toHaveURL(/\/qa$/);
    await expect(page.getByTestId('qa-history-item')).toHaveCount(1);
  });
});

// ───────────────────────────── M4-2 이력 ─────────────────────────────

test.describe('M4-2 질문 이력', () => {
  test('최신순 20건씩, 상태 라벨·회사·사업연도·KST 시각, 키보드로 쪽 이동', async ({ page }) => {
    const report = await seedQaReport(db);
    // 종료된 질문 21건 (ready·failed·cap_exceeded 를 섞는다) + 대기 1건 = 22건
    for (let i = 1; i <= 21; i++) {
      const status = (['ready', 'failed', 'cap_exceeded'] as const)[i % 3]!;
      await seedQaQuestion(db, {
        reportId: report.reportId,
        question: `이력 질문 ${i}`,
        status,
        errorClass: status === 'failed' ? QA_ADMIN_ERROR_CODE : null,
      });
    }
    await seedQaQuestion(db, {
      reportId: report.reportId,
      question: '이력 질문 22',
      status: 'queued',
    });

    await page.goto('/qa');
    const rows = page.getByTestId('qa-history-item');
    await expect(rows).toHaveCount(20);
    const ids = (await rows.evaluateAll((els) =>
      els.map((e) => Number(e.getAttribute('data-question-id'))),
    )) as number[];
    expect(ids).toEqual(Array.from({ length: 20 }, (_, i) => 22 - i)); // 22 … 3 (id 내림차순)
    await expect(rows.first()).toContainText('이력 질문 22');
    await expect(page.getByTestId('qa-history-summary')).toContainText('총 22건 중 1–20번째');

    const labels = new Set(Object.values(QA_STATUS_LABELS));
    for (const row of await rows.all()) {
      const status = (await row.getByTestId('qa-history-status').innerText()).trim();
      expect(labels.has(status as never), `상태 라벨 "${status}"`).toBe(true);
      await expect(row).toContainText(`${LNF.name} 2025.12`);
      await expect(row.locator('time')).toHaveText(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2} \(KST\)$/);
    }
    await expect(rows.first().getByTestId('qa-history-status')).toHaveText('답변 생성 중');

    // 키보드로 2쪽으로 이동
    const nav = page.getByRole('navigation', { name: '질문 이력 페이지 이동' });
    const next = nav.getByRole('link', { name: '2 페이지' });
    await next.focus();
    await expect(next).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/qa\?page=2$/);
    const rows2 = page.getByTestId('qa-history-item');
    await expect(rows2).toHaveCount(2);
    await expect(rows2.nth(0)).toHaveAttribute('data-question-id', '2');
    await expect(rows2.nth(1)).toHaveAttribute('data-question-id', '1');
    await expect(page.getByTestId('qa-history-summary')).toContainText('21–22번째');
    await expect(
      page
        .getByRole('navigation', { name: '질문 이력 페이지 이동' })
        .locator('[aria-current="page"]'),
    ).toContainText('2');
  });

  test('질문을 누르면 상세로 이동한다', async ({ page }) => {
    const report = await seedQaReport(db);
    const q = await seedReadyQuestion(report.reportId);
    await page.goto('/qa');
    await page.getByTestId('qa-history-link').click();
    await expect(page).toHaveURL(new RegExp(`/qa/${q.questionId}$`));
    await expect(page.getByTestId('qa-question')).toHaveText(READY_QUESTION);
  });
});

// ───────────────────────────── M4-3 방문자 가시성 ─────────────────────────────

test.describe('M4-3 방문자 가시성', () => {
  test('방문자 화면에는 질문 폼·삭제 버튼·보고서 선택이 없다', async ({ page }) => {
    const report = await seedQaReport(db);
    await seedReadyQuestion(report.reportId);
    await seedQaQuestion(db, {
      reportId: report.reportId,
      question: '대기 질문',
      status: 'queued',
    });
    await page.goto('/qa');
    await expect(page.getByTestId('qa-history-item')).toHaveCount(2);
    for (const id of [
      'qa-ask-form',
      'qa-report-select',
      'qa-question-input',
      'qa-ask-submit',
      'qa-delete',
      'qa-delete-confirm',
      'qa-pending-notice',
      'qa-calls-today',
    ]) {
      await expect(page.getByTestId(id), id).toHaveCount(0);
    }
    await expect(page.getByRole('heading', { name: '질문하기' })).toHaveCount(0);
    await expect(page.getByText('질문은 관리자만 등록할 수 있습니다')).toBeVisible();
  });

  test('방문자 HTML(RSC 데이터 포함)에 관리자 전용 값이 없고, 관리자 HTML 에는 있다', async ({
    page,
  }) => {
    const report = await seedQaReport(db);
    const other = await seedQaReport(db, {
      corpCode: ECO_BM.code,
      corpName: ECO_BM.name,
      indexStatus: 'indexing',
    });
    await seedReadyQuestion(report.reportId);
    const failed = await seedQaQuestion(db, {
      reportId: report.reportId,
      question: '배당 계획은 무엇인가요?',
      status: 'failed',
      errorClass: QA_ADMIN_ERROR_CODE,
      inputTokens: QA_ADMIN_INPUT_TOKENS,
    });
    const pending = await seedQaQuestion(db, {
      reportId: report.reportId,
      question: '대기 질문',
      status: 'queued',
    });
    const errorLabel = QA_ERROR_LABELS.embedding_unavailable;
    const tokensPlain = String(QA_ADMIN_INPUT_TOKENS);
    const tokensComma = QA_ADMIN_INPUT_TOKENS.toLocaleString('ko-KR');

    const listNeedles = [
      '— 색인 중 (질문 불가)',
      '생성 중인 질문 보기',
      ECO_BM.name,
      other.rceptNo,
      'qa-ask-form',
      'qa-report-select',
      'qa-delete',
      'qa-pending-link',
      QA_ADMIN_ERROR_CODE,
      errorLabel,
      tokensPlain,
      tokensComma,
    ];
    const detailNeedles = [
      QA_ADMIN_ERROR_CODE,
      errorLabel,
      tokensPlain,
      tokensComma,
      'qa-admin-details',
      '관리자 진단 정보',
    ];

    // 방문자
    const visitorList = await (await page.request.get('/qa')).text();
    const visitorDetail = await (await page.request.get(`/qa/${failed.questionId}`)).text();
    // 서버 렌더링 HTML 에는 RSC 페이로드(self.__next_f.push)가 함께 들어 있다
    expect(visitorList).toContain('__next_f');
    expect(visitorDetail).toContain('__next_f');
    for (const needle of listNeedles) {
      expect(visitorList, `방문자 /qa HTML 에 "${needle}" 가 있습니다`).not.toContain(needle);
    }
    for (const needle of detailNeedles) {
      expect(visitorDetail, `방문자 /qa/{id} HTML 에 "${needle}" 가 있습니다`).not.toContain(
        needle,
      );
    }
    // 공개 내용은 그대로 보인다 (방문자 검사가 빈 화면으로 통과하지 않는다)
    expect(visitorList).toContain('배당 계획은 무엇인가요?');
    expect(visitorDetail).toContain(QA_FAILURE_DETAIL.failed);
    expect(visitorDetail).toContain(QA_STATUS_LABELS.failed);

    // 관리자 (양성 대조: 같은 문자열이 관리자 HTML 에는 실제로 있다)
    await loginAsAdminApi(page);
    const adminList = await (await page.request.get('/qa')).text();
    const adminDetail = await (await page.request.get(`/qa/${failed.questionId}`)).text();
    for (const needle of [
      '— 색인 중 (질문 불가)',
      '생성 중인 질문 보기',
      ECO_BM.name,
      'qa-ask-form',
      `/qa/${pending.questionId}`,
    ]) {
      expect(adminList, `관리자 /qa HTML 에 "${needle}" 가 없습니다`).toContain(needle);
    }
    for (const needle of [QA_ADMIN_ERROR_CODE, errorLabel, tokensComma, 'qa-admin-details']) {
      expect(adminDetail, `관리자 /qa/{id} HTML 에 "${needle}" 가 없습니다`).toContain(needle);
    }
  });

  test('방문자 상세 화면에는 진단 정보 영역이 없고 관리자에게는 있다', async ({ page }) => {
    const report = await seedQaReport(db);
    const failed = await seedQaQuestion(db, {
      reportId: report.reportId,
      question: '실패 질문',
      status: 'failed',
      errorClass: QA_ADMIN_ERROR_CODE,
      inputTokens: QA_ADMIN_INPUT_TOKENS,
    });
    await page.goto(`/qa/${failed.questionId}`);
    await expect(page.getByTestId('qa-status')).toHaveText(QA_STATUS_LABELS.failed);
    await expect(page.getByTestId('qa-admin-details')).toHaveCount(0);
    await expect(page.getByText(QA_ADMIN_ERROR_CODE)).toHaveCount(0);

    await loginAsAdminApi(page);
    await page.goto(`/qa/${failed.questionId}`);
    const details = page.getByTestId('qa-admin-details');
    await expect(details).toBeVisible();
    await expect(details).toContainText(QA_ERROR_LABELS.embedding_unavailable);
    await expect(details.locator('code')).toHaveText(QA_ADMIN_ERROR_CODE);
    await expect(details).toContainText(QA_ADMIN_INPUT_TOKENS.toLocaleString('ko-KR'));
  });
});

// ───────────────────────────── M4-4 질문 폼 상태 ─────────────────────────────

test.describe('M4-4 질문 폼 상태 (관리자)', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsAdminApi(page);
  });

  test('질문 불가 보고서는 상태와 함께 비활성 선택지이고 기본 선택은 질문 가능한 보고서', async ({
    page,
  }) => {
    await setActiveProvider(db, 'ollama');
    await addMember(db, ECO_BM.code); // 관심 회사이므로 "이전 관심 회사" 표시가 붙지 않는다
    const eco = await seedQaReport(db, {
      corpCode: ECO_BM.code,
      corpName: ECO_BM.name,
      indexStatus: 'indexing',
    });
    const lnf = await seedQaReport(db);
    const former = await seedQaReport(db, { corpCode: FORMER.code, corpName: FORMER.name });
    await page.goto('/qa');
    const select = ask.select(page);
    await expect(select).toBeVisible();
    const options = select.locator('option');
    await expect(options).toHaveCount(3);
    const notAskable = select.locator(`option[value="${eco.reportId}"]`);
    await expect(notAskable).toBeDisabled();
    await expect(notAskable).toHaveText(`${ECO_BM.name} 2025.12 — 색인 중 (질문 불가)`);
    await expect(select.locator(`option[value="${lnf.reportId}"]`)).toBeEnabled();
    await expect(select.locator(`option[value="${lnf.reportId}"]`)).toHaveText(
      `${LNF.name} 2025.12`,
    );
    await expect(select.locator(`option[value="${former.reportId}"]`)).toHaveText(
      `${FORMER.name} 2025.12 (이전 관심 회사)`,
    );
    await expect(select).toHaveValue(String(lnf.reportId));
    await expect(page.getByLabel('보고서')).toBeVisible();
  });

  test('질문 가능한 보고서가 없으면 제출이 비활성이고 이유를 보여 준다', async ({ page }) => {
    await setActiveProvider(db, 'ollama');
    await seedQaReport(db, { corpCode: ECO_BM.code, corpName: ECO_BM.name, indexStatus: 'queued' });
    await page.goto('/qa');
    await fillHydrated(ask.input(page), '질문 내용입니다');
    await expect(ask.submit(page)).toBeDisabled();
    await expect(page.getByTestId('qa-no-askable')).toContainText(
      '질의 가능한(색인 완료) 사업보고서가 없습니다',
    );
    await expect(page.getByTestId('qa-provider-disabled')).toHaveCount(0);
    await expect(page.getByTestId('qa-pending-notice')).toHaveCount(0);
  });

  test('보고서가 하나도 없으면 안내하고 제출이 비활성이다', async ({ page }) => {
    await setActiveProvider(db, 'ollama');
    await page.goto('/qa');
    await fillHydrated(ask.input(page), '질문 내용입니다');
    await expect(ask.submit(page)).toBeDisabled();
    await expect(page.getByTestId('qa-no-askable')).toContainText('질문할 사업보고서가 없습니다');
    await expect(ask.select(page)).toBeDisabled();
  });

  test('제공자가 꺼져 있으면(기본 none) 제출이 비활성이고 설정으로 가는 링크가 있다', async ({
    page,
  }) => {
    await seedQaReport(db);
    await page.goto('/qa');
    await fillHydrated(ask.input(page), '질문 내용입니다');
    await expect(ask.submit(page)).toBeDisabled();
    const notice = page.getByTestId('qa-provider-disabled');
    await expect(notice).toContainText('LLM 제공자가 꺼져 있어 질문할 수 없습니다');
    await expect(notice.getByRole('link', { name: '설정에서 제공자 선택' })).toHaveAttribute(
      'href',
      '/settings',
    );
    await expect(page.getByTestId('qa-no-askable')).toHaveCount(0);
  });

  test('대기 중 질문이 있으면 제출이 비활성이고 그 질문으로 가는 링크를 보여 준다', async ({
    page,
  }) => {
    await setActiveProvider(db, 'ollama');
    const report = await seedQaReport(db);
    const pending = await seedQaQuestion(db, {
      reportId: report.reportId,
      question: '대기 질문',
      status: 'queued',
    });
    await freezePolling(page);
    await page.goto('/qa');
    await fillHydrated(ask.input(page), '질문 내용입니다');
    await expect(ask.submit(page)).toBeDisabled();
    const notice = page.getByTestId('qa-pending-notice');
    await expect(notice).toContainText('답변을 생성 중인 질문이 있습니다');
    await expect(notice.getByRole('link', { name: '생성 중인 질문 보기' })).toHaveAttribute(
      'href',
      `/qa/${pending.questionId}`,
    );
  });

  test('글자 수는 공백을 정리한 뒤 센다: 500자 초과는 오류, 공백만 많으면 통과', async ({
    page,
  }) => {
    await setActiveProvider(db, 'ollama');
    await seedQaReport(db);
    await page.goto('/qa');
    const input = ask.input(page);
    const submit = ask.submit(page);
    await expect(ask.count(page)).toHaveText('0 / 500자');
    await expect(submit).toBeDisabled(); // 빈 질문

    await fillHydrated(input, '세 글자');
    await expect(ask.count(page)).toHaveText('4 / 500자'); // 가운데 공백 한 칸도 센다
    await expect(submit).toBeEnabled();
    await expect(input).not.toHaveAttribute('aria-invalid', 'true');

    await fillHydrated(input, '가'.repeat(500));
    await expect(ask.count(page)).toHaveText('500 / 500자');
    await expect(submit).toBeEnabled();
    await expect(page.getByTestId('qa-question-error')).toHaveCount(0);

    await fillHydrated(input, '가'.repeat(501));
    await expect(ask.count(page)).toHaveText('501 / 500자');
    await expect(submit).toBeDisabled();
    await expect(input).toHaveAttribute('aria-invalid', 'true');
    const error = page.getByTestId('qa-question-error');
    await expect(error).toHaveText('질문은 공백을 제외하고 1~500자여야 합니다.');
    // 입력란이 오류 문구와 글자 수를 설명으로 연결한다
    const describedBy = (await input.getAttribute('aria-describedby')) ?? '';
    expect(describedBy.split(' ')).toContain('qa-question-count');
    expect(describedBy.split(' ')).toContain((await error.getAttribute('id')) ?? 'none');

    // 정리하면 1자: 앞뒤·연속 공백은 세지 않는다
    await fillHydrated(input, `${' '.repeat(600)}a`);
    await expect(ask.count(page)).toHaveText('1 / 500자');
    await expect(submit).toBeEnabled();
    await expect(page.getByTestId('qa-question-error')).toHaveCount(0);

    // 공백만 입력하면 0자
    await fillHydrated(input, ' '.repeat(50));
    await expect(ask.count(page)).toHaveText('0 / 500자');
    await expect(submit).toBeDisabled();
  });

  test('일일 한도에 도달하면 경고만 하고 제출은 막지 않는다', async ({ page }) => {
    await setActiveProvider(db, 'ollama');
    await seedQaReport(db);
    await addQaLlmCalls(db, 49);
    await page.goto('/qa');
    await expect(page.getByTestId('qa-calls-today')).toHaveText('오늘 Q&A 호출 49 / 50');
    await expect(page.getByTestId('qa-cap-warning')).toHaveCount(0);

    await addQaLlmCalls(db, 1);
    await page.goto('/qa');
    await expect(page.getByTestId('qa-calls-today')).toHaveText('오늘 Q&A 호출 50 / 50');
    await expect(page.getByTestId('qa-cap-warning')).toContainText(
      '오늘 Q&A 호출 한도에 도달했습니다',
    );
    await fillHydrated(ask.input(page), '질문 내용입니다');
    await expect(ask.submit(page)).toBeEnabled();
  });

  test('키보드: 보고서 → 질문 → 질문하기 순서로 이동한다', async ({ page }) => {
    await setActiveProvider(db, 'ollama');
    await seedQaReport(db);
    await page.goto('/qa');
    await waitForHydrated(ask.input(page));
    await ask.select(page).focus();
    await page.keyboard.press('Tab');
    await expect(ask.input(page)).toBeFocused();
    await fillHydrated(ask.input(page), '질문 내용입니다');
    await page.keyboard.press('Tab');
    await expect(ask.submit(page)).toBeFocused();
  });
});

// ───────────────────────────── M4-5 질문 등록 흐름 ─────────────────────────────

test.describe('M4-5 질문 등록 (관리자)', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsAdminApi(page);
    await setActiveProvider(db, 'ollama');
  });

  test('키보드만으로 질문하면 성공 대화상자, 큐에 질문 1건·작업 1건, 포커스는 생성 중인 질문 링크', async ({
    page,
  }) => {
    const report = await seedQaReport(db);
    await freezePolling(page);
    await page.goto('/qa');
    const raw = '  2025년   매출액은\n 얼마인가요?  ';
    await fillHydrated(ask.input(page), raw);
    await page.keyboard.press('Tab');
    await expect(ask.submit(page)).toBeFocused();
    await page.keyboard.press('Enter');

    await expectResultDialog(page, '완료', QA_ASK_SUCCESS_MESSAGE, {
      title: '질문 등록',
      focus: page.locator('#qa-pending-link'),
    });

    // DB: 정규화한 질문 1건(대기) + qa.answer 작업 1건
    const rows = (await db.execute(sql`SELECT id, report_id, question, status FROM qa_question`))
      .rows as Array<{
      id: number | string;
      report_id: number | string;
      question: string;
      status: string;
    }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.question).toBe(normalizeText(raw));
    expect(rows[0]!.question).toBe('2025년 매출액은 얼마인가요?');
    expect(rows[0]!.status).toBe('queued');
    expect(Number(rows[0]!.report_id)).toBe(report.reportId);
    expect(
      await qaScalar(db, sql`SELECT count(*)::int AS n FROM jobs WHERE queue = 'qa.answer'`),
    ).toBe(1);
    expect(
      await qaScalar(
        db,
        sql`SELECT count(*)::int AS n FROM admin_audit_log WHERE action = 'qa.ask'`,
      ),
    ).toBe(1);

    // 화면: 입력란이 비워지고, 이력 맨 위에 "답변 생성 중" 행이 생기고, 폼은 대기 안내로 바뀐다
    await expect(ask.input(page)).toHaveValue('');
    const top = page.getByTestId('qa-history-item').first();
    await expect(top).toContainText('2025년 매출액은 얼마인가요?');
    await expect(top.getByTestId('qa-history-status')).toHaveText('답변 생성 중');
    await expect(page.locator('#qa-pending-link')).toHaveAttribute('href', `/qa/${rows[0]!.id}`);
    await expect(ask.submit(page)).toBeDisabled();
  });

  test('연속 두 번 눌러도 질문은 1건만 등록된다', async ({ page }) => {
    await seedQaReport(db);
    await freezePolling(page);
    await page.goto('/qa');
    await fillHydrated(ask.input(page), '두 번 눌러도 한 건입니다');
    await ask.submit(page).dblclick();
    await expectResultDialog(page, '완료', QA_ASK_SUCCESS_MESSAGE, { focus: 'none' });
    await expect(page.getByTestId('qa-history-item')).toHaveCount(1);
    expect(await qaScalar(db, sql`SELECT count(*)::int AS n FROM qa_question`)).toBe(1);
    expect(
      await qaScalar(db, sql`SELECT count(*)::int AS n FROM jobs WHERE queue = 'qa.answer'`),
    ).toBe(1);
  });

  test('화면을 연 뒤 다른 질문이 먼저 등록되면 already_pending 오류를 보여 주고 폼을 갱신한다', async ({
    page,
  }) => {
    const report = await seedQaReport(db);
    await freezePolling(page);
    await page.goto('/qa');
    await fillHydrated(ask.input(page), '늦게 등록한 질문');
    await expect(ask.submit(page)).toBeEnabled();
    // 화면에는 보이지 않는 사이에 다른 질문이 대기 중이 된다
    const pending = await seedQaQuestion(db, {
      reportId: report.reportId,
      question: '먼저 등록된 질문',
      status: 'queued',
    });
    await ask.submit(page).click();
    await expectResultDialog(
      page,
      '오류',
      '답변을 생성 중인 질문이 있습니다. 완료된 뒤 다시 질문하세요.',
      { title: '질문 등록', focus: page.locator('#qa-ask-heading') },
    );
    // 새로고침으로 폼이 대기 안내 상태가 되고 새 질문은 만들어지지 않았다
    await expect(page.getByTestId('qa-pending-notice')).toBeVisible();
    await expect(page.locator('#qa-pending-link')).toHaveAttribute(
      'href',
      `/qa/${pending.questionId}`,
    );
    await expect(ask.submit(page)).toBeDisabled();
    expect(await qaScalar(db, sql`SELECT count(*)::int AS n FROM qa_question`)).toBe(1);
    expect(
      await qaScalar(db, sql`SELECT count(*)::int AS n FROM jobs WHERE queue = 'qa.answer'`),
    ).toBe(0);
    // 입력한 질문은 지워지지 않는다 (오류일 때는 다시 시도할 수 있다)
    await expect(ask.input(page)).toHaveValue('늦게 등록한 질문');
  });

  test('화면을 연 뒤 제공자가 꺼지면 llm_disabled 오류를 보여 주고 폼을 갱신한다', async ({
    page,
  }) => {
    await seedQaReport(db);
    await freezePolling(page);
    await page.goto('/qa');
    await fillHydrated(ask.input(page), '제공자가 꺼진 뒤 질문');
    await setActiveProvider(db, 'none');
    await ask.submit(page).click();
    await expectResultDialog(
      page,
      '오류',
      'LLM 제공자가 꺼져 있어 질문할 수 없습니다. 설정에서 제공자를 선택하세요.',
      { title: '질문 등록', focus: page.locator('#qa-ask-heading') },
    );
    await expect(page.getByTestId('qa-provider-disabled')).toBeVisible();
    await expect(ask.submit(page)).toBeDisabled();
    expect(await qaScalar(db, sql`SELECT count(*)::int AS n FROM qa_question`)).toBe(0);
  });

  test('화면을 연 뒤 보고서가 질의 불가가 되면 report_not_ready 오류를 보여 준다', async ({
    page,
  }) => {
    const report = await seedQaReport(db);
    await freezePolling(page);
    await page.goto('/qa');
    await fillHydrated(ask.input(page), '색인이 깨진 뒤 질문');
    await db.execute(
      sql`UPDATE report SET index_status = 'indexing' WHERE id = ${report.reportId}`,
    );
    await ask.submit(page).click();
    await expectResultDialog(page, '오류', '질의 가능한(색인 완료) 현재 사업보고서가 아닙니다.', {
      title: '질문 등록',
      focus: page.locator('#qa-ask-heading'),
    });
    await expect(page.getByTestId('qa-no-askable')).toBeVisible();
    await expect(ask.submit(page)).toBeDisabled();
    expect(await qaScalar(db, sql`SELECT count(*)::int AS n FROM qa_question`)).toBe(0);
  });
});

// ───────────────────────────── M4-6 대기 → 완료 (폴링) ─────────────────────────────

test.describe('M4-6 대기 중 질문의 자동 갱신', () => {
  test('상세: 새로고침 없이 10초 안에 완료로 바뀌고 낭독 영역 문구가 바뀐다', async ({ page }) => {
    const report = await seedQaReport(db);
    const q = await seedQaQuestion(db, {
      reportId: report.reportId,
      question: READY_QUESTION,
      status: 'queued',
    });
    await page.goto(`/qa/${q.questionId}`);
    const status = page.getByTestId('qa-status');
    const live = page.getByTestId('qa-live-status');
    await expect(status).toHaveText('답변 생성 중');
    await expect(status).toHaveAttribute('data-qa-status', 'queued');
    await expect(live).toHaveAttribute('aria-live', 'polite');
    await expect(live).toHaveAttribute('role', 'status');
    await expect(live).toHaveAttribute('aria-atomic', 'true');
    await expect(live).toHaveText('답변 생성 중');
    await expect(page.getByTestId('qa-pending-detail')).toBeVisible();
    await waitForHydrated(live);
    // 화면이 다시 로드되지 않았고 낭독 영역 노드가 그대로인지 확인하기 위한 표식
    await page.evaluate(() => {
      const w = window as unknown as { __marker: number; __live: Element | null };
      w.__marker = 1;
      w.__live = document.querySelector('[data-testid="qa-live-status"]');
    });

    await completeQaQuestion(db, q.questionId, {
      status: 'ready',
      statements: READY_STATEMENTS,
      partial: true,
    });
    await expect(status).toHaveText('답변 완료', { timeout: 10_000 });
    await expect(status).toHaveAttribute('data-qa-status', 'ready');
    await expect(page.getByTestId('qa-statement')).toHaveCount(2);
    await expect(page.getByTestId('qa-pending-detail')).toHaveCount(0);
    await expect(live).toHaveText('답변 상태: 답변 완료');
    const same = await page.evaluate(() => {
      const w = window as unknown as { __marker?: number; __live: Element | null };
      return {
        marker: w.__marker,
        sameNode:
          w.__live === document.querySelector('[data-testid="qa-live-status"]') &&
          w.__live?.isConnected === true,
      };
    });
    expect(same.marker, '전체 새로고침 없이 갱신').toBe(1);
    expect(same.sameNode, '낭독 영역 노드가 유지된다').toBe(true);

    // 끝난 뒤에는 폴링이 멈춘다
    await page.waitForLoadState('networkidle');
    const requests = collectRscRequests(page);
    await page.waitForTimeout(12_000);
    expect(requests.map((r) => r.url())).toEqual([]);
  });

  for (const outcome of [
    { name: 'no_evidence', result: { status: 'no_evidence' } as const },
    { name: 'failed', result: { status: 'failed' } as const },
    { name: 'validation_failed', result: { status: 'validation_failed' } as const },
    { name: 'cap_exceeded', result: { status: 'cap_exceeded' } as const },
  ]) {
    test(`상세: 대기 → ${outcome.name} 도 10초 안에 반영되고 방문자에게 관리자 값이 나오지 않는다`, async ({
      page,
    }) => {
      const report = await seedQaReport(db);
      const q = await seedQaQuestion(db, {
        reportId: report.reportId,
        question: '근거가 있을까요?',
        status: 'queued',
      });
      await page.goto(`/qa/${q.questionId}`);
      const status = page.getByTestId('qa-status');
      const live = page.getByTestId('qa-live-status');
      await expect(status).toHaveText('답변 생성 중');
      await waitForHydrated(live);
      await completeQaQuestion(db, q.questionId, outcome.result);
      const label = QA_STATUS_LABELS[outcome.name as keyof typeof QA_STATUS_LABELS];
      await expect(status).toHaveText(label, { timeout: 10_000 });
      await expect(live).toHaveText(`답변 상태: ${label}`);
      if (outcome.name === 'no_evidence') {
        await expect(page.getByTestId('qa-no-evidence')).toHaveText(QA_NO_EVIDENCE_MESSAGE);
      } else {
        await expect(page.getByTestId('qa-failure-detail')).toHaveText(
          QA_FAILURE_DETAIL[outcome.name as keyof typeof QA_FAILURE_DETAIL],
        );
      }
      await expect(page.getByTestId('qa-statement')).toHaveCount(0);
      await expect(page.getByTestId('qa-admin-details')).toHaveCount(0);
      await expect(page.getByText(QA_ADMIN_ERROR_CODE)).toHaveCount(0);
    });
  }

  test('이력: 대기 행이 새로고침 없이 완료로 바뀌고 낭독 영역이 알린다', async ({ page }) => {
    const report = await seedQaReport(db);
    const q = await seedQaQuestion(db, {
      reportId: report.reportId,
      question: READY_QUESTION,
      status: 'queued',
    });
    await page.goto('/qa');
    const row = page.locator(`[data-testid="qa-history-item"][data-question-id="${q.questionId}"]`);
    const live = page.getByTestId('qa-live-status');
    await expect(row.getByTestId('qa-history-status')).toHaveText('답변 생성 중');
    await expect(live).toHaveAttribute('aria-live', 'polite');
    await expect(live).toHaveText('답변을 생성 중인 질문이 있습니다');
    await waitForHydrated(live);
    await completeQaQuestion(db, q.questionId, { status: 'ready', statements: READY_STATEMENTS });
    await expect(row.getByTestId('qa-history-status')).toHaveText('답변 완료', { timeout: 10_000 });
    await expect(live).toHaveText('대기 중인 질문이 없습니다');
  });

  test('이력(관리자): 대기 질문이 끝나면 폼의 대기 안내가 사라지고 질문할 수 있다', async ({
    page,
  }) => {
    await loginAsAdminApi(page);
    await setActiveProvider(db, 'ollama');
    const report = await seedQaReport(db);
    const q = await seedQaQuestion(db, {
      reportId: report.reportId,
      question: READY_QUESTION,
      status: 'queued',
    });
    await page.goto('/qa');
    await expect(page.getByTestId('qa-pending-notice')).toBeVisible();
    await fillHydrated(ask.input(page), '다음 질문');
    await expect(ask.submit(page)).toBeDisabled();
    await completeQaQuestion(db, q.questionId, { status: 'no_evidence' });
    await expect(page.getByTestId('qa-pending-notice')).toHaveCount(0, { timeout: 10_000 });
    await expect(ask.submit(page)).toBeEnabled();
    // 입력 중이던 질문은 갱신으로 지워지지 않는다
    await expect(ask.input(page)).toHaveValue('다음 질문');
  });

  test('대기 중에는 5~10초 간격으로 다시 읽는다 (양성 대조)', async ({ page }) => {
    const report = await seedQaReport(db);
    const q = await seedQaQuestion(db, {
      reportId: report.reportId,
      question: READY_QUESTION,
      status: 'queued',
    });
    await page.goto(`/qa/${q.questionId}`);
    await waitForHydrated(page.getByTestId('qa-live-status'));
    const first = await page.waitForRequest(isRscRefresh, { timeout: 8_000 });
    expect(new URL(first.url()).pathname).toBe(`/qa/${q.questionId}`);
  });

  test('처음부터 끝난 화면은 다시 읽지 않고 낭독 영역이 비어 있다', async ({ page }) => {
    const report = await seedQaReport(db);
    const q = await seedReadyQuestion(report.reportId);
    await page.goto(`/qa/${q.questionId}`);
    await page.waitForLoadState('networkidle');
    await expect(page.getByTestId('qa-live-status')).toHaveText('');
    const requests = collectRscRequests(page);
    await page.waitForTimeout(12_000);
    expect(requests.map((r) => r.url())).toEqual([]);
  });

  test('탭이 숨겨진 동안은 다시 읽지 않고, 다시 보이면 한 번 읽는다', async ({ page }) => {
    const report = await seedQaReport(db);
    const q = await seedQaQuestion(db, {
      reportId: report.reportId,
      question: READY_QUESTION,
      status: 'queued',
    });
    await freezePolling(page);
    await page.goto(`/qa/${q.questionId}`);
    await waitForHydrated(page.getByTestId('qa-live-status'));
    await page.waitForLoadState('networkidle');
    const requests = collectRscRequests(page);
    await page.waitForTimeout(7_000); // 간격(5초)을 한 번 넘긴다
    expect(
      requests.map((r) => r.url()),
      '숨겨진 동안',
    ).toEqual([]);
    const seen = page.waitForRequest(isRscRefresh, { timeout: 3_000 });
    await page.evaluate(() => {
      (window as unknown as { __qaHidden: boolean }).__qaHidden = false;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await seen;
  });
});

// ───────────────────────────── M4-7, M4-8 답변 화면 ─────────────────────────────

test.describe('M4-7 답변 보기', () => {
  test('완료 답변: 라벨·부분 답변 안내·문장·숫자 경고·연속 인용 번호·메타·출처', async ({
    page,
  }) => {
    const report = await seedQaReport(db);
    const q = await seedReadyQuestion(report.reportId);
    await page.goto(`/qa/${q.questionId}`);

    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      `${LNF.name} 2025.12 사업보고서 질문`,
    );
    await expect(page.getByTestId('qa-question')).toHaveText(READY_QUESTION);
    await expect(page.getByTestId('qa-status')).toHaveText('답변 완료');
    await expect(page.getByTestId('qa-ai-label')).toHaveText(AI_ANSWER_LABEL);
    await expect(page.getByTestId('qa-partial-notice')).toHaveText(QA_PARTIAL_NOTICE);

    const statements = page.getByTestId('qa-statement');
    await expect(statements).toHaveCount(2);
    await expect(statements.nth(0)).toContainText(
      '2025년 매출액은 1,234억원이며 전년보다 12% 늘었습니다.',
    );
    await expect(statements.nth(1)).toContainText('니켈 가격은 톤당 2만 달러였습니다.');
    // 숫자 경고는 표시된 문장에만 있고 글자(경고 배지 + 문구)로 알린다
    await expect(page.getByTestId('qa-number-warning')).toHaveCount(1);
    await expect(statements.nth(0).getByTestId('qa-number-warning')).toHaveCount(0);
    const warning = statements.nth(1).getByTestId('qa-number-warning');
    await expect(warning).toContainText('경고');
    await expect(warning).toContainText(QA_NUMBER_WARNING_LABEL);

    // 인용 링크: 답변 전체에서 1부터 이어서 번호가 매겨진다
    const ids = q.citationIds.flat();
    expect(ids).toHaveLength(3);
    for (const [i, id] of ids.entries()) {
      const link = page.getByRole('link', { name: `인용 ${i + 1} 원문 보기` });
      await expect(link).toHaveAttribute('href', `/filings/${report.rceptNo}/source?cite=${id}`);
      await expect(link).toHaveAttribute('data-citation-id', String(id));
    }
    await expect(statements.nth(0).locator('q')).toHaveText([QUOTE_1, QUOTE_2]);
    await expect(statements.nth(1).locator('q')).toHaveText([QUOTE_3]);

    // 메타(제공자·모델·생성 시각 KST)와 출처
    await expect(page.getByTestId('qa-meta')).toHaveText(
      /^Ollama \(로컬\) · 모델 qwen3:8b · 생성 \d{4}-\d{2}-\d{2} \d{2}:\d{2} \(KST\)$/,
    );
    await expect(page.getByText('출처: 금융감독원 DART')).toBeVisible();
    await expect(page.getByRole('link', { name: '공시 상세' })).toHaveAttribute(
      'href',
      `/filings/${report.rceptNo}`,
    );
    await expect(page.getByRole('link', { name: '사업보고서 원문' })).toHaveAttribute(
      'href',
      `/filings/${report.rceptNo}/source`,
    );
    await expect(page.getByRole('link', { name: '← 질문 목록' })).toHaveAttribute('href', '/qa');
    await expect(page.getByTestId('qa-admin-details')).toHaveCount(0);
    await expect(page).toHaveTitle(new RegExp(`^질문 ${q.questionId}`));
  });

  test('일부 문장을 버리지 않은 답변에는 부분 답변 안내와 숫자 경고가 없다', async ({ page }) => {
    const report = await seedQaReport(db);
    const q = await seedQaQuestion(db, {
      reportId: report.reportId,
      question: '매출액은?',
      status: 'ready',
      statements: [
        { text: '매출액은 1,234억원입니다.', citations: [{ paraId: 'p00001', quote: QUOTE_1 }] },
      ],
    });
    await page.goto(`/qa/${q.questionId}`);
    await expect(page.getByTestId('qa-statement')).toHaveCount(1);
    await expect(page.getByTestId('qa-partial-notice')).toHaveCount(0);
    await expect(page.getByTestId('qa-number-warning')).toHaveCount(0);
    await expect(page.getByTestId('qa-ai-label')).toBeVisible();
  });
});

test.describe('M4-8 답변 없는 상태', () => {
  test('근거를 찾지 못함: 고정 안내만 있고 답변 문장·AI 라벨이 없다', async ({ page }) => {
    const report = await seedQaReport(db);
    const q = await seedQaQuestion(db, {
      reportId: report.reportId,
      question: '임원 보수 한도는?',
      status: 'no_evidence',
      errorClass: 'model_no_evidence',
    });
    await page.goto(`/qa/${q.questionId}`);
    await expect(page.getByTestId('qa-status')).toHaveText(QA_STATUS_LABELS.no_evidence);
    await expect(page.getByTestId('qa-no-evidence')).toHaveText(QA_NO_EVIDENCE_MESSAGE);
    await expect(page.getByTestId('qa-statement')).toHaveCount(0);
    await expect(page.getByTestId('qa-ai-label')).toHaveCount(0);
    await expect(page.getByTestId('qa-meta')).toHaveCount(0);
  });

  for (const status of ['validation_failed', 'cap_exceeded', 'failed'] as const) {
    test(`${status}: 상태 라벨과 고정 설명, 답변 문장 없음, 방문자에게 오류 코드 없음`, async ({
      page,
    }) => {
      const report = await seedQaReport(db);
      const q = await seedQaQuestion(db, {
        reportId: report.reportId,
        question: '실패하는 질문',
        status,
        errorClass:
          status === 'failed'
            ? QA_ADMIN_ERROR_CODE
            : status === 'validation_failed'
              ? 'schema_mismatch'
              : null,
      });
      await page.goto(`/qa/${q.questionId}`);
      await expect(page.getByTestId('qa-status')).toHaveText(QA_STATUS_LABELS[status]);
      await expect(page.getByTestId('qa-failure-detail')).toHaveText(QA_FAILURE_DETAIL[status]);
      await expect(page.getByTestId('qa-statement')).toHaveCount(0);
      await expect(page.getByTestId('qa-ai-label')).toHaveCount(0);
      await expect(page.getByTestId('qa-admin-details')).toHaveCount(0);
      await expect(page.getByText('schema_mismatch')).toHaveCount(0);
      await expect(page.getByText(QA_ADMIN_ERROR_CODE)).toHaveCount(0);

      // 관리자에게는 진단 정보가 있다
      await loginAsAdminApi(page);
      await page.goto(`/qa/${q.questionId}`);
      const details = page.getByTestId('qa-admin-details');
      if (status === 'cap_exceeded') {
        await expect(details).toContainText('없음'); // 오류 코드 없음
      } else {
        const code = status === 'failed' ? QA_ADMIN_ERROR_CODE : 'schema_mismatch';
        await expect(details.locator('code')).toHaveText(code);
      }
    });
  }

  test('관리자 진단 정보: 완료 답변에도 토큰·발췌 수·버린 문장 수를 보여 준다', async ({
    page,
  }) => {
    await loginAsAdminApi(page);
    const report = await seedQaReport(db);
    const q = await seedReadyQuestion(report.reportId);
    await page.goto(`/qa/${q.questionId}`);
    const details = page.getByTestId('qa-admin-details');
    await expect(details).toContainText('입력/출력 토큰');
    await expect(details).toContainText(QA_ADMIN_INPUT_TOKENS.toLocaleString('ko-KR'));
    await expect(details).toContainText('사용한 발췌 수');
    await expect(details).toContainText('버린 문장/인용');
    await expect(details).toContainText('1 / 0'); // droppedStatements 1, droppedCitations 0
    await expect(details).toContainText('(KST)');
  });
});

// ───────────────────────────── M4-9 뷰어 ─────────────────────────────

test.describe('M4-9 인용 → 원문 뷰어', () => {
  test('인용 링크를 누르면 인용 구절 하나만 mark 로 표시되고 포커스가 간다', async ({ page }) => {
    const report = await seedQaReport(db);
    const q = await seedReadyQuestion(report.reportId);
    await page.goto(`/qa/${q.questionId}`);
    const first = q.citationIds[0]![0]!;
    await page.getByRole('link', { name: '인용 1 원문 보기' }).click();
    await expect(page).toHaveURL(new RegExp(`/filings/${report.rceptNo}/source\\?cite=${first}$`));
    await expect(page.getByTestId('source-viewer')).toBeVisible();
    const mark = page.getByTestId('source-highlight');
    await expect(mark).toHaveCount(1);
    await expect(mark).toHaveText(QUOTE_1);
    await expect(mark).toBeInViewport();
    await expect(mark).toBeFocused();
    expect(await page.evaluate(() => document.activeElement?.id)).toBe('quote');
    expect(await mark.evaluate((el) => el.parentElement?.getAttribute('data-para-id'))).toBe(
      'p00001',
    );
  });

  test('키보드: 세 번째 인용 링크에서 Enter 로 열면 그 구절이 강조된다', async ({ page }) => {
    const report = await seedQaReport(db);
    const q = await seedReadyQuestion(report.reportId);
    await page.goto(`/qa/${q.questionId}`);
    const link = page.getByRole('link', { name: '인용 3 원문 보기' });
    await link.focus();
    await expect(link).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`cite=${q.citationIds[1]![0]}$`));
    await expect(page.getByTestId('source-highlight')).toHaveText(QUOTE_3);
    await expect(page.getByTestId('source-highlight')).toBeFocused();
  });

  test('다른 공시의 접수번호에 Q&A 인용 ID 를 붙이면 강조 없이 문서만 보여 주고 오류가 아니다', async ({
    page,
  }) => {
    const report = await seedQaReport(db);
    const other = await seedQaReport(db, {
      corpCode: ECO_BM.code,
      corpName: ECO_BM.name,
      fiscalPeriod: '2024.12',
    });
    const q = await seedReadyQuestion(report.reportId);
    const citationId = q.citationIds[0]![0]!;
    const res = await page.goto(`/filings/${other.rceptNo}/source?cite=${citationId}`);
    expect(res!.status()).toBe(200);
    await expect(page.getByTestId('source-viewer')).toBeVisible();
    await expect(page.getByTestId('source-highlight')).toHaveCount(0);
    // 올바른 접수번호에서는 강조된다 (대조)
    await page.goto(`/filings/${report.rceptNo}/source?cite=${citationId}`);
    await expect(page.getByTestId('source-highlight')).toHaveCount(1);
  });
});

// ───────────────────────────── M4-10 삭제 ─────────────────────────────

test.describe('M4-10 질문 삭제 (관리자)', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsAdminApi(page);
    await freezePolling(page);
  });

  const deleteBtn = (page: Page, id: number) =>
    page.getByRole('button', { name: `삭제 질문 ${id}`, exact: true });

  test('완료 질문: 2단계 확인 → 성공 대화상자, 행·답변·인용 삭제, llm_call 은 남고 포커스는 이력 제목', async ({
    page,
  }) => {
    const report = await seedQaReport(db);
    const q = await seedReadyQuestion(report.reportId);
    const keep = await seedQaQuestion(db, {
      reportId: report.reportId,
      question: '남는 질문',
      status: 'failed',
    });
    const calls = await qaScalar(db, sql`SELECT count(*)::int AS n FROM llm_call`);
    expect(calls).toBeGreaterThan(0);
    expect(
      await qaScalar(
        db,
        sql`SELECT count(*)::int AS n FROM citation WHERE owner_type = 'qa_answer'`,
      ),
    ).toBe(3);

    await page.goto('/qa');
    await waitForHydrated(deleteBtn(page, q.questionId));
    await deleteBtn(page, q.questionId).click();
    // 확인 단계: 삭제 확인 / 취소, 안전한 취소에 포커스
    const confirm = page.getByRole('button', { name: `삭제 확인 질문 ${q.questionId}` });
    const cancel = page.getByRole('button', { name: `취소 질문 ${q.questionId} 삭제` });
    await expect(confirm).toBeVisible();
    await expect(cancel).toBeFocused();
    // 이 단계에서는 아직 지워지지 않았다
    expect(
      await qaScalar(
        db,
        sql`SELECT count(*)::int AS n FROM qa_question WHERE id = ${q.questionId}`,
      ),
    ).toBe(1);
    await confirm.click();

    await expectResultDialog(page, '완료', QA_DELETE_SUCCESS_MESSAGE, {
      title: '질문 삭제',
      focus: page.locator('#qa-history-heading'),
    });
    await expect(
      page.locator(`[data-testid="qa-history-item"][data-question-id="${q.questionId}"]`),
    ).toHaveCount(0);
    await expect(page.getByTestId('qa-history-item')).toHaveCount(1);
    expect(
      await qaScalar(
        db,
        sql`SELECT count(*)::int AS n FROM qa_question WHERE id = ${q.questionId}`,
      ),
    ).toBe(0);
    expect(await qaScalar(db, sql`SELECT count(*)::int AS n FROM qa_answer`)).toBe(0);
    expect(
      await qaScalar(
        db,
        sql`SELECT count(*)::int AS n FROM citation WHERE owner_type = 'qa_answer'`,
      ),
    ).toBe(0);
    expect(await qaScalar(db, sql`SELECT count(*)::int AS n FROM llm_call`)).toBe(calls);
    expect(
      await qaScalar(
        db,
        sql`SELECT count(*)::int AS n FROM qa_question WHERE id = ${keep.questionId}`,
      ),
    ).toBe(1);
    // 삭제한 질문의 상세는 404
    expect((await page.goto(`/qa/${q.questionId}`))!.status()).toBe(404);
  });

  test('대기(queued) 질문도 삭제할 수 있다', async ({ page }) => {
    const report = await seedQaReport(db);
    const q = await seedQaQuestion(db, {
      reportId: report.reportId,
      question: '대기 질문',
      status: 'queued',
    });
    await page.goto('/qa');
    await waitForHydrated(deleteBtn(page, q.questionId));
    await deleteBtn(page, q.questionId).click();
    await page.getByRole('button', { name: `삭제 확인 질문 ${q.questionId}` }).click();
    await expectResultDialog(page, '완료', QA_DELETE_SUCCESS_MESSAGE, {
      focus: page.locator('#qa-history-heading'),
    });
    expect(await qaScalar(db, sql`SELECT count(*)::int AS n FROM qa_question`)).toBe(0);
    await expect(page.getByText('아직 질문이 없습니다')).toBeVisible();
  });

  test('취소하면 삭제 버튼으로 돌아가고 포커스가 유지되며 아무것도 지워지지 않는다', async ({
    page,
  }) => {
    const report = await seedQaReport(db);
    const q = await seedReadyQuestion(report.reportId);
    await page.goto('/qa');
    await waitForHydrated(deleteBtn(page, q.questionId));
    await deleteBtn(page, q.questionId).click();
    await page.getByRole('button', { name: `취소 질문 ${q.questionId} 삭제` }).click();
    await expect(deleteBtn(page, q.questionId)).toBeFocused();
    await expect(page.getByRole('button', { name: /^삭제 확인/ })).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await qaScalar(db, sql`SELECT count(*)::int AS n FROM qa_question`)).toBe(1);
  });

  test('키보드만으로 삭제한다: Enter 로 확인 단계, Tab 으로 삭제 확인, Enter', async ({ page }) => {
    const report = await seedQaReport(db);
    const q = await seedReadyQuestion(report.reportId);
    await page.goto('/qa');
    await waitForHydrated(deleteBtn(page, q.questionId));
    await deleteBtn(page, q.questionId).focus();
    await page.keyboard.press('Enter');
    await expect(
      page.getByRole('button', { name: `취소 질문 ${q.questionId} 삭제` }),
    ).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(
      page.getByRole('button', { name: `삭제 확인 질문 ${q.questionId}` }),
    ).toBeFocused();
    await page.keyboard.press('Enter');
    await expectResultDialog(page, '완료', QA_DELETE_SUCCESS_MESSAGE, {
      focus: page.locator('#qa-history-heading'),
    });
    expect(await qaScalar(db, sql`SELECT count(*)::int AS n FROM qa_question`)).toBe(0);
  });

  test('화면을 연 뒤 질문이 생성 중이 되면 삭제가 409 오류 대화상자로 막히고 행은 남는다', async ({
    page,
  }) => {
    const report = await seedQaReport(db);
    const q = await seedQaQuestion(db, {
      reportId: report.reportId,
      question: '곧 생성이 시작되는 질문',
      status: 'queued',
    });
    await page.goto('/qa');
    await waitForHydrated(deleteBtn(page, q.questionId));
    await deleteBtn(page, q.questionId).click();
    const confirm = page.getByRole('button', { name: `삭제 확인 질문 ${q.questionId}` });
    await expect(confirm).toBeVisible();
    // 확인하기 전에 워커가 생성을 시작했다
    await setQaStatus(db, q.questionId, 'generating');
    await confirm.click();
    await expectResultDialog(
      page,
      '오류',
      '답변을 생성 중인 질문은 삭제할 수 없습니다. 완료된 뒤 삭제하세요.',
      { title: '질문 삭제', focus: page.locator('#qa-history-heading') },
    );
    expect(await qaScalar(db, sql`SELECT count(*)::int AS n FROM qa_question`)).toBe(1);
    // 새로고침 뒤 생성 중인 행에는 삭제 버튼이 없다
    const row = page.locator(`[data-testid="qa-history-item"][data-question-id="${q.questionId}"]`);
    await expect(row).toBeVisible();
    await expect(row.getByTestId('qa-delete')).toHaveCount(0);
    await expect(row.getByTestId('qa-delete-confirm')).toHaveCount(0);
  });

  test('이미 다른 곳에서 지운 질문은 404 오류 대화상자를 보이고 목록이 갱신된다', async ({
    page,
  }) => {
    const report = await seedQaReport(db);
    const q = await seedReadyQuestion(report.reportId);
    await page.goto('/qa');
    await waitForHydrated(deleteBtn(page, q.questionId));
    await deleteBtn(page, q.questionId).click();
    await db.execute(sql`DELETE FROM qa_question WHERE id = ${q.questionId}`);
    await page.getByRole('button', { name: `삭제 확인 질문 ${q.questionId}` }).click();
    await expectResultDialog(page, '오류', '질문을 찾을 수 없습니다.', {
      focus: page.locator('#qa-history-heading'),
    });
    await expect(page.getByTestId('qa-history-item')).toHaveCount(0);
  });

  test('2쪽의 마지막 행을 지워도 결과 대화상자가 남고 포커스는 이력 제목, 빈 쪽 안내와 첫 페이지 링크가 보인다', async ({
    page,
  }) => {
    const report = await seedQaReport(db);
    // 종료된 질문 21건: 1쪽 20건 + 2쪽 1건 (가장 오래된 질문)
    const ids: number[] = [];
    for (let i = 1; i <= 21; i++) {
      const q = await seedQaQuestion(db, {
        reportId: report.reportId,
        question: `쪽 이동 질문 ${i}`,
        status: 'failed',
        errorClass: QA_ADMIN_ERROR_CODE,
      });
      ids.push(q.questionId);
    }
    const last = ids[0]!;

    await page.goto('/qa?page=2');
    const rows = page.getByTestId('qa-history-item');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toHaveAttribute('data-question-id', String(last));
    await waitForHydrated(deleteBtn(page, last));
    await deleteBtn(page, last).click();
    await page.getByRole('button', { name: `삭제 확인 질문 ${last}` }).click();

    await expectResultDialog(page, '완료', QA_DELETE_SUCCESS_MESSAGE, {
      title: '질문 삭제',
      focus: page.locator('#qa-history-heading'),
    });
    // 같은 쪽에 머물며 빈 쪽 안내를 보인다 (자동 이동 없음)
    await expect(page).toHaveURL(/\/qa\?page=2$/);
    await expect(rows).toHaveCount(0);
    await expect(page.getByText('이 페이지에 질문이 없습니다')).toBeVisible();
    expect(
      await qaScalar(db, sql`SELECT count(*)::int AS n FROM qa_question WHERE id = ${last}`),
    ).toBe(0);
    expect(await qaScalar(db, sql`SELECT count(*)::int AS n FROM qa_question`)).toBe(20);

    // 안내의 링크로 첫 페이지로 이동하면 남은 20건이 보인다
    await page.getByRole('link', { name: '첫 페이지로 이동' }).click();
    await expect(page).toHaveURL(/\/qa$/);
    await expect(rows).toHaveCount(20);
  });

  test('생성 중(generating) 질문 행에는 처음부터 삭제 버튼이 없다', async ({ page }) => {
    const report = await seedQaReport(db);
    const q = await seedQaQuestion(db, {
      reportId: report.reportId,
      question: '생성 중 질문',
      status: 'generating',
    });
    await page.goto('/qa');
    const row = page.locator(`[data-testid="qa-history-item"][data-question-id="${q.questionId}"]`);
    await expect(row).toBeVisible();
    await expect(row.getByTestId('qa-history-status')).toHaveText('답변 생성 중');
    await expect(row.getByTestId('qa-delete')).toHaveCount(0);
  });
});

// ───────────────────────────── M4-12 화면별 접근성 ─────────────────────────────

test.describe('M4-12 접근성 (질문 폼 상태별)', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsAdminApi(page);
    await freezePolling(page);
  });

  test('제공자 꺼짐 / 질문 가능 보고서 없음 / 정상 / 500자 초과 / 한도 경고 상태에 axe 위반이 없다', async ({
    page,
  }) => {
    // 제공자 꺼짐 (기본 none) + 질문 가능 보고서 + 질문 불가 보고서
    await seedQaReport(db);
    await seedQaReport(db, { corpCode: ECO_BM.code, corpName: ECO_BM.name, indexStatus: 'failed' });
    await page.goto('/qa');
    await expect(page.getByTestId('qa-provider-disabled')).toBeVisible();
    await expectNoSeriousAxe(page, '[Q&A 폼 / 제공자 꺼짐]');

    // 정상 (제공자 켬) + 500자 초과 오류 + 한도 경고
    await setActiveProvider(db, 'ollama');
    await addQaLlmCalls(db, 50);
    await page.goto('/qa');
    await expect(ask.submit(page)).toBeDisabled();
    await expectNoSeriousAxe(page, '[Q&A 폼 / 정상 + 한도 경고]');
    await fillHydrated(ask.input(page), '가'.repeat(501));
    await expect(page.getByTestId('qa-question-error')).toBeVisible();
    await expectNoSeriousAxe(page, '[Q&A 폼 / 500자 초과]');

    // 질문 가능 보고서 없음
    await resetStatusData(db); // 관리자 세션도 비워지므로 다시 로그인한다
    await resetQaData(db);
    await addMember(db, LNF.code);
    await setActiveProvider(db, 'ollama');
    await seedQaReport(db, { indexStatus: 'indexing' });
    await loginAsAdminApi(page);
    await page.goto('/qa');
    await expect(page.getByTestId('qa-no-askable')).toBeVisible();
    await expectNoSeriousAxe(page, '[Q&A 폼 / 질문 가능 보고서 없음]');
  });

  test('대기 안내와 결과 대화상자(성공)가 열린 상태에 axe 위반이 없다', async ({ page }) => {
    await setActiveProvider(db, 'ollama');
    await seedQaReport(db);
    await page.goto('/qa');
    await fillHydrated(ask.input(page), '접근성 점검용 질문');
    await ask.submit(page).click();
    const dialog = page.getByRole('dialog', { name: /^완료/ });
    await expect(dialog).toBeVisible();
    await expectNoSeriousAxe(page, '[Q&A 성공 대화상자]');
    await dialog.getByRole('button', { name: '확인' }).click();
    await expect(page.getByTestId('qa-pending-notice')).toBeVisible();
    await expectNoSeriousAxe(page, '[Q&A 폼 / 대기 안내]');
  });

  test('삭제 확인 단계와 삭제 결과 대화상자에 axe 위반이 없다', async ({ page }) => {
    const report = await seedQaReport(db);
    const q = await seedReadyQuestion(report.reportId);
    // 대화상자 접근성만 점검한다: 남는 행을 하나 더 둔다 (마지막 행 삭제 동작은 M4-10 의 별도 테스트가 검증한다)
    await seedQaQuestion(db, {
      reportId: report.reportId,
      question: '남는 질문',
      status: 'failed',
    });
    await page.goto('/qa');
    const del = page.getByRole('button', { name: `삭제 질문 ${q.questionId}`, exact: true });
    await waitForHydrated(del);
    await del.click();
    await expect(
      page.getByRole('button', { name: `삭제 확인 질문 ${q.questionId}` }),
    ).toBeVisible();
    await expectNoSeriousAxe(page, '[Q&A 삭제 확인 단계]');
    await page.getByRole('button', { name: `삭제 확인 질문 ${q.questionId}` }).click();
    await expect(page.getByRole('dialog', { name: /^완료/ })).toBeVisible();
    await expectNoSeriousAxe(page, '[Q&A 삭제 결과 대화상자]');
  });

  test('상세 화면의 제목 단계가 건너뛰지 않는다 (방문자·관리자)', async ({ page }) => {
    const report = await seedQaReport(db);
    const q = await seedReadyQuestion(report.reportId);
    for (const audience of ['visitor', 'admin'] as const) {
      await becomeVisitor(page);
      if (audience === 'admin') await loginAsAdminApi(page);
      for (const path of ['/qa', `/qa/${q.questionId}`]) {
        await page.goto(path);
        const levels = await page.evaluate(() =>
          Array.from(document.querySelectorAll('main h1, main h2, main h3, main h4')).map((h) =>
            Number(h.tagName[1]),
          ),
        );
        expect(levels[0], `${audience} ${path}`).toBe(1);
        for (let i = 1; i < levels.length; i++) {
          expect(
            levels[i]! - levels[i - 1]!,
            `${audience} ${path} 제목 ${levels.join(',')}`,
          ).toBeLessThanOrEqual(1);
        }
      }
    }
  });
});

// 상태 화면 E2E.
// - M4: Slack 전송 섹션(워커 보고, 상태별 건수, 결과 불명·실패 최근 항목). M6(ADR-047)부터 최근 항목은 관리자 전용이라
//   그 검증은 관리자로 로그인해서 한다.
// - M6: 방문자 비공개(HTML + RSC 페이로드 grep), 관리 작업(지금 폴링·중단 해제), 문서·요약 집계, ZIP 보관 총량,
//   수집 오류 한국어 라벨, poll_stale 배너와 공개 범위.
// 데이터는 테스트 DB 에 직접 시드한다 (워커·Slack 없음, 실제 외부 호출 없음). 1280 / 375 프로젝트에서 모두 실행된다.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { createTestDb } from '../support/db';
import { addAlert, addDelivery, resetAlertData, setSlackReport } from './support/alerts-data';
import { becomeVisitor, expectNoHorizontalScroll, loginAsAdminApi } from './support/audit';
import { LNF, POSCO, addMember, rno } from './support/feed-data';
import {
  auditActions,
  clearHaltRow,
  emptyWorkspace,
  haltRowExists,
  jobCount,
  REPORT_ERROR_SENTINEL,
  REPORT_STATUS_LIST,
  resetStatusData,
  seedMembers,
  seedPipelineCounts,
  seedReportCounts,
  setHalt,
  setPollState,
} from './support/status-data';
import { expectResultDialog } from './support/ui';

const { db, close } = createTestDb({ max: 2 });

test.afterAll(async () => {
  await resetStatusData(db);
  await resetAlertData(db);
  await close();
});

const MIN = 60_000;
const ago = (m: number) => new Date(Date.now() - m * MIN);
const section = (page: Page) => page.getByRole('region', { name: 'Slack 전송' });
const count = (page: Page, key: string) => page.getByTestId(`slack-count-${key}`);

async function seedAlerts(n: number) {
  const out: number[] = [];
  for (let i = 1; i <= n; i++) {
    out.push(
      await addAlert(db, {
        rceptNo: rno('2026-02-10', i),
        corpCode: i % 2 ? LNF.code : POSCO.code,
        corpName: i % 2 ? LNF.name : POSCO.name,
        reportNm: i % 2 ? '주요사항보고서(유상증자결정)' : '주요사항보고서(회사합병결정)',
        rceptDt: '2026-02-10',
        createdAt: ago(100 - i),
      }),
    );
  }
  return out;
}

test.beforeEach(async () => {
  await resetStatusData(db);
  await addMember(db, LNF.code);
  await addMember(db, POSCO.code);
});

test('워커 보고가 없으면 "워커 보고 없음", 모든 상태 건수는 0건이고 문제 항목이 없다는 안내가 보인다 (관리자)', async ({
  page,
}) => {
  await loginAsAdminApi(page); // M6: 최근 문제 항목 영역은 관리자에게만 보인다
  await page.goto('/status');
  await expect(page.getByRole('heading', { name: 'Slack 전송', level: 2 })).toBeVisible();
  await expect(section(page).getByText('워커 보고 없음')).toBeVisible();
  await expect(section(page)).toContainText('워커 보고: 없음');
  for (const key of ['pending', 'sending', 'sent', 'failed', 'unknown', 'skipped']) {
    await expect(count(page, key)).toContainText('0건');
  }
  await expect(section(page).getByText('결과 불명이나 실패한 전송이 없습니다.')).toBeVisible();
  await expect(page.getByTestId('slack-issue')).toHaveCount(0);
});

test('워커가 사용 중으로 보고하면 "사용 중" 과 보고 시각(KST)이 보인다', async ({ page }) => {
  await setSlackReport(db, { enabled: true });
  await page.goto('/status');
  await expect(section(page).getByText('사용 중', { exact: true })).toBeVisible();
  await expect(section(page)).toContainText('(KST)');
  await expect(section(page)).not.toContainText('워커 보고 없음');
});

test('웹훅 미설정으로 보고하면 "사용 안 함 (Slack 미설정)" 이고 전역 배너는 없다', async ({
  page,
}) => {
  await setSlackReport(db, { enabled: false });
  await page.goto('/status');
  await expect(section(page).getByText('사용 안 함 (Slack 미설정)')).toBeVisible();
  // 전역 배너에는 Slack 안내가 없다 (Slack 은 선택 기능이라 상태 화면에서만 표시)
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '알림함', level: 1 })).toBeVisible();
  await expect(page.locator('body')).not.toContainText('Slack');
});

test('상태별 건수를 한국어 라벨로 보여 주고 결과 불명은 재전송하지 않는다는 안내가 있다', async ({
  page,
}) => {
  await setSlackReport(db, { enabled: true });
  const a = await seedAlerts(10);
  const plan: Array<[number, Parameters<typeof addDelivery>[2]]> = [
    [a[0]!, { status: 'sent' }],
    [a[1]!, { status: 'sent' }],
    [a[2]!, { status: 'sent' }],
    [a[3]!, { status: 'pending', attempts: 0 }],
    [a[4]!, { status: 'sending' }],
    [a[5]!, { status: 'failed', lastError: 'http_404:no_service' }],
    [a[6]!, { status: 'unknown', lastError: 'timeout' }],
    [a[7]!, { status: 'unknown', lastError: 'network:ECONNRESET' }],
    [a[8]!, { status: 'skipped', lastError: 'webhook_unset', attempts: 0 }],
  ];
  for (const [id, o] of plan) await addDelivery(db, id, o);
  await page.goto('/status');
  await expect(count(page, 'sent')).toContainText('전송됨');
  await expect(count(page, 'sent')).toContainText('3건');
  await expect(count(page, 'pending')).toContainText('대기');
  await expect(count(page, 'pending')).toContainText('1건');
  await expect(count(page, 'sending')).toContainText('전송 중');
  await expect(count(page, 'failed')).toContainText('실패');
  await expect(count(page, 'failed')).toContainText('1건');
  await expect(count(page, 'unknown')).toContainText('결과 불명(재전송 안 함)');
  await expect(count(page, 'unknown')).toContainText('2건');
  await expect(count(page, 'skipped')).toContainText('건너뜀(Slack 미설정)');
  await expect(section(page)).toContainText(
    '결과 불명은 중복 전송을 막기 위해 다시 보내지 않습니다.',
  );
});

test('결과 불명·실패 최근 항목: 상태·회사·상세 링크·오류 문구·시각, 정상 전송은 나오지 않는다 (관리자)', async ({
  page,
}) => {
  await loginAsAdminApi(page);
  await setSlackReport(db, { enabled: true });
  const a = await seedAlerts(4);
  await addDelivery(db, a[0]!, { status: 'sent', updatedAt: ago(1) });
  await addDelivery(db, a[1]!, {
    status: 'failed',
    lastError: 'http_404:no_service',
    updatedAt: ago(30),
  });
  await addDelivery(db, a[2]!, { status: 'unknown', lastError: 'timeout', updatedAt: ago(5) });
  await addDelivery(db, a[3]!, {
    status: 'skipped',
    lastError: 'webhook_unset',
    updatedAt: ago(2),
  });
  await page.goto('/status');
  const issues = page.getByTestId('slack-issue');
  await expect(issues).toHaveCount(2);
  // 최근 순: unknown(5분 전) → failed(30분 전)
  await expect(issues.nth(0)).toContainText('결과 불명(재전송 안 함)');
  await expect(issues.nth(0)).toContainText('응답 시간 초과(전송 여부 불명)');
  await expect(issues.nth(0)).toContainText('(KST)');
  await expect(issues.nth(1)).toContainText('실패');
  await expect(issues.nth(1)).toContainText('Slack 응답 오류 (HTTP 404, no_service)');
  // 보고서명 링크는 공시 상세로
  const link = issues.nth(0).getByRole('link');
  await expect(link).toHaveAttribute('href', `/filings/${rno('2026-02-10', 3)}`);
  await link.click();
  await expect(page).toHaveURL(new RegExp(`/filings/${rno('2026-02-10', 3)}$`));
  await expect(page.getByTestId('filing-detail')).toBeVisible();
});

test('최근 항목은 10건까지만 보인다 (관리자)', async ({ page }) => {
  await loginAsAdminApi(page);
  await setSlackReport(db, { enabled: true });
  const a = await seedAlerts(13);
  for (let i = 0; i < a.length; i++) {
    await addDelivery(db, a[i]!, {
      status: i % 2 ? 'failed' : 'unknown',
      lastError: 'timeout',
      updatedAt: ago(200 - i),
    });
  }
  await page.goto('/status');
  await expect(page.getByTestId('slack-issue')).toHaveCount(10);
  await expect(count(page, 'unknown')).toContainText('7건');
  await expect(count(page, 'failed')).toContainText('6건');
});

test('웹훅 URL·비밀 값이 화면 어디에도 없다', async ({ page }) => {
  await setSlackReport(db, { enabled: true });
  const a = await seedAlerts(1);
  await addDelivery(db, a[0]!, { status: 'unknown', lastError: 'network:UNKNOWN' });
  const html = await (await page.request.get('/status')).text();
  expect(html).not.toContain('hooks.slack.com');
  expect(html).not.toContain('/services/T');
});

test('가로 스크롤이 없고 axe 심각·치명 위반이 없다', async ({ page }) => {
  await setSlackReport(db, { enabled: true });
  const a = await seedAlerts(3);
  await addDelivery(db, a[0]!, { status: 'unknown', lastError: 'timeout' });
  await addDelivery(db, a[1]!, { status: 'failed', lastError: 'http_404:no_service' });
  await page.goto('/status');
  await expect(section(page)).toBeVisible();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  const results = await new AxeBuilder({ page }).analyze();
  const serious = results.violations.filter(
    (v) => v.impact === 'serious' || v.impact === 'critical',
  );
  expect(
    serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
  ).toEqual([]);
});

// ---------------------------------------------------------------------------------------------------------
// M6: 방문자 비공개 (ADR-047) — 서버가 비운 값이 HTML 과 RSC 페이로드(self.__next_f)에 없다
// ---------------------------------------------------------------------------------------------------------
const SECRET_MSG = 'E2E-OPENDART-RESPONSE-MESSAGE-등록되지-않은-인증키';
const SECRET_REPORT = '비밀공시보고서(유상증자결정)E2E';

/** 방문자에게 절대 보이면 안 되는 문자열 (관리자 전용 진단 정보) */
const ADMIN_ONLY_STRINGS = [
  SECRET_MSG,
  'dart_020',
  'OpenDART 오류 (상태 코드 020)',
  '응답 시간 초과(전송 여부 불명)',
  'http_404',
  'no_service',
];

async function seedDiagnostics() {
  await setHalt(db, {
    reason: 'config_error',
    dartStatus: '010',
    dartMessage: SECRET_MSG,
  });
  await setPollState(db, LNF.code, {
    successMinAgo: 90,
    errorClass: 'dart_020',
    dartStatus: '020',
    failures: 3,
  });
  await setSlackReport(db, { enabled: true });
  const id = await addAlert(db, {
    rceptNo: rno('2026-02-11', 1),
    corpCode: LNF.code,
    corpName: LNF.name,
    reportNm: SECRET_REPORT,
    rceptDt: '2026-02-11',
    createdAt: ago(10),
  });
  await addDelivery(db, id, { status: 'unknown', lastError: 'timeout', updatedAt: ago(3) });
  const id2 = await addAlert(db, {
    rceptNo: rno('2026-02-11', 2),
    corpCode: LNF.code,
    corpName: LNF.name,
    reportNm: '주요사항보고서(회사합병결정)',
    rceptDt: '2026-02-11',
    createdAt: ago(11),
  });
  await addDelivery(db, id2, {
    status: 'failed',
    lastError: 'http_404:no_service',
    updatedAt: ago(4),
  });
}

test.describe('M6: 방문자에게는 항목별 진단 정보가 없다 (M6-1, M6-9)', () => {
  test('방문자 HTML(RSC 데이터 포함)에 관리자 전용 문자열이 한 번도 나오지 않는다', async ({
    page,
  }) => {
    await seedDiagnostics();
    const html = await (await page.request.get('/status')).text();
    // 서버 렌더링 HTML 에는 RSC 페이로드(self.__next_f.push)가 함께 들어 있다
    expect(html).toContain('__next_f');
    for (const needle of [...ADMIN_ONLY_STRINGS, SECRET_REPORT]) {
      expect(html, `방문자 HTML 에 "${needle}" 가 있습니다`).not.toContain(needle);
    }
    // 공개 집계는 그대로: 중단 안내문, 상태 코드, 건수
    expect(html).toContain('OpenDART 인증키 설정 오류');
    expect(html).toContain('상세 진단 정보는 관리자에게만 표시됩니다.');
  });

  test('방문자 화면: 진단 안내문만 보이고 최근 오류 열·문제 항목·관리 작업·응답 메시지가 없다', async ({
    page,
  }) => {
    await seedDiagnostics();
    await page.goto('/status');
    await expect(page.getByTestId('admin-details-hidden')).toHaveText(
      '상세 진단 정보는 관리자에게만 표시됩니다.',
    );
    await expect(page.getByTestId('halt-dart-message')).toHaveCount(0);
    await expect(page.getByTestId('company-error')).toHaveCount(0);
    await expect(page.getByTestId('slack-issue')).toHaveCount(0);
    await expect(page.getByTestId('slack-issues-hidden')).toBeVisible();
    await expect(page.getByTestId('admin-actions')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '지금 폴링' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '중단 해제' })).toHaveCount(0);
    await expect(page.getByRole('columnheader', { name: '최근 오류' })).toHaveCount(0);
    // 집계와 배지는 그대로 보인다
    await expect(page.getByTestId('slack-count-unknown')).toContainText('1건');
    await expect(page.getByTestId('slack-count-failed')).toContainText('1건');
    // 표(데스크톱)와 카드(모바일)가 함께 DOM 에 있어 보이는 쪽만 본다
    await expect(page.getByText('연속 실패 3회').filter({ visible: true }).first()).toBeVisible();
    await expect(page.locator('#main').getByText('OpenDART 상태 코드 010')).toBeVisible();
    await expectNoHorizontalScroll(page);
  });

  test('방문자의 클라이언트 탐색(RSC 요청) 응답에도 관리자 전용 문자열이 없다', async ({
    page,
  }) => {
    await seedDiagnostics();
    const bodies: string[] = [];
    page.on('response', async (res) => {
      const type = res.headers()['content-type'] ?? '';
      if (res.url().includes('/status') && type.includes('text/x-component')) {
        bodies.push(await res.text().catch(() => ''));
      }
    });
    await page.goto('/feed');
    // 클라이언트 라우팅으로 상태 화면에 들어간다 (Link 의 RSC 프리페치/탐색 요청)
    await page.getByRole('navigation').getByRole('link', { name: '상태' }).first().click();
    await expect(page).toHaveURL(/\/status$/);
    await expect(page.getByTestId('admin-details-hidden')).toBeVisible();
    for (const body of bodies) {
      for (const needle of ADMIN_ONLY_STRINGS) expect(body).not.toContain(needle);
    }
  });

  test('관리자: 같은 데이터에서 응답 메시지·오류 라벨·문제 항목·최근 오류 열이 보인다', async ({
    page,
  }) => {
    await seedDiagnostics();
    await loginAsAdminApi(page);
    await page.goto('/status');
    await expect(page.getByTestId('admin-details-hidden')).toHaveCount(0);
    await expect(page.getByTestId('halt-dart-message')).toContainText(SECRET_MSG);
    // 오류 문구는 서버가 만든 한국어 라벨 + 상태 코드 (코드가 이미 라벨에 있으면 중복하지 않는다)
    const err = page.getByTestId('company-error').filter({ visible: true }).first();
    await expect(err).toHaveText('OpenDART 오류 (상태 코드 020)');
    await expect(page.getByTestId('slack-issue')).toHaveCount(2);
    await expect(page.getByTestId('slack-issue').first()).toContainText(
      '응답 시간 초과(전송 여부 불명)',
    );
    await expect(page.getByTestId('admin-actions')).toBeVisible();
  });

  test('M6-6: 알 수 없는 오류 코드는 원문을 괄호로 표시, 라벨 + 별도 상태 코드를 함께 보인다 (관리자)', async ({
    page,
  }) => {
    await setPollState(db, LNF.code, { errorClass: 'brand_new_code', failures: 1 });
    await setPollState(db, POSCO.code, { errorClass: 'http_5xx', dartStatus: '800', failures: 2 });
    await loginAsAdminApi(page);
    await page.goto('/status');
    const texts = await page.getByTestId('company-error').filter({ visible: true }).allInnerTexts();
    expect(texts).toContain('기타 오류 (brand_new_code)');
    expect(texts).toContain('OpenDART 서버 오류(5xx) (상태 코드 800)');
  });
});

// ---------------------------------------------------------------------------------------------------------
// M6: 문서·요약 집계와 ZIP 보관 총량 (M6-5, M6-25)
// ---------------------------------------------------------------------------------------------------------
test.describe('M6: 문서·요약 처리 현황과 ZIP 총량', () => {
  test('상태별 건수가 시드와 같고 0건도 "0건"으로 보인다 (방문자도 공개)', async ({ page }) => {
    await seedPipelineCounts(
      db,
      { pending: 2, fetched: 3, deferred_cap: 1 },
      { queued: 1, generating: 2, ready: 4, failed: 1 },
      { count: 0, bytesEach: 0 },
    );
    await page.goto('/status');
    const cell = (kind: 'document' | 'summary', key: string) =>
      page.getByTestId(`pipeline-${kind}-${key}`);
    await expect(cell('document', 'pending')).toContainText('수집 대기');
    await expect(cell('document', 'pending')).toContainText('2건');
    await expect(cell('document', 'fetched')).toContainText('3건');
    await expect(cell('document', 'not_found')).toContainText('0건');
    await expect(cell('document', 'extract_failed')).toContainText('0건');
    await expect(cell('document', 'deferred_cap')).toContainText('1건');
    await expect(cell('summary', 'queued')).toContainText('1건');
    await expect(cell('summary', 'generating')).toContainText('2건');
    await expect(cell('summary', 'ready')).toContainText('4건');
    await expect(cell('summary', 'failed')).toContainText('1건');
    for (const k of [
      'waiting_source',
      'no_source',
      'validation_failed',
      'cap_exceeded',
      'disabled',
    ]) {
      await expect(cell('summary', k)).toContainText('0건');
    }
    await expectNoHorizontalScroll(page);
  });

  test('ZIP 총량: zip_bytes 가 있는 행만 합산하고(NULL 제외) 사람이 읽는 단위로 보인다', async ({
    page,
  }) => {
    // 3개 ZIP × 1,500,000 바이트 = 4,500,000 B ≈ 4.3 MB, 보관 없는 행 2개는 제외
    await seedPipelineCounts(db, { fetched: 5 }, {}, { count: 3, bytesEach: 1_500_000 });
    await page.goto('/status');
    await expect(page.getByTestId('zip-stored-bytes')).toHaveText('4.3 MB');
    await expect(page.getByText('3개 파일')).toBeVisible();
  });

  test('ZIP 이 없으면 0 B / 0개 파일', async ({ page }) => {
    await page.goto('/status');
    await expect(page.getByTestId('zip-stored-bytes')).toHaveText('0 B');
    await expect(page.getByText('0개 파일')).toBeVisible();
  });
});

// ---------------------------------------------------------------------------------------------------------
// P2-M1: 사업보고서 색인 현황 (M1-10) — 현재 버전 상태별 건수 + 대체된 이전 버전 수, 방문자·관리자 동일, 식별자 비노출
// ---------------------------------------------------------------------------------------------------------
test.describe('P2-M1: 사업보고서 색인 현황', () => {
  const REPORT_LABELS: Record<(typeof REPORT_STATUS_LIST)[number], string> = {
    waiting_source: '원문 대기',
    queued: '색인 대기',
    indexing: '색인 중',
    ready: '질의 가능',
    failed: '실패',
  };
  const cell = (page: Page, key: string) => page.getByTestId(`pipeline-report-${key}`);
  const superseded = (page: Page) => page.getByTestId('pipeline-report-superseded');

  test('섹션 제목이 "문서·요약·사업보고서" 이고 하위 제목 "사업보고서 색인" 이 있다', async ({
    page,
  }) => {
    await page.goto('/status');
    await expect(
      page.getByRole('heading', { name: '문서·요약·사업보고서', level: 2 }),
    ).toBeVisible();
    await expect(page.getByRole('heading', { name: '사업보고서 색인', level: 3 })).toBeVisible();
  });

  test('데이터가 없으면 5개 상태 라벨이 모두 "0건"이고 대체된 이전 버전도 0건 (방문자)', async ({
    page,
  }) => {
    await page.goto('/status');
    for (const key of REPORT_STATUS_LIST) {
      await expect(cell(page, key)).toContainText(REPORT_LABELS[key]);
      await expect(cell(page, key)).toContainText('0건');
    }
    await expect(superseded(page)).toHaveText('대체된 이전 버전 0건');
    await expectNoHorizontalScroll(page);
  });

  test('상태별 건수가 시드와 같고 이전(대체된) 버전은 현재 건수에 들어가지 않는다 (방문자)', async ({
    page,
  }) => {
    await seedReportCounts(db, { waiting_source: 3, queued: 2, failed: 1 }, 4);
    await page.goto('/status');
    await expect(cell(page, 'waiting_source')).toContainText('3건');
    await expect(cell(page, 'queued')).toContainText('2건');
    await expect(cell(page, 'indexing')).toContainText('0건');
    await expect(cell(page, 'ready')).toContainText('0건');
    await expect(cell(page, 'failed')).toContainText('1건');
    await expect(superseded(page)).toHaveText('대체된 이전 버전 4건');
    for (const key of REPORT_STATUS_LIST) {
      await expect(cell(page, key)).toContainText(REPORT_LABELS[key]);
    }
    await expectNoHorizontalScroll(page);
  });

  test('관리자도 방문자와 같은 건수를 본다', async ({ page }) => {
    await seedReportCounts(db, { waiting_source: 2, queued: 1, ready: 0, failed: 2 }, 1);
    await page.goto('/status');
    const visitor: Record<string, string> = {};
    for (const key of REPORT_STATUS_LIST) visitor[key] = (await cell(page, key).innerText()).trim();
    const visitorSuperseded = (await superseded(page).innerText()).trim();
    await loginAsAdminApi(page);
    await page.goto('/status');
    for (const key of REPORT_STATUS_LIST) {
      expect((await cell(page, key).innerText()).trim()).toBe(visitor[key]);
    }
    expect((await superseded(page).innerText()).trim()).toBe(visitorSuperseded);
    expect(visitorSuperseded).toBe('대체된 이전 버전 1건');
    await expect(page.getByTestId('admin-actions')).toBeVisible();
    await expectNoHorizontalScroll(page);
  });

  test('방문자 HTML·RSC 페이로드 어디에도 보고서 접수번호·오류 코드가 없다 (집계만 공개)', async ({
    page,
  }) => {
    const { rceptNos } = await seedReportCounts(db, { waiting_source: 1, failed: 2, queued: 1 }, 2);
    const html = await (await page.request.get('/status')).text();
    expect(html).toContain('__next_f');
    expect(html).toContain('사업보고서 색인');
    for (const needle of [...rceptNos, REPORT_ERROR_SENTINEL, '사업보고서 (2024.12)']) {
      expect(html, `방문자 HTML 에 "${needle}" 가 있습니다`).not.toContain(needle);
    }
    // 클라이언트 탐색(RSC) 응답에도 없다
    const rscRes = await page.request.get('/status', { headers: { RSC: '1' } });
    expect(rscRes.headers()['content-type'] ?? '').toContain('text/x-component');
    const rsc = await rscRes.text();
    expect(rsc).toContain('사업보고서 색인'); // 실제 페이로드를 받았는지 확인 (빈 응답으로 통과하지 않도록)
    for (const needle of [...rceptNos, REPORT_ERROR_SENTINEL]) {
      expect(rsc, `방문자 RSC 에 "${needle}" 가 있습니다`).not.toContain(needle);
    }
  });

  test('관리자 HTML 에도 보고서 접수번호·오류 코드는 없다 (이 섹션은 집계만)', async ({ page }) => {
    const { rceptNos } = await seedReportCounts(db, { failed: 2, queued: 1 }, 1);
    await loginAsAdminApi(page);
    await page.goto('/status');
    const html = await page.content();
    for (const needle of [...rceptNos, REPORT_ERROR_SENTINEL]) {
      expect(html).not.toContain(needle);
    }
  });

  test('"원문 수집" 문서 건수에 보고서 원문도 포함된다 (실제 수집량)', async ({ page }) => {
    await seedReportCounts(db, { queued: 2, waiting_source: 1 });
    await page.goto('/status');
    // 보고서 원문 3건: queued 2건은 fetched, waiting_source 1건은 pending
    await expect(page.getByTestId('pipeline-document-fetched')).toContainText('2건');
    await expect(page.getByTestId('pipeline-document-pending')).toContainText('1건');
  });

  test('axe 심각·치명 위반이 없고 가로 스크롤이 없다 (건수가 있는 상태)', async ({ page }) => {
    await seedReportCounts(
      db,
      { waiting_source: 12, queued: 3, indexing: 1, ready: 5, failed: 2 },
      7,
    );
    await page.goto('/status');
    await expect(cell(page, 'ready')).toContainText('5건');
    const results = await new AxeBuilder({ page }).analyze();
    const serious = results.violations.filter(
      (v) => v.impact === 'serious' || v.impact === 'critical',
    );
    expect(
      serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
    ).toEqual([]);
    await expectNoHorizontalScroll(page);
  });
});

// ---------------------------------------------------------------------------------------------------------
// M6: 배너 공개 범위와 poll_stale (M6-7, M6-8)
// ---------------------------------------------------------------------------------------------------------
test.describe('M6: 배너', () => {
  const banner = (page: Page) => page.getByRole('region', { name: '시스템 알림' });

  test('poll_stale: 마지막 성공이 임계를 넘으면 방문자에게도 경고 배너와 마지막 성공 시각이 보인다', async ({
    page,
  }) => {
    // 비피크 130분·피크 30분 중 어느 쪽이든 넘도록 5시간 전
    await setPollState(db, LNF.code, { successMinAgo: 300 });
    await setPollState(db, POSCO.code, { successMinAgo: 400 });
    await page.goto('/status');
    await expect(banner(page)).toContainText('공시 수집이 지연되고 있습니다');
    await expect(banner(page)).toContainText('마지막 성공');
    await expect(banner(page)).toContainText('(KST)');
    await expect(banner(page).getByRole('link', { name: '상태 보기' })).toBeVisible();
  });

  test('poll_stale: 최근 성공이 있으면 배너가 없다', async ({ page }) => {
    await setPollState(db, LNF.code, { successMinAgo: 1 });
    await page.goto('/');
    await expect(page.getByRole('region', { name: '시스템 알림' })).toHaveCount(0);
  });

  test('poll_stale 은 중단(halt) 중에는 억제되고 중단 배너만 보인다 (방문자)', async ({ page }) => {
    await setPollState(db, LNF.code, { successMinAgo: 500 });
    await setHalt(db, { reason: 'maintenance', dartStatus: '800', untilMin: 60 });
    await page.goto('/');
    await expect(banner(page)).toContainText('DART 점검 중');
    await expect(banner(page)).not.toContainText('수집이 지연');
  });

  test('설정 안내 배너(관심 회사 없음)는 관리자에게만 보인다', async ({ page }) => {
    await emptyWorkspace(db);
    await page.goto('/');
    await expect(page.getByRole('region', { name: '시스템 알림' })).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText('관심 회사가 아직 없습니다');
    await loginAsAdminApi(page);
    await page.goto('/');
    await expect(banner(page)).toContainText('관심 회사가 아직 없습니다');
    await becomeVisitor(page);
    await page.goto('/');
    await expect(page.locator('body')).not.toContainText('관심 회사가 아직 없습니다');
  });

  test('중단·소프트 상한 배너는 방문자에게도 보인다 (config_error)', async ({ page }) => {
    await setHalt(db, { reason: 'config_error', dartStatus: '010', dartMessage: SECRET_MSG });
    await page.goto('/');
    await expect(banner(page)).toContainText('OpenDART 인증키 설정 오류');
    // 배너에도 응답 메시지는 없다
    expect(await page.content()).not.toContain(SECRET_MSG);
  });
});

// ---------------------------------------------------------------------------------------------------------
// M6: 관리 작업 — 지금 폴링 / 중단 해제 (M6-2, M6-3, M6-4)
// ---------------------------------------------------------------------------------------------------------
test.describe('M6: 관리 작업', () => {
  const runNow = (page: Page) => page.getByTestId('admin-run-now');
  const clearBtn = (page: Page) => page.getByTestId('admin-clear-halt');

  test('지금 폴링: 202 → 완료 대화상자 → 닫으면 버튼에 포커스 복귀, 작업 1건·감사 1행', async ({
    page,
  }) => {
    await loginAsAdminApi(page);
    await page.goto('/status');
    await expect(runNow(page)).toBeEnabled();
    await runNow(page).click();
    await expectResultDialog(page, '완료', '폴링 작업을 등록했습니다. 워커가 곧 실행합니다.', {
      title: '지금 폴링',
      focus: runNow(page),
    });
    expect(await jobCount(db)).toBe(1);
    expect(await auditActions(db)).toEqual(['poll.run_now']);
  });

  test('지금 폴링을 한 번 더 누르면 409 안내(이미 대기 중), 작업은 늘지 않는다', async ({
    page,
  }) => {
    await loginAsAdminApi(page);
    await page.goto('/status');
    await runNow(page).click();
    await expectResultDialog(page, '완료', '폴링 작업을 등록했습니다', { focus: runNow(page) });
    await runNow(page).click();
    await expectResultDialog(page, '오류', '폴링이 이미 대기 중이거나 실행 중입니다.', {
      focus: runNow(page),
    });
    expect(await jobCount(db)).toBe(1);
    expect(await auditActions(db)).toEqual(['poll.run_now']);
  });

  test('OpenDART 호출 중단 중에는 423 안내 문구, 작업·감사 행 없음', async ({ page }) => {
    await setHalt(db, { reason: 'rate_limited', dartStatus: '020', untilMin: 120 });
    await loginAsAdminApi(page);
    await page.goto('/status');
    await expect(clearBtn(page)).toHaveCount(0); // rate_limited 는 해제 버튼이 없다
    await runNow(page).click();
    await expectResultDialog(
      page,
      '오류',
      'OpenDART 호출이 중단된 상태라 지금 폴링할 수 없습니다.',
      {
        focus: runNow(page),
      },
    );
    expect(await jobCount(db)).toBe(0);
    expect(await auditActions(db)).toEqual([]);
  });

  test('중단 해제: config_error 에서만 버튼이 보이고, 성공하면 중단·배너가 사라지고 포커스는 제목으로 간다', async ({
    page,
  }) => {
    await setHalt(db, { reason: 'config_error', dartStatus: '010', dartMessage: SECRET_MSG });
    await loginAsAdminApi(page);
    await page.goto('/status');
    await expect(page.getByTestId('halt-dart-message')).toContainText(SECRET_MSG);
    await expect(page.getByRole('region', { name: '시스템 알림' })).toContainText(
      '인증키 설정 오류',
    );
    await expect(clearBtn(page)).toBeVisible();
    await clearBtn(page).click();
    // 새로고침 뒤 버튼이 사라지므로 포커스는 "관리 작업" 제목으로 옮겨진다
    await expectResultDialog(page, '완료', '중단을 해제했습니다.', {
      title: '중단 해제',
      focus: page.getByRole('heading', { name: '관리 작업', level: 2 }),
    });
    expect(await haltRowExists(db)).toBe(false);
    expect(await auditActions(db)).toEqual(['dart_halt.clear']);
    await expect(clearBtn(page)).toHaveCount(0);
    await expect(page.getByTestId('halt-dart-message')).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('region', { name: '시스템 알림' })).toHaveCount(0);
  });

  test('화면이 낡아 중단 종류가 바뀐 뒤 누르면 409 안내 (API 직접 호출도 409)', async ({
    page,
  }) => {
    await setHalt(db, { reason: 'config_error', dartStatus: '010' });
    await loginAsAdminApi(page);
    await page.goto('/status');
    await expect(clearBtn(page)).toBeVisible();
    // 다른 사용자/워커가 중단 종류를 바꿨다
    await setHalt(db, { reason: 'rate_limited', dartStatus: '020', untilMin: 90 });
    await clearBtn(page).click();
    await expectResultDialog(
      page,
      '오류',
      '인증키 설정 오류로 인한 중단만 해제할 수 있습니다. 한도 초과·점검 중단은 자동으로 풀립니다.',
      { focus: clearBtn(page) },
    );
    expect(await haltRowExists(db)).toBe(true);
    expect(await auditActions(db)).toEqual([]);
    const api = await page.context().request.post('/api/admin/system/clear-halt', {
      headers: { 'X-Requested-With': 'fetch' },
    });
    expect(api.status()).toBe(409);
  });

  test('중단이 없을 때 clear-halt API 는 멱등 204 (감사 행 없음)', async ({ page }) => {
    await loginAsAdminApi(page);
    await clearHaltRow(db);
    const api = await page.context().request.post('/api/admin/system/clear-halt', {
      headers: { 'X-Requested-With': 'fetch' },
    });
    expect(api.status()).toBe(204);
    expect(await auditActions(db)).toEqual([]);
  });

  test('키보드만으로 지금 폴링을 실행한다 (Tab 이동 → Enter → 확인(Enter) → 포커스 복귀)', async ({
    page,
  }) => {
    await loginAsAdminApi(page);
    await page.goto('/status');
    await runNow(page).focus();
    await expect(runNow(page)).toBeFocused();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: /^완료/ });
    await expect(dialog).toBeVisible();
    // 대화상자가 열리면 포커스는 대화상자 안에 있다
    await expect(dialog.getByRole('button', { name: '확인' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(runNow(page)).toBeFocused();
  });

  test('Esc 로도 닫히고 포커스가 버튼으로 돌아간다', async ({ page }) => {
    await loginAsAdminApi(page);
    await page.goto('/status');
    await runNow(page).click();
    await expect(page.getByRole('dialog', { name: /^완료/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(runNow(page)).toBeFocused();
  });

  test('방문자 HTML 에는 관리 작업 버튼 문구가 없다 (섹션 자체가 렌더링되지 않는다)', async ({
    page,
  }) => {
    await setHalt(db, { reason: 'config_error', dartStatus: '010' });
    const html = await (await page.request.get('/status')).text();
    expect(html).not.toContain('관리 작업');
    expect(html).not.toContain('지금 폴링');
    expect(html).not.toContain('중단 해제');
    expect(html).not.toContain('/api/admin/poll/run-now');
    expect(html).not.toContain('/api/admin/system/clear-halt');
  });

  test('관리 작업 섹션에 가로 스크롤이 없다 (중단 해제 버튼 포함)', async ({ page }) => {
    await setHalt(db, {
      reason: 'config_error',
      dartStatus: '010',
      dartMessage: SECRET_MSG.repeat(4),
    });
    await seedMembers(db, 8);
    await loginAsAdminApi(page);
    await page.goto('/status');
    await expect(clearBtn(page)).toBeVisible();
    await expectNoHorizontalScroll(page);
  });
});

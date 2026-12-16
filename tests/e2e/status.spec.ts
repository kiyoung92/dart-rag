// 상태 화면 E2E.
// - M4: Slack 전송 섹션(워커 보고, 상태별 건수, 결과 불명·실패 최근 항목). M6(ADR-047)부터 최근 항목은 관리자 전용이라
//   그 검증은 관리자로 로그인해서 한다.
// - P2-M2: 사업보고서 색인 지표(질의 가능 청크 수·진행, 방문자 공개)와 색인 실패 목록·재색인(관리자 전용).
// - P2-M4: LLM 호출 카드 구분("오늘 요약 LLM 호출" / "오늘 Q&A 호출"), 방문자·관리자 동일한 공개 집계.
// - M6: 방문자 비공개(HTML + RSC 페이로드 grep), 관리 작업(지금 폴링·중단 해제), 문서·요약 집계, ZIP 보관 총량,
//   수집 오류 한국어 라벨, poll_stale 배너와 공개 범위.
// 데이터는 테스트 DB 에 직접 시드한다 (워커·Slack 없음, 실제 외부 호출 없음). 1280 / 375 프로젝트에서 모두 실행된다.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { createTestDb } from '../support/db';
import { addAlert, addDelivery, resetAlertData, setSlackReport } from './support/alerts-data';
import {
  becomeVisitor,
  expectNoHorizontalScroll,
  expectNoSeriousAxe,
  loginAsAdminApi,
} from './support/audit';
import { LNF, POSCO, addMember, rno } from './support/feed-data';
import { addQaLlmCalls, addSummaryLlmCalls, resetQaData } from './support/qa-data';
import {
  FIN_ADMIN_ONLY,
  FIN_ADMIN_ONLY_STRINGS,
  OWN_ADMIN_ONLY,
  OWN_ADMIN_ONLY_STRINGS,
  auditActions,
  clearHaltRow,
  emptyWorkspace,
  finJobCount,
  haltRowExists,
  jobCount,
  ownershipJobCount,
  REPORT_ERROR_SENTINEL,
  REPORT_STATUS_LIST,
  reportState,
  resetStatusData,
  seedIndexingProgress,
  seedMembers,
  seedFinPeriods,
  seedOwnership,
  seedPipelineCounts,
  seedReportCounts,
  seedReportFailures,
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

  test('관리자 HTML·RSC 에도 보고서 접수번호는 없고, 오류 문구는 집계 영역이 아니라 관리자 색인 실패 목록에만 있다', async ({
    page,
  }) => {
    // P2-M2: 관리자에게는 색인 실패 목록이 생겼다. 알 수 없는 오류 코드(원문 수집 실패 코드 등)는 라벨 없이 코드 그대로 표시된다.
    // 접수번호는 어디에도 없고, 집계(건수) 영역에는 오류 코드가 나오지 않는다.
    const { rceptNos } = await seedReportCounts(db, { failed: 2, queued: 1 }, 1);
    await loginAsAdminApi(page);
    await page.goto('/status');
    const html = await page.content();
    for (const needle of rceptNos) expect(html).not.toContain(needle);
    const rsc = await (await page.request.get('/status', { headers: { RSC: '1' } })).text();
    for (const needle of rceptNos) expect(rsc).not.toContain(needle);
    await expect(page.getByTestId('pipeline-report-failed')).not.toContainText(
      REPORT_ERROR_SENTINEL,
    );
    await expect(page.getByTestId('pipeline-report-failed')).toContainText('2건');
    const list = page.getByTestId('report-index-failures');
    await expect(list).toContainText(`오류: ${REPORT_ERROR_SENTINEL}`);
    // 목록 밖(집계 영역 포함)의 화면에는 오류 코드가 없다 (하이드레이션용 RSC 스크립트는 제외하고 보이는 DOM 만 본다)
    expect((await list.innerHTML()).split(REPORT_ERROR_SENTINEL).length - 1).toBe(2);
    const outside = await page.evaluate((listId) => {
      const clone = document.body.cloneNode(true) as HTMLElement;
      clone.querySelectorAll(`[data-testid="${listId}"], script`).forEach((el) => el.remove());
      return clone.innerHTML;
    }, 'report-index-failures');
    expect(outside).not.toContain(REPORT_ERROR_SENTINEL);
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
// P2-M2: 사업보고서 색인 지표(공개)와 색인 실패 목록·재색인(관리자 전용) (M2-10, M2-11)
// ---------------------------------------------------------------------------------------------------------
test.describe('P2-M2: 사업보고서 청크 색인', () => {
  const chunks = (page: Page) => page.getByTestId('pipeline-report-chunks');
  const progress = (page: Page) => page.getByTestId('pipeline-report-progress');
  const failures = (page: Page) => page.getByTestId('report-index-failures');
  const rows = (page: Page) => page.getByTestId('report-index-failure');
  const reindexBtn = (page: Page) => page.getByTestId('report-reindex');
  const heading = (page: Page) => page.locator('#report-index-failures-heading');
  const SECRET_CODES = ['embedding_unavailable', 'embedding_model_missing', 'index_interrupted'];

  test('질의 가능 청크 수 줄이 있고 데이터가 없으면 0개, 색인 진행 줄은 없다 (방문자)', async ({
    page,
  }) => {
    await page.goto('/status');
    await expect(chunks(page)).toHaveText('질의 가능 청크 0개');
    await expect(progress(page)).toHaveCount(0);
    await expectNoHorizontalScroll(page);
  });

  test('질의 가능 청크 수는 ready 보고서의 chunk_count 합계다 (천 단위 구분, 방문자)', async ({
    page,
  }) => {
    await seedReportCounts(db, { ready: 2, queued: 1 }, 3, 1_234);
    await page.goto('/status');
    await expect(chunks(page)).toHaveText('질의 가능 청크 2,468개');
    await expect(progress(page)).toHaveCount(0);
  });

  test('색인 중인 보고서가 있으면 임베딩 진행(완료 / 전체 청크)이 보인다 (방문자)', async ({
    page,
  }) => {
    await seedIndexingProgress(db, 10, 3);
    await page.goto('/status');
    await expect(progress(page)).toHaveText('색인 진행 3 / 10 청크');
    await expect(page.getByTestId('pipeline-report-indexing')).toContainText('1건');
    await expectNoHorizontalScroll(page);
  });

  test('방문자: 색인 실패 목록·재색인 버튼이 없고 HTML·RSC 페이로드에 접수번호·오류 코드·라벨이 없다', async ({
    page,
  }) => {
    const seeded = await seedReportFailures(db, [
      { errorCode: 'embedding_unavailable' },
      { errorCode: 'embedding_model_missing' },
      { errorCode: 'index_interrupted', docStatus: 'pending' },
    ]);
    await page.goto('/status');
    await expect(failures(page)).toHaveCount(0);
    await expect(reindexBtn(page)).toHaveCount(0);
    await expect(page.getByText('사업보고서 색인 실패')).toHaveCount(0);
    // 실패 건수는 집계로 공개된다
    await expect(page.getByTestId('pipeline-report-failed')).toContainText('3건');
    const html = await (await page.request.get('/status')).text();
    const rsc = await (await page.request.get('/status', { headers: { RSC: '1' } })).text();
    expect(html).toContain('__next_f');
    expect(rsc).toContain('사업보고서 색인');
    const needles = [
      ...seeded.map((x) => x.rceptNo),
      ...SECRET_CODES,
      '임베딩 서버(Ollama)에 연결할 수 없음',
      '임베딩 모델이 설치되지 않음',
      '사업보고서 색인 실패',
      'reportIndexFailures',
      '/api/admin/reports/',
    ];
    for (const needle of needles) {
      expect(html, `방문자 HTML 에 "${needle}" 가 있습니다`).not.toContain(needle);
      expect(rsc, `방문자 RSC 에 "${needle}" 가 있습니다`).not.toContain(needle);
    }
  });

  test('관리자: 실패 목록에 회사·사업연도·오류 라벨·시각(KST)이 최근 실패 순으로 보이고 재색인 가능한 항목에만 버튼이 있다', async ({
    page,
  }) => {
    await seedReportFailures(db, [
      { errorCode: 'embedding_unavailable', failedMinAgo: 30 },
      { errorCode: 'dart_013', docStatus: 'not_found', failedMinAgo: 5 },
      { errorCode: 'embedding_model_missing', failedMinAgo: 60 },
    ]);
    await loginAsAdminApi(page);
    await page.goto('/status');
    await expect(failures(page)).toBeVisible();
    await expect(heading(page)).toHaveText('사업보고서 색인 실패');
    await expect(page.getByRole('list', { name: '색인 실패 사업보고서' })).toBeVisible();
    await expect(rows(page)).toHaveCount(3);
    // 최근 실패 순: 5분 전 → 30분 전 → 60분 전
    await expect(rows(page).nth(0)).toContainText('오류: dart_013');
    await expect(rows(page).nth(1)).toContainText('오류: 임베딩 서버(Ollama)에 연결할 수 없음');
    await expect(rows(page).nth(2)).toContainText('오류: 임베딩 모델이 설치되지 않음');
    for (let i = 0; i < 3; i++) {
      await expect(rows(page).nth(i)).toContainText('엘앤에프');
      await expect(rows(page).nth(i)).toContainText(/사업연도 \d{4}\.12/);
      await expect(rows(page).nth(i)).toContainText('(KST)');
    }
    // 원문이 없는 항목은 버튼 대신 안내 문구
    await expect(rows(page).nth(0).getByTestId('report-reindex-unavailable')).toHaveText(
      '원문 수집 후 재색인 가능',
    );
    await expect(rows(page).nth(0).getByTestId('report-reindex')).toHaveCount(0);
    await expect(reindexBtn(page)).toHaveCount(2);
    await expect(
      rows(page)
        .nth(1)
        .getByRole('button', { name: /^재색인/ }),
    ).toBeEnabled();
    // 접수번호·내부 코드는 화면과 페이로드에 노출하지 않는다 (표시용 라벨만)
    const html = await page.content();
    expect(html).not.toContain('embedding_unavailable');
    expect(html).not.toContain('embedding_model_missing');
    await expectNoHorizontalScroll(page);
  });

  test('관리자: 실패가 없으면 빈 상태 문구가 보인다', async ({ page }) => {
    await loginAsAdminApi(page);
    await page.goto('/status');
    await expect(heading(page)).toBeVisible();
    await expect(page.getByTestId('report-index-failures-empty')).toHaveText(
      '실패한 사업보고서가 없습니다',
    );
    await expect(reindexBtn(page)).toHaveCount(0);
  });

  test('관리자 RSC 페이로드에도 접수번호·오류 코드는 없다 (화면 표시 필드만 전달)', async ({
    page,
  }) => {
    const seeded = await seedReportFailures(db, [{ errorCode: 'embedding_unavailable' }]);
    await loginAsAdminApi(page);
    const html = await (await page.request.get('/status')).text();
    const rsc = await (await page.request.get('/status', { headers: { RSC: '1' } })).text();
    for (const text of [html, rsc]) {
      expect(text).toContain('임베딩 서버(Ollama)에 연결할 수 없음');
      expect(text).not.toContain(seeded[0]!.rceptNo);
      expect(text).not.toContain('embedding_unavailable');
    }
  });

  test('재색인: 202 → 완료 대화상자 → 닫으면 목록에서 사라지고 포커스는 목록 제목으로, report.index 1건·감사 1행·보고서 queued', async ({
    page,
  }) => {
    const [a, b] = await seedReportFailures(db, [
      { errorCode: 'embedding_unavailable', failedMinAgo: 10 },
      { errorCode: 'index_interrupted', failedMinAgo: 20 },
    ]);
    await loginAsAdminApi(page);
    await page.goto('/status');
    await expect(rows(page)).toHaveCount(2);
    await rows(page).nth(0).getByTestId('report-reindex').click();
    await expectResultDialog(page, '완료', '재색인 작업을 등록했습니다. 워커가 곧 실행합니다.', {
      title: '재색인',
      focus: heading(page),
    });
    // 새로고침 뒤 처리된 보고서는 실패 목록에서 빠지고 나머지는 남는다
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page).nth(0)).toContainText('색인 작업이 중단됨');
    expect(await jobCount(db, 'report.index')).toBe(1);
    expect(await auditActions(db)).toEqual(['report.reindex']);
    expect(await reportState(db, a!.reportId)).toEqual({ indexStatus: 'queued', errorCode: null });
    expect(await reportState(db, b!.reportId)).toEqual({
      indexStatus: 'failed',
      errorCode: 'index_interrupted',
    });
    // 색인 대기가 1건으로 집계에 반영된다
    await expect(page.getByTestId('pipeline-report-queued')).toContainText('1건');
    await expect(page.getByTestId('pipeline-report-failed')).toContainText('1건');
  });

  test('화면이 낡아 다른 곳에서 먼저 재색인된 보고서를 누르면 409 안내, 작업·감사는 늘지 않고 목록은 새로고침된다', async ({
    page,
  }) => {
    const [a] = await seedReportFailures(db, [{ errorCode: 'embedding_unavailable' }]);
    await loginAsAdminApi(page);
    await page.goto('/status');
    await expect(reindexBtn(page)).toBeVisible();
    // 다른 관리자가 먼저 재색인했다
    const first = await page.context().request.post(`/api/admin/reports/${a!.reportId}/reindex`, {
      headers: { 'X-Requested-With': 'fetch' },
    });
    expect(first.status()).toBe(202);
    await reindexBtn(page).click();
    await expectResultDialog(page, '오류', '이미 색인 대기 중이거나 색인 중입니다.', {
      title: '재색인',
      focus: heading(page),
    });
    await expect(rows(page)).toHaveCount(0);
    await expect(page.getByTestId('report-index-failures-empty')).toBeVisible();
    expect(await jobCount(db, 'report.index')).toBe(1);
    expect(await auditActions(db)).toEqual(['report.reindex']);
  });

  test('원문이 없는 보고서 API 재색인은 409 not_retryable (버튼이 없으므로 API 로 확인)', async ({
    page,
  }) => {
    const [a] = await seedReportFailures(db, [{ errorCode: 'dart_013', docStatus: 'not_found' }]);
    await loginAsAdminApi(page);
    const res = await page.context().request.post(`/api/admin/reports/${a!.reportId}/reindex`, {
      headers: { 'X-Requested-With': 'fetch' },
    });
    expect(res.status()).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('not_retryable');
    expect(await jobCount(db, 'report.index')).toBe(0);
    expect(await auditActions(db)).toEqual([]);
  });

  test('방문자 API 호출은 401 (재색인 작업이 생기지 않는다)', async ({ page }) => {
    const [a] = await seedReportFailures(db, [{ errorCode: 'embedding_unavailable' }]);
    const res = await page.context().request.post(`/api/admin/reports/${a!.reportId}/reindex`, {
      headers: { 'X-Requested-With': 'fetch' },
    });
    expect(res.status()).toBe(401);
    expect(await jobCount(db, 'report.index')).toBe(0);
    expect(await reportState(db, a!.reportId)).toMatchObject({ indexStatus: 'failed' });
  });

  test('키보드만으로 재색인한다 (포커스 → Enter → 대화상자 확인(Enter) → 포커스 복귀)', async ({
    page,
  }) => {
    await seedReportFailures(db, [{ errorCode: 'embedding_unavailable' }]);
    await loginAsAdminApi(page);
    await page.goto('/status');
    await reindexBtn(page).focus();
    await expect(reindexBtn(page)).toBeFocused();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: /^완료/ });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: '확인' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await jobCount(db, 'report.index')).toBe(1);
    // 항목이 사라졌으므로 포커스는 목록 제목으로 간다
    await expect(heading(page)).toBeFocused();
  });

  test('axe 심각·치명 위반이 없고 가로 스크롤이 없으며 제목 단계가 건너뛰지 않는다 (관리자, 실패 목록 + 진행 + 긴 회사명)', async ({
    page,
  }) => {
    await seedReportFailures(db, [
      { errorCode: 'embedding_unavailable', failedMinAgo: 1 },
      { errorCode: 'dart_013', docStatus: 'not_found', failedMinAgo: 2 },
      { errorCode: 'embedding_invalid_response', failedMinAgo: 3 },
      { errorCode: 'no_text', failedMinAgo: 4 },
    ]);
    await seedIndexingProgress(db, 120, 45);
    await loginAsAdminApi(page);
    await page.goto('/status');
    await expect(rows(page)).toHaveCount(4);
    await expect(progress(page)).toHaveText('색인 진행 45 / 120 청크');
    const results = await new AxeBuilder({ page }).analyze();
    const serious = results.violations.filter(
      (v) => v.impact === 'serious' || v.impact === 'critical',
    );
    expect(
      serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
    ).toEqual([]);
    await expectNoHorizontalScroll(page);
    const levels = await page.evaluate(() =>
      Array.from(document.querySelectorAll('h1,h2,h3,h4')).map((h) => Number(h.tagName[1])),
    );
    for (let i = 1; i < levels.length; i++) {
      expect(
        levels[i]! - levels[i - 1]!,
        `제목 단계 점프 (${levels.join(',')})`,
      ).toBeLessThanOrEqual(1);
    }
    // 버튼의 접근 가능한 이름은 항목을 구분한다 ("재색인 회사 사업연도")
    const names = await reindexBtn(page).evaluateAll((els) =>
      els.map((e) => (e.textContent ?? '').replace(/\s+/g, ' ').trim()),
    );
    expect(new Set(names).size).toBe(names.length);
    for (const n of names) expect(n).toMatch(/^재색인 엘앤에프 \d{4}\.12$/);
  });

  test('재색인 대화상자(오류)가 열린 상태도 axe 위반이 없다', async ({ page }) => {
    const [a] = await seedReportFailures(db, [{ errorCode: 'embedding_unavailable' }]);
    await loginAsAdminApi(page);
    await page.goto('/status');
    await page.context().request.post(`/api/admin/reports/${a!.reportId}/reindex`, {
      headers: { 'X-Requested-With': 'fetch' },
    });
    await reindexBtn(page).click();
    const dialog = page.getByRole('dialog', { name: /^오류/ });
    await expect(dialog).toBeVisible();
    const results = await new AxeBuilder({ page }).analyze();
    const serious = results.violations.filter(
      (v) => v.impact === 'serious' || v.impact === 'critical',
    );
    expect(serious.map((v) => v.id)).toEqual([]);
    await dialog.getByRole('button', { name: '확인' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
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

// ---------------------------------------------------------------------------------------------------------
// P2-M4: 요약 호출과 Q&A 호출을 따로 보여 준다 (M4-13, P2-24, ADR-066)
// ---------------------------------------------------------------------------------------------------------
test.describe('P2-M4: LLM 호출 카드 (요약 / Q&A)', () => {
  const card = (page: Page, label: string) =>
    page
      .locator('dl > div')
      .filter({ has: page.locator('dt', { hasText: label }) })
      .locator('dd');

  test.beforeEach(async () => {
    await resetQaData(db);
  });

  for (const audience of ['visitor', 'admin'] as const) {
    test(`${audience}: 요약 호출 1건·Q&A 호출 2건이 각자의 카드와 상한으로 보이고 옛 라벨은 없다`, async ({
      page,
    }) => {
      await addSummaryLlmCalls(db, 1);
      await addQaLlmCalls(db, 2);
      if (audience === 'admin') await loginAsAdminApi(page);
      await page.goto('/status');
      await expect(card(page, '오늘 요약 LLM 호출')).toContainText(/^1 \/ 50/);
      await expect(card(page, '오늘 Q&A 호출')).toContainText(/^2 \/ 50/);
      await expect(card(page, '오늘 Q&A 호출')).toContainText('사업보고서 Q&A (KST)');
      await expect(card(page, '오늘 요약 LLM 호출')).toContainText('제공자:');
      // 옛 라벨("오늘 LLM 호출")은 어떤 항목에도 없다
      await expect(page.locator('dt', { hasText: '오늘 LLM 호출' })).toHaveCount(0);
      await expect(page.getByText('오늘 LLM 호출')).toHaveCount(0);
      await expect(page.locator('dt', { hasText: /LLM 호출|Q&A 호출/ })).toHaveCount(2);
    });
  }

  test('호출이 없으면 두 카드 모두 0 / 상한이고, 서로의 호출을 세지 않는다', async ({ page }) => {
    await page.goto('/status');
    await expect(card(page, '오늘 요약 LLM 호출')).toContainText(/^0 \/ 50/);
    await expect(card(page, '오늘 Q&A 호출')).toContainText(/^0 \/ 50/);
    await addQaLlmCalls(db, 3);
    await page.goto('/status');
    await expect(card(page, '오늘 요약 LLM 호출')).toContainText(/^0 \/ 50/);
    await expect(card(page, '오늘 Q&A 호출')).toContainText(/^3 \/ 50/);
  });

  test('요약 카드 6장: 넓은 화면은 3열 격자로 놓이고 가로 스크롤이 없다', async ({ page }) => {
    await page.goto('/status');
    const summary = page.getByRole('region', { name: '요약', exact: true });
    const cards = summary.locator('dl > div');
    await expect(cards).toHaveCount(6);
    const tops = await cards.evaluateAll((els) =>
      els.map((e) => Math.round(e.getBoundingClientRect().top)),
    );
    const width = page.viewportSize()!.width;
    if (width >= 1024) {
      // 3 × 2: 첫 줄 3장은 같은 높이, 넷째 장부터 아래 줄
      expect(new Set(tops.slice(0, 3)).size).toBe(1);
      expect(tops[3]!).toBeGreaterThan(tops[0]!);
      expect(new Set(tops.slice(3)).size).toBe(1);
    } else if (width < 640) {
      expect(new Set(tops).size).toBe(6); // 한 줄에 한 장
    }
    await expectNoHorizontalScroll(page);
  });
});

// ---------------------------------------------------------------------------------------------------------
// P3-M1: 재무 주요계정 적재 현황 (P3-18) — 공개 집계 + 관리자 전용 실패 배치, "재무 데이터 지금 갱신" 버튼 (P3-15)
// ---------------------------------------------------------------------------------------------------------
test.describe('P3-M1: 재무 데이터 적재 현황', () => {
  const refreshBtn = (page: Page) => page.getByTestId('admin-fin-refresh');

  test('적재 기록이 없으면 빈 상태 문구와 "적재 작업: 없음" 이 보이고, 관리자에게만 시작 안내가 있다', async ({
    page,
  }) => {
    await page.goto('/status');
    await expect(
      page.getByRole('heading', { name: '재무 데이터 적재 (주요계정)', level: 2 }),
    ).toBeVisible();
    await expect(page.getByTestId('fin-empty')).toHaveText(
      '재무 데이터를 아직 불러오지 않았습니다.',
    );
    await expect(page.getByTestId('fin-job')).toContainText('없음');
    await expect(page.getByTestId('fin-empty-admin-hint')).toHaveCount(0);
    await expect(page.getByTestId('fin-table-region')).toHaveCount(0);
    await loginAsAdminApi(page);
    await page.goto('/status');
    await expect(page.getByTestId('fin-empty-admin-hint')).toHaveText(
      "관리 작업의 '재무 데이터 지금 갱신'으로 시작할 수 있습니다.",
    );
  });

  test('섹션은 시장 구분 섹션과 Slack 섹션 사이에 있고 방문자도 사업연도별 집계(회사 수·마지막 완료·상태·실패 배치 수)를 본다', async ({
    page,
  }) => {
    await seedFinPeriods(db);
    await page.goto('/status');
    const headings = await page.locator('main h2').allInnerTexts();
    const fin = headings.indexOf('재무 데이터 적재 (주요계정)');
    expect(fin).toBeGreaterThan(-1);
    expect(headings.indexOf('Slack 전송')).toBeGreaterThan(fin);
    const rows = page.getByTestId('fin-period-row');
    await expect(rows).toHaveCount(3);
    // 사업연도 내림차순
    await expect(rows.nth(0).locator('td').nth(0)).toHaveText('2025');
    await expect(rows.nth(1).locator('td').nth(0)).toHaveText('2024');
    await expect(rows.nth(2).locator('td').nth(0)).toHaveText('2023');
    await expect(rows.nth(0)).toContainText('3,912개');
    await expect(rows.nth(0)).toContainText('완료');
    await expect(rows.nth(0).locator('td').nth(4)).toHaveText('2개'); // 실패 배치 수는 공개 집계
    await expect(rows.nth(1)).toContainText('3,875개');
    await expect(rows.nth(1).locator('td').nth(4)).toHaveText('0개');
    // 일시 중단 + 사유는 색이 아니라 텍스트로 구분한다, 마지막 완료 없음
    await expect(rows.nth(2)).toContainText('일시 중단 (자동 재개)');
    await expect(rows.nth(2).getByTestId('fin-stop-reason')).toContainText(
      '사유: 일일 호출 소프트 상한 도달로 보류',
    );
    await expect(rows.nth(2).locator('td').nth(2)).toHaveText('없음');
    // 마지막 완료는 KST 로 표시하고 <time dateTime> 이 시드한 시각과 같다
    const completedIso = (
      await db.execute(
        sql`SELECT to_char(last_completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI') AS t FROM fin_load_period WHERE bsns_year = 2025`,
      )
    ).rows[0] as { t: string };
    await expect(rows.nth(0).locator('time')).toHaveAttribute(
      'datetime',
      new RegExp(`^${completedIso.t}`),
    );
    await expect(rows.nth(0).locator('td').nth(2)).toHaveText(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    // 표 머리글(scope=col)과 키보드로 스크롤 가능한 영역
    await expect(page.locator('[data-testid="fin-bulk-status"] th[scope="col"]')).toHaveText([
      '사업연도',
      '데이터 있는 회사',
      '마지막 완료 (KST)',
      '상태',
      '실패 배치',
    ]);
    await expect(page.getByTestId('fin-table-region')).toHaveAttribute('tabindex', '0');
    await expect(page.getByRole('region', { name: /재무 데이터 적재 현황 표/ })).toBeVisible();
  });

  test('방문자: 실패 배치 목록·재갱신 버튼이 없고 HTML(RSC 페이로드 포함)에 corp_code 범위·오류 분류·버튼 문구가 한 번도 나오지 않는다', async ({
    page,
  }) => {
    await seedFinPeriods(db);
    const html = await (await page.request.get('/status')).text();
    expect(html).toContain('__next_f');
    expect(html).toContain('재무 데이터 적재 (주요계정)'); // 공개 집계는 그대로
    expect(html).toContain('3,912');
    for (const needle of FIN_ADMIN_ONLY_STRINGS) {
      expect(html, `방문자 HTML 에 "${needle}" 가 있습니다`).not.toContain(needle);
    }
    await page.goto('/status');
    await expect(page.getByTestId('fin-failures')).toHaveCount(0);
    await expect(page.getByTestId('fin-failure')).toHaveCount(0);
    await expect(refreshBtn(page)).toHaveCount(0);
    await expect(page.getByRole('button', { name: '재무 데이터 지금 갱신' })).toHaveCount(0);
  });

  test('방문자의 클라이언트 탐색(RSC 요청) 응답에도 재무 관리자 전용 문자열이 없다', async ({
    page,
  }) => {
    await seedFinPeriods(db);
    const bodies: string[] = [];
    page.on('response', async (res) => {
      const type = res.headers()['content-type'] ?? '';
      if (res.url().includes('/status') && type.includes('text/x-component')) {
        bodies.push(await res.text().catch(() => ''));
      }
    });
    await page.goto('/feed');
    await page.getByRole('navigation').getByRole('link', { name: '상태' }).first().click();
    await expect(page).toHaveURL(/\/status$/);
    await expect(page.getByTestId('fin-period-row')).toHaveCount(3);
    expect(bodies.length).toBeGreaterThan(0);
    for (const body of bodies) {
      for (const needle of FIN_ADMIN_ONLY_STRINGS.filter((n) => n !== 'fin-failure')) {
        expect(body, needle).not.toContain(needle);
      }
    }
  });

  test('관리자: 실패 배치가 최근 순으로 corp_code 범위·크기·오류 라벨·코드·시각(KST)과 함께 보이고 버튼이 있다', async ({
    page,
  }) => {
    await seedFinPeriods(db);
    await loginAsAdminApi(page);
    await page.goto('/status');
    await expect(
      page.getByRole('heading', { name: '실패 배치 (관리자 전용)', level: 3 }),
    ).toBeVisible();
    const items = page.getByTestId('fin-failure');
    await expect(items).toHaveCount(2);
    // 최근(1시간 전) 실패가 먼저
    await expect(items.nth(0)).toContainText(`${FIN_ADMIN_ONLY.firstA}–${FIN_ADMIN_ONLY.lastA}`);
    await expect(items.nth(0)).toContainText('100개 회사');
    await expect(items.nth(0)).toContainText('OpenDART 오류 (상태 코드 021)');
    // 라벨에 이미 상태 코드가 있으면 상태 코드를 한 번 더 붙이지 않는다
    await expect(items.nth(0)).toContainText('(코드 dart_021)');
    await expect(items.nth(0)).not.toContainText(', 상태 코드 021');
    await expect(items.nth(0)).toContainText('(KST)');
    await expect(items.nth(1)).toContainText(`${FIN_ADMIN_ONLY.firstB}–${FIN_ADMIN_ONLY.lastB}`);
    await expect(items.nth(1)).toContainText('응답 형식 오류');
    await expect(refreshBtn(page)).toBeVisible();
    await expect(refreshBtn(page)).toBeEnabled();
    await expect(refreshBtn(page)).toHaveText('재무 데이터 지금 갱신');
  });

  test('관리자: 실패 배치가 없으면 "기록된 실패 배치가 없습니다." 가 보인다', async ({ page }) => {
    await seedFinPeriods(db);
    await db.execute(sql`UPDATE fin_load_period SET failures = '[]'::jsonb, batches_failed = 0`);
    await loginAsAdminApi(page);
    await page.goto('/status');
    await expect(page.getByTestId('fin-failures')).toContainText('기록된 실패 배치가 없습니다.');
    await expect(page.getByTestId('fin-failure')).toHaveCount(0);
  });

  test('재무 데이터 지금 갱신: 202 → 완료 대화상자 → 닫으면 버튼에 포커스 복귀, fin.bulk_load 작업 1건(대기 중 표시), 감사 행 없음', async ({
    page,
  }) => {
    await loginAsAdminApi(page);
    await page.goto('/status');
    await expect(page.getByTestId('fin-job')).toContainText('없음');
    await refreshBtn(page).click();
    await expectResultDialog(
      page,
      '완료',
      '재무 데이터 갱신 작업을 등록했습니다. 워커가 곧 실행합니다.',
      {
        title: '재무 데이터 지금 갱신',
        focus: refreshBtn(page),
      },
    );
    expect(await finJobCount(db)).toBe(1);
    expect(await jobCount(db, 'poll.run')).toBe(0); // 정기 폴링 작업을 만들지 않는다
    const job = (
      await db.execute(
        sql`SELECT payload, status, priority FROM jobs WHERE queue = 'fin.bulk_load'`,
      )
    ).rows[0] as { payload: unknown; status: string; priority: number };
    expect(job).toMatchObject({ payload: { reason: 'manual' }, status: 'queued', priority: -10 });
    expect(await auditActions(db)).toEqual([]);
    // 화면이 새로고침되어 작업 상태가 "대기 중" 으로 보인다
    await expect(page.getByTestId('fin-job')).toContainText('대기 중');
  });

  test('한 번 더 누르면 409 안내(이미 대기 중이거나 실행 중), 작업은 늘지 않는다', async ({
    page,
  }) => {
    await loginAsAdminApi(page);
    await page.goto('/status');
    await refreshBtn(page).click();
    await expectResultDialog(page, '완료', '재무 데이터 갱신 작업을 등록했습니다', {
      focus: refreshBtn(page),
    });
    await refreshBtn(page).click();
    await expectResultDialog(page, '오류', '재무 데이터 적재가 이미 대기 중이거나 실행 중입니다.', {
      focus: refreshBtn(page),
    });
    expect(await finJobCount(db)).toBe(1);
  });

  test('키보드만으로 실행한다 (버튼 포커스 → Enter → 확인(Enter) → 포커스 복귀)', async ({
    page,
  }) => {
    await loginAsAdminApi(page);
    await page.goto('/status');
    await refreshBtn(page).focus();
    await expect(refreshBtn(page)).toBeFocused();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: /^완료/ });
    await expect(dialog).toContainText('재무 데이터 갱신 작업을 등록했습니다');
    await page.keyboard.press('Enter'); // 확인 버튼이 기본 포커스
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(refreshBtn(page)).toBeFocused();
    expect(await finJobCount(db)).toBe(1);
  });

  test('방문자 API 호출은 401 이고 작업이 생기지 않는다', async ({ page }) => {
    const res = await page.request.post('/api/admin/financials/refresh', {
      headers: { 'X-Requested-With': 'fetch' },
    });
    expect(res.status()).toBe(401);
    expect(await finJobCount(db)).toBe(0);
  });

  test('axe 심각·치명 위반이 없고 가로 스크롤이 없다 (관리자: 실패 목록 + 버튼, 방문자: 표)', async ({
    page,
  }) => {
    await seedFinPeriods(db);
    await page.goto('/status');
    await expect(page.getByTestId('fin-period-row')).toHaveCount(3);
    await expectNoSeriousAxe(page, '[재무 / 방문자]');
    await expectNoHorizontalScroll(page, '[재무 / 방문자]');
    await loginAsAdminApi(page);
    await page.goto('/status');
    await expect(page.getByTestId('fin-failure')).toHaveCount(2);
    await expectNoSeriousAxe(page, '[재무 / 관리자]');
    await expectNoHorizontalScroll(page, '[재무 / 관리자]');
  });
});

// ---------------------------------------------------------------------------------------------------------
// P4-M1: 지분·주주 데이터 적재 현황 (P4-19) — 공개 집계(출처별 회사 수·마지막 성공·실패 항목 수·마지막 실행) + 관리자 전용 항목 실패 목록
// ---------------------------------------------------------------------------------------------------------
test.describe('P4-M1: 지분 데이터 적재 현황', () => {
  const sources = (page: Page) => page.getByTestId('ownership-source-row');

  test('적재 기록이 없으면 빈 상태 문구, 작업 없음, 마지막 실행 없음이고 출처 5개가 모두 0개로 보인다 (관리자 버튼 없음)', async ({
    page,
  }) => {
    await page.goto('/status');
    await expect(page.getByRole('heading', { name: '지분 데이터 적재', level: 2 })).toBeVisible();
    await expect(page.getByTestId('ownership-empty')).toContainText(
      '지분 데이터를 아직 불러오지 않았습니다.',
    );
    await expect(page.getByTestId('ownership-job')).toContainText('없음');
    await expect(page.getByTestId('ownership-run')).toContainText('없음');
    await expect(sources(page)).toHaveCount(5);
    await expect(sources(page)).toHaveText([/0개/, /0개/, /0개/, /0개/, /0개/]);
    await expect(page.getByTestId('ownership-deferred')).toHaveCount(0);
    // 이 마일스톤에는 지분 갱신 버튼이 없다 (P4-M2)
    await expect(page.getByRole('button', { name: /지분/ })).toHaveCount(0);
  });

  test('출처 5개가 고정 순서로 보이고 방문자도 회사 수·마지막 성공(KST)·실패 항목 수·마지막 실행·보류 안내를 본다', async ({
    page,
  }) => {
    await seedOwnership(db, LNF.code);
    await page.goto('/status');
    await expect(page.getByTestId('ownership-empty')).toHaveCount(0);
    await expect(sources(page)).toHaveCount(5);
    const order = await sources(page).evaluateAll((els) =>
      els.map((e) => e.getAttribute('data-source')),
    );
    expect(order).toEqual(['majorstock', 'd001_list', 'hyslr', 'hyslr_chg', 'stock_tot']);
    const row = (key: string) =>
      page.locator(`[data-testid="ownership-source-row"][data-source="${key}"]`);
    await expect(row('majorstock')).toContainText('1개');
    await expect(row('majorstock').locator('td').nth(3)).toHaveText('0개');
    await expect(row('hyslr').locator('td').nth(1)).toHaveText('1개'); // 2025 ok
    await expect(row('hyslr').locator('td').nth(3)).toHaveText('1개'); // 2024 실패는 공개 집계에 수로만
    await expect(row('stock_tot').locator('td').nth(1)).toHaveText('0개');
    await expect(row('stock_tot').locator('td').nth(3)).toHaveText('1개');
    await expect(row('d001_list').locator('td').nth(1)).toHaveText('0개');
    await expect(row('majorstock').locator('time')).toHaveAttribute(
      'datetime',
      /^\d{4}-\d{2}-\d{2}T/,
    );
    await expect(row('majorstock').locator('td').nth(2)).toHaveText(
      /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/,
    );
    // 마지막 실행: 보류 + 사유 + 보류 시작
    await expect(page.getByTestId('ownership-run')).toContainText('보류 (자동 재개 예정)');
    await expect(page.getByTestId('ownership-deferred')).toContainText('일일 소프트 상한 도달');
    await expect(page.getByTestId('ownership-deferred')).toContainText('보류 시작:');
    // soft_cap 은 일일 상한이 초기화되는 다음 날(KST)에 재개한다 (호출 중단 해제 문구가 아니다)
    await expect(page.getByTestId('ownership-deferred')).toContainText(
      '일일 상한이 초기화되는 다음 날(KST)에 자동으로 재개합니다.',
    );
    await expect(page.getByTestId('ownership-deferred')).not.toContainText(
      '해제 후 자동 재개합니다.',
    );
    // 표 머리글(scope=col)과 키보드로 스크롤 가능한 영역
    await expect(
      page.locator('[data-testid="ownership-status"] th[scope="col"]').first(),
    ).toBeVisible();
    await expect(page.getByTestId('ownership-table-region')).toHaveAttribute('tabindex', '0');
    await expect(
      page.getByRole('region', { name: /출처별 지분 데이터 적재 현황 표/ }),
    ).toBeVisible();
  });

  test('방문자: 실패 목록이 없고 HTML(RSC 페이로드 포함)에 오류 코드·실패 목록 제목이 한 번도 나오지 않는다 (집계 수는 그대로)', async ({
    page,
  }) => {
    await seedOwnership(db, LNF.code);
    const html = await (await page.request.get('/status')).text();
    expect(html).toContain('__next_f');
    expect(html).toContain('지분 데이터 적재'); // 공개 집계는 그대로
    expect(html).toContain('최대주주 현황');
    for (const needle of OWN_ADMIN_ONLY_STRINGS) {
      expect(html, `방문자 HTML 에 "${needle}" 가 있습니다`).not.toContain(needle);
    }
    await page.goto('/status');
    await expect(page.getByTestId('ownership-failures')).toHaveCount(0);
    await expect(page.getByTestId('ownership-failure')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: '실패 항목 (관리자 전용)' })).toHaveCount(0);
  });

  test('방문자의 클라이언트 탐색(RSC 요청) 응답에도 지분 관리자 전용 문자열이 없다', async ({
    page,
  }) => {
    await seedOwnership(db, LNF.code);
    const bodies: string[] = [];
    page.on('response', async (res) => {
      const type = res.headers()['content-type'] ?? '';
      if (res.url().includes('/status') && type.includes('text/x-component')) {
        bodies.push(await res.text().catch(() => ''));
      }
    });
    await page.goto('/feed');
    await page.getByRole('navigation').getByRole('link', { name: '상태' }).first().click();
    await expect(page).toHaveURL(/\/status$/);
    await expect(sources(page)).toHaveCount(5);
    expect(bodies.length).toBeGreaterThan(0);
    for (const body of bodies) {
      for (const needle of OWN_ADMIN_ONLY_STRINGS) expect(body, needle).not.toContain(needle);
    }
  });

  test('관리자: 항목 실패가 최근 시도 순으로 회사·출처·연도·오류 라벨·코드·연속 실패·시각(KST)과 함께 보인다', async ({
    page,
  }) => {
    await seedOwnership(db, LNF.code);
    await loginAsAdminApi(page);
    await page.goto('/status');
    await expect(
      page.getByRole('heading', { name: '실패 항목 (관리자 전용)', level: 3 }),
    ).toBeVisible();
    const items = page.getByTestId('ownership-failure');
    await expect(items).toHaveCount(2);
    // 더 최근(30분 전) 실패가 먼저: 주식의 총수 2025, 상태 코드 021
    await expect(items.nth(0)).toContainText(LNF.name);
    await expect(items.nth(0)).toContainText(`(${LNF.code})`);
    await expect(items.nth(0)).toContainText('주식의 총수');
    await expect(items.nth(0)).toContainText('2025');
    await expect(items.nth(0)).toContainText(`코드 ${OWN_ADMIN_ONLY.errorClassB}`);
    // 라벨 표에 없는 코드는 '기타 오류 (코드 x)' 로 코드가 한 번만 보인다 (상태 코드 021 은 덧붙는다)
    await expect(items.nth(0).locator('td').nth(3)).toHaveText(
      `기타 오류 (코드 ${OWN_ADMIN_ONLY.errorClassB}, 상태 코드 ${OWN_ADMIN_ONLY.dartStatusB})`,
    );
    await expect(items.nth(0)).toContainText('1회');
    await expect(items.nth(1)).toContainText('최대주주 현황');
    await expect(items.nth(1)).toContainText('2024');
    await expect(items.nth(1)).toContainText(`코드 ${OWN_ADMIN_ONLY.errorClassA}`);
    await expect(items.nth(1).locator('td').nth(3)).toHaveText(
      `기타 오류 (코드 ${OWN_ADMIN_ONLY.errorClassA})`,
    );
    await expect(items.nth(1)).toContainText('2회');
    await expect(items.nth(1).locator('time')).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}T/);
    await expect(page.getByTestId('ownership-failures-region')).toHaveAttribute('tabindex', '0');
    // 관리자도 공개 집계는 방문자와 같다
    await expect(
      page.locator('[data-testid="ownership-source-row"][data-source="hyslr"] td').nth(3),
    ).toHaveText('1개');
  });

  test('관리자: 실패가 없으면 "기록된 실패 항목이 없습니다." 가 보인다', async ({ page }) => {
    await seedOwnership(db, LNF.code);
    await db.execute(sql`DELETE FROM own_period_report WHERE status = 'failed'`);
    await loginAsAdminApi(page);
    await page.goto('/status');
    await expect(page.getByText('기록된 실패 항목이 없습니다.')).toBeVisible();
    await expect(page.getByTestId('ownership-failure')).toHaveCount(0);
  });

  test('보류 중이 아니면 보류 안내가 없고, 완료 실행은 "완료" 로 보인다', async ({ page }) => {
    await seedOwnership(db, LNF.code);
    await db.execute(
      sql`UPDATE system_state SET value = jsonb_set(jsonb_set(value, '{outcome}', '"completed"'), '{deferredSince}', 'null') WHERE key = 'ownership_run'`,
    );
    await db.execute(
      sql`UPDATE system_state SET value = jsonb_set(value, '{stopReason}', 'null') WHERE key = 'ownership_run'`,
    );
    await page.goto('/status');
    await expect(page.getByTestId('ownership-run')).toContainText('완료');
    await expect(page.getByTestId('ownership-deferred')).toHaveCount(0);
  });

  test('보류 안내의 재개 조건 문구가 중단 사유별로 다르다 (halt·soft_cap·중립)', async ({
    page,
  }) => {
    await seedOwnership(db, LNF.code);
    const notice = page.getByTestId('ownership-deferred');
    const cases: Array<{ reason: string | null; text: string; label?: string }> = [
      {
        reason: 'rate_limited',
        text: 'OpenDART 호출 중단이 해제되면 자동으로 재개합니다.',
        label: 'OpenDART 호출 한도 초과',
      },
      { reason: 'soft_cap', text: '일일 상한이 초기화되는 다음 날(KST)에 자동으로 재개합니다.' },
      { reason: 'aborted', text: '다음 실행 때 다시 시도합니다.', label: '작업 중단' },
      { reason: null, text: '다음 실행 때 다시 시도합니다.' },
    ];
    for (const c of cases) {
      await db.execute(
        sql`UPDATE system_state SET value = jsonb_set(value, '{stopReason}', ${JSON.stringify(c.reason)}::jsonb) WHERE key = 'ownership_run'`,
      );
      await page.goto('/status');
      await expect(notice, String(c.reason)).toContainText(c.text);
      if (c.label) await expect(notice, String(c.reason)).toContainText(`사유: ${c.label}.`);
      if (c.reason === null) await expect(notice).not.toContainText('사유:');
      await expect(notice, String(c.reason)).not.toContainText('해제 후 자동 재개합니다.');
    }
  });

  test('활성 지분 갱신 작업 수가 보인다 (대기 중 건수)', async ({ page }) => {
    await db.execute(
      sql`INSERT INTO jobs (queue, status, dedupe_key, payload) VALUES ('ownership.refresh', 'queued', ${`ownership.refresh:${LNF.code}`}, ${JSON.stringify({ corpCode: LNF.code, reason: 'scheduled' })}::jsonb)`,
    );
    await page.goto('/status');
    await expect(page.getByTestId('ownership-job')).toContainText('대기 중 1건');
  });

  test('axe 심각·치명 위반이 없고 가로 스크롤이 없다 (방문자: 표 + 보류 안내, 관리자: 실패 목록)', async ({
    page,
  }) => {
    await seedOwnership(db, LNF.code);
    await page.goto('/status');
    await expect(sources(page)).toHaveCount(5);
    await expectNoSeriousAxe(page, '[지분 / 방문자]');
    await expectNoHorizontalScroll(page, '[지분 / 방문자]');
    await loginAsAdminApi(page);
    await page.goto('/status');
    await expect(page.getByTestId('ownership-failure')).toHaveCount(2);
    await expectNoSeriousAxe(page, '[지분 / 관리자]');
    await expectNoHorizontalScroll(page, '[지분 / 관리자]');
  });

  test('관리자 라우트: 방문자 호출은 401 이고 작업이 생기지 않는다', async ({ page }) => {
    const res = await page.request.post('/api/admin/ownership/refresh', {
      headers: { 'X-Requested-With': 'fetch' },
      data: { corpCode: LNF.code },
    });
    expect(res.status()).toBe(401);
    expect(await ownershipJobCount(db)).toBe(0);
  });

  test('관리자 라우트: 관심 회사 → 202 {jobId}, 같은 회사 다시 → 409 already_running, 관심 회사가 아님 → 404 (작업 1건)', async ({
    page,
  }) => {
    await loginAsAdminApi(page);
    const post = (corpCode: string) =>
      page.request.post('/api/admin/ownership/refresh', {
        headers: { 'X-Requested-With': 'fetch' },
        data: { corpCode },
      });
    const first = await post(LNF.code);
    expect(first.status()).toBe(202);
    expect(Object.keys(await first.json())).toEqual(['jobId']);
    const dup = await post(LNF.code);
    expect(dup.status()).toBe(409);
    expect(((await dup.json()) as { error: { code: string } }).error.code).toBe('already_running');
    const outsider = await post('00999999');
    expect(outsider.status()).toBe(404);
    expect(((await outsider.json()) as { error: { code: string } }).error.code).toBe('not_watched');
    expect(await ownershipJobCount(db)).toBe(1);
  });
});

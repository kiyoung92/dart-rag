// M4 E2E: 상태 화면의 Slack 전송 섹션 (M4-17, D8) — 워커 보고(사용 중/사용 안 함/보고 없음), 상태별 건수, 결과 불명·실패 최근 항목.
// 데이터는 테스트 DB 에 직접 시드한다 (워커·Slack 없음, 실제 외부 호출 없음). 1280 / 375 프로젝트에서 모두 실행된다.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { createTestDb } from '../support/db';
import { addAlert, addDelivery, resetAlertData, setSlackReport } from './support/alerts-data';
import { LNF, POSCO, addMember, rno } from './support/feed-data';

const { db, close } = createTestDb({ max: 2 });

test.afterAll(async () => {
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
  await resetAlertData(db);
  await addMember(db, LNF.code);
  await addMember(db, POSCO.code);
});

test('워커 보고가 없으면 "워커 보고 없음", 모든 상태 건수는 0건이고 문제 항목이 없다는 안내가 보인다', async ({
  page,
}) => {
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

test('결과 불명·실패 최근 항목: 상태·회사·상세 링크·오류 문구·시각, 정상 전송은 나오지 않는다', async ({
  page,
}) => {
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

test('최근 항목은 10건까지만 보인다', async ({ page }) => {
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

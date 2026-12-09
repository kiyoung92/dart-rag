// M2 E2E: 시장 구분 갱신 — 설정 화면 관리자 버튼(MK3: 등록만, 202 / 409), 방문자에게는 버튼 없음, 상태 화면 섹션(MK1/MK4).
// 워커는 띄우지 않으므로 작업은 queued 로 남는다. 실제 OpenDART 호출은 없다.
import { expect, test } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { createTestDb } from '../support/db';
import {
  MARKET_SYNC_ERROR_CODES,
  MARKET_SYNC_ERROR_LABELS,
} from '../../src/lib/market-sync-errors';
import { E2E_BASE_URL } from './support/env';
import { resetFeedData, setCorpCls } from './support/feed-data';
import { expectResultDialog, loginViaUi } from './support/ui';

const { db, close } = createTestDb({ max: 2 });

test.beforeEach(async () => {
  await resetFeedData(db);
  await db.execute(sql`TRUNCATE TABLE admin_session, login_attempt RESTART IDENTITY CASCADE`);
});
test.afterAll(async () => {
  await resetFeedData(db);
  await close();
});

const TITLE = '시장 구분 갱신';

const jobRows = async () =>
  (await db.execute(sql`SELECT queue, status, payload FROM jobs ORDER BY id`)).rows as Array<{
    queue: string;
    status: string;
    payload: Record<string, unknown>;
  }>;

test.describe('설정: 시장 구분 갱신 버튼', () => {
  test('방문자에게는 버튼이 없고 시장 구분 현황만 읽기 전용으로 보인다', async ({ page }) => {
    await page.goto('/settings');
    await expect(page.getByRole('button', { name: '시장 구분 갱신' })).toHaveCount(0);
    await expect(page.getByText('시장 미확인 상장사')).toBeVisible();
    await expect(page.getByText('마지막 갱신')).toBeVisible();
  });

  test('관리자: 클릭하면 작업만 등록되고(202) 성공 안내가 보이며, 다시 누르면 409 안내', async ({
    page,
  }) => {
    const origin = new URL(E2E_BASE_URL).origin;
    let external = 0;
    page.on('request', (req) => {
      const u = req.url();
      if (/^(data|blob|about):/.test(u)) return;
      if (new URL(u).origin !== origin) external++;
    });
    await loginViaUi(page);
    const button = page.getByRole('button', { name: '시장 구분 갱신' });
    await expect(button).toBeVisible();
    await button.click();
    await expectResultDialog(page, '완료', '시장 구분 갱신 작업을 등록했습니다', { title: TITLE });
    expect(await jobRows()).toEqual([
      { queue: 'master.market_sync', status: 'queued', payload: { reason: 'manual' } },
    ]);

    await button.click();
    await expectResultDialog(page, '오류', '이미 대기 중이거나 실행 중', { title: TITLE });
    expect(await jobRows()).toHaveLength(1);
    expect(external).toBe(0);
  });

  test('다른 큐(master.sync)가 대기 중이어도 시장 구분 갱신은 등록된다', async ({ page }) => {
    await loginViaUi(page);
    await page.getByRole('button', { name: '마스터 동기화 실행' }).click();
    await expectResultDialog(page, '완료', '회사 마스터 동기화 작업을 등록했습니다', {
      title: '회사 마스터 동기화',
    });
    await page.getByRole('button', { name: '시장 구분 갱신' }).click();
    await expectResultDialog(page, '완료', '시장 구분 갱신 작업을 등록했습니다', { title: TITLE });
    expect((await jobRows()).map((j) => j.queue).sort()).toEqual([
      'master.market_sync',
      'master.sync',
    ]);
  });
});

test.describe('상태 화면: 시장 구분 갱신 섹션', () => {
  test('실행 기록이 없으면 마지막 갱신 "없음", 최근 실행 "없음", 시장 미확인 상장사 수를 보여준다', async ({
    page,
  }) => {
    const unknown = Number(
      (
        (
          await db.execute(
            sql`SELECT count(*)::int AS n FROM corp WHERE stock_code IS NOT NULL AND corp_cls IS NULL`,
          )
        ).rows[0] as { n: number }
      ).n,
    );
    await page.goto('/status');
    await expect(page.getByRole('heading', { name: '시장 구분 갱신', level: 2 })).toBeVisible();
    const section = page.locator('section[aria-labelledby="market-heading"]');
    await expect(section.getByText('시장 미확인 상장사')).toBeVisible();
    await expect(section.locator('dd').first()).toHaveText(`${unknown.toLocaleString('ko-KR')}개`);
    await expect(section.getByText('마지막 갱신')).toBeVisible();
    await expect(section.getByText('최근 실행')).toBeVisible();
    await expect(section.getByText('없음')).toHaveCount(2);
  });

  test('실행 기록이 있으면 마지막 갱신 시각(KST), 실행 상태·갱신 건수·사유를 보여준다', async ({
    page,
  }) => {
    await setCorpCls(db, '00398701', 'Y');
    await db.execute(sql`
      INSERT INTO system_state (key, value, updated_at) VALUES ('market_sync', ${JSON.stringify({
        status: 'partial',
        startedAt: '2026-03-03T00:00:00.000Z',
        finishedAt: '2026-03-03T00:05:00.000Z',
        updatedCount: 42,
        remainingUnknown: 7,
        error: 'soft_cap',
        lastSuccessAt: '2026-03-01T03:00:00.000Z',
      })}::jsonb, now())
    `);
    await page.goto('/status');
    const section = page.locator('section[aria-labelledby="market-heading"]');
    await expect(section.locator('time').first()).toHaveText('2026-03-01 12:00');
    await expect(section.getByText('일부 완료')).toBeVisible();
    await expect(section).toContainText('갱신 42개');
    await expect(section).toContainText('사유: 일일 호출 소프트 상한 도달로 보류');
    await expect(section).not.toContainText('soft_cap');
    await expect(section).toContainText('2026-03-03 09:00');
  });

  test('설정 화면(방문자)에도 같은 현황이 보인다 (MK4: 시장 라벨이 채워진 뒤 시장 미확인 수가 줄어든다)', async ({
    page,
  }) => {
    await page.goto('/settings');
    const before = await page.locator('dt:has-text("시장 미확인 상장사") + dd').first().innerText();
    await setCorpCls(db, '00398701', 'Y');
    await page.reload();
    const after = await page.locator('dt:has-text("시장 미확인 상장사") + dd').first().innerText();
    const num = (t: string) => Number(t.replace(/[^0-9]/g, ''));
    expect(num(after)).toBe(num(before) - 1);
  });
});

test.describe('상태 화면: 실행 사유는 한국어 라벨로 보인다 (F2)', () => {
  const put = (error: string | null) =>
    db.execute(sql`
      INSERT INTO system_state (key, value, updated_at) VALUES ('market_sync', ${JSON.stringify({
        status: 'partial',
        startedAt: '2026-03-03T00:00:00.000Z',
        finishedAt: '2026-03-03T00:05:00.000Z',
        updatedCount: 1,
        remainingUnknown: 2,
        error,
        lastSuccessAt: null,
      })}::jsonb, now())
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
    `);

  test('모든 고정 오류 코드가 코드 문자열 없이 한국어 라벨로 표시된다', async ({ page }) => {
    for (const code of MARKET_SYNC_ERROR_CODES) {
      await put(code);
      await page.goto('/status');
      const section = page.locator('section[aria-labelledby="market-heading"]');
      await expect(section, code).toContainText(`사유: ${MARKET_SYNC_ERROR_LABELS[code]}`);
      await expect(section, code).not.toContainText(code);
    }
  });

  test('몇 가지 라벨은 문구 그대로 확인한다', async ({ page }) => {
    const cases: Array<[string, string]> = [
      ['call_limit_reached', '실행당 기업개황 호출 한도 도달'],
      ['maintenance', 'DART 점검으로 중단'],
      ['phase_b_failed', '기업개황 조회가 연속으로 실패'],
    ];
    for (const [code, label] of cases) {
      await put(code);
      await page.goto('/status');
      await expect(page.locator('section[aria-labelledby="market-heading"]')).toContainText(label);
    }
  });

  test('이전 형식/알 수 없는 코드는 내부 오류로 표시되고 원문 코드는 노출되지 않는다', async ({
    page,
  }) => {
    await put('phase_b_http_5xx');
    await page.goto('/status');
    const section = page.locator('section[aria-labelledby="market-heading"]');
    await expect(section).toContainText('사유: 내부 오류');
    await expect(section).not.toContainText('phase_b_http_5xx');
  });

  test('오류가 없으면 사유 문구가 없다', async ({ page }) => {
    await put(null);
    await page.goto('/status');
    await expect(page.locator('section[aria-labelledby="market-heading"]')).not.toContainText(
      '사유',
    );
  });
});

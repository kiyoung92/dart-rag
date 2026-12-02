// H7 (ADR-034): APP_ENCRYPTION_KEY 없이 뜬 웹 서버(포트 3101, playwright.config.ts 의 두 번째 webServer)에서의 설정 화면.
// - (a) 키를 저장할 수 없다는 안내 표시
// - (b) Claude/OpenAI 카드의 키 입력과 "API 키 저장" 버튼이 비활성이고 카드에 사유 문구가 보인다
// - (c) 같은 출처 API 로 직접 저장해도 412 encryption_not_configured
// - (d) DB 에 암호문이 저장되지 않는다
// - (e) 제공자 선택과 연결 테스트(작업 등록)는 키 없이도 동작한다
// 이 스펙은 no-encryption-key 프로젝트에서만 실행된다 (desktop/mobile 은 testIgnore). 합성 값만 사용한다.
import { expect, test, type Page } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { createTestDb } from '../support/db';
import { E2E_NO_KEY_BASE_URL } from './support/env';
import { finishConnectionTest, resetLlmData, waitForJob } from './support/llm-data';
import { expectResultDialog, loginViaUi } from './support/ui';

const { db, close } = createTestDb({ max: 2 });

const CLAUDE = 'Claude (Anthropic)';
const OPENAI = 'OpenAI';
const OLLAMA = 'Ollama (로컬)';
/** 합성 API 키 (벤더 접두어 없음, 실제 값과 무관) */
const EXAMPLE_KEY = 'example-no-key-server-0987654321';

test.beforeEach(async () => {
  await resetLlmData(db);
  await db.execute(sql`TRUNCATE TABLE admin_session, login_attempt RESTART IDENTITY CASCADE`);
});
test.afterAll(async () => {
  await resetLlmData(db);
  await close();
});

const llmSection = (page: Page) => page.getByRole('region', { name: 'LLM 설정' });
const card = (page: Page, name: string) => llmSection(page).getByRole('region', { name });
const keyedRows = async () =>
  (
    await db.execute(
      sql`SELECT provider FROM llm_provider_config WHERE api_key_ciphertext IS NOT NULL`,
    )
  ).rows;

test.describe('APP_ENCRYPTION_KEY 없는 서버: 설정 화면 (H7)', () => {
  test.beforeEach(async ({ page }) => {
    // 이 프로젝트의 baseURL 이 키 없는 서버(3101)인지 먼저 확인한다 (잘못된 서버에서 통과하지 않도록)
    await loginViaUi(page);
    expect(new URL(page.url()).origin).toBe(new URL(E2E_NO_KEY_BASE_URL).origin);
  });

  test('(a) 키를 저장할 수 없다는 경고 안내가 보인다', async ({ page }) => {
    const section = llmSection(page);
    await expect(section.getByText('API 키를 저장할 수 없습니다.')).toBeVisible();
    await expect(section).toContainText('서버에 APP_ENCRYPTION_KEY 가 설정되어 있지 않습니다');
    await expect(section).toContainText('openssl rand -base64 32');
  });

  test('(b) Claude/OpenAI 카드: 키 입력과 "API 키 저장" 은 비활성이고 사유 문구가 보인다', async ({
    page,
  }) => {
    for (const [name, short] of [
      [CLAUDE, 'Claude'],
      [OPENAI, 'OpenAI'],
    ] as const) {
      const c = card(page, name);
      const input = c.getByLabel(`새 ${short} API 키`);
      await expect(input).toBeDisabled();
      await expect(c.getByRole('button', { name: 'API 키 저장' })).toBeDisabled();
      await expect(c).toContainText('서버에 APP_ENCRYPTION_KEY 가 없어 키를 저장할 수 없습니다');
      // 비활성 입력에는 입력할 수 없다
      await expect(input).toHaveValue('');
    }
    // Ollama 는 키가 없는 제공자라 키 입력 자체가 없다
    await expect(card(page, OLLAMA).getByLabel(/API 키/)).toHaveCount(0);
  });

  test('(c) 같은 출처 API 로 직접 저장해도 412 encryption_not_configured 이고 (d) 아무것도 저장되지 않는다', async ({
    page,
  }) => {
    for (const provider of ['anthropic', 'openai']) {
      const res = await page.request.put(`/api/admin/llm/providers/${provider}/api-key`, {
        headers: { 'X-Requested-With': 'fetch' },
        data: { apiKey: EXAMPLE_KEY },
      });
      expect(res.status(), provider).toBe(412);
      const body = (await res.json()) as { error: { code: string; message: string } };
      expect(body.error.code).toBe('encryption_not_configured');
      expect(body.error.message).toMatch(/[가-힣]/);
      expect(JSON.stringify(body)).not.toContain(EXAMPLE_KEY);
    }
    // (d) 암호문 행이 없고, 평문 키가 DB 어디에도 없다
    expect(await keyedRows()).toHaveLength(0);
    const dump = (
      await db.execute(sql`SELECT row_to_json(t)::text AS j FROM llm_provider_config t`)
    ).rows as Array<{ j: string }>;
    expect(dump.some((r) => r.j.includes(EXAMPLE_KEY))).toBe(false);
    // 화면에도 새로고침 후 저장된 키 표시가 없다
    await page.reload();
    await expect(card(page, CLAUDE)).not.toContainText('끝 4자리');
  });

  test('(c) 세션 없이 호출하면 412 가 아니라 401 이다 (인증이 먼저)', async ({ playwright }) => {
    const anon = await playwright.request.newContext({ baseURL: E2E_NO_KEY_BASE_URL });
    try {
      const res = await anon.put('/api/admin/llm/providers/anthropic/api-key', {
        headers: { 'X-Requested-With': 'fetch' },
        data: { apiKey: EXAMPLE_KEY },
      });
      expect(res.status()).toBe(401);
    } finally {
      await anon.dispose();
    }
    expect(await keyedRows()).toHaveLength(0);
  });

  test('(e) 제공자 선택·적용은 키 없이도 동작한다', async ({ page }) => {
    const section = llmSection(page);
    await section.getByRole('radio', { name: OPENAI }).check();
    await section.getByRole('button', { name: '제공자 적용' }).click();
    await expectResultDialog(page, '완료', '사용할 제공자를 적용했습니다: OpenAI', {
      title: 'LLM 제공자 적용',
    });
    const active = (await db.execute(sql`SELECT active_provider AS p FROM llm_settings`))
      .rows[0] as { p: string };
    expect(active.p).toBe('openai');
  });

  test('(e) 연결 테스트는 키 없이도 작업을 등록하고, 결과(키 없음)를 한국어로 알린다', async ({
    page,
  }) => {
    const button = card(page, CLAUDE).getByRole('button', { name: '연결 테스트' });
    await expect(button).toBeEnabled();
    await button.click();
    const jobId = await waitForJob(db, 'llm.connection_test', 'llm.connection_test:anthropic');
    const job = (await db.execute(sql`SELECT payload FROM jobs WHERE id = ${jobId}`)).rows[0] as {
      payload: unknown;
    };
    expect(job.payload).toEqual({ provider: 'anthropic' }); // 키·모델 없음
    // 워커가 없으므로 결과를 직접 기록한다 (키가 없어 missing_key)
    await finishConnectionTest(db, jobId, 'anthropic', { ok: false, errorCode: 'missing_key' });
    await expectResultDialog(page, '오류', '연결에 실패했습니다: API 키가 설정되지 않았습니다', {
      focus: button,
    });
  });
});

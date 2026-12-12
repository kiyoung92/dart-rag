// M3 E2E: 설정 화면 LLM 설정 (LS1–LS4, LS7, LS10, LS12). 웹 서버만 띄운다 (워커·Ollama·제공자 없음).
// 워커가 하는 일(모델 목록 새로고침, 연결 테스트 결과 기록)은 같은 jobId 로 결과를 DB 에 쓰고 작업을 완료해 흉내 낸다.
// 실제 외부 호출은 없고, 모든 키는 합성 값이다.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { createTestDb } from '../support/db';
import { E2E_BASE_URL } from './support/env';
import {
  completeJob,
  enqueueRaw,
  finishConnectionTest,
  finishModelsRefresh,
  resetLlmData,
  seedForeignKeyRow,
  seedOllamaModels,
  setActiveProvider,
  setProviderModelRow,
  waitForJob,
} from './support/llm-data';
import { fillHydrated, loginViaUi } from './support/ui';

const { db, close } = createTestDb({ max: 2 });

/** 합성 API 키 (벤더 접두어 없음, 실제 값과 무관) */
const KEY = 'e2e-synthetic-key-ABCDEFGH-0987654321';
const KEY_LAST4 = '4321';

/** 폴링(1.5초 간격)을 기다려야 하는 대화상자용 긴 대기 */
const slow = expect.configure({ timeout: 20_000 });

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
const CLAUDE = 'Claude (Anthropic)';
const OPENAI = 'OpenAI';
const OLLAMA = 'Ollama (로컬)';

/** 결과 대화상자를 확인하고 닫는다 (폴링 결과를 기다리므로 긴 대기 사용) */
async function expectDialog(
  page: Page,
  tone: '완료' | '오류' | '안내',
  text: string | RegExp,
  opts: { title?: string; close?: boolean } = {},
): Promise<Locator> {
  const dialog = page.getByRole('dialog', { name: new RegExp(`^${tone}`) });
  await slow(dialog).toBeVisible();
  await expect(dialog).toContainText(text);
  if (opts.title) {
    await expect(dialog.getByRole('heading', { level: 2, name: opts.title })).toBeVisible();
  }
  if (opts.close !== false) {
    await dialog.getByRole('button', { name: '확인' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // 대화상자가 닫힌 뒤 포커스 복원은 React 효과로 한 박자 늦게 일어난다. 그 전에 다음 입력(fill)이 시작되면
    // 선택·Delete 키가 엉뚱한 요소로 가서 입력이 유실되므로, 포커스가 body 를 벗어날 때까지 기다린다.
    await expect
      .poll(() => page.evaluate(() => document.activeElement === document.body), {
        message: '대화상자를 닫은 뒤 포커스가 복원되지 않았습니다',
      })
      .toBe(false);
  }
  return dialog;
}

const scalar = async (query: ReturnType<typeof sql>) =>
  (await db.execute(query)).rows[0] as Record<string, unknown>;

/** 앱 출처 밖으로 나가는 요청을 모은다 */
function trackExternal(page: Page): string[] {
  const origin = new URL(E2E_BASE_URL).origin;
  const external: string[] = [];
  page.on('request', (req) => {
    const url = req.url();
    if (/^(data|blob|about):/.test(url)) return;
    if (new URL(url).origin !== origin) external.push(url);
  });
  return external;
}

test.describe('방문자: 읽기 전용 (LS10)', () => {
  test('제공자와 모델만 보이고 선택 상자·키·테스트 정보·조작 버튼이 없다', async ({ page }) => {
    await setActiveProvider(db, 'openai');
    await setProviderModelRow(db, 'openai', 'gpt-5.1');
    await seedForeignKeyRow(db, 'openai'); // 키 끝자리 wxyz 가 있어도 방문자에게는 보이지 않아야 한다
    await db.execute(sql`
      UPDATE llm_provider_config SET last_test_job_id = 1, last_test_ok = true, last_test_at = now(),
        last_test_model = 'secret-test-model-name' WHERE provider = 'openai'`);
    await seedOllamaModels(db);

    await page.goto('/settings');
    const section = llmSection(page);
    await expect(section).toBeVisible();
    await expect(section).toContainText('OpenAI');
    await expect(section).toContainText('gpt-5.1');
    // 선택 상자(combobox)가 하나도 없다 (settings.spec 의 방문자 검사와 동일 기준)
    await expect(page.getByRole('combobox')).toHaveCount(0);
    await expect(section.getByRole('radio')).toHaveCount(0);
    await expect(section.getByRole('textbox')).toHaveCount(0);
    await expect(section.getByRole('button')).toHaveCount(0);
    for (const name of [
      '제공자 적용',
      '모델 저장',
      'API 키 저장',
      'API 키 삭제',
      '연결 테스트',
      '모델 목록 새로고침',
    ]) {
      await expect(page.getByRole('button', { name })).toHaveCount(0);
    }
    const html = await page.content();
    for (const hidden of [
      'wxyz',
      'secret-test-model-name',
      'bge-m3',
      '새 Claude API 키',
      '새 OpenAI API 키',
    ]) {
      expect(html, hidden).not.toContain(hidden);
    }
  });

  test('저장된 설정이 없으면 .env 설정(사용 안 함)으로 보인다', async ({ page }) => {
    await page.goto('/settings');
    await expect(llmSection(page)).toContainText('사용 안 함');
    await expect(llmSection(page)).toContainText('.env 설정');
    await expect(page.getByRole('combobox')).toHaveCount(0);
  });

  test('세션 없이 LLM 관리 API 를 부르면 모두 401 이고 아무것도 바뀌지 않는다', async ({
    request,
  }) => {
    const CSRF = { 'x-requested-with': 'fetch' };
    const ops = [
      { method: 'GET', path: '/api/admin/llm/settings' },
      { method: 'PUT', path: '/api/admin/llm/settings', data: { activeProvider: 'openai' } },
      { method: 'PUT', path: '/api/admin/llm/providers/openai', data: { model: 'gpt-5.1' } },
      { method: 'PUT', path: '/api/admin/llm/providers/openai/api-key', data: { apiKey: KEY } },
      { method: 'DELETE', path: '/api/admin/llm/providers/openai/api-key' },
      { method: 'POST', path: '/api/admin/llm/providers/openai/test' },
      { method: 'POST', path: '/api/admin/llm/models/refresh' },
    ] as const;
    for (const op of ops) {
      const res = await request.fetch(op.path, {
        method: op.method,
        data: 'data' in op ? op.data : undefined,
        headers: CSRF,
      });
      expect(res.status(), `${op.method} ${op.path}`).toBe(401);
      expect(await res.text()).not.toContain(KEY);
    }
    expect((await scalar(sql`SELECT count(*)::int AS n FROM llm_settings`)).n).toBe(0);
    expect((await scalar(sql`SELECT count(*)::int AS n FROM llm_provider_config`)).n).toBe(0);
    expect((await scalar(sql`SELECT count(*)::int AS n FROM jobs`)).n).toBe(0);
  });
});

test.describe('관리자: 제공자 선택 (LS1)', () => {
  test.beforeEach(async ({ page }) => {
    await loginViaUi(page);
  });

  test('LLM 설정 섹션과 4개 선택지(사용 안 함/Ollama/Claude/OpenAI, mock 없음)가 보이고 저장 전에는 .env 설정으로 표시된다', async ({
    page,
  }) => {
    const section = llmSection(page);
    await expect(section).toBeVisible();
    const group = section.getByRole('group', { name: '사용할 제공자' });
    await expect(group.getByRole('radio')).toHaveCount(4);
    for (const name of ['사용 안 함', OLLAMA, CLAUDE, OPENAI]) {
      await expect(group.getByRole('radio', { name })).toBeVisible();
    }
    await expect(group.getByRole('radio', { name: /mock/i })).toHaveCount(0);
    await expect(group.getByRole('radio', { name: '사용 안 함' })).toBeChecked();
    await expect(section).toContainText('현재 적용: 사용 안 함 · .env 설정');
    // 이미 .env 와 같은 값이라도 DB 에 아직 저장되지 않았으므로 적용할 수 있다
    await expect(section.getByRole('button', { name: '제공자 적용' })).toBeEnabled();
    // 3개 제공자 카드
    for (const name of [OLLAMA, CLAUDE, OPENAI]) await expect(card(page, name)).toBeVisible();
  });

  test('OpenAI 를 선택해 적용하면 저장되고 새로고침해도 유지되며 상태 화면에 제공자와 출처가 반영된다', async ({
    page,
  }) => {
    const section = llmSection(page);
    await section.getByRole('radio', { name: OPENAI }).check();
    await section.getByRole('button', { name: '제공자 적용' }).click();
    await expectDialog(page, '완료', '사용할 제공자를 적용했습니다: OpenAI', {
      title: 'LLM 제공자 적용',
    });
    await expect(section).toContainText('현재 적용: OpenAI · 화면에서 저장한 설정');
    expect((await scalar(sql`SELECT active_provider AS p FROM llm_settings`)).p).toBe('openai');

    await page.reload();
    await expect(llmSection(page).getByRole('radio', { name: OPENAI })).toBeChecked();
    await expect(llmSection(page)).toContainText('현재 적용: OpenAI · 화면에서 저장한 설정');
    await expect(card(page, OPENAI).getByText('적용 중')).toBeVisible();

    await page.goto('/status');
    const providerLine = page.getByText('제공자: OpenAI');
    await expect(providerLine).toBeVisible();
    await expect(providerLine).not.toContainText('(.env)');
  });

  test('상태 화면: 저장된 설정이 없으면 env 값에 "(.env)" 가 붙는다', async ({ page }) => {
    await page.goto('/status');
    await expect(page.getByText('제공자: 사용 안 함 (.env)')).toBeVisible();
  });

  test('DB 에 저장된 "사용 안 함" 도 명시적 설정으로 취급한다 (적용 버튼 비활성)', async ({
    page,
  }) => {
    const section = llmSection(page);
    await section.getByRole('radio', { name: OLLAMA }).check();
    await section.getByRole('button', { name: '제공자 적용' }).click();
    await expectDialog(page, '완료', 'Ollama (로컬)');
    await section.getByRole('radio', { name: '사용 안 함' }).check();
    await section.getByRole('button', { name: '제공자 적용' }).click();
    await expectDialog(page, '완료', 'LLM 을 사용하지 않도록 적용했습니다');
    await expect(section).toContainText('현재 적용: 사용 안 함 · 화면에서 저장한 설정');
    await expect(section.getByRole('button', { name: '제공자 적용' })).toBeDisabled();
    expect((await scalar(sql`SELECT active_provider AS p FROM llm_settings`)).p).toBe('none');
  });

  test('제공자를 바꿔도 외부 요청은 0회다', async ({ page }) => {
    const external = trackExternal(page);
    await llmSection(page).getByRole('radio', { name: CLAUDE }).check();
    await llmSection(page).getByRole('button', { name: '제공자 적용' }).click();
    await expectDialog(page, '완료', 'Claude (Anthropic)');
    expect(external).toEqual([]);
  });
});

test.describe('관리자: Ollama 모델 선택·새로고침 (LS2, LS3)', () => {
  test.beforeEach(async ({ page }) => {
    await loginViaUi(page);
  });

  test('저장된 목록이 없으면 안내만 보이고 선택지는 ".env 설정 사용" 뿐이다', async ({ page }) => {
    const select = page.getByLabel('Ollama 모델', { exact: true });
    await expect(select.locator('option')).toHaveText(['(.env 설정 사용)']);
    await expect(card(page, OLLAMA)).toContainText('아직 모델 목록을 불러오지 않았습니다');
    await expect(card(page, OLLAMA)).toContainText('선택할 수 있는 모델이 없습니다');
    await expect(card(page, OLLAMA)).toContainText(
      'Ollama 주소는 서버 .env 의 OLLAMA_BASE_URL 로만 설정합니다',
    );
    // 주소를 입력하는 컨트롤은 없다
    await expect(card(page, OLLAMA).getByRole('textbox')).toHaveCount(0);
  });

  test('시드된 목록: 텍스트 생성 4개만 선택지에 나오고 bge-m3 는 제외 목록 텍스트로만 보인다', async ({
    page,
  }) => {
    await seedOllamaModels(db);
    await page.reload();
    const select = page.getByLabel('Ollama 모델', { exact: true });
    await expect(select.locator('option')).toHaveText([
      '(.env 설정 사용)',
      'exaone3.5:7.8b · 7.8B',
      'llama3.1:8b · 8.0B',
      'qwen2.5:7b · 7.6B',
      'qwen3:8b · 8.2B',
    ]);
    await expect(select.locator('option', { hasText: 'bge-m3' })).toHaveCount(0);
    await expect(card(page, OLLAMA)).toContainText('텍스트 생성 모델 4개');
    await expect(card(page, OLLAMA)).toContainText(
      '제외된 모델 1개: bge-m3:latest (텍스트 생성 미지원 (임베딩 등))',
    );
  });

  test('모델을 고르면 "모델 저장" 이 켜지고 저장하면 DB 에 반영되며, ".env 설정 사용" 으로 되돌릴 수 있다', async ({
    page,
  }) => {
    await seedOllamaModels(db);
    await page.reload();
    const select = page.getByLabel('Ollama 모델', { exact: true });
    const save = card(page, OLLAMA).getByRole('button', { name: '모델 저장' });
    await expect(save).toBeDisabled();
    await select.selectOption('qwen3:8b');
    await expect(save).toBeEnabled();
    // 저장하지 않은 변경이 있으면 연결 테스트를 막고 이유를 말해 준다
    await expect(card(page, OLLAMA).getByRole('button', { name: '연결 테스트' })).toBeDisabled();
    await expect(card(page, OLLAMA)).toContainText('저장 후 테스트하세요');
    await save.click();
    await expectDialog(page, '완료', '모델을 저장했습니다: qwen3:8b', {
      title: 'Ollama 모델 저장',
    });
    expect(
      (await scalar(sql`SELECT model AS m FROM llm_provider_config WHERE provider = 'ollama'`)).m,
    ).toBe('qwen3:8b');
    await expect(card(page, OLLAMA).getByRole('button', { name: '연결 테스트' })).toBeEnabled();

    await select.selectOption('');
    await save.click();
    await expectDialog(page, '완료', '저장된 모델을 비웠습니다');
    expect(
      (await scalar(sql`SELECT model AS m FROM llm_provider_config WHERE provider = 'ollama'`)).m,
    ).toBeNull();
  });

  test('저장된 모델이 목록에서 사라지면 "(목록에 없음)" 으로 표시된다', async ({ page }) => {
    await seedOllamaModels(db);
    await setProviderModelRow(db, 'ollama', 'gone-model:1b');
    await page.reload();
    await expect(
      page
        .getByLabel('Ollama 모델', { exact: true })
        .locator('option', { hasText: 'gone-model:1b (목록에 없음)' }),
    ).toHaveCount(1);
    await expect(page.getByLabel('Ollama 모델', { exact: true })).toHaveValue('gone-model:1b');
  });

  test('목록에 없는 모델 저장은 서버가 409 로 거부하고 오류 대화상자로 알린다 (API 직접 호출)', async ({
    page,
  }) => {
    await seedOllamaModels(db);
    const res = await page.request.put('/api/admin/llm/providers/ollama', {
      headers: { 'x-requested-with': 'fetch' },
      data: { model: 'bge-m3:latest' },
    });
    expect(res.status()).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      'model_not_available',
    );
    expect((await scalar(sql`SELECT count(*)::int AS n FROM llm_provider_config`)).n).toBe(0);
  });

  test('"모델 목록 새로고침": 202 로 작업만 등록하고 (페이로드 reason=manual) 워커 결과가 오면 완료 대화상자와 선택지가 갱신된다', async ({
    page,
  }) => {
    const external = trackExternal(page);
    const button = card(page, OLLAMA).getByRole('button', { name: '모델 목록 새로고침' });
    await button.click();
    await expect(card(page, OLLAMA).getByRole('button', { name: '새로고침 중…' })).toBeDisabled();
    const jobId = await waitForJob(db, 'llm.models_refresh', 'llm.models_refresh');
    const row = await scalar(sql`SELECT payload, max_attempts AS m FROM jobs WHERE id = ${jobId}`);
    expect(row.payload).toEqual({ reason: 'manual' });
    expect(row.m).toBe(1);

    await finishModelsRefresh(db, jobId);
    await expectDialog(page, '완료', '텍스트 생성 모델 4개를 찾았습니다 (제외 1개).', {
      title: 'Ollama 모델 목록 새로고침',
    });
    await expect(page.getByLabel('Ollama 모델', { exact: true }).locator('option')).toHaveCount(5);
    await expect(button).toBeFocused();
    expect(external).toEqual([]);
  });

  test('새로고침 실패는 오류 대화상자에 고정 사유 라벨을 보이고 이전 목록은 유지된다', async ({
    page,
  }) => {
    await seedOllamaModels(db, { jobId: 1 });
    await page.reload();
    await card(page, OLLAMA).getByRole('button', { name: '모델 목록 새로고침' }).click();
    const jobId = await waitForJob(db, 'llm.models_refresh', 'llm.models_refresh');
    await finishModelsRefresh(db, jobId, { status: 'failed', error: 'network_error' });
    await expectDialog(
      page,
      '오류',
      '모델 목록을 가져오지 못했습니다: 연결 실패 (주소·네트워크 확인). 이전 목록을 유지합니다.',
    );
    await expect(page.getByLabel('Ollama 모델', { exact: true }).locator('option')).toHaveCount(5);
    await expect(card(page, OLLAMA)).toContainText('사유: 연결 실패');
  });

  test('이미 대기 중인 새로고침이 있으면 409 안내(수준: 안내)를 보이고 작업은 늘지 않는다', async ({
    page,
  }) => {
    const id = await enqueueRaw(
      db,
      'llm.models_refresh',
      { reason: 'manual' },
      'llm.models_refresh',
    );
    await page.reload();
    await expect(card(page, OLLAMA)).toContainText(
      `모델 목록 새로고침 작업 ${id}번이 대기 중입니다`,
    );
    await card(page, OLLAMA).getByRole('button', { name: '모델 목록 새로고침' }).click();
    await expectDialog(page, '안내', '이미 대기 중이거나 실행 중', {
      title: 'Ollama 모델 목록 새로고침',
    });
    expect(
      (await scalar(sql`SELECT count(*)::int AS n FROM jobs WHERE queue = 'llm.models_refresh'`)).n,
    ).toBe(1);
  });

  test('작업이 결과 없이 끝나면 "결과를 받지 못했습니다" 오류로 알린다 (작업 실패)', async ({
    page,
  }) => {
    await card(page, OLLAMA).getByRole('button', { name: '모델 목록 새로고침' }).click();
    const jobId = await waitForJob(db, 'llm.models_refresh', 'llm.models_refresh');
    await db.execute(
      sql`UPDATE jobs SET status = 'failed', finished_at = now(), updated_at = now() WHERE id = ${jobId}`,
    );
    await expectDialog(page, '오류', '결과를 받지 못했습니다');
  });
});

test.describe('관리자: 모델 입력과 연결 테스트 (LS7)', () => {
  test.beforeEach(async ({ page }) => {
    await loginViaUi(page);
  });

  test('Claude/OpenAI 모델 입력: 저장·비우기·형식 오류', async ({ page }) => {
    const input = page.getByLabel('Claude 모델', { exact: true });
    await expect(input).toHaveAttribute('placeholder', /기본 claude-opus-5-5/);
    await expect(page.getByLabel('OpenAI 모델', { exact: true })).toHaveAttribute(
      'placeholder',
      /예: gpt-5\.1/,
    );
    const save = card(page, CLAUDE).getByRole('button', { name: '모델 저장' });
    await expect(save).toBeDisabled();

    await fillHydrated(input, 'claude-sonnet-x');
    await expect(card(page, CLAUDE).getByRole('button', { name: '연결 테스트' })).toBeDisabled();
    await save.click();
    await expectDialog(page, '완료', '모델을 저장했습니다: claude-sonnet-x');
    expect(
      (await scalar(sql`SELECT model AS m FROM llm_provider_config WHERE provider = 'anthropic'`))
        .m,
    ).toBe('claude-sonnet-x');

    await fillHydrated(input, 'bad model name');
    await save.click();
    await expectDialog(page, '오류', '모델 이름 형식이 올바르지 않습니다');
    expect(
      (await scalar(sql`SELECT model AS m FROM llm_provider_config WHERE provider = 'anthropic'`))
        .m,
    ).toBe('claude-sonnet-x');

    await fillHydrated(input, '');
    await save.click();
    await expectDialog(page, '완료', '저장된 모델을 비웠습니다');
  });

  test('연결 테스트: 202 로 작업만 등록 → 워커 결과(성공)가 오면 완료 대화상자와 인라인 결과, 포커스 복원', async ({
    page,
  }) => {
    const external = trackExternal(page);
    const button = card(page, CLAUDE).getByRole('button', { name: '연결 테스트' });
    await button.click();
    await expect(card(page, CLAUDE).getByRole('button', { name: '테스트 중…' })).toBeDisabled();
    const jobId = await waitForJob(db, 'llm.connection_test', 'llm.connection_test:anthropic');
    const job = await scalar(sql`SELECT payload, max_attempts AS m FROM jobs WHERE id = ${jobId}`);
    // 작업 페이로드에는 제공자만 있다 (키·모델 없음)
    expect(job.payload).toEqual({ provider: 'anthropic' });
    expect(job.m).toBe(1);

    await finishConnectionTest(db, jobId, 'anthropic', {
      ok: true,
      httpStatus: 200,
      latencyMs: 1234,
      model: 'claude-opus-5-5',
      keySource: 'db',
    });
    await expectDialog(
      page,
      '완료',
      '연결에 성공했습니다. 모델 claude-opus-5-5 · 응답 1.2초 · 키 출처: 화면 등록(DB)',
      {
        title: 'Claude 연결 테스트',
      },
    );
    await expect(button).toBeFocused();
    // 인라인 결과: 색이 아니라 텍스트로 성공 여부를 알린다
    await expect(card(page, CLAUDE)).toContainText('성공');
    await expect(card(page, CLAUDE)).toContainText(
      '모델 claude-opus-5-5 · 1.2초 · 키 출처: 화면 등록(DB)',
    );
    expect(external).toEqual([]);
  });

  test('연결 테스트 실패 결과는 고정 사유 라벨과 HTTP 상태로 알리고 인라인에도 남는다', async ({
    page,
  }) => {
    await card(page, OPENAI).getByRole('button', { name: '연결 테스트' }).click();
    const jobId = await waitForJob(db, 'llm.connection_test', 'llm.connection_test:openai');
    await finishConnectionTest(db, jobId, 'openai', {
      ok: false,
      errorCode: 'auth_failed',
      httpStatus: 401,
      latencyMs: 80,
      model: 'gpt-5.1',
      keySource: 'env',
    });
    await expectDialog(page, '오류', '연결에 실패했습니다: API 키 인증 실패 (HTTP 401)', {
      title: 'OpenAI 연결 테스트',
    });
    await expect(card(page, OPENAI)).toContainText('실패');
    await expect(card(page, OPENAI)).toContainText('API 키 인증 실패 (HTTP 401)');
    await expect(card(page, OPENAI)).toContainText('키 출처: .env');
  });

  test('missing_key 같은 사전 실패도 한국어 라벨로 보인다 (네트워크 호출 없음)', async ({
    page,
  }) => {
    await card(page, CLAUDE).getByRole('button', { name: '연결 테스트' }).click();
    const jobId = await waitForJob(db, 'llm.connection_test', 'llm.connection_test:anthropic');
    await finishConnectionTest(db, jobId, 'anthropic', {
      ok: false,
      errorCode: 'missing_key',
      model: 'claude-opus-5-5',
    });
    await expectDialog(page, '오류', '연결에 실패했습니다: API 키가 설정되지 않았습니다');
  });

  test('같은 제공자의 테스트가 이미 대기 중이면 409 안내, 다른 제공자는 독립적으로 등록된다', async ({
    page,
  }) => {
    const id = await enqueueRaw(
      db,
      'llm.connection_test',
      { provider: 'openai' },
      'llm.connection_test:openai',
    );
    await page.reload();
    await expect(card(page, OPENAI)).toContainText(`연결 테스트 작업 ${id}번이 대기 중입니다`);
    await card(page, OPENAI).getByRole('button', { name: '연결 테스트' }).click();
    await expectDialog(page, '안내', '이미 대기 중이거나 실행 중');
    expect(
      (await scalar(sql`SELECT count(*)::int AS n FROM jobs WHERE queue = 'llm.connection_test'`))
        .n,
    ).toBe(1);

    await card(page, CLAUDE).getByRole('button', { name: '연결 테스트' }).click();
    const claudeJob = await waitForJob(db, 'llm.connection_test', 'llm.connection_test:anthropic');
    expect(claudeJob).toBeGreaterThan(id);
    // 정리: 대기 중 작업을 끝내 폴링이 끝나게 한다
    await finishConnectionTest(db, claudeJob, 'anthropic', {
      ok: true,
      httpStatus: 200,
      latencyMs: 10,
      model: 'm',
      keySource: 'env',
    });
    await expectDialog(page, '완료', '연결에 성공했습니다');
    await completeJob(db, id);
  });

  test('테스트 작업이 결과 없이 실패하면 오류로 알린다', async ({ page }) => {
    await card(page, OLLAMA).getByRole('button', { name: '연결 테스트' }).click();
    const jobId = await waitForJob(db, 'llm.connection_test', 'llm.connection_test:ollama');
    await db.execute(sql`UPDATE jobs SET status = 'dead', finished_at = now() WHERE id = ${jobId}`);
    await expectDialog(page, '오류', '결과를 받지 못했습니다');
  });

  test('llm_call 원장은 건드리지 않는다 (상태 화면의 오늘 요약 LLM 호출 0)', async ({ page }) => {
    await card(page, CLAUDE).getByRole('button', { name: '연결 테스트' }).click();
    const jobId = await waitForJob(db, 'llm.connection_test', 'llm.connection_test:anthropic');
    await finishConnectionTest(db, jobId, 'anthropic', {
      ok: true,
      httpStatus: 200,
      latencyMs: 10,
      model: 'm',
      keySource: 'env',
    });
    await expectDialog(page, '완료', '연결에 성공했습니다');
    expect((await scalar(sql`SELECT count(*)::int AS n FROM llm_call`)).n).toBe(0);
    await page.goto('/status');
    await expect(
      page
        .locator('div', { has: page.locator('dt', { hasText: '오늘 요약 LLM 호출' }) })
        .locator('dd'),
    ).toContainText(/^0 \/ \d+/);
  });
});

test.describe('관리자: API 키 (LS4, LS6)', () => {
  test.beforeEach(async ({ page }) => {
    await loginViaUi(page);
  });

  test('키 입력란은 쓰기 전용이다: password, new-password, 미리 채우지 않음, 라벨', async ({
    page,
  }) => {
    for (const label of ['새 Claude API 키', '새 OpenAI API 키']) {
      const input = page.getByLabel(label, { exact: true });
      await expect(input).toHaveAttribute('type', 'password');
      await expect(input).toHaveAttribute('autocomplete', 'new-password');
      await expect(input).toHaveValue('');
    }
    // Ollama 카드에는 키 입력이 없다
    await expect(card(page, OLLAMA).getByLabel(/API 키/)).toHaveCount(0);
    await expect(card(page, CLAUDE)).toContainText(
      '등록된 키 없음 (.env 키가 있으면 그 값을 사용)',
    );
    await expect(card(page, CLAUDE).getByRole('button', { name: 'API 키 삭제' })).toHaveCount(0);
    await expect(card(page, CLAUDE).getByRole('button', { name: 'API 키 저장' })).toBeDisabled();
  });

  test('키 저장: 끝 4자리만 보이고 입력란이 비워지며, 화면·응답·저장소 어디에도 원문이 없다', async ({
    page,
  }) => {
    const bodies: string[] = [];
    page.on('response', (res) => {
      if (res.url().includes('/api/admin/llm/')) {
        void res.text().then(
          (t) => bodies.push(t),
          () => undefined,
        );
      }
    });
    const external = trackExternal(page);
    const input = page.getByLabel('새 Claude API 키', { exact: true });
    await fillHydrated(input, KEY);
    await card(page, CLAUDE).getByRole('button', { name: 'API 키 저장' }).click();
    await expectDialog(page, '완료', `API 키를 저장했습니다 (…${KEY_LAST4})`, {
      title: 'Claude API 키 저장',
    });

    await expect(input).toHaveValue('');
    await expect(card(page, CLAUDE)).toContainText('등록됨');
    await expect(card(page, CLAUDE)).toContainText(`…${KEY_LAST4}`);
    await expect(card(page, CLAUDE).getByRole('button', { name: 'API 키 삭제' })).toBeVisible();

    // 화면
    expect(await page.content()).not.toContain(KEY);
    expect(await page.evaluate(() => document.body.innerText)).not.toContain(KEY);
    expect(
      await page.evaluate(() =>
        JSON.stringify({ l: { ...localStorage }, s: { ...sessionStorage } }),
      ),
    ).not.toContain(KEY);
    await page.reload();
    expect(await page.content()).not.toContain(KEY);
    await expect(page.getByLabel('새 Claude API 키', { exact: true })).toHaveValue('');
    await expect(card(page, CLAUDE)).toContainText(`…${KEY_LAST4}`);
    // 응답 본문 (저장·재조회)
    await page.waitForTimeout(200);
    expect(bodies.length).toBeGreaterThan(0);
    for (const body of bodies) expect(body).not.toContain(KEY);
    // 저장소: 암호문만 있고 평문은 어떤 컬럼·작업 행에도 없다
    const dump = JSON.stringify(
      (await db.execute(sql`SELECT row_to_json(t)::text AS j FROM llm_provider_config t`)).rows,
    );
    expect(dump).not.toContain(KEY);
    const row = await scalar(sql`
      SELECT octet_length(api_key_iv) AS iv, octet_length(api_key_tag) AS tag, api_key_version AS v,
             api_key_last4 AS last4, api_key_key_id ~ '^[0-9a-f]{16}$' AS key_id_ok,
             position(convert_to(${KEY}, 'UTF8') in api_key_ciphertext) AS pos
      FROM llm_provider_config WHERE provider = 'anthropic'`);
    expect(row).toMatchObject({ iv: 12, tag: 16, v: 1, last4: KEY_LAST4, key_id_ok: true, pos: 0 });
    expect((await scalar(sql`SELECT count(*)::int AS n FROM jobs`)).n).toBe(0);
    expect(external).toEqual([]);
  });

  test('저장한 키를 삭제하면 "등록된 키 없음" 으로 돌아가고 컬럼이 모두 비워진다 (확인 단계 없음)', async ({
    page,
  }) => {
    await fillHydrated(page.getByLabel('새 OpenAI API 키', { exact: true }), KEY);
    await card(page, OPENAI).getByRole('button', { name: 'API 키 저장' }).click();
    await expectDialog(page, '완료', 'API 키를 저장했습니다');
    await card(page, OPENAI).getByRole('button', { name: 'API 키 삭제' }).click();
    await expectDialog(page, '완료', '저장된 API 키를 삭제했습니다', {
      title: 'OpenAI API 키 삭제',
    });
    await expect(card(page, OPENAI)).toContainText('등록된 키 없음');
    await expect(card(page, OPENAI).getByRole('button', { name: 'API 키 삭제' })).toHaveCount(0);
    const row = await scalar(sql`
      SELECT (api_key_ciphertext IS NULL AND api_key_iv IS NULL AND api_key_tag IS NULL AND api_key_last4 IS NULL) AS cleared
      FROM llm_provider_config WHERE provider = 'openai'`);
    expect(row.cleared).toBe(true);
  });

  test('형식이 틀린 키는 서버가 거부하고 오류 대화상자에 입력값을 되풀이하지 않는다', async ({
    page,
  }) => {
    await fillHydrated(page.getByLabel('새 Claude API 키', { exact: true }), 'too-short');
    await card(page, CLAUDE).getByRole('button', { name: 'API 키 저장' }).click();
    const dialog = await expectDialog(page, '오류', 'API 키 형식이 올바르지 않습니다', {
      close: false,
    });
    await expect(dialog).not.toContainText('too-short');
    await dialog.getByRole('button', { name: '확인' }).click();
    expect((await scalar(sql`SELECT count(*)::int AS n FROM llm_provider_config`)).n).toBe(0);
  });

  test('암호화 키가 바뀌어 열 수 없는 저장 키는 "다시 등록 필요" 로 표시되고 새로 저장하면 해소된다 (LS6)', async ({
    page,
  }) => {
    await seedForeignKeyRow(db, 'anthropic');
    await page.reload();
    await expect(card(page, CLAUDE)).toContainText('다시 등록 필요');
    await expect(card(page, CLAUDE)).toContainText(
      '암호화 키가 바뀌어 저장된 키를 쓸 수 없습니다. 다시 등록하세요.',
    );
    await expect(card(page, CLAUDE)).toContainText('…wxyz');
    await fillHydrated(page.getByLabel('새 Claude API 키', { exact: true }), KEY);
    await card(page, CLAUDE).getByRole('button', { name: 'API 키 저장' }).click();
    await expectDialog(page, '완료', 'API 키를 저장했습니다');
    await expect(card(page, CLAUDE)).not.toContainText('다시 등록 필요');
    await expect(card(page, CLAUDE)).toContainText('등록됨');
  });

  test('키를 저장하면 이전 연결 테스트 결과는 지워진다 (LS11)', async ({ page }) => {
    await setProviderModelRow(db, 'openai', 'gpt-5.1');
    await db.execute(sql`
      UPDATE llm_provider_config SET last_test_job_id = 1, last_test_ok = true, last_test_at = now(),
        last_test_model = 'gpt-5.1', last_test_key_source = 'env' WHERE provider = 'openai'`);
    await page.reload();
    await expect(card(page, OPENAI)).toContainText('키 출처: .env');
    await fillHydrated(page.getByLabel('새 OpenAI API 키', { exact: true }), KEY);
    await card(page, OPENAI).getByRole('button', { name: 'API 키 저장' }).click();
    await expectDialog(page, '완료', 'API 키를 저장했습니다');
    await expect(card(page, OPENAI)).toContainText('아직 테스트하지 않았습니다');
  });
});

test.describe('접근성·반응형 (LS12)', () => {
  test.beforeEach(async ({ page }) => {
    await loginViaUi(page);
  });

  test('모든 입력·선택·버튼에 접근 가능한 이름이 있다', async ({ page }) => {
    await seedOllamaModels(db);
    await seedForeignKeyRow(db, 'openai');
    await page.reload();
    for (const label of [
      'Ollama 모델',
      'Claude 모델',
      'OpenAI 모델',
      '새 Claude API 키',
      '새 OpenAI API 키',
    ]) {
      await expect(page.getByLabel(label, { exact: true })).toBeVisible();
    }
    const unnamed = await llmSection(page)
      .locator('input, select, textarea, button')
      .evaluateAll((els) =>
        els
          .filter((el) => {
            const e = el as HTMLElement;
            const labelled =
              (e instanceof HTMLInputElement || e instanceof HTMLSelectElement
                ? (e.labels?.length ?? 0) > 0
                : false) ||
              e.getAttribute('aria-label') ||
              e.getAttribute('aria-labelledby') ||
              (e.textContent ?? '').trim() !== '';
            return !labelled;
          })
          .map((el) => (el as HTMLElement).outerHTML.slice(0, 100)),
      );
    expect(unnamed).toEqual([]);
  });

  test('키보드만으로 제공자를 고르고 적용한다: 포커스가 대화상자 닫은 뒤 body 로 빠지지 않는다', async ({
    page,
  }) => {
    const section = llmSection(page);
    await section.getByRole('radio', { name: OLLAMA }).focus();
    await page.keyboard.press('ArrowDown'); // 라디오 그룹 이동 → Claude
    await expect(section.getByRole('radio', { name: CLAUDE })).toBeChecked();
    await page.keyboard.press('Tab');
    await expect(section.getByRole('button', { name: '제공자 적용' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: /^완료/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // 적용 버튼은 이미 적용되어 비활성화되므로 같은 섹션 안의 다른 컨트롤로 포커스가 간다
    await expect
      .poll(() =>
        page.evaluate(() => {
          const el = document.activeElement;
          return (
            el !== null &&
            el !== document.body &&
            !!el.closest('section[aria-labelledby="llm-settings-heading"]')
          );
        }),
      )
      .toBe(true);
  });

  // F1: 적용에 성공하면 "제공자 적용" 버튼이 비활성화되므로, 닫은 뒤 포커스는 선택된(checked) 라디오로 가야 한다
  // (선택되지 않은 첫 라디오 "사용 안 함" 으로 가면 안 된다).
  for (const closeBy of ['Esc', '확인'] as const) {
    test(`제공자 적용 성공 후 대화상자를 ${closeBy} 로 닫으면 포커스가 선택된 라디오(Claude)에 있다`, async ({
      page,
    }) => {
      const section = llmSection(page);
      const claude = section.getByRole('radio', { name: CLAUDE });
      await claude.check();
      await section.getByRole('button', { name: '제공자 적용' }).click();
      const dialog = page.getByRole('dialog', { name: /^완료/ });
      await expect(dialog).toBeVisible();
      if (closeBy === 'Esc') await page.keyboard.press('Escape');
      else await dialog.getByRole('button', { name: '확인' }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);

      await expect(section.getByRole('button', { name: '제공자 적용' })).toBeDisabled();
      await expect(claude).toBeChecked();
      await expect(claude).toBeFocused();
      // 선택되지 않은 첫 라디오로 가지 않는다
      await expect(section.getByRole('radio', { name: '사용 안 함' })).not.toBeFocused();
      await expect(section.getByRole('radio', { name: '사용 안 함' })).not.toBeChecked();
    });
  }

  test('"사용 안 함" 을 적용했을 때도 포커스는 선택된 라디오("사용 안 함")에 있다 (섹션 밖·body 로 빠지지 않는다)', async ({
    page,
  }) => {
    const section = llmSection(page);
    await section.getByRole('radio', { name: OPENAI }).check();
    await section.getByRole('button', { name: '제공자 적용' }).click();
    await expectDialog(page, '완료', 'OpenAI');
    const none = section.getByRole('radio', { name: '사용 안 함' });
    await none.check();
    await section.getByRole('button', { name: '제공자 적용' }).click();
    await expect(page.getByRole('dialog', { name: /^완료/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(none).toBeChecked();
    await expect(none).toBeFocused();
  });

  test('키보드로 연결 테스트를 실행하고 대화상자를 Enter 로 닫으면 포커스가 버튼으로 돌아온다', async ({
    page,
  }) => {
    const button = card(page, CLAUDE).getByRole('button', { name: '연결 테스트' });
    await button.focus();
    await page.keyboard.press('Enter');
    const jobId = await waitForJob(db, 'llm.connection_test', 'llm.connection_test:anthropic');
    await finishConnectionTest(db, jobId, 'anthropic', {
      ok: false,
      errorCode: 'missing_key',
      model: 'claude-opus-5-5',
    });
    await slow(page.getByRole('dialog', { name: /^오류/ })).toBeVisible();
    await expect(page.getByRole('dialog').getByRole('button', { name: '확인' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(button).toBeFocused();
  });

  test('window.alert/confirm/prompt 를 쓰지 않는다 (키 삭제도 확인창 없음)', async ({ page }) => {
    const native: string[] = [];
    page.on('dialog', async (d) => {
      native.push(`${d.type()}: ${d.message()}`);
      await d.dismiss();
    });
    await fillHydrated(page.getByLabel('새 Claude API 키', { exact: true }), KEY);
    await card(page, CLAUDE).getByRole('button', { name: 'API 키 저장' }).click();
    await expectDialog(page, '완료', 'API 키를 저장했습니다');
    await card(page, CLAUDE).getByRole('button', { name: 'API 키 삭제' }).click();
    await expectDialog(page, '완료', '저장된 API 키를 삭제했습니다');
    expect(native).toEqual([]);
  });

  test('가로 스크롤이 없고 컨트롤이 뷰포트 밖으로 넘치지 않는다 (긴 모델 이름·실패 사유 포함)', async ({
    page,
  }) => {
    const longName = 'hf.co/some-very-long-user-name/some-very-long-repository-name-gguf:Q4_K_M';
    await db.execute(sql`
      INSERT INTO system_state (key, value, updated_at) VALUES ('llm_ollama_models', ${JSON.stringify(
        {
          status: 'failed',
          jobId: 1,
          refreshedAt: '2026-12-02T01:00:00.000Z',
          lastSuccessAt: '2026-12-02T00:00:00.000Z',
          error: 'capabilities_unavailable',
          models: [{ name: longName, parameterSize: '8.2B', family: 'x', sizeBytes: 1 }],
          excluded: Array.from({ length: 8 }, (_, i) => ({
            name: `embedding-model-number-${i}:latest`,
            reason: 'no_completion',
          })),
        },
      )}::jsonb, now())`);
    await setProviderModelRow(db, 'ollama', longName);
    await setProviderModelRow(
      db,
      'openai',
      'ft:gpt-4o-mini:some-organization:custom-suffix:abcdef12',
    );
    await seedForeignKeyRow(db, 'openai');
    await page.reload();
    await expect(llmSection(page)).toBeVisible();
    const m = await page.evaluate(() => {
      const root = document.documentElement;
      const section = document.querySelector('section[aria-labelledby="llm-settings-heading"]')!;
      const vw = window.innerWidth;
      const overflowing = [...section.querySelectorAll('input, select, button, a')]
        .filter((el) => el.getBoundingClientRect().right > vw + 1)
        .map((el) => el.outerHTML.slice(0, 80));
      return { scrollWidth: root.scrollWidth, clientWidth: root.clientWidth, overflowing };
    });
    expect(m.scrollWidth).toBeLessThanOrEqual(m.clientWidth);
    expect(m.overflowing).toEqual([]);
  });

  test('결과 대화상자가 뷰포트 안에 들어간다 (긴 안내 문구)', async ({ page }) => {
    await card(page, OPENAI).getByRole('button', { name: '연결 테스트' }).click();
    const jobId = await waitForJob(db, 'llm.connection_test', 'llm.connection_test:openai');
    await finishConnectionTest(db, jobId, 'openai', {
      ok: false,
      errorCode: 'permission_denied',
      httpStatus: 403,
      model: 'ft:gpt-4o-mini:some-organization:custom-suffix:abcdef12',
    });
    const dialog = await expectDialog(page, '오류', '권한이 없습니다', { close: false });
    const box = await dialog.boundingBox();
    const vw = page.viewportSize()!.width;
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(vw + 1);
    await dialog.getByRole('button', { name: '확인' }).click();
  });

  test('접근성 자동 검사(axe): LLM 설정 섹션에 심각/치명 위반이 없다', async ({ page }) => {
    await seedOllamaModels(db);
    await seedForeignKeyRow(db, 'anthropic');
    await page.reload();
    await expect(llmSection(page)).toBeVisible();
    const results = await new AxeBuilder({ page })
      .include('section[aria-labelledby="llm-settings-heading"]')
      .analyze();
    const serious = results.violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`);
    expect(serious).toEqual([]);
  });
});

// M1 E2E: 설정 화면 (AC3 서버 강제 규칙의 UI 표시, AC32 우리 회사 교체, AC27 방문자/비인증).
// 웹 서버: next build && next start (전용 테스트 DB, 테스트 전용 관리자 해시, 외부 키 없음).
// 합성 마스터는 globalSetup 에서 적재된다. 실제 OpenDART/LLM/Slack 호출은 없다.
import { expect, test, type Page } from '@playwright/test';
import { sql, type SQL } from 'drizzle-orm';
import { createTestDb } from '../support/db';
import { E2E_ADMIN_PASSWORD, E2E_ADMIN_USERNAME, E2E_BASE_URL } from './support/env';

const { db, close } = createTestDb({ max: 2 });

test.beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE TABLE workspace_member, jobs, admin_session, login_attempt RESTART IDENTITY CASCADE`,
  );
});
test.afterAll(async () => close());

async function loginViaUi(page: Page) {
  await page.goto('/login');
  await page.getByLabel('아이디').fill(E2E_ADMIN_USERNAME);
  await page.getByLabel('비밀번호').fill(E2E_ADMIN_PASSWORD);
  await page.getByRole('button', { name: '로그인' }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByRole('heading', { name: '회사 검색' })).toBeVisible();
}

/** 검색어를 입력하고 결과 목록의 첫 번째 옵션을 선택한다 */
async function pickCompany(page: Page, query: string, optionText: string | RegExp) {
  const combo = page.getByRole('combobox', { name: '회사명 또는 종목코드' });
  await combo.fill(query);
  const option = page.getByRole('option').filter({ hasText: optionText }).first();
  await expect(option).toBeVisible();
  await option.click();
  await expect(page.getByRole('group', { name: '선택한 회사' })).toBeVisible();
}

/** `SELECT ... AS n` 한 값을 숫자로 읽는다 */
async function scalarN(query: SQL): Promise<number> {
  const res = await db.execute(query);
  return Number((res.rows[0] as { n: number | string }).n);
}

/** 앱의 api-client 가 모든 요청에 보내는 CSRF 방어 헤더 */
const CSRF = { 'x-requested-with': 'fetch' } as const;

const notice = (page: Page) => page.getByRole('status').or(page.getByRole('alert'));

test.describe('방문자 (AC27)', () => {
  test('설정 화면은 읽기 전용이고 편집 컨트롤이 없다', async ({ page }) => {
    await page.goto('/settings');
    await expect(page.getByRole('heading', { name: '설정', level: 1 })).toBeVisible();
    await expect(page.getByText('읽기 전용 화면입니다.')).toBeVisible();
    await expect(page.getByRole('link', { name: '관리자로 로그인' })).toBeVisible();
    await expect(page.getByRole('combobox')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '마스터 동기화 실행' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '데모 구성 적용' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /경쟁사로 추가|우리 회사로/ })).toHaveCount(0);
  });

  test('방문자 탐색은 앱 출처 밖으로 요청을 보내지 않는다 (외부 호출 0)', async ({ page }) => {
    const origin = new URL(E2E_BASE_URL).origin;
    const external: string[] = [];
    page.on('request', (req) => {
      const url = req.url();
      if (url.startsWith('data:') || url.startsWith('blob:') || url.startsWith('about:')) return;
      if (new URL(url).origin !== origin) external.push(url);
    });
    for (const path of ['/', '/feed', '/settings', '/status', '/login']) {
      const res = await page.goto(path);
      expect(res?.status(), path).toBeLessThan(400);
      await page.waitForLoadState('networkidle');
    }
    expect(external).toEqual([]);
  });

  test('로그인 없이 관리자 검색 API 를 부르면 401', async ({ request }) => {
    const res = await request.get('/api/admin/companies/search?q=엘앤에프');
    expect(res.status()).toBe(401);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('unauthorized');
  });
});

test.describe('AC27: 변경 API 인증/출처 검사', () => {
  const routes = [
    { method: 'PUT', path: '/api/admin/workspace/our-company', data: { corpCode: '00398701' } },
    { method: 'POST', path: '/api/admin/workspace/peers', data: { corpCode: '01160363' } },
    { method: 'DELETE', path: '/api/admin/workspace/peers/01160363', data: undefined },
    { method: 'POST', path: '/api/admin/workspace/seed-demo', data: undefined },
    { method: 'POST', path: '/api/admin/master/sync', data: undefined },
  ] as const;

  test('세션이 없으면 모든 변경 라우트가 401 이고 아무것도 바뀌지 않는다', async ({ request }) => {
    for (const r of routes) {
      const res = await request.fetch(r.path, { method: r.method, data: r.data, headers: CSRF });
      expect(res.status(), `${r.method} ${r.path}`).toBe(401);
    }
    const n = await scalarN(
      sql`SELECT (SELECT count(*) FROM workspace_member)::int + (SELECT count(*) FROM jobs)::int AS n`,
    );
    expect(n).toBe(0);
  });

  test('세션이 있어도 교차 출처 요청은 403 이고 아무것도 바뀌지 않는다', async ({ request }) => {
    const login = await request.post('/api/auth/login', {
      data: { username: E2E_ADMIN_USERNAME, password: E2E_ADMIN_PASSWORD },
      headers: CSRF,
    });
    expect(login.status()).toBe(204);
    const setCookie = login.headers()['set-cookie'] ?? '';
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=strict/i);

    for (const r of routes) {
      // CSRF 헤더는 붙인 채 출처만 교차시켜, 403 의 원인이 출처 검사임을 분명히 한다
      const crossHeaders: Array<Record<string, string>> = [
        { ...CSRF, origin: 'https://evil.example' },
        { ...CSRF, 'sec-fetch-site': 'cross-site' },
      ];
      for (const headers of crossHeaders) {
        const res = await request.fetch(r.path, { method: r.method, data: r.data, headers });
        expect(res.status(), `${r.method} ${r.path} ${JSON.stringify(headers)}`).toBe(403);
      }
    }
    const n = await scalarN(
      sql`SELECT (SELECT count(*) FROM workspace_member)::int + (SELECT count(*) FROM jobs)::int AS n`,
    );
    expect(n).toBe(0);
  });

  test('로그아웃하면 같은 쿠키로 변경 API 를 호출할 수 없다', async ({ request }) => {
    await request.post('/api/auth/login', {
      data: { username: E2E_ADMIN_USERNAME, password: E2E_ADMIN_PASSWORD },
      headers: CSRF,
    });
    expect((await request.get('/api/auth/session')).status()).toBe(200);
    expect(
      ((await (await request.get('/api/auth/session')).json()) as { authenticated: boolean })
        .authenticated,
    ).toBe(true);
    expect((await request.post('/api/auth/logout', { headers: CSRF })).status()).toBe(204);
    expect(
      ((await (await request.get('/api/auth/session')).json()) as { authenticated: boolean })
        .authenticated,
    ).toBe(false);
    expect((await request.post('/api/admin/master/sync', { headers: CSRF })).status()).toBe(401);
  });

  test('세션이 있어도 X-Requested-With 헤더가 없으면 403 이고 아무것도 바뀌지 않는다', async ({
    request,
  }) => {
    const login = await request.post('/api/auth/login', {
      data: { username: E2E_ADMIN_USERNAME, password: E2E_ADMIN_PASSWORD },
      headers: CSRF,
    });
    expect(login.status()).toBe(204);
    for (const r of routes) {
      const res = await request.fetch(r.path, { method: r.method, data: r.data });
      expect(res.status(), `${r.method} ${r.path}`).toBe(403);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('forbidden');
    }
    // 같은 세션이라도 GET 은 헤더 없이 허용
    expect((await request.get('/api/admin/companies/search?q=엘앤에프')).status()).toBe(200);
    const n = await scalarN(
      sql`SELECT (SELECT count(*) FROM workspace_member)::int + (SELECT count(*) FROM jobs)::int AS n`,
    );
    expect(n).toBe(0);
  });

  test('로그인/로그아웃도 헤더가 없으면 403', async ({ request }) => {
    const noHeader = await request.post('/api/auth/login', {
      data: { username: E2E_ADMIN_USERNAME, password: E2E_ADMIN_PASSWORD },
    });
    expect(noHeader.status()).toBe(403);
    expect(noHeader.headers()['set-cookie']).toBeUndefined();
    expect((await request.post('/api/auth/logout')).status()).toBe(403);
  });

  test('프록시 없이 직접 접속(TRUSTED_PROXY_HOPS=0)에서는 5회 넘게 실패해도 IP 잠금이 없어 올바른 비밀번호로 로그인된다', async ({
    request,
  }) => {
    for (let i = 0; i < 6; i++) {
      const res = await request.post('/api/auth/login', {
        data: { username: E2E_ADMIN_USERNAME, password: 'wrong-password-xx' },
        // 위조한 X-Forwarded-For 는 무시된다
        headers: { ...CSRF, 'x-forwarded-for': `198.51.100.${i + 1}` },
      });
      expect(res.status()).toBe(401);
    }
    const ok = await request.post('/api/auth/login', {
      data: { username: E2E_ADMIN_USERNAME, password: E2E_ADMIN_PASSWORD },
      headers: CSRF,
    });
    expect(ok.status()).toBe(204);
  });
});

test.describe('보안 헤더', () => {
  test('페이지 응답에 CSP(nonce, frame-ancestors none)와 nosniff 가 있고, http 에서는 HSTS 가 없다', async ({
    request,
  }) => {
    const res = await request.get('/settings');
    const h = res.headers();
    expect(h['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(h['content-security-policy']).toMatch(/script-src[^;]*'nonce-/);
    expect(h['x-content-type-options']).toBe('nosniff');
    expect(h['strict-transport-security']).toBeUndefined();
  });
});

test.describe('로그인 화면', () => {
  test('잘못된 비밀번호는 한국어 오류를 보이고 로그인되지 않는다', async ({ page }) => {
    await page.goto('/login');
    await page.getByLabel('아이디').fill(E2E_ADMIN_USERNAME);
    await page.getByLabel('비밀번호').fill('틀린-비밀번호-123456');
    await page.getByRole('button', { name: '로그인' }).click();
    // Next 의 라우트 안내 영역도 role=alert 이므로 문구로 좁힌다
    await expect(
      page.getByRole('alert').filter({ hasText: '아이디 또는 비밀번호가 올바르지 않습니다.' }),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByLabel('비밀번호')).toHaveValue('');
  });

  test('올바른 자격 증명으로 로그인하면 설정 편집 화면이 보이고, 쿠키는 JS 로 읽을 수 없다', async ({
    page,
  }) => {
    await loginViaUi(page);
    await expect(page.getByRole('button', { name: '마스터 동기화 실행' })).toBeVisible();
    const jsCookie = await page.evaluate(() => document.cookie);
    expect(jsCookie).not.toContain('dart_session');
    const cookies = await page.context().cookies();
    const session = cookies.find((c) => c.name === 'dart_session');
    expect(session).toMatchObject({ httpOnly: true, sameSite: 'Strict' });
  });
});

test.describe('설정 편집 (AC3 / AC32)', () => {
  test.beforeEach(async ({ page }) => {
    await loginViaUi(page);
  });

  test('우리 회사를 지정하고 다른 회사로 교체하면 이전 회사는 이력으로 이동한다 (AC32)', async ({
    page,
  }) => {
    await pickCompany(page, '066970', '엘앤에프');
    await page.getByRole('button', { name: '우리 회사로 지정' }).click();
    await expect(
      notice(page).filter({ hasText: '우리 회사를 지정했습니다: 엘앤에프' }),
    ).toBeVisible();
    await expect(page.getByRole('heading', { name: /우리 회사/ }).first()).toBeVisible();

    await pickCompany(page, '005070', '코스모신소재');
    await page.getByRole('button', { name: '우리 회사로 교체' }).click();
    await expect(
      notice(page).filter({ hasText: '우리 회사를 교체했습니다: 엘앤에프 → 코스모신소재' }),
    ).toBeVisible();

    // 서버 상태: 활성 우리 회사 1곳 + 종료된 이력 1건
    const rows = (
      await db.execute(
        sql`SELECT corp_code, effective_to IS NULL AS active FROM workspace_member WHERE role = 'our' ORDER BY id`,
      )
    ).rows as Array<{ corp_code: string; active: boolean }>;
    expect(rows).toEqual([
      { corp_code: '00398701', active: false },
      { corp_code: '00129989', active: true },
    ]);
    // 화면의 구성 변경 이력에도 이전 회사가 보인다
    await expect(page.getByRole('heading', { name: /구성 변경 이력/ })).toBeVisible();
    await expect(page.getByText('엘앤에프').first()).toBeVisible();
  });

  test('중복/우리 회사/현재 경쟁사 규칙 위반은 서버 오류 메시지를 보여주고 구성은 그대로다', async ({
    page,
  }) => {
    await pickCompany(page, '066970', '엘앤에프');
    await page.getByRole('button', { name: '우리 회사로 지정' }).click();
    await expect(notice(page).filter({ hasText: '우리 회사를 지정했습니다' })).toBeVisible();

    await pickCompany(page, '200000', '경쟁후보1');
    await page.getByRole('button', { name: '경쟁사로 추가' }).click();
    await expect(
      notice(page).filter({ hasText: '경쟁사로 추가했습니다: 경쟁후보1' }),
    ).toBeVisible();

    // 같은 회사를 다시 경쟁사로 추가 → duplicate_peer
    await pickCompany(page, '200000', '경쟁후보1');
    await page.getByRole('button', { name: '경쟁사로 추가' }).click();
    await expect(
      page.getByRole('alert').filter({ hasText: '이미 경쟁사로 등록된 회사입니다.' }),
    ).toBeVisible();

    // 우리 회사를 경쟁사로 → is_our_company
    await pickCompany(page, '066970', '엘앤에프');
    await page.getByRole('button', { name: '경쟁사로 추가' }).click();
    await expect(
      page.getByRole('alert').filter({ hasText: '우리 회사는 경쟁사로 추가할 수 없습니다.' }),
    ).toBeVisible();

    // 현재 경쟁사를 우리 회사로 교체 → is_current_peer
    await pickCompany(page, '200000', '경쟁후보1');
    await page.getByRole('button', { name: '우리 회사로 교체' }).click();
    await expect(
      page.getByRole('alert').filter({ hasText: '현재 경쟁사로 등록된 회사입니다.' }),
    ).toBeVisible();

    const rows = (
      await db.execute(
        sql`SELECT corp_code, role FROM workspace_member WHERE effective_to IS NULL ORDER BY id`,
      )
    ).rows as Array<{ corp_code: string; role: string }>;
    expect(rows).toEqual([
      { corp_code: '00398701', role: 'our' },
      { corp_code: '00000001', role: 'peer' },
    ]);
  });

  test('경쟁사는 10곳까지이며 11번째는 서버 메시지와 함께 거부된다', async ({ page }) => {
    // 10곳은 같은 세션의 API 로 채운다 (UI 반복을 줄임)
    for (let i = 1; i <= 10; i++) {
      const res = await page.request.post('/api/admin/workspace/peers', {
        headers: CSRF,
        data: { corpCode: String(i).padStart(8, '0') },
      });
      expect(res.status()).toBe(201);
    }
    await page.reload();
    await pickCompany(page, '200010', '경쟁후보11');
    await page.getByRole('button', { name: '경쟁사로 추가' }).click();
    await expect(
      page.getByRole('alert').filter({ hasText: '경쟁사는 최대 10곳까지 등록할 수 있습니다.' }),
    ).toBeVisible();
    const n = await scalarN(
      sql`SELECT count(*)::int AS n FROM workspace_member WHERE role='peer' AND effective_to IS NULL`,
    );
    expect(n).toBe(10);
  });

  test('경쟁사 제외는 확인 단계를 거치고 이력에 남는다', async ({ page }) => {
    await pickCompany(page, '200001', '경쟁후보2');
    await page.getByRole('button', { name: '경쟁사로 추가' }).click();
    await expect(
      notice(page).filter({ hasText: '경쟁사로 추가했습니다: 경쟁후보2' }),
    ).toBeVisible();

    await page.getByRole('button', { name: '경쟁후보2 경쟁사에서 제외' }).click();
    await page.getByRole('button', { name: '경쟁후보2 경쟁사 제외 확인' }).click();
    await expect(
      notice(page).filter({ hasText: '경쟁사에서 제외했습니다: 경쟁후보2' }),
    ).toBeVisible();
    const rows = (
      await db.execute(
        sql`SELECT effective_to IS NOT NULL AS ended FROM workspace_member WHERE corp_code = '00000002'`,
      )
    ).rows as Array<{ ended: boolean }>;
    expect(rows).toEqual([{ ended: true }]);
  });

  test('데모 구성: 6곳이 등록되고, 다시 실행하면 서버 메시지로 거부된다', async ({ page }) => {
    await page.getByRole('button', { name: '데모 구성 적용' }).click();
    await expect(
      notice(page).filter({ hasText: '데모 워크스페이스를 구성했습니다: 6곳 등록, 0곳 미확인' }),
    ).toBeVisible();
    const n = await scalarN(
      sql`SELECT count(*)::int AS n FROM workspace_member WHERE effective_to IS NULL`,
    );
    expect(n).toBe(6);

    await page.getByRole('button', { name: '데모 구성 적용' }).click();
    await expect(
      page.getByRole('alert').filter({ hasText: '이미 워크스페이스가 구성되어 있습니다.' }),
    ).toBeVisible();
  });

  test('마스터 동기화 실행은 작업만 등록하고 (외부 호출 없음) 중복 실행은 거부된다', async ({
    page,
  }) => {
    const origin = new URL(E2E_BASE_URL).origin;
    const external: string[] = [];
    page.on('request', (req) => {
      if (/^(data|blob|about):/.test(req.url())) return;
      if (new URL(req.url()).origin !== origin) external.push(req.url());
    });
    await page.getByRole('button', { name: '마스터 동기화 실행' }).click();
    await expect(
      notice(page).filter({ hasText: '회사 마스터 동기화 작업을 등록했습니다' }),
    ).toBeVisible();
    const jobsRows = (await db.execute(sql`SELECT queue, status FROM jobs`)).rows as Array<{
      queue: string;
      status: string;
    }>;
    expect(jobsRows).toEqual([{ queue: 'master.sync', status: 'queued' }]);

    await page.getByRole('button', { name: '마스터 동기화 실행' }).click();
    await expect(
      page.getByRole('alert').filter({ hasText: '이미 대기 중이거나 실행 중' }),
    ).toBeVisible();
    expect(external).toEqual([]);
  });

  test('회사 검색은 키보드(화살표/Enter)로 선택할 수 있다', async ({ page }) => {
    const combo = page.getByRole('combobox', { name: '회사명 또는 종목코드' });
    await combo.fill('경쟁후보');
    await expect(page.getByRole('option').first()).toBeVisible();
    await combo.press('ArrowDown');
    await combo.press('Enter');
    await expect(page.getByRole('group', { name: '선택한 회사' })).toBeVisible();
  });
});

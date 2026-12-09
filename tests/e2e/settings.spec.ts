// M1 E2E: 설정 화면 (AC3 서버 강제 규칙의 UI 표시, WL12 관심 회사 추가/제외/대량보유 알림 토글, AC27 방문자/비인증, WL8 예전 라우트 404).
// 웹 서버: next build && next start (전용 테스트 DB, 테스트 전용 관리자 해시, 외부 키 없음).
// 합성 마스터는 globalSetup 에서 적재된다. 실제 OpenDART/LLM/Slack 호출은 없다.
import { expect, test, type Page } from '@playwright/test';
import { sql, type SQL } from 'drizzle-orm';
import { createTestDb } from '../support/db';
import { LNF, addMember } from './support/feed-data';
import { E2E_ADMIN_PASSWORD, E2E_ADMIN_USERNAME, E2E_BASE_URL } from './support/env';
import { expectResultDialog, waitForHydrated } from './support/ui';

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

test.describe('방문자 (AC27)', () => {
  test('설정 화면은 읽기 전용이고 편집 컨트롤이 없다', async ({ page }) => {
    await page.goto('/settings');
    await expect(page.getByRole('heading', { name: '설정', level: 1 })).toBeVisible();
    await expect(page.getByText('읽기 전용 화면입니다.')).toBeVisible();
    await expect(page.getByRole('link', { name: '관리자로 로그인' })).toBeVisible();
    await expect(page.getByRole('combobox')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '마스터 동기화 실행' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '데모 구성 적용' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /관심 회사로 추가/ })).toHaveCount(0);
  });

  test('WL12: 방문자도 관심 회사 목록과 대량보유 알림 상태 텍스트를 보지만 조작 컨트롤은 없다', async ({
    page,
  }) => {
    await addMember(db, LNF.code, { largeHoldingAlert: true });
    await addMember(db, '01160363');
    await page.goto('/settings');
    await expect(page.getByRole('heading', { name: '관심 회사', level: 2 })).toBeVisible();
    await expect(page.getByTestId('companies-count')).toHaveText('2 / 11곳');
    const section = page.getByRole('region', { name: '관심 회사' });
    const lnf = section.getByRole('listitem').filter({ hasText: '엘앤에프' });
    await expect(lnf.getByText('대량보유 알림 켜짐', { exact: true })).toBeVisible();
    const eco = section.getByRole('listitem').filter({ hasText: '에코프로비엠' });
    await expect(eco.getByText('대량보유 알림 꺼짐', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /대량보유 알림|제외|추가/ })).toHaveCount(0);
    await expect(page.locator('[aria-pressed]')).toHaveCount(0);
  });

  test('WL11: 방문자 화면(설정, 피드, 상태, 홈)과 meta description 에 예전 용어가 없다', async ({
    page,
  }) => {
    await addMember(db, LNF.code, { largeHoldingAlert: true });
    for (const path of ['/', '/feed', '/status', '/settings']) {
      await page.goto(path);
      const text = await page.locator('body').innerText();
      expect(text, path).not.toMatch(/우리 회사|경쟁사|자사/);
      const description = await page.locator('meta[name="description"]').getAttribute('content');
      expect(description ?? '', path).not.toMatch(/우리 회사|경쟁사|자사/);
    }
    await page.goto('/');
    await expect(page.locator('meta[name="description"]')).toHaveAttribute(
      'content',
      'OpenDART 기반 관심 회사 공시 모니터링',
    );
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
    { method: 'POST', path: '/api/admin/workspace/companies', data: { corpCode: '00398701' } },
    { method: 'DELETE', path: '/api/admin/workspace/companies/00398701', data: undefined },
    {
      method: 'PATCH',
      path: '/api/admin/workspace/companies/00398701',
      data: { largeHoldingAlert: true },
    },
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

test.describe('설정 편집 (AC3 / WL12)', () => {
  test.beforeEach(async ({ page }) => {
    await loginViaUi(page);
  });

  const companiesSection = (page: Page) => page.getByRole('region', { name: '관심 회사' });
  const card = (page: Page, name: string) =>
    companiesSection(page).getByRole('listitem').filter({ hasText: name });
  const flagOf = async (corpCode: string) =>
    (
      (
        await db.execute(
          sql`SELECT large_holding_alert AS v FROM workspace_member WHERE corp_code = ${corpCode} AND effective_to IS NULL`,
        )
      ).rows[0] as { v: boolean } | undefined
    )?.v;

  test('관심 회사 한 곳을 추가하면 목록·개수·백필 작업이 반영되고 대량보유 알림은 꺼짐이다 (WL2, WL12)', async ({
    page,
  }) => {
    await expect(companiesSection(page).getByRole('heading', { name: '관심 회사' })).toBeVisible();
    await expect(page.getByTestId('companies-count')).toHaveText('0 / 11곳');
    await expect(page.getByText('등록된 관심 회사가 없습니다.')).toBeVisible();
    // 단일 "관심 회사로 추가" 동작만 있고 역할 선택 UI 는 없다
    await pickCompany(page, '066970', '엘앤에프');
    await expect(page.getByRole('button', { name: '관심 회사로 추가' })).toBeVisible();
    await expect(page.getByRole('button', { name: '선택 취소' })).toBeVisible();
    await expect(page.getByRole('button', { name: /우리 회사|경쟁사/ })).toHaveCount(0);

    await page.getByRole('button', { name: '관심 회사로 추가' }).click();
    await expectResultDialog(page, '완료', '관심 회사로 추가했습니다: 엘앤에프', {
      title: '관심 회사 추가',
    });
    await expect(page.getByTestId('companies-count')).toHaveText('1 / 11곳');
    const c = card(page, '엘앤에프');
    await expect(c.getByText('대량보유 알림 꺼짐', { exact: true })).toBeVisible();
    await expect(c.getByRole('button', { name: '엘앤에프 대량보유 알림' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(await flagOf('00398701')).toBe(false);
    const queued = (await db.execute(
      sql`SELECT queue, dedupe_key FROM jobs WHERE queue = 'backfill.company'`,
    )) as { rows: Array<{ queue: string; dedupe_key: string }> };
    expect(queued.rows).toHaveLength(1);
  });

  test('대량보유 알림 토글: aria-pressed·텍스트 배지·DB 가 함께 바뀌고 새로고침 후에도 유지된다 (WL6, WL12)', async ({
    page,
  }) => {
    await pickCompany(page, '066970', '엘앤에프');
    await page.getByRole('button', { name: '관심 회사로 추가' }).click();
    await expectResultDialog(page, '완료', '관심 회사로 추가했습니다');
    const toggle = page.getByRole('button', { name: '엘앤에프 대량보유 알림' });

    await toggle.click();
    await expectResultDialog(
      page,
      '완료',
      '엘앤에프의 대량보유(5%) 보고 알림을 켰습니다. 이후 수집되는 공시부터 적용됩니다.',
      { title: '대량보유 알림 설정' },
    );
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(
      card(page, '엘앤에프').getByText('대량보유 알림 켜짐', { exact: true }),
    ).toBeVisible();
    expect(await flagOf('00398701')).toBe(true);

    await page.reload();
    await expect(page.getByRole('button', { name: '엘앤에프 대량보유 알림' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(
      card(page, '엘앤에프').getByText('대량보유 알림 켜짐', { exact: true }),
    ).toBeVisible();

    await page.getByRole('button', { name: '엘앤에프 대량보유 알림' }).click();
    await expectResultDialog(page, '완료', '대량보유(5%) 보고 알림을 껐습니다');
    await expect(page.getByRole('button', { name: '엘앤에프 대량보유 알림' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(await flagOf('00398701')).toBe(false);
  });

  test('토글은 키보드(Enter/Space)로 조작할 수 있고 버튼 이름은 회사명을 포함한다', async ({
    page,
  }) => {
    await pickCompany(page, '066970', '엘앤에프');
    await page.getByRole('button', { name: '관심 회사로 추가' }).click();
    await expectResultDialog(page, '완료', '관심 회사로 추가했습니다');
    const toggle = page.getByRole('button', { name: '엘앤에프 대량보유 알림' });
    // 추가 직후 router.refresh() 동안은 버튼이 비활성이므로 활성화·하이드레이션을 기다린 뒤 키보드로 조작한다
    await expect(toggle).toBeEnabled();
    await waitForHydrated(toggle);
    await toggle.focus();
    await page.keyboard.press('Enter');
    await expectResultDialog(page, '완료', '알림을 켰습니다');
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(toggle).toBeEnabled();
    await toggle.focus();
    await page.keyboard.press('Space');
    await expectResultDialog(page, '완료', '알림을 껐습니다');
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  });

  test('PATCH 반복은 멱등이고 비불리언/추가 키는 400, 등록되지 않은 회사는 404 not_watched (WL6)', async ({
    page,
  }) => {
    const r = page.request;
    await r.post('/api/admin/workspace/companies', {
      headers: CSRF,
      data: { corpCode: '00398701' },
    });
    const path = '/api/admin/workspace/companies/00398701';
    for (let i = 0; i < 2; i++) {
      const res = await r.patch(path, { headers: CSRF, data: { largeHoldingAlert: true } });
      expect(res.status()).toBe(200);
      const body = (await res.json()) as { companies: Array<{ largeHoldingAlert: boolean }> };
      expect(body.companies[0]!.largeHoldingAlert).toBe(true);
    }
    for (const data of [{ largeHoldingAlert: 'yes' }, { largeHoldingAlert: true, extra: 1 }, {}]) {
      const res = await r.patch(path, { headers: CSRF, data });
      expect(res.status()).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('invalid_input');
    }
    const missing = await r.patch('/api/admin/workspace/companies/01160363', {
      headers: CSRF,
      data: { largeHoldingAlert: true },
    });
    expect(missing.status()).toBe(404);
    expect(((await missing.json()) as { error: { code: string } }).error.code).toBe('not_watched');
    expect(await flagOf('00398701')).toBe(true);
  });

  test('이미 관심 회사인 회사를 다시 추가하면 서버 오류 메시지를 보여 주고 구성은 그대로다 (WL4)', async ({
    page,
  }) => {
    await pickCompany(page, '066970', '엘앤에프');
    await page.getByRole('button', { name: '관심 회사로 추가' }).click();
    await expectResultDialog(page, '완료', '관심 회사로 추가했습니다: 엘앤에프');

    await pickCompany(page, '066970', '엘앤에프');
    await expect(
      page.getByRole('group', { name: '선택한 회사' }).getByText('관심 회사', { exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: '관심 회사로 추가' }).click();
    await expectResultDialog(page, '오류', '이미 관심 회사로 등록된 회사입니다.');
    const n = await scalarN(
      sql`SELECT count(*)::int AS n FROM workspace_member WHERE effective_to IS NULL`,
    );
    expect(n).toBe(1);
  });

  test('관심 회사는 11곳까지이며 12번째는 서버 메시지와 함께 거부된다 (WL3)', async ({ page }) => {
    // 11곳은 같은 세션의 API 로 채운다 (UI 반복을 줄임)
    for (let i = 1; i <= 11; i++) {
      const res = await page.request.post('/api/admin/workspace/companies', {
        headers: CSRF,
        data: { corpCode: String(i).padStart(8, '0') },
      });
      expect(res.status()).toBe(201);
    }
    await page.reload();
    await expect(page.getByTestId('companies-count')).toHaveText('11 / 11곳');
    await pickCompany(page, '200011', '후보회사12');
    await expect(
      page.getByText(
        '관심 회사가 최대 11곳까지 등록되어 있습니다. 추가하려면 먼저 한 곳을 제외하세요.',
      ),
    ).toBeVisible();
    await page.getByRole('button', { name: '관심 회사로 추가' }).click();
    await expectResultDialog(page, '오류', '관심 회사는 최대 11곳까지 등록할 수 있습니다.');
    const n = await scalarN(
      sql`SELECT count(*)::int AS n FROM workspace_member WHERE effective_to IS NULL`,
    );
    expect(n).toBe(11);

    // 한 곳을 제외하면 추가할 수 있다 (자동 제외는 없다)
    await page.getByRole('button', { name: '후보회사1 관심 회사에서 제외', exact: true }).click();
    await page.getByRole('button', { name: '후보회사1 관심 회사에서 제외 확인' }).click();
    await expectResultDialog(page, '완료', '관심 회사에서 제외했습니다: 후보회사1');
    await pickCompany(page, '200011', '후보회사12');
    await page.getByRole('button', { name: '관심 회사로 추가' }).click();
    await expectResultDialog(page, '완료', '관심 회사로 추가했습니다: 후보회사12');
    await expect(page.getByTestId('companies-count')).toHaveText('11 / 11곳');
  });

  test('11곳이 모두 보여도 가로 스크롤이 없다 (375/1280)', async ({ page }) => {
    for (let i = 1; i <= 11; i++) {
      await page.request.post('/api/admin/workspace/companies', {
        headers: CSRF,
        data: { corpCode: String(i).padStart(8, '0') },
      });
    }
    await page.reload();
    await expect(page.getByTestId('companies-count')).toHaveText('11 / 11곳');
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });

  test('제외는 확인 단계를 거치고(취소 가능) 이력에 남으며, 재추가하면 대량보유 알림은 꺼짐으로 시작한다 (WL5)', async ({
    page,
  }) => {
    await pickCompany(page, '200001', '후보회사2');
    await page.getByRole('button', { name: '관심 회사로 추가' }).click();
    await expectResultDialog(page, '완료', '관심 회사로 추가했습니다: 후보회사2');
    await page.getByRole('button', { name: '후보회사2 대량보유 알림' }).click();
    await expectResultDialog(page, '완료', '알림을 켰습니다');
    expect(await flagOf('00000002')).toBe(true);

    // 취소하면 아무 것도 바뀌지 않는다
    await page.getByRole('button', { name: '후보회사2 관심 회사에서 제외', exact: true }).click();
    await page.getByRole('button', { name: '후보회사2 관심 회사에서 제외 취소' }).click();
    await expect(
      page.getByRole('button', { name: '후보회사2 관심 회사에서 제외', exact: true }),
    ).toBeVisible();
    expect(await flagOf('00000002')).toBe(true);

    await page.getByRole('button', { name: '후보회사2 관심 회사에서 제외', exact: true }).click();
    await page.getByRole('button', { name: '후보회사2 관심 회사에서 제외 확인' }).click();
    await expectResultDialog(page, '완료', '관심 회사에서 제외했습니다: 후보회사2', {
      title: '관심 회사 제외',
    });
    const ended = (
      await db.execute(
        sql`SELECT effective_to IS NOT NULL AS ended, large_holding_alert AS v FROM workspace_member WHERE corp_code = '00000002'`,
      )
    ).rows as Array<{ ended: boolean; v: boolean }>;
    expect(ended).toEqual([{ ended: true, v: true }]); // 이력 행은 보존
    await expect(page.getByRole('heading', { name: '구성 변경 이력' })).toBeVisible();
    await expect(
      page.getByRole('region', { name: '구성 변경 이력' }).getByText('후보회사2'),
    ).toBeVisible();
    await expect(page.getByTestId('companies-count')).toHaveText('0 / 11곳');

    // 재추가: 새 행, 알림 설정은 기본값(꺼짐)
    await pickCompany(page, '200001', '후보회사2');
    await page.getByRole('button', { name: '관심 회사로 추가' }).click();
    await expectResultDialog(page, '완료', '관심 회사로 추가했습니다: 후보회사2');
    await expect(
      card(page, '후보회사2').getByText('대량보유 알림 꺼짐', { exact: true }),
    ).toBeVisible();
    expect(await flagOf('00000002')).toBe(false);
  });

  test('이전에 "우리 회사" 였던 것처럼 처음 등록한 회사도 다른 회사와 똑같이 제외할 수 있다 (WL5)', async ({
    page,
  }) => {
    for (const code of ['00398701', '01160363']) {
      await page.request.post('/api/admin/workspace/companies', {
        headers: CSRF,
        data: { corpCode: code },
      });
    }
    await page.reload();
    await page.getByRole('button', { name: '엘앤에프 관심 회사에서 제외', exact: true }).click();
    await page.getByRole('button', { name: '엘앤에프 관심 회사에서 제외 확인' }).click();
    await expectResultDialog(page, '완료', '관심 회사에서 제외했습니다: 엘앤에프');
    await expect(page.getByTestId('companies-count')).toHaveText('1 / 11곳');
  });

  test('WL12 포커스: 제외를 키보드로 누르면 취소로, 취소를 누르면 그 카드의 제외로 포커스가 이동한다', async ({
    page,
  }) => {
    for (const code of ['00398701', '01160363']) {
      await page.request.post('/api/admin/workspace/companies', {
        headers: CSRF,
        data: { corpCode: code },
      });
    }
    await page.reload();
    const toggle = page.getByRole('button', { name: '엘앤에프 대량보유 알림' });
    const remove = page.getByRole('button', { name: '엘앤에프 관심 회사에서 제외', exact: true });
    const cancel = page.getByRole('button', { name: '엘앤에프 관심 회사에서 제외 취소' });
    await expect(toggle).toBeEnabled();
    await waitForHydrated(toggle);
    await toggle.focus();
    await page.keyboard.press('Tab'); // 토글 다음 컨트롤 = 제외
    await expect(remove).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(cancel).toBeFocused();
    await expect(page.locator('#company-remove-00398701')).toHaveCount(0); // 확인 단계에서는 제외 버튼이 사라짐
    await page.keyboard.press('Enter'); // 취소
    await expect(remove).toBeFocused();
    await expect(cancel).toHaveCount(0);
    // 다른 회사 카드의 제외 버튼에는 영향이 없다
    await expect(
      page.getByRole('button', { name: '에코프로비엠 관심 회사에서 제외', exact: true }),
    ).not.toBeFocused();
    await expect(page.getByTestId('companies-count')).toHaveText('2 / 11곳');
    expect(await flagOf('00398701')).toBe(false);
  });

  test('WL12 포커스: 제외 확인 후 결과 대화상자를 닫으면 포커스가 BODY 가 아니라 관심 회사 섹션 안에 있다', async ({
    page,
  }) => {
    for (const code of ['00398701', '01160363']) {
      await page.request.post('/api/admin/workspace/companies', {
        headers: CSRF,
        data: { corpCode: code },
      });
    }
    await page.reload();
    const remove = page.getByRole('button', { name: '엘앤에프 관심 회사에서 제외', exact: true });
    await expect(remove).toBeEnabled();
    await waitForHydrated(remove);
    await remove.focus();
    await page.keyboard.press('Enter');
    const cancel = page.getByRole('button', { name: '엘앤에프 관심 회사에서 제외 취소' });
    await expect(cancel).toBeFocused();
    await page.keyboard.press('Shift+Tab'); // 제외 확인
    await expect(
      page.getByRole('button', { name: '엘앤에프 관심 회사에서 제외 확인' }),
    ).toBeFocused();
    await page.keyboard.press('Enter');
    await expectResultDialog(page, '완료', '관심 회사에서 제외했습니다: 엘앤에프');
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const el = document.activeElement;
            if (!el || el === document.body) return 'BODY';
            return el.closest('section[aria-labelledby="companies-heading"]')
              ? 'IN_SECTION'
              : 'OUTSIDE';
          }),
        { timeout: 5000 },
      )
      .toBe('IN_SECTION');
    await expect(page.getByTestId('companies-count')).toHaveText('1 / 11곳');
  });

  test('WL8: 예전 our-company / peers 라우트는 관리자 세션이 있어도 404 이다', async ({ page }) => {
    const r = page.request;
    const old = [
      { method: 'PUT', path: '/api/admin/workspace/our-company', data: { corpCode: '00398701' } },
      { method: 'POST', path: '/api/admin/workspace/peers', data: { corpCode: '01160363' } },
      { method: 'DELETE', path: '/api/admin/workspace/peers/01160363', data: undefined },
    ] as const;
    for (const o of old) {
      const res = await r.fetch(o.path, { method: o.method, data: o.data, headers: CSRF });
      expect(res.status(), `${o.method} ${o.path}`).toBe(404);
    }
    const n = await scalarN(
      sql`SELECT (SELECT count(*) FROM workspace_member)::int + (SELECT count(*) FROM jobs)::int AS n`,
    );
    expect(n).toBe(0);
  });

  test('WL11: 관리자 설정 화면에 예전 용어(우리 회사/경쟁사/자사)가 없다 (빈 상태와 채운 상태)', async ({
    page,
  }) => {
    const scan = async (label: string) => {
      const text = await page.locator('body').innerText();
      expect(text, label).not.toMatch(/우리 회사|경쟁사|자사/);
    };
    await scan('empty');
    await pickCompany(page, '066970', '엘앤에프');
    await scan('selected');
    await page.getByRole('button', { name: '관심 회사로 추가' }).click();
    await expectResultDialog(page, '완료', '관심 회사로 추가했습니다: 엘앤에프');
    await scan('filled');
    await expect(page.getByRole('heading', { level: 1, name: '설정' })).toBeVisible();
    await expect(
      page.getByText('모니터링할 관심 회사를 최대 11곳까지 등록하고', { exact: false }),
    ).toBeVisible();
  });

  test('데모 구성: 6곳이 모두 대량보유 알림 꺼짐으로 등록되고, 다시 실행하면 서버 메시지로 거부된다 (WL15)', async ({
    page,
  }) => {
    await page.getByRole('button', { name: '데모 구성 적용' }).click();
    await expectResultDialog(
      page,
      '완료',
      '데모 워크스페이스를 구성했습니다: 6곳 등록, 0곳 미확인',
    );
    const n = await scalarN(
      sql`SELECT count(*)::int AS n FROM workspace_member WHERE effective_to IS NULL`,
    );
    expect(n).toBe(6);
    const on = await scalarN(
      sql`SELECT count(*)::int AS n FROM workspace_member WHERE effective_to IS NULL AND large_holding_alert`,
    );
    expect(on).toBe(0);
    await expect(page.getByTestId('companies-count')).toHaveText('6 / 11곳');
    await expect(page.getByText('대량보유 알림 꺼짐', { exact: true })).toHaveCount(6);
    await expect(page.getByText('대량보유 알림 켜짐', { exact: true })).toHaveCount(0);
    // 시드 결과 목록은 이름과 고유번호만 보여 준다 (역할 배지 없음)
    await expect(page.getByRole('heading', { name: '등록된 회사 (6)' })).toBeVisible();

    await page.getByRole('button', { name: '데모 구성 적용' }).click();
    await expectResultDialog(page, '오류', '이미 워크스페이스가 구성되어 있습니다.');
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
    await expectResultDialog(page, '완료', '회사 마스터 동기화 작업을 등록했습니다');
    const jobsRows = (await db.execute(sql`SELECT queue, status FROM jobs`)).rows as Array<{
      queue: string;
      status: string;
    }>;
    expect(jobsRows).toEqual([{ queue: 'master.sync', status: 'queued' }]);

    await page.getByRole('button', { name: '마스터 동기화 실행' }).click();
    await expectResultDialog(page, '오류', '이미 대기 중이거나 실행 중');
    expect(external).toEqual([]);
  });

  test('회사 검색은 키보드(화살표/Enter)로 선택할 수 있다', async ({ page }) => {
    const combo = page.getByRole('combobox', { name: '회사명 또는 종목코드' });
    await combo.fill('후보회사');
    await expect(page.getByRole('option').first()).toBeVisible();
    await combo.press('ArrowDown');
    await combo.press('Enter');
    await expect(page.getByRole('group', { name: '선택한 회사' })).toBeVisible();
  });
});

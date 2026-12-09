// M6 변경 요청 인증·CSRF 교차 점검 (T2): src/app/api 의 route.ts 에서 변경 메서드(POST/PUT/PATCH/DELETE)를 파일 시스템으로 찾아
// 모든 관리자 변경 라우트가 (1) 세션 없음 → 401 (2) 세션 있음 + X-Requested-With 없음 → 403 (3) 세션 있음 + 다른 출처 Origin → 403
// 을 돌려주고 DB 상태(작업·감사·중단)가 바뀌지 않는지 확인한다. 새 라우트가 추가되면 자동으로 점검 대상이 된다.
import { readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { expect, test } from '@playwright/test';
import { createTestDb } from '../support/db';
import { resetAlertData } from './support/alerts-data';
import { loginAsAdminApi } from './support/audit';
import { E2E_BASE_URL } from './support/env';
import { LNF } from './support/feed-data';
import { mutationState, resetStatusData, setHalt } from './support/status-data';

const { db, close } = createTestDb({ max: 2 });
test.afterAll(async () => {
  await resetStatusData(db);
  await resetAlertData(db);
  await close();
});
test.beforeEach(async () => {
  await resetStatusData(db);
  await setHalt(db, { reason: 'config_error', dartStatus: '010' });
});

const API_ROOT = join(process.cwd(), 'src', 'app', 'api');
const PARAM_VALUES: Record<string, string> = {
  id: '1',
  provider: 'ollama',
  corpCode: LNF.code,
};
/** 세션 없이도 호출하는 공개 변경 라우트 (자체 인증: 로그인 / 로그아웃) */
const PUBLIC_MUTATIONS = new Set(['POST /api/auth/login', 'POST /api/auth/logout']);

interface RouteMutation {
  method: string;
  path: string;
}

function collectMutations(): RouteMutation[] {
  const out: RouteMutation[] = [];
  for (const rel of readdirSync(API_ROOT, { recursive: true, encoding: 'utf8' })) {
    if (!rel.endsWith(`${sep}route.ts`) && rel !== 'route.ts') continue;
    const src = readFileSync(join(API_ROOT, rel), 'utf8');
    const dir = rel.slice(0, -'route.ts'.length - 1);
    const path =
      '/api/' +
      dir
        .split(sep)
        .map((seg) => {
          const m = /^\[(.+)\]$/.exec(seg);
          return m ? (PARAM_VALUES[m[1]!] ?? 'x') : seg;
        })
        .join('/');
    for (const m of src.matchAll(/export\s+async\s+function\s+(POST|PUT|PATCH|DELETE)\b/g)) {
      out.push({ method: m[1]!, path });
    }
  }
  return out.sort((a, b) => `${a.path} ${a.method}`.localeCompare(`${b.path} ${b.method}`));
}

const MUTATIONS = collectMutations();
const ADMIN_MUTATIONS = MUTATIONS.filter((m) => !PUBLIC_MUTATIONS.has(`${m.method} ${m.path}`));

test('파일 시스템에서 관리자 변경 라우트를 찾았다 (M6 신규 2개 포함)', () => {
  const keys = ADMIN_MUTATIONS.map((m) => `${m.method} ${m.path}`);
  expect(keys.length).toBeGreaterThanOrEqual(13);
  expect(keys).toContain('POST /api/admin/poll/run-now');
  expect(keys).toContain('POST /api/admin/system/clear-halt');
  // 모든 변경 라우트는 /api/admin 아래이거나 공개 목록에 있다 (새 공개 변경 라우트를 몰래 추가하지 못하게 한다)
  for (const m of MUTATIONS) {
    expect(
      m.path.startsWith('/api/admin/') || PUBLIC_MUTATIONS.has(`${m.method} ${m.path}`),
      `공개 목록에 없는 비관리자 변경 라우트: ${m.method} ${m.path}`,
    ).toBe(true);
  }
});

for (const m of ADMIN_MUTATIONS) {
  const name = `${m.method} ${m.path}`;
  test(`${name}: 세션 없음 → 401, 상태 불변`, async ({ playwright, baseURL }) => {
    const ctx = await playwright.request.newContext({ baseURL });
    const before = await mutationState(db);
    const res = await ctx.fetch(m.path, {
      method: m.method,
      headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' },
      data: '{}',
    });
    expect(res.status(), name).toBe(401);
    expect(await mutationState(db)).toEqual(before);
    await ctx.dispose();
  });

  test(`${name}: 세션 있음 + X-Requested-With 없음 → 403, 상태 불변`, async ({ page }) => {
    await loginAsAdminApi(page);
    const before = await mutationState(db);
    const res = await page.context().request.fetch(m.path, {
      method: m.method,
      headers: { 'Content-Type': 'application/json' },
      data: '{}',
    });
    expect(res.status(), name).toBe(403);
    expect(await mutationState(db)).toEqual(before);
  });

  test(`${name}: 세션 있음 + 다른 출처 Origin → 403, 상태 불변`, async ({ page }) => {
    await loginAsAdminApi(page);
    const before = await mutationState(db);
    const res = await page.context().request.fetch(m.path, {
      method: m.method,
      headers: {
        'X-Requested-With': 'fetch',
        'Content-Type': 'application/json',
        Origin: 'https://evil.example',
      },
      data: '{}',
    });
    expect(res.status(), name).toBe(403);
    expect(await mutationState(db)).toEqual(before);
  });
}

test('상태 화면은 외부 출처로 요청을 보내지 않는다 (방문자·관리자, 관리 작업 실행 포함)', async ({
  page,
}) => {
  const foreign: string[] = [];
  const origin = new URL(E2E_BASE_URL).origin;
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.protocol.startsWith('http') && u.origin !== origin) foreign.push(r.url());
  });
  await page.goto('/status');
  await loginAsAdminApi(page);
  await page.goto('/status');
  await page.getByTestId('admin-run-now').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(foreign, '외부 출처 요청').toEqual([]);
});

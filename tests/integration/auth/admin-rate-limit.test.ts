// H5 / H19c,e (ADR-034): 관리자 변경 요청 전역 상한 (DB 기반 고정 윈도우, rate_limit_bucket)
// - (N+1) 번째 변경 요청 → 429 rate_limited + 한국어 메시지 + Retry-After(초) + Cache-Control: no-store, 부작용 없음
// - 순서: 401 → 403 → 429. 401/403 요청과 GET 은 세지 않는다. 허용 후 실패한 요청(400/404)은 센다
// - 서로 다른 세션은 같은 예산을 공유한다 (전역 버킷)
// - 가짜 시계가 window_end 에 닿으면 다음 요청이 성공하고 새 윈도우가 시작된다
// - 재시작(deps 재설치, truncate 없음)에도 카운터가 유지된다
// - 상한 문장이 실패하면 500 internal_error 이고 핸들러는 실행되지 않는다 (fail closed)
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as searchGet } from '@/app/api/admin/companies/search/route';
import { POST as marketSync } from '@/app/api/admin/master/market-sync/route';
import { POST as masterSync } from '@/app/api/admin/master/sync/route';
import { POST as refresh } from '@/app/api/admin/llm/models/refresh/route';
import { POST as reportReindex } from '@/app/api/admin/reports/[reportId]/reindex/route';
import { PUT as putSettings } from '@/app/api/admin/llm/settings/route';
import { PUT as putProvider } from '@/app/api/admin/llm/providers/[provider]/route';
import {
  DELETE as deleteKey,
  PUT as putKey,
} from '@/app/api/admin/llm/providers/[provider]/api-key/route';
import {
  DELETE as deleteCompany,
  PATCH as patchCompany,
} from '@/app/api/admin/workspace/companies/[corpCode]/route';
import { POST as postCompany } from '@/app/api/admin/workspace/companies/route';
import { POST as seedDemo } from '@/app/api/admin/workspace/seed-demo/route';
import { POST as login } from '@/app/api/auth/login/route';
import { addCompany } from '@/core/workspace/service';
import { clearRegisteredSecrets } from '@/core/shared/logger';
import { corp } from '@/db/schema/master';
import { adminAuditLog, jobs, rateLimitBucket } from '@/db/schema/ops';
import { workspaceMember } from '@/db/schema/workspace';
import { RATE_LIMITED_MESSAGE } from '@/server/rate-limit';
import { createFakeClock } from '../../support/clock';
import { corpCodeOf } from '../../support/corp-zip';
import { createTestDb, truncateAll } from '../../support/db';
import { TEST_ENCRYPTION_KEY } from '../../support/llm-fixtures';
import {
  installWebDeps,
  loginAsAdmin,
  makeRequest,
  uninstallWebDeps,
  type WebTestContext,
} from '../../support/web';

const { db, close } = createTestDb({ max: 20 });
const clock = createFakeClock('2026-03-02T00:00:00.000Z');
const code = corpCodeOf;
let web: WebTestContext;
let cookie: string;

async function install(limit?: number) {
  web = await installWebDeps({
    db,
    clock,
    appEncryptionKey: TEST_ENCRYPTION_KEY,
    ...(limit !== undefined ? { adminMutationRateLimitPerMin: limit } : {}),
  });
}

beforeEach(async () => {
  clearRegisteredSecrets();
  clock.set('2026-03-02T00:00:00.000Z');
  await truncateAll(db);
  await db.insert(corp).values(
    [1, 2, 3].map((n) => ({
      corpCode: code(n),
      corpName: `테스트회사${n}`,
      stockCode: String(100_000 + n),
    })),
  );
  await install(2);
  cookie = await loginAsAdmin(login);
  await addCompany(db, code(1), { now: clock.now(), actor: 'admin' });
});
afterEach(() => {
  uninstallWebDeps();
  clearRegisteredSecrets();
  vi.restoreAllMocks();
});
afterAll(async () => close());

const patch = (o: { cookie?: string; value?: unknown; corp?: string; origin?: string } = {}) =>
  patchCompany(
    makeRequest('PATCH', `/api/admin/workspace/companies/${o.corp ?? code(1)}`, {
      cookie: o.cookie ?? cookie,
      json: { largeHoldingAlert: o.value ?? true },
      origin: o.origin,
    }),
    { params: Promise.resolve({ corpCode: o.corp ?? code(1) }) },
  );
const bucketRows = () => db.select().from(rateLimitBucket);
const flag = async () =>
  (await db.select().from(workspaceMember).orderBy(workspaceMember.id))[0]!.largeHoldingAlert;
const jobCount = async () => (await db.select().from(jobs)).length;

async function errorOf(res: Response) {
  const body = (await res.json()) as { error: { code: string; message: string } };
  expect(Object.keys(body)).toEqual(['error']);
  return body.error;
}

describe('H5: 상한 초과는 429', () => {
  it('한도(2)까지는 통과하고 3번째는 429 rate_limited + 한국어 메시지 + Retry-After=60 + no-store, 변경 없음', async () => {
    expect((await patch({ value: true })).status).toBe(200);
    expect((await patch({ value: false })).status).toBe(200);
    const res = await patch({ value: true });
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('60');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await errorOf(res)).toEqual({ code: 'rate_limited', message: RATE_LIMITED_MESSAGE });
    expect(RATE_LIMITED_MESSAGE).toBe('요청이 너무 많습니다. 잠시 후 다시 시도하세요.');
    // 거부된 요청은 부작용이 없다: 값은 두 번째(false) 그대로, 감사 행도 2건(변경 2번)뿐
    expect(await flag()).toBe(false);
    expect(await db.select().from(adminAuditLog)).toHaveLength(2);
  });

  it('Retry-After 는 window_end 까지 남은 초 (시간이 흐르면 줄어든다, 최소 1)', async () => {
    await patch();
    await patch();
    clock.advance(41_500); // 남은 18.5s → 19
    const res = await patch();
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('19');
    clock.set('2026-03-02T00:00:59.999Z');
    expect((await patch()).headers.get('retry-after')).toBe('1');
  });

  it('기본 상한(분당 60): 60번째까지 통과하고 61번째는 429', async () => {
    uninstallWebDeps();
    await install(); // 스키마 기본값
    expect(web.webEnv.ADMIN_MUTATION_RATE_LIMIT_PER_MIN).toBe(60);
    cookie = await loginAsAdmin(login, { ip: '203.0.113.9' });
    for (let i = 0; i < 60; i++) {
      const res = await patch({ value: i % 2 === 0 });
      expect(res.status).toBe(200);
    }
    const res = await patch();
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('60');
  });

  it('모든 관리자 변경 라우트가 같은 전역 버킷을 쓴다: 소진 후 라우트마다 429 이고 아무 변경도 없다', async () => {
    await patch();
    await patch(); // 소진
    const before = { flag: await flag(), jobs: await jobCount() };
    const p = Promise.resolve({ provider: 'anthropic' });
    const calls: Array<[string, () => Promise<Response>]> = [
      [
        'POST companies',
        () =>
          postCompany(
            makeRequest('POST', '/api/admin/workspace/companies', {
              cookie,
              json: { corpCode: code(2) },
            }),
          ),
      ],
      [
        'DELETE companies/{c}',
        () =>
          deleteCompany(
            makeRequest('DELETE', `/api/admin/workspace/companies/${code(1)}`, { cookie }),
            { params: Promise.resolve({ corpCode: code(1) }) },
          ),
      ],
      ['PATCH companies/{c}', () => patch()],
      [
        'POST seed-demo',
        () => seedDemo(makeRequest('POST', '/api/admin/workspace/seed-demo', { cookie })),
      ],
      [
        'POST master/sync',
        () => masterSync(makeRequest('POST', '/api/admin/master/sync', { cookie })),
      ],
      [
        'POST master/market-sync',
        () => marketSync(makeRequest('POST', '/api/admin/master/market-sync', { cookie })),
      ],
      [
        'PUT llm/settings',
        () =>
          putSettings(
            makeRequest('PUT', '/api/admin/llm/settings', { cookie, json: { provider: 'none' } }),
          ),
      ],
      [
        'PUT llm/providers/{p}',
        () =>
          putProvider(
            makeRequest('PUT', '/api/admin/llm/providers/anthropic', {
              cookie,
              json: { model: 'example-model' },
            }),
            { params: p },
          ),
      ],
      [
        'PUT llm/providers/{p}/api-key',
        () =>
          putKey(
            makeRequest('PUT', '/api/admin/llm/providers/anthropic/api-key', {
              cookie,
              json: { apiKey: 'example-key-not-real' },
            }),
            { params: p },
          ),
      ],
      [
        'DELETE llm/providers/{p}/api-key',
        () =>
          deleteKey(
            makeRequest('DELETE', '/api/admin/llm/providers/anthropic/api-key', { cookie }),
            {
              params: p,
            },
          ),
      ],
      [
        'POST llm/models/refresh',
        () => refresh(makeRequest('POST', '/api/admin/llm/models/refresh', { cookie })),
      ],
      [
        'POST reports/{id}/reindex',
        () =>
          reportReindex(makeRequest('POST', '/api/admin/reports/1/reindex', { cookie }), {
            params: Promise.resolve({ reportId: '1' }),
          }),
      ],
    ];
    for (const [name, call] of calls) {
      const res = await call();
      expect(res.status, name).toBe(429);
      expect(res.headers.get('retry-after'), name).toBe('60');
      expect((await errorOf(res)).code, name).toBe('rate_limited');
    }
    expect({ flag: await flag(), jobs: await jobCount() }).toEqual(before);
    expect(await db.select().from(workspaceMember)).toHaveLength(1);
  });

  it('429 로그에는 버킷과 대기 초만 있고 쿠키·IP 등 세션 정보는 없다', async () => {
    await patch();
    await patch();
    await patch();
    const rec = web.captured.records.find((r) => r.msg === 'http.rate_limited');
    expect(rec).toMatchObject({ level: 'warn', bucket: 'admin.mutation', retryAfterSec: 60 });
    expect(web.captured.text()).not.toContain(cookie.split('=')[1]!);
  });
});

describe('H5: 세지 않는 요청과 순서 (401 → 403 → 429)', () => {
  it('세션 없는 요청(401)은 세지 않는다: 버킷 행이 생기지 않고 한도도 줄지 않는다', async () => {
    for (let i = 0; i < 5; i++) {
      const res = await patch({ cookie: 'dart_session=invalid' });
      expect(res.status).toBe(401);
    }
    expect(await bucketRows()).toHaveLength(0);
    expect((await patch()).status).toBe(200);
    expect((await patch()).status).toBe(200);
  });

  it('교차 출처(403)·CSRF 헤더 누락(403)은 세지 않는다', async () => {
    for (let i = 0; i < 5; i++) {
      expect((await patch({ origin: 'https://evil.example' })).status).toBe(403);
    }
    const noCsrf = await patchCompany(
      makeRequest('PATCH', `/api/admin/workspace/companies/${code(1)}`, {
        cookie,
        json: { largeHoldingAlert: true },
        csrfHeader: false,
      }),
      { params: Promise.resolve({ corpCode: code(1) }) },
    );
    expect(noCsrf.status).toBe(403);
    expect(await bucketRows()).toHaveLength(0);
  });

  it('소진된 뒤에도 401/403 이 429 보다 먼저다 (인증·출처 우선)', async () => {
    await patch();
    await patch();
    expect((await patch({ cookie: 'dart_session=invalid' })).status).toBe(401);
    expect((await patch({ origin: 'https://evil.example' })).status).toBe(403);
    expect((await patch()).status).toBe(429);
  });

  it('GET 관리자 라우트는 세지 않고 소진 후에도 429 가 되지 않는다', async () => {
    await patch();
    await patch();
    const before = (await bucketRows())[0]!;
    for (let i = 0; i < 5; i++) {
      const res = await searchGet(
        makeRequest('GET', '/api/admin/companies/search?q=테스트', { cookie }),
      );
      expect(res.status).toBe(200);
    }
    const after = (await bucketRows())[0]!;
    expect(after.count).toBe(before.count);
    expect(after.count).toBe(2);
  });

  it('허용된 뒤 실패한 요청(400 검증 오류·404)도 한도를 소비한다', async () => {
    expect((await patch({ value: 'yes' })).status).toBe(400);
    expect((await patch({ corp: code(3) })).status).toBe(404); // 관심 회사 아님
    expect((await patch()).status).toBe(429);
  });
});

describe('H5: 전역 예산과 윈도우 롤오버', () => {
  it('서로 다른 두 세션이 같은 예산을 공유한다', async () => {
    const cookieB = await loginAsAdmin(login, { ip: '203.0.113.7' });
    expect(cookieB).not.toBe(cookie);
    expect((await patch({ cookie })).status).toBe(200);
    expect((await patch({ cookie: cookieB })).status).toBe(200);
    expect((await patch({ cookie })).status).toBe(429);
    expect((await patch({ cookie: cookieB })).status).toBe(429);
    expect(await bucketRows()).toHaveLength(1);
  });

  it('가짜 시계가 window_end 에 닿으면 다음 요청이 성공하고 새 윈도우가 시작된다', async () => {
    await patch();
    await patch();
    clock.set('2026-03-02T00:00:59.999Z');
    expect((await patch()).status).toBe(429);
    clock.set('2026-03-02T00:01:00.000Z');
    expect((await patch({ value: false })).status).toBe(200);
    const [row] = await bucketRows();
    expect(row).toMatchObject({ count: 1 });
    expect(row!.windowStart.toISOString()).toBe('2026-03-02T00:01:00.000Z');
    expect(row!.windowEnd.toISOString()).toBe('2026-03-02T00:02:00.000Z');
    expect((await patch({ value: true })).status).toBe(200);
    expect((await patch()).status).toBe(429);
  });

  it('H19c: 재시작(deps 재설치, truncate 없음)에도 카운터가 유지되어 여전히 429', async () => {
    await patch();
    await patch();
    expect((await patch()).status).toBe(429);
    uninstallWebDeps();
    await install(2); // 새 프로세스를 흉내 낸 deps 재설치 (같은 DB, 같은 시계 값)
    expect((await patch()).status).toBe(429);
    clock.advance(60_000);
    expect((await patch()).status).toBe(200);
  });

  it('상한은 env 에서 즉시 바뀐다 (상한 5 로 재설치하면 같은 윈도우에서 더 허용)', async () => {
    await patch();
    await patch();
    expect((await patch()).status).toBe(429);
    uninstallWebDeps();
    await install(5);
    // 저장 횟수는 3(=limit+1 이전 설정)이고 새 limit 5 → 4, 5 번째까지 허용
    expect((await patch()).status).toBe(200);
    expect((await patch()).status).toBe(200);
    expect((await patch()).status).toBe(429);
  });
});

describe('H19e: fail closed', () => {
  it('상한 문장이 실패하면(테이블 없음) 500 internal_error, 핸들러는 실행되지 않고 2xx 는 없다', async () => {
    const before = { flag: await flag(), audits: (await db.select().from(adminAuditLog)).length };
    await db.execute(sql`ALTER TABLE rate_limit_bucket RENAME TO rate_limit_bucket_off`);
    let res: Response;
    let getRes: Response;
    try {
      res = await patch({ value: true });
      // GET 은 상한을 쓰지 않으므로 계속 동작한다
      getRes = await searchGet(
        makeRequest('GET', '/api/admin/companies/search?q=테스트', { cookie }),
      );
    } finally {
      await db.execute(sql`ALTER TABLE rate_limit_bucket_off RENAME TO rate_limit_bucket`);
    }
    expect(res.status).toBe(500);
    const err = await errorOf(res);
    expect(err.code).toBe('internal_error');
    expect(err.message).not.toMatch(/rate_limit_bucket|relation|SQL/i); // DB 상세 비노출
    expect(getRes.status).toBe(200);
    expect({ flag: await flag(), audits: (await db.select().from(adminAuditLog)).length }).toEqual(
      before,
    );
    expect(web.captured.records.some((r) => r.msg === 'http.unhandled_error')).toBe(true);
    // 복구 후에는 정상 동작
    expect((await patch()).status).toBe(200);
  });
});

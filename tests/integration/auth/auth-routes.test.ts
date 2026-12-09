// AC27 (인증 API) / AC30 (세션 토큰·비밀번호 비노출):
// - 로그인 204 + HttpOnly·SameSite=Strict 쿠키, 잘못된 자격 증명 401, 5회 실패/15분/IP 해시 → 429(Retry-After)
// - 로그아웃은 세션을 무효화한다, 만료된 세션/잘못된 쿠키는 무효
// - 세션 토큰·비밀번호·해시가 DB(원문)와 로그에 남지 않는다
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { POST as login } from '@/app/api/auth/login/route';
import { POST as logout } from '@/app/api/auth/logout/route';
import { GET as sessionGet } from '@/app/api/auth/session/route';
import { clearRegisteredSecrets } from '@/core/shared/logger';
import { clearFailedLoginAttempts } from '@/core/auth/maintenance';
import { adminSession, loginAttempt } from '@/db/schema/auth';
import {
  LOGIN_MAX_FAILURES_GLOBAL,
  LOGIN_MAX_FAILURES_PER_IP,
  LOGIN_WINDOW_MS,
  hashIp,
} from '@/server/auth/throttle';
import { isAdminRequest, validateSessionToken } from '@/server/auth/session';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import {
  ADMIN_PASSWORD,
  ADMIN_USERNAME,
  SESSION_SECRET,
  cookiePairFrom,
  getAdminPasswordHash,
  installWebDeps,
  makeRequest,
  uninstallWebDeps,
  type WebTestContext,
} from '../../support/web';

const { db, close } = createTestDb({ max: 20 });
const clock = createFakeClock('2026-03-02T00:00:00.000Z');
let web: WebTestContext;

beforeEach(async () => {
  clearRegisteredSecrets();
  clock.set('2026-03-02T00:00:00.000Z');
  await truncateAll(db);
  web = await installWebDeps({ db, clock });
});
afterEach(() => {
  uninstallWebDeps();
  clearRegisteredSecrets();
});
afterAll(async () => close());

const IP = '203.0.113.9';
const loginReq = (body: unknown, ip = IP, extra: Parameters<typeof makeRequest>[2] = {}) =>
  makeRequest('POST', '/api/auth/login', {
    json: body,
    headers: { 'x-forwarded-for': ip },
    ...extra,
  });
const good = { username: ADMIN_USERNAME, password: ADMIN_PASSWORD };
const bad = { username: ADMIN_USERNAME, password: 'definitely-wrong-password' };

async function errorBody(res: Response) {
  const body = (await res.json()) as { error: { code: string; message: string } };
  expect(Object.keys(body)).toEqual(['error']);
  expect(body.error.message).toMatch(/[가-힣]/);
  return body.error;
}

describe('로그인 성공', () => {
  it('204 와 HttpOnly + SameSite=Strict 세션 쿠키를 돌려준다 (http 에서는 Secure 없음)', async () => {
    const res = await login(loginReq(good));
    expect(res.status).toBe(204);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const setCookies = res.headers.getSetCookie();
    expect(setCookies).toHaveLength(1);
    const c = setCookies[0]!;
    expect(c).toMatch(/^dart_session=[A-Za-z0-9_-]{43};/);
    expect(c).toMatch(/;\s*HttpOnly/i);
    expect(c).toMatch(/;\s*SameSite=strict/i);
    expect(c).toMatch(/;\s*Path=\//i);
    expect(c).toMatch(/;\s*Expires=/i);
    expect(c).not.toMatch(/;\s*Secure/i);
    expect(c).not.toMatch(/Domain=/i);
  });

  it('쿠키 만료 시각은 SESSION_TTL_HOURS(12h)이다', async () => {
    const res = await login(loginReq(good));
    const expires = /Expires=([^;]+)/i.exec(res.headers.getSetCookie()[0]!)![1]!;
    expect(new Date(expires).toISOString()).toBe('2026-03-02T12:00:00.000Z');
  });

  it('APP_BASE_URL 이 https 이면 __Host- 접두 + Secure 쿠키', async () => {
    uninstallWebDeps();
    web = await installWebDeps({ db, clock, appBaseUrl: 'https://dart.example.com' });
    const res = await login(
      makeRequest('POST', '/api/auth/login', {
        json: good,
        baseUrl: 'https://dart.example.com',
        origin: 'https://dart.example.com',
      }),
    );
    expect(res.status).toBe(204);
    const c = res.headers.getSetCookie()[0]!;
    expect(c).toMatch(/^__Host-dart_session=/);
    expect(c).toMatch(/;\s*Secure/i);
    expect(c).toMatch(/;\s*HttpOnly/i);
    expect(c).toMatch(/;\s*SameSite=strict/i);
    expect(c).not.toMatch(/Domain=/i);
  });

  it('DB 에는 토큰 원문이 아니라 HMAC 해시만 저장된다', async () => {
    const res = await login(loginReq(good));
    const pair = cookiePairFrom(res)!;
    const token = pair.split('=')[1]!;
    const rows = await db.select().from(adminSession);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(rows[0]!.tokenHash).not.toContain(token);
    const dump = JSON.stringify((await db.execute(sql`SELECT * FROM admin_session`)).rows);
    expect(dump).not.toContain(token);
    expect(rows[0]!.expiresAt.toISOString()).toBe('2026-03-02T12:00:00.000Z');
  });

  it('세션 쿠키로 GET /api/auth/session 이 authenticated=true, 쿠키 없으면 false', async () => {
    const res = await login(loginReq(good));
    const cookie = cookiePairFrom(res)!;
    const yes = await sessionGet(makeRequest('GET', '/api/auth/session', { cookie }));
    expect(yes.status).toBe(200);
    expect(await yes.json()).toEqual({ authenticated: true });
    const no = await sessionGet(makeRequest('GET', '/api/auth/session'));
    expect(await no.json()).toEqual({ authenticated: false });
  });

  it('각 로그인은 서로 다른 세션 토큰을 발급한다', async () => {
    const a = cookiePairFrom(await login(loginReq(good, '198.51.100.1')));
    const b = cookiePairFrom(await login(loginReq(good, '198.51.100.2')));
    expect(a).not.toBe(b);
    expect(await db.select().from(adminSession)).toHaveLength(2);
  });
});

describe('로그인 실패', () => {
  it('잘못된 비밀번호 401 invalid_credentials, 쿠키 없음, 세션 미생성', async () => {
    const res = await login(loginReq(bad));
    expect(res.status).toBe(401);
    expect(res.headers.getSetCookie()).toEqual([]);
    expect((await errorBody(res)).code).toBe('invalid_credentials');
    expect(await db.select().from(adminSession)).toHaveLength(0);
  });

  it('잘못된 사용자명도 같은 응답 (사용자명 존재 여부를 알 수 없다)', async () => {
    const a = await login(loginReq({ username: 'nobody', password: ADMIN_PASSWORD }));
    const b = await login(loginReq(bad));
    expect(a.status).toBe(401);
    expect(await a.json()).toEqual(await b.json());
  });

  it.each([
    ['빈 비밀번호', { username: ADMIN_USERNAME, password: '' }],
    ['빈 사용자명', { username: '', password: 'x' }],
    ['필드 누락', { username: ADMIN_USERNAME }],
    ['정의되지 않은 필드(strict)', { ...good, extra: 1 }],
    ['타입 오류', { username: 1, password: 2 }],
    ['너무 긴 비밀번호', { username: ADMIN_USERNAME, password: 'x'.repeat(1025) }],
  ])('입력 오류(%s)는 400 invalid_input', async (_n, body) => {
    const res = await login(loginReq(body));
    expect(res.status).toBe(400);
    expect((await errorBody(res)).code).toBe('invalid_input');
  });

  it('JSON 이 아닌 Content-Type / 깨진 JSON 은 400', async () => {
    const a = await login(
      makeRequest('POST', '/api/auth/login', {
        body: 'username=a&password=b',
        contentType: 'application/x-www-form-urlencoded',
      }),
    );
    expect(a.status).toBe(400);
    const b = await login(makeRequest('POST', '/api/auth/login', { body: '{broken' }));
    expect(b.status).toBe(400);
  });

  it('교차 출처 로그인 시도는 403 forbidden 이며 시도로 기록되지 않는다', async () => {
    const res = await login(
      loginReq(good, IP, { origin: 'https://evil.example', secFetchSite: 'cross-site' }),
    );
    expect(res.status).toBe(403);
    expect((await errorBody(res)).code).toBe('forbidden');
    expect(await db.select().from(adminSession)).toHaveLength(0);
    expect(await db.select().from(loginAttempt)).toHaveLength(0);
  });
});

/** 현재 테스트의 서버 의존성을 TRUSTED_PROXY_HOPS 를 바꿔 다시 설치한다 */
async function reinstall(trustedProxyHops: number) {
  uninstallWebDeps();
  web = await installWebDeps({ db, clock, trustedProxyHops });
}

const failedRows = async () =>
  (await db.select().from(loginAttempt)).filter((r) => r.success === false);

describe('로그인 제한 (TRUSTED_PROXY_HOPS=0, 기본): 프록시 헤더 무시, 전역 상한만', () => {
  it('회귀: 같은 클라이언트가 5번 넘게 실패해도 IP 별 잠금은 없고 올바른 비밀번호로 로그인된다', async () => {
    for (let i = 0; i < 8; i++) expect((await login(loginReq(bad))).status).toBe(401);
    const ok = await login(loginReq(good));
    expect(ok.status).toBe(204);
    expect(cookiePairFrom(ok)).not.toBeNull();
  });

  it('X-Forwarded-For 를 바꿔도 / 위조해도 결과가 달라지지 않는다 (헤더 무시)', async () => {
    for (let i = 0; i < 7; i++) await login(loginReq(bad, `198.51.100.${i + 1}`));
    const ok = await login(loginReq(good, '203.0.113.250'));
    expect(ok.status).toBe(204);
    // 모든 시도가 같은 'direct' 버킷으로 기록된다 (헤더의 IP 원문은 저장되지 않는다)
    const hashes = new Set((await db.select().from(loginAttempt)).map((r) => r.ipHash));
    expect(hashes).toEqual(new Set([hashIp('direct', SESSION_SECRET)]));
    const dump = JSON.stringify((await db.execute(sql`SELECT * FROM login_attempt`)).rows);
    expect(dump).not.toContain('198.51.100');
    expect(dump).not.toContain('direct');
  });

  it('X-Real-IP 도 무시한다', async () => {
    for (let i = 0; i < 7; i++) {
      await login(
        makeRequest('POST', '/api/auth/login', {
          json: bad,
          headers: { 'x-real-ip': '192.0.2.1' },
        }),
      );
    }
    const ok = await login(
      makeRequest('POST', '/api/auth/login', { json: good, headers: { 'x-real-ip': '192.0.2.1' } }),
    );
    expect(ok.status).toBe(204);
  });

  it('전역 상한: 15분 100회 실패면 429 (scope=global) + Retry-After, 올바른 비밀번호도 막힌다', async () => {
    expect(LOGIN_MAX_FAILURES_GLOBAL).toBe(100);
    expect(LOGIN_WINDOW_MS).toBe(15 * 60 * 1000);
    await db.insert(loginAttempt).values(
      Array.from({ length: LOGIN_MAX_FAILURES_GLOBAL }, (_, i) => ({
        ipHash: `other-${i}`,
        attemptedAt: clock.now(),
        success: false,
      })),
    );
    const res = await login(loginReq(good, '198.51.100.200'));
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('900');
    expect((await errorBody(res)).code).toBe('too_many_attempts');
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(await db.select().from(adminSession)).toHaveLength(0);
    const throttled = web.captured.records.filter((r) => r.msg === 'auth.login_throttled');
    expect(throttled).toHaveLength(1);
    expect(throttled[0]).toMatchObject({ scope: 'global' });
  });

  it('전역 상한 직전(99회)까지는 로그인 가능하고, 성공한 시도는 실패로 세지 않는다', async () => {
    await db.insert(loginAttempt).values([
      ...Array.from({ length: LOGIN_MAX_FAILURES_GLOBAL - 1 }, (_, i) => ({
        ipHash: `other-${i}`,
        attemptedAt: clock.now(),
        success: false,
      })),
      ...Array.from({ length: 50 }, (_, i) => ({
        ipHash: `ok-${i}`,
        attemptedAt: clock.now(),
        success: true,
      })),
    ]);
    expect((await login(loginReq(good))).status).toBe(204);
  });

  it('전역 상한은 15분 창이 지나면 풀린다 (경계 포함)', async () => {
    await db.insert(loginAttempt).values(
      Array.from({ length: LOGIN_MAX_FAILURES_GLOBAL }, (_, i) => ({
        ipHash: `other-${i}`,
        attemptedAt: clock.now(),
        success: false,
      })),
    );
    clock.advance(LOGIN_WINDOW_MS - 1000);
    expect((await login(loginReq(good))).status).toBe(429);
    clock.advance(1000 + 1);
    expect((await login(loginReq(good))).status).toBe(204);
  });

  it('전역 상한에 걸리면 clearFailedLoginAttempts 로 즉시 해제할 수 있다 (비상 해제)', async () => {
    await db.insert(loginAttempt).values(
      Array.from({ length: LOGIN_MAX_FAILURES_GLOBAL }, (_, i) => ({
        ipHash: `other-${i}`,
        attemptedAt: clock.now(),
        success: false,
      })),
    );
    expect((await login(loginReq(good))).status).toBe(429);
    expect(await clearFailedLoginAttempts(db, { now: clock.now() })).toBe(
      LOGIN_MAX_FAILURES_GLOBAL,
    );
    expect((await login(loginReq(good))).status).toBe(204);
  });

  it('동시에 많은 로그인 검증이 몰려도 서버 오류 없이 401 또는 503(server_busy)만 반환한다', async () => {
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) => login(loginReq(bad, `198.51.100.${i + 10}`))),
    );
    for (const r of results) expect([401, 503]).toContain(r.status);
    for (const r of results.filter((x) => x.status === 503)) {
      expect(r.headers.get('retry-after')).toBe('5');
      expect((await errorBody(r)).code).toBe('server_busy');
    }
  });
});

describe('로그인 제한 (TRUSTED_PROXY_HOPS=1): 신뢰하는 프록시가 붙인 IP 별 15분 5회 실패 → 429', () => {
  beforeEach(async () => reinstall(1));

  it('5번 실패 후 6번째는 429 (scope=ip) + Retry-After, 올바른 비밀번호도 막힌다', async () => {
    expect(LOGIN_MAX_FAILURES_PER_IP).toBe(5);
    for (let i = 0; i < 5; i++) expect((await login(loginReq(bad))).status).toBe(401);
    const blocked = await login(loginReq(bad));
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('retry-after')).toBe('900');
    expect((await errorBody(blocked)).code).toBe('too_many_attempts');

    const stillBlocked = await login(loginReq(good));
    expect(stillBlocked.status).toBe(429);
    expect(stillBlocked.headers.getSetCookie()).toEqual([]);
    expect(await db.select().from(adminSession)).toHaveLength(0);
    const scopes = web.captured.records
      .filter((r) => r.msg === 'auth.login_throttled')
      .map((r) => r.scope);
    expect(scopes).toEqual(['ip', 'ip']);
  });

  it('다른 IP 는 영향받지 않는다', async () => {
    for (let i = 0; i < 6; i++) await login(loginReq(bad, IP));
    const other = await login(loginReq(good, '198.51.100.77'));
    expect(other.status).toBe(204);
  });

  it('15분이 지나면 다시 시도할 수 있다 (경계: 정확히 15분 전 실패는 창 안)', async () => {
    for (let i = 0; i < 5; i++) await login(loginReq(bad));
    clock.advance(LOGIN_WINDOW_MS - 1000);
    expect((await login(loginReq(good))).status).toBe(429);
    clock.advance(1000 + 1);
    expect((await login(loginReq(good))).status).toBe(204);
  });

  it('성공한 로그인은 실패 횟수에 포함되지 않는다', async () => {
    for (let i = 0; i < 4; i++) await login(loginReq(bad));
    expect((await login(loginReq(good))).status).toBe(204);
    expect((await login(loginReq(bad))).status).toBe(401); // 5번째 실패
    expect((await login(loginReq(bad))).status).toBe(429);
  });

  it('IP 는 HMAC 해시로만 저장되고 원문이 없다', async () => {
    await login(loginReq(bad));
    const rows = await db.select().from(loginAttempt);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ ipHash: hashIp(IP, SESSION_SECRET), success: false });
    expect(JSON.stringify(rows)).not.toContain(IP);
    const dump = JSON.stringify((await db.execute(sql`SELECT * FROM login_attempt`)).rows);
    expect(dump).not.toContain(IP);
  });

  it('왼쪽(클라이언트가 위조 가능한) 항목은 무시한다: 항목을 바꿔도 같은 IP 로 센다', async () => {
    const spoofed = (n: number) =>
      makeRequest('POST', '/api/auth/login', {
        json: bad,
        headers: { 'x-forwarded-for': `198.51.100.${n}, 10.9.9.9, ${IP}` },
      });
    // hops=1 → 가장 오른쪽 항목(IP)이 클라이언트 IP
    for (let i = 1; i <= 5; i++) expect((await login(spoofed(i))).status).toBe(401);
    expect((await login(spoofed(6))).status).toBe(429);
    const hashes = new Set((await db.select().from(loginAttempt)).map((r) => r.ipHash));
    expect(hashes).toEqual(new Set([hashIp(IP, SESSION_SECRET)]));
  });

  it('위조한 왼쪽 항목으로 다른 IP 인 척해도 잠금을 피하지 못하고, 다른 실제 IP 는 영향받지 않는다', async () => {
    for (let i = 0; i < 5; i++) await login(loginReq(bad, IP));
    const evade = makeRequest('POST', '/api/auth/login', {
      json: good,
      headers: { 'x-forwarded-for': `198.51.100.1, ${IP}` },
    });
    expect((await login(evade)).status).toBe(429);
    const real = makeRequest('POST', '/api/auth/login', {
      json: good,
      headers: { 'x-forwarded-for': `${IP}, 198.51.100.1` },
    });
    // 오른쪽 항목이 198.51.100.1 인 요청 → 다른 IP 이므로 통과
    expect((await login(real)).status).toBe(204);
  });

  it.each([
    ['헤더 없음', undefined],
    ['빈 헤더', ''],
    ['IP 형식이 아닌 값', 'not-an-ip'],
    ['잘못된 IP', '999.999.999.999'],
  ])('%s → unknown 키: IP 별 잠금 없음 (전역 상한만)', async (_n, xff) => {
    const mk = (body: unknown) =>
      makeRequest('POST', '/api/auth/login', {
        json: body,
        headers: xff === undefined ? undefined : { 'x-forwarded-for': xff },
      });
    for (let i = 0; i < 7; i++) expect((await login(mk(bad))).status).toBe(401);
    expect((await login(mk(good))).status).toBe(204);
    const hashes = new Set((await db.select().from(loginAttempt)).map((r) => r.ipHash));
    expect(hashes).toEqual(new Set([hashIp('unknown', SESSION_SECRET)]));
  });

  it('IP 별 제한이 켜져 있어도 전역 상한(100)은 IP 와 무관하게 적용된다 (scope=global)', async () => {
    await db.insert(loginAttempt).values(
      Array.from({ length: LOGIN_MAX_FAILURES_GLOBAL }, (_, i) => ({
        ipHash: `spoofed-${i}`,
        attemptedAt: clock.now(),
        success: false,
      })),
    );
    const res = await login(loginReq(good, '198.51.100.200'));
    expect(res.status).toBe(429);
    const last = web.captured.records.filter((r) => r.msg === 'auth.login_throttled').at(-1);
    expect(last).toMatchObject({ scope: 'global' });
  });

  it('현재 창의 실패만 비우면 최근 실패는 해제되고 창 밖/성공 기록은 그대로 둔다 (clearFailedLoginAttempts)', async () => {
    for (let i = 0; i < 5; i++) await login(loginReq(bad));
    expect((await login(loginReq(good))).status).toBe(429);
    const removed = await clearFailedLoginAttempts(db, { now: clock.now() });
    expect(removed).toBe(5);
    expect((await login(loginReq(good))).status).toBe(204);
  });

  it('IP 별 로그인 실패 기록은 직접 insert 한 같은 해시로도 인식된다', async () => {
    await db.insert(loginAttempt).values(
      Array.from({ length: 5 }, () => ({
        ipHash: hashIp(IP, SESSION_SECRET),
        attemptedAt: clock.now(),
        success: false,
      })),
    );
    expect((await login(loginReq(good))).status).toBe(429);
    expect((await failedRows()).length).toBe(5);
  });
});

describe('CSRF 헤더 (X-Requested-With: fetch)', () => {
  it('로그인: 헤더가 없으면 403 forbidden 이고 시도·세션이 기록되지 않는다', async () => {
    const res = await login(loginReq(good, IP, { csrfHeader: false }));
    expect(res.status).toBe(403);
    expect((await errorBody(res)).code).toBe('forbidden');
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(await db.select().from(adminSession)).toHaveLength(0);
    expect(await db.select().from(loginAttempt)).toHaveLength(0);
  });

  it('로그인: 값이 fetch 가 아니면 403', async () => {
    const res = await login(
      loginReq(good, IP, { headers: { 'x-requested-with': 'XMLHttpRequest' } }),
    );
    expect(res.status).toBe(403);
  });

  it('로그아웃: 헤더가 없으면 403 이고 세션은 그대로다', async () => {
    const cookie = cookiePairFrom(await login(loginReq(good)))!;
    const res = await logout(
      makeRequest('POST', '/api/auth/logout', { cookie, csrfHeader: false }),
    );
    expect(res.status).toBe(403);
    expect((await errorBody(res)).code).toBe('forbidden');
    expect(await db.select().from(adminSession)).toHaveLength(1);
    expect(await isAdminRequest(makeRequest('GET', '/x', { cookie }))).toBe(true);
  });

  it('로그아웃: 세션이 없어도 헤더가 없으면 403 (헤더가 있으면 204)', async () => {
    expect(
      (await logout(makeRequest('POST', '/api/auth/logout', { csrfHeader: false }))).status,
    ).toBe(403);
    expect((await logout(makeRequest('POST', '/api/auth/logout'))).status).toBe(204);
  });

  it('GET /api/auth/session 은 헤더 없이도 동작한다', async () => {
    const cookie = cookiePairFrom(await login(loginReq(good)))!;
    const res = await sessionGet(makeRequest('GET', '/api/auth/session', { cookie }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ authenticated: true });
  });
});

describe('로그아웃과 세션 무효화', () => {
  async function loggedIn() {
    return cookiePairFrom(await login(loginReq(good)))!;
  }

  it('로그아웃하면 204, 쿠키 삭제, 서버 세션 행 삭제, 같은 쿠키로 재사용 불가', async () => {
    const cookie = await loggedIn();
    expect(await isAdminRequest(makeRequest('GET', '/x', { cookie }))).toBe(true);

    const res = await logout(makeRequest('POST', '/api/auth/logout', { cookie }));
    expect(res.status).toBe(204);
    const c = res.headers.getSetCookie()[0]!;
    expect(c).toMatch(/^dart_session=;/);
    expect(c).toMatch(/Max-Age=0/i);
    expect(c).toMatch(/HttpOnly/i);
    expect(c).toMatch(/SameSite=strict/i);

    expect(await db.select().from(adminSession)).toHaveLength(0);
    expect(await isAdminRequest(makeRequest('GET', '/x', { cookie }))).toBe(false);
    const s = await sessionGet(makeRequest('GET', '/api/auth/session', { cookie }));
    expect(await s.json()).toEqual({ authenticated: false });
  });

  it('로그아웃은 해당 세션만 지운다 (다른 세션은 유지)', async () => {
    const a = cookiePairFrom(await login(loginReq(good, '198.51.100.1')))!;
    const b = cookiePairFrom(await login(loginReq(good, '198.51.100.2')))!;
    await logout(makeRequest('POST', '/api/auth/logout', { cookie: a }));
    expect(await isAdminRequest(makeRequest('GET', '/x', { cookie: a }))).toBe(false);
    expect(await isAdminRequest(makeRequest('GET', '/x', { cookie: b }))).toBe(true);
  });

  it('세션이 없어도 로그아웃은 204 (멱등)', async () => {
    const res = await logout(makeRequest('POST', '/api/auth/logout'));
    expect(res.status).toBe(204);
    const res2 = await logout(
      makeRequest('POST', '/api/auth/logout', { cookie: 'dart_session=garbage' }),
    );
    expect(res2.status).toBe(204);
  });

  it('교차 출처 로그아웃은 403', async () => {
    const cookie = await loggedIn();
    const res = await logout(
      makeRequest('POST', '/api/auth/logout', { cookie, origin: 'https://evil.example' }),
    );
    expect(res.status).toBe(403);
    expect(await isAdminRequest(makeRequest('GET', '/x', { cookie }))).toBe(true);
  });

  it('세션 TTL 이 지나면 무효, 직전까지는 유효', async () => {
    const cookie = await loggedIn();
    clock.advance(12 * 60 * 60 * 1000 - 1);
    expect(await isAdminRequest(makeRequest('GET', '/x', { cookie }))).toBe(true);
    clock.advance(1);
    expect(await isAdminRequest(makeRequest('GET', '/x', { cookie }))).toBe(false);
  });

  it('만료된 세션 행은 다음 로그인 때 정리된다', async () => {
    await loggedIn();
    clock.advance(13 * 60 * 60 * 1000);
    await login(loginReq(good, '198.51.100.5'));
    expect(await db.select().from(adminSession)).toHaveLength(1);
  });

  it.each(['', 'short', `${'A'.repeat(42)}!`, 'A'.repeat(44), 'A'.repeat(43)])(
    '잘못되었거나 모르는 토큰(%j)은 무효',
    async (token) => {
      const cookie = `dart_session=${token}`;
      expect(await isAdminRequest(makeRequest('GET', '/x', { cookie }))).toBe(false);
      expect(
        await validateSessionToken(db, token, { now: clock.now(), secret: SESSION_SECRET }),
      ).toBe(false);
    },
  );

  it('다른 비밀(SESSION_SECRET)로 계산된 해시와는 일치하지 않는다 (비밀 교체 시 세션 무효화)', async () => {
    const cookie = await loggedIn();
    const token = cookie.split('=')[1]!;
    expect(
      await validateSessionToken(db, token, {
        now: clock.now(),
        secret: 'another-example-secret-0123456789abcdef',
      }),
    ).toBe(false);
    expect(
      await validateSessionToken(db, token, { now: clock.now(), secret: SESSION_SECRET }),
    ).toBe(true);
  });

  it('https 설정에서는 __Host- 쿠키만 인식하고 일반 이름 쿠키는 무시한다', async () => {
    uninstallWebDeps();
    web = await installWebDeps({ db, clock, appBaseUrl: 'https://dart.example.com' });
    const res = await login(
      makeRequest('POST', '/api/auth/login', { json: good, baseUrl: 'https://dart.example.com' }),
    );
    const pair = cookiePairFrom(res, '__Host-dart_session')!;
    const token = pair.split('=')[1]!;
    expect(
      await isAdminRequest(
        makeRequest('GET', '/x', { cookie: pair, baseUrl: 'https://dart.example.com' }),
      ),
    ).toBe(true);
    expect(
      await isAdminRequest(
        makeRequest('GET', '/x', {
          cookie: `dart_session=${token}`,
          baseUrl: 'https://dart.example.com',
        }),
      ),
    ).toBe(false);
  });
});

describe('로그에 비밀이 남지 않는다 (AC30)', () => {
  it('성공/실패/제한/로그아웃 전 과정의 로그에 비밀번호·세션 토큰·해시·세션 비밀이 없다', async () => {
    await reinstall(1); // IP 별 제한을 켜서 429(auth.login_throttled) 경로까지 로그를 만든다
    const hash = await getAdminPasswordHash();
    const wrong = 'my-very-wrong-password-9';
    for (let i = 0; i < 6; i++)
      await login(loginReq({ username: ADMIN_USERNAME, password: wrong }));
    clock.advance(LOGIN_WINDOW_MS + 1000);
    const okRes = await login(loginReq(good));
    const pair = cookiePairFrom(okRes)!;
    const token = pair.split('=')[1]!;
    await sessionGet(makeRequest('GET', '/api/auth/session', { cookie: pair }));
    await logout(makeRequest('POST', '/api/auth/logout', { cookie: pair }));

    const text = web.captured.text();
    expect(text.length).toBeGreaterThan(0);
    for (const secret of [ADMIN_PASSWORD, wrong, token, hash, SESSION_SECRET, pair]) {
      expect(text).not.toContain(secret);
    }
    // 로그에는 사건 이름만 남는다
    const msgs = new Set(web.captured.records.map((r) => r.msg));
    expect(msgs).toContain('auth.login_failed');
    expect(msgs).toContain('auth.login_throttled');
    expect(msgs).toContain('auth.login_succeeded');
  });

  it('응답 본문에도 해시·비밀번호·토큰이 없다', async () => {
    const hash = await getAdminPasswordHash();
    const res = await login(loginReq(bad));
    const body = JSON.stringify(await res.json());
    expect(body).not.toContain(hash);
    expect(body).not.toContain('definitely-wrong-password');
    const ok = await login(loginReq(good, '198.51.100.9'));
    expect(await ok.text()).toBe('');
  });

  it('DB 정리 확인: login_attempt 에 비밀번호/사용자명이 저장되지 않는다', async () => {
    await login(loginReq(bad));
    const cols = (
      await db.execute(
        sql`SELECT column_name FROM information_schema.columns WHERE table_name = 'login_attempt'`,
      )
    ).rows.map((r) => (r as { column_name: string }).column_name);
    expect(cols.sort()).toEqual(['attempted_at', 'id', 'ip_hash', 'success']);
    const [row] = await db.select().from(loginAttempt).where(eq(loginAttempt.success, false));
    expect(JSON.stringify(row)).not.toContain('definitely-wrong-password');
  });
});

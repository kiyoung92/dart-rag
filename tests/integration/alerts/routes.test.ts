// M4-16 (AC27): 알림 읽음 관리자 라우트 — 인증/출처/CSRF/요청 상한 순서, 입력 검증, 방문자에게는 보이지 않음
//   GET  /api/admin/alerts/unread-count   200 {count}   (GET 은 요청 상한을 소비하지 않는다 — 60초 배지 폴링)
//   POST /api/admin/alerts/{id}/read      204 멱등 / 400 / 404
//   POST /api/admin/alerts/read-all       200 {updated}  (본문 생략 또는 {upToId})
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as readAll } from '@/app/api/admin/alerts/read-all/route';
import { POST as readOne } from '@/app/api/admin/alerts/[id]/read/route';
import { GET as unreadCount } from '@/app/api/admin/alerts/unread-count/route';
import { POST as login } from '@/app/api/auth/login/route';
import { clearRegisteredSecrets } from '@/core/shared/logger';
import { alert } from '@/db/schema/alerts';
import { adminAuditLog, jobs, rateLimitBucket } from '@/db/schema/ops';
import { RATE_LIMITED_MESSAGE } from '@/server/rate-limit';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { seedAlert } from '../../support/slack';
import {
  installWebDeps,
  loginAsAdmin,
  makeRequest,
  uninstallWebDeps,
  type RequestOptions,
  type WebTestContext,
} from '../../support/web';

const { db, close } = createTestDb({ max: 20 });
const clock = createFakeClock('2026-03-02T00:00:00.000Z');
let web: WebTestContext;
let cookie: string;

async function install(limit?: number) {
  web = await installWebDeps({
    db,
    clock,
    ...(limit !== undefined ? { adminMutationRateLimitPerMin: limit } : {}),
  });
}

beforeEach(async () => {
  clearRegisteredSecrets();
  clock.set('2026-03-02T00:00:00.000Z');
  await truncateAll(db);
  await install();
  cookie = await loginAsAdmin(login);
});
afterEach(() => {
  uninstallWebDeps();
  clearRegisteredSecrets();
  vi.restoreAllMocks();
});
afterAll(async () => close());

const getCount = (o: RequestOptions = {}) =>
  unreadCount(makeRequest('GET', '/api/admin/alerts/unread-count', { cookie, ...o }));
const postRead = (id: string | number, o: RequestOptions = {}) =>
  readOne(makeRequest('POST', `/api/admin/alerts/${id}/read`, { cookie, ...o }), {
    params: Promise.resolve({ id: String(id) }),
  });
const postReadAll = (o: RequestOptions = {}) =>
  readAll(makeRequest('POST', '/api/admin/alerts/read-all', { cookie, ...o }));

const seed = (minAgo = 0, o: Parameters<typeof seedAlert>[2] = {}) =>
  seedAlert(db, clock, { createdAt: new Date(clock.now().getTime() - minAgo * 60_000), ...o });
const readAtOf = async (id: number) =>
  (await db.select().from(alert).where(eq(alert.id, id)))[0]!.readAt;
const bucket = async () =>
  (await db.select().from(rateLimitBucket).where(eq(rateLimitBucket.bucket, 'admin.mutation')))[0];

async function errorOf(res: Response) {
  const body = (await res.json()) as { error: { code: string; message: string } };
  expect(Object.keys(body)).toEqual(['error']);
  return body.error;
}

describe('GET /api/admin/alerts/unread-count', () => {
  it('관리자: 200 {count} 이고 no-store (이전 관심 회사 포함 전체 미읽음)', async () => {
    await seed(3);
    await seed(2, { corpCode: '00000009' });
    await seed(1, { readAt: new Date('2026-03-01T00:00:00Z') });
    const res = await getCount();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ count: 2 });
  });

  it('알림이 없으면 0', async () => {
    expect(await (await getCount()).json()).toEqual({ count: 0 });
  });

  it('방문자(세션 없음)는 401 이고 개수를 알 수 없다', async () => {
    await seed();
    const res = await getCount({ cookie: '' });
    expect(res.status).toBe(401);
    expect((await errorOf(res)).code).toBe('unauthorized');
  });

  it('잘못된 세션 쿠키도 401', async () => {
    expect((await getCount({ cookie: 'dart_session=invalid' })).status).toBe(401);
  });

  it('교차 출처 요청은 세션이 있어도 403', async () => {
    expect((await getCount({ origin: 'https://evil.example' })).status).toBe(403);
    expect((await getCount({ secFetchSite: 'cross-site' })).status).toBe(403);
  });

  it('GET 은 요청 상한을 소비하지 않는다: 100번 호출해도 버킷이 없거나 그대로이고 한도 소진 후에도 200', async () => {
    uninstallWebDeps();
    await install(2);
    cookie = await loginAsAdmin(login, { ip: '203.0.113.7' });
    const a = await seed();
    expect((await postRead(a.alertId)).status).toBe(204);
    expect((await postReadAll()).status).toBe(200); // 한도(2) 소진
    expect((await bucket())!.count).toBe(2);
    for (let i = 0; i < 100; i++) {
      const res = await getCount();
      expect(res.status).toBe(200);
    }
    expect((await bucket())!.count).toBe(2);
    // 변경 요청은 소진되어 429, GET 은 계속 200
    expect((await postReadAll()).status).toBe(429);
    expect((await getCount()).status).toBe(200);
  });

  it('GET 만 쓰면 버킷 행이 생기지 않는다', async () => {
    for (let i = 0; i < 5; i++) await getCount();
    expect(await db.select().from(rateLimitBucket)).toHaveLength(0);
  });
});

describe('POST /api/admin/alerts/{id}/read', () => {
  it('204 본문 없음 + no-store, 알림이 읽음 처리된다', async () => {
    const a = await seed();
    const res = await postRead(a.alertId);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await readAtOf(a.alertId)).toEqual(clock.now());
  });

  it('멱등: 이미 읽은 알림도 204 이고 처음 읽은 시각을 유지한다', async () => {
    const a = await seed();
    await postRead(a.alertId);
    const first = await readAtOf(a.alertId);
    clock.advance(60_000);
    expect((await postRead(a.alertId)).status).toBe(204);
    expect(await readAtOf(a.alertId)).toEqual(first);
  });

  it('다른 알림은 영향이 없다', async () => {
    const a = await seed(2);
    const b = await seed(1);
    await postRead(a.alertId);
    expect(await readAtOf(b.alertId)).toBeNull();
  });

  it('존재하지 않는 알림은 404 not_found (한국어 메시지)', async () => {
    const res = await postRead(999_999);
    expect(res.status).toBe(404);
    expect(await errorOf(res)).toEqual({ code: 'not_found', message: '알림을 찾을 수 없습니다.' });
  });

  it.each([
    '0',
    '-1',
    '01',
    'abc',
    '1.5',
    '1e3',
    ' 1',
    '1 ',
    '+1',
    '0x10',
    '12345678901234567',
    '99999999999999999999',
  ])('잘못된 ID %j 는 400 invalid_input 이고 변경 없음', async (id) => {
    const a = await seed();
    const res = await postRead(id);
    expect(res.status).toBe(400);
    expect((await errorOf(res)).code).toBe('invalid_input');
    expect(await readAtOf(a.alertId)).toBeNull();
  });

  it('안전한 정수 범위를 넘는 ID(16자리)는 400', async () => {
    const res = await postRead('9007199254740993'); // 2^53 + 1
    expect(res.status).toBe(400);
  });

  it('세션 없음 401, 읽음 변경 없음', async () => {
    const a = await seed();
    expect((await postRead(a.alertId, { cookie: '' })).status).toBe(401);
    expect(await readAtOf(a.alertId)).toBeNull();
  });

  it('교차 출처 403, X-Requested-With 누락 403 — 변경 없음', async () => {
    const a = await seed();
    expect((await postRead(a.alertId, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await postRead(a.alertId, { secFetchSite: 'cross-site' })).status).toBe(403);
    expect((await postRead(a.alertId, { csrfHeader: false })).status).toBe(403);
    expect(await readAtOf(a.alertId)).toBeNull();
  });

  it('POST 는 admin.mutation 을 1회 소비한다 (성공·404·400 모두), 401/403 은 소비하지 않는다', async () => {
    const a = await seed();
    await postRead(a.alertId, { cookie: '' });
    await postRead(a.alertId, { csrfHeader: false });
    expect(await bucket()).toBeUndefined();
    await postRead(a.alertId);
    expect((await bucket())!.count).toBe(1);
    await postRead(999_999);
    expect((await bucket())!.count).toBe(2);
    await postRead('abc');
    expect((await bucket())!.count).toBe(3);
  });

  it('감사 기록·작업을 만들지 않는다 (읽음 표시는 설정 변경이 아니다)', async () => {
    const a = await seed();
    await postRead(a.alertId);
    expect(await db.select().from(adminAuditLog)).toHaveLength(0);
    expect(await db.select().from(jobs)).toHaveLength(0);
  });

  it('요청 상한 초과는 429 + Retry-After + 한국어 메시지이고 읽음 처리되지 않는다', async () => {
    uninstallWebDeps();
    await install(2);
    cookie = await loginAsAdmin(login, { ip: '203.0.113.8' });
    const a = await seed();
    await postRead(999_999);
    await postRead(999_999);
    const res = await postRead(a.alertId);
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('60');
    expect(await errorOf(res)).toEqual({ code: 'rate_limited', message: RATE_LIMITED_MESSAGE });
    expect(await readAtOf(a.alertId)).toBeNull();
  });

  it('순서: 소진된 뒤에도 401 → 403 → 429', async () => {
    uninstallWebDeps();
    await install(1);
    cookie = await loginAsAdmin(login, { ip: '203.0.113.9' });
    const a = await seed();
    await postRead(a.alertId);
    expect((await postRead(a.alertId, { cookie: 'dart_session=invalid' })).status).toBe(401);
    expect((await postRead(a.alertId, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await postRead(a.alertId, { csrfHeader: false })).status).toBe(403);
    expect((await postRead(a.alertId)).status).toBe(429);
  });

  it('로그에는 alertId 만 남고 세션 쿠키는 없다', async () => {
    const a = await seed();
    await postRead(a.alertId);
    const rec = web.captured.records.find((r) => r.msg === 'alerts.marked_read');
    expect(rec).toMatchObject({ alertId: a.alertId });
    expect(web.captured.text()).not.toContain(cookie.split('=')[1]!);
  });
});

describe('POST /api/admin/alerts/read-all', () => {
  it('본문이 없으면 읽지 않은 알림 전부를 처리하고 200 {updated}', async () => {
    const early = new Date('2026-03-01T00:00:00Z');
    const read = await seed(3, { readAt: early });
    await seed(2);
    await seed(1);
    const res = await postReadAll();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ updated: 2 });
    expect(await readAtOf(read.alertId)).toEqual(early);
    expect(await (await getCount()).json()).toEqual({ count: 0 });
  });

  it('{upToId} 를 주면 그 id 이하만 처리하고 뒤에 도착한 알림은 안 읽음으로 남는다', async () => {
    const a = await seed(3);
    const b = await seed(2);
    const late = await seed(1);
    const res = await postReadAll({ json: { upToId: b.alertId } });
    expect(await res.json()).toEqual({ updated: 2 });
    expect(await readAtOf(a.alertId)).not.toBeNull();
    expect(await readAtOf(b.alertId)).not.toBeNull();
    expect(await readAtOf(late.alertId)).toBeNull();
  });

  it('빈 JSON 객체 {} 도 허용된다 (전체 처리)', async () => {
    await seed();
    expect(await (await postReadAll({ json: {} })).json()).toEqual({ updated: 1 });
  });

  it('처리할 알림이 없으면 0', async () => {
    expect(await (await postReadAll()).json()).toEqual({ updated: 0 });
  });

  it.each([
    ['0', { upToId: 0 }],
    ['음수', { upToId: -1 }],
    ['소수', { upToId: 1.5 }],
    ['문자열', { upToId: '5' }],
    ['null', { upToId: null }],
    ['안전하지 않은 정수', { upToId: 2 ** 60 }],
    ['추가 키', { upToId: 1, extra: true }],
    ['알 수 없는 키만', { all: true }],
  ])('잘못된 본문(%s)은 400 invalid_input 이고 변경 없음', async (_name, json) => {
    const a = await seed();
    const res = await postReadAll({ json });
    expect(res.status).toBe(400);
    expect((await errorOf(res)).code).toBe('invalid_input');
    expect(await readAtOf(a.alertId)).toBeNull();
  });

  it('JSON 이 아니거나 배열인 본문, Content-Type 이 JSON 이 아닌 본문은 400', async () => {
    const a = await seed();
    expect((await postReadAll({ body: '{not json' })).status).toBe(400);
    expect((await postReadAll({ body: '[1,2]' })).status).toBe(400);
    expect((await postReadAll({ body: '{"upToId":1}', contentType: 'text/plain' })).status).toBe(
      400,
    );
    expect(await readAtOf(a.alertId)).toBeNull();
  });

  it('세션 없음 401, 교차 출처·CSRF 헤더 누락 403 — 변경 없음', async () => {
    const a = await seed();
    expect((await postReadAll({ cookie: '' })).status).toBe(401);
    expect((await postReadAll({ origin: 'https://evil.example' })).status).toBe(403);
    expect((await postReadAll({ csrfHeader: false })).status).toBe(403);
    expect(await readAtOf(a.alertId)).toBeNull();
    expect(await bucket()).toBeUndefined();
  });

  it('admin.mutation 을 1회 소비하고, 소진되면 429 이며 읽음 처리되지 않는다', async () => {
    uninstallWebDeps();
    await install(1);
    cookie = await loginAsAdmin(login, { ip: '203.0.113.10' });
    const a = await seed();
    await postReadAll(); // 한도(1) 소진 (이 알림은 이미 처리됨)
    const b = await seed();
    const res = await postReadAll();
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('60');
    expect(await readAtOf(b.alertId)).toBeNull();
    expect(await readAtOf(a.alertId)).not.toBeNull();
  });

  it('로그에는 처리 건수만 남는다', async () => {
    await seed();
    await postReadAll();
    expect(web.captured.records.find((r) => r.msg === 'alerts.marked_all_read')).toMatchObject({
      count: 1,
    });
  });
});

describe('웹 라우트는 외부 호출을 하지 않는다 (AC27)', () => {
  it('세 라우트를 성공·실패 경로로 호출해도 전역 fetch 는 0회', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    const a = await seed();
    await getCount();
    await getCount({ cookie: '' });
    await postRead(a.alertId);
    await postRead(999_999);
    await postRead('abc');
    await postReadAll();
    await postReadAll({ json: { upToId: 'x' } });
    expect(spy).not.toHaveBeenCalled();
  });
});

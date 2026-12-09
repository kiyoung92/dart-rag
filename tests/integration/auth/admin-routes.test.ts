// AC27 (API 수준) + AC3/AC32 (HTTP 계층): 모든 변경(mutating) 관리자 라우트
// - 세션이 없으면 401, 세션이 있어도 교차 출처(Origin / Sec-Fetch-Site)면 403 — 어떤 변경도 일어나지 않는다
// - 웹 라우트는 어떤 경우에도 외부 fetch 를 호출하지 않는다 (전역 fetch 스파이 0회)
// - 오류 본문 { error: { code, message(한국어) } }, 서비스 규칙 위반의 HTTP 상태 매핑
import { isNull } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as searchGet } from '@/app/api/admin/companies/search/route';
import { POST as marketSync } from '@/app/api/admin/master/market-sync/route';
import { POST as masterSync } from '@/app/api/admin/master/sync/route';
import { PUT as putOur } from '@/app/api/admin/workspace/our-company/route';
import { DELETE as deletePeer } from '@/app/api/admin/workspace/peers/[corpCode]/route';
import { POST as postPeer } from '@/app/api/admin/workspace/peers/route';
import { POST as seedDemo } from '@/app/api/admin/workspace/seed-demo/route';
import { POST as login } from '@/app/api/auth/login/route';
import { POST as logout } from '@/app/api/auth/logout/route';
import { GET as sessionGet } from '@/app/api/auth/session/route';
import { syncCorpMasterFromZip } from '@/core/master/sync';
import { clearRegisteredSecrets, noopLogger } from '@/core/shared/logger';
import { jobs } from '@/db/schema/ops';
import { workspaceMember } from '@/db/schema/workspace';
import type { WorkspaceDTO } from '@/server/contracts';
import { createFakeClock } from '../../support/clock';
import {
  DEMO_CORP_CODES,
  buildCorpCodeZip,
  corpCodeOf,
  demoMasterRows,
} from '../../support/corp-zip';
import { createTestDb, truncateAll } from '../../support/db';
import {
  ADMIN_PASSWORD,
  ADMIN_USERNAME,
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

beforeEach(async () => {
  clearRegisteredSecrets();
  clock.set('2026-03-02T00:00:00.000Z');
  await truncateAll(db);
  web = await installWebDeps({ db, clock });
  cookie = await loginAsAdmin(login);
});
afterEach(() => {
  uninstallWebDeps();
  clearRegisteredSecrets();
});
afterAll(async () => close());

const code = corpCodeOf;
async function loadMaster() {
  await syncCorpMasterFromZip(
    { db, clock, logger: noopLogger },
    buildCorpCodeZip([
      ...demoMasterRows(),
      ...Array.from({ length: 14 }, (_, i) => ({
        corpCode: code(i + 1),
        corpName: `경쟁후보${i + 1}`,
        stockCode: String(200_000 + i),
      })),
    ]),
  );
}

interface MutatingRoute {
  name: string;
  /** 요청 전달 방식 */
  call: (opts: RequestOptions) => Promise<Response>;
}
const asJson = { 'content-type': 'application/json' };
const MUTATING: MutatingRoute[] = [
  {
    name: 'PUT /api/admin/workspace/our-company',
    call: (o) =>
      putOur(
        makeRequest('PUT', '/api/admin/workspace/our-company', {
          json: { corpCode: code(1) },
          ...o,
        }),
      ),
  },
  {
    name: 'POST /api/admin/workspace/peers',
    call: (o) =>
      postPeer(
        makeRequest('POST', '/api/admin/workspace/peers', { json: { corpCode: code(2) }, ...o }),
      ),
  },
  {
    name: 'DELETE /api/admin/workspace/peers/{corpCode}',
    call: (o) =>
      deletePeer(makeRequest('DELETE', `/api/admin/workspace/peers/${code(2)}`, o), {
        params: Promise.resolve({ corpCode: code(2) }),
      }),
  },
  {
    name: 'POST /api/admin/workspace/seed-demo',
    call: (o) => seedDemo(makeRequest('POST', '/api/admin/workspace/seed-demo', o)),
  },
  {
    name: 'POST /api/admin/master/sync',
    call: (o) => masterSync(makeRequest('POST', '/api/admin/master/sync', o)),
  },
  // M2: 시장 구분 일괄 갱신 등록 (인덱스 4 의 master/sync 뒤에 추가해 기존 인덱스 참조를 유지한다)
  {
    name: 'POST /api/admin/master/market-sync',
    call: (o) => marketSync(makeRequest('POST', '/api/admin/master/market-sync', o)),
  },
];

async function dbState() {
  return {
    members: await db.select().from(workspaceMember).orderBy(workspaceMember.id),
    queue: await db.select().from(jobs).orderBy(jobs.id),
  };
}

async function errorOf(res: Response) {
  const body = (await res.json()) as { error: { code: string; message: string } };
  expect(Object.keys(body)).toEqual(['error']);
  expect(body.error.message).toMatch(/[가-힣]/);
  return body.error;
}

describe('AC27: 세션 없는 변경 요청은 401', () => {
  it.each(MUTATING.map((r) => [r.name, r] as const))('%s', async (_name, route) => {
    await loadMaster();
    const before = await dbState();
    const res = await route.call({});
    expect(res.status).toBe(401);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(await errorOf(res)).toMatchObject({ code: 'unauthorized' });
    expect(await dbState()).toEqual(before);
  });

  it.each(MUTATING.map((r) => [r.name, r] as const))(
    '%s — 무효한 쿠키(모르는 토큰/형식 오류)도 401',
    async (_name, route) => {
      await loadMaster();
      for (const c of ['dart_session=' + 'A'.repeat(43), 'dart_session=garbage', 'other=1']) {
        const res = await route.call({ cookie: c });
        expect(res.status).toBe(401);
      }
      expect((await dbState()).queue).toHaveLength(0);
    },
  );

  it.each(MUTATING.map((r) => [r.name, r] as const))(
    '%s — 로그아웃한 세션 쿠키는 401',
    async (_name, route) => {
      await loadMaster();
      await logout(makeRequest('POST', '/api/auth/logout', { cookie }));
      expect((await route.call({ cookie })).status).toBe(401);
    },
  );

  it.each(MUTATING.map((r) => [r.name, r] as const))(
    '%s — 만료된 세션은 401',
    async (_name, route) => {
      await loadMaster();
      clock.advance(13 * 60 * 60 * 1000);
      expect((await route.call({ cookie })).status).toBe(401);
    },
  );

  it('세션 없는 검색(GET)도 401', async () => {
    await loadMaster();
    const res = await searchGet(makeRequest('GET', '/api/admin/companies/search?q=엘앤에프'));
    expect(res.status).toBe(401);
    expect(await errorOf(res)).toMatchObject({ code: 'unauthorized' });
  });

  it('세션 없이 인증 확인 GET /api/auth/session 은 200 {authenticated:false} (읽기 전용 공개)', async () => {
    const res = await sessionGet(makeRequest('GET', '/api/auth/session'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ authenticated: false });
  });
});

describe('AC27: 세션이 있어도 교차 출처는 403', () => {
  const CROSS: Array<[string, RequestOptions]> = [
    ['Origin 이 다른 사이트', { origin: 'https://evil.example' }],
    ['Origin 이 다른 포트', { origin: 'http://localhost:3001' }],
    ['Origin 이 다른 스킴', { origin: 'https://localhost:3000' }],
    ['Origin: null', { origin: 'null' }],
    ['Sec-Fetch-Site: cross-site', { secFetchSite: 'cross-site' }],
    ['Sec-Fetch-Site: same-site', { secFetchSite: 'same-site' }],
    ['Sec-Fetch-Site: none (변경 요청)', { secFetchSite: 'none' }],
    [
      'same-origin 이라도 Origin 이 다름',
      { secFetchSite: 'same-origin', origin: 'https://evil.example' },
    ],
  ];

  for (const route of MUTATING) {
    describe(route.name, () => {
      it.each(CROSS)('%s → 403 forbidden, 상태 변화 없음', async (_n, extra) => {
        await loadMaster();
        const before = await dbState();
        const res = await route.call({ cookie, ...extra });
        expect(res.status).toBe(403);
        expect(await errorOf(res)).toMatchObject({ code: 'forbidden' });
        expect(await dbState()).toEqual(before);
      });
    });
  }

  it('검색(GET)도 교차 사이트 요청은 403, 주소창 직접 입력(Sec-Fetch-Site: none)은 허용', async () => {
    await loadMaster();
    const cross = await searchGet(
      makeRequest('GET', '/api/admin/companies/search?q=엘앤', {
        cookie,
        secFetchSite: 'cross-site',
      }),
    );
    expect(cross.status).toBe(403);
    const direct = await searchGet(
      makeRequest('GET', '/api/admin/companies/search?q=엘앤', { cookie, secFetchSite: 'none' }),
    );
    expect(direct.status).toBe(200);
  });

  it('세션이 없고 교차 출처이면 401 이 먼저 (인증 우선)', async () => {
    const res = await MUTATING[0]!.call({ origin: 'https://evil.example' });
    expect(res.status).toBe(401);
  });

  it('동일 출처(Origin = APP_BASE_URL, Sec-Fetch-Site: same-origin) + 세션이면 통과한다', async () => {
    await loadMaster();
    const res = await MUTATING[0]!.call({
      cookie,
      origin: 'http://localhost:3000',
      secFetchSite: 'same-origin',
    });
    expect(res.status).toBe(200);
  });
});

describe('AC27: X-Requested-With: fetch 헤더 (CSRF 추가 방어)', () => {
  const sameOrigin = { origin: 'http://localhost:3000', secFetchSite: 'same-origin' } as const;

  for (const route of MUTATING) {
    describe(route.name, () => {
      it('유효한 세션 + 동일 출처여도 헤더가 없으면 403 forbidden, 상태 변화 없음', async () => {
        await loadMaster();
        const before = await dbState();
        const res = await route.call({ cookie, ...sameOrigin, csrfHeader: false });
        expect(res.status).toBe(403);
        expect(await errorOf(res)).toMatchObject({
          code: 'forbidden',
          message: '허용되지 않은 요청입니다.',
        });
        expect(await dbState()).toEqual(before);
      });

      it('헤더 값이 fetch 가 아니면 403', async () => {
        await loadMaster();
        const res = await route.call({
          cookie,
          csrfHeader: false,
          headers: { 'x-requested-with': 'XMLHttpRequest' },
        });
        expect(res.status).toBe(403);
      });

      it('세션이 없으면 헤더가 없어도 401 이 먼저다', async () => {
        const res = await route.call({ csrfHeader: false });
        expect(res.status).toBe(401);
      });
    });
  }

  it('헤더가 있으면 변경 요청이 통과한다', async () => {
    await loadMaster();
    const res = await MUTATING[0]!.call({ cookie, ...sameOrigin });
    expect(res.status).toBe(200);
  });

  it('GET(검색)은 헤더 없이도 허용된다', async () => {
    await loadMaster();
    const res = await searchGet(
      makeRequest('GET', '/api/admin/companies/search?q=엘앤', { cookie }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});

describe('AC27: 웹 라우트는 외부 호출을 하지 않는다', () => {
  it('모든 라우트를 성공/실패 경로로 호출해도 전역 fetch 호출은 0회', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      throw new Error('웹 라우트가 외부 fetch 를 호출했습니다');
    });
    await loadMaster();
    const ok = {
      cookie,
      origin: 'http://localhost:3000',
      secFetchSite: 'same-origin',
    } satisfies RequestOptions;

    // 인증 API
    await sessionGet(makeRequest('GET', '/api/auth/session'));
    await login(
      makeRequest('POST', '/api/auth/login', {
        json: { username: ADMIN_USERNAME, password: 'wrong-password-xyz' },
      }),
    );
    // 인증 실패 / 교차 출처
    for (const r of MUTATING) {
      await r.call({});
      await r.call({ ...ok, origin: 'https://evil.example' });
    }
    // 성공 경로: 마스터 동기화 등록(등록만), 데모 시드, 우리 회사/경쟁사 변경, 검색
    expect((await masterSync(makeRequest('POST', '/api/admin/master/sync', ok))).status).toBe(202);
    expect((await seedDemo(makeRequest('POST', '/api/admin/workspace/seed-demo', ok))).status).toBe(
      200,
    );
    expect(
      (
        await putOur(
          makeRequest('PUT', '/api/admin/workspace/our-company', {
            ...ok,
            json: { corpCode: code(1) },
          }),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await postPeer(
          makeRequest('POST', '/api/admin/workspace/peers', { ...ok, json: { corpCode: code(2) } }),
        )
      ).status,
    ).toBe(201);
    expect(
      (
        await deletePeer(makeRequest('DELETE', `/api/admin/workspace/peers/${code(2)}`, ok), {
          params: Promise.resolve({ corpCode: code(2) }),
        })
      ).status,
    ).toBe(200);
    expect(
      (await searchGet(makeRequest('GET', '/api/admin/companies/search?q=엘앤', ok))).status,
    ).toBe(200);
    await logout(makeRequest('POST', '/api/auth/logout', ok));

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(fetchSpy.mock.calls).toHaveLength(0);
  });

  it('master sync 는 작업만 등록한다 (master.sync 큐, 외부 호출 없음)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const res = await masterSync(makeRequest('POST', '/api/admin/master/sync', { cookie }));
    expect(res.status).toBe(202);
    const body = (await res.json()) as { jobId: number };
    const rows = await db.select().from(jobs);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: body.jobId,
      queue: 'master.sync',
      status: 'queued',
      dedupeKey: 'master.sync',
      payload: { reason: 'manual' },
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('웹 env 스키마에는 OpenDART/LLM/Slack 비밀이 없고, 설정 오류도 비밀을 노출하지 않는다', () => {
    const json = JSON.stringify(web.webEnv);
    expect(json).not.toMatch(/OPENDART|ANTHROPIC|OPENAI|SLACK/);
  });
});

describe('POST /api/admin/master/sync', () => {
  it('이미 대기 중인 작업이 있으면 409 already_running', async () => {
    expect((await MUTATING[4]!.call({ cookie })).status).toBe(202);
    const res = await MUTATING[4]!.call({ cookie });
    expect(res.status).toBe(409);
    expect((await errorOf(res)).code).toBe('already_running');
    expect(await db.select().from(jobs)).toHaveLength(1);
  });
});

describe('GET /api/admin/companies/search (AC1, HTTP 계층)', () => {
  beforeEach(loadMaster);
  const search = async (qs: string, extra: RequestOptions = {}) =>
    searchGet(makeRequest('GET', `/api/admin/companies/search?${qs}`, { cookie, ...extra }));

  it('이름 부분 일치 결과에 corpName/stockCode/corpCls/corpCode/isListed/membership 이 있다', async () => {
    const res = await search(`q=${encodeURIComponent('엘앤에프')}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: Array<Record<string, unknown>> };
    // 상장사 정확 일치 > 상장사 접두 일치 > 비상장사 정확 일치
    expect(body.items[0]).toEqual({
      corpCode: '00398701',
      corpName: '엘앤에프',
      stockCode: '066970',
      corpCls: null,
      isListed: true,
      membership: null,
    });
    expect(body.items.map((i) => `${i.corpCode}:${i.corpName}`)).toEqual([
      '00398701:엘앤에프',
      '00000112:엘앤에프플러스',
      '00000111:엘앤에프',
    ]);
    for (const item of body.items)
      expect(Object.keys(item).sort()).toEqual([
        'corpCls',
        'corpCode',
        'corpName',
        'isListed',
        'membership',
        'stockCode',
      ]);
  });

  it('종목코드 정확 일치(숫자) 와 대소문자 무관 영숫자 코드', async () => {
    const byNum = (await (await search('q=066970')).json()) as {
      items: Array<{ corpName: string }>;
    };
    expect(byNum.items[0]!.corpName).toBe('엘앤에프');
    await syncCorpMasterFromZip(
      { db, clock, logger: noopLogger },
      buildCorpCodeZip([
        ...demoMasterRows(),
        { corpCode: '00000500', corpName: '한진칼', stockCode: '0001A0' },
      ]),
    );
    const byAlnum = (await (await search('q=0001a0')).json()) as {
      items: Array<{ corpName: string; stockCode: string }>;
    };
    expect(byAlnum.items[0]).toMatchObject({ corpName: '한진칼', stockCode: '0001A0' });
  });

  it('limit 은 1~20 만 허용(범위 밖 400), 지정하면 그만큼만', async () => {
    const five = (await (await search(`q=${encodeURIComponent('경쟁후보')}&limit=5`)).json()) as {
      items: unknown[];
    };
    expect(five.items).toHaveLength(5);
    const dflt = (await (await search(`q=${encodeURIComponent('경쟁후보')}`)).json()) as {
      items: unknown[];
    };
    expect(dflt.items).toHaveLength(14);
    for (const limit of ['0', '21', '-1', 'abc', '1.5']) {
      const res = await search(`q=a&limit=${limit}`);
      expect(res.status).toBe(400);
      expect((await errorOf(res)).code).toBe('invalid_input');
    }
  });

  it('검색어가 없거나 공백이거나 50자를 넘으면 400', async () => {
    for (const qs of ['', 'q=', 'q=%20%20', `q=${'가'.repeat(51)}`]) {
      const res = await search(qs);
      expect(res.status).toBe(400);
    }
    expect((await search(`q=${'가'.repeat(50)}`)).status).toBe(200);
  });

  it('% 와 _ 는 와일드카드가 아니라 리터럴이다', async () => {
    const pct = (await (await search('q=%25')).json()) as { items: unknown[] };
    expect(pct.items).toEqual([]);
    const under = (await (await search('q=_')).json()) as { items: unknown[] };
    expect(under.items).toEqual([]);
  });

  it('구성원은 membership 으로 표시된다', async () => {
    await putOur(
      makeRequest('PUT', '/api/admin/workspace/our-company', {
        cookie,
        json: { corpCode: '00398701' },
      }),
    );
    await postPeer(
      makeRequest('POST', '/api/admin/workspace/peers', { cookie, json: { corpCode: '01160363' } }),
    );
    const body = (await (await search(`q=${encodeURIComponent('에코프로비엠')}`)).json()) as {
      items: Array<{ corpName: string; membership: string | null }>;
    };
    expect(body.items[0]).toMatchObject({ corpName: '에코프로비엠', membership: 'peer' });
    const our = (await (await search(`q=${encodeURIComponent('엘앤에프')}`)).json()) as {
      items: Array<{ corpCode: string; membership: string | null }>;
    };
    expect(our.items.find((i) => i.corpCode === '00398701')?.membership).toBe('our');
  });
});

describe('워크스페이스 라우트 (AC3 HTTP 계층, AC32)', () => {
  beforeEach(loadMaster);
  const j = (method: string, path: string, json?: unknown, extra: RequestOptions = {}) =>
    makeRequest(method, path, { cookie, json, ...extra });
  const our = (corpCode: unknown) =>
    putOur(j('PUT', '/api/admin/workspace/our-company', { corpCode }));
  const addPeer = (corpCode: unknown) =>
    postPeer(j('POST', '/api/admin/workspace/peers', { corpCode }));
  const removePeer = (corpCode: string) =>
    deletePeer(j('DELETE', `/api/admin/workspace/peers/${corpCode}`), {
      params: Promise.resolve({ corpCode }),
    });

  async function expectViolation(promise: Promise<Response>, status: number, errCode: string) {
    const before = await dbState();
    const res = await promise;
    expect(res.status).toBe(status);
    expect((await errorOf(res)).code).toBe(errCode);
    expect(await dbState()).toEqual(before);
  }

  it('우리 회사 지정 → 200 WorkspaceDTO, 경쟁사 추가 → 201', async () => {
    const r1 = await our('00398701');
    expect(r1.status).toBe(200);
    const ws1 = (await r1.json()) as WorkspaceDTO;
    expect(ws1).toMatchObject({ isConfigured: true, peerLimit: 10, peers: [], history: [] });
    expect(ws1.our).toMatchObject({
      corpCode: '00398701',
      corpName: '엘앤에프',
      role: 'our',
      effectiveTo: null,
      backfillStatus: 'pending',
    });

    const r2 = await addPeer('01160363');
    expect(r2.status).toBe(201);
    const ws2 = (await r2.json()) as WorkspaceDTO;
    expect(ws2.peers.map((p) => p.corpCode)).toEqual(['01160363']);
  });

  it('규칙 위반의 HTTP 상태/코드: 404 corp_not_found, 409 duplicate_peer / is_our_company / already_our_company / is_current_peer', async () => {
    await our('00398701');
    await addPeer('01160363');
    await expectViolation(our('99999999'), 404, 'corp_not_found');
    await expectViolation(addPeer('99999999'), 404, 'corp_not_found');
    await expectViolation(addPeer('01160363'), 409, 'duplicate_peer');
    await expectViolation(addPeer('00398701'), 409, 'is_our_company');
    await expectViolation(our('00398701'), 409, 'already_our_company');
    await expectViolation(our('01160363'), 409, 'is_current_peer');
    await expectViolation(removePeer('00000099'), 404, 'not_a_peer');
    await expectViolation(removePeer('00398701'), 404, 'not_a_peer');
  });

  it('11번째 경쟁사는 409 peer_limit_reached, 저장 구성은 10곳 그대로', async () => {
    await our('00398701');
    for (let i = 1; i <= 10; i++) expect((await addPeer(code(i))).status).toBe(201);
    await expectViolation(addPeer(code(11)), 409, 'peer_limit_reached');
    const ws = (await (await removePeer(code(10))).json()) as WorkspaceDTO;
    expect(ws.peers).toHaveLength(9);
    expect(ws.history.map((h) => h.corpCode)).toEqual([code(10)]);
  });

  it('우리 회사 교체: 이전 구성원은 history 로 이동하고 새 회사가 활성 (AC32)', async () => {
    await our('00398701');
    clock.advance(60_000);
    const res = await our('00129989');
    expect(res.status).toBe(200);
    const ws = (await res.json()) as WorkspaceDTO;
    expect(ws.our?.corpCode).toBe('00129989');
    expect(ws.history).toHaveLength(1);
    expect(ws.history[0]).toMatchObject({
      corpCode: '00398701',
      role: 'our',
      effectiveTo: '2026-03-02T00:01:00.000Z',
    });
  });

  it('입력 검증: corpCode 형식 오류·추가 필드·잘못된 Content-Type → 400 invalid_input', async () => {
    for (const body of [
      { corpCode: '1234' },
      { corpCode: 12345678 },
      { corpCode: '0039870a' },
      {},
      { corpCode: '00398701', extra: true },
    ]) {
      const res = await putOur(j('PUT', '/api/admin/workspace/our-company', body));
      expect(res.status).toBe(400);
      expect((await errorOf(res)).code).toBe('invalid_input');
    }
    const noJson = await putOur(
      makeRequest('PUT', '/api/admin/workspace/our-company', {
        cookie,
        body: 'corpCode=00398701',
        contentType: 'text/plain',
      }),
    );
    expect(noJson.status).toBe(400);
    const extra = await postPeer(
      makeRequest('POST', '/api/admin/workspace/peers', {
        cookie,
        json: { corpCode: '00398701', extra: 1 },
      }),
    );
    expect(extra.status).toBe(400);
    const badPath = await deletePeer(
      makeRequest('DELETE', '/api/admin/workspace/peers/abc', { cookie }),
      { params: Promise.resolve({ corpCode: 'abc' }) },
    );
    expect(badPath.status).toBe(400);
    expect((await dbState()).members).toHaveLength(0);
  });

  it('경쟁사 추가마다 backfill.company 작업이 dedupe 키와 함께 큐에 들어간다', async () => {
    await our('00398701');
    await addPeer('01160363');
    const q = await db.select().from(jobs).orderBy(jobs.id);
    const members = await db.select().from(workspaceMember).orderBy(workspaceMember.id);
    expect(q.map((x) => x.queue)).toEqual(['backfill.company', 'backfill.company']);
    expect(q.map((x) => x.dedupeKey)).toEqual(members.map((m) => `backfill:${m.id}`));
  });

  it('데모 시드: 200 {workspace, resolved, unresolved} → 두 번째는 409 workspace_not_empty', async () => {
    const res = await seedDemo(j('POST', '/api/admin/workspace/seed-demo'));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      workspace: WorkspaceDTO;
      resolved: unknown[];
      unresolved: unknown[];
    };
    expect(body.resolved).toHaveLength(6);
    expect(body.unresolved).toEqual([]);
    expect(body.workspace.our?.corpCode).toBe(DEMO_CORP_CODES.our.code);
    expect(body.workspace.peers.map((p) => p.corpCode).sort()).toEqual(
      DEMO_CORP_CODES.peers.map((p) => p.code).sort(),
    );
    await expectViolation(
      seedDemo(j('POST', '/api/admin/workspace/seed-demo')),
      409,
      'workspace_not_empty',
    );
  });

  it('마스터가 비어 있으면 시드는 412 master_empty', async () => {
    await truncateAll(db);
    uninstallWebDeps();
    web = await installWebDeps({ db, clock });
    cookie = await loginAsAdmin(login);
    const res = await seedDemo(j('POST', '/api/admin/workspace/seed-demo'));
    expect(res.status).toBe(412);
    expect((await errorOf(res)).code).toBe('master_empty');
  });

  it('활성 구성원 수는 라우트 호출 후에도 규칙을 만족한다 (우리 1, 경쟁사 ≤ 10)', async () => {
    await our('00398701');
    await Promise.allSettled(Array.from({ length: 14 }, (_, i) => addPeer(code(i + 1))));
    const active = await db
      .select()
      .from(workspaceMember)
      .where(isNull(workspaceMember.effectiveTo));
    expect(active.filter((m) => m.role === 'our')).toHaveLength(1);
    expect(active.filter((m) => m.role === 'peer')).toHaveLength(10);
  });
});

describe('오류 응답 공통 형식', () => {
  it('서버 내부 오류는 일반 문구만 반환하고 상세는 로그에만 남는다 (스택·DB 정보 비노출)', async () => {
    // DB 접속이 끊긴 상황을 흉내: 존재하지 않는 테이블을 가리키는 잘못된 db 대신, 풀 종료된 db 를 주입
    const broken = createTestDb();
    await broken.close();
    uninstallWebDeps();
    const w = await installWebDeps({ db: broken.db, clock });
    const res = await putOur(
      makeRequest('PUT', '/api/admin/workspace/our-company', {
        cookie,
        json: { corpCode: code(1) },
      }),
    );
    // 세션 조회 단계에서 DB 오류 → 500 (비밀 비노출)
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('internal_error');
    expect(JSON.stringify(body)).not.toMatch(/pool|postgres|ECONN|stack|dart_api/i);
    expect(w.captured.records.some((r) => r.msg === 'http.unhandled_error')).toBe(true);
    expect(w.captured.text()).not.toContain('dart:dart@');
  });

  it('로그인 비밀번호를 담은 요청이 오류가 되어도 응답/로그에 비밀번호가 없다', async () => {
    const res = await login(
      makeRequest('POST', '/api/auth/login', {
        body: `{"username":"a","password":"${ADMIN_PASSWORD}"`,
        headers: asJson,
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.text()).not.toContain(ADMIN_PASSWORD);
    expect(web.captured.text()).not.toContain(ADMIN_PASSWORD);
  });
});

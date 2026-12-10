// AC27 (API 수준) + AC3 (HTTP 계층, WL2~WL8): 모든 변경(mutating) 관리자 라우트
// - 세션이 없으면 401, 세션이 있어도 교차 출처(Origin / Sec-Fetch-Site)면 403 — 어떤 변경도 일어나지 않는다
// - 웹 라우트는 어떤 경우에도 외부 fetch 를 호출하지 않는다 (전역 fetch 스파이 0회)
// - 오류 본문 { error: { code, message(한국어) } }, 서비스 규칙 위반의 HTTP 상태 매핑
import { existsSync } from 'node:fs';
import path from 'node:path';
import { isNull } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as searchGet } from '@/app/api/admin/companies/search/route';
import { POST as marketSync } from '@/app/api/admin/master/market-sync/route';
import { POST as masterSync } from '@/app/api/admin/master/sync/route';
import { POST as runNow } from '@/app/api/admin/poll/run-now/route';
import { POST as clearHalt } from '@/app/api/admin/system/clear-halt/route';
import { POST as reportReindex } from '@/app/api/admin/reports/[reportId]/reindex/route';
import {
  DELETE as deleteCompany,
  PATCH as patchCompany,
} from '@/app/api/admin/workspace/companies/[corpCode]/route';
import { POST as postCompany } from '@/app/api/admin/workspace/companies/route';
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
        corpName: `후보회사${i + 1}`,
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
    name: 'POST /api/admin/workspace/companies',
    call: (o) =>
      postCompany(
        makeRequest('POST', '/api/admin/workspace/companies', {
          json: { corpCode: code(1) },
          ...o,
        }),
      ),
  },
  {
    name: 'DELETE /api/admin/workspace/companies/{corpCode}',
    call: (o) =>
      deleteCompany(makeRequest('DELETE', `/api/admin/workspace/companies/${code(2)}`, o), {
        params: Promise.resolve({ corpCode: code(2) }),
      }),
  },
  {
    name: 'PATCH /api/admin/workspace/companies/{corpCode}',
    call: (o) =>
      patchCompany(
        makeRequest('PATCH', `/api/admin/workspace/companies/${code(2)}`, {
          json: { largeHoldingAlert: true },
          ...o,
        }),
        { params: Promise.resolve({ corpCode: code(2) }) },
      ),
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
  // M6: 즉시 폴링 / 인증키 설정 오류 중단 해제 (기존 인덱스 참조를 유지하려고 맨 뒤에 추가)
  {
    name: 'POST /api/admin/poll/run-now',
    call: (o) => runNow(makeRequest('POST', '/api/admin/poll/run-now', o)),
  },
  {
    name: 'POST /api/admin/system/clear-halt',
    call: (o) => clearHalt(makeRequest('POST', '/api/admin/system/clear-halt', o)),
  },
  // P2-M2: 사업보고서 재색인 (맨 뒤에 추가해 기존 인덱스 참조를 유지한다)
  {
    name: 'POST /api/admin/reports/{reportId}/reindex',
    call: (o) =>
      reportReindex(makeRequest('POST', '/api/admin/reports/1/reindex', o), {
        params: Promise.resolve({ reportId: '1' }),
      }),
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
    expect(res.status).toBe(201);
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
    expect(res.status).toBe(201);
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
    // 성공 경로: 마스터 동기화 등록(등록만), 데모 시드, 관심 회사 추가/토글/제외, 검색
    expect((await masterSync(makeRequest('POST', '/api/admin/master/sync', ok))).status).toBe(202);
    expect((await seedDemo(makeRequest('POST', '/api/admin/workspace/seed-demo', ok))).status).toBe(
      200,
    );
    expect(
      (
        await postCompany(
          makeRequest('POST', '/api/admin/workspace/companies', {
            ...ok,
            json: { corpCode: code(2) },
          }),
        )
      ).status,
    ).toBe(201);
    expect(
      (
        await patchCompany(
          makeRequest('PATCH', `/api/admin/workspace/companies/${code(2)}`, {
            ...ok,
            json: { largeHoldingAlert: true },
          }),
          { params: Promise.resolve({ corpCode: code(2) }) },
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await deleteCompany(
          makeRequest('DELETE', `/api/admin/workspace/companies/${code(2)}`, ok),
          { params: Promise.resolve({ corpCode: code(2) }) },
        )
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

  it('이름 부분 일치 결과에 corpName/stockCode/corpCls/corpCode/isListed/isWatched 가 있고 membership 은 없다 (WL13)', async () => {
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
      isWatched: false,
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
        'isWatched',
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
    const five = (await (await search(`q=${encodeURIComponent('후보회사')}&limit=5`)).json()) as {
      items: unknown[];
    };
    expect(five.items).toHaveLength(5);
    const dflt = (await (await search(`q=${encodeURIComponent('후보회사')}`)).json()) as {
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

  it('WL13: 관심 회사는 isWatched=true, 제외하면 다시 false, 이전 관심 회사 이력은 영향 없음', async () => {
    const add = (corpCode: string) =>
      postCompany(
        makeRequest('POST', '/api/admin/workspace/companies', { cookie, json: { corpCode } }),
      );
    await add('00398701');
    await add('01160363');
    const body = (await (await search(`q=${encodeURIComponent('에코프로비엠')}`)).json()) as {
      items: Array<{ corpName: string; isWatched: boolean }>;
    };
    expect(body.items[0]).toMatchObject({ corpName: '에코프로비엠', isWatched: true });
    expect(body.items[0]).not.toHaveProperty('membership');
    const lnf = (await (await search(`q=${encodeURIComponent('엘앤에프')}`)).json()) as {
      items: Array<{ corpCode: string; isWatched: boolean }>;
    };
    expect(lnf.items.find((i) => i.corpCode === '00398701')?.isWatched).toBe(true);
    // 같은 이름의 비상장사 행은 관심 회사가 아니다
    expect(lnf.items.find((i) => i.corpCode === '00000111')?.isWatched).toBe(false);

    await deleteCompany(
      makeRequest('DELETE', '/api/admin/workspace/companies/01160363', { cookie }),
      { params: Promise.resolve({ corpCode: '01160363' }) },
    );
    const after = (await (await search(`q=${encodeURIComponent('에코프로비엠')}`)).json()) as {
      items: Array<{ corpName: string; isWatched: boolean }>;
    };
    expect(after.items[0]!.isWatched).toBe(false);
  });
});

describe('관심 회사 라우트 (AC3 HTTP 계층, WL2~WL6)', () => {
  beforeEach(loadMaster);
  const j = (method: string, path: string, json?: unknown, extra: RequestOptions = {}) =>
    makeRequest(method, path, { cookie, json, ...extra });
  const add = (corpCode: unknown) =>
    postCompany(j('POST', '/api/admin/workspace/companies', { corpCode }));
  const remove = (corpCode: string) =>
    deleteCompany(j('DELETE', `/api/admin/workspace/companies/${corpCode}`), {
      params: Promise.resolve({ corpCode }),
    });
  const toggle = (corpCode: string, body: unknown) =>
    patchCompany(j('PATCH', `/api/admin/workspace/companies/${corpCode}`, body), {
      params: Promise.resolve({ corpCode }),
    });

  async function expectViolation(promise: Promise<Response>, status: number, errCode: string) {
    const before = await dbState();
    const res = await promise;
    expect(res.status).toBe(status);
    expect((await errorOf(res)).code).toBe(errCode);
    expect(await dbState()).toEqual(before);
  }

  it('WL2: 추가 → 201 WorkspaceDTO (largeHoldingAlert=false, role 없음) + backfill 작업 1건', async () => {
    const res = await add('00398701');
    expect(res.status).toBe(201);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const ws = (await res.json()) as WorkspaceDTO;
    expect(Object.keys(ws).sort()).toEqual([
      'companies',
      'companyLimit',
      'history',
      'isConfigured',
    ]);
    expect(ws).toMatchObject({ isConfigured: true, companyLimit: 11, history: [] });
    expect(ws.companies).toHaveLength(1);
    expect(ws.companies[0]).toMatchObject({
      corpCode: '00398701',
      corpName: '엘앤에프',
      largeHoldingAlert: false,
      effectiveTo: null,
      backfillStatus: 'pending',
    });
    expect(ws.companies[0]).not.toHaveProperty('role');
    const q = await db.select().from(jobs).orderBy(jobs.id);
    expect(q).toHaveLength(1);
    expect(q[0]).toMatchObject({
      queue: 'backfill.company',
      dedupeKey: `backfill:${ws.companies[0]!.memberId}`,
      payload: { corpCode: '00398701', memberId: ws.companies[0]!.memberId },
    });
  });

  it('WL4: 404 corp_not_found, 409 already_watched, 400 invalid_input — 저장 구성은 그대로', async () => {
    await add('00398701');
    await expectViolation(add('99999999'), 404, 'corp_not_found');
    await expectViolation(add('00398701'), 409, 'already_watched');
    await expectViolation(add('1234'), 400, 'invalid_input');
    await expectViolation(add(12345678), 400, 'invalid_input');
    await expectViolation(add('0039870a'), 400, 'invalid_input');
  });

  it('WL4: POST /companies 는 엄격한 본문만 받는다 — 빈 객체·추가 키·대량보유 키·text/plain 은 400 invalid_input, 구성원/작업 없음', async () => {
    for (const body of [
      {},
      { corpCode: '00398701', extra: 1 },
      { corpCode: '00398701', largeHoldingAlert: true },
    ]) {
      await expectViolation(
        postCompany(j('POST', '/api/admin/workspace/companies', body)),
        400,
        'invalid_input',
      );
    }
    await expectViolation(
      postCompany(
        makeRequest('POST', '/api/admin/workspace/companies', {
          cookie,
          body: 'corpCode=00398701',
          contentType: 'text/plain',
        }),
      ),
      400,
      'invalid_input',
    );
    const state = await dbState();
    expect(state.members).toHaveLength(0);
    expect(state.queue).toHaveLength(0);
  });

  it('WL3: 12번째는 409 watchlist_limit_reached 이고 저장 구성은 11곳 그대로, 한 곳 제외하면 다시 추가 가능', async () => {
    for (let i = 1; i <= 11; i++) expect((await add(code(i))).status).toBe(201);
    await expectViolation(add(code(12)), 409, 'watchlist_limit_reached');
    const ws = (await (await remove(code(10))).json()) as WorkspaceDTO;
    expect(ws.companies).toHaveLength(10);
    expect(ws.history.map((h) => h.corpCode)).toEqual([code(10)]);
    expect((await add(code(12))).status).toBe(201);
  });

  it('WL5: 제외 → 200 WorkspaceDTO, 이력 보존; 활성이 아니면 404 not_watched', async () => {
    await add('00398701');
    await add('01160363');
    clock.advance(60_000);
    const res = await remove('00398701');
    expect(res.status).toBe(200);
    const ws = (await res.json()) as WorkspaceDTO;
    expect(ws.companies.map((c) => c.corpCode)).toEqual(['01160363']);
    expect(ws.history).toHaveLength(1);
    expect(ws.history[0]).toMatchObject({
      corpCode: '00398701',
      effectiveTo: '2026-03-02T00:01:00.000Z',
    });
    await expectViolation(remove('00398701'), 404, 'not_watched');
    await expectViolation(remove('00000099'), 404, 'not_watched');
    // 형식 오류 경로 파라미터
    const badPath = await deleteCompany(
      makeRequest('DELETE', '/api/admin/workspace/companies/abc', { cookie }),
      { params: Promise.resolve({ corpCode: 'abc' }) },
    );
    expect(badPath.status).toBe(400);
    expect((await errorOf(badPath)).code).toBe('invalid_input');
  });

  it('WL6: PATCH → 200 + 플래그 반영, 반복은 멱등(상태 불변), 재추가는 기본값(꺼짐)', async () => {
    await add('00398701');
    const on = await toggle('00398701', { largeHoldingAlert: true });
    expect(on.status).toBe(200);
    expect(((await on.json()) as WorkspaceDTO).companies[0]!.largeHoldingAlert).toBe(true);
    const before = await dbState();
    const again = await toggle('00398701', { largeHoldingAlert: true });
    expect(again.status).toBe(200);
    expect(((await again.json()) as WorkspaceDTO).companies[0]!.largeHoldingAlert).toBe(true);
    expect(await dbState()).toEqual(before);

    const off = await toggle('00398701', { largeHoldingAlert: false });
    expect(((await off.json()) as WorkspaceDTO).companies[0]!.largeHoldingAlert).toBe(false);

    await toggle('00398701', { largeHoldingAlert: true });
    clock.advance(1000);
    await remove('00398701');
    clock.advance(1000);
    const readded = (await (await add('00398701')).json()) as WorkspaceDTO;
    expect(readded.companies[0]!.largeHoldingAlert).toBe(false);
    expect(readded.history[0]!.largeHoldingAlert).toBe(true);
  });

  it('WL6: PATCH 입력 검증 — 비불리언·누락·추가 키·잘못된 JSON → 400 invalid_input, 구성 불변', async () => {
    await add('00398701');
    for (const body of [
      { largeHoldingAlert: 'true' },
      { largeHoldingAlert: 1 },
      { largeHoldingAlert: null },
      {},
      { largeHoldingAlert: true, role: 'our' },
      { largeHoldingAlert: true, corpCode: '00398701' },
      [],
    ]) {
      await expectViolation(toggle('00398701', body), 400, 'invalid_input');
    }
    const textPlain = patchCompany(
      makeRequest('PATCH', '/api/admin/workspace/companies/00398701', {
        cookie,
        body: 'largeHoldingAlert=true',
        contentType: 'text/plain',
      }),
      { params: Promise.resolve({ corpCode: '00398701' }) },
    );
    await expectViolation(textPlain, 400, 'invalid_input');
    await expectViolation(toggle('abc', { largeHoldingAlert: true }), 400, 'invalid_input');
    expect((await dbState()).members[0]!.largeHoldingAlert).toBe(false);
  });

  it('WL6: PATCH 대상이 활성 관심 회사가 아니면 404 not_watched (미등록·제외됨)', async () => {
    await expectViolation(toggle('00398701', { largeHoldingAlert: true }), 404, 'not_watched');
    await add('00398701');
    await remove('00398701');
    await expectViolation(toggle('00398701', { largeHoldingAlert: true }), 404, 'not_watched');
  });

  it('PATCH 는 backfill 작업을 만들지 않는다', async () => {
    await add('00398701');
    const jobsBefore = (await dbState()).queue.length;
    await toggle('00398701', { largeHoldingAlert: true });
    expect((await dbState()).queue).toHaveLength(jobsBefore);
  });

  it('WL7: 세 새 라우트는 PATCH/DELETE/POST 모두 CSRF 헤더 없이 403 (PATCH 포함)', async () => {
    await add('00398701');
    const before = await dbState();
    const noHeader = { cookie, csrfHeader: false } as const;
    const resPatch = await patchCompany(
      makeRequest('PATCH', '/api/admin/workspace/companies/00398701', {
        ...noHeader,
        json: { largeHoldingAlert: true },
      }),
      { params: Promise.resolve({ corpCode: '00398701' }) },
    );
    expect(resPatch.status).toBe(403);
    const resDelete = await deleteCompany(
      makeRequest('DELETE', '/api/admin/workspace/companies/00398701', noHeader),
      { params: Promise.resolve({ corpCode: '00398701' }) },
    );
    expect(resDelete.status).toBe(403);
    const resPost = await postCompany(
      makeRequest('POST', '/api/admin/workspace/companies', {
        ...noHeader,
        json: { corpCode: '01160363' },
      }),
    );
    expect(resPost.status).toBe(403);
    expect(await dbState()).toEqual(before);
  });

  it('데모 시드: 200 {workspace, resolved:[{name,corpCode}], unresolved} (역할 없음, 모두 꺼짐) → 두 번째는 409 workspace_not_empty (WL15)', async () => {
    const res = await seedDemo(j('POST', '/api/admin/workspace/seed-demo'));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      workspace: WorkspaceDTO;
      resolved: Array<Record<string, unknown>>;
      unresolved: unknown[];
    };
    expect(body.resolved).toHaveLength(6);
    for (const r of body.resolved) expect(Object.keys(r).sort()).toEqual(['corpCode', 'name']);
    expect(body.unresolved).toEqual([]);
    expect(body.workspace.companies.map((p) => p.corpCode).sort()).toEqual(
      DEMO_CORP_CODES.map((p) => p.code).sort(),
    );
    expect(body.workspace.companies.every((c) => c.largeHoldingAlert === false)).toBe(true);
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

  it('활성 관심 회사 수는 동시 추가 후에도 11곳을 넘지 않는다', async () => {
    const results = await Promise.all(Array.from({ length: 14 }, (_, i) => add(code(i + 1))));
    expect(results.filter((r) => r.status === 201)).toHaveLength(11);
    const failed = results.filter((r) => r.status !== 201);
    for (const r of failed) {
      expect(r.status).toBe(409);
      expect((await errorOf(r)).code).toBe('watchlist_limit_reached');
    }
    const active = await db
      .select()
      .from(workspaceMember)
      .where(isNull(workspaceMember.effectiveTo));
    expect(active).toHaveLength(11);
  });
});

describe('WL8: 예전 our-company / peers 라우트는 더 이상 없다', () => {
  const root = path.resolve(import.meta.dirname, '../../../src/app/api/admin/workspace');

  it.each([
    'our-company/route.ts',
    'peers/route.ts',
    'peers/[corpCode]/route.ts',
    'our-company',
    'peers',
  ])('%s 라우트 파일/폴더가 존재하지 않는다 (Next 가 404 로 응답)', (rel) => {
    expect(existsSync(path.join(root, rel))).toBe(false);
  });

  it.each([
    '@/app/api/admin/workspace/our-company/route',
    '@/app/api/admin/workspace/peers/route',
    '@/app/api/admin/workspace/peers/[corpCode]/route',
  ])('%s 모듈은 import 할 수 없다', async (mod) => {
    await expect(import(/* @vite-ignore */ mod)).rejects.toThrow();
  });

  it('새 라우트 모듈은 요청 메서드만 내보낸다 (POST / DELETE+PATCH, PUT 없음)', async () => {
    const collection = (await import('@/app/api/admin/workspace/companies/route')) as Record<
      string,
      unknown
    >;
    const item = (await import('@/app/api/admin/workspace/companies/[corpCode]/route')) as Record<
      string,
      unknown
    >;
    expect(typeof collection.POST).toBe('function');
    expect(collection.PUT).toBeUndefined();
    expect(collection.DELETE).toBeUndefined();
    expect(typeof item.DELETE).toBe('function');
    expect(typeof item.PATCH).toBe('function');
    expect(item.PUT).toBeUndefined();
    expect(item.POST).toBeUndefined();
  });
});

describe('오류 응답 공통 형식', () => {
  it('서버 내부 오류는 일반 문구만 반환하고 상세는 로그에만 남는다 (스택·DB 정보 비노출)', async () => {
    // DB 접속이 끊긴 상황을 흉내: 존재하지 않는 테이블을 가리키는 잘못된 db 대신, 풀 종료된 db 를 주입
    const broken = createTestDb();
    await broken.close();
    uninstallWebDeps();
    const w = await installWebDeps({ db: broken.db, clock });
    const res = await postCompany(
      makeRequest('POST', '/api/admin/workspace/companies', {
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

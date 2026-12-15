// P3-13 (ADR-088): 공개 회사 검색 GET /api/compare/companies/search
// 방문자 200(재무 데이터가 있는 회사만), 400 입력 검증, 교차 사이트 403, 관리자 검색은 필터 없이 그대로,
// 순위·isWatched·종목코드·특수문자, 쓰기·세션 쿠키 없음
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GET as adminSearch } from '@/app/api/admin/companies/search/route';
import { GET as publicSearch } from '@/app/api/compare/companies/search/route';
import { POST as login } from '@/app/api/auth/login/route';
import { searchCompanies } from '@/core/master/search';
import type { CompanySearchResponse } from '@/server/contracts';
import { createFakeClock } from '../../support/clock';
import { seedCompany, seedFin, seedWatch, tableCounts } from '../../support/compare-seed';
import { createTestDb, truncateAll } from '../../support/db';
import { installWebDeps, loginAsAdmin, makeRequest, uninstallWebDeps } from '../../support/web';

const { db, close } = createTestDb();
const clock = createFakeClock('2026-12-15T03:00:00.000Z');

beforeEach(async () => {
  await truncateAll(db);
  await installWebDeps({ db, clock });
});
afterEach(() => uninstallWebDeps());
afterAll(async () => close());

const URL_PATH = '/api/compare/companies/search';
const get = (qs: string, opts: Parameters<typeof makeRequest>[2] = {}) =>
  publicSearch(makeRequest('GET', `${URL_PATH}?${qs}`, opts));

async function items(res: Response) {
  expect(res.status).toBe(200);
  return ((await res.json()) as CompanySearchResponse).items;
}

/** 삼성 3사: 둘은 재무 데이터 있음(하나는 11011 이 아님), 하나는 없음 */
async function seedSamsung() {
  const a = await seedCompany(db, 1, { corpName: '삼성전자', stockCode: '005930' });
  const b = await seedCompany(db, 2, { corpName: '삼성전기', stockCode: '009150' });
  const c = await seedCompany(db, 3, { corpName: '삼성데이터없음', stockCode: '000001' });
  const d = await seedCompany(db, 4, { corpName: '삼성반기만', stockCode: '000002' });
  await seedFin(db, { corp: a, year: 2025, values: { revenue: 1n } });
  await seedFin(db, { corp: b, year: 2024, fs: 'OFS', values: { revenue: 1n } });
  await seedFin(db, { corp: d, year: 2025, reprt: '11012', values: { revenue: 1n } });
  return { a, b, c, d };
}

describe('방문자 검색 (세션 없음)', () => {
  it('재무 데이터(11011)가 있는 회사만 200 으로 돌려준다', async () => {
    const { a, b } = await seedSamsung();
    const res = await get(`q=${encodeURIComponent('삼성')}`);
    const list = await items(res);
    expect(list.map((x) => x.corpCode).sort()).toEqual([a, b].sort());
    // 데이터 없는 회사, 반기 보고서만 있는 회사는 나오지 않는다
    expect(list.map((x) => x.corpName)).not.toContain('삼성데이터없음');
    expect(list.map((x) => x.corpName)).not.toContain('삼성반기만');
  });

  it('응답 항목 형태: corpCode, corpName, stockCode, corpCls, isListed, isWatched', async () => {
    const { a } = await seedSamsung();
    const list = await items(await get(`q=${encodeURIComponent('삼성전자')}`));
    expect(list).toEqual([
      {
        corpCode: a,
        corpName: '삼성전자',
        stockCode: '005930',
        corpCls: 'Y',
        isListed: true,
        isWatched: false,
      },
    ]);
  });

  it('응답은 JSON 이고 세션 쿠키를 설정하지 않는다 (쓰기·세션 없음)', async () => {
    await seedSamsung();
    const res = await get(`q=${encodeURIComponent('삼성')}`);
    expect(res.headers.get('content-type')).toMatch(/application\/json/);
    expect(res.headers.getSetCookie?.() ?? []).toEqual([]);
    await res.json();
  });

  it('일치 항목이 없으면 200 과 빈 배열', async () => {
    await seedSamsung();
    expect(await items(await get(`q=${encodeURIComponent('없는회사이름')}`))).toEqual([]);
  });

  it('종목코드 6자리 정확 일치도 찾되 재무 데이터 필터는 유지한다', async () => {
    const { a } = await seedSamsung();
    expect((await items(await get('q=005930'))).map((x) => x.corpCode)).toEqual([a]);
    // 데이터 없는 회사의 종목코드는 나오지 않는다
    expect(await items(await get('q=000001'))).toEqual([]);
    // 영숫자 종목코드 대소문자 무관
    const e = await seedCompany(db, 5, { corpName: '한진칼', stockCode: '0001A0' });
    await seedFin(db, { corp: e, year: 2025, values: { revenue: 1n } });
    expect((await items(await get('q=0001a0'))).map((x) => x.corpCode)).toEqual([e]);
  });

  it('순위는 관리자 검색과 같다: 종목코드 일치 > 상장 > 이름 일치 > 접두 > 포함', async () => {
    const contains = await seedCompany(db, 1, { corpName: '대한전자회사', stockCode: null });
    const prefix = await seedCompany(db, 2, { corpName: '전자부품', stockCode: null });
    const exact = await seedCompany(db, 3, { corpName: '전자', stockCode: null });
    const listed = await seedCompany(db, 4, { corpName: '하나전자랩', stockCode: '111111' });
    for (const c of [contains, prefix, exact, listed]) {
      await seedFin(db, { corp: c, year: 2025, values: { revenue: 1n } });
    }
    const list = await items(await get(`q=${encodeURIComponent('전자')}`));
    expect(list.map((x) => x.corpName)).toEqual(['하나전자랩', '전자', '전자부품', '대한전자회사']);
  });

  it('isWatched: 현재 관심 회사는 true, 이전 관심은 false (공개 정보)', async () => {
    const { a, b } = await seedSamsung();
    await seedWatch(db, a);
    await seedWatch(db, b, { ended: true });
    const list = await items(await get(`q=${encodeURIComponent('삼성')}`));
    expect(list.find((x) => x.corpCode === a)!.isWatched).toBe(true);
    expect(list.find((x) => x.corpCode === b)!.isWatched).toBe(false);
  });

  it('limit 를 지킨다 (기본 20, 1..20)', async () => {
    for (let i = 1; i <= 25; i++) {
      const c = await seedCompany(db, i, {
        corpName: `테스트회사${String(i).padStart(2, '0')}`,
        stockCode: null,
      });
      await seedFin(db, { corp: c, year: 2025, values: { revenue: 1n } });
    }
    expect(await items(await get(`q=${encodeURIComponent('테스트회사')}`))).toHaveLength(20);
    expect(await items(await get(`q=${encodeURIComponent('테스트회사')}&limit=3`))).toHaveLength(3);
    expect(await items(await get(`q=${encodeURIComponent('테스트회사')}&limit=1`))).toHaveLength(1);
    expect(await items(await get(`q=${encodeURIComponent('테스트회사')}&limit=20`))).toHaveLength(
      20,
    );
  });

  it('LIKE 특수문자(%, _)는 문자 그대로 검색한다 (와일드카드 아님)', async () => {
    const x = await seedCompany(db, 1, { corpName: '에이비씨', stockCode: null });
    const y = await seedCompany(db, 2, { corpName: '100%성장', stockCode: null });
    for (const c of [x, y]) await seedFin(db, { corp: c, year: 2025, values: { revenue: 1n } });
    expect(await items(await get(`q=${encodeURIComponent('%')}`))).toMatchObject([{ corpCode: y }]);
    expect(await items(await get(`q=${encodeURIComponent('_')}`))).toEqual([]);
  });

  it('SQL 주입 문자열이 와도 안전하고 테이블이 유지된다', async () => {
    await seedSamsung();
    const res = await get(`q=${encodeURIComponent("'; DROP TABLE corp; --")}`);
    expect(res.status).toBe(200);
    expect(await items(await get(`q=${encodeURIComponent('삼성전자')}`))).toHaveLength(1);
  });

  it('요청은 DB 에 어떤 행도 쓰지 않는다 (모든 테이블의 행 수 불변)', async () => {
    await seedSamsung();
    const before = await tableCounts(db);
    for (const qs of [
      `q=${encodeURIComponent('삼성')}`,
      'q=005930',
      'q=없음',
      'q=',
      'q=a&limit=99',
    ]) {
      await (await get(qs)).text();
    }
    await (await get('q=삼성', { secFetchSite: 'cross-site' })).text();
    expect(await tableCounts(db)).toEqual(before);
  });
});

describe('입력 검증: 400 invalid_input', () => {
  const bad: Array<[string, string]> = [
    ['q 누락', ''],
    ['q 빈 값', 'q='],
    ['q 공백뿐', `q=${encodeURIComponent('   ')}`],
    ['q 51자', `q=${'가'.repeat(51)}`],
    ['limit 0', `q=${encodeURIComponent('삼성')}&limit=0`],
    ['limit 21', `q=${encodeURIComponent('삼성')}&limit=21`],
    ['limit 음수', `q=${encodeURIComponent('삼성')}&limit=-1`],
    ['limit 소수', `q=${encodeURIComponent('삼성')}&limit=2.5`],
    ['limit 문자', `q=${encodeURIComponent('삼성')}&limit=abc`],
  ];
  it.each(bad)('%s → 400', async (_n, qs) => {
    await seedSamsung();
    const res = await get(qs);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(Object.keys(body)).toEqual(['error']);
    expect(body.error.code).toBe('invalid_input');
    expect(body.error.message).toMatch(/검색어는 1~50자, 결과 수는 1~20 사이여야 합니다/);
  });

  it('q 50자는 허용된다 (경계)', async () => {
    const res = await get(`q=${'가'.repeat(50)}`);
    expect(res.status).toBe(200);
  });
});

describe('교차 사이트 요청은 403 (동일 출처 검사)', () => {
  const CROSS: Array<[string, Parameters<typeof makeRequest>[2]]> = [
    ['Sec-Fetch-Site: cross-site', { secFetchSite: 'cross-site' }],
    ['Sec-Fetch-Site: same-site', { secFetchSite: 'same-site' }],
    ['다른 사이트 Origin', { origin: 'https://evil.example' }],
    ['다른 포트 Origin', { origin: 'http://localhost:3001' }],
    ['Origin: null', { origin: 'null' }],
    [
      'same-origin 이라도 Origin 이 다름',
      { secFetchSite: 'same-origin', origin: 'https://evil.example' },
    ],
  ];
  it.each(CROSS)('%s → 403 forbidden', async (_n, opts) => {
    await seedSamsung();
    const res = await get(`q=${encodeURIComponent('삼성')}`, opts);
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('forbidden');
  });

  it('같은 출처(fetch)와 주소창 직접 입력(Sec-Fetch-Site: none)은 허용', async () => {
    await seedSamsung();
    for (const opts of [
      { secFetchSite: 'same-origin' },
      { secFetchSite: 'none' },
      { origin: 'http://localhost:3000' },
      {},
    ]) {
      const res = await get(`q=${encodeURIComponent('삼성')}`, opts);
      expect(res.status, JSON.stringify(opts)).toBe(200);
      await res.json();
    }
  });

  it('403 이어도 검증보다 먼저 거절한다 (잘못된 입력 + 교차 사이트 → 403)', async () => {
    const res = await get('q=', { secFetchSite: 'cross-site' });
    expect(res.status).toBe(403);
  });
});

describe('관리자 검색은 그대로이다 (필터 없음, ADR-088)', () => {
  it('관리자 검색은 재무 데이터가 없는 회사도 돌려주고 인증이 필요하다', async () => {
    const { a, b, c, d } = await seedSamsung();
    const cookie = await loginAsAdmin(login);
    const res = await adminSearch(
      makeRequest('GET', `/api/admin/companies/search?q=${encodeURIComponent('삼성')}`, {
        cookie,
      }),
    );
    expect(res.status).toBe(200);
    const list = ((await res.json()) as CompanySearchResponse).items;
    expect(list.map((x) => x.corpCode).sort()).toEqual([a, b, c, d].sort());
    // 세션 없는 관리자 검색은 401 (공개 라우트와 분리)
    const anon = await adminSearch(
      makeRequest('GET', `/api/admin/companies/search?q=${encodeURIComponent('삼성')}`),
    );
    expect(anon.status).toBe(401);
  });

  it('searchCompanies 기본 호출은 필터 없음, requireFinancials 는 데이터 있는 회사만', async () => {
    const { a, b, c, d } = await seedSamsung();
    const all = await searchCompanies(db, '삼성');
    expect(all.map((x) => x.corpCode).sort()).toEqual([a, b, c, d].sort());
    const explicitFalse = await searchCompanies(db, '삼성', 20, { requireFinancials: false });
    expect(explicitFalse).toHaveLength(4);
    const only = await searchCompanies(db, '삼성', 20, { requireFinancials: true });
    expect(only.map((x) => x.corpCode).sort()).toEqual([a, b].sort());
  });

  it('공개 검색은 세션 쿠키가 있어도 같은 필터를 적용한다 (관리자도 동일)', async () => {
    const { a, b } = await seedSamsung();
    const cookie = await loginAsAdmin(login);
    const list = await items(await get(`q=${encodeURIComponent('삼성')}`, { cookie }));
    expect(list.map((x) => x.corpCode).sort()).toEqual([a, b].sort());
  });
});

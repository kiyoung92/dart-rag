// M6 키 유출 점검 (T3): 웹 서버와 빌드는 워커 전용 키(OpenDART·Anthropic·OpenAI·Slack)를 읽지 않는다.
// playwright.config 가 합성 sentinel 값을 빌드·서버 환경에 넣으므로, 그 값이 (1) 빌드 산출물(.next/static, .next/server),
// (2) 모든 화면·API 응답의 본문·헤더, (3) 관리자 RSC 페이로드 어디에도 나타나지 않아야 한다.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { createTestDb } from '../support/db';
import { resetAlertData } from './support/alerts-data';
import { becomeVisitor, loginAsAdminApi } from './support/audit';
import { E2E_SENTINEL_FRAGMENTS, E2E_SENTINELS } from './support/env';
import { C } from './support/compare-data';
import { F } from './support/full-statement-data';
import { O } from './support/ownership-data';
import { pagesOfSuite, seedMatrix, type MatrixData } from './support/matrix';
import { FIN_ADMIN_ONLY_STRINGS, resetStatusData } from './support/status-data';

const { db, close } = createTestDb({ max: 2 });
let data: MatrixData;
test.beforeAll(async () => {
  data = await seedMatrix(db, { halt: true });
});
test.afterAll(async () => {
  await resetStatusData(db);
  await resetAlertData(db);
  await close();
});

const NEEDLES = Object.values(E2E_SENTINELS);
/** 값 전체가 아니라 식별 가능한 조각도 찾는다 (잘려 들어간 경우 대비) */
const FRAGMENTS = E2E_SENTINEL_FRAGMENTS;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

function findLeaks(text: string): string[] {
  return [...NEEDLES, ...FRAGMENTS].filter((n) => text.includes(n));
}

test('빌드 산출물(.next/static, .next/server)에 sentinel 키가 없다', () => {
  const roots = ['static', 'server'].map((d) => join(process.cwd(), '.next', d));
  let scanned = 0;
  const leaks: string[] = [];
  for (const root of roots) {
    for (const file of walk(root)) {
      // 이미지·폰트 등 바이너리는 건너뛰지 않고 latin1 로 읽어 바이트 그대로 찾는다 (키는 ASCII)
      const text = readFileSync(file, 'latin1');
      scanned += 1;
      for (const l of findLeaks(text)) leaks.push(`${file.replace(process.cwd(), '.')}: ${l}`);
    }
  }
  expect(scanned, '검사한 파일 수 (빌드 산출물이 있어야 한다)').toBeGreaterThan(10);
  expect(leaks).toEqual([]);
});

test('서버가 sentinel 환경값을 실제로 받았다는 전제: 빌드 환경에 키 이름이 정의돼 있다', () => {
  // 키 값을 출력하지 않고 존재만 확인한다 (스캔이 "키가 없어서 통과"하는 것을 막는다)
  expect(NEEDLES).toHaveLength(4);
  for (const n of NEEDLES) expect(n.length).toBeGreaterThan(20);
});

for (const audience of ['visitor', 'admin'] as const) {
  test(`화면·API 응답 본문과 헤더에 sentinel 키가 없다 (${audience})`, async ({ page }) => {
    await becomeVisitor(page);
    if (audience === 'admin') await loginAsAdminApi(page);
    const leaks: string[] = [];
    let seen = 0;
    page.on('response', async (res) => {
      const headers = JSON.stringify(res.headers());
      const url = res.url();
      if (!url.startsWith('http://127.0.0.1')) return;
      seen += 1;
      for (const l of findLeaks(headers)) leaks.push(`헤더 ${url}: ${l}`);
      const type = res.headers()['content-type'] ?? '';
      if (/text|json|javascript|x-component/.test(type)) {
        const body = await res.text().catch(() => '');
        for (const l of findLeaks(body)) leaks.push(`본문 ${url}: ${l}`);
      }
    });
    const paths = [
      '/',
      '/feed',
      `/filings/${data.rceptNo}`,
      `/filings/${data.rceptNo}/source?cite=${data.citationId}`,
      '/settings',
      '/status',
      '/login',
      '/compare',
      // P3-M4: 추세 차트 화면 (금액·비율·통화 혼합 안내)
      `/compare?a=${C.LNF.code}&b=${C.POSCO.code}`,
      `/compare?a=${C.LNF.code}&b=${C.POSCO.code}&metric=debt_ratio`,
      `/compare?a=${C.ECO_BM.code}&b=${C.USD.code}`,
      `/compare/statements?a=${F.A.code}&b=${F.B.code}`,
      // P4-M2: 지분 화면 (목록, 전 구획 상세, 자료 없음 상세, 잘못된 코드)
      ...pagesOfSuite(data.pages, 'ownership').map((p) => p.path),
    ];
    for (const p of paths) {
      await page.goto(p);
      await page.waitForLoadState('networkidle');
    }
    // 정적 자원(JS 청크)도 응답 이벤트로 함께 스캔된다. API 직접 호출도 포함
    for (const api of [
      '/api/auth/session',
      '/api/admin/alerts/unread-count',
      '/api/admin/llm/settings',
      // P3-M4: CSV 내보내기 (본문·헤더)
      `/api/compare/export?a=${C.LNF.code}&b=${C.POSCO.code}`,
      `/api/compare/export?a=${C.ECO_BM.code}&b=${C.USD.code}&basis=cfs`,
      // P4-M3: 지분 CSV 내보내기 (본문·헤더)
      `/api/ownership/export?corpCode=${O.FULL.code}`,
      `/api/ownership/export?corpCode=${O.CHART.code}`,
    ]) {
      const r = await page.context().request.get(api);
      for (const l of findLeaks(JSON.stringify(r.headers()) + (await r.text())))
        leaks.push(`${api}: ${l}`);
    }
    expect(seen, '관찰한 응답 수').toBeGreaterThan(paths.length);
    expect(leaks).toEqual([]);
  });
}

test('상태 화면 HTML 의 RSC 페이로드(관리자)에도 sentinel 키가 없다', async ({ page }) => {
  await loginAsAdminApi(page);
  const html = await (await page.context().request.get('/status')).text();
  expect(html).toContain('__next_f');
  expect(findLeaks(html)).toEqual([]);
});

// P3-M1 (P3-18): 재무 적재 실패 배치(corp_code 범위·오류 분류)와 갱신 버튼은 관리자 전용이다.
// seedMatrix 가 재무 적재 기간과 실패 배치 2건을 시드한다 (공개 집계는 방문자에게도 보인다).
test('재무 적재: 방문자 /status 의 HTML·RSC 응답에는 실패 배치 값과 갱신 버튼이 없고 관리자에게는 있다', async ({
  page,
}) => {
  await becomeVisitor(page);
  const visitorHtml = await (await page.context().request.get('/status')).text();
  expect(visitorHtml).toContain('__next_f');
  expect(visitorHtml).toContain('재무 데이터 적재 (주요계정)');
  expect(visitorHtml).toContain('3,912'); // 공개 집계
  for (const needle of FIN_ADMIN_ONLY_STRINGS) {
    expect(visitorHtml, `방문자 HTML: ${needle}`).not.toContain(needle);
  }
  // RSC 응답(클라이언트 탐색)도 같다
  const rsc = await page.context().request.get('/status', { headers: { RSC: '1' } });
  const rscText = await rsc.text();
  expect(rscText.length).toBeGreaterThan(0);
  for (const needle of FIN_ADMIN_ONLY_STRINGS.filter((n) => n !== 'fin-failure')) {
    expect(rscText, `방문자 RSC: ${needle}`).not.toContain(needle);
  }
  await loginAsAdminApi(page);
  const adminHtml = await (await page.context().request.get('/status')).text();
  expect(adminHtml).toContain('재무 데이터 지금 갱신');
  expect(adminHtml).toContain('00555001');
  expect(findLeaks(adminHtml)).toEqual([]); // 관리자에게도 워커 전용 키는 없다
});

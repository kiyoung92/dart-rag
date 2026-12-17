// #120: 잘못된 퍼센트 인코딩 경로 → 500 이 아니라 proxy 의 400 (text/plain, no-store, 보안 헤더 포함).
// 프로덕션 빌드(next build && next start)에서 확인한다. 외부 호출 없음.
import { expect, test } from '@playwright/test';

const SECURITY_HEADERS = (h: Record<string, string>) => {
  expect(h['x-content-type-options']).toBe('nosniff');
  expect(h['x-frame-options']).toBe('DENY');
  expect(h['referrer-policy']).toBe('strict-origin-when-cross-origin');
  expect(h['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(h['content-security-policy']).toMatch(/script-src[^;]*'nonce-/);
  expect(h['permissions-policy']).toContain('camera=()');
};

test.describe('잘못된 퍼센트 인코딩 경로', () => {
  for (const path of [
    '/ownership/%E0%A4%A',
    '/ownership/%ZZ',
    '/filings/%ZZ',
    '/qa/%ZZ',
    '/compare/%ZZ',
    '/%ZZ',
    '/ownership/%E0%A4%A/extra',
    '/api/ownership/export/%ZZ',
  ]) {
    test(`${path} → 400 (500 아님), 본문·헤더`, async ({ request }) => {
      const res = await request.get(path, { maxRedirects: 0 });
      expect(res.status(), path).toBe(400);
      expect(res.headers()['content-type']).toBe('text/plain; charset=utf-8');
      expect(res.headers()['cache-control']).toBe('no-store');
      expect(await res.text()).toBe('잘못된 주소입니다.');
      SECURITY_HEADERS(res.headers());
    });
  }

  test('브라우저 주소창으로 열어도 400 문서가 그대로 보이고 콘솔 오류 외 렌더링 예외가 없다', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));
    const res = await page.goto('/ownership/%ZZ');
    expect(res?.status()).toBe(400);
    await expect(page.locator('body')).toHaveText('잘못된 주소입니다.');
    expect(pageErrors).toEqual([]);
  });

  test('올바른 인코딩(한글·%25·정상 코드)은 막지 않는다 (400·500 이 아니다)', async ({
    request,
  }) => {
    for (const path of ['/ownership/00126380', '/ownership/%ED%95%9C', '/ownership/%25']) {
      const res = await request.get(path, { maxRedirects: 0 });
      expect([400, 500], path).not.toContain(res.status());
      expect(res.headers()['content-security-policy'], path).toBeTruthy();
    }
  });

  test('쿼리 문자열의 잘못된 인코딩은 proxy 가 막지 않는다 (라우트가 자체 검증으로 400)', async ({
    request,
  }) => {
    const res = await request.get('/api/ownership/export?corpCode=%ZZ');
    expect(res.status()).toBe(400);
    // proxy 의 본문이 아니라 라우트의 응답이다
    expect(await res.text()).not.toBe('잘못된 주소입니다.');
  });

  test('모든 요청 뒤에도 서버가 정상이다 (/api/health 200)', async ({ request }) => {
    await request.get('/ownership/%ZZ');
    const res = await request.get('/api/health');
    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
    expect(res.headers()['cache-control']).toBe('no-store');
    SECURITY_HEADERS(res.headers());
  });
});

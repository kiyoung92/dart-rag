// #120: GET /api/health — 컨테이너 healthcheck 용 공개 생존 확인 계약
// 200, 본문은 정확히 { status: 'ok' }, 캐시하지 않는다. DB·env·인증에 의존하지 않는다 (env 를 비워도 같은 응답).
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as route from '@/app/api/health/route';

afterEach(() => vi.unstubAllEnvs());

describe('GET /api/health', () => {
  it('200 과 정확히 {"status":"ok"} 를 돌려준다', async () => {
    const res = route.GET();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(await res.json()).toEqual({ status: 'ok' });
  });

  it('본문에 다른 키(버전·DB 상태·시각)가 없다', async () => {
    const text = await route.GET().text();
    expect(text).toBe('{"status":"ok"}');
  });

  it('Cache-Control: no-store', () => {
    expect(route.GET().headers.get('cache-control')).toBe('no-store');
  });

  it('dynamic = force-dynamic 이고 GET 만 내보낸다', () => {
    expect(route.dynamic).toBe('force-dynamic');
    const methods = Object.keys(route).filter((k) => /^(GET|POST|PUT|PATCH|DELETE|HEAD)$/.test(k));
    expect(methods).toEqual(['GET']);
  });

  it('DB·세션 env 가 전혀 없어도 같은 응답이다', async () => {
    for (const k of ['DATABASE_URL', 'SESSION_SECRET', 'ADMIN_PASSWORD_HASH', 'APP_BASE_URL']) {
      vi.stubEnv(k, '');
    }
    const res = route.GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });
});

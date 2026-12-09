// AC27 (단위): 출처 검사, IP 해시, 세션 토큰 해시/형식, 쿠키 이름, scrypt 동시성 제한
import { describe, expect, it } from 'vitest';
import {
  MAX_CONCURRENT_VERIFICATIONS,
  PasswordVerifierBusyError,
  verificationsInFlight,
  verifyAdminCredentials,
  withVerifierSlot,
} from '@/server/auth/password';
import { hasCsrfHeader, isSameOriginRequest } from '@/server/auth/require-admin';
import {
  hashSessionToken,
  isSecureBaseUrl,
  isWellFormedToken,
  sessionCookieName,
} from '@/server/auth/session';
import { clientIp, hashIp, isPerIpThrottleKey } from '@/server/auth/throttle';
import { ADMIN_PASSWORD, ADMIN_USERNAME, getAdminPasswordHash } from '../../support/web';

const BASE = 'http://localhost:3000';
const req = (method: string, headers: Record<string, string> = {}, url = `${BASE}/api/x`) =>
  new Request(url, { method, headers });

describe('isSameOriginRequest', () => {
  it('Origin/Sec-Fetch-Site 가 모두 없으면(비브라우저 클라이언트) 통과', () => {
    expect(isSameOriginRequest(req('POST'), BASE)).toBe(true);
  });

  it('same-origin 과 일치하는 Origin 은 통과', () => {
    expect(
      isSameOriginRequest(req('POST', { 'sec-fetch-site': 'same-origin', origin: BASE }), BASE),
    ).toBe(true);
  });

  it('요청 URL 의 origin 과 같으면 APP_BASE_URL 이 달라도 통과', () => {
    expect(
      isSameOriginRequest(
        req('POST', { origin: 'http://127.0.0.1:3100' }, 'http://127.0.0.1:3100/api/x'),
        BASE,
      ),
    ).toBe(true);
  });

  it.each(['cross-site', 'same-site', 'none'])('POST 에서 Sec-Fetch-Site=%s 는 거부', (site) => {
    expect(isSameOriginRequest(req('POST', { 'sec-fetch-site': site }), BASE)).toBe(false);
  });

  it('GET 에서만 Sec-Fetch-Site=none (주소창 직접 입력) 을 허용', () => {
    expect(isSameOriginRequest(req('GET', { 'sec-fetch-site': 'none' }), BASE)).toBe(true);
    expect(isSameOriginRequest(req('GET', { 'sec-fetch-site': 'cross-site' }), BASE)).toBe(false);
  });

  it.each(['https://evil.example', 'http://localhost:3001', 'https://localhost:3000', 'null'])(
    '다른 Origin(%s) 은 거부',
    (origin) => {
      expect(isSameOriginRequest(req('POST', { origin }), BASE)).toBe(false);
    },
  );

  it('Sec-Fetch-Site 는 same-origin 이어도 Origin 이 다르면 거부', () => {
    expect(
      isSameOriginRequest(
        req('PUT', { 'sec-fetch-site': 'same-origin', origin: 'https://evil.example' }),
        BASE,
      ),
    ).toBe(false);
  });
});

describe('IP 해시 / 클라이언트 IP', () => {
  it('같은 IP·비밀이면 같은 해시, 다르면 다른 해시, 원문 IP 를 포함하지 않는다', () => {
    const a = hashIp('203.0.113.9', 'secret-a'.repeat(5));
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(a).toBe(hashIp('203.0.113.9', 'secret-a'.repeat(5)));
    expect(a).not.toBe(hashIp('203.0.113.10', 'secret-a'.repeat(5)));
    expect(a).not.toBe(hashIp('203.0.113.9', 'secret-b'.repeat(5)));
    expect(a).not.toContain('203');
  });

  it('TRUSTED_PROXY_HOPS=0 이면 X-Forwarded-For / X-Real-IP 를 모두 무시하고 direct', () => {
    expect(clientIp(req('POST'), 0)).toBe('direct');
    expect(clientIp(req('POST', { 'x-forwarded-for': '1.1.1.1, 2.2.2.2' }), 0)).toBe('direct');
    expect(clientIp(req('POST', { 'x-real-ip': '3.3.3.3' }), 0)).toBe('direct');
    expect(clientIp(req('POST', { 'x-forwarded-for': '9.9.9.9', 'x-real-ip': '8.8.8.8' }), 0)).toBe(
      'direct',
    );
  });

  it('hops=N 이면 X-Forwarded-For 의 오른쪽에서 N 번째 항목을 쓴다 (왼쪽의 위조 항목은 무시)', () => {
    const xff = { 'x-forwarded-for': '6.6.6.6, 203.0.113.9, 10.0.0.2' };
    expect(clientIp(req('POST', xff), 1)).toBe('10.0.0.2');
    expect(clientIp(req('POST', xff), 2)).toBe('203.0.113.9');
    expect(clientIp(req('POST', xff), 3)).toBe('6.6.6.6');
    // 클라이언트가 왼쪽에 몇 개를 덧붙여도 신뢰하는 프록시가 붙인 오른쪽 항목은 바뀌지 않는다
    expect(clientIp(req('POST', { 'x-forwarded-for': '1.1.1.1, 2.2.2.2, 203.0.113.9' }), 1)).toBe(
      '203.0.113.9',
    );
    expect(clientIp(req('POST', { 'x-forwarded-for': '203.0.113.9' }), 1)).toBe('203.0.113.9');
  });

  it('IPv6 와 공백/빈 항목을 처리한다', () => {
    expect(clientIp(req('POST', { 'x-forwarded-for': ' 2001:db8::1 ' }), 1)).toBe('2001:db8::1');
    expect(clientIp(req('POST', { 'x-forwarded-for': '1.1.1.1, ,  203.0.113.9 , ' }), 1)).toBe(
      '203.0.113.9',
    );
  });

  it('hops=N 인데 헤더가 없거나, 항목이 부족하거나, IP 형식이 아니면 unknown', () => {
    expect(clientIp(req('POST'), 1)).toBe('unknown');
    expect(clientIp(req('POST', { 'x-forwarded-for': '' }), 1)).toBe('unknown');
    expect(clientIp(req('POST', { 'x-forwarded-for': '1.1.1.1' }), 2)).toBe('unknown');
    expect(clientIp(req('POST', { 'x-forwarded-for': 'not-an-ip' }), 1)).toBe('unknown');
    expect(clientIp(req('POST', { 'x-forwarded-for': '1.1.1.1, 999.1.1.1' }), 1)).toBe('unknown');
    expect(clientIp(req('POST', { 'x-forwarded-for': '1.1.1.1; DROP TABLE x' }), 1)).toBe(
      'unknown',
    );
  });

  it('X-Real-IP 는 hops 와 무관하게 사용하지 않는다', () => {
    expect(clientIp(req('POST', { 'x-real-ip': '3.3.3.3' }), 1)).toBe('unknown');
    expect(clientIp(req('POST', { 'x-real-ip': '3.3.3.3', 'x-forwarded-for': '4.4.4.4' }), 1)).toBe(
      '4.4.4.4',
    );
  });
});

describe('isPerIpThrottleKey', () => {
  it('direct / unknown 은 공유 키라 IP 별 제한을 쓰지 않고, 실제 IP 만 쓴다', () => {
    expect(isPerIpThrottleKey('direct')).toBe(false);
    expect(isPerIpThrottleKey('unknown')).toBe(false);
    expect(isPerIpThrottleKey('203.0.113.9')).toBe(true);
    expect(isPerIpThrottleKey('2001:db8::1')).toBe(true);
  });
});

describe('hasCsrfHeader (X-Requested-With: fetch)', () => {
  it('GET/HEAD 는 헤더 없이도 통과', () => {
    expect(hasCsrfHeader(req('GET'))).toBe(true);
    expect(hasCsrfHeader(req('HEAD'))).toBe(true);
    expect(hasCsrfHeader(req('get'))).toBe(true);
  });

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('%s 는 헤더가 있어야 통과', (method) => {
    expect(hasCsrfHeader(req(method))).toBe(false);
    expect(hasCsrfHeader(req(method, { 'x-requested-with': 'fetch' }))).toBe(true);
    expect(hasCsrfHeader(req(method, { 'X-Requested-With': ' FETCH ' }))).toBe(true);
  });

  it('값이 fetch 가 아니면 거부 (XMLHttpRequest 등)', () => {
    expect(hasCsrfHeader(req('POST', { 'x-requested-with': 'XMLHttpRequest' }))).toBe(false);
    expect(hasCsrfHeader(req('POST', { 'x-requested-with': '' }))).toBe(false);
    expect(hasCsrfHeader(req('POST', { 'x-requested-with': 'true' }))).toBe(false);
  });
});

describe('세션 토큰/쿠키 헬퍼', () => {
  it('토큰 해시는 HMAC-SHA256 hex 64자이며 비밀·토큰이 다르면 달라진다', () => {
    const t = 'A'.repeat(43);
    const h = hashSessionToken(t, 's'.repeat(32));
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(h).not.toContain(t);
    expect(h).not.toBe(hashSessionToken(t, 'x'.repeat(32)));
    expect(h).not.toBe(hashSessionToken('B'.repeat(43), 's'.repeat(32)));
  });

  it('형식이 맞는 토큰(43자 base64url)만 유효한 형식', () => {
    expect(isWellFormedToken('A'.repeat(43))).toBe(true);
    for (const bad of [
      '',
      'short',
      'A'.repeat(42),
      'A'.repeat(44),
      `${'A'.repeat(42)}!`,
      null,
      undefined,
    ]) {
      expect(isWellFormedToken(bad as string)).toBe(false);
    }
  });

  it('https 에서만 Secure 와 __Host- 접두 쿠키 이름을 쓴다', () => {
    expect(isSecureBaseUrl('https://dart.example')).toBe(true);
    expect(isSecureBaseUrl('http://localhost:3000')).toBe(false);
    expect(sessionCookieName(true)).toBe('__Host-dart_session');
    expect(sessionCookieName(false)).toBe('dart_session');
  });
});

describe('scrypt 동시 검증 제한', () => {
  it('최대 동시 수를 넘으면 즉시 PasswordVerifierBusyError, 해제 후에는 다시 가능', async () => {
    expect(MAX_CONCURRENT_VERIFICATIONS).toBe(2);
    const releases: Array<() => void> = [];
    const hold = () =>
      withVerifierSlot(() => new Promise<void>((resolve) => releases.push(resolve)));
    const p1 = hold();
    const p2 = hold();
    expect(verificationsInFlight()).toBe(2);
    await expect(withVerifierSlot(async () => 'x')).rejects.toBeInstanceOf(
      PasswordVerifierBusyError,
    );
    releases[0]!();
    await p1;
    expect(verificationsInFlight()).toBe(1);
    await expect(withVerifierSlot(async () => 'ok')).resolves.toBe('ok');
    releases[1]!();
    await p2;
    expect(verificationsInFlight()).toBe(0);
  });

  it('작업이 실패해도 슬롯을 반납한다', async () => {
    await expect(
      withVerifierSlot(async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(verificationsInFlight()).toBe(0);
  });
});

describe('verifyAdminCredentials', () => {
  it('올바른 사용자명·비밀번호만 true (NFC 정규화 포함)', async () => {
    const cfg = { ADMIN_USERNAME, ADMIN_PASSWORD_HASH: await getAdminPasswordHash() };
    expect(await verifyAdminCredentials(cfg, ADMIN_USERNAME, ADMIN_PASSWORD)).toBe(true);
    expect(await verifyAdminCredentials(cfg, ADMIN_USERNAME, `${ADMIN_PASSWORD}x`)).toBe(false);
    expect(await verifyAdminCredentials(cfg, 'root', ADMIN_PASSWORD)).toBe(false);
    expect(await verifyAdminCredentials(cfg, 'root', 'wrong-password-xx')).toBe(false);
  });

  it('형식이 깨진 해시는 해시 원문 없이 ConfigError', async () => {
    const bad = 'not-a-valid-hash-value';
    const err = await verifyAdminCredentials(
      { ADMIN_USERNAME, ADMIN_PASSWORD_HASH: bad },
      'a',
      'b',
    ).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).not.toContain(bad);
  });
});

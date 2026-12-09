// AC30 (M1 추가분): 복수형/접두 토큰 필드, 세션 쿠키 문자열, 비밀번호·세션 토큰 원문 비노출
import { afterEach, describe, expect, it } from 'vitest';
import {
  MASK,
  clearRegisteredSecrets,
  createLogger,
  isSensitiveKey,
  maskString,
  maskValue,
} from '@/core/shared/logger';

afterEach(() => clearRegisteredSecrets());

// 32바이트 난수의 base64url (43자) 형태의 가짜 세션 토큰
const TOKEN = 'exampleSessionToken000000000000000000000000';

describe('복수형·접두 토큰 필드명', () => {
  it.each([
    'sessionTokens',
    'session_tokens',
    'raw_session_tokens',
    'accessTokens',
    'refresh_tokens',
    'csrf_tokens',
    'authTokens',
    'bearerTokens',
    'rawToken',
    'raw_token',
    'tokenValue',
    'token_value',
    'session_id',
    'sid',
    'session_cookie_value',
    'sessionCookie',
    'set-cookie',
  ])('%s 는 민감 필드로 가린다', (key) => {
    expect(isSensitiveKey(key)).toBe(true);
    const out = maskValue({ [key]: 'secret-value-abcdef' }) as Record<string, unknown>;
    expect(out[key]).toBe(MASK);
  });

  it.each([
    'input_tokens',
    'output_tokens',
    'inputTokens',
    'outputTokens',
    'maxOutputTokens',
    'tokens',
    'tokenCount',
    'totalTokens',
  ])('사용량 지표 %s 는 가리지 않는다', (key) => {
    expect(isSensitiveKey(key)).toBe(false);
    expect((maskValue({ [key]: 99 }) as Record<string, unknown>)[key]).toBe(99);
  });

  it('배열 값(sessionTokens: [..])도 통째로 가린다', () => {
    const out = maskValue({ sessionTokens: [TOKEN, TOKEN] }) as Record<string, unknown>;
    expect(out.sessionTokens).toBe(MASK);
  });

  it('중첩된 객체 안의 토큰 필드도 가린다', () => {
    const out = JSON.stringify(
      maskValue({ req: { headers: { x: 1 }, session: { rawToken: TOKEN } } }),
    );
    expect(out).not.toContain(TOKEN);
  });
});

describe('dart_session 쿠키 문자열 마스킹', () => {
  it('Cookie 헤더 문자열 속 dart_session 값을 가리고 다른 쿠키는 유지한다', () => {
    const out = maskString(`cookie: theme=dark; dart_session=${TOKEN}; lang=ko`);
    expect(out).not.toContain(TOKEN);
    expect(out).toContain(`dart_session=${MASK}`);
    expect(out).toContain('theme=dark');
    expect(out).toContain('lang=ko');
  });

  it('__Host- 접두 쿠키(https)도 가린다', () => {
    const out = maskString(
      `__Host-dart_session=${TOKEN}; Path=/; HttpOnly; Secure; SameSite=Strict`,
    );
    expect(out).not.toContain(TOKEN);
    expect(out).toContain(`__Host-dart_session=${MASK}`);
    expect(out).toContain('HttpOnly');
  });

  it('Set-Cookie 전체 문자열이 오류 메시지에 섞여도 가린다', () => {
    const err = new Error(`unexpected header set-cookie: dart_session=${TOKEN}; Max-Age=0`);
    const json = JSON.stringify(maskValue(err));
    expect(json).not.toContain(TOKEN);
  });

  it('로거 출력에서도 세션 토큰·쿠키가 남지 않는다', () => {
    const lines: string[] = [];
    const logger = createLogger({ level: 'debug', sink: (_l, raw) => lines.push(raw) });
    logger.info('요청', {
      headers: `cookie: dart_session=${TOKEN}`,
      sessionToken: TOKEN,
      sessionTokens: [TOKEN],
      raw_session_tokens: TOKEN,
      input_tokens: 12,
    });
    const all = lines.join('\n');
    expect(all).not.toContain(TOKEN);
    expect(JSON.parse(lines[0]!).input_tokens).toBe(12);
  });
});

describe('비밀번호·해시 원문', () => {
  it('password 계열 필드와 scrypt 해시 문자열을 가린다', () => {
    const hash = `scrypt:16384:8:1:${'A'.repeat(22)}:${'B'.repeat(86)}`;
    const out = JSON.stringify(
      maskValue({
        password: 'example-plain-password',
        adminPassword: 'x1',
        ADMIN_PASSWORD_HASH: hash,
        note: `hash=${hash}`,
      }),
    );
    expect(out).not.toContain('example-plain-password');
    expect(out).not.toContain('BBBBBBBB');
  });
});

// E2E 웹 서버/테스트 공용 상수. 관리자 해시는 테스트 전용 비밀번호로 직접 계산한다 (실제 .env 와 무관).
import { scryptSync } from 'node:crypto';
import { formatScryptHash } from '../../../src/core/shared/scrypt-format';

export const E2E_PORT = Number(process.env.E2E_PORT ?? 3100);
export const E2E_BASE_URL = `http://127.0.0.1:${E2E_PORT}`;
export const E2E_ADMIN_USERNAME = 'e2e-admin';
/** 테스트 전용 비밀번호 (실제 계정과 무관) */
export const E2E_ADMIN_PASSWORD = 'example-password-e2e-0123456789';
export const E2E_SESSION_SECRET = 'example-session-secret-e2e-0123456789abcdef-0123';
/** 테스트 전용 합성 APP_ENCRYPTION_KEY (base64 32바이트, 실제 값과 무관) */
export const E2E_ENCRYPTION_KEY = Buffer.alloc(32, 0x5e).toString('base64');
export const E2E_TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL?.trim() || 'postgres://dart:dart@localhost:54339/dart_api_test';

/** 허용 최소 비용(N=2^14)의 scrypt 해시 (고정 salt: 결정적, 비밀 아님) */
export function e2eAdminPasswordHash(): string {
  const params = { N: 2 ** 14, r: 8, p: 1 };
  const salt = Buffer.alloc(16, 0x5a);
  const hash = scryptSync(E2E_ADMIN_PASSWORD.normalize('NFC'), salt, 64, {
    ...params,
    maxmem: 256 * 1024 * 1024,
  });
  return formatScryptHash(params, salt, hash);
}

/** 웹 서버(next build/start)에 전달할 환경 변수. 외부 서비스 키는 일절 넣지 않는다 */
export function e2eWebServerEnv(): Record<string, string> {
  return {
    DATABASE_URL: E2E_TEST_DATABASE_URL,
    APP_BASE_URL: E2E_BASE_URL,
    ADMIN_USERNAME: E2E_ADMIN_USERNAME,
    ADMIN_PASSWORD_HASH: e2eAdminPasswordHash(),
    SESSION_SECRET: E2E_SESSION_SECRET,
    SESSION_TTL_HOURS: '12',
    LOG_LEVEL: 'warn',
    // 실제 키가 .env 에 있더라도 웹 서버 프로세스에는 전달하지 않는다 (빈 값 = 미설정)
    OPENDART_API_KEY: '',
    ANTHROPIC_API_KEY: '',
    OPENAI_API_KEY: '',
    SLACK_WEBHOOK_URL: '',
    LLM_PROVIDER: 'none',
    // M3: 화면에서 저장하는 LLM API 키의 암호화 키 (테스트 전용 합성 값)
    APP_ENCRYPTION_KEY: E2E_ENCRYPTION_KEY,
  };
}

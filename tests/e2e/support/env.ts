// E2E 웹 서버/테스트 공용 상수. 관리자 해시는 테스트 전용 비밀번호로 직접 계산한다 (실제 .env 와 무관).
import { scryptSync } from 'node:crypto';
import { formatScryptHash } from '../../../src/core/shared/scrypt-format';

export const E2E_PORT = Number(process.env.E2E_PORT ?? 3100);
export const E2E_BASE_URL = `http://127.0.0.1:${E2E_PORT}`;
/** APP_ENCRYPTION_KEY 없이 띄우는 두 번째 서버 (llm-no-encryption-key.spec.ts 전용) */
export const E2E_NO_KEY_PORT = Number(process.env.E2E_NO_KEY_PORT ?? 3101);
export const E2E_NO_KEY_BASE_URL = `http://127.0.0.1:${E2E_NO_KEY_PORT}`;
export const E2E_ADMIN_USERNAME = 'e2e-admin';
/** 테스트 전용 비밀번호 (실제 계정과 무관) */
export const E2E_ADMIN_PASSWORD = 'example-password-e2e-0123456789';
export const E2E_SESSION_SECRET = 'example-session-secret-e2e-0123456789abcdef-0123';
/** 테스트 전용 합성 APP_ENCRYPTION_KEY (base64 32바이트, 실제 값과 무관) */
export const E2E_ENCRYPTION_KEY = Buffer.alloc(32, 0x5e).toString('base64');
/**
 * 키 유출 검사(M6-14)용 합성 sentinel 값. 이 키들은 워커 전용(workerEnvSchema)이라 웹 서버·빌드는 읽지 않는다.
 * 어느 산출물(.next/static, 응답 본문·헤더)에도 나타나면 안 된다. 실제 키와 무관한 가짜 값이며,
 * 외부 비밀 스캐너가 오탐하지 않도록 벤더 접두사(sk-, sk-ant-)와 hooks.slack.com 형식을 쓰지 않는다.
 */
export const E2E_SENTINELS = {
  OPENDART_API_KEY: 'E2ESENTINELOPENDARTKEYNOTREAL00000000000', // 정확히 40자 영숫자 (workerEnvSchema 통과)
  ANTHROPIC_API_KEY: 'e2e-sentinel-anthropic-not-a-real-key',
  OPENAI_API_KEY: 'e2e-sentinel-openai-not-a-real-key',
  // https 여야 스키마를 통과한다. RFC 2606 예약 TLD(.invalid)라 실제 Slack 웹훅 형식과 겹치지 않는다
  SLACK_WEBHOOK_URL: 'https://e2e-sentinel-webhook.invalid/hook/e2e-sentinel-slack-not-a-real-url',
} as const;

/**
 * 키 유출 검사에서 값 전체 외에 찾는 식별 조각 (잘려 들어간 경우 대비). 각 조각은 정확히 한 sentinel 의 부분 문자열이어야 한다
 * (tests/unit/tooling/e2e-sentinels.test.ts 가 보장한다).
 */
export const E2E_SENTINEL_FRAGMENTS = [
  'E2ESENTINELOPENDART',
  'e2e-sentinel-anthropic',
  'e2e-sentinel-openai',
  'e2e-sentinel-webhook.invalid',
  'e2e-sentinel-slack',
] as const;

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

export interface E2eWebServerEnvOptions {
  /** 웹 서버 포트 (APP_BASE_URL 이 따라간다). 기본 E2E_PORT */
  port?: number;
  /**
   * APP_ENCRYPTION_KEY 값. 기본은 합성 키, 빈 문자열이면 "미설정" 으로 서버를 띄운다
   * (키 없음 UI·412 검증용 두 번째 서버)
   */
  encryptionKey?: string;
}

/** 웹 서버(next build/start)에 전달할 환경 변수. 외부 서비스 키는 일절 넣지 않는다 */
export function e2eWebServerEnv(opts: E2eWebServerEnvOptions = {}): Record<string, string> {
  const port = opts.port ?? E2E_PORT;
  return {
    DATABASE_URL: E2E_TEST_DATABASE_URL,
    APP_BASE_URL: `http://127.0.0.1:${port}`,
    ADMIN_USERNAME: E2E_ADMIN_USERNAME,
    ADMIN_PASSWORD_HASH: e2eAdminPasswordHash(),
    SESSION_SECRET: E2E_SESSION_SECRET,
    SESSION_TTL_HOURS: '12',
    LOG_LEVEL: 'warn',
    // 실제 키가 .env 에 있더라도 웹 서버 프로세스에는 전달하지 않는다. 대신 합성 sentinel 값을 넣어
    // 웹 산출물에 새어 나오는지 key-leak.spec.ts 가 검사한다 (이 키는 워커 전용이라 웹은 읽지 않는다)
    ...E2E_SENTINELS,
    LLM_PROVIDER: 'none',
    // M3: 화면에서 저장하는 LLM API 키의 암호화 키 (테스트 전용 합성 값, 빈 문자열이면 미설정)
    APP_ENCRYPTION_KEY: opts.encryptionKey ?? E2E_ENCRYPTION_KEY,
    // 요청 상한(ADR-034)은 DB 의 rate_limit_bucket 에 쌓여 두 웹 서버가 같은 버킷을 공유한다.
    // E2E 가 변경 요청을 많이 보내도 429 가 나지 않도록 사실상 무제한으로 둔다
    ADMIN_MUTATION_RATE_LIMIT_PER_MIN: '100000',
    LLM_CONNECTION_TEST_RATE_LIMIT_PER_HOUR: '100000',
  };
}

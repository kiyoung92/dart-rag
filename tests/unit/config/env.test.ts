// 환경 변수 스키마 테스트: 프로세스별 분리, 비밀값 비노출, 제공자 조건부 필수
import { afterEach, describe, expect, it } from 'vitest';
import {
  commonEnvSchema,
  parseCommonEnv,
  parseWebEnv,
  parseWorkerEnv,
  webEnvSchema,
  workerEnvSchema,
  type EnvSource,
} from '@/core/config/env';
import {
  DEFAULT_DOCUMENT_MAX_PARAGRAPHS,
  DEFAULT_REPORT_MAX_PARAGRAPHS,
} from '@/core/documents/fetch';
import { ConfigError } from '@/core/shared/errors';
import { MASK, clearRegisteredSecrets, maskString } from '@/core/shared/logger';
import { SCRYPT_DEFAULTS, formatScryptHash, parseScryptHash } from '@/core/shared/scrypt-format';

const DART_KEY = 'exampleDartApiKey00000000000000000000000'; // 40자 영숫자
// 기본 파라미터(N=2^17, r=8, p=1) / 16바이트 salt / 64바이트 key 형식의 유효한 해시 (고정 바이트, 비밀 아님)
const SCRYPT_HASH = formatScryptHash(SCRYPT_DEFAULTS, Buffer.alloc(16, 1), Buffer.alloc(64, 2));
const SESSION_SECRET = 's'.repeat(40);
const DB_URL = 'postgres://dart:pw-do-not-leak@localhost:54339/dart_api';

const baseCommon: EnvSource = { DATABASE_URL: DB_URL };
const baseWeb: EnvSource = {
  ...baseCommon,
  ADMIN_USERNAME: 'admin',
  ADMIN_PASSWORD_HASH: SCRYPT_HASH,
  SESSION_SECRET,
};
const baseWorker: EnvSource = { ...baseCommon, OPENDART_API_KEY: DART_KEY };

afterEach(() => clearRegisteredSecrets());

function configErrorMessage(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(ConfigError);
    return (err as Error).message;
  }
  throw new Error('ConfigError 가 발생해야 합니다');
}

describe('공통 스키마', () => {
  it('DATABASE_URL 만 있으면 기본값이 채워진다', () => {
    const env = parseCommonEnv(baseCommon);
    expect(env).toMatchObject({
      NODE_ENV: 'development',
      LOG_LEVEL: 'info',
      DART_DAILY_SOFT_CAP: 10000,
      POLL_PEAK_DAYS: [1, 2, 3, 4, 5],
      POLL_PEAK_START: 7 * 60,
      POLL_PEAK_END: 20 * 60,
      POLL_PEAK_INTERVAL_MIN: 10,
      POLL_OFFPEAK_INTERVAL_MIN: 60,
      POLL_LOOKBACK_DAYS: 7,
      BACKFILL_DAYS: 90,
      LLM_PROVIDER: 'none',
    });
  });

  it('DATABASE_URL 이 없거나 postgres:// 형식이 아니면 실패한다', () => {
    expect(() => parseCommonEnv({})).toThrow(ConfigError);
    expect(() => parseCommonEnv({ DATABASE_URL: 'mysql://x' })).toThrow(ConfigError);
    expect(() => parseCommonEnv({ DATABASE_URL: '' })).toThrow(ConfigError);
  });

  it('빈 문자열은 미설정으로 취급해 기본값을 쓴다', () => {
    const env = parseCommonEnv({ ...baseCommon, LOG_LEVEL: '', POLL_LOOKBACK_DAYS: '  ' });
    expect(env.LOG_LEVEL).toBe('info');
    expect(env.POLL_LOOKBACK_DAYS).toBe(7);
  });

  it('범위를 벗어난 값은 거부한다', () => {
    expect(() => parseCommonEnv({ ...baseCommon, POLL_LOOKBACK_DAYS: '91' })).toThrow(ConfigError);
    expect(() => parseCommonEnv({ ...baseCommon, DART_QUOTA_RESET_HOUR_KST: '24' })).toThrow(
      ConfigError,
    );
    expect(() => parseCommonEnv({ ...baseCommon, POLL_PEAK_START: '7:00' })).toThrow(ConfigError);
    expect(() => parseCommonEnv({ ...baseCommon, POLL_PEAK_DAYS: '5-1' })).toThrow(ConfigError);
  });

  it('요일 목록과 HH:MM 을 변환한다', () => {
    const env = parseCommonEnv({
      ...baseCommon,
      POLL_PEAK_DAYS: '1,3,5-6',
      POLL_PEAK_START: '08:30',
      POLL_PEAK_END: '19:15',
    });
    expect(env.POLL_PEAK_DAYS).toEqual([1, 3, 5, 6]);
    expect(env.POLL_PEAK_START).toBe(8 * 60 + 30);
    expect(env.POLL_PEAK_END).toBe(19 * 60 + 15);
  });

  it('DART_VIEWER_URL_TEMPLATE 은 https 와 {rcept_no} 가 필요하다', () => {
    expect(() =>
      parseCommonEnv({ ...baseCommon, DART_VIEWER_URL_TEMPLATE: 'http://dart.example/{rcept_no}' }),
    ).toThrow(ConfigError);
    expect(() =>
      parseCommonEnv({ ...baseCommon, DART_VIEWER_URL_TEMPLATE: 'https://dart.example/x' }),
    ).toThrow(ConfigError);
  });
});

describe('웹 스키마: 비밀 키 비포함 (AC27, AC30)', () => {
  it('웹 스키마 키에는 외부 호출용 비밀이 없다', () => {
    const keys = Object.keys(webEnvSchema.shape);
    for (const forbidden of [
      'OPENDART_API_KEY',
      'ANTHROPIC_API_KEY',
      'OPENAI_API_KEY',
      'SLACK_WEBHOOK_URL',
    ]) {
      expect(keys).not.toContain(forbidden);
    }
    expect(Object.keys(commonEnvSchema.shape)).not.toContain('OPENDART_API_KEY');
  });

  it('워커 비밀이 process env 에 있어도 웹 env 결과에는 나타나지 않는다', () => {
    const env = parseWebEnv({
      ...baseWeb,
      OPENDART_API_KEY: DART_KEY,
      ANTHROPIC_API_KEY: 'sk-ant-example-key-should-not-appear',
      SLACK_WEBHOOK_URL: 'https://hooks.slack.com/services/EXAMPLE/EXAMPLE/example-webhook',
    });
    const json = JSON.stringify(env);
    expect(json).not.toContain(DART_KEY);
    expect(json).not.toContain('sk-ant-example-key-should-not-appear');
    expect(json).not.toContain('hooks.slack.com');
    expect(env).not.toHaveProperty('OPENDART_API_KEY');
  });

  it('관리자 계정·해시·세션 비밀이 필수다', () => {
    expect(() => parseWebEnv(baseCommon)).toThrow(ConfigError);
    const msg = configErrorMessage(() => parseWebEnv(baseCommon));
    expect(msg).toContain('ADMIN_USERNAME');
    expect(msg).toContain('ADMIN_PASSWORD_HASH');
    expect(msg).toContain('SESSION_SECRET');
  });

  it('SESSION_SECRET 이 32자 미만이면 거부, ADMIN_PASSWORD_HASH 형식이 아니면 거부', () => {
    expect(() => parseWebEnv({ ...baseWeb, SESSION_SECRET: 'short' })).toThrow(ConfigError);
    expect(() => parseWebEnv({ ...baseWeb, ADMIN_PASSWORD_HASH: 'plaintext-password' })).toThrow(
      ConfigError,
    );
  });

  it('형식은 맞지만 파라미터/길이가 범위를 벗어난 ADMIN_PASSWORD_HASH 는 값을 노출하지 않고 실패한다', () => {
    const tooWeak = formatScryptHash(
      { N: 2 ** 10, r: 8, p: 1 },
      Buffer.alloc(16, 7),
      Buffer.alloc(64, 8),
    );
    const shortSalt = formatScryptHash(SCRYPT_DEFAULTS, Buffer.alloc(4, 7), Buffer.alloc(64, 8));
    const notPowerOfTwo = `scrypt:${2 ** 14 + 1}:8:1:${Buffer.alloc(16, 7).toString('base64url')}:${Buffer.alloc(64, 8).toString('base64url')}`;
    for (const bad of [
      tooWeak,
      shortSalt,
      notPowerOfTwo,
      'plaintext-password-123',
      'scrypt:x:y:z:a:b',
    ]) {
      const msg = configErrorMessage(() => parseWebEnv({ ...baseWeb, ADMIN_PASSWORD_HASH: bad }));
      expect(msg).toContain('ADMIN_PASSWORD_HASH');
      expect(msg).not.toContain(bad);
      // salt/hash 본문 조각도 메시지에 들어가면 안 된다
      const body = bad.split(':').slice(-1)[0]!;
      expect(msg).not.toContain(body);
    }
  });

  it('잘못된 ADMIN_PASSWORD_HASH 오류는 직렬화된 오류 전체에서도 값을 포함하지 않는다', () => {
    const bad = 'my-plaintext-admin-password';
    let caught: unknown;
    try {
      parseWebEnv({ ...baseWeb, ADMIN_PASSWORD_HASH: bad });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ConfigError);
    const err = caught as Error;
    expect(`${err.message}\n${err.stack ?? ''}`).not.toContain(bad);
    expect(JSON.stringify(err, Object.getOwnPropertyNames(err))).not.toContain(bad);
  });

  it('테스트용 해시 고정값이 기본 파라미터의 유효한 형식이다', () => {
    const parsed = parseScryptHash(SCRYPT_HASH);
    expect(parsed).toMatchObject({ N: 2 ** 17, r: 8, p: 1 });
    expect(parsed!.salt).toHaveLength(16);
    expect(parsed!.hash).toHaveLength(64);
  });

  it('유효한 웹 env 를 파싱한다', () => {
    const env = parseWebEnv(baseWeb);
    expect(env.ADMIN_USERNAME).toBe('admin');
    expect(env.SESSION_TTL_HOURS).toBe(12);
  });
});

describe('워커 스키마: 필수 키', () => {
  it('OPENDART_API_KEY 가 없으면 실패하고 키 이름을 알려준다', () => {
    const msg = configErrorMessage(() => parseWorkerEnv(baseCommon));
    expect(msg).toContain('OPENDART_API_KEY');
  });

  it('OPENDART_API_KEY 는 40자 영숫자여야 한다', () => {
    for (const bad of ['short', 'x'.repeat(39), 'x'.repeat(41), `${'x'.repeat(39)}!`]) {
      expect(() => parseWorkerEnv({ ...baseCommon, OPENDART_API_KEY: bad })).toThrow(ConfigError);
    }
  });

  it('최소 설정으로 기본값과 함께 파싱한다 (슬랙·LLM 비활성)', () => {
    const env = parseWorkerEnv(baseWorker);
    expect(env.OPENDART_API_KEY).toBe(DART_KEY);
    expect(env.SLACK_WEBHOOK_URL).toBeUndefined();
    expect(env.LLM_PROVIDER).toBe('none');
    expect(env.WORKER_TICK_SEC).toBe(30);
    // ADR-015: 접수 24시간 미만 공시의 014 재시도 간격 (10분, 30분, 2시간, 6시간, 24시간)
    expect(env.DOCUMENT_NOT_FOUND_RETRY_MIN).toEqual([10, 30, 120, 360, 1440]);
    expect(env.OPENDART_BASE_URL).toBe('https://opendart.fss.or.kr/api');
  });

  // M5: 요약 생성 기본값 (§15) — LLM_TIMEOUT_MS 300 s, ANTHROPIC_SERVER_FALLBACKS 끔, 원문 상한 50 MB
  it('M5 기본값: LLM_TIMEOUT_MS 300000, ANTHROPIC_SERVER_FALLBACKS false, DOCUMENT_MAX_ZIP_MB 50, LLM_DAILY_CAP 50, LLM_MAX_INPUT_CHARS 30000', () => {
    const env = parseWorkerEnv(baseWorker);
    expect(env.LLM_TIMEOUT_MS).toBe(300_000);
    expect(env.ANTHROPIC_SERVER_FALLBACKS).toBe(false);
    expect(env.DOCUMENT_MAX_ZIP_MB).toBe(50);
    expect(env.LLM_DAILY_CAP).toBe(50);
    expect(env.LLM_MAX_INPUT_CHARS).toBe(30_000);
    expect(env.LLM_MAX_OUTPUT_TOKENS).toBe(2000);
    expect(env.OLLAMA_NUM_CTX).toBe(32_768);
    expect(env.WORKER_SIDE_CONCURRENCY).toBe(2);
  });

  // P2-M3-18: 사업보고서 Q&A 일일 상한 (요약 LLM_DAILY_CAP 과 별도, 웹·워커 공통)
  it('QA_DAILY_CAP: 기본 50, 0 허용, 명시값 우선, 빈 값은 기본값 (공통·웹·워커 스키마 모두)', () => {
    expect(parseCommonEnv(baseCommon).QA_DAILY_CAP).toBe(50);
    expect(parseWebEnv(baseWeb).QA_DAILY_CAP).toBe(50);
    expect(parseWorkerEnv(baseWorker).QA_DAILY_CAP).toBe(50);
    expect(parseCommonEnv({ ...baseCommon, QA_DAILY_CAP: '0' }).QA_DAILY_CAP).toBe(0);
    expect(parseWebEnv({ ...baseWeb, QA_DAILY_CAP: '7' }).QA_DAILY_CAP).toBe(7);
    expect(parseWorkerEnv({ ...baseWorker, QA_DAILY_CAP: '120' }).QA_DAILY_CAP).toBe(120);
    expect(parseCommonEnv({ ...baseCommon, QA_DAILY_CAP: '' }).QA_DAILY_CAP).toBe(50);
    // 요약 상한과 독립이다
    expect(parseWorkerEnv({ ...baseWorker, LLM_DAILY_CAP: '3' })).toMatchObject({
      LLM_DAILY_CAP: 3,
      QA_DAILY_CAP: 50,
    });
  });

  it('QA_DAILY_CAP: 음수·소수·숫자가 아닌 값은 기동 오류이고 키 이름을 알려준다', () => {
    for (const bad of ['-1', '1.5', 'abc', '10x']) {
      const msg = configErrorMessage(() => parseCommonEnv({ ...baseCommon, QA_DAILY_CAP: bad }));
      expect(msg, bad).toContain('QA_DAILY_CAP');
      expect(() => parseWebEnv({ ...baseWeb, QA_DAILY_CAP: bad }), bad).toThrow(ConfigError);
      expect(() => parseWorkerEnv({ ...baseWorker, QA_DAILY_CAP: bad }), bad).toThrow(ConfigError);
    }
  });

  it('M5: 명시한 값이 기본값보다 우선한다 (LLM_TIMEOUT_MS, ANTHROPIC_SERVER_FALLBACKS, DOCUMENT_MAX_ZIP_MB)', () => {
    const env = parseWorkerEnv({
      ...baseWorker,
      LLM_TIMEOUT_MS: '120000',
      ANTHROPIC_SERVER_FALLBACKS: 'true',
      DOCUMENT_MAX_ZIP_MB: '10',
    });
    expect(env).toMatchObject({
      LLM_TIMEOUT_MS: 120_000,
      ANTHROPIC_SERVER_FALLBACKS: true,
      DOCUMENT_MAX_ZIP_MB: 10,
    });
    // 빈 값은 기본값
    expect(parseWorkerEnv({ ...baseWorker, LLM_TIMEOUT_MS: '' }).LLM_TIMEOUT_MS).toBe(300_000);
  });

  it('작업 보존 기간 기본값은 성공 14일 / 실패 60일', () => {
    const env = parseWorkerEnv(baseWorker);
    expect(env.JOB_RETENTION_SUCCEEDED_DAYS).toBe(14);
    expect(env.JOB_RETENTION_FAILED_DAYS).toBe(60);
  });

  it('작업 보존 기간은 1~3650 정수만 허용하고 문자열 숫자를 변환한다', () => {
    const env = parseWorkerEnv({
      ...baseWorker,
      JOB_RETENTION_SUCCEEDED_DAYS: '1',
      JOB_RETENTION_FAILED_DAYS: '3650',
    });
    expect(env).toMatchObject({ JOB_RETENTION_SUCCEEDED_DAYS: 1, JOB_RETENTION_FAILED_DAYS: 3650 });
    for (const key of ['JOB_RETENTION_SUCCEEDED_DAYS', 'JOB_RETENTION_FAILED_DAYS']) {
      for (const bad of ['0', '-5', '3651', '1.5', 'abc']) {
        const msg = configErrorMessage(() => parseWorkerEnv({ ...baseWorker, [key]: bad }));
        expect(msg).toContain(key);
      }
    }
    // 빈 값은 기본값
    expect(
      parseWorkerEnv({ ...baseWorker, JOB_RETENTION_FAILED_DAYS: '' }).JOB_RETENTION_FAILED_DAYS,
    ).toBe(60);
  });

  // P4-M1: 지분·주주 데이터 적재 env (워커 전용)
  it('P4-M1 기본값: OWNERSHIP_ENABLED true, OWNERSHIP_REFRESH_DAYS 7 (빈 값도 기본값)', () => {
    expect(parseWorkerEnv(baseWorker)).toMatchObject({
      OWNERSHIP_ENABLED: true,
      OWNERSHIP_REFRESH_DAYS: 7,
    });
    expect(
      parseWorkerEnv({ ...baseWorker, OWNERSHIP_ENABLED: '', OWNERSHIP_REFRESH_DAYS: '' }),
    ).toMatchObject({ OWNERSHIP_ENABLED: true, OWNERSHIP_REFRESH_DAYS: 7 });
  });

  it('P4-M1: 명시한 값이 우선하고 경계 값(1, 365)은 통과하며 범위 밖은 키 이름과 함께 실패한다', () => {
    expect(
      parseWorkerEnv({ ...baseWorker, OWNERSHIP_ENABLED: 'false', OWNERSHIP_REFRESH_DAYS: '365' }),
    ).toMatchObject({ OWNERSHIP_ENABLED: false, OWNERSHIP_REFRESH_DAYS: 365 });
    expect(parseWorkerEnv({ ...baseWorker, OWNERSHIP_REFRESH_DAYS: '1' })).toMatchObject({
      OWNERSHIP_REFRESH_DAYS: 1,
    });
    for (const bad of ['0', '366', '-1', '1.5', 'abc']) {
      expect(
        configErrorMessage(() => parseWorkerEnv({ ...baseWorker, OWNERSHIP_REFRESH_DAYS: bad })),
        bad,
      ).toContain('OWNERSHIP_REFRESH_DAYS');
    }
    for (const bad of ['maybe', '2']) {
      expect(
        configErrorMessage(() => parseWorkerEnv({ ...baseWorker, OWNERSHIP_ENABLED: bad })),
        bad,
      ).toContain('OWNERSHIP_ENABLED');
    }
  });

  it('P4-M1: 지분 env 는 워커 전용이다 (웹 스키마에 없다)', () => {
    expect(Object.keys(webEnvSchema.shape)).not.toContain('OWNERSHIP_ENABLED');
    expect(Object.keys(webEnvSchema.shape)).not.toContain('OWNERSHIP_REFRESH_DAYS');
    expect(Object.keys(workerEnvSchema.shape)).toContain('OWNERSHIP_ENABLED');
  });

  // P3-M1: 재무 주요계정 일괄 적재 env (워커 전용)
  it('P3-M1 기본값: FIN_BULK_ENABLED true, FIN_BULK_YEARS 5, FIN_BULK_REFRESH_DAYS 7', () => {
    expect(parseWorkerEnv(baseWorker)).toMatchObject({
      FIN_BULK_ENABLED: true,
      FIN_BULK_YEARS: 5,
      FIN_BULK_REFRESH_DAYS: 7,
    });
  });

  it('P3-M1: 빈 값은 기본값, 명시한 값(문자열 숫자·불리언)이 우선하고 경계 값(1·10, 1·365)은 통과한다', () => {
    expect(
      parseWorkerEnv({
        ...baseWorker,
        FIN_BULK_ENABLED: '',
        FIN_BULK_YEARS: '',
        FIN_BULK_REFRESH_DAYS: '',
      }),
    ).toMatchObject({ FIN_BULK_ENABLED: true, FIN_BULK_YEARS: 5, FIN_BULK_REFRESH_DAYS: 7 });
    expect(
      parseWorkerEnv({
        ...baseWorker,
        FIN_BULK_ENABLED: 'false',
        FIN_BULK_YEARS: '10',
        FIN_BULK_REFRESH_DAYS: '365',
      }),
    ).toMatchObject({ FIN_BULK_ENABLED: false, FIN_BULK_YEARS: 10, FIN_BULK_REFRESH_DAYS: 365 });
    expect(
      parseWorkerEnv({ ...baseWorker, FIN_BULK_YEARS: '1', FIN_BULK_REFRESH_DAYS: '1' }),
    ).toMatchObject({ FIN_BULK_YEARS: 1, FIN_BULK_REFRESH_DAYS: 1 });
    for (const v of ['0', 'no']) {
      expect(parseWorkerEnv({ ...baseWorker, FIN_BULK_ENABLED: v })).toMatchObject({
        FIN_BULK_ENABLED: false,
      });
    }
  });

  it('P3-M1: 범위를 벗어난 값은 기동 검증에서 실패하고 키 이름을 알려준다', () => {
    const bad: Array<[string, string[]]> = [
      ['FIN_BULK_YEARS', ['0', '11', '-1', '1.5', 'abc']],
      ['FIN_BULK_REFRESH_DAYS', ['0', '366', '-1', '1.5', 'abc']],
      ['FIN_BULK_ENABLED', ['maybe', 'TRUE2', '2']],
    ];
    for (const [key, values] of bad) {
      for (const v of values) {
        const msg = configErrorMessage(() => parseWorkerEnv({ ...baseWorker, [key]: v }));
        expect(msg, `${key}=${v}`).toContain(key);
      }
    }
  });

  it('P3-M1: 재무 적재 env 키는 워커 스키마에만 있다 (웹·공통 스키마에는 없다)', () => {
    for (const key of ['FIN_BULK_ENABLED', 'FIN_BULK_YEARS', 'FIN_BULK_REFRESH_DAYS']) {
      expect(Object.keys(workerEnvSchema.shape), key).toContain(key);
      expect(Object.keys(webEnvSchema.shape), key).not.toContain(key);
      expect(Object.keys(commonEnvSchema.shape), key).not.toContain(key);
    }
  });

  // P2-M1 (M1-12): 사업보고서 탐색·원문 env
  it('P2-M1 기본값: REPORT_DISCOVERY_ENABLED true, REPORT_DISCOVERY_LOOKBACK_DAYS 730, REPORT_MAX_PARAGRAPHS 40000', () => {
    const env = parseWorkerEnv(baseWorker);
    expect(env.REPORT_DISCOVERY_ENABLED).toBe(true);
    expect(env.REPORT_DISCOVERY_LOOKBACK_DAYS).toBe(730);
    expect(env.REPORT_MAX_PARAGRAPHS).toBe(40_000);
    // 이벤트 공시 문단 상한(env 로 바꿀 수 없는 상수)은 그대로이고, 보고서 상한 기본값과 env 기본값이 같다
    expect(DEFAULT_DOCUMENT_MAX_PARAGRAPHS).toBe(20_000);
    expect(DEFAULT_REPORT_MAX_PARAGRAPHS).toBe(env.REPORT_MAX_PARAGRAPHS);
  });

  it('P2-M1: 빈 값은 기본값, 명시한 값(문자열 숫자·불리언)이 우선한다', () => {
    const empty = parseWorkerEnv({
      ...baseWorker,
      REPORT_DISCOVERY_ENABLED: '',
      REPORT_DISCOVERY_LOOKBACK_DAYS: '',
      REPORT_MAX_PARAGRAPHS: '',
    });
    expect(empty).toMatchObject({
      REPORT_DISCOVERY_ENABLED: true,
      REPORT_DISCOVERY_LOOKBACK_DAYS: 730,
      REPORT_MAX_PARAGRAPHS: 40_000,
    });
    const set = parseWorkerEnv({
      ...baseWorker,
      REPORT_DISCOVERY_ENABLED: 'false',
      REPORT_DISCOVERY_LOOKBACK_DAYS: '365',
      REPORT_MAX_PARAGRAPHS: '200000',
    });
    expect(set).toMatchObject({
      REPORT_DISCOVERY_ENABLED: false,
      REPORT_DISCOVERY_LOOKBACK_DAYS: 365,
      REPORT_MAX_PARAGRAPHS: 200_000,
    });
    for (const v of ['0', 'no']) {
      expect(parseWorkerEnv({ ...baseWorker, REPORT_DISCOVERY_ENABLED: v })).toMatchObject({
        REPORT_DISCOVERY_ENABLED: false,
      });
    }
  });

  it('P2-M1: 범위를 벗어난 값은 기동 검증에서 실패하고 키 이름을 알려준다', () => {
    const bad: Array<[string, string[]]> = [
      ['REPORT_DISCOVERY_LOOKBACK_DAYS', ['364', '3651', '0', '-1', '1.5', 'abc']],
      ['REPORT_MAX_PARAGRAPHS', ['999', '200001', '0', '-1', '1.5', 'abc']],
      ['REPORT_DISCOVERY_ENABLED', ['maybe', 'TRUE2', '2']],
    ];
    for (const [key, values] of bad) {
      for (const v of values) {
        const msg = configErrorMessage(() => parseWorkerEnv({ ...baseWorker, [key]: v }));
        expect(msg, `${key}=${v}`).toContain(key);
      }
    }
    // 경계 값은 통과한다
    expect(
      parseWorkerEnv({
        ...baseWorker,
        REPORT_DISCOVERY_LOOKBACK_DAYS: '3650',
        REPORT_MAX_PARAGRAPHS: '1000',
      }),
    ).toMatchObject({ REPORT_DISCOVERY_LOOKBACK_DAYS: 3650, REPORT_MAX_PARAGRAPHS: 1000 });
  });

  it('P2-M1: 사업보고서 env 키는 워커 스키마에만 있다', () => {
    for (const key of [
      'REPORT_DISCOVERY_ENABLED',
      'REPORT_DISCOVERY_LOOKBACK_DAYS',
      'REPORT_MAX_PARAGRAPHS',
    ]) {
      expect(Object.keys(workerEnvSchema.shape)).toContain(key);
      expect(Object.keys(webEnvSchema.shape)).not.toContain(key);
    }
  });

  // P2-M2 (M2-12): 사업보고서 색인 env
  it('P2-M2 기본값: OLLAMA_EMBED_MODEL bge-m3, REPORT_INDEX_ENABLED true', () => {
    const env = parseWorkerEnv(baseWorker);
    expect(env.OLLAMA_EMBED_MODEL).toBe('bge-m3');
    expect(env.REPORT_INDEX_ENABLED).toBe(true);
  });

  it('P2-M2: 빈 값은 기본값이고 값은 글자 그대로 쓰이며(대소문자·태그 유지), 모두 공백인 값은 기본값으로 본다', () => {
    expect(parseWorkerEnv({ ...baseWorker, OLLAMA_EMBED_MODEL: '' }).OLLAMA_EMBED_MODEL).toBe(
      'bge-m3',
    );
    // 모두 공백: 다른 env 와 같은 규칙(emptyToUndefined)으로 기본값으로 떨어진다 (백엔드 보고서 deviation 10)
    expect(parseWorkerEnv({ ...baseWorker, OLLAMA_EMBED_MODEL: '   ' }).OLLAMA_EMBED_MODEL).toBe(
      'bge-m3',
    );
    for (const v of [
      'bge-m3:latest',
      'BGE-M3',
      'nomic-embed-text',
      'registry.local/team/bge:1.5',
    ]) {
      expect(parseWorkerEnv({ ...baseWorker, OLLAMA_EMBED_MODEL: v }).OLLAMA_EMBED_MODEL).toBe(v);
    }
    for (const v of ['false', '0', 'no']) {
      expect(parseWorkerEnv({ ...baseWorker, REPORT_INDEX_ENABLED: v }).REPORT_INDEX_ENABLED).toBe(
        false,
      );
    }
    expect(parseWorkerEnv({ ...baseWorker, REPORT_INDEX_ENABLED: '' }).REPORT_INDEX_ENABLED).toBe(
      true,
    );
  });

  it('P2-M2: 이름 안에 공백이 있거나 200자를 넘는 OLLAMA_EMBED_MODEL, 잘못된 REPORT_INDEX_ENABLED 는 기동 검증에서 실패하고 키 이름을 알려준다', () => {
    const bad: Array<[string, string[]]> = [
      ['OLLAMA_EMBED_MODEL', ['bge m3', 'bge-m3 latest', 'a\tb', 'x'.repeat(201)]],
      ['REPORT_INDEX_ENABLED', ['maybe', 'TRUE2', '2']],
    ];
    for (const [key, values] of bad) {
      for (const v of values) {
        const msg = configErrorMessage(() => parseWorkerEnv({ ...baseWorker, [key]: v }));
        expect(msg, `${key}=${JSON.stringify(v)}`).toContain(key);
      }
    }
    // 경계: 200자는 통과
    expect(
      parseWorkerEnv({ ...baseWorker, OLLAMA_EMBED_MODEL: 'x'.repeat(200) }).OLLAMA_EMBED_MODEL,
    ).toHaveLength(200);
  });

  it('P2-M2: 색인 env 키는 워커 스키마에만 있다', () => {
    for (const key of ['OLLAMA_EMBED_MODEL', 'REPORT_INDEX_ENABLED']) {
      expect(Object.keys(workerEnvSchema.shape)).toContain(key);
      expect(Object.keys(webEnvSchema.shape)).not.toContain(key);
    }
  });

  it('작업 보존 기간 키는 워커 스키마에만 있다', () => {
    expect(Object.keys(workerEnvSchema.shape)).toContain('JOB_RETENTION_SUCCEEDED_DAYS');
    expect(Object.keys(webEnvSchema.shape)).not.toContain('JOB_RETENTION_SUCCEEDED_DAYS');
    expect(Object.keys(webEnvSchema.shape)).not.toContain('JOB_RETENTION_FAILED_DAYS');
  });

  it('워커 스키마에는 비밀 키가 존재한다', () => {
    const keys = Object.keys(workerEnvSchema.shape);
    expect(keys).toEqual(
      expect.arrayContaining([
        'OPENDART_API_KEY',
        'ANTHROPIC_API_KEY',
        'OPENAI_API_KEY',
        'SLACK_WEBHOOK_URL',
      ]),
    );
  });

  it('SLACK_WEBHOOK_URL 은 https 만 허용하고 빈 값은 비활성', () => {
    expect(() =>
      parseWorkerEnv({ ...baseWorker, SLACK_WEBHOOK_URL: 'http://hooks.slack.com/x' }),
    ).toThrow(ConfigError);
    expect(parseWorkerEnv({ ...baseWorker, SLACK_WEBHOOK_URL: '' }).SLACK_WEBHOOK_URL).toBe(
      undefined,
    );
  });

  it('워커 env 파싱 후 비밀값이 로거 마스킹 대상으로 등록된다', () => {
    parseWorkerEnv(baseWorker);
    expect(maskString(`임의 문맥 ${DART_KEY}`)).toBe(`임의 문맥 ${MASK}`);
  });
});

describe('LLM 제공자 (M3, ADR-027: 키·모델은 설정 화면(DB)에서도 지정하므로 env 누락이 기동을 막지 않는다)', () => {
  // 변경 전에는 제공자 키·모델이 없으면 기동 오류였다. M3 에서 요구가 바뀌어 사용 시점(missing_key/missing_model)에 보고한다.
  it.each([
    ['anthropic', {}],
    ['openai', {}],
    ['openai', { OPENAI_API_KEY: 'sk-example-openai-key-0000' }],
    ['ollama', {}],
  ] as const)('LLM_PROVIDER=%s 이고 키·모델이 없어도 워커가 기동한다: %j', (provider, extra) => {
    const env = parseWorkerEnv({ ...baseWorker, LLM_PROVIDER: provider, ...extra });
    expect(env.LLM_PROVIDER).toBe(provider);
    // 누락 값은 undefined 로 남는다 (사용 시점에 missing_key / missing_model)
    if (provider === 'openai') expect(env.OPENAI_MODEL).toBeUndefined();
    if (provider === 'ollama') expect(env.OLLAMA_MODEL).toBeUndefined();
    if (provider === 'anthropic') expect(env.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it('Anthropic 모델은 env 가 없으면 기본값(claude-opus-5-5)이다', () => {
    expect(parseWorkerEnv({ ...baseWorker, LLM_PROVIDER: 'anthropic' }).ANTHROPIC_MODEL).toBe(
      'claude-opus-5-5',
    );
  });

  it('필수 키가 채워지면 각 제공자가 그대로 통과한다', () => {
    expect(
      parseWorkerEnv({
        ...baseWorker,
        LLM_PROVIDER: 'anthropic',
        ANTHROPIC_API_KEY: 'sk-ant-example-key',
      }).LLM_PROVIDER,
    ).toBe('anthropic');
    expect(
      parseWorkerEnv({
        ...baseWorker,
        LLM_PROVIDER: 'openai',
        OPENAI_API_KEY: 'sk-example-openai-key-0000',
        OPENAI_MODEL: 'some-model',
      }).LLM_PROVIDER,
    ).toBe('openai');
    expect(
      parseWorkerEnv({ ...baseWorker, LLM_PROVIDER: 'ollama', OLLAMA_MODEL: 'llama' }).LLM_PROVIDER,
    ).toBe('ollama');
  });

  it('제공자가 none 이면 LLM 키가 없어도 통과한다', () => {
    expect(parseWorkerEnv({ ...baseWorker, LLM_PROVIDER: 'none' }).LLM_PROVIDER).toBe('none');
  });

  it('알 수 없는 제공자 값은 거부한다', () => {
    expect(() => parseWorkerEnv({ ...baseWorker, LLM_PROVIDER: 'gpt-x' })).toThrow(ConfigError);
  });

  it('mock 은 NODE_ENV=test 또는 ALLOW_MOCK_LLM 일 때만 허용한다', () => {
    const msg = configErrorMessage(() => parseWorkerEnv({ ...baseWorker, LLM_PROVIDER: 'mock' }));
    expect(msg).toContain('LLM_PROVIDER');
    expect(
      parseWorkerEnv({ ...baseWorker, LLM_PROVIDER: 'mock', NODE_ENV: 'test' }).LLM_PROVIDER,
    ).toBe('mock');
    expect(
      parseWorkerEnv({ ...baseWorker, LLM_PROVIDER: 'mock', ALLOW_MOCK_LLM: '1' }).LLM_PROVIDER,
    ).toBe('mock');
    // production 에서는 ALLOW_MOCK_LLM 없이 거부
    expect(() =>
      parseWorkerEnv({ ...baseWorker, LLM_PROVIDER: 'mock', NODE_ENV: 'production' }),
    ).toThrow(ConfigError);
  });
});

describe('APP_ENCRYPTION_KEY (M3, LS6)', () => {
  const B64 = Buffer.alloc(32, 0x41).toString('base64'); // 44자, 합성 값
  const HEX = Buffer.alloc(32, 0x42).toString('hex'); // 64자, 합성 값

  it('웹·워커 스키마에만 있고 공통 스키마에는 없다', () => {
    expect(Object.keys(webEnvSchema.shape)).toContain('APP_ENCRYPTION_KEY');
    expect(Object.keys(workerEnvSchema.shape)).toContain('APP_ENCRYPTION_KEY');
    expect(Object.keys(commonEnvSchema.shape)).not.toContain('APP_ENCRYPTION_KEY');
  });

  it('웹 스키마에 새로 추가된 비밀은 APP_ENCRYPTION_KEY 뿐이다 (다른 외부 서비스 키는 여전히 없음)', () => {
    const keys = Object.keys(webEnvSchema.shape);
    for (const forbidden of [
      'OPENDART_API_KEY',
      'ANTHROPIC_API_KEY',
      'OPENAI_API_KEY',
      'SLACK_WEBHOOK_URL',
    ]) {
      expect(keys).not.toContain(forbidden);
    }
    const extra = keys.filter((k) => !Object.keys(commonEnvSchema.shape).includes(k)).sort();
    // ADR-034: 요청 상한 env 두 개가 웹 전용 키로 추가되었다 (정수 설정값이며 비밀이 아님)
    expect(extra).toEqual([
      'ADMIN_MUTATION_RATE_LIMIT_PER_MIN',
      'ADMIN_PASSWORD_HASH',
      'ADMIN_USERNAME',
      'APP_ENCRYPTION_KEY',
      'LLM_CONNECTION_TEST_RATE_LIMIT_PER_HOUR',
      'SESSION_SECRET',
      'SESSION_TTL_HOURS',
      'TRUSTED_PROXY_HOPS',
    ]);
  });

  it('미설정·빈 값이어도 웹과 워커가 기동한다 (키 저장만 412)', () => {
    expect(parseWebEnv(baseWeb).APP_ENCRYPTION_KEY).toBeUndefined();
    expect(parseWorkerEnv(baseWorker).APP_ENCRYPTION_KEY).toBeUndefined();
    expect(parseWebEnv({ ...baseWeb, APP_ENCRYPTION_KEY: '' }).APP_ENCRYPTION_KEY).toBeUndefined();
    expect(
      parseWorkerEnv({ ...baseWorker, APP_ENCRYPTION_KEY: '   ' }).APP_ENCRYPTION_KEY,
    ).toBeUndefined();
  });

  it('base64(44자)와 hex(64자) 형식을 받아들인다', () => {
    expect(parseWebEnv({ ...baseWeb, APP_ENCRYPTION_KEY: B64 }).APP_ENCRYPTION_KEY).toBe(B64);
    expect(parseWorkerEnv({ ...baseWorker, APP_ENCRYPTION_KEY: HEX }).APP_ENCRYPTION_KEY).toBe(HEX);
  });

  it.each([
    ['짧은 값', 'too-short'],
    ['base64 길이 부족', Buffer.alloc(16, 1).toString('base64')],
    ['hex 63자', 'a'.repeat(63)],
    ['hex 65자', 'a'.repeat(65)],
    ['base64 패딩 없음', Buffer.alloc(32, 0x41).toString('base64').slice(0, 43)],
    ['허용되지 않는 문자', `${'!'.repeat(43)}=`],
    ['64자 비 hex', 'z'.repeat(64)],
  ])(
    '형식 오류는 기동 오류이고 변수 이름만 담고 값은 담지 않는다 (웹·워커 공통): %s',
    (_n, bad) => {
      for (const parse of [
        () => parseWebEnv({ ...baseWeb, APP_ENCRYPTION_KEY: bad }),
        () => parseWorkerEnv({ ...baseWorker, APP_ENCRYPTION_KEY: bad }),
      ]) {
        const msg = configErrorMessage(parse);
        expect(msg).toContain('APP_ENCRYPTION_KEY');
        expect(msg).not.toContain(bad);
      }
    },
  );

  it('파싱 후 값이 로거 마스킹 대상으로 등록된다 (웹·워커)', () => {
    parseWebEnv({ ...baseWeb, APP_ENCRYPTION_KEY: B64 });
    expect(maskString(`key=${B64}`)).toBe(`key=${MASK}`);
    clearRegisteredSecrets();
    expect(maskString(`key=${HEX}`)).toBe(`key=${HEX}`);
    parseWorkerEnv({ ...baseWorker, APP_ENCRYPTION_KEY: HEX });
    expect(maskString(`key=${HEX}`)).toBe(`key=${MASK}`);
  });
});

describe('오류 메시지는 키 이름만 담고 값은 담지 않는다 (AC30)', () => {
  it('잘못된 OPENDART_API_KEY 값이 메시지에 나타나지 않는다', () => {
    const badKey = 'leaky-invalid-key-value-123';
    const msg = configErrorMessage(() =>
      parseWorkerEnv({ ...baseCommon, OPENDART_API_KEY: badKey }),
    );
    expect(msg).toContain('OPENDART_API_KEY');
    expect(msg).not.toContain(badKey);
  });

  it('잘못된 DATABASE_URL 의 비밀번호가 메시지에 나타나지 않는다', () => {
    const msg = configErrorMessage(() =>
      parseWorkerEnv({
        DATABASE_URL: 'mysql://dart:pw-do-not-leak@host/db',
        OPENDART_API_KEY: DART_KEY,
      }),
    );
    expect(msg).toContain('DATABASE_URL');
    expect(msg).not.toContain('pw-do-not-leak');
  });

  it('잘못된 SESSION_SECRET / ADMIN_PASSWORD_HASH 값이 메시지에 나타나지 않는다', () => {
    const msg = configErrorMessage(() =>
      parseWebEnv({
        ...baseWeb,
        SESSION_SECRET: 'tiny-secret-value',
        ADMIN_PASSWORD_HASH: 'plainpw-123',
      }),
    );
    expect(msg).toContain('SESSION_SECRET');
    expect(msg).toContain('ADMIN_PASSWORD_HASH');
    expect(msg).not.toContain('tiny-secret-value');
    expect(msg).not.toContain('plainpw-123');
  });

  it('잘못된 Slack 웹훅 URL 값이 메시지에 나타나지 않는다', () => {
    const hook = 'http://hooks.slack.com/services/EXAMPLE/EXAMPLE/example-webhook-secret';
    const msg = configErrorMessage(() =>
      parseWorkerEnv({ ...baseWorker, SLACK_WEBHOOK_URL: hook }),
    );
    expect(msg).toContain('SLACK_WEBHOOK_URL');
    expect(msg).not.toContain('example-webhook-secret');
  });
});

describe('OPENDART_BASE_URL: https 또는 loopback http 만 허용 (H14, ADR-034)', () => {
  const parse = (url: string) => parseWorkerEnv({ ...baseWorker, OPENDART_BASE_URL: url });

  it.each([
    'https://opendart.fss.or.kr/api',
    'https://opendart.test/api',
    'http://127.0.0.1:9/api',
    'http://127.0.0.1/api',
    'http://localhost:1/api',
    'http://[::1]:1/api',
  ])('%s → 허용', (url) => {
    expect(parse(url).OPENDART_BASE_URL).toBe(url);
  });

  it.each([
    'http://opendart.fss.or.kr/api',
    'http://opendart.test/api',
    'http://10.0.0.5/api',
    'http://192.168.0.10:8080/api',
    'http://localhost.evil.example/api', // 호스트 이름에 localhost 가 들어가도 loopback 이 아님
    'http://127.0.0.1.evil.example/api',
    'http://0.0.0.0/api',
    'ftp://opendart.fss.or.kr/api',
    'not-a-url',
    'opendart.fss.or.kr/api', // 스킴 없음
    'http://', // 호스트 없음
  ])('%s → 거부 (키 이름만 담은 ConfigError)', (url) => {
    const msg = configErrorMessage(() => parse(url));
    expect(msg).toContain('OPENDART_BASE_URL');
  });

  it('http 거부 메시지는 https 와 loopback 예외를 안내하고 값은 담지 않는다', () => {
    const msg = configErrorMessage(() => parse('http://opendart.fss.or.kr/api'));
    expect(msg).toContain('https URL 이어야 합니다');
    expect(msg).toContain('localhost/127.0.0.1/[::1]');
    expect(msg).not.toContain('opendart.fss.or.kr');
  });

  it('빈 값은 기본값(https)을 쓴다', () => {
    expect(parse('').OPENDART_BASE_URL).toBe('https://opendart.fss.or.kr/api');
  });
});

describe('요청 상한 env (H5/H6, ADR-034): 웹 스키마', () => {
  it('기본값은 관리자 변경 분당 60, 연결 테스트 제공자별 시간당 10', () => {
    const env = parseWebEnv(baseWeb);
    expect(env.ADMIN_MUTATION_RATE_LIMIT_PER_MIN).toBe(60);
    expect(env.LLM_CONNECTION_TEST_RATE_LIMIT_PER_HOUR).toBe(10);
  });

  it('1~100000 정수만 허용하고 문자열 숫자를 변환한다. 빈 값은 기본값', () => {
    const env = parseWebEnv({
      ...baseWeb,
      ADMIN_MUTATION_RATE_LIMIT_PER_MIN: '1',
      LLM_CONNECTION_TEST_RATE_LIMIT_PER_HOUR: '100000',
    });
    expect(env).toMatchObject({
      ADMIN_MUTATION_RATE_LIMIT_PER_MIN: 1,
      LLM_CONNECTION_TEST_RATE_LIMIT_PER_HOUR: 100000,
    });
    expect(
      parseWebEnv({ ...baseWeb, ADMIN_MUTATION_RATE_LIMIT_PER_MIN: '' })
        .ADMIN_MUTATION_RATE_LIMIT_PER_MIN,
    ).toBe(60);
    for (const key of [
      'ADMIN_MUTATION_RATE_LIMIT_PER_MIN',
      'LLM_CONNECTION_TEST_RATE_LIMIT_PER_HOUR',
    ]) {
      for (const bad of ['0', '-1', '100001', '1.5', 'abc']) {
        const msg = configErrorMessage(() => parseWebEnv({ ...baseWeb, [key]: bad }));
        expect(msg, `${key}=${bad}`).toContain(key);
      }
    }
  });

  it('요청 상한 키는 웹 스키마에만 있다', () => {
    expect(Object.keys(webEnvSchema.shape)).toEqual(
      expect.arrayContaining([
        'ADMIN_MUTATION_RATE_LIMIT_PER_MIN',
        'LLM_CONNECTION_TEST_RATE_LIMIT_PER_HOUR',
      ]),
    );
    expect(Object.keys(workerEnvSchema.shape)).not.toContain('ADMIN_MUTATION_RATE_LIMIT_PER_MIN');
    expect(Object.keys(commonEnvSchema.shape)).not.toContain(
      'LLM_CONNECTION_TEST_RATE_LIMIT_PER_HOUR',
    );
  });
});

describe('워커 스키마: WORKER_HEARTBEAT_FILE (#120)', () => {
  it('설정하지 않으면 undefined (개발 환경 기본, 파일을 쓰지 않는다)', () => {
    expect(parseWorkerEnv(baseWorker).WORKER_HEARTBEAT_FILE).toBeUndefined();
  });

  it('빈 문자열도 undefined 로 본다', () => {
    expect(parseWorkerEnv({ ...baseWorker, WORKER_HEARTBEAT_FILE: '' }).WORKER_HEARTBEAT_FILE).toBe(
      undefined,
    );
  });

  it('절대 경로는 그대로 받는다', () => {
    expect(
      parseWorkerEnv({ ...baseWorker, WORKER_HEARTBEAT_FILE: '/tmp/dart-worker-heartbeat' })
        .WORKER_HEARTBEAT_FILE,
    ).toBe('/tmp/dart-worker-heartbeat');
  });

  it.each(['tmp/x', './hb', 'hb', '~/hb'])('상대 경로 %j 는 거부하고 키 이름을 알려준다', (bad) => {
    const msg = configErrorMessage(() =>
      parseWorkerEnv({ ...baseWorker, WORKER_HEARTBEAT_FILE: bad }),
    );
    expect(msg).toContain('WORKER_HEARTBEAT_FILE');
    expect(msg).toContain('절대 경로');
  });

  it('워커 스키마에만 있고 웹·공통 스키마에는 없다', () => {
    expect(Object.keys(workerEnvSchema.shape)).toContain('WORKER_HEARTBEAT_FILE');
    expect(Object.keys(webEnvSchema.shape)).not.toContain('WORKER_HEARTBEAT_FILE');
    expect(Object.keys(commonEnvSchema.shape)).not.toContain('WORKER_HEARTBEAT_FILE');
  });
});

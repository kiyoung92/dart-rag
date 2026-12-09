// 로거 비밀값 마스킹 (AC30 기반 작업)
import { afterEach, describe, expect, it } from 'vitest';
import {
  MASK,
  clearRegisteredSecrets,
  createLogger,
  isSensitiveKey,
  maskString,
  maskValue,
  registerSecret,
  type LogLevel,
} from '@/core/shared/logger';

const KEY = 'exampleDartApiKey33333333333333333333333'; // 40자 가짜 인증키

afterEach(() => clearRegisteredSecrets());

describe('maskString 패턴 마스킹', () => {
  it('URL 의 crtfc_key 값을 가린다 (다른 파라미터는 유지)', () => {
    const out = maskString(
      `GET https://opendart.fss.or.kr/api/list.json?crtfc_key=${KEY}&corp_code=00126380&page_no=1`,
    );
    expect(out).not.toContain(KEY);
    expect(out).toContain(`crtfc_key=${MASK}&corp_code=00126380&page_no=1`);
  });

  it('crtfc_key 가 쿼리 끝에 있거나 대문자여도 가린다', () => {
    expect(maskString(`?CRTFC_KEY=${KEY}`)).not.toContain(KEY);
    expect(maskString(`?a=1&crtfc_key=${KEY}`)).toBe(`?a=1&crtfc_key=${MASK}`);
  });

  it('Anthropic(sk-ant-) 키를 가린다', () => {
    const k = 'sk-ant-example-key-1111111111111111111111';
    const out = maskString(`요청 실패 key=${k} status=401`);
    expect(out).not.toContain(k);
    expect(out).toContain('status=401');
  });

  it('OpenAI(sk-) 키를 가린다', () => {
    const k = 'sk-proj-example-key-1111111111111111111';
    expect(maskString(`using ${k}`)).not.toContain(k);
  });

  it('너무 짧은 sk- 문자열은 건드리지 않는다 (오탐 방지)', () => {
    expect(maskString('task-list sk-short')).toBe('task-list sk-short');
  });

  it('Bearer 토큰을 가리되 스킴은 남긴다', () => {
    const out = maskString('Authorization header: Bearer abcdef1234567890.xyz-TOKEN');
    expect(out).not.toContain('abcdef1234567890');
    expect(out).toContain(`Bearer ${MASK}`);
  });

  it('Slack 웹훅 URL 전체를 가린다', () => {
    const hook = 'https://hooks.slack.com/services/EXAMPLE/EXAMPLE/example-webhook-secret';
    const out = maskString(`전송 실패: POST ${hook} -> 404`);
    expect(out).not.toContain('example-webhook-secret');
    expect(out).not.toContain('/services/EXAMPLE');
    expect(out).toContain('https://hooks.slack.com/***');
    expect(out).toContain('-> 404');
  });

  it('접속 문자열의 비밀번호를 가린다 (사용자·호스트는 유지)', () => {
    const out = maskString(
      'connect ECONNREFUSED postgres://dart:s3cr3tPw@localhost:54339/dart_api',
    );
    expect(out).not.toContain('s3cr3tPw');
    expect(out).toContain(`postgres://dart:${MASK}@localhost:54339/dart_api`);
  });

  it('scrypt 비밀번호 해시를 가린다', () => {
    const h = `scrypt:131072:8:1:${'A'.repeat(22)}:${'B'.repeat(86)}`;
    expect(maskString(`ADMIN_PASSWORD_HASH=${h}`)).not.toContain('BBBBBBBB');
  });

  it('비밀이 없는 평범한 문자열은 그대로 둔다', () => {
    const s = '공시 수집 완료: corp_code=00126380 items=12';
    expect(maskString(s)).toBe(s);
  });
});

describe('등록된 비밀값 마스킹', () => {
  it('등록한 값은 어떤 문맥에서든 가린다', () => {
    registerSecret(KEY);
    const out = maskString(`임의 문맥 ${KEY} 끝 / 또 ${KEY}`);
    expect(out).not.toContain(KEY);
    expect(out.split(MASK)).toHaveLength(3);
  });

  it('URL 인코딩된 형태도 함께 가린다', () => {
    const secret = 'pa ss/word+123?&=xyz';
    registerSecret(secret);
    const encoded = encodeURIComponent(secret);
    expect(encoded).not.toBe(secret);
    expect(maskString(`q=${encoded}`)).toBe(`q=${MASK}`);
    expect(maskString(`raw ${secret} raw`)).toBe(`raw ${MASK} raw`);
  });

  it('4자 미만이거나 빈 값은 등록하지 않는다', () => {
    registerSecret('abc');
    registerSecret('');
    registerSecret(undefined);
    registerSecret(null);
    expect(maskString('abc abc')).toBe('abc abc');
  });

  it('clearRegisteredSecrets 이후에는 더 이상 가리지 않는다', () => {
    registerSecret('plain-registered-secret');
    clearRegisteredSecrets();
    expect(maskString('plain-registered-secret')).toBe('plain-registered-secret');
  });
});

describe('maskValue 구조 마스킹', () => {
  it('민감한 필드명의 값은 통째로 가린다', () => {
    const out = maskValue({
      OPENDART_API_KEY: 'example-key',
      crtfc_key: 'k',
      apiKey: 'x1',
      slackWebhookUrl: 'https://example.com/hook',
      sessionToken: 'tok',
      password: 'pw',
      Authorization: 'Basic zzz',
      cookie: 'sid=1',
      user: 'alice',
    }) as Record<string, unknown>;
    for (const k of [
      'OPENDART_API_KEY',
      'crtfc_key',
      'apiKey',
      'slackWebhookUrl',
      'sessionToken',
      'password',
      'Authorization',
      'cookie',
    ]) {
      expect(out[k]).toBe(MASK);
    }
    expect(out.user).toBe('alice');
  });

  it('중첩 객체·배열 안의 문자열도 가린다 (패턴 + 등록된 비밀값)', () => {
    // 문맥 없는 원문 키는 등록된 비밀값으로만 가릴 수 있다
    registerSecret(KEY);
    const out = maskValue({
      request: { url: `https://x/api?crtfc_key=${KEY}`, attempts: [`retry ${KEY}`] },
    });
    expect(JSON.stringify(out)).not.toContain(KEY);
  });

  it('순환 참조와 bigint/Date/URL 을 안전하게 직렬화한다', () => {
    const a: Record<string, unknown> = { n: 1n, d: new Date('2026-01-02T03:04:05Z') };
    a.self = a;
    a.u = new URL(`https://x/api?crtfc_key=${KEY}`);
    const out = maskValue(a) as Record<string, unknown>;
    expect(out.self).toBe('[circular]');
    expect(out.n).toBe('1');
    expect(out.d).toBe('2026-01-02T03:04:05.000Z');
    expect(String(out.u)).not.toContain(KEY);
  });
});

describe('토큰 필드명 판정 (isSensitiveKey)', () => {
  it.each([
    'token',
    'accessToken',
    'sessionToken',
    'refresh_token',
    'id_token',
    'x-auth-token',
    'csrftoken',
    'slackBotToken',
  ])('%s 는 민감 필드로 가린다', (key) => {
    expect(isSensitiveKey(key)).toBe(true);
    expect((maskValue({ [key]: 'value-123' }) as Record<string, unknown>)[key]).toBe(MASK);
  });

  it.each(['input_tokens', 'output_tokens', 'maxOutputTokens', 'inputTokens', 'tokenCount'])(
    '%s (LLM 토큰 수 등 통계)는 가리지 않는다',
    (key) => {
      expect(isSensitiveKey(key)).toBe(false);
      expect((maskValue({ [key]: 1234 }) as Record<string, unknown>)[key]).toBe(1234);
    },
  );

  it('기존 민감 필드명 규칙(apiKey, password, webhook 등)은 유지된다', () => {
    for (const key of [
      'apiKey',
      'OPENDART_API_KEY',
      'password',
      'slackWebhookUrl',
      'Authorization',
    ]) {
      expect(isSensitiveKey(key)).toBe(true);
    }
    expect(isSensitiveKey('corp_code')).toBe(false);
    expect(isSensitiveKey('queue')).toBe(false);
  });

  it('LLM 호출 로그의 토큰 수는 보존되고 토큰 값만 가려진다', () => {
    const out = maskValue({ input_tokens: 10, output_tokens: 20, accessToken: 'abc' }) as Record<
      string,
      unknown
    >;
    expect(out).toEqual({ input_tokens: 10, output_tokens: 20, accessToken: MASK });
  });
});

describe('오류 직렬화 마스킹', () => {
  it('Error 의 message/stack/cause 에서 키를 가린다', () => {
    const cause = new Error(`inner https://opendart.fss.or.kr/api/x.json?crtfc_key=${KEY}`);
    const err = new Error(`fetch failed crtfc_key=${KEY}`, { cause });
    const out = maskValue(err) as Record<string, unknown>;
    const json = JSON.stringify(out);
    expect(json).not.toContain(KEY);
    expect(out.name).toBe('Error');
    expect(String(out.message)).toContain(`crtfc_key=${MASK}`);
    expect((out.cause as Record<string, unknown>).message).toContain(MASK);
  });

  it('등록된 비밀값이 오류 메시지에 들어 있어도 가린다', () => {
    registerSecret(KEY);
    const out = maskValue(new Error(`키 ${KEY} 가 거부되었습니다`)) as { message: string };
    expect(out.message).not.toContain(KEY);
  });
});

describe('createLogger 출력', () => {
  function capture() {
    const lines: Array<{ level: LogLevel; record: Record<string, unknown>; raw: string }> = [];
    const logger = createLogger({
      level: 'debug',
      now: () => new Date('2026-03-02T00:00:00.000Z'),
      sink: (level, raw) => lines.push({ level, record: JSON.parse(raw), raw }),
    });
    return { logger, lines };
  }

  it('JSON 한 줄에 level/time/msg 를 담고 필드를 가린다', () => {
    const { logger, lines } = capture();
    logger.info('요청', { url: `https://x?crtfc_key=${KEY}`, count: 3 });
    expect(lines).toHaveLength(1);
    const { record, raw } = lines[0]!;
    expect(record).toMatchObject({
      level: 'info',
      time: '2026-03-02T00:00:00.000Z',
      msg: '요청',
      count: 3,
    });
    expect(raw).not.toContain(KEY);
  });

  it('err 필드로 전달된 Error 에서도 키가 새지 않는다 (AC30)', () => {
    const { logger, lines } = capture();
    registerSecret(KEY);
    logger.error('호출 실패', {
      err: new Error(`GET https://opendart.fss.or.kr/api/list.json?crtfc_key=${KEY} failed`),
    });
    expect(lines[0]!.raw).not.toContain(KEY);
    expect(lines[0]!.raw).toContain(`crtfc_key=${MASK}`);
  });

  it('msg 에 직접 섞인 비밀값도 가린다', () => {
    const { logger, lines } = capture();
    logger.warn(`Slack 실패 https://hooks.slack.com/services/EXAMPLE/EXAMPLE/example-webhook`);
    expect(lines[0]!.raw).not.toContain('example-webhook');
  });

  it('child 로거의 고정 필드(bindings)도 가린다', () => {
    const { logger, lines } = capture();
    logger.child({ api_key: 'zzzz-secret', job: 7 }).info('x');
    expect(lines[0]!.record.api_key).toBe(MASK);
    expect(lines[0]!.record.job).toBe(7);
  });

  it('최소 레벨 미만은 출력하지 않는다', () => {
    const lines: string[] = [];
    const logger = createLogger({ level: 'warn', sink: (_l, raw) => lines.push(raw) });
    logger.info('무시');
    logger.warn('출력');
    expect(lines).toHaveLength(1);
  });

  it('직렬화 불가 필드가 있어도 예외 없이 msg 만 기록한다', () => {
    const { logger, lines } = capture();
    const bad = {
      toJSON: () => {
        throw new Error('boom');
      },
    };
    expect(() => logger.info('특수', { bad })).not.toThrow();
    expect(lines).toHaveLength(1);
  });
});

describe('암호화 키 필드 마스킹 (M3, LS8)', () => {
  it.each([
    'APP_ENCRYPTION_KEY',
    'encryptionKey',
    'encryption_key',
    'encryption-key',
    'EncryptionKey',
  ])('%s 필드의 값은 통째로 가린다', (key) => {
    expect(isSensitiveKey(key)).toBe(true);
    expect((maskValue({ [key]: 'whatever-value-123' }) as Record<string, unknown>)[key]).toBe(MASK);
  });

  it('중첩 객체 안의 encryptionKey 도 가린다', () => {
    const out = maskValue({
      deps: { encryptionKeyRaw: 'raw-b64-value', ollamaBaseUrl: 'http://x' },
    });
    expect(JSON.stringify(out)).not.toContain('raw-b64-value');
    expect(JSON.stringify(out)).toContain('http://x');
  });

  it('암호화와 무관한 LLM 필드명(model, provider, keySource)은 가리지 않는다', () => {
    for (const key of ['model', 'provider', 'keySource', 'errorCode', 'latencyMs', 'keyId']) {
      expect(isSensitiveKey(key), key).toBe(false);
    }
  });

  it('Anthropic/OpenAI 벤더 키와 등록된 키 원문을 로그 문자열에서 가린다', () => {
    const plain = 'example-plain-key-0000001234567890';
    registerSecret(plain);
    const out = maskString(
      `401 invalid key ${plain} / sk-ant-example-key-0000000000000000000000 / sk-proj-example-key-000000000000000000000`,
    );
    expect(out).not.toContain(plain);
    expect(out).not.toContain('example-key-0000');
  });
});

// 로거 비밀값 마스킹 (AC30 기반 작업)
import { afterEach, describe, expect, it } from 'vitest';
import {
  DB_ERROR_REDACTED_MESSAGE,
  MASK,
  clearRegisteredSecrets,
  createLogger,
  isDbError,
  isSensitiveKey,
  maskString,
  maskValue,
  redactDbError,
  registerSecret,
  type LogLevel,
} from '@/core/shared/logger';
import { DrizzleQueryError } from 'drizzle-orm/errors';
import { DatabaseError, SECRET_TEXT, drizzleUniqueViolation } from '../../support/db-errors';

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

// P2-M5 (PD-54, ADR-079, M5-9): DB 오류는 쿼리·매개변수·pg 메시지를 버리고 이름·SQLSTATE·제약/테이블 이름만 남긴다
describe('DB 오류 가리기 (isDbError·redactDbError·maskValue)', () => {
  it('DrizzleQueryError(23505): 질문 텍스트·쿼리·스택이 JSON 에 없고 SQLSTATE·제약·테이블은 남는다', () => {
    const err = drizzleUniqueViolation();
    // 전제: 원본 오류에는 값이 실제로 들어 있다 (가리기가 의미가 있다)
    expect(err.message).toContain(SECRET_TEXT);
    expect(err.message).toContain('INSERT');
    const out = maskValue(err);
    expect(out).toEqual({
      name: 'DrizzleQueryError',
      message: DB_ERROR_REDACTED_MESSAGE,
      code: '23505',
      constraint: 'qa_question_pending_uq',
      table: 'qa_question',
    });
    const json = JSON.stringify(out);
    expect(json).not.toContain('비밀');
    expect(json).not.toContain('INSERT');
    expect(json).not.toContain('Failed query');
    expect(json).not.toContain('params');
    expect(json).not.toContain('stack');
    expect(json).not.toContain('Key (');
  });

  it('pg DatabaseError 모양(22P02, message 에 입력값)은 이름·코드만 남기고 값은 가린다', () => {
    const err = new DatabaseError(`invalid input syntax for type integer: "${SECRET_TEXT}"`, {
      code: '22P02',
      where: `unnamed portal parameter $1 = '${SECRET_TEXT}'`,
    });
    expect(isDbError(err)).toBe(true);
    const out = maskValue(err);
    expect(out).toEqual({
      name: 'DatabaseError',
      message: DB_ERROR_REDACTED_MESSAGE,
      code: '22P02',
    });
    expect(JSON.stringify(out)).not.toContain('비밀');
  });

  it('SQLSTATE 는 cause 에서도 찾고, 없으면 null 이다', () => {
    const withCause = new DrizzleQueryError(
      'SELECT $1',
      ['x'],
      new DatabaseError('m', { code: '40001' }),
    );
    expect(redactDbError(withCause).code).toBe('40001');
    const noCause = new DrizzleQueryError('SELECT $1', ['비밀값']);
    const r = redactDbError(noCause);
    expect(r).toEqual({
      name: 'DrizzleQueryError',
      message: DB_ERROR_REDACTED_MESSAGE,
      code: null,
    });
    expect(JSON.stringify(r)).not.toContain('비밀값');
  });

  // P2-M5 리뷰 F2: SQLSTATE 가 없을 때만 cause 의 이름·Node 오류 코드를 남긴다 (메시지는 어떤 경우에도 버린다)
  it('SQLSTATE 없이 cause.code 가 ECONNREFUSED 면 causeName·causeCode 가 남고 cause 메시지는 JSON 에 없다', () => {
    const cause = Object.assign(new Error(`connect ECONNREFUSED 10.0.0.5:5432 ${SECRET_TEXT}`), {
      code: 'ECONNREFUSED',
    });
    const err = new DrizzleQueryError('SELECT $1', [SECRET_TEXT], cause);
    const expected = {
      name: 'DrizzleQueryError',
      message: DB_ERROR_REDACTED_MESSAGE,
      code: null,
      causeName: 'Error',
      causeCode: 'ECONNREFUSED',
    };
    expect(redactDbError(err)).toEqual(expected);
    const out = maskValue(err);
    expect(out).toEqual(expected);
    const json = JSON.stringify(out);
    expect(json).not.toContain('10.0.0.5');
    expect(json).not.toContain('connect ');
    expect(json).not.toContain('비밀');
  });

  it('cause 에 code 가 없으면 causeName 만 남고 causeCode 키는 없다', () => {
    const err = new DrizzleQueryError('SELECT $1', ['x'], new Error('timeout 비밀'));
    const r = redactDbError(err);
    expect(r).toEqual({
      name: 'DrizzleQueryError',
      message: DB_ERROR_REDACTED_MESSAGE,
      code: null,
      causeName: 'Error',
    });
    expect('causeCode' in r).toBe(false);
    expect(JSON.stringify(maskValue(err))).not.toContain('비밀');
  });

  it('SQLSTATE 가 있으면 causeName·causeCode 키가 아예 없다 (예전 출력과 같다)', () => {
    const r = redactDbError(drizzleUniqueViolation());
    expect(Object.keys(r).sort()).toEqual(['code', 'constraint', 'message', 'name', 'table']);
    const withNodeCode = new DrizzleQueryError(
      'SELECT 1',
      [],
      Object.assign(new DatabaseError('m', { code: '40001' }), { cause: { code: 'ECONNRESET' } }),
    );
    expect(redactDbError(withNodeCode)).toEqual({
      name: 'DrizzleQueryError',
      message: DB_ERROR_REDACTED_MESSAGE,
      code: '40001',
    });
  });

  it('cause 가 없거나 객체가 아니면 causeName·causeCode 키가 없다', () => {
    expect(Object.keys(redactDbError(new DrizzleQueryError('SELECT 1', []))).sort()).toEqual([
      'code',
      'message',
      'name',
    ]);
    const stringCause = new DrizzleQueryError('SELECT 1', [], 'ECONNREFUSED' as unknown as Error);
    expect('causeName' in redactDbError(stringCause)).toBe(false);
    expect('causeCode' in redactDbError(stringCause)).toBe(false);
  });

  it('Node 오류 코드 모양이 아닌 cause.code 는 버린다 (E 로 시작하지 않음·소문자·너무 짧거나 김·공백·한글)', () => {
    for (const code of [
      '비밀 질문 텍스트',
      'econnrefused',
      'XYZ12',
      'XYZ',
      'E',
      'E1',
      `E${'A'.repeat(40)}`,
      'ERR X',
      'E-X-Y',
    ]) {
      const err = new DrizzleQueryError('SELECT 1', [], Object.assign(new Error('m'), { code }));
      // 5자 SQLSTATE 모양(XYZ12)은 SQLSTATE 로 해석된다. 그 밖은 causeCode 가 없다
      const r = redactDbError(err);
      expect(r.causeCode, `code=${code}`).toBeUndefined();
    }
    expect(
      redactDbError(
        new DrizzleQueryError('SELECT 1', [], Object.assign(new Error('m'), { code: 5 })),
      ).causeCode,
    ).toBeUndefined();
  });

  it('cause 의 이름이 식별자 모양이 아니면 causeName 은 버린다', () => {
    const cause = Object.assign(new Error('m'), { name: '비밀 이름' });
    Object.defineProperty(cause, 'constructor', { value: { name: '비밀 이름 값' } });
    const r = redactDbError(new DrizzleQueryError('SELECT 1', [], cause));
    expect(r.causeName).toBeUndefined();
    expect(JSON.stringify(r)).not.toContain('비밀');
  });

  it('식별자 모양이 아닌 constraint·table 은 버린다 (값이 섞여 들어오는 경우 방어)', () => {
    const err = new DatabaseError('m', {
      code: '23505',
      constraint: 'Key (x)=(비밀)',
      table: 'a b; DROP TABLE x',
    });
    expect(redactDbError(err)).toEqual({
      name: 'DatabaseError',
      message: DB_ERROR_REDACTED_MESSAGE,
      code: '23505',
    });
  });

  it('덕 타이핑: query 문자열 + params 를 가진 오류와 DatabaseError(5자 SQLSTATE)는 DB 오류, 그 밖은 아니다', () => {
    const duck = Object.assign(new Error('Failed query: SELECT ... params: 비밀'), {
      query: 'SELECT 1',
      params: ['비밀'],
    });
    expect(isDbError(duck)).toBe(true);
    expect(isDbError(new DatabaseError('m', { code: '23505' }))).toBe(true);
    // SQLSTATE 모양이 아닌 코드(네트워크 오류 등)와 평범한 오류, 값이 아닌 입력
    expect(isDbError(new DatabaseError('m', { code: 'ECONNRESET' }))).toBe(false);
    expect(isDbError(new DatabaseError('m'))).toBe(false);
    expect(isDbError(new Error('x'))).toBe(false);
    expect(isDbError(Object.assign(new Error('x'), { query: 5, params: [] }))).toBe(false);
    expect(isDbError(null)).toBe(false);
    expect(isDbError('Failed query')).toBe(false);
    expect(isDbError(undefined)).toBe(false);
  });

  it('중첩된 DB 오류(객체 필드·cause)도 가린다', () => {
    const wrapped = new Error('작업 실패', { cause: drizzleUniqueViolation() });
    const out = maskValue({ err: wrapped, nested: [drizzleUniqueViolation()] });
    const json = JSON.stringify(out);
    expect(json).not.toContain('비밀');
    expect(json).not.toContain('INSERT');
    expect(json).toContain('23505');
    expect(json).toContain('작업 실패'); // 감싼 일반 오류의 메시지는 그대로
  });

  it('createLogger 로 남겨도 줄 전체에 매개변수·쿼리가 없다', () => {
    const lines: string[] = [];
    const logger = createLogger({
      level: 'debug',
      now: () => new Date('2026-03-02T00:00:00.000Z'),
      sink: (_l, raw) => lines.push(raw),
    });
    logger.error('http.unhandled_error', { err: drizzleUniqueViolation() });
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain('비밀');
    expect(lines[0]).not.toContain('INSERT');
    expect(lines[0]).toContain('"code":"23505"');
    expect(lines[0]).toContain('qa_question_pending_uq');
  });

  it('회귀: DB 오류가 아닌 Error 는 예전 그대로 name/message/stack/code/cause 를 푼다', () => {
    const cause = new Error('inner');
    const err = Object.assign(new TypeError('나쁜 값 abc', { cause }), { code: 'ERR_X' });
    const out = maskValue(err) as Record<string, unknown>;
    expect(out.name).toBe('TypeError');
    expect(out.message).toBe('나쁜 값 abc');
    expect(out.code).toBe('ERR_X');
    expect(typeof out.stack).toBe('string');
    expect((out.cause as Record<string, unknown>).message).toBe('inner');
  });
});

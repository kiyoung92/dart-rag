// M4-4 / M4-5 (AC33): Slack 전송 결과 분류표와 1회 POST 동작 — 주입 fetch 만 사용한다 (실제 네트워크 없음)
// 재시도 가능(408/429/5xx/3xx/요청 전 연결 오류) / 영구 실패(그 밖의 4xx) / 결과 불명(요청 후 시간 초과·중단·알 수 없는 오류).
import { describe, expect, it } from 'vitest';
import {
  SLACK_PRE_SEND_ERROR_CODES,
  SLACK_RESPONSE_MAX_BYTES,
  SLACK_RETRY_AFTER_MAX_MS,
  classifySlackError,
  classifySlackResponse,
  isPreSendErrorCode,
  parseRetryAfterMs,
  sendSlackMessage,
} from '@/core/notifications/slack-sender';

const NOW = new Date('2026-03-02T00:00:00.000Z');
const NO_FLAGS = { timedOut: false, aborted: false };
const HOOK_URL = 'https://hooks.example.test/services/T000/B000/exampleSecretToken';
const PAYLOAD = { text: 'x', unfurl_links: false, unfurl_media: false } as const;

/** cause.code 를 가진 fetch 실패 (undici 의 TypeError('fetch failed', { cause }) 형태) */
function fetchFailed(code: string): TypeError {
  const cause = Object.assign(new Error('connect failed'), { code });
  return new TypeError('fetch failed', { cause });
}

describe('classifySlackResponse: HTTP 응답 분류', () => {
  it.each([200, 201, 204, 299])('%i → sent', (status) => {
    expect(classifySlackResponse(status, '', null, NOW)).toEqual({ kind: 'sent' });
  });

  it.each([408, 429, 500, 502, 503, 504, 599])('%i → retryable (http_<status>)', (status) => {
    expect(classifySlackResponse(status, '', null, NOW)).toEqual({
      kind: 'retryable',
      code: `http_${status}`,
      retryAfterMs: null,
    });
  });

  it.each([301, 302, 307, 308, 399])('%i (리다이렉트) → retryable, 따라가지 않는다', (status) => {
    expect(classifySlackResponse(status, '', null, NOW)).toEqual({
      kind: 'retryable',
      code: `http_${status}`,
      retryAfterMs: null,
    });
  });

  it.each([400, 401, 403, 404, 410, 413, 422])('%i → permanent (재시도 없음)', (status) => {
    expect(classifySlackResponse(status, '', null, NOW)).toEqual({
      kind: 'permanent',
      code: `http_${status}`,
    });
  });

  it('Slack 오류 토큰은 ^[a-z_]{1,40}$ 일 때만 코드에 붙는다 (예: no_service, invalid_payload)', () => {
    expect(classifySlackResponse(404, 'no_service', null, NOW)).toEqual({
      kind: 'permanent',
      code: 'http_404:no_service',
    });
    expect(classifySlackResponse(400, 'invalid_payload\n', null, NOW)).toEqual({
      kind: 'permanent',
      code: 'http_400:invalid_payload',
    });
    expect(classifySlackResponse(500, 'server_error', null, NOW)).toMatchObject({
      code: 'http_500:server_error',
    });
  });

  it('토큰 형식이 아닌 본문(URL·HTML·대문자·긴 문자열·공백 포함)은 코드에 절대 넣지 않는다', () => {
    for (const body of [
      HOOK_URL,
      '<html>error</html>',
      'No_Service',
      'a'.repeat(41),
      'two words',
      '{"error":"x"}',
      'err0r',
    ]) {
      const r = classifySlackResponse(403, body, null, NOW);
      expect(r, body).toEqual({ kind: 'permanent', code: 'http_403' });
    }
  });

  it('429 의 Retry-After 를 retryAfterMs 로 돌려준다', () => {
    expect(classifySlackResponse(429, 'rate_limited', '7', NOW)).toEqual({
      kind: 'retryable',
      code: 'http_429:rate_limited',
      retryAfterMs: 7000,
    });
  });
});

describe('parseRetryAfterMs', () => {
  it('초 단위 정수는 ms 로 바꾼다', () => {
    expect(parseRetryAfterMs('0', NOW)).toBe(0);
    expect(parseRetryAfterMs('30', NOW)).toBe(30_000);
    expect(parseRetryAfterMs(' 5 ', NOW)).toBe(5000);
  });

  it('상한은 10분이다 (Retry-After 가 아무리 커도)', () => {
    expect(SLACK_RETRY_AFTER_MAX_MS).toBe(600_000);
    expect(parseRetryAfterMs('600', NOW)).toBe(600_000);
    expect(parseRetryAfterMs('86400', NOW)).toBe(600_000);
    expect(parseRetryAfterMs('9999999999', NOW)).toBe(600_000);
  });

  it('HTTP 날짜는 기준 시각과의 차이로 바꾸고, 과거 날짜는 0, 먼 미래는 상한', () => {
    expect(parseRetryAfterMs('Mon, 02 Mar 2026 00:01:00 GMT', NOW)).toBe(60_000);
    expect(parseRetryAfterMs('Sun, 01 Mar 2026 23:00:00 GMT', NOW)).toBe(0);
    expect(parseRetryAfterMs('Tue, 03 Mar 2026 00:00:00 GMT', NOW)).toBe(600_000);
  });

  it('없거나 해석할 수 없으면 null', () => {
    expect(parseRetryAfterMs(null, NOW)).toBeNull();
    expect(parseRetryAfterMs('', NOW)).toBeNull();
    expect(parseRetryAfterMs('   ', NOW)).toBeNull();
    expect(parseRetryAfterMs('soon', NOW)).toBeNull();
  });

  it('정수 초나 정상 날짜가 아닌 문자열(음수, 소수)은 대기 시간을 늘리지 못한다 (null 또는 0 — 어느 쪽이든 백오프가 우선)', () => {
    expect(parseRetryAfterMs('-5', NOW) ?? 0).toBe(0);
    expect(parseRetryAfterMs('1.5', NOW) ?? 0).toBe(0);
  });
});

describe('classifySlackError: fetch 예외 분류 (결과 불명이 기본)', () => {
  it.each([
    'ECONNREFUSED',
    'ENOTFOUND',
    'EAI_AGAIN',
    'EHOSTUNREACH',
    'ENETUNREACH',
    'UND_ERR_CONNECT_TIMEOUT',
    'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    'DEPTH_ZERO_SELF_SIGNED_CERT',
    'SELF_SIGNED_CERT_IN_CHAIN',
    'CERT_HAS_EXPIRED',
    'CERT_UNTRUSTED',
    'ERR_TLS_CERT_ALTNAME_INVALID',
  ])('요청 전 실패가 확실한 %s → retryable (network:%s)', (code) => {
    expect(classifySlackError(fetchFailed(code), NO_FLAGS)).toEqual({
      kind: 'retryable',
      code: `network:${code}`,
      retryAfterMs: null,
    });
  });

  it('허용 목록은 연결·DNS·TLS 코드만이다 (ECONNRESET 등은 없다)', () => {
    expect([...SLACK_PRE_SEND_ERROR_CODES].sort()).toEqual(
      [
        'DEPTH_ZERO_SELF_SIGNED_CERT',
        'EAI_AGAIN',
        'ECONNREFUSED',
        'EHOSTUNREACH',
        'ENETUNREACH',
        'ENOTFOUND',
        'SELF_SIGNED_CERT_IN_CHAIN',
        'UND_ERR_CONNECT_TIMEOUT',
        'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
      ].sort(),
    );
    expect(isPreSendErrorCode('CERT_X')).toBe(true);
    expect(isPreSendErrorCode('ERR_TLS_X')).toBe(true);
    expect(isPreSendErrorCode('ECONNRESET')).toBe(false);
    expect(isPreSendErrorCode('')).toBe(false);
  });

  it.each([
    'ECONNRESET',
    'EPIPE',
    'UND_ERR_SOCKET',
    'UND_ERR_HEADERS_TIMEOUT',
    'UND_ERR_BODY_TIMEOUT',
    'ETIMEDOUT',
    'UND_ERR_ABORTED',
  ])('요청이 나갔을 수 있는 %s → ambiguous, 재전송 금지 (network:%s)', (code) => {
    expect(classifySlackError(fetchFailed(code), NO_FLAGS)).toEqual({
      kind: 'ambiguous',
      code: `network:${code}`,
    });
  });

  it('알 수 없는 오류(코드 없음, 비객체, null)는 모두 ambiguous network:UNKNOWN', () => {
    for (const err of [
      new Error('boom'),
      new TypeError('fetch failed'),
      'str',
      42,
      null,
      undefined,
    ]) {
      expect(classifySlackError(err, NO_FLAGS), String(err)).toEqual({
        kind: 'ambiguous',
        code: 'network:UNKNOWN',
      });
    }
  });

  it('코드가 있어도 형식(^[A-Z0-9_]{1,40}$)에 맞지 않으면 코드에 쓰지 않고 ambiguous', () => {
    const odd = fetchFailed(`${HOOK_URL}`);
    const r = classifySlackError(odd, NO_FLAGS);
    expect(r.kind).toBe('ambiguous');
    expect(JSON.stringify(r)).not.toContain('hooks.example.test');
    expect(classifySlackError(fetchFailed('econnrefused'), NO_FLAGS)).toEqual({
      kind: 'ambiguous',
      code: 'network:UNKNOWN',
    });
  });

  it('오류 메시지 원문은 결과 코드에 들어가지 않는다', () => {
    const err = new TypeError(`fetch failed for ${HOOK_URL}`, {
      cause: Object.assign(new Error(`connect ECONNREFUSED ${HOOK_URL}`), { code: 'ECONNREFUSED' }),
    });
    const r = classifySlackError(err, NO_FLAGS);
    expect(JSON.stringify(r)).not.toContain(HOOK_URL);
    expect(JSON.stringify(r)).not.toContain('exampleSecretToken');
  });

  it('cause 체인(최대 5단계)에서 code 를 찾는다', () => {
    const deep = new Error('a', {
      cause: new Error('b', {
        cause: new Error('c', { cause: Object.assign(new Error('d'), { code: 'ENOTFOUND' }) }),
      }),
    });
    expect(classifySlackError(deep, NO_FLAGS)).toMatchObject({
      kind: 'retryable',
      code: 'network:ENOTFOUND',
    });
    // 6단계 이상은 찾지 않는다 → ambiguous
    let tooDeep: unknown = Object.assign(new Error('z'), { code: 'ENOTFOUND' });
    for (let i = 0; i < 6; i++) tooDeep = new Error(`l${i}`, { cause: tooDeep });
    expect(classifySlackError(tooDeep, NO_FLAGS)).toEqual({
      kind: 'ambiguous',
      code: 'network:UNKNOWN',
    });
  });

  it('AggregateError(dual-stack 연결 실패): 모든 하위 오류가 요청 전 실패일 때만 retryable', () => {
    const allPre = new AggregateError([
      Object.assign(new Error('v6'), { code: 'ECONNREFUSED' }),
      Object.assign(new Error('v4'), { code: 'ENETUNREACH' }),
    ]);
    expect(classifySlackError(allPre, NO_FLAGS)).toMatchObject({ kind: 'retryable' });
    const mixed = new AggregateError([
      Object.assign(new Error('v6'), { code: 'ECONNREFUSED' }),
      Object.assign(new Error('v4'), { code: 'ECONNRESET' }),
    ]);
    expect(classifySlackError(mixed, NO_FLAGS)).toMatchObject({ kind: 'ambiguous' });
    const noCode = new AggregateError([
      Object.assign(new Error('v6'), { code: 'ECONNREFUSED' }),
      new Error('?'),
    ]);
    expect(classifySlackError(noCode, NO_FLAGS)).toMatchObject({ kind: 'ambiguous' });
  });

  it('시간 초과 플래그는 어떤 오류보다 우선해 ambiguous timeout, 작업 중단 플래그는 ambiguous aborted', () => {
    expect(
      classifySlackError(fetchFailed('ECONNREFUSED'), { timedOut: true, aborted: false }),
    ).toEqual({
      kind: 'ambiguous',
      code: 'timeout',
    });
    expect(
      classifySlackError(fetchFailed('ECONNREFUSED'), { timedOut: false, aborted: true }),
    ).toEqual({
      kind: 'ambiguous',
      code: 'aborted',
    });
    expect(classifySlackError(new Error('x'), { timedOut: true, aborted: true })).toEqual({
      kind: 'ambiguous',
      code: 'timeout',
    });
  });
});

describe('sendSlackMessage: 1회 POST', () => {
  it('JSON 본문으로 POST 하고 redirect: manual, 신호를 넘기며, 2xx 면 sent', async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
    const res = await sendSlackMessage({
      fetch: async (url, init) => {
        calls.push({ url: String(url), init });
        return new Response('ok', { status: 200 });
      },
      url: HOOK_URL,
      payload: PAYLOAD,
      timeoutMs: 5000,
      now: NOW,
    });
    expect(res).toEqual({ kind: 'sent' });
    expect(calls).toHaveLength(1);
    const { url, init } = calls[0]!;
    expect(url).toBe(HOOK_URL);
    expect(init?.method).toBe('POST');
    expect(init?.redirect).toBe('manual');
    expect(new Headers(init?.headers).get('content-type')).toBe('application/json');
    expect(JSON.parse(String(init?.body))).toEqual(PAYLOAD);
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([
    [200, 'sent'],
    [429, 'retryable'],
    [503, 'retryable'],
    [302, 'retryable'],
    [404, 'permanent'],
    [403, 'permanent'],
  ] as const)('응답 %i → %s', async (status, kind) => {
    const res = await sendSlackMessage({
      fetch: async () => new Response('no_service', { status }),
      url: HOOK_URL,
      payload: PAYLOAD,
      timeoutMs: 5000,
      now: NOW,
    });
    expect(res.kind).toBe(kind);
  });

  it('응답 본문이 커도 1 KiB 까지만 읽는다 (큰 본문의 토큰은 코드에 들어가지 않는다)', async () => {
    expect(SLACK_RESPONSE_MAX_BYTES).toBe(1024);
    let pulledBytes = 0;
    const chunk = new Uint8Array(512).fill(0x61); // 'a'
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulledBytes += chunk.byteLength;
        controller.enqueue(chunk);
      },
    });
    const res = await sendSlackMessage({
      fetch: async () => new Response(body, { status: 500 }),
      url: HOOK_URL,
      payload: PAYLOAD,
      timeoutMs: 5000,
      now: NOW,
    });
    // 1024 바이트의 'a' 는 토큰 형식(^[a-z_]{1,40}$)이 아니므로 코드는 http_500 뿐이다
    expect(res).toEqual({ kind: 'retryable', code: 'http_500', retryAfterMs: null });
    // 무한 스트림을 끝까지 읽지 않았다 (1 KiB 근처에서 멈춘다)
    expect(pulledBytes).toBeLessThanOrEqual(4096);
  });

  it('429 응답의 Retry-After 헤더를 반영한다', async () => {
    const res = await sendSlackMessage({
      fetch: async () => new Response('', { status: 429, headers: { 'retry-after': '45' } }),
      url: HOOK_URL,
      payload: PAYLOAD,
      timeoutMs: 5000,
      now: NOW,
    });
    expect(res).toEqual({ kind: 'retryable', code: 'http_429', retryAfterMs: 45_000 });
  });

  it('요청 전 연결 오류는 retryable, 던진 예외를 밖으로 전파하지 않는다', async () => {
    const res = await sendSlackMessage({
      fetch: async () => {
        throw fetchFailed('ECONNREFUSED');
      },
      url: HOOK_URL,
      payload: PAYLOAD,
      timeoutMs: 5000,
      now: NOW,
    });
    expect(res).toEqual({ kind: 'retryable', code: 'network:ECONNREFUSED', retryAfterMs: null });
  });

  it('알 수 없는 예외는 ambiguous (재전송 금지)', async () => {
    const res = await sendSlackMessage({
      fetch: async () => {
        throw new Error('something odd');
      },
      url: HOOK_URL,
      payload: PAYLOAD,
      timeoutMs: 5000,
      now: NOW,
    });
    expect(res).toEqual({ kind: 'ambiguous', code: 'network:UNKNOWN' });
  });

  it('시간 제한: 응답이 오지 않고 timeoutMs 가 지나면 ambiguous timeout', async () => {
    const res = await sendSlackMessage({
      fetch: (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(init.signal?.reason ?? new Error('abort')),
            {
              once: true,
            },
          );
        }),
      url: HOOK_URL,
      payload: PAYLOAD,
      timeoutMs: 30,
      now: NOW,
    });
    expect(res).toEqual({ kind: 'ambiguous', code: 'timeout' });
  });

  it('작업 신호가 중단되면 ambiguous aborted (요청이 나갔을 수 있으므로 재전송 금지)', async () => {
    const ac = new AbortController();
    const promise = sendSlackMessage({
      fetch: (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(init.signal?.reason ?? new Error('abort')),
            {
              once: true,
            },
          );
        }),
      url: HOOK_URL,
      payload: PAYLOAD,
      timeoutMs: 60_000,
      signal: ac.signal,
      now: NOW,
    });
    ac.abort(new Error('lease lost'));
    expect(await promise).toEqual({ kind: 'ambiguous', code: 'aborted' });
  });

  // 본문 취소(cancel)가 끝나지 않는 응답 (tee 된 본문 등) — 취소 완료를 기다리면 결과가 영영 나오지 않는다
  function neverCancelledBody(chunkBytes: number): {
    body: ReadableStream<Uint8Array>;
    cancels: () => number;
  } {
    let cancelCalls = 0;
    const chunk = new Uint8Array(chunkBytes).fill(0x61);
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(chunk);
      },
      cancel() {
        cancelCalls += 1;
        return new Promise<void>(() => undefined); // 영원히 끝나지 않음
      },
    });
    return { body, cancels: () => cancelCalls };
  }

  /** 결과가 제한 시간 안에 나오지 않으면 'hung' */
  async function settleOrHang<T>(promise: Promise<T>, ms = 1000): Promise<T | 'hung'> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const hung = new Promise<'hung'>((resolve) => {
      timer = setTimeout(() => resolve('hung'), ms);
    });
    try {
      return await Promise.race([promise, hung]);
    } finally {
      clearTimeout(timer);
    }
  }

  it('2xx 응답의 본문 취소가 끝나지 않아도 sent 를 정확히 1회 즉시 반환한다 (POST 도 1회)', async () => {
    const { body, cancels } = neverCancelledBody(8);
    let posts = 0;
    const outcome = await settleOrHang(
      sendSlackMessage({
        fetch: async () => {
          posts += 1;
          return new Response(body, { status: 200 });
        },
        url: HOOK_URL,
        payload: PAYLOAD,
        timeoutMs: 5000,
        now: NOW,
      }),
    );
    expect(outcome).toEqual({ kind: 'sent' });
    expect(posts).toBe(1);
    expect(cancels()).toBe(1);
  });

  it('2xx 응답의 본문 취소가 거부(reject)돼도 sent 이고 처리되지 않은 거부가 남지 않는다', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      const body = new ReadableStream<Uint8Array>({
        cancel() {
          return Promise.reject(new Error('cancel failed'));
        },
      });
      const res = await sendSlackMessage({
        fetch: async () => new Response(body, { status: 200 }),
        url: HOOK_URL,
        payload: PAYLOAD,
        timeoutMs: 5000,
        now: NOW,
      });
      expect(res).toEqual({ kind: 'sent' });
      await new Promise((resolve) => setTimeout(resolve, 20)); // unhandledRejection 은 마이크로태스크 뒤에 발생
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('비 2xx 응답에서 1 KiB 로 자른 뒤 본문 취소가 끝나지 않아도 분류 결과가 나온다', async () => {
    const { body, cancels } = neverCancelledBody(2048);
    const outcome = await settleOrHang(
      sendSlackMessage({
        fetch: async () => new Response(body, { status: 503, headers: { 'retry-after': '7' } }),
        url: HOOK_URL,
        payload: PAYLOAD,
        timeoutMs: 5000,
        now: NOW,
      }),
    );
    expect(outcome).toEqual({ kind: 'retryable', code: 'http_503', retryAfterMs: 7000 });
    expect(cancels()).toBe(1);
  });

  it('결과 어디에도 웹훅 URL 이 들어가지 않는다 (모든 분류 경로)', async () => {
    const outcomes = await Promise.all([
      sendSlackMessage({
        fetch: async () => new Response(HOOK_URL, { status: 404 }),
        url: HOOK_URL,
        payload: PAYLOAD,
        timeoutMs: 1000,
        now: NOW,
      }),
      sendSlackMessage({
        fetch: async () => new Response(HOOK_URL, { status: 500 }),
        url: HOOK_URL,
        payload: PAYLOAD,
        timeoutMs: 1000,
        now: NOW,
      }),
      sendSlackMessage({
        fetch: async () => {
          throw new Error(HOOK_URL);
        },
        url: HOOK_URL,
        payload: PAYLOAD,
        timeoutMs: 1000,
        now: NOW,
      }),
      sendSlackMessage({
        fetch: async () => {
          throw fetchFailed('ECONNREFUSED');
        },
        url: HOOK_URL,
        payload: PAYLOAD,
        timeoutMs: 1000,
        now: NOW,
      }),
    ]);
    for (const r of outcomes) {
      expect(JSON.stringify(r)).not.toContain('hooks.example.test');
      expect(JSON.stringify(r)).not.toContain('exampleSecretToken');
    }
  });
});

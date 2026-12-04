// Slack incoming webhook 전송 1회와 결과 분류 (워커 전용).
// - 주입된 fetch 로 POST 한다. redirect: 'manual' (리다이렉트를 따라가지 않음), 시간 제한, 응답 본문은 1 KiB 까지만 읽는다.
// - 결과 분류 (at-most-once 상태 기계의 입력, AC33):
//     sent       2xx
//     retryable  408 / 429 / 5xx / 3xx, 또는 요청을 보내기 전에 실패한 것이 확실한 연결·DNS·TLS 오류
//     permanent  그 밖의 4xx (400, 403, 404, 410 …) — 재시도해도 소용없음
//     ambiguous  요청이 나간 뒤의 시간 초과·중단·연결 끊김, 그리고 알 수 없는 모든 오류 — 재전송하지 않는다
// - 분류 코드는 고정 형식만 쓴다: http_<status>[:<slack_error>], network:<CODE>, timeout, aborted.
//   웹훅 URL·오류 원문·응답 본문은 코드에 담지 않는다 (Slack 오류 토큰은 ^[a-z_]{1,40}$ 일 때만).

import type { SlackMessagePayload } from './slack-format';

/** 응답 본문 최대 읽기 크기 */
export const SLACK_RESPONSE_MAX_BYTES = 1024;
/** Retry-After 상한 */
export const SLACK_RETRY_AFTER_MAX_MS = 10 * 60_000;

export type SlackSendResult =
  | { kind: 'sent' }
  | { kind: 'retryable'; code: string; retryAfterMs: number | null }
  | { kind: 'permanent'; code: string }
  | { kind: 'ambiguous'; code: string };

/** 요청을 보내기 전에 실패한 것이 확실한 연결·DNS 오류 코드 (이 목록 밖은 모두 결과 불명) */
export const SLACK_PRE_SEND_ERROR_CODES: ReadonlySet<string> = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
]);

const ERROR_CODE_RE = /^[A-Z0-9_]{1,40}$/;
const SLACK_ERROR_TOKEN_RE = /^[a-z_]{1,40}$/;

/** 요청 전 실패가 확실한 코드인지 (연결·DNS 목록 또는 TLS·인증서 코드) */
export function isPreSendErrorCode(code: string): boolean {
  return (
    SLACK_PRE_SEND_ERROR_CODES.has(code) || code.startsWith('CERT_') || code.startsWith('ERR_TLS_')
  );
}

/** 오류와 cause 체인(최대 5단계)에서 code 문자열을 모은다. AggregateError 는 하위 오류들의 code 를 모은다 */
function collectErrorCodes(err: unknown): string[] {
  let current: unknown = err;
  for (let depth = 0; depth < 5 && current !== null && typeof current === 'object'; depth++) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string' && code !== '') return [code];
    if (current instanceof AggregateError && current.errors.length > 0) {
      const codes = current.errors
        .map((e: unknown) =>
          e !== null && typeof e === 'object' ? (e as { code?: unknown }).code : undefined,
        )
        .filter((c): c is string => typeof c === 'string' && c !== '');
      if (codes.length === current.errors.length) return codes;
      return [];
    }
    current = (current as { cause?: unknown }).cause;
  }
  return [];
}

/**
 * fetch 예외 분류. timedOut/aborted 는 전송자의 시간 제한·작업 신호 상태다.
 * 요청 전 실패가 확실한 코드만 retryable 이고, 나머지는 모두 ambiguous (재전송 안 함).
 */
export function classifySlackError(
  err: unknown,
  flags: { timedOut: boolean; aborted: boolean },
): SlackSendResult {
  if (flags.timedOut) return { kind: 'ambiguous', code: 'timeout' };
  if (flags.aborted) return { kind: 'ambiguous', code: 'aborted' };
  const codes = collectErrorCodes(err);
  const valid = codes.filter((c) => ERROR_CODE_RE.test(c));
  if (valid.length > 0 && valid.length === codes.length && valid.every(isPreSendErrorCode)) {
    return { kind: 'retryable', code: `network:${valid[0]}`, retryAfterMs: null };
  }
  return { kind: 'ambiguous', code: `network:${valid[0] ?? 'UNKNOWN'}` };
}

/** Retry-After (초 또는 HTTP 날짜) → ms. 해석할 수 없으면 null, 상한 SLACK_RETRY_AFTER_MAX_MS */
export function parseRetryAfterMs(header: string | null, now: Date): number | null {
  if (header === null) return null;
  const v = header.trim();
  if (v === '') return null;
  let ms: number;
  if (/^[0-9]{1,10}$/.test(v)) {
    ms = Number(v) * 1000;
  } else {
    const at = Date.parse(v);
    if (Number.isNaN(at)) return null;
    ms = Math.max(0, at - now.getTime());
  }
  return Math.min(SLACK_RETRY_AFTER_MAX_MS, ms);
}

/** HTTP 응답 분류. body 는 최대 1 KiB 로 잘린 응답 본문 */
export function classifySlackResponse(
  status: number,
  body: string,
  retryAfter: string | null,
  now: Date,
): SlackSendResult {
  if (status >= 200 && status <= 299) return { kind: 'sent' };
  const token = body.trim();
  const code = SLACK_ERROR_TOKEN_RE.test(token) ? `http_${status}:${token}` : `http_${status}`;
  if (status === 408 || status === 429 || (status >= 500 && status <= 599)) {
    return { kind: 'retryable', code, retryAfterMs: parseRetryAfterMs(retryAfter, now) };
  }
  if (status >= 300 && status <= 399) {
    return { kind: 'retryable', code, retryAfterMs: null };
  }
  return { kind: 'permanent', code };
}

/** 응답 본문을 maxBytes 까지만 읽고 나머지는 취소한다. 읽기 오류는 빈 문자열 */
async function readCappedBody(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
  } catch {
    return '';
  } finally {
    // 취소 완료를 기다리지 않는다 — 주입된 fetch(tee 된 본문 등)에서 cancel 이 끝나지 않아도 결과가 막히지 않게
    void reader.cancel().catch(() => undefined);
  }
  return Buffer.concat(chunks).subarray(0, maxBytes).toString('utf8');
}

export interface SlackSendOptions {
  fetch: typeof globalThis.fetch;
  /** 웹훅 URL (로그·오류 코드에 남기지 않는다) */
  url: string;
  payload: SlackMessagePayload;
  timeoutMs: number;
  /** 작업 신호 (리스 상실·종료) */
  signal?: AbortSignal;
  /** Retry-After 날짜 해석 기준 시각 */
  now: Date;
}

/** Slack 웹훅으로 1회 POST 하고 결과를 분류한다 (예외를 던지지 않는다) */
export async function sendSlackMessage(opts: SlackSendOptions): Promise<SlackSendResult> {
  const timeout = AbortSignal.timeout(opts.timeoutMs);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  let res: Response;
  try {
    res = await opts.fetch(opts.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(opts.payload),
      redirect: 'manual',
      signal,
    });
  } catch (err) {
    return classifySlackError(err, {
      timedOut: timeout.aborted,
      aborted: opts.signal?.aborted ?? false,
    });
  }
  if (res.status >= 200 && res.status <= 299) {
    // 본문은 버리되 취소 완료를 기다리지 않는다 — cancel 이 끝나지 않는 본문(예: tee)이라도 'sent' 결과를 즉시 1회 반환
    void res.body?.cancel().catch(() => undefined);
    return { kind: 'sent' };
  }
  const body = await readCappedBody(res, SLACK_RESPONSE_MAX_BYTES);
  return classifySlackResponse(res.status, body, res.headers.get('retry-after'), opts.now);
}

// 웹 Route Handler 를 직접 호출하기 위한 헬퍼.
// - 관리자 비밀번호 해시는 프로젝트 scrypt 헬퍼로 생성한다 (속도를 위해 허용 최소값 N=2^14).
// - setServerDepsForTesting 으로 테스트 DB·가짜 시계·캡처 로거·env 를 주입한다.
import { randomBytes } from 'node:crypto';
import { NextRequest } from 'next/server';
import { parseCommonEnv, parseWebEnv, type CommonEnv, type WebEnv } from '@/core/config/env';
import { deriveScryptKey, formatScryptHash } from '@/core/shared/scrypt-format';
import type { Db } from '@/db/client';
import { setServerDepsForTesting } from '@/server/deps';
import { createCapturedLogger, type CapturedLogger } from './capture-logger';
import type { FakeClock } from './clock';
import { getTestDatabaseUrl } from './db';

export const ADMIN_USERNAME = 'admin';
/** 테스트 전용 비밀번호 (실제 계정과 무관) */
export const ADMIN_PASSWORD = 'example-password-0123456789';
export const SESSION_SECRET = 'example-session-secret-0123456789abcdef-xyz';
export const BASE_URL = 'http://localhost:3000';

let cachedHash: string | undefined;

/** N=2^14, r=8, p=1 의 유효한 scrypt 해시 (최초 1회만 계산) */
export async function getAdminPasswordHash(): Promise<string> {
  if (cachedHash) return cachedHash;
  const params = { N: 2 ** 14, r: 8, p: 1 };
  const salt = randomBytes(16);
  const hash = await deriveScryptKey(ADMIN_PASSWORD, salt, 64, params);
  cachedHash = formatScryptHash(params, salt, hash);
  return cachedHash;
}

export interface WebTestContext {
  webEnv: WebEnv;
  commonEnv: CommonEnv;
  captured: CapturedLogger;
}

export interface InstallOptions {
  db: Db;
  clock: FakeClock;
  appBaseUrl?: string;
  sessionTtlHours?: number;
  /** TRUSTED_PROXY_HOPS (기본 0: 프록시 헤더를 믿지 않음) */
  trustedProxyHops?: number;
  /** APP_ENCRYPTION_KEY (기본: 미설정). 합성 값만 사용한다 */
  appEncryptionKey?: string;
  /** env LLM_PROVIDER (기본: 미설정 = none) */
  llmProvider?: string;
  /** ADMIN_MUTATION_RATE_LIMIT_PER_MIN (기본: 스키마 기본값 60) */
  adminMutationRateLimitPerMin?: number;
  /** QA_DAILY_CAP (기본: 스키마 기본값 50, P2-M3) */
  qaDailyCap?: number;
  /** LLM_DAILY_CAP (기본: 스키마 기본값 50) */
  llmDailyCap?: number;
  /** LLM_CONNECTION_TEST_RATE_LIMIT_PER_HOUR (기본: 스키마 기본값 10, 제공자별) */
  llmConnectionTestRateLimitPerHour?: number;
}

/** 서버 의존성을 테스트용으로 교체한다. afterEach 에서 uninstallWebDeps() 호출 */
export async function installWebDeps(opts: InstallOptions): Promise<WebTestContext> {
  const source = {
    DATABASE_URL: getTestDatabaseUrl(),
    APP_BASE_URL: opts.appBaseUrl ?? BASE_URL,
    ADMIN_USERNAME,
    ADMIN_PASSWORD_HASH: await getAdminPasswordHash(),
    SESSION_SECRET,
    SESSION_TTL_HOURS: String(opts.sessionTtlHours ?? 12),
    TRUSTED_PROXY_HOPS: String(opts.trustedProxyHops ?? 0),
    ...(opts.appEncryptionKey !== undefined ? { APP_ENCRYPTION_KEY: opts.appEncryptionKey } : {}),
    ...(opts.llmProvider !== undefined ? { LLM_PROVIDER: opts.llmProvider } : {}),
    ...(opts.adminMutationRateLimitPerMin !== undefined
      ? { ADMIN_MUTATION_RATE_LIMIT_PER_MIN: String(opts.adminMutationRateLimitPerMin) }
      : {}),
    ...(opts.qaDailyCap !== undefined ? { QA_DAILY_CAP: String(opts.qaDailyCap) } : {}),
    ...(opts.llmDailyCap !== undefined ? { LLM_DAILY_CAP: String(opts.llmDailyCap) } : {}),
    ...(opts.llmConnectionTestRateLimitPerHour !== undefined
      ? { LLM_CONNECTION_TEST_RATE_LIMIT_PER_HOUR: String(opts.llmConnectionTestRateLimitPerHour) }
      : {}),
  };
  const webEnv = parseWebEnv(source);
  const commonEnv = parseCommonEnv(source);
  const captured = createCapturedLogger();
  setServerDepsForTesting({
    db: opts.db,
    clock: opts.clock,
    logger: captured.logger,
    webEnv: () => webEnv,
    commonEnv: () => commonEnv,
  });
  return { webEnv, commonEnv, captured };
}

export function uninstallWebDeps(): void {
  setServerDepsForTesting(undefined);
}

export interface RequestOptions {
  json?: unknown;
  /** 원문 본문 (json 대신) */
  body?: string;
  cookie?: string;
  origin?: string | null;
  secFetchSite?: string;
  headers?: Record<string, string>;
  /** 기본 BASE_URL */
  baseUrl?: string;
  contentType?: string | null;
  /**
   * 변경(비 GET/HEAD) 요청에 `X-Requested-With: fetch` 를 붙일지 (기본 true).
   * false 로 두면 CSRF 헤더 누락 시나리오를 만든다.
   */
  csrfHeader?: boolean;
}

export function makeRequest(method: string, path: string, opts: RequestOptions = {}): NextRequest {
  const headers = new Headers(opts.headers);
  const isSafeMethod = method.toUpperCase() === 'GET' || method.toUpperCase() === 'HEAD';
  if (!isSafeMethod && opts.csrfHeader !== false && !headers.has('x-requested-with')) {
    headers.set('x-requested-with', 'fetch');
  }
  if (opts.cookie) headers.set('cookie', opts.cookie);
  if (opts.origin) headers.set('origin', opts.origin);
  if (opts.secFetchSite) headers.set('sec-fetch-site', opts.secFetchSite);
  let body: string | undefined;
  if (opts.json !== undefined) body = JSON.stringify(opts.json);
  else if (opts.body !== undefined) body = opts.body;
  if (body !== undefined && opts.contentType !== null) {
    headers.set('content-type', opts.contentType ?? 'application/json');
  }
  return new NextRequest(new URL(path, opts.baseUrl ?? BASE_URL), { method, headers, body });
}

/** Set-Cookie 헤더에서 세션 쿠키의 `name=value` 쌍을 뽑는다 */
export function cookiePairFrom(res: Response, name = 'dart_session'): string | null {
  const raw = res.headers.getSetCookie?.() ?? [];
  for (const c of raw) {
    if (c.startsWith(`${name}=`)) {
      const pair = c.split(';')[0]!;
      return pair.slice(name.length + 1) === '' ? null : pair;
    }
  }
  return null;
}

/** 관리자 로그인 후 쿠키 헤더 값을 돌려준다 */
export async function loginAsAdmin(
  loginPost: (req: NextRequest) => Promise<Response>,
  opts: { ip?: string } = {},
): Promise<string> {
  const res = await loginPost(
    makeRequest('POST', '/api/auth/login', {
      json: { username: ADMIN_USERNAME, password: ADMIN_PASSWORD },
      headers: opts.ip ? { 'x-forwarded-for': opts.ip } : undefined,
    }),
  );
  if (res.status !== 204) throw new Error(`로그인 실패: ${res.status}`);
  const cookie = cookiePairFrom(res);
  if (!cookie) throw new Error('세션 쿠키가 없습니다');
  return cookie;
}

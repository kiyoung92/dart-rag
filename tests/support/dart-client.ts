// OpenDART 클라이언트 통합 테스트 하네스: 가짜 fetch/sleep/시계, 캡처 로거, 테스트 DB.
import { asc } from 'drizzle-orm';
import { strToU8, zipSync } from 'fflate';
import {
  createOpenDartClient,
  type OpenDartClient,
  type OpenDartClientOptions,
} from '@/core/opendart/client';
import { getDartHalt } from '@/core/opendart/guard';
import { apiCallLedger } from '@/db/schema/ops';
import type { Db } from '@/db/client';
import { createCapturedLogger, type CapturedLogger } from './capture-logger';
import { createFakeClock, createFakeSleep, type FakeClock, type FakeSleep } from './clock';
import {
  createFakeFetch,
  jsonResponse,
  textResponse,
  type FakeFetch,
  type FakeRoute,
} from './fake-fetch';

/** 40자 가짜 인증키 (실제 키 아님) */
export const FAKE_DART_KEY = 'exampleDartApiKey2222222222222222222222';
export const BASE = 'https://opendart.test/api';

export interface DartHarness {
  client: OpenDartClient;
  fetch: FakeFetch;
  clock: FakeClock;
  sleep: FakeSleep;
  captured: CapturedLogger;
}

export interface HarnessOptions {
  db: Db;
  routes?: FakeRoute[];
  start?: string;
  overrides?: Partial<OpenDartClientOptions>;
}

export function createDartHarness(opts: HarnessOptions): DartHarness {
  const clock = createFakeClock(opts.start ?? '2026-03-02T00:00:00.000Z');
  const sleep = createFakeSleep();
  const fake = createFakeFetch(opts.routes ?? []);
  const captured = createCapturedLogger();
  const client = createOpenDartClient({
    db: opts.db,
    fetch: fake.fetch,
    clock,
    sleep: sleep.sleep,
    logger: captured.logger,
    apiKey: FAKE_DART_KEY,
    baseUrl: BASE,
    timeoutMs: 15_000,
    maxRetries: 3,
    retryBaseMs: 1000,
    softCap: 10_000,
    quotaResetHourKst: 0,
    random: () => 0,
    monotonicNow: () => 0,
    ...opts.overrides,
  });
  return { client, fetch: fake, clock, sleep, captured };
}

/** status 만 담은 JSON 응답 (list.json 류) */
export const statusJson = (status: string, message = '') => jsonResponse({ status, message });

/** XML 상태 응답 (document.xml 오류 형식) */
export const statusXml = (status: string, message = '') =>
  textResponse(
    `<?xml version="1.0" encoding="UTF-8"?><result><status>${status}</status><message>${message}</message></result>`,
    {
      headers: { 'content-type': 'application/xml' },
    },
  );

export function listJson(
  items: Array<Record<string, string>>,
  extra: Record<string, unknown> = {},
) {
  return jsonResponse({
    status: '000',
    message: '정상',
    page_no: 1,
    page_count: 100,
    total_count: items.length,
    total_page: 1,
    list: items,
    ...extra,
  });
}

export function zipResponse(entries: Record<string, string> = { 'a.xml': '<doc/>' }): Response {
  const z = zipSync(Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, strToU8(v)])));
  return new Response(z, { status: 200, headers: { 'content-type': 'application/zip' } });
}

export const sampleItem = (over: Record<string, string> = {}) => ({
  corp_code: '00126380',
  corp_name: '삼성전자',
  stock_code: '005930',
  corp_cls: 'Y',
  report_nm: '주요사항보고서(자기주식취득결정)',
  rcept_no: '20260302000001',
  flr_nm: '삼성전자',
  rcept_dt: '20260302',
  rm: '',
  ...over,
});

export const ledgerRows = (db: Db) =>
  db.select().from(apiCallLedger).orderBy(asc(apiCallLedger.id));
export const currentHalt = (db: Db) => getDartHalt(db);

// P3-M1 (P3-1, P3-3, P3-4): fnlttMultiAcnt.json 클라이언트 — 요청 형태(쉼표 코드·bsns_year·reprt_code), 시도당 원장 1행(purpose fin_bulk),
// 013 = no_data, HTML-200 = DartUnparseableResponseError, 크기 초과·021·인자 오류 구분. 실제 OpenDART 는 호출하지 않는다 (가짜 fetch).
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assertDartCallAllowed } from '@/core/opendart/guard';
import {
  DartApiStatusError,
  DartInvalidResponseError,
  DartResponseTooLargeError,
  DartSoftCapError,
  DartUnparseableResponseError,
  type DartReprtCode,
  type MultiAcntParams,
} from '@/core/opendart/types';
import { clearRegisteredSecrets } from '@/core/shared/logger';
import {
  FAKE_DART_KEY,
  createDartHarness,
  ledgerRows,
  statusJson,
} from '../../support/dart-client';
import { createTestDb, truncateAll } from '../../support/db';
import { jsonResponse, textResponse } from '../../support/fake-fetch';
import { HTML_SENTINEL, finRowsFor, htmlResponse, parseMultiQuery } from '../../support/fin-bulk';
import { code } from '../../support/ingestion';

const { db, close } = createTestDb();
const ctx = { purpose: 'fin_bulk' as const };
const ROUTE = '/fnlttMultiAcnt.json';
const MIB = 1024 * 1024;

beforeEach(async () => {
  clearRegisteredSecrets();
  await truncateAll(db);
});
afterEach(() => clearRegisteredSecrets());
afterAll(async () => close());

const params = (
  n: number,
  over: Partial<{ bsnsYear: number; reprtCode: DartReprtCode }> = {},
): MultiAcntParams => ({
  corpCodes: Array.from({ length: n }, (_, i) => code(i + 1)),
  bsnsYear: 2025,
  reprtCode: '11011',
  ...over,
});

const okBody = (n: number) => jsonResponse({ status: '000', message: '정상', list: finRowsFor(n) });

describe('요청 형태 (P3-1)', () => {
  it('회사 코드를 쉼표로 묶어 corp_code 한 개로 보내고 bsns_year·reprt_code 를 함께 보낸다 (디코딩하면 쉼표 목록)', async () => {
    const h = createDartHarness({ db, routes: [{ match: ROUTE, respond: okBody(1) }] });
    const res = await h.client.getMultiAccounts(params(3), ctx);
    expect(res.kind).toBe('ok');
    expect(h.fetch.calls).toHaveLength(1);
    const call = h.fetch.calls[0]!;
    const url = new URL(call.url);
    expect(url.origin + url.pathname).toBe('https://opendart.test/api/fnlttMultiAcnt.json');
    expect(call.method).toBe('GET');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      crtfc_key: FAKE_DART_KEY,
      corp_code: '00000001,00000002,00000003',
      bsns_year: '2025',
      reprt_code: '11011',
    });
    expect(parseMultiQuery(call.url).codes).toEqual([code(1), code(2), code(3)]);
  });

  it('100개까지 한 번에 보낸다 (경계)', async () => {
    const h = createDartHarness({ db, routes: [{ match: ROUTE, respond: okBody(1) }] });
    await h.client.getMultiAccounts(params(100), ctx);
    expect(parseMultiQuery(h.fetch.calls[0]!.url).codes).toHaveLength(100);
  });

  it('성공 응답의 행을 그대로 돌려준다 (원문 필드 보존, 필수 필드 통과)', async () => {
    const h = createDartHarness({ db, routes: [{ match: ROUTE, respond: okBody(7) }] });
    const res = await h.client.getMultiAccounts(params(1), ctx);
    expect(res.kind).toBe('ok');
    if (res.kind !== 'ok') return;
    expect(res.rows).toHaveLength(finRowsFor(7).length);
    expect(res.rows[0]).toMatchObject({
      corp_code: code(7),
      fs_div: 'CFS',
      sj_div: 'BS',
      account_nm: '자산총계',
      currency: 'KRW',
    });
  });

  it('000 인데 list 가 없으면 빈 목록으로 취급한다', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: ROUTE, respond: jsonResponse({ status: '000', message: '정상' }) }],
    });
    expect(await h.client.getMultiAccounts(params(1), ctx)).toEqual({ kind: 'ok', rows: [] });
  });
});

describe('원장 (P3-1: 시도당 1행, purpose fin_bulk)', () => {
  it('성공 1회 = 원장 1행: endpoint fnlttMultiAcnt.json, purpose fin_bulk, corp_code 는 비어 있고 http 200 / dart 000', async () => {
    const h = createDartHarness({ db, routes: [{ match: ROUTE, respond: okBody(1) }] });
    await h.client.getMultiAccounts(params(3), ctx);
    const rows = await ledgerRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      endpoint: 'fnlttMultiAcnt.json',
      purpose: 'fin_bulk',
      corpCode: null,
      rceptNo: null,
      httpStatus: 200,
      dartStatus: '000',
      errorClass: null,
    });
  });

  it('5xx 재시도는 시도마다 원장 1행이다 (3번 실패 후 성공 = 4행)', async () => {
    const h = createDartHarness({
      db,
      routes: [
        {
          match: ROUTE,
          respond: [
            new Response('x', { status: 503 }),
            new Response('x', { status: 503 }),
            new Response('x', { status: 503 }),
            okBody(1),
          ],
        },
      ],
    });
    const res = await h.client.getMultiAccounts(params(2), ctx);
    expect(res.kind).toBe('ok');
    const rows = await ledgerRows(db);
    expect(rows.map((r) => [r.httpStatus, r.errorClass])).toEqual([
      [503, 'http_5xx'],
      [503, 'http_5xx'],
      [503, 'http_5xx'],
      [200, null],
    ]);
    expect(rows.every((r) => r.purpose === 'fin_bulk')).toBe(true);
  });

  it('5xx 재시도가 모두 소진되면 오류이고 시도 횟수만큼 원장 행이 남는다', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: ROUTE, respond: new Response('x', { status: 500 }) }],
    });
    await expect(h.client.getMultiAccounts(params(2), ctx)).rejects.toMatchObject({
      retryable: true,
      errorClass: 'http_5xx',
    });
    expect(await ledgerRows(db)).toHaveLength(h.fetch.calls.length);
    expect(h.fetch.calls.length).toBeGreaterThan(1);
  });
});

describe('013 = 데이터 없음 (P3-4)', () => {
  it('013 은 no_data 이고 오류가 아니다. 원장에는 dart 013 으로 1행이 남는다', async () => {
    const h = createDartHarness({ db, routes: [{ match: ROUTE, respond: statusJson('013') }] });
    expect(await h.client.getMultiAccounts(params(2), ctx)).toEqual({ kind: 'no_data' });
    const rows = await ledgerRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ httpStatus: 200, dartStatus: '013', errorClass: null });
    expect(h.sleep.calls).toHaveLength(0); // 재시도 없음
  });
});

describe('HTML-200 → DartUnparseableResponseError (P3-3, ADR-087)', () => {
  it('HTTP 200 + HTML 본문은 DartUnparseableResponseError(invalid_response, 재시도 없음)이고 원장에 http 200 / dart null 로 남는다', async () => {
    const h = createDartHarness({ db, routes: [{ match: ROUTE, respond: htmlResponse() }] });
    const err = await h.client.getMultiAccounts(params(100), ctx).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DartUnparseableResponseError);
    expect(err).toBeInstanceOf(DartInvalidResponseError); // 기존 invalid_response 어휘 유지
    expect(err).toMatchObject({ errorClass: 'invalid_response', retryable: false });
    expect((err as Error).message).not.toContain(HTML_SENTINEL); // 본문이 메시지에 새지 않는다
    expect((err as Error).message).not.toContain(FAKE_DART_KEY);
    expect(h.fetch.calls).toHaveLength(1);
    const rows = await ledgerRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      purpose: 'fin_bulk',
      httpStatus: 200,
      dartStatus: null,
      errorClass: 'invalid_response',
    });
  });

  it('HTML 이 아니어도 DART 상태가 없는 본문(빈 본문·깨진 JSON)은 같은 오류다', async () => {
    for (const body of ['', '{"broken": ', 'plain text']) {
      await truncateAll(db);
      const h = createDartHarness({
        db,
        routes: [{ match: ROUTE, respond: textResponse(body, { status: 200 }) }],
      });
      await expect(h.client.getMultiAccounts(params(2), ctx), body).rejects.toBeInstanceOf(
        DartUnparseableResponseError,
      );
    }
  });
});

describe('크기 초과·응답 형식 오류는 Unparseable 이 아니다 (분할하지 않는다)', () => {
  it('10 MiB 초과(Content-Length 선언)는 DartInvalidResponseError 이지만 Unparseable·ResponseTooLarge 가 아니다', async () => {
    const h = createDartHarness({
      db,
      routes: [
        {
          match: ROUTE,
          respond: () =>
            new Response('x', {
              status: 200,
              headers: {
                'content-type': 'application/json',
                'content-length': String(10 * MIB + 1),
              },
            }),
        },
      ],
    });
    const err = await h.client.getMultiAccounts(params(2), ctx).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DartInvalidResponseError);
    expect(err).not.toBeInstanceOf(DartUnparseableResponseError);
    expect(err).not.toBeInstanceOf(DartResponseTooLargeError);
    expect((err as Error).message).toBe('OpenDART 응답이 너무 큽니다.');
    expect(await ledgerRows(db)).toHaveLength(1);
  });

  it('000 인데 필수 필드가 빠진 행(스키마 위반)은 DartInvalidResponseError 이고 Unparseable 이 아니다', async () => {
    const h = createDartHarness({
      db,
      routes: [
        {
          match: ROUTE,
          respond: jsonResponse({ status: '000', message: '정상', list: [{ corp_code: code(1) }] }),
        },
      ],
    });
    const err = await h.client.getMultiAccounts(params(1), ctx).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DartInvalidResponseError);
    expect(err).not.toBeInstanceOf(DartUnparseableResponseError);
    expect((err as Error).message).toBe('fnlttMultiAcnt.json 응답 형식이 올바르지 않습니다.');
  });
});

describe('요청 오류 코드 (P3-4)', () => {
  it.each(['021', '100'])(
    '%s 는 DartApiStatusError(재시도 없음)이고 원장에 해당 상태로 1행 남는다',
    async (status) => {
      const h = createDartHarness({ db, routes: [{ match: ROUTE, respond: statusJson(status) }] });
      const err = await h.client.getMultiAccounts(params(2), ctx).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(DartApiStatusError);
      expect(err).toMatchObject({ dartStatus: status, retryable: false });
      const rows = await ledgerRows(db);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ dartStatus: status, purpose: 'fin_bulk' });
      expect(h.sleep.calls).toHaveLength(0);
    },
  );
});

describe('잘못된 인자는 원장·가드·네트워크 호출 전에 TypeError (P3-1)', () => {
  const bad: Array<[string, () => MultiAcntParams]> = [
    ['101개', () => params(101)],
    ['0개', () => params(0)],
    ['중복 코드', () => ({ ...params(2), corpCodes: [code(1), code(1)] })],
    ['7자리 코드', () => ({ ...params(1), corpCodes: ['0000001'] })],
    ['숫자가 아닌 코드', () => ({ ...params(1), corpCodes: ['0000000a'] })],
    ['쉼표가 섞인 코드(주입 시도)', () => ({ ...params(1), corpCodes: ['00000001,00000002'] })],
    ['연도 3자리', () => params(1, { bsnsYear: 999 })],
    ['소수 연도', () => params(1, { bsnsYear: 2025.5 })],
    ['잘못된 reprt_code', () => params(1, { reprtCode: '11015' as DartReprtCode })],
  ];
  it.each(bad)('%s → TypeError, 원장 0행, fetch 0회', async (_name, make) => {
    const h = createDartHarness({ db, routes: [{ match: ROUTE, respond: okBody(1) }] });
    await expect(h.client.getMultiAccounts(make(), ctx)).rejects.toBeInstanceOf(TypeError);
    expect(h.fetch.calls).toHaveLength(0);
    expect(await ledgerRows(db)).toHaveLength(0);
  });

  it('유효한 reprt_code 4개는 모두 받아들인다', async () => {
    const h = createDartHarness({ db, routes: [{ match: ROUTE, respond: okBody(1) }] });
    for (const reprtCode of ['11011', '11012', '11013', '11014'] as const) {
      await h.client.getMultiAccounts(params(1, { reprtCode }), ctx);
    }
    expect(h.fetch.calls.map((c) => parseMultiQuery(c.url).reprtCode)).toEqual([
      '11011',
      '11012',
      '11013',
      '11014',
    ]);
  });
});

describe('소프트 상한 (P3-1: fin_bulk 는 소프트 상한 대상)', () => {
  it('상한에 도달하면 DartSoftCapError 로 거부되고 fetch·원장 기록이 없다', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: ROUTE, respond: okBody(1) }],
      overrides: { softCap: 1 },
    });
    await h.client.getMultiAccounts(params(1), ctx);
    await expect(h.client.getMultiAccounts(params(1), ctx)).rejects.toBeInstanceOf(
      DartSoftCapError,
    );
    expect(h.fetch.calls).toHaveLength(1);
    expect(await ledgerRows(db)).toHaveLength(1);
    await expect(
      assertDartCallAllowed(db, { now: h.clock.now(), purpose: 'fin_bulk', softCap: 1 }),
    ).rejects.toBeInstanceOf(DartSoftCapError);
    // 정기 폴링은 소프트 상한과 무관하다
    await expect(
      assertDartCallAllowed(db, { now: h.clock.now(), purpose: 'poll', softCap: 1 }),
    ).resolves.toBeUndefined();
  });
});

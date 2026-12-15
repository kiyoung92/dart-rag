// P3-M3 (P3-1·P3-3·P3-4 analog): fnlttSinglAcntAll.json 클라이언트 — 요청 형태(corp_code·bsns_year·reprt_code·fs_div),
// 시도당 원장 1행(purpose fin_full, corp_code 기록), 013 = no_data, HTML-200 = DartUnparseableResponseError, 크기 초과·스키마 오류,
// 잘못된 인자는 원장·가드·네트워크 전에 TypeError, 소프트 상한 대상. 실제 OpenDART 는 호출하지 않는다 (가짜 fetch).
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assertDartCallAllowed } from '@/core/opendart/guard';
import {
  DartApiStatusError,
  DartInvalidResponseError,
  DartResponseTooLargeError,
  DartSoftCapError,
  DartUnparseableResponseError,
  type DartReprtCode,
  type FullStatementParams,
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
import { HTML_SENTINEL, fullRowsFor, htmlResponse, parseFullQuery } from '../../support/fin-full';
import { code } from '../../support/ingestion';

const { db, close } = createTestDb();
const ctx = { purpose: 'fin_full' as const };
const ROUTE = '/fnlttSinglAcntAll.json';
const MIB = 1024 * 1024;

beforeEach(async () => {
  clearRegisteredSecrets();
  await truncateAll(db);
});
afterEach(() => clearRegisteredSecrets());
afterAll(async () => close());

const params = (over: Partial<FullStatementParams> = {}): FullStatementParams => ({
  corpCode: code(7),
  bsnsYear: 2025,
  reprtCode: '11011',
  fsDiv: 'CFS',
  ...over,
});

const okBody = (n = 7) => jsonResponse({ status: '000', message: '정상', list: fullRowsFor(n) });

describe('요청 형태 (P3-1: fs_div 포함)', () => {
  it('corp_code·bsns_year·reprt_code·fs_div 를 GET 질의로 보낸다', async () => {
    const h = createDartHarness({ db, routes: [{ match: ROUTE, respond: okBody() }] });
    const res = await h.client.getFullStatement(params(), ctx);
    expect(res.kind).toBe('ok');
    expect(h.fetch.calls).toHaveLength(1);
    const call = h.fetch.calls[0]!;
    const url = new URL(call.url);
    expect(url.origin + url.pathname).toBe('https://opendart.test/api/fnlttSinglAcntAll.json');
    expect(call.method).toBe('GET');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      crtfc_key: FAKE_DART_KEY,
      corp_code: code(7),
      bsns_year: '2025',
      reprt_code: '11011',
      fs_div: 'CFS',
    });
    expect(parseFullQuery(call.url)).toEqual({
      corpCode: code(7),
      bsnsYear: 2025,
      reprtCode: '11011',
      fsDiv: 'CFS',
    });
  });

  it('OFS 도 fs_div=OFS 로 보낸다', async () => {
    const h = createDartHarness({ db, routes: [{ match: ROUTE, respond: okBody() }] });
    await h.client.getFullStatement(params({ fsDiv: 'OFS' }), ctx);
    expect(parseFullQuery(h.fetch.calls[0]!.url).fsDiv).toBe('OFS');
  });

  it('성공 응답: 행(원문 필드 보존)과 파싱된 원본 body 를 함께 돌려준다', async () => {
    const h = createDartHarness({ db, routes: [{ match: ROUTE, respond: okBody(7) }] });
    const res = await h.client.getFullStatement(params(), ctx);
    expect(res.kind).toBe('ok');
    if (res.kind !== 'ok') return;
    const src = fullRowsFor(7);
    expect(res.rows).toHaveLength(src.length);
    expect(res.rows[0]).toMatchObject({
      corp_code: code(7),
      sj_div: 'BS',
      account_id: 'ifrs-full_Assets',
      account_nm: '자산총계',
      currency: 'KRW',
    });
    // body 는 zod 기본값이 섞이지 않은 원래 JSON 이다 (원본 보관용)
    expect(res.body).toEqual({ status: '000', message: '정상', list: src });
  });

  // H3 (P3-M4): 000 인데 list 키가 없으면 '빈 목록' 이 아니라 형식 오류다. 빈 목록(no_data)으로 읽으면
  // fin.fetch_full 이 이미 저장된 ok 스냅숏을 no_data 로 덮어쓰기 때문이다
  it('000 인데 list 키가 없으면 형식 오류(DartInvalidResponseError)이다 (빈 목록이 아니다)', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: ROUTE, respond: jsonResponse({ status: '000', message: '정상' }) }],
    });
    await expect(h.client.getFullStatement(params(), ctx)).rejects.toBeInstanceOf(
      DartInvalidResponseError,
    );
  });

  it.each([
    ['list: null', { status: '000', message: '정상', list: null }],
    ['list: 문자열', { status: '000', message: '정상', list: 'x' }],
    ['list: 객체', { status: '000', message: '정상', list: {} }],
  ])('000 인데 %s 이면 형식 오류이다 (배열이 아니면 거부)', async (_n, body) => {
    const h = createDartHarness({
      db,
      routes: [{ match: ROUTE, respond: jsonResponse(body) }],
    });
    await expect(h.client.getFullStatement(params(), ctx)).rejects.toBeInstanceOf(
      DartInvalidResponseError,
    );
  });

  it('000 이고 list 가 빈 배열이면 여전히 빈 목록(ok, rows [])이다', async () => {
    const h = createDartHarness({
      db,
      routes: [
        { match: ROUTE, respond: jsonResponse({ status: '000', message: '정상', list: [] }) },
      ],
    });
    const res = await h.client.getFullStatement(params(), ctx);
    expect(res).toMatchObject({ kind: 'ok', rows: [] });
  });

  it('list 가 없는 000 응답의 형식 오류도 원장에는 시도 1행이 남는다 (호출은 실제로 일어났다)', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: ROUTE, respond: jsonResponse({ status: '000', message: '정상' }) }],
    });
    await h.client.getFullStatement(params(), ctx).catch(() => undefined);
    expect(await ledgerRows(db)).toHaveLength(1);
  });

  it('account_detail·currency 가 빠진 행도 기본값(빈 문자열)으로 받아들이고 원문 body 는 그대로 둔다', async () => {
    const row = fullRowsFor(7)[0]!;
    const { account_detail: _d, currency: _c, ...rest } = row;
    const h = createDartHarness({
      db,
      routes: [
        { match: ROUTE, respond: jsonResponse({ status: '000', message: '정상', list: [rest] }) },
      ],
    });
    const res = await h.client.getFullStatement(params(), ctx);
    expect(res.kind).toBe('ok');
    if (res.kind !== 'ok') return;
    expect(res.rows[0]).toMatchObject({ account_detail: '', currency: '' });
    expect(res.body).toEqual({ status: '000', message: '정상', list: [rest] });
  });
});

describe('원장 (P3-1: 시도당 1행, purpose fin_full, corp_code 기록)', () => {
  it('성공 1회 = 원장 1행: endpoint fnlttSinglAcntAll.json, purpose fin_full, corp_code 는 이 회사', async () => {
    const h = createDartHarness({ db, routes: [{ match: ROUTE, respond: okBody() }] });
    await h.client.getFullStatement(params(), ctx);
    const rows = await ledgerRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      endpoint: 'fnlttSinglAcntAll.json',
      purpose: 'fin_full',
      corpCode: code(7),
      rceptNo: null,
      httpStatus: 200,
      dartStatus: '000',
      errorClass: null,
    });
  });

  it('호출자가 corpCode 를 다르게 넘겨도 원장에는 요청한 회사가 남는다 (단일 회사 호출)', async () => {
    const h = createDartHarness({ db, routes: [{ match: ROUTE, respond: okBody() }] });
    await h.client.getFullStatement(params(), { purpose: 'fin_full', corpCode: code(99) });
    expect((await ledgerRows(db))[0]!.corpCode).toBe(code(7));
  });

  it('5xx 재시도는 시도마다 원장 1행이다 (두 번 실패 후 성공 = 3행, 모두 fin_full)', async () => {
    const h = createDartHarness({
      db,
      routes: [
        {
          match: ROUTE,
          respond: [
            new Response('x', { status: 503 }),
            new Response('x', { status: 503 }),
            okBody(),
          ],
        },
      ],
    });
    expect((await h.client.getFullStatement(params(), ctx)).kind).toBe('ok');
    const rows = await ledgerRows(db);
    expect(rows.map((r) => [r.httpStatus, r.errorClass])).toEqual([
      [503, 'http_5xx'],
      [503, 'http_5xx'],
      [200, null],
    ]);
    expect(rows.every((r) => r.purpose === 'fin_full' && r.corpCode === code(7))).toBe(true);
  });

  it('5xx 재시도가 소진되면 오류이고 시도 횟수만큼 원장 행이 남는다', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: ROUTE, respond: new Response('x', { status: 500 }) }],
    });
    await expect(h.client.getFullStatement(params(), ctx)).rejects.toMatchObject({
      retryable: true,
      errorClass: 'http_5xx',
    });
    expect(await ledgerRows(db)).toHaveLength(h.fetch.calls.length);
    expect(h.fetch.calls.length).toBeGreaterThan(1);
  });
});

describe('013 = 데이터 없음 (P3-4)', () => {
  it('013 은 no_data 이고 오류가 아니다. 원장에는 dart 013 으로 1행, 재시도 없음', async () => {
    const h = createDartHarness({ db, routes: [{ match: ROUTE, respond: statusJson('013') }] });
    expect(await h.client.getFullStatement(params(), ctx)).toEqual({ kind: 'no_data' });
    const rows = await ledgerRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ httpStatus: 200, dartStatus: '013', errorClass: null });
    expect(h.sleep.calls).toHaveLength(0);
  });
});

describe('HTML-200 → DartUnparseableResponseError (P3-3, ADR-087)', () => {
  it('HTTP 200 + HTML 본문은 DartUnparseableResponseError(invalid_response, 재시도 없음)이고 원장에 http 200 / dart null', async () => {
    const h = createDartHarness({ db, routes: [{ match: ROUTE, respond: htmlResponse() }] });
    const err = await h.client.getFullStatement(params(), ctx).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DartUnparseableResponseError);
    expect(err).toBeInstanceOf(DartInvalidResponseError);
    expect(err).toMatchObject({ errorClass: 'invalid_response', retryable: false });
    expect((err as Error).message).not.toContain(HTML_SENTINEL);
    expect((err as Error).message).not.toContain(FAKE_DART_KEY);
    expect(h.fetch.calls).toHaveLength(1);
    const rows = await ledgerRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      purpose: 'fin_full',
      corpCode: code(7),
      httpStatus: 200,
      dartStatus: null,
      errorClass: 'invalid_response',
    });
  });

  it('빈 본문·깨진 JSON·일반 텍스트도 같은 오류다', async () => {
    for (const body of ['', '{"broken": ', 'plain text']) {
      await truncateAll(db);
      const h = createDartHarness({
        db,
        routes: [{ match: ROUTE, respond: textResponse(body, { status: 200 }) }],
      });
      await expect(h.client.getFullStatement(params(), ctx), body).rejects.toBeInstanceOf(
        DartUnparseableResponseError,
      );
    }
  });
});

describe('크기 초과·응답 형식 오류', () => {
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
    const err = await h.client.getFullStatement(params(), ctx).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DartInvalidResponseError);
    expect(err).not.toBeInstanceOf(DartUnparseableResponseError);
    expect(err).not.toBeInstanceOf(DartResponseTooLargeError);
    expect((err as Error).message).toBe('OpenDART 응답이 너무 큽니다.');
    expect(await ledgerRows(db)).toHaveLength(1);
  });

  it('000 인데 필수 필드가 빠진 행(스키마 위반)은 DartInvalidResponseError 이다', async () => {
    const h = createDartHarness({
      db,
      routes: [
        {
          match: ROUTE,
          respond: jsonResponse({ status: '000', message: '정상', list: [{ corp_code: code(7) }] }),
        },
      ],
    });
    const err = await h.client.getFullStatement(params(), ctx).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DartInvalidResponseError);
    expect(err).not.toBeInstanceOf(DartUnparseableResponseError);
    expect((err as Error).message).toBe('fnlttSinglAcntAll.json 응답 형식이 올바르지 않습니다.');
  });
});

describe('요청 오류 코드', () => {
  it.each(['021', '100'])(
    '%s 는 DartApiStatusError(재시도 없음)이고 원장에 해당 상태로 1행 남는다',
    async (status) => {
      const h = createDartHarness({ db, routes: [{ match: ROUTE, respond: statusJson(status) }] });
      const err = await h.client.getFullStatement(params(), ctx).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(DartApiStatusError);
      expect(err).toMatchObject({ dartStatus: status, retryable: false });
      const rows = await ledgerRows(db);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ dartStatus: status, purpose: 'fin_full' });
      expect(h.sleep.calls).toHaveLength(0);
    },
  );
});

describe('잘못된 인자는 원장·가드·네트워크 호출 전에 TypeError', () => {
  const bad: Array<[string, () => FullStatementParams]> = [
    ['7자리 회사 코드', () => params({ corpCode: '0000007' })],
    ['숫자가 아닌 회사 코드', () => params({ corpCode: '0000000a' })],
    ['쉼표가 섞인 회사 코드(주입 시도)', () => params({ corpCode: '00000001,00000002' })],
    ['빈 회사 코드', () => params({ corpCode: '' })],
    ['연도 3자리', () => params({ bsnsYear: 999 })],
    ['연도 범위 밖(1999)', () => params({ bsnsYear: 1999 })],
    ['연도 범위 밖(2101)', () => params({ bsnsYear: 2101 })],
    ['소수 연도', () => params({ bsnsYear: 2025.5 })],
    ['NaN 연도', () => params({ bsnsYear: Number.NaN })],
    ['잘못된 reprt_code', () => params({ reprtCode: '11015' as DartReprtCode })],
    ['잘못된 fs_div', () => params({ fsDiv: 'XXX' as 'CFS' })],
    ['소문자 fs_div', () => params({ fsDiv: 'cfs' as 'CFS' })],
  ];
  it.each(bad)('%s → TypeError, 원장 0행, fetch 0회', async (_name, make) => {
    const h = createDartHarness({ db, routes: [{ match: ROUTE, respond: okBody() }] });
    await expect(h.client.getFullStatement(make(), ctx)).rejects.toBeInstanceOf(TypeError);
    expect(h.fetch.calls).toHaveLength(0);
    expect(await ledgerRows(db)).toHaveLength(0);
  });

  it('유효한 reprt_code 4개와 연도 경계 2000/2100 은 받아들인다', async () => {
    const h = createDartHarness({ db, routes: [{ match: ROUTE, respond: okBody() }] });
    for (const reprtCode of ['11011', '11012', '11013', '11014'] as const) {
      await h.client.getFullStatement(params({ reprtCode }), ctx);
    }
    await h.client.getFullStatement(params({ bsnsYear: 2000 }), ctx);
    await h.client.getFullStatement(params({ bsnsYear: 2100 }), ctx);
    expect(h.fetch.calls.map((c) => parseFullQuery(c.url).reprtCode)).toEqual([
      '11011',
      '11012',
      '11013',
      '11014',
      '11011',
      '11011',
    ]);
  });
});

describe('소프트 상한 (fin_full 은 소프트 상한 대상)', () => {
  it('상한에 도달하면 DartSoftCapError 로 거부되고 fetch·원장 기록이 없다. 정기 폴링은 상한과 무관하다', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: ROUTE, respond: okBody() }],
      overrides: { softCap: 1 },
    });
    await h.client.getFullStatement(params(), ctx);
    await expect(h.client.getFullStatement(params({ fsDiv: 'OFS' }), ctx)).rejects.toBeInstanceOf(
      DartSoftCapError,
    );
    expect(h.fetch.calls).toHaveLength(1);
    expect(await ledgerRows(db)).toHaveLength(1);
    await expect(
      assertDartCallAllowed(db, { now: h.clock.now(), purpose: 'fin_full', softCap: 1 }),
    ).rejects.toBeInstanceOf(DartSoftCapError);
    await expect(
      assertDartCallAllowed(db, { now: h.clock.now(), purpose: 'poll', softCap: 1 }),
    ).resolves.toBeUndefined();
  });
});

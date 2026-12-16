// P4-M1 (P4-1·P4-3·P4-21): 지분 OpenDART 클라이언트 — 엔드포인트별 정확한 질의 키(majorstock = corp_code 만, DS002 = corp_code·bsns_year·reprt_code,
// D001 = list.json 인자 일체), 시도당 원장 1행(purpose ownership, 재시도 포함), 013 = no_data, 000 인데 list 가 없거나 객체 배열이 아니면 형식 오류,
// HTML-200, 잘못된 인자는 원장·가드·네트워크 전에 TypeError, DS002 비표준 503(resultCode 본문)은 재시도 없는 dart_db_error 1행,
// 그 밖의 엔드포인트의 5xx 는 기존대로 재시도, 인증키 비노출. 실제 OpenDART 는 호출하지 않는다 (가짜 fetch).
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fetchAllListPages, PartialListError } from '@/core/ingestion/fetch-list';
import { assertDartCallAllowed } from '@/core/opendart/guard';
import {
  DartHttpError,
  DartInvalidResponseError,
  DartSoftCapError,
  DartUnparseableResponseError,
  type DartReprtCode,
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
import { HTML_SENTINEL, htmlResponse } from '../../support/fin-bulk';
import {
  HOLDER,
  CHANGE,
  MAJOR,
  TOTAL,
  code,
  d001Item,
  holderRow,
  majorRow,
  parseOwnQuery,
} from '../../support/ownership';

const { db, close } = createTestDb();
const ctx = { purpose: 'ownership' as const };
const CORP = code(7);

beforeEach(async () => {
  clearRegisteredSecrets();
  await truncateAll(db);
});
afterEach(() => clearRegisteredSecrets());
afterAll(async () => close());

const okRows = (rows: unknown[]) => jsonResponse({ status: '000', message: '정상', list: rows });
const period = (
  over: Partial<{ corpCode: string; bsnsYear: number; reprtCode: DartReprtCode }> = {},
) => ({
  corpCode: CORP,
  bsnsYear: 2025,
  reprtCode: '11011' as DartReprtCode,
  ...over,
});

describe('P4-1 요청 형태: 엔드포인트별 정확한 질의 키', () => {
  it('majorstock: 질의는 crtfc_key 와 corp_code 뿐이다 (페이징 인자를 보내지 않는다)', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: MAJOR, respond: okRows([majorRow(7, 1)]) }],
    });
    const res = await h.client.getMajorStock({ corpCode: CORP }, ctx);
    expect(res.kind).toBe('ok');
    expect(h.fetch.calls).toHaveLength(1);
    const call = h.fetch.calls[0]!;
    const url = new URL(call.url);
    expect(url.origin + url.pathname).toBe('https://opendart.test/api/majorstock.json');
    expect(call.method).toBe('GET');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      crtfc_key: FAKE_DART_KEY,
      corp_code: CORP,
    });
    expect([...url.searchParams.keys()].sort()).toEqual(['corp_code', 'crtfc_key']);
  });

  it.each([
    ['getMajorHolders', HOLDER, 'hyslrSttus.json'],
    ['getMajorHolderChanges', CHANGE, 'hyslrChgSttus.json'],
    ['getStockTotals', TOTAL, 'stockTotqySttus.json'],
  ] as const)(
    '%s: 질의는 crtfc_key·corp_code·bsns_year·reprt_code 뿐이고 %s 로 간다',
    async (method, route, file) => {
      const h = createDartHarness({
        db,
        routes: [{ match: route, respond: okRows([holderRow(7, 2025, 1)]) }],
      });
      const res = await h.client[method](period({ bsnsYear: 2023 }), ctx);
      expect(res.kind).toBe('ok');
      const url = new URL(h.fetch.calls[0]!.url);
      expect(url.origin + url.pathname).toBe(`https://opendart.test/api/${file}`);
      expect(Object.fromEntries(url.searchParams)).toEqual({
        crtfc_key: FAKE_DART_KEY,
        corp_code: CORP,
        bsns_year: '2023',
        reprt_code: '11011',
      });
      expect(parseOwnQuery(h.fetch.calls[0]!.url)).toMatchObject({
        corpCode: CORP,
        bsnsYear: 2023,
        reprtCode: '11011',
      });
    },
  );

  it('D001: list.json 으로 corp_code·bgn_de=20150101·end_de·page_no·page_count=100·pblntf_detail_ty=D001·last_reprt_at=Y 를 보낸다', async () => {
    const h = createDartHarness({
      db,
      routes: [
        {
          match: '/list.json',
          respond: jsonResponse({
            status: '000',
            message: '정상',
            page_no: 1,
            page_count: 100,
            total_count: 1,
            total_page: 1,
            list: [d001Item(7, 1)],
          }),
        },
      ],
    });
    await fetchAllListPages({
      client: h.client,
      corpCode: CORP,
      bgnDe: '20150101',
      endDe: '20261215',
      pageCount: 100,
      pblntfDetailTy: 'D001',
      lastReprtAt: 'Y',
      purpose: 'ownership',
      maxPages: 10,
    });
    const params = Object.fromEntries(new URL(h.fetch.calls[0]!.url).searchParams);
    expect(params).toEqual({
      crtfc_key: FAKE_DART_KEY,
      corp_code: CORP,
      bgn_de: '20150101',
      end_de: '20261215',
      page_no: '1',
      page_count: '100',
      pblntf_detail_ty: 'D001',
      last_reprt_at: 'Y',
    });
    const rows = await ledgerRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ endpoint: 'list.json', purpose: 'ownership', corpCode: CORP });
  });

  // 실제 클라이언트는 rcept_no 가 문자열이 아닌 응답을 통째로 거부(invalid_response)하므로,
  // fetchAllListPages 의 방어 계층은 클라이언트 자리에 가짜 listFilings 를 넣어 확인한다
  describe('fetchAllListPages droppedNoRceptNo', () => {
    const baseParams = {
      corpCode: CORP,
      bgnDe: '20150101',
      endDe: '20261215',
      pageCount: 100,
      pblntfDetailTy: 'D001',
      lastReprtAt: 'Y' as const,
      purpose: 'ownership' as const,
      maxPages: 10,
    };
    type Item = ReturnType<typeof d001Item>;
    const page = (pageNo: number, list: unknown[], totalPage = 1) => ({
      status: '000',
      message: '정상',
      pageNo,
      pageCount: 100,
      totalCount: list.length,
      totalPage,
      list: list as Item[],
    });
    const stubClient = (pages: ReturnType<typeof page>[]) => ({
      listFilings: async (p: { pageNo: number }) => pages[p.pageNo - 1]!,
    });
    const noKey = (serial: number) => {
      const { rcept_no: _omit, ...rest } = d001Item(7, serial);
      return rest;
    };

    it('rcept_no 가 문자열이 아닌 항목(없음·null·숫자)을 버리고 개수를 센다', async () => {
      const client = stubClient([
        page(1, [
          d001Item(7, 1),
          noKey(2),
          { ...d001Item(7, 3), rcept_no: null },
          { ...d001Item(7, 4), rcept_no: 20190305000004 },
        ]),
      ]);
      const res = await fetchAllListPages({ client, ...baseParams });
      expect(res.droppedNoRceptNo).toBe(3);
      expect(res.items.map((i) => i.rcept_no)).toEqual([d001Item(7, 1).rcept_no]);
    });

    it('정상 응답이면 0 이고, 중복 접수번호는 버린 항목으로 세지 않는다', async () => {
      const client = stubClient([page(1, [d001Item(7, 1), d001Item(7, 1), d001Item(7, 2)])]);
      const res = await fetchAllListPages({ client, ...baseParams });
      expect(res.droppedNoRceptNo).toBe(0);
      expect(res.items).toHaveLength(2);
    });

    it('여러 페이지에 걸친 항목을 모두 합산한다', async () => {
      const client = stubClient([
        page(1, [d001Item(7, 1), noKey(2)], 2),
        page(2, [d001Item(7, 3), noKey(4)], 2),
      ]);
      const res = await fetchAllListPages({ client, ...baseParams });
      expect(res.totalPage).toBe(2);
      expect(res.droppedNoRceptNo).toBe(2);
      expect(res.items).toHaveLength(2);
    });

    it('1페이지를 다시 읽으면(total_count 변동) 다시 읽은 응답의 항목도 센다', async () => {
      let call = 0;
      const client = {
        listFilings: async () => {
          call++;
          if (call === 1) return { ...page(1, [d001Item(7, 1), noKey(2)], 2), totalCount: 3 };
          if (call === 2) return page(2, [d001Item(7, 3)], 2);
          return { ...page(1, [d001Item(7, 1), noKey(2)], 2), totalCount: 4 };
        },
      };
      const res = await fetchAllListPages({ client, ...baseParams });
      expect(res.reread).toBe(true);
      expect(res.droppedNoRceptNo).toBe(2); // 처음 1페이지 1건 + 다시 읽은 1페이지 1건
    });

    it('페이징 도중 실패하면 그때까지 센 값이 PartialListError.partial 에 담긴다', async () => {
      const client = {
        listFilings: async (p: { pageNo: number }) => {
          if (p.pageNo === 1) return page(1, [d001Item(7, 1), noKey(2)], 2);
          throw new Error('boom');
        },
      };
      const err = await fetchAllListPages({ client, ...baseParams }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PartialListError);
      expect((err as PartialListError).partial.droppedNoRceptNo).toBe(1);
    });
  });

  it('인증키는 질의에만 쓰이고 로그·원장 어디에도 남지 않는다 (성공·오류 경로 모두)', async () => {
    const h = createDartHarness({
      db,
      routes: [
        { match: MAJOR, respond: okRows([majorRow(7, 1)]) },
        { match: HOLDER, respond: new Response('x', { status: 500 }) },
      ],
    });
    await h.client.getMajorStock({ corpCode: CORP }, ctx);
    await h.client.getMajorHolders(period(), ctx).catch(() => undefined);
    expect(h.fetch.calls[0]!.url).toContain(`crtfc_key=${FAKE_DART_KEY}`);
    expect(h.captured.text()).not.toContain(FAKE_DART_KEY);
    expect(JSON.stringify(await ledgerRows(db))).not.toContain(FAKE_DART_KEY);
  });
});

describe('P4-1 원장: 시도당 1행, purpose ownership, corp_code 는 이 회사', () => {
  it('성공 1회 = 원장 1행 (엔드포인트별), 호출자가 다른 corpCode 를 넘겨도 요청한 회사가 남는다', async () => {
    const h = createDartHarness({
      db,
      routes: [
        { match: MAJOR, respond: okRows([majorRow(7, 1)]) },
        { match: HOLDER, respond: okRows([holderRow(7, 2025, 1)]) },
        { match: CHANGE, respond: okRows([holderRow(7, 2025, 1)]) },
        { match: TOTAL, respond: okRows([holderRow(7, 2025, 1)]) },
      ],
    });
    await h.client.getMajorStock({ corpCode: CORP }, { purpose: 'ownership', corpCode: code(99) });
    await h.client.getMajorHolders(period(), ctx);
    await h.client.getMajorHolderChanges(period(), ctx);
    await h.client.getStockTotals(period(), ctx);
    const rows = await ledgerRows(db);
    expect(rows.map((r) => r.endpoint)).toEqual([
      'majorstock.json',
      'hyslrSttus.json',
      'hyslrChgSttus.json',
      'stockTotqySttus.json',
    ]);
    expect(
      rows.every(
        (r) =>
          r.purpose === 'ownership' &&
          r.corpCode === CORP &&
          r.httpStatus === 200 &&
          r.dartStatus === '000' &&
          r.errorClass === null,
      ),
    ).toBe(true);
  });

  it('5xx 재시도는 시도마다 원장 1행이다 (두 번 실패 후 성공 = 3행, 모두 ownership)', async () => {
    const h = createDartHarness({
      db,
      routes: [
        {
          match: MAJOR,
          respond: [
            new Response('x', { status: 503 }),
            new Response('x', { status: 503 }),
            okRows([majorRow(7, 1)]),
          ],
        },
      ],
    });
    expect((await h.client.getMajorStock({ corpCode: CORP }, ctx)).kind).toBe('ok');
    const rows = await ledgerRows(db);
    expect(rows.map((r) => [r.httpStatus, r.errorClass])).toEqual([
      [503, 'http_5xx'],
      [503, 'http_5xx'],
      [200, null],
    ]);
    expect(rows.every((r) => r.purpose === 'ownership' && r.corpCode === CORP)).toBe(true);
    expect(rows).toHaveLength(h.fetch.calls.length);
  });

  it('majorstock 의 일반 5xx(resultCode 본문 없음)는 기존대로 재시도하고 시도 횟수만큼 원장 행이 남는다', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: MAJOR, respond: new Response('x', { status: 500 }) }],
    });
    await expect(h.client.getMajorStock({ corpCode: CORP }, ctx)).rejects.toMatchObject({
      retryable: true,
      errorClass: 'http_5xx',
    });
    expect(h.fetch.calls.length).toBeGreaterThan(1);
    expect(await ledgerRows(db)).toHaveLength(h.fetch.calls.length);
  });

  it('소프트 상한에 도달하면 ownership 호출은 막히고 fetch·원장 행이 없다', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: MAJOR, respond: okRows([majorRow(7, 1)]) }],
      overrides: { softCap: 1 },
    });
    await h.client.getMajorStock({ corpCode: CORP }, ctx); // 상한 1 소진
    await expect(h.client.getMajorStock({ corpCode: CORP }, ctx)).rejects.toBeInstanceOf(
      DartSoftCapError,
    );
    expect(h.fetch.calls).toHaveLength(1);
    expect(await ledgerRows(db)).toHaveLength(1);
    await expect(
      assertDartCallAllowed(db, { now: h.clock.now(), purpose: 'ownership', softCap: 1 }),
    ).rejects.toBeInstanceOf(DartSoftCapError);
  });
});

describe('P4-3 013 · list 형식 · HTML-200', () => {
  it.each([
    ['getMajorStock', MAJOR, () => ({ corpCode: CORP })],
    ['getMajorHolders', HOLDER, () => period()],
    ['getMajorHolderChanges', CHANGE, () => period()],
    ['getStockTotals', TOTAL, () => period()],
  ] as const)(
    '%s: 013 은 no_data 이고 오류가 아니다 (원장 dart 013 1행, 재시도 없음)',
    async (method, route, args) => {
      const h = createDartHarness({ db, routes: [{ match: route, respond: statusJson('013') }] });
      const res = await (h.client[method] as (p: unknown, c: typeof ctx) => Promise<unknown>)(
        args(),
        ctx,
      );
      expect(res).toEqual({ kind: 'no_data' });
      const rows = await ledgerRows(db);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ httpStatus: 200, dartStatus: '013', errorClass: null });
      expect(h.sleep.calls).toHaveLength(0);
    },
  );

  it.each([
    ['list 없음', { status: '000', message: '정상' }],
    ['list: null', { status: '000', message: '정상', list: null }],
    ['list: 문자열', { status: '000', message: '정상', list: 'x' }],
    ['list: 객체', { status: '000', message: '정상', list: {} }],
    ['list: 숫자 배열', { status: '000', message: '정상', list: [1, 2] }],
  ])(
    '000 인데 %s 이면 DartInvalidResponseError 이다 (빈 목록·no_data 로 읽지 않는다)',
    async (_n, body) => {
      for (const [method, route] of [
        ['getMajorStock', MAJOR],
        ['getMajorHolders', HOLDER],
      ] as const) {
        const h = createDartHarness({
          db,
          routes: [{ match: route, respond: jsonResponse(body) }],
        });
        const p = method === 'getMajorStock' ? { corpCode: CORP } : period();
        await expect(
          (h.client[method] as (p: unknown, c: typeof ctx) => Promise<unknown>)(p, ctx),
        ).rejects.toBeInstanceOf(DartInvalidResponseError);
      }
    },
  );

  it('형식 오류도 원장에는 시도 1행이 남는다 (호출은 실제로 일어났다)', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: MAJOR, respond: jsonResponse({ status: '000', message: '정상' }) }],
    });
    await h.client.getMajorStock({ corpCode: CORP }, ctx).catch(() => undefined);
    expect(await ledgerRows(db)).toHaveLength(1);
  });

  it('000 이고 list 가 빈 배열이면 ok(rows [])이다', async () => {
    const h = createDartHarness({ db, routes: [{ match: MAJOR, respond: okRows([]) }] });
    expect(await h.client.getMajorStock({ corpCode: CORP }, ctx)).toEqual({ kind: 'ok', rows: [] });
  });

  it('행의 필드는 클라이언트가 검증하지 않고 원래 객체 그대로 돌려준다 (행별 검증은 적재 단계)', async () => {
    const weird = { rcept_no: 'not-a-number', stkqy: 12345, extra: null };
    const h = createDartHarness({ db, routes: [{ match: MAJOR, respond: okRows([weird]) }] });
    const res = await h.client.getMajorStock({ corpCode: CORP }, ctx);
    expect(res).toEqual({ kind: 'ok', rows: [weird] });
  });

  it('HTML-200 은 DartUnparseableResponseError(invalid_response, 재시도 없음), 본문·키는 메시지에 없다', async () => {
    const h = createDartHarness({ db, routes: [{ match: MAJOR, respond: htmlResponse() }] });
    const err = await h.client.getMajorStock({ corpCode: CORP }, ctx).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DartUnparseableResponseError);
    expect(err).toMatchObject({ errorClass: 'invalid_response', retryable: false });
    expect((err as Error).message).not.toContain(HTML_SENTINEL);
    expect((err as Error).message).not.toContain(FAKE_DART_KEY);
    expect(h.fetch.calls).toHaveLength(1);
    expect((await ledgerRows(db))[0]).toMatchObject({
      purpose: 'ownership',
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
        routes: [{ match: HOLDER, respond: textResponse(body, { status: 200 }) }],
      });
      await expect(h.client.getMajorHolders(period(), ctx)).rejects.toBeInstanceOf(
        DartUnparseableResponseError,
      );
    }
  });
});

describe('P4-1 잘못된 인자: 원장·가드·네트워크 전에 TypeError (결정적 503 방지, ADR-118)', () => {
  const methods = ['getMajorHolders', 'getMajorHolderChanges', 'getStockTotals'] as const;

  it.each(['11010', '11015', '', '11011 ', 'abc'])(
    '허용하지 않는 reprt_code %j → TypeError, fetch 0회, 원장 0행',
    async (bad) => {
      for (const method of methods) {
        const h = createDartHarness({ db, routes: [{ match: '.json', respond: okRows([]) }] });
        await expect(
          h.client[method](period({ reprtCode: bad as DartReprtCode }), ctx),
        ).rejects.toBeInstanceOf(TypeError);
        expect(h.fetch.calls).toHaveLength(0);
      }
      expect(await ledgerRows(db)).toHaveLength(0);
    },
  );

  it.each([1999, 2101, 2025.5, Number.NaN, -1])(
    'bsns_year %s → TypeError, fetch 0회, 원장 0행',
    async (bad) => {
      for (const method of methods) {
        const h = createDartHarness({ db, routes: [{ match: '.json', respond: okRows([]) }] });
        await expect(h.client[method](period({ bsnsYear: bad }), ctx)).rejects.toBeInstanceOf(
          TypeError,
        );
        expect(h.fetch.calls).toHaveLength(0);
      }
      expect(await ledgerRows(db)).toHaveLength(0);
    },
  );

  it.each(['abc', '1234567', '123456789', '0012638a', '00126380,00164779', ''])(
    'corp_code %j → TypeError (majorstock·DS002 모두), fetch 0회, 원장 0행',
    async (bad) => {
      const h = createDartHarness({ db, routes: [{ match: '.json', respond: okRows([]) }] });
      await expect(h.client.getMajorStock({ corpCode: bad }, ctx)).rejects.toBeInstanceOf(
        TypeError,
      );
      for (const method of methods) {
        await expect(h.client[method](period({ corpCode: bad }), ctx)).rejects.toBeInstanceOf(
          TypeError,
        );
      }
      expect(h.fetch.calls).toHaveLength(0);
      expect(await ledgerRows(db)).toHaveLength(0);
    },
  );

  it('유효한 4개 reprt_code 는 모두 통과한다 (허용 목록)', async () => {
    const h = createDartHarness({ db, routes: [{ match: HOLDER, respond: okRows([]) }] });
    for (const reprtCode of ['11011', '11012', '11013', '11014'] as const) {
      await expect(h.client.getMajorHolders(period({ reprtCode }), ctx)).resolves.toBeDefined();
    }
    expect(h.fetch.calls).toHaveLength(4);
  });
});

describe('ADR-118 DS002 비표준 503 → 재시도 없는 dart_db_error', () => {
  const nonStandard = () =>
    jsonResponse(
      { resultCode: 'DB error', resultMsg: '합성 서버 내부 오류 본문 SENTINEL_503_BODY' },
      { status: 503 },
    );

  it.each([
    ['getMajorHolders', HOLDER],
    ['getMajorHolderChanges', CHANGE],
    ['getStockTotals', TOTAL],
  ] as const)(
    '%s: resultCode 본문의 503 은 1번만 호출하고 재시도하지 않으며 errorClass dart_db_error, 원장 1행',
    async (method, route) => {
      const h = createDartHarness({ db, routes: [{ match: route, respond: nonStandard() }] });
      const err = await h.client[method](period(), ctx).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(DartHttpError);
      expect(err).toMatchObject({ httpStatus: 503, retryable: false, errorClass: 'dart_db_error' });
      expect(h.fetch.calls).toHaveLength(1);
      expect(h.sleep.calls).toHaveLength(0);
      const rows = await ledgerRows(db);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        purpose: 'ownership',
        endpoint: expect.stringMatching(/\.json$/),
        httpStatus: 503,
        errorClass: 'dart_db_error',
      });
      // 본문 내용은 오류 메시지·원장에 새지 않는다
      expect((err as Error).message).not.toContain('SENTINEL_503_BODY');
      expect(JSON.stringify(rows)).not.toContain('SENTINEL_503_BODY');
    },
  );

  it('DS002 의 resultCode 없는 503 은 기존대로 재시도한다 (비표준 판별은 resultCode 본문일 때만)', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: HOLDER, respond: new Response('plain', { status: 503 }) }],
    });
    await expect(h.client.getMajorHolders(period(), ctx)).rejects.toMatchObject({
      retryable: true,
      errorClass: 'http_5xx',
    });
    expect(h.fetch.calls.length).toBeGreaterThan(1);
  });

  it('DS002 의 JSON 이지만 resultCode 키가 없는 503 도 재시도한다', async () => {
    const h = createDartHarness({
      db,
      routes: [
        { match: HOLDER, respond: jsonResponse({ status: '800', message: 'x' }, { status: 503 }) },
      ],
    });
    await expect(h.client.getMajorHolders(period(), ctx)).rejects.toMatchObject({
      retryable: true,
    });
    expect(h.fetch.calls.length).toBeGreaterThan(1);
  });

  it('회귀: majorstock 과 list.json 의 resultCode 본문 5xx 는 기존대로 재시도한다 (DS002 만 비표준 판별)', async () => {
    for (const [route, call] of [
      [
        MAJOR,
        (h: ReturnType<typeof createDartHarness>) =>
          h.client.getMajorStock({ corpCode: CORP }, ctx),
      ],
      [
        '/list.json',
        (h: ReturnType<typeof createDartHarness>) =>
          h.client.listFilings(
            { corpCode: CORP, bgnDe: '20260101', endDe: '20260301', pageNo: 1, pageCount: 100 },
            ctx,
          ),
      ],
    ] as const) {
      await truncateAll(db);
      const h = createDartHarness({ db, routes: [{ match: route, respond: nonStandard() }] });
      await expect(call(h)).rejects.toMatchObject({ retryable: true, errorClass: 'http_5xx' });
      expect(h.fetch.calls.length).toBeGreaterThan(1);
    }
  });

  it('회귀: 기존 DartHttpError(인자 1개)의 동작은 그대로다 (5xx 재시도 가능, 4xx 불가)', () => {
    expect(new DartHttpError(503)).toMatchObject({ retryable: true, errorClass: 'http_5xx' });
    expect(new DartHttpError(404)).toMatchObject({ retryable: false, errorClass: 'http_4xx' });
    expect(new DartHttpError(503, { retryable: false, errorClass: 'dart_db_error' })).toMatchObject(
      {
        retryable: false,
        errorClass: 'dart_db_error',
      },
    );
    // 짧은 코드 형식이 아닌 errorClass 는 받지 않고 기본 분류로 되돌린다
    expect(new DartHttpError(503, { errorClass: 'Bad Class!' }).errorClass).toBe('http_5xx');
  });
});

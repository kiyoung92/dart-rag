// OpenDART 클라이언트 핵심 (가짜 fetch): 000/013 성공, 014 → NotFound(JSON/XML), 요청 형태,
// 요청 오류 코드(021/100/101/미정의) 재시도 없음, 응답 형식 오류. 원장 1행/HTTP 시도.
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DartAbortedError,
  DartApiStatusError,
  DartHttpError,
  DartInvalidResponseError,
  DartNotFoundError,
  DartResponseTooLargeError,
} from '@/core/opendart/types';
import { clearRegisteredSecrets } from '@/core/shared/logger';
import { systemState } from '@/db/schema/ops';
import {
  FAKE_DART_KEY,
  createDartHarness,
  currentHalt,
  ledgerRows,
  listJson,
  sampleItem,
  statusJson,
  statusXml,
  zipResponse,
} from '../../support/dart-client';
import { createTestDb, truncateAll } from '../../support/db';

const { db, close } = createTestDb();
const ctxPoll = { purpose: 'poll' as const };
const listParams = {
  corpCode: '00126380',
  bgnDe: '20260223',
  endDe: '20260302',
  pageNo: 1,
  pageCount: 100,
};

beforeEach(async () => {
  clearRegisteredSecrets();
  await truncateAll(db);
});
afterEach(() => clearRegisteredSecrets());
afterAll(async () => close());

describe('list.json 성공 (000)', () => {
  it('항목을 파싱하고 요청 파라미터를 올바르게 만든다', async () => {
    const h = createDartHarness({
      db,
      routes: [
        {
          match: '/list.json',
          respond: listJson([sampleItem()], { total_count: '1', total_page: '1' }),
        },
      ],
    });
    const res = await h.client.listFilings(listParams, ctxPoll);
    expect(res).toMatchObject({
      status: '000',
      pageNo: 1,
      pageCount: 100,
      totalCount: 1,
      totalPage: 1,
    });
    expect(res.list).toHaveLength(1);
    expect(res.list[0]).toMatchObject({ rcept_no: '20260302000001', corp_cls: 'Y' });

    expect(h.fetch.calls).toHaveLength(1);
    const url = new URL(h.fetch.calls[0]!.url);
    expect(url.origin + url.pathname).toBe('https://opendart.test/api/list.json');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      crtfc_key: FAKE_DART_KEY,
      corp_code: '00126380',
      bgn_de: '20260223',
      end_de: '20260302',
      page_no: '1',
      page_count: '100',
    });
    expect(h.fetch.calls[0]!.method).toBe('GET');
  });

  it('pblntf_ty 는 지정했을 때만 보낸다', async () => {
    const h = createDartHarness({ db, routes: [{ match: '/list.json', respond: listJson([]) }] });
    await h.client.listFilings({ ...listParams, pblntfTy: 'B' }, ctxPoll);
    expect(new URL(h.fetch.calls[0]!.url).searchParams.get('pblntf_ty')).toBe('B');
  });

  it('원장에 정확히 1행이 기록되고 키가 어디에도 없다', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: '/list.json', respond: listJson([sampleItem()]) }],
    });
    await h.client.listFilings(listParams, { purpose: 'poll', corpCode: '00126380' });
    const rows = await ledgerRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      endpoint: 'list.json',
      purpose: 'poll',
      corpCode: '00126380',
      rceptNo: null,
      httpStatus: 200,
      dartStatus: '000',
      errorClass: null,
      kstDate: '2026-03-02',
    });
    expect(JSON.stringify(rows)).not.toContain(FAKE_DART_KEY);
    expect(await currentHalt(db)).toBeNull();
  });

  it('숫자 필드가 문자열이어도 숫자로 변환한다 (OpenDART 실제 형식)', async () => {
    const h = createDartHarness({
      db,
      routes: [
        {
          match: '/list.json',
          respond: listJson([sampleItem()], {
            page_no: '2',
            page_count: '100',
            total_count: '250',
            total_page: '3',
          }),
        },
      ],
    });
    const res = await h.client.listFilings({ ...listParams, pageNo: 2 }, ctxPoll);
    expect(res).toMatchObject({ pageNo: 2, pageCount: 100, totalCount: 250, totalPage: 3 });
  });

  it('필수 필드가 빠진 항목은 invalid_response 로 거부 (재시도 안 함)', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: '/list.json', respond: listJson([{ corp_code: '00126380' }]) }],
    });
    await expect(h.client.listFilings(listParams, ctxPoll)).rejects.toBeInstanceOf(
      DartInvalidResponseError,
    );
    expect(h.fetch.calls).toHaveLength(1);
  });
});

describe('013 (조회된 데이터 없음) — AC13 core', () => {
  it('성공으로 취급해 빈 목록을 돌려주고 halt 가 걸리지 않는다', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: '/list.json', respond: statusJson('013', '조회된 데이타가 없습니다.') }],
    });
    const res = await h.client.listFilings(listParams, ctxPoll);
    expect(res).toMatchObject({ status: '013', totalCount: 0, totalPage: 0, list: [], pageNo: 1 });
    expect(await currentHalt(db)).toBeNull();
    const rows = await ledgerRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ dartStatus: '013', errorClass: null });
    expect(h.sleep.calls).toEqual([]);
  });
});

describe('014 (파일 없음) — AC24 core', () => {
  it('document.xml 의 JSON 014 → DartNotFoundError, 재시도·halt 없음', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: '/document.xml', respond: statusJson('014', '파일이 존재하지 않습니다.') }],
    });
    const err = await h.client
      .downloadDocument('20260302000001', { purpose: 'document' })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DartNotFoundError);
    expect(err).toMatchObject({ dartStatus: '014', retryable: false });
    expect(h.fetch.calls).toHaveLength(1);
    expect(h.sleep.calls).toEqual([]);
    expect(await currentHalt(db)).toBeNull();
    const rows = await ledgerRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      endpoint: 'document.xml',
      purpose: 'document',
      rceptNo: '20260302000001',
      dartStatus: '014',
      errorClass: 'dart_014',
    });
  });

  it('document.xml 의 XML 본문 014 도 NotFound 로 해석한다', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: '/document.xml', respond: statusXml('014', '파일이 존재하지 않습니다.') }],
    });
    await expect(
      h.client.downloadDocument('20260302000001', { purpose: 'document' }),
    ).rejects.toBeInstanceOf(DartNotFoundError);
    expect((await ledgerRows(db))[0]).toMatchObject({ dartStatus: '014' });
  });

  it('document.xml 에서 013(접수번호 오류)도 NotFound 로 취급한다', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: '/document.xml', respond: statusXml('013', '조회된 데이타가 없습니다.') }],
    });
    await expect(
      h.client.downloadDocument('20260302000001', { purpose: 'document' }),
    ).rejects.toBeInstanceOf(DartNotFoundError);
  });

  it('ZIP 본문은 ZIP 바이트로 돌려준다 (원장 dart_status 는 null)', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: '/document.xml', respond: zipResponse() }],
    });
    const bytes = await h.client.downloadDocument('20260302000001', { purpose: 'document' });
    expect(Array.from(bytes.slice(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);
    expect((await ledgerRows(db))[0]).toMatchObject({
      httpStatus: 200,
      dartStatus: null,
      errorClass: null,
    });
  });

  it('document.xml 이 ZIP 도 상태도 아닌 응답이면 invalid_response', async () => {
    const h = createDartHarness({
      db,
      routes: [
        { match: '/document.xml', respond: new Response('<html>oops</html>', { status: 200 }) },
      ],
    });
    await expect(
      h.client.downloadDocument('20260302000001', { purpose: 'document' }),
    ).rejects.toBeInstanceOf(DartInvalidResponseError);
    expect(h.fetch.calls).toHaveLength(1);
  });

  it('document.xml 이 000 상태 JSON 이면(ZIP 아님) invalid_response', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: '/document.xml', respond: statusJson('000', '정상') }],
    });
    await expect(
      h.client.downloadDocument('20260302000001', { purpose: 'document' }),
    ).rejects.toBeInstanceOf(DartInvalidResponseError);
  });
});

describe('corpCode.xml', () => {
  it('purpose=master 로 호출하고 ZIP 을 반환한다', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: '/corpCode.xml', respond: zipResponse({ 'CORPCODE.xml': '<result/>' }) }],
    });
    const bytes = await h.client.downloadCorpCode();
    expect(bytes.byteLength).toBeGreaterThan(4);
    expect(new URL(h.fetch.calls[0]!.url).pathname).toBe('/api/corpCode.xml');
    expect((await ledgerRows(db))[0]).toMatchObject({
      endpoint: 'corpCode.xml',
      purpose: 'master',
    });
  });

  it('상태 JSON 이 오면 invalid_response', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: '/corpCode.xml', respond: statusJson('000') }],
    });
    await expect(h.client.downloadCorpCode()).rejects.toBeInstanceOf(DartInvalidResponseError);
  });
});

describe('재시도 없는 요청 오류 (021/100/101/미정의)', () => {
  it.each(['021', '100', '101', '999'])(
    'status %s → 1회 시도, 비재시도 오류, halt 없음',
    async (code) => {
      const h = createDartHarness({
        db,
        routes: [{ match: '/list.json', respond: statusJson(code, '요청 오류') }],
      });
      const err = await h.client.listFilings(listParams, ctxPoll).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(DartApiStatusError);
      expect(err).not.toBeInstanceOf(DartNotFoundError);
      expect(err).toMatchObject({ dartStatus: code, retryable: false, errorClass: `dart_${code}` });
      expect(h.fetch.calls).toHaveLength(1);
      expect(h.sleep.calls).toEqual([]);
      expect(await currentHalt(db)).toBeNull();
      const rows = await ledgerRows(db);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ dartStatus: code, errorClass: `dart_${code}` });
    },
  );

  it('HTTP 4xx 도 재시도하지 않는다 (http_4xx)', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: '/list.json', respond: new Response('nope', { status: 404 }) }],
    });
    const err = await h.client.listFilings(listParams, ctxPoll).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DartHttpError);
    expect(err).toMatchObject({ httpStatus: 404, retryable: false, errorClass: 'http_4xx' });
    expect(h.fetch.calls).toHaveLength(1);
    expect((await ledgerRows(db))[0]).toMatchObject({ httpStatus: 404, errorClass: 'http_4xx' });
  });

  it('JSON/XML 이 아닌 본문(HTML 등)은 invalid_response, 재시도 없음', async () => {
    const h = createDartHarness({
      db,
      routes: [
        {
          match: '/list.json',
          respond: new Response('<html>maintenance page</html>', { status: 200 }),
        },
      ],
    });
    const err = await h.client.listFilings(listParams, ctxPoll).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DartInvalidResponseError);
    expect(h.fetch.calls).toHaveLength(1);
    expect((await ledgerRows(db))[0]).toMatchObject({
      errorClass: 'invalid_response',
      dartStatus: null,
    });
  });
});

describe('취소(AbortSignal)', () => {
  it('이미 취소된 신호면 호출하지 않고 원장도 남기지 않는다', async () => {
    const h = createDartHarness({ db, routes: [{ match: '/list.json', respond: listJson([]) }] });
    const ac = new AbortController();
    ac.abort();
    await expect(
      h.client.listFilings(listParams, { purpose: 'poll', signal: ac.signal }),
    ).rejects.toBeInstanceOf(DartAbortedError);
    expect(h.fetch.calls).toHaveLength(0);
    expect(await ledgerRows(db)).toHaveLength(0);
  });
});

describe('원장 불변식', () => {
  it('원장 테이블에는 인증키를 담을 수 있는 열이 없다', async () => {
    const { rows } = await db.execute(
      // information_schema 로 열 이름을 확인
      (await import('drizzle-orm'))
        .sql`SELECT column_name FROM information_schema.columns WHERE table_name = 'api_call_ledger'`,
    );
    const cols = (rows as Array<{ column_name: string }>).map((r) => r.column_name);
    expect(cols.sort()).toEqual(
      [
        'called_at',
        'corp_code',
        'dart_status',
        'duration_ms',
        'endpoint',
        'error_class',
        'http_status',
        'id',
        'kst_date',
        'purpose',
        'rcept_no',
      ].sort(),
    );
    for (const c of cols) expect(c).not.toMatch(/key|url|query|param/i);
  });

  it('system_state 에는 halt 가 없을 때 아무 행도 없다', async () => {
    const h = createDartHarness({ db, routes: [{ match: '/list.json', respond: listJson([]) }] });
    await h.client.listFilings(listParams, ctxPoll);
    expect(await db.select().from(systemState)).toHaveLength(0);
  });
});

// H15 (ADR-034): 응답 본문 상한 — 엔드포인트별 list/company 10 MiB, corpCode/document 100 MiB.
// 초과는 재시도 없는 invalid_response 이고 원장에는 평소처럼 1행이 남는다. 상한을 넘는 본문은 메모리에 쌓지 않는다.
describe('H15: 응답 본문 상한 (Content-Length 선언 / 스트리밍)', () => {
  const MIB = 1024 * 1024;
  const KEY_PATTERN = /crtfc_key|exampleDartApiKey/;

  /**
   * 청크를 만들 때마다 세는 스트리밍 본문. Content-Length 선언은 선택.
   * 주의: fake fetch 는 Response 객체를 clone(tee) 하므로 스트림 응답은 반드시 함수 응답자로 돌려준다
   * (tee 된 분기의 cancel 은 다른 분기까지 취소되어야 끝나므로 상한 중단 검증이 멈춘다).
   */
  function countingResponse(opts: {
    chunkBytes: number;
    chunks: number;
    declared?: number;
    headers?: Record<string, string>;
  }) {
    const state = { pulled: 0, cancelled: false };
    let i = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (i >= opts.chunks) {
          controller.close();
          return;
        }
        i++;
        state.pulled++;
        controller.enqueue(new Uint8Array(opts.chunkBytes));
      },
      cancel() {
        state.cancelled = true;
      },
    });
    const headers: Record<string, string> = { ...opts.headers };
    if (opts.declared !== undefined) headers['content-length'] = String(opts.declared);
    return { response: new Response(body, { status: 200, headers }), state };
  }

  async function expectTooLarge(
    h: ReturnType<typeof createDartHarness>,
    call: () => Promise<unknown>,
    // M5: document.xml 의 상한 초과는 response_too_large (DartInvalidResponseError 의 하위 클래스)
    errorClass: 'invalid_response' | 'response_too_large' = 'invalid_response',
  ) {
    const err = await call().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DartInvalidResponseError);
    if (errorClass === 'response_too_large') expect(err).toBeInstanceOf(DartResponseTooLargeError);
    else expect(err).not.toBeInstanceOf(DartResponseTooLargeError);
    expect(err).toMatchObject({ retryable: false, errorClass });
    expect((err as Error).message).toBe('OpenDART 응답이 너무 큽니다.');
    expect((err as Error).message).not.toMatch(KEY_PATTERN);
    expect(h.fetch.calls).toHaveLength(1); // 재시도 없음
    expect(h.sleep.calls).toHaveLength(0); // 백오프 대기도 없음
    const ledger = await ledgerRows(db);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ httpStatus: 200, errorClass });
    expect(await currentHalt(db)).toBeNull(); // halt 를 걸지 않는다
  }

  it('list.json: Content-Length 선언이 10 MiB 를 넘으면 본문을 읽지 않고 거부한다', async () => {
    const { response, state } = countingResponse({
      chunkBytes: 1024,
      chunks: 5,
      declared: 10 * MIB + 1,
      headers: { 'content-type': 'application/json' },
    });
    const h = createDartHarness({ db, routes: [{ match: '/list.json', respond: () => response }] });
    await expectTooLarge(h, () => h.client.listFilings(listParams, ctxPoll));
    expect(state.pulled).toBeLessThanOrEqual(1); // 청크를 사실상 읽지 않음
    expect(state.cancelled).toBe(true);
  });

  it('list.json: 선언이 없어도(스트리밍) 10 MiB 를 넘는 순간 중단하고 그 뒤로는 읽지 않는다', async () => {
    const { response, state } = countingResponse({
      chunkBytes: MIB,
      chunks: 1000, // 무한 스트림에 가깝다
      headers: { 'content-type': 'application/json' },
    });
    const h = createDartHarness({ db, routes: [{ match: '/list.json', respond: () => response }] });
    await expectTooLarge(h, () => h.client.listFilings(listParams, ctxPoll));
    expect(state.cancelled).toBe(true);
    // 상한(10 청크) + 대기 중 청크 여유. 1000 청크를 다 읽지 않았다
    expect(state.pulled).toBeLessThanOrEqual(13);
  });

  it('list.json: 선언이 거짓(작게 선언)이어도 실제 스트림 바이트로 상한을 적용한다', async () => {
    const { response, state } = countingResponse({
      chunkBytes: MIB,
      chunks: 1000,
      declared: 100, // 거짓 선언
      headers: { 'content-type': 'application/json' },
    });
    const h = createDartHarness({ db, routes: [{ match: '/list.json', respond: () => response }] });
    await expectTooLarge(h, () => h.client.listFilings(listParams, ctxPoll));
    expect(state.pulled).toBeLessThanOrEqual(13);
  });

  it('company.json 도 10 MiB 상한 (선언 초과)', async () => {
    const { response } = countingResponse({
      chunkBytes: 10,
      chunks: 1,
      declared: 10 * MIB + 1,
      headers: { 'content-type': 'application/json' },
    });
    const h = createDartHarness({
      db,
      routes: [{ match: '/company.json', respond: () => response }],
    });
    await expectTooLarge(h, () => h.client.getCompany('00126380', ctxPoll));
  });

  it('corpCode.xml / document.xml 은 100 MiB 상한: 선언이 100 MiB 를 넘으면 거부', async () => {
    for (const [match, call, errorClass] of [
      [
        '/corpCode.xml',
        (h: ReturnType<typeof createDartHarness>) => h.client.downloadCorpCode(),
        'invalid_response',
      ],
      [
        '/document.xml',
        (h: ReturnType<typeof createDartHarness>) =>
          h.client.downloadDocument('20260302000001', { purpose: 'document' as never }),
        'response_too_large',
      ],
    ] as const) {
      await truncateAll(db);
      const { response } = countingResponse({
        chunkBytes: 10,
        chunks: 1,
        declared: 100 * MIB + 1,
        headers: { 'content-type': 'application/zip' },
      });
      const h = createDartHarness({ db, routes: [{ match, respond: () => response }] });
      await expectTooLarge(h, () => call(h), errorClass);
    }
  });

  // M5-9: 워커는 DOCUMENT_MAX_ZIP_MB 를 documentMaxBytes 로 넘긴다. 고정 상한(100 MiB)보다 작을 때만 적용된다
  it('documentMaxBytes: 선언 크기가 상한을 넘으면 본문을 읽지 않고 response_too_large 로 거부한다 (재시도·halt 없음)', async () => {
    const { response, state } = countingResponse({
      chunkBytes: 1024,
      chunks: 5,
      declared: 5 * MIB + 1,
      headers: { 'content-type': 'application/zip' },
    });
    const h = createDartHarness({
      db,
      routes: [{ match: '/document.xml', respond: () => response }],
      overrides: { documentMaxBytes: 5 * MIB },
    });
    await expectTooLarge(
      h,
      () => h.client.downloadDocument('20260302000001', { purpose: 'document' as never }),
      'response_too_large',
    );
    expect(state.pulled).toBeLessThanOrEqual(1);
    expect(state.cancelled).toBe(true);
  });

  it('documentMaxBytes: 선언이 거짓이어도 스트리밍 바이트가 상한을 넘는 순간 중단한다', async () => {
    const { response, state } = countingResponse({
      chunkBytes: MIB,
      chunks: 1000,
      declared: 100,
      headers: { 'content-type': 'application/zip' },
    });
    const h = createDartHarness({
      db,
      routes: [{ match: '/document.xml', respond: () => response }],
      overrides: { documentMaxBytes: 3 * MIB },
    });
    await expectTooLarge(
      h,
      () => h.client.downloadDocument('20260302000001', { purpose: 'document' as never }),
      'response_too_large',
    );
    expect(state.cancelled).toBe(true);
    expect(state.pulled).toBeLessThanOrEqual(3 + 3);
  });

  it('documentMaxBytes: 상한 이하의 ZIP 은 통과하고, 같은 크기가 다른 엔드포인트(corpCode.xml)에는 영향이 없다', async () => {
    const big = new Uint8Array(2 * MIB);
    big.set([0x50, 0x4b, 0x03, 0x04]);
    const h = createDartHarness({
      db,
      routes: [
        { match: '/document.xml', respond: () => new Response(big, { status: 200 }) },
        { match: '/corpCode.xml', respond: () => new Response(big, { status: 200 }) },
      ],
      overrides: { documentMaxBytes: 1 * MIB },
    });
    // corpCode.xml 은 documentMaxBytes 와 무관하게 100 MiB 상한
    expect((await h.client.downloadCorpCode()).byteLength).toBe(2 * MIB);
    await expect(
      h.client.downloadDocument('20260302000001', { purpose: 'document' as never }),
    ).rejects.toBeInstanceOf(DartResponseTooLargeError);
    const ok = createDartHarness({
      db,
      routes: [{ match: '/document.xml', respond: () => new Response(big, { status: 200 }) }],
      overrides: { documentMaxBytes: 3 * MIB },
    });
    expect(
      (await ok.client.downloadDocument('20260302000001', { purpose: 'document' as never }))
        .byteLength,
    ).toBe(2 * MIB);
  });

  it('documentMaxBytes 가 고정 상한(100 MiB)보다 크면 고정 상한이 적용된다', async () => {
    const { response } = countingResponse({
      chunkBytes: 10,
      chunks: 1,
      declared: 100 * MIB + 1,
      headers: { 'content-type': 'application/zip' },
    });
    const h = createDartHarness({
      db,
      routes: [{ match: '/document.xml', respond: () => response }],
      overrides: { documentMaxBytes: 500 * MIB },
    });
    await expectTooLarge(
      h,
      () => h.client.downloadDocument('20260302000001', { purpose: 'document' as never }),
      'response_too_large',
    );
  });

  it('엔드포인트별 상한이 다르다: 같은 11 MiB 본문이 list.json 은 거부, corpCode.xml 은 통과', async () => {
    // ZIP 매직(PK\x03\x04)으로 시작하는 11 MiB 본문 (corpCode.xml 은 ZIP 이어야 통과)
    const big = new Uint8Array(11 * MIB);
    big.set([0x50, 0x4b, 0x03, 0x04]);
    const h = createDartHarness({
      db,
      routes: [
        { match: '/corpCode.xml', respond: () => new Response(big, { status: 200 }) },
        { match: '/list.json', respond: () => new Response(big, { status: 200 }) },
      ],
    });
    const zipBytes = await h.client.downloadCorpCode();
    expect(zipBytes.byteLength).toBe(11 * MIB);
    await expect(h.client.listFilings(listParams, ctxPoll)).rejects.toMatchObject({
      errorClass: 'invalid_response',
      message: 'OpenDART 응답이 너무 큽니다.',
    });
  });

  it('상한 이하의 정상 응답은 영향이 없다 (스트리밍 본문 포함)', async () => {
    const payload = JSON.stringify({
      status: '000',
      message: '정상',
      page_no: 1,
      page_count: 100,
      total_count: 1,
      total_page: 1,
      list: [sampleItem()],
    });
    const bytes = new TextEncoder().encode(payload);
    const half = Math.floor(bytes.length / 2);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, half));
        controller.enqueue(bytes.slice(half));
        controller.close();
      },
    });
    const h = createDartHarness({
      db,
      routes: [
        {
          match: '/list.json',
          respond: () =>
            new Response(body, {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
        },
      ],
    });
    const res = await h.client.listFilings(listParams, ctxPoll);
    expect(res.list).toHaveLength(1);
    expect((await ledgerRows(db))[0]).toMatchObject({ httpStatus: 200, errorClass: null });
  });

  it('본문 읽기 중 네트워크 오류는 여전히 재시도 대상 network 오류다 (상한 오류와 구분)', async () => {
    const failing = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.error(new TypeError('terminated'));
          },
        }),
        { status: 200 },
      );
    const h = createDartHarness({
      db,
      routes: [{ match: '/list.json', respond: [failing, failing, failing, failing] }],
    });
    const err = await h.client.listFilings(listParams, ctxPoll).catch((e: unknown) => e);
    expect(err).toMatchObject({ errorClass: 'network', retryable: true });
    expect(h.fetch.calls.length).toBeGreaterThan(1); // 재시도됨
  });
});

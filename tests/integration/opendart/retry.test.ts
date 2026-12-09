// 재시도 (AC17 core): 900 / HTTP 5xx / 네트워크 오류·타임아웃은 DART_MAX_RETRIES 까지 지수 백오프로 재시도.
// 한 번의 HTTP 시도마다 원장 1행.
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DartApiStatusError, DartHttpError, DartNetworkError } from '@/core/opendart/types';
import { clearRegisteredSecrets } from '@/core/shared/logger';
import {
  FAKE_DART_KEY,
  createDartHarness,
  currentHalt,
  ledgerRows,
  listJson,
  sampleItem,
  statusJson,
} from '../../support/dart-client';
import { createTestDb, truncateAll } from '../../support/db';

const { db, close } = createTestDb();
const params = {
  corpCode: '00126380',
  bgnDe: '20260223',
  endDe: '20260302',
  pageNo: 1,
  pageCount: 100,
};
const ctx = { purpose: 'poll' as const, corpCode: '00126380' };

beforeEach(async () => {
  clearRegisteredSecrets();
  await truncateAll(db);
});
afterEach(() => clearRegisteredSecrets());
afterAll(async () => close());

const http500 = () => new Response('Internal Server Error', { status: 500 });
const increasing = (xs: number[]) => xs.every((v, i) => i === 0 || v > xs[i - 1]!);

describe('900 (정의되지 않은 오류)', () => {
  it('계속 실패하면 1 + DART_MAX_RETRIES(3) = 4회 시도하고 지연이 증가한다', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: '/list.json', respond: statusJson('900', '정의되지 않은 오류') }],
    });
    const err = await h.client.listFilings(params, ctx).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DartApiStatusError);
    expect(err).toMatchObject({ dartStatus: '900', retryable: true });
    expect(h.fetch.calls).toHaveLength(4);
    expect(h.sleep.calls).toEqual([1000, 2000, 4000]);
    expect(increasing(h.sleep.calls)).toBe(true);
    const rows = await ledgerRows(db);
    expect(rows).toHaveLength(4);
    expect(
      rows.every(
        (r) => r.dartStatus === '900' && r.errorClass === 'dart_900' && r.corpCode === '00126380',
      ),
    ).toBe(true);
    expect(await currentHalt(db)).toBeNull(); // 900 은 halt 를 걸지 않는다
  });

  it('중간에 성공하면 거기서 멈추고 성공 시도까지 원장에 기록된다', async () => {
    const h = createDartHarness({
      db,
      routes: [
        {
          match: '/list.json',
          respond: [statusJson('900'), statusJson('900'), listJson([sampleItem()])],
        },
      ],
    });
    const res = await h.client.listFilings(params, ctx);
    expect(res.list).toHaveLength(1);
    expect(h.fetch.calls).toHaveLength(3);
    expect(h.sleep.calls).toEqual([1000, 2000]);
    const rows = await ledgerRows(db);
    expect(rows.map((r) => r.dartStatus)).toEqual(['900', '900', '000']);
    expect(rows.map((r) => r.errorClass)).toEqual(['dart_900', 'dart_900', null]);
  });
});

describe('HTTP 5xx', () => {
  it('재시도 후 DartHttpError(http_5xx), 시도마다 원장 1행', async () => {
    const h = createDartHarness({ db, routes: [{ match: '/list.json', respond: http500() }] });
    const err = await h.client.listFilings(params, ctx).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DartHttpError);
    expect(err).toMatchObject({ httpStatus: 500, retryable: true, errorClass: 'http_5xx' });
    expect(h.fetch.calls).toHaveLength(4);
    expect(h.sleep.calls).toHaveLength(3);
    const rows = await ledgerRows(db);
    expect(rows).toHaveLength(4);
    expect(rows.every((r) => r.httpStatus === 500 && r.errorClass === 'http_5xx')).toBe(true);
  });

  it('502/503 도 재시도 대상이며 다음 시도에서 성공할 수 있다', async () => {
    const h = createDartHarness({
      db,
      routes: [
        {
          match: '/list.json',
          respond: [
            new Response('', { status: 502 }),
            new Response('', { status: 503 }),
            listJson([]),
          ],
        },
      ],
    });
    await expect(h.client.listFilings(params, ctx)).resolves.toMatchObject({ status: '000' });
    expect(h.fetch.calls).toHaveLength(3);
  });
});

describe('네트워크 오류와 타임아웃', () => {
  it('fetch 가 던지면 network 오류로 4회 시도, 원장 http_status 는 null', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: '/list.json', respond: [new TypeError('fetch failed')] }],
    });
    const err = await h.client.listFilings(params, ctx).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DartNetworkError);
    expect(err).toMatchObject({ errorClass: 'network', retryable: true });
    expect(h.fetch.calls).toHaveLength(4);
    const rows = await ledgerRows(db);
    expect(rows).toHaveLength(4);
    expect(rows.every((r) => r.httpStatus === null && r.errorClass === 'network')).toBe(true);
    expect(h.sleep.calls).toEqual([1000, 2000, 4000]);
  });

  it('TimeoutError 는 timeout 분류로 재시도한다', async () => {
    const timeout = Object.assign(new Error('The operation timed out'), { name: 'TimeoutError' });
    const h = createDartHarness({
      db,
      routes: [{ match: '/list.json', respond: [timeout, timeout, listJson([])] }],
    });
    await expect(h.client.listFilings(params, ctx)).resolves.toBeDefined();
    const rows = await ledgerRows(db);
    expect(rows.map((r) => r.errorClass)).toEqual(['timeout', 'timeout', null]);
  });

  it('본문 읽기 중 오류도 network 오류로 재시도한다', async () => {
    let n = 0;
    const h = createDartHarness({
      db,
      routes: [
        {
          match: '/list.json',
          // 응답 본문 스트림이 도중에 깨지는 상황 (fake-fetch 는 Response 를 복제하므로 responder 로 매번 새로 만든다)
          respond: async () => {
            n++;
            if (n > 1) return listJson([]);
            return new Response(
              new ReadableStream({
                start(c) {
                  c.error(new TypeError('terminated'));
                },
              }),
              { status: 200 },
            );
          },
        },
      ],
    });
    await expect(h.client.listFilings(params, ctx)).resolves.toBeDefined();
    expect(h.fetch.calls).toHaveLength(2);
    expect((await ledgerRows(db))[0]).toMatchObject({ errorClass: 'network', httpStatus: 200 });
  });
});

describe('재시도 한도와 지터', () => {
  it('DART_MAX_RETRIES=0 이면 재시도하지 않는다', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: '/list.json', respond: http500() }],
      overrides: { maxRetries: 0 },
    });
    await expect(h.client.listFilings(params, ctx)).rejects.toBeInstanceOf(DartHttpError);
    expect(h.fetch.calls).toHaveLength(1);
    expect(h.sleep.calls).toEqual([]);
  });

  it('DART_MAX_RETRIES=2 이면 총 3회', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: '/list.json', respond: http500() }],
      overrides: { maxRetries: 2 },
    });
    await h.client.listFilings(params, ctx).catch(() => {});
    expect(h.fetch.calls).toHaveLength(3);
    expect(h.sleep.calls).toHaveLength(2);
  });

  it('지터가 최대여도 지연은 증가한다 (random≈1)', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: '/list.json', respond: http500() }],
      overrides: { random: () => 0.999999, maxRetries: 5 },
    });
    await h.client.listFilings(params, ctx).catch(() => {});
    expect(h.sleep.calls).toHaveLength(5);
    expect(increasing(h.sleep.calls)).toBe(true);
    expect(h.sleep.calls[0]).toBeLessThanOrEqual(1200);
  });

  it('재시도 로그에는 시도 번호와 지연만 남고 키·URL 이 없다', async () => {
    const h = createDartHarness({ db, routes: [{ match: '/list.json', respond: http500() }] });
    await h.client.listFilings(params, ctx).catch(() => {});
    const retries = h.captured.records.filter((r) => r.msg === 'opendart.retry');
    expect(retries.map((r) => r.attempt)).toEqual([1, 2, 3]);
    expect(retries.map((r) => r.delayMs)).toEqual([1000, 2000, 4000]);
    expect(h.captured.text()).not.toContain(FAKE_DART_KEY);
    expect(h.captured.text()).not.toContain('crtfc_key');
  });
});

describe('재시도 중 halt', () => {
  it('재시도 도중 020 이 오면 즉시 중단(halt)하고 더 이상 시도하지 않는다', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: '/list.json', respond: [http500(), statusJson('020'), listJson([])] }],
    });
    await expect(h.client.listFilings(params, ctx)).rejects.toMatchObject({ dartStatus: '020' });
    expect(h.fetch.calls).toHaveLength(2);
    expect((await currentHalt(db))?.reason).toBe('rate_limited');
  });
});

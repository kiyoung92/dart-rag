// AC18 core: 원장은 HTTP 시도마다 1행(재시도 포함), 소프트 상한(오늘 KST 원장 전체 합계)은
// backfill/document 용도만 막고 poll/master 는 계속 허용한다. 거부된 호출은 fetch 도 원장도 남기지 않는다.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { assertDartCallAllowed, SOFT_CAP_PURPOSES } from '@/core/opendart/guard';
import { countDartCalls } from '@/core/opendart/ledger';
import { DartSoftCapError } from '@/core/opendart/types';
import { clearRegisteredSecrets } from '@/core/shared/logger';
import {
  createDartHarness,
  ledgerRows,
  listJson,
  zipResponse,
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

beforeEach(async () => {
  clearRegisteredSecrets();
  await truncateAll(db);
});
afterAll(async () => close());

const routes = () => [
  { match: '/list.json', respond: listJson([]) },
  { match: '/document.xml', respond: zipResponse() },
  { match: '/corpCode.xml', respond: zipResponse({ 'CORPCODE.xml': '<result/>' }) },
];

describe('원장: HTTP 시도마다 1행', () => {
  it('성공 호출 N회 → 정확히 N행, 엔드포인트/용도/KST 날짜가 기록된다', async () => {
    const h = createDartHarness({ db, routes: routes() });
    await h.client.listFilings(params, { purpose: 'poll', corpCode: '00126380' });
    await h.client.listFilings(
      { ...params, pageNo: 2 },
      { purpose: 'backfill', corpCode: '00126380' },
    );
    await h.client.downloadDocument('20260302000001', { purpose: 'document' });
    await h.client.downloadCorpCode();
    const rows = await ledgerRows(db);
    expect(rows.map((r) => [r.endpoint, r.purpose])).toEqual([
      ['list.json', 'poll'],
      ['list.json', 'backfill'],
      ['document.xml', 'document'],
      ['corpCode.xml', 'master'],
    ]);
    expect(rows.every((r) => r.kstDate === '2026-03-02')).toBe(true);
    expect(rows.every((r) => r.durationMs >= 0)).toBe(true);
  });

  it('재시도 포함 시도 횟수만큼 기록된다 (5xx 2회 + 성공 1회 = 3행)', async () => {
    const h = createDartHarness({
      db,
      routes: [
        {
          match: '/list.json',
          respond: [
            new Response('', { status: 500 }),
            new Response('', { status: 500 }),
            listJson([]),
          ],
        },
      ],
    });
    await h.client.listFilings(params, { purpose: 'poll' });
    expect(await ledgerRows(db)).toHaveLength(3);
  });

  it('KST 날짜 경계: UTC 15:00 이후 호출은 다음 KST 날짜로 기록되고 일일 합계도 분리된다', async () => {
    const h = createDartHarness({ db, routes: routes(), start: '2026-03-02T14:59:59.000Z' });
    await h.client.listFilings(params, { purpose: 'poll' });
    h.clock.set('2026-03-02T15:00:00.000Z');
    await h.client.listFilings(params, { purpose: 'poll' });
    const rows = await ledgerRows(db);
    expect(rows.map((r) => r.kstDate)).toEqual(['2026-03-02', '2026-03-03']);
    expect(await countDartCalls(db, '2026-03-02')).toBe(1);
    expect(await countDartCalls(db, '2026-03-03')).toBe(1);
  });

  it('countDartCalls 는 용도 필터를 지원한다', async () => {
    const h = createDartHarness({ db, routes: routes() });
    await h.client.listFilings(params, { purpose: 'poll' });
    await h.client.listFilings(params, { purpose: 'poll' });
    await h.client.downloadCorpCode();
    expect(await countDartCalls(db, '2026-03-02')).toBe(3);
    expect(await countDartCalls(db, '2026-03-02', ['poll'])).toBe(2);
    expect(await countDartCalls(db, '2026-03-02', ['backfill', 'document'])).toBe(0);
  });
});

describe('소프트 상한 (AC18)', () => {
  it('상한 도달 후 backfill/document 는 fetch·원장 없이 DartSoftCapError, poll/master 는 계속된다', async () => {
    const h = createDartHarness({ db, routes: routes(), overrides: { softCap: 3 } });
    // poll 2회 + master 1회 = 3 (상한은 모든 용도 합계)
    await h.client.listFilings(params, { purpose: 'poll' });
    await h.client.listFilings(params, { purpose: 'poll' });
    await h.client.downloadCorpCode();
    expect(await countDartCalls(db, '2026-03-02')).toBe(3);
    const fetchesBefore = h.fetch.calls.length;

    const backfill = await h.client
      .listFilings(params, { purpose: 'backfill' })
      .catch((e: unknown) => e);
    const document = await h.client
      .downloadDocument('20260302000001', { purpose: 'document' })
      .catch((e: unknown) => e);
    for (const e of [backfill, document]) {
      expect(e).toBeInstanceOf(DartSoftCapError);
      expect(e).toMatchObject({ count: 3, cap: 3, retryable: false, errorClass: 'soft_cap' });
    }
    expect(h.fetch.calls).toHaveLength(fetchesBefore);
    expect(await countDartCalls(db, '2026-03-02')).toBe(3);

    // 정기 폴링과 마스터 동기화는 상한과 무관하게 계속된다
    await expect(h.client.listFilings(params, { purpose: 'poll' })).resolves.toBeDefined();
    await expect(h.client.downloadCorpCode()).resolves.toBeDefined();
    expect(await countDartCalls(db, '2026-03-02')).toBe(5);
    expect(h.fetch.calls).toHaveLength(fetchesBefore + 2);
  });

  it('P2-M1: 소프트 상한 도달 후 report_discovery 는 fetch·원장 없이 DartSoftCapError (poll 은 계속)', async () => {
    const h = createDartHarness({ db, routes: routes(), overrides: { softCap: 2 } });
    await h.client.listFilings(params, { purpose: 'poll' });
    await h.client.listFilings(params, { purpose: 'poll' });
    const fetchesBefore = h.fetch.calls.length;
    const err = await h.client
      .listFilings(
        { ...params, pblntfDetailTy: 'A001', lastReprtAt: 'Y' },
        { purpose: 'report_discovery' },
      )
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DartSoftCapError);
    expect(err).toMatchObject({ count: 2, cap: 2, retryable: false, errorClass: 'soft_cap' });
    expect(h.fetch.calls).toHaveLength(fetchesBefore);
    expect(await countDartCalls(db, '2026-03-02')).toBe(2);
    await expect(h.client.listFilings(params, { purpose: 'poll' })).resolves.toBeDefined();
  });

  it('상한 직전(cap-1)까지는 backfill/document 도 허용된다', async () => {
    const h = createDartHarness({ db, routes: routes(), overrides: { softCap: 3 } });
    await h.client.listFilings(params, { purpose: 'poll' });
    await h.client.listFilings(params, { purpose: 'poll' });
    await expect(h.client.listFilings(params, { purpose: 'backfill' })).resolves.toBeDefined(); // 2 < 3
    await expect(
      h.client.downloadDocument('20260302000001', { purpose: 'document' }),
    ).rejects.toBeInstanceOf(DartSoftCapError); // 3 >= 3
  });

  it('재시도 시도도 상한에 포함된다 (재시도 중 상한에 걸리면 이후 시도는 거부)', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: '/list.json', respond: new Response('', { status: 500 }) }],
      overrides: { softCap: 2, maxRetries: 3 },
    });
    const err = await h.client
      .listFilings(params, { purpose: 'backfill' })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DartSoftCapError);
    expect(h.fetch.calls).toHaveLength(2);
    expect(await ledgerRows(db)).toHaveLength(2);
  });

  it('다음 KST 날짜가 되면 상한이 초기화된다', async () => {
    const h = createDartHarness({
      db,
      routes: routes(),
      overrides: { softCap: 1 },
      start: '2026-03-02T05:00:00.000Z',
    });
    await h.client.listFilings(params, { purpose: 'poll' });
    await expect(h.client.listFilings(params, { purpose: 'backfill' })).rejects.toBeInstanceOf(
      DartSoftCapError,
    );
    h.clock.set('2026-03-02T15:00:00.000Z'); // 03-03 00:00 KST
    await expect(h.client.listFilings(params, { purpose: 'backfill' })).resolves.toBeDefined();
  });

  it('상한 판정은 guard 단위에서도 용도별로 일관된다', async () => {
    const now = new Date('2026-03-02T00:00:00.000Z');
    // M2: 시장 구분 갱신(market_sync)도 소프트 상한에서 막히는 용도, P2-M1: 사업보고서 탐색(report_discovery)도 막힌다
    // P3-M1: 재무 주요계정 일괄 적재(fin_bulk)도 막힌다, P3-M3: 전체 재무제표 조회(fin_full)도 막힌다
    // P4-M1: 지분·주주 데이터 조회(ownership)도 막힌다
    expect([...SOFT_CAP_PURPOSES].sort()).toEqual([
      'backfill',
      'document',
      'fin_bulk',
      'fin_full',
      'market_sync',
      'ownership',
      'report_discovery',
    ]);
    const h = createDartHarness({ db, routes: routes() });
    await h.client.listFilings(params, { purpose: 'poll' });
    await h.client.listFilings(params, { purpose: 'poll' });
    for (const purpose of ['poll', 'master', 'spike'] as const) {
      await expect(
        assertDartCallAllowed(db, { now, purpose, softCap: 1 }),
      ).resolves.toBeUndefined();
    }
    for (const purpose of [
      'backfill',
      'document',
      'report_discovery',
      'fin_bulk',
      'fin_full',
      'ownership',
    ] as const) {
      await expect(assertDartCallAllowed(db, { now, purpose, softCap: 2 })).rejects.toBeInstanceOf(
        DartSoftCapError,
      );
      await expect(
        assertDartCallAllowed(db, { now, purpose, softCap: 3 }),
      ).resolves.toBeUndefined();
    }
  });

  it('halt 가 소프트 상한보다 우선한다 (020 후에는 poll 도 막힌다)', async () => {
    const h = createDartHarness({
      db,
      routes: [{ match: '/list.json', respond: statusJson('020') }],
      overrides: { softCap: 1000 },
    });
    await h.client.listFilings(params, { purpose: 'poll' }).catch(() => {});
    await expect(h.client.listFilings(params, { purpose: 'poll' })).rejects.toMatchObject({
      errorClass: 'halted',
    });
  });
});

// P2-M1 M1-1/M1-2: 사업보고서 탐색용 list.json 질의 형태와 잘못된 조합 거부
// - pblntf_detail_ty=A001 + last_reprt_at=Y 를 보내고 pblntf_ty 는 보내지 않는다 (P2-M0 실측: 함께 보내면 상세유형이 무시됨)
// - pblntfTy 와 pblntfDetailTy 를 함께 지정하면 fetch·원장 기록 전에 TypeError
// - 원장은 HTTP 시도마다 1행, 용도 report_discovery
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { fetchAllListPages } from '@/core/ingestion/fetch-list';
import { clearRegisteredSecrets } from '@/core/shared/logger';
import { createDartHarness, ledgerRows, listJson, sampleItem } from '../../support/dart-client';
import { createTestDb, truncateAll } from '../../support/db';

const { db, close } = createTestDb();
const base = {
  corpCode: '00126380',
  bgnDe: '20240301',
  endDe: '20260302',
  pageNo: 1,
  pageCount: 100,
};

beforeEach(async () => {
  clearRegisteredSecrets();
  await truncateAll(db);
});
afterAll(async () => close());

const query = (url: string) => new URL(url).searchParams;

describe('M1-1: 질의 문자열', () => {
  it('pblntf_detail_ty=A001, last_reprt_at=Y, corp_code, 기간, 페이지를 보내고 pblntf_ty 는 보내지 않는다', async () => {
    const h = createDartHarness({ db, routes: [{ match: '/list.json', respond: listJson([]) }] });
    await h.client.listFilings(
      { ...base, pblntfDetailTy: 'A001', lastReprtAt: 'Y' },
      { purpose: 'report_discovery', corpCode: base.corpCode },
    );
    expect(h.fetch.calls).toHaveLength(1);
    const p = query(h.fetch.calls[0]!.url);
    expect(p.get('pblntf_detail_ty')).toBe('A001');
    expect(p.get('last_reprt_at')).toBe('Y');
    expect(p.has('pblntf_ty')).toBe(false);
    expect(p.get('corp_code')).toBe('00126380');
    expect(p.get('bgn_de')).toBe('20240301');
    expect(p.get('end_de')).toBe('20260302');
    expect(p.get('page_no')).toBe('1');
    expect(p.get('page_count')).toBe('100');
  });

  it('새 필드를 지정하지 않으면 기존 질의와 같다 (pblntf_detail_ty·last_reprt_at 없음, pblntf_ty 는 그대로)', async () => {
    const h = createDartHarness({ db, routes: [{ match: '/list.json', respond: listJson([]) }] });
    await h.client.listFilings({ ...base, pblntfTy: 'A' }, { purpose: 'poll' });
    const p = query(h.fetch.calls[0]!.url);
    expect(p.get('pblntf_ty')).toBe('A');
    expect(p.has('pblntf_detail_ty')).toBe(false);
    expect(p.has('last_reprt_at')).toBe(false);
  });

  it('last_reprt_at=N 도 그대로 전달된다', async () => {
    const h = createDartHarness({ db, routes: [{ match: '/list.json', respond: listJson([]) }] });
    await h.client.listFilings(
      { ...base, pblntfDetailTy: 'A001', lastReprtAt: 'N' },
      { purpose: 'report_discovery' },
    );
    expect(query(h.fetch.calls[0]!.url).get('last_reprt_at')).toBe('N');
  });

  it('원장: 성공 1회 = 1행, 용도 report_discovery, 재시도(5xx 2회 + 성공)는 시도마다 1행', async () => {
    const h = createDartHarness({
      db,
      routes: [
        {
          match: '/list.json',
          respond: [
            new Response('', { status: 500 }),
            new Response('', { status: 500 }),
            listJson([sampleItem()]),
          ],
        },
      ],
    });
    await h.client.listFilings(
      { ...base, pblntfDetailTy: 'A001', lastReprtAt: 'Y' },
      { purpose: 'report_discovery', corpCode: base.corpCode },
    );
    const rows = await ledgerRows(db);
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.purpose === 'report_discovery' && r.endpoint === 'list.json')).toBe(
      true,
    );
    expect(rows.every((r) => r.corpCode === '00126380')).toBe(true);
  });

  it('fetchAllListPages 가 새 필드를 모든 페이지 요청에 전달한다', async () => {
    const h = createDartHarness({
      db,
      routes: [
        {
          match: '/list.json',
          respond: (call) => {
            const page = Number(query(call.url).get('page_no'));
            return listJson([sampleItem({ rcept_no: `2026030200000${page}` })], {
              page_no: page,
              total_page: 2,
              total_count: 2,
              page_count: 1,
            });
          },
        },
      ],
    });
    const res = await fetchAllListPages({
      client: h.client,
      corpCode: base.corpCode,
      bgnDe: base.bgnDe,
      endDe: base.endDe,
      pageCount: 1,
      pblntfDetailTy: 'A001',
      lastReprtAt: 'Y',
      purpose: 'report_discovery',
      maxPages: 10,
    });
    expect(res.items).toHaveLength(2);
    expect(h.fetch.calls.length).toBeGreaterThanOrEqual(2);
    for (const c of h.fetch.calls) {
      const p = query(c.url);
      expect(p.get('pblntf_detail_ty')).toBe('A001');
      expect(p.get('last_reprt_at')).toBe('Y');
      expect(p.has('pblntf_ty')).toBe(false);
    }
    expect((await ledgerRows(db)).every((r) => r.purpose === 'report_discovery')).toBe(true);
  });
});

describe('M1-2: pblntfTy + pblntfDetailTy 조합 거부', () => {
  it('TypeError 를 던지고 fetch 0회, 원장 0행', async () => {
    const h = createDartHarness({ db, routes: [{ match: '/list.json', respond: listJson([]) }] });
    const err = await h.client
      .listFilings(
        { ...base, pblntfTy: 'A', pblntfDetailTy: 'A001' },
        { purpose: 'report_discovery' },
      )
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TypeError);
    expect(h.fetch.calls).toHaveLength(0);
    expect(await ledgerRows(db)).toHaveLength(0);
  });

  it('fetchAllListPages 를 거쳐도 같다 (잘못된 조합은 네트워크 호출 전에 실패)', async () => {
    const h = createDartHarness({ db, routes: [{ match: '/list.json', respond: listJson([]) }] });
    const err = await fetchAllListPages({
      client: h.client,
      corpCode: base.corpCode,
      bgnDe: base.bgnDe,
      endDe: base.endDe,
      pageCount: 100,
      pblntfTy: 'A',
      pblntfDetailTy: 'A001',
      purpose: 'report_discovery',
    }).catch((e: unknown) => e);
    expect(err).toBeDefined();
    expect(h.fetch.calls).toHaveLength(0);
    expect(await ledgerRows(db)).toHaveLength(0);
  });
});

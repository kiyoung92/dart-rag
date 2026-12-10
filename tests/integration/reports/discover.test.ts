// P2-M1 M1-1/M1-3/M1-7/M1-12: 사업보고서 탐색 종단 테스트 — 가짜 OpenDART(list.json·document.xml) + 실제 DB·작업 큐
// - 질의 형태(A001, last_reprt_at=Y, pblntf_ty 없음, KST 기간), 원장 용도, 숨은 공시(origin) 저장, 알림 없음
// - 선택(최신 연도, 정정 대체, 되돌림 금지), 멱등 재실행, 대체 버전의 문단 보존
// - 013, 소프트 상한, halt, 페이징 도중 실패, DART 오류, 비활성 회사, 취소, 로그에 본문·URL 없음
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { enqueueJob } from '@/core/jobs/queues';
import { setDartHalt } from '@/core/opendart/guard';
import {
  INTERNAL_ERROR_CLASS,
  REPORT_DISCOVER_ABORTED_MESSAGE,
  registerReport,
  runReportDiscovery,
} from '@/core/reports/discover';
import { enqueueDueReportDiscoveries } from '@/core/reports/sweep';
import { clearRegisteredSecrets } from '@/core/shared/logger';
import { alert } from '@/db/schema/alerts';
import { apiCallLedger } from '@/db/schema/ops';
import { createFakeClock } from '../../support/clock';
import { FAKE_DART_KEY, ledgerRows, listJson, statusJson } from '../../support/dart-client';
import { createTestDb, truncateAll } from '../../support/db';
import { corruptZip } from '../../support/document-zip';
import {
  CORP,
  REPORT_START,
  allJobs,
  countOf,
  discoveryStateOf,
  documentFetchAttempts,
  filingDocumentOf,
  filingOf,
  jobsIn,
  paragraphCount,
  createReportHarness,
  reportItem,
  reportOf,
  reportsOf,
  seedReportCorp,
} from '../../support/reports';

const { db, close } = createTestDb();
const clock = createFakeClock(REPORT_START);

beforeEach(async () => {
  clearRegisteredSecrets();
  clock.set(REPORT_START);
  await truncateAll(db);
  await seedReportCorp(db);
});
afterAll(async () => close());

function setup(
  over: Parameters<typeof createReportHarness>[0] extends infer T ? Partial<T> : never = {},
) {
  const h = createReportHarness({ db, clock, ...over });
  const discover = (signal?: AbortSignal) =>
    runReportDiscovery(
      { db, client: h.dart.client, clock, logger: h.captured.logger, signal },
      h.reportCfg,
      { corpCode: CORP },
    );
  return { h, discover };
}

// 접수번호
const ORIG_24 = '20250310000001';
const AMEND_24 = '20250420000002';
const ORIG_23 = '20240312000003';
const HALF = '20240814000004';
const OTHER = '20250311000005';

const fixtureList = () => [
  reportItem('2024.12', ORIG_24),
  reportItem('2024.12', AMEND_24, { prefix: '[기재정정]' }),
  reportItem('2023.12', ORIG_23),
  reportItem('2024.06', HALF, { reportNm: '반기보고서 (2024.06)' }),
  reportItem('2024.12', OTHER, { corpCode: '00999999' }),
];

describe('M1-1: 질의 형태와 원장', () => {
  it('list.json 을 corp_code·KST 기간(오늘 − 730일 ~ 오늘)·A001·last_reprt_at=Y 로 부르고 pblntf_ty 는 보내지 않는다', async () => {
    const { h, discover } = setup();
    await discover();
    const reqs = h.listRequests();
    expect(reqs).toHaveLength(1);
    const p = reqs[0]!;
    expect(p.get('corp_code')).toBe(CORP);
    // 2026-03-03 10:00 KST − 730일 = 2024-03-03
    expect(p.get('bgn_de')).toBe('20240303');
    expect(p.get('end_de')).toBe('20260303');
    expect(p.get('page_no')).toBe('1');
    expect(p.get('page_count')).toBe('100');
    expect(p.get('pblntf_detail_ty')).toBe('A001');
    expect(p.get('last_reprt_at')).toBe('Y');
    expect(p.has('pblntf_ty')).toBe(false);
  });

  it('조회 기간은 KST 날짜 기준이다 (UTC 날짜가 하루 이른 시각)', async () => {
    clock.set('2026-03-02T16:00:00.000Z'); // 2026-03-03 01:00 KST
    const { h, discover } = setup();
    await discover();
    expect(h.listRequests()[0]!.get('end_de')).toBe('20260303');
  });

  it('REPORT_DISCOVERY_LOOKBACK_DAYS 설정이 기간에 반영된다', async () => {
    const { h, discover } = setup({ reports: { lookbackDays: 365 } });
    await discover();
    expect(h.listRequests()[0]!.get('bgn_de')).toBe('20250303');
  });

  it('원장: HTTP 시도마다 1행, 용도 report_discovery (5xx 재시도 포함), 회사 코드 기록', async () => {
    const { h, discover } = setup();
    let n = 0;
    h.onList(() => {
      n += 1;
      return n <= 2
        ? new Response('', { status: 500 })
        : listJson([reportItem('2024.12', ORIG_24)]);
    });
    const res = await discover();
    expect(res.outcome).toBe('success');
    const rows = await ledgerRows(db);
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.purpose === 'report_discovery' && r.endpoint === 'list.json')).toBe(
      true,
    );
    expect(rows.every((r) => r.corpCode === CORP)).toBe(true);
  });

  it('여러 페이지: 모든 페이지가 같은 질의 형태(A001, Y, pblntf_ty 없음)와 report_discovery 용도로 나간다', async () => {
    const { h, discover } = setup({ reports: { pageCount: 1 } });
    h.onList((p) => {
      const page = Number(p.get('page_no'));
      const rceptNo = page === 1 ? ORIG_24 : AMEND_24;
      return listJson(
        [reportItem('2024.12', rceptNo, { prefix: page === 1 ? '' : '[기재정정]' })],
        { page_no: page, total_page: 2, total_count: 2, page_count: 1 },
      );
    });
    const res = await discover();
    expect(res.pages).toBe(2);
    expect(h.listRequests().map((p) => p.get('page_no'))).toEqual(['1', '2']);
    for (const p of h.listRequests()) {
      expect(p.get('pblntf_detail_ty')).toBe('A001');
      expect(p.get('last_reprt_at')).toBe('Y');
      expect(p.has('pblntf_ty')).toBe(false);
    }
    // 두 페이지의 항목을 합쳐 최댓값(정정)을 고른다
    expect((await reportsOf(db)).map((r) => r.rceptNo)).toEqual([AMEND_24]);
  });
});

describe('M1-3: 선택·등록', () => {
  it('원본+정정+직전 연도+반기보고서+다른 회사 → 최신 연도의 최대 rcept_no 1건만 current, 직전 연도는 등록하지 않는다', async () => {
    const { h, discover } = setup();
    h.setList(fixtureList());
    const res = await discover();
    expect(res).toMatchObject({
      outcome: 'success',
      items: 5,
      candidates: 1,
      registered: 1,
      superseded: 0,
    });
    const rows = await reportsOf(db);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      rceptNo: AMEND_24,
      corpCode: CORP,
      fiscalPeriod: '2024.12',
      isCurrent: true,
      indexStatus: 'waiting_source',
      errorCode: null,
      supersededAt: null,
    });
    expect(rows[0]!.discoveredAt).toEqual(clock.now());
    // 직전 연도(2023.12) 보고서는 등록되지 않고 공시 행도 만들지 않는다 (D2: 최신 1건)
    expect(await filingOf(db, ORIG_23)).toBeUndefined();
    expect(await filingOf(db, ORIG_24)).toBeUndefined();
    expect(await filingOf(db, OTHER)).toBeUndefined();
  });

  it('숨은 공시 행: origin=report_discovery, is_backfill=true, 정정 접두 분류, 알림·요약·알림 전송 행 없음', async () => {
    const { h, discover } = setup();
    h.setList(fixtureList());
    await discover();
    const f = (await filingOf(db, AMEND_24))!;
    expect(f).toMatchObject({
      origin: 'report_discovery',
      isBackfill: true,
      category: 'periodic_report',
      isAmendment: true,
      corpCode: CORP,
      firstSeenPollRunId: null,
    });
    expect(await db.select().from(alert)).toHaveLength(0);
    expect(await countOf(db, 'filing_summary')).toBe(0);
    expect(await countOf(db, 'notification_delivery')).toBe(0);
  });

  it('원문 행(pending)과 document.fetch 작업 1건 (우선순위 -5, max_attempts 는 014 일정 기준, dedupe)', async () => {
    const { h, discover } = setup();
    h.setList(fixtureList());
    await discover();
    expect((await filingDocumentOf(db, AMEND_24))!.status).toBe('pending');
    const jobs = await jobsIn(db, 'document.fetch');
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      status: 'queued',
      priority: -5,
      maxAttempts: documentFetchAttempts(),
      payload: { rceptNo: AMEND_24 },
    });
    expect(await jobsIn(db, 'summary.generate')).toHaveLength(0);
  });

  it('탐색 상태: last_attempt_at·last_success_at 기록, 연속 실패 0, 오류 분류 없음', async () => {
    const { h, discover } = setup();
    h.setList(fixtureList());
    await discover();
    const s = (await discoveryStateOf(db))!;
    expect(s.lastAttemptAt).toEqual(clock.now());
    expect(s.lastSuccessAt).toEqual(clock.now());
    expect(s).toMatchObject({ consecutiveFailures: 0, lastErrorClass: null });
  });

  it('같은 목록으로 다시 실행하면 새 행·새 작업이 0건이다 (멱등)', async () => {
    const { h, discover } = setup();
    h.setList(fixtureList());
    await discover();
    const reportsBefore = await reportsOf(db);
    const jobsBefore = await allJobs(db);
    const docsBefore = await countOf(db, 'filing_document');
    const filingsBefore = await countOf(db, 'filing');
    clock.advance(60_000);
    const second = await discover();
    expect(second).toMatchObject({ outcome: 'success', candidates: 0, registered: 0 });
    expect(await reportsOf(db)).toEqual(reportsBefore);
    expect(await allJobs(db)).toEqual(jobsBefore);
    expect(await countOf(db, 'filing_document')).toBe(docsBefore);
    expect(await countOf(db, 'filing')).toBe(filingsBefore);
    // 상태는 새 시각으로 갱신된다
    expect((await discoveryStateOf(db))!.lastSuccessAt).toEqual(clock.now());
  });

  it('원문을 이미 받은 뒤에도 재실행은 새 작업을 만들지 않는다', async () => {
    const { h, discover } = setup();
    h.setList(fixtureList());
    await discover();
    await h.drain();
    expect(h.documentRequests()).toBe(1);
    const jobsBefore = (await allJobs(db)).length;
    await discover();
    expect((await allJobs(db)).length).toBe(jobsBefore);
    expect(h.documentRequests()).toBe(1);
  });

  it('더 새로운 정정이 나타나면 current 가 바뀌고 이전 버전은 대체 처리되되 문단·원문이 보존된다', async () => {
    const { h, discover } = setup();
    h.setList([reportItem('2024.12', ORIG_24)]);
    await discover();
    await h.drain(); // 원본 원문 수집
    const paras = await paragraphCount(db, ORIG_24);
    expect(paras).toBeGreaterThan(0);
    expect((await reportOf(db, ORIG_24))!.indexStatus).toBe('queued');

    clock.advance(24 * 60 * 60_000);
    h.setList([reportItem('2024.12', AMEND_24, { prefix: '[기재정정]' })]);
    const res = await discover();
    expect(res).toMatchObject({ registered: 1, superseded: 1 });
    const old = (await reportOf(db, ORIG_24))!;
    const cur = (await reportOf(db, AMEND_24))!;
    expect(old.isCurrent).toBe(false);
    expect(old.supersededAt).toEqual(clock.now());
    expect(cur).toMatchObject({
      isCurrent: true,
      supersededAt: null,
      indexStatus: 'waiting_source',
    });
    // 이전 버전의 원문·문단은 그대로다
    expect(await paragraphCount(db, ORIG_24)).toBe(paras);
    expect((await filingDocumentOf(db, ORIG_24))!.status).toBe('fetched');
    // current 는 회사·사업연도마다 정확히 1건
    const current = (await reportsOf(db)).filter((r) => r.isCurrent);
    expect(current).toHaveLength(1);
    // 새 버전의 원문 수집이 등록된다
    expect((await jobsIn(db, 'document.fetch')).filter((j) => j.status === 'queued')).toHaveLength(
      1,
    );
  });

  it('현재보다 rcept_no 가 낮은 항목만 오면 current 를 바꾸지 않는다 (되돌림 금지)', async () => {
    const { h, discover } = setup();
    h.setList([reportItem('2024.12', AMEND_24, { prefix: '[기재정정]' })]);
    await discover();
    h.setList([reportItem('2024.12', ORIG_24)]);
    const res = await discover();
    expect(res).toMatchObject({ candidates: 0, registered: 0 });
    const rows = await reportsOf(db);
    expect(rows.map((r) => [r.rceptNo, r.isCurrent])).toEqual([[AMEND_24, true]]);
    expect(await filingOf(db, ORIG_24)).toBeUndefined();
  });

  it('새 사업연도가 나타나면 새 연도를 current 로 등록하고 이전 연도 current 는 그대로 둔다', async () => {
    const { h, discover } = setup();
    h.setList([reportItem('2024.12', ORIG_24)]);
    await discover();
    clock.advance(24 * 60 * 60_000);
    h.setList([reportItem('2025.12', '20260310002820'), reportItem('2024.12', ORIG_24)]);
    await discover();
    const rows = await reportsOf(db);
    expect(rows.map((r) => [r.fiscalPeriod, r.rceptNo, r.isCurrent])).toEqual([
      ['2024.12', ORIG_24, true],
      ['2025.12', '20260310002820', true],
    ]);
  });

  it('Phase 1 이 이미 저장한 공시(origin=list)는 그대로 두고 보고서만 등록한다 (피드에 계속 보임)', async () => {
    const { h, discover } = setup();
    h.setList([reportItem('2024.12', ORIG_24)]);
    // 폴링이 먼저 저장한 것과 같은 행을 직접 만든다 (origin 기본값 'list')
    const { persistFiling, toFilingRecord } = await import('@/core/ingestion/persist');
    await persistFiling(db, toFilingRecord(reportItem('2024.12', ORIG_24))!, {
      now: clock.now(),
      pollRunId: null,
      isBackfill: false,
    });
    expect((await filingOf(db, ORIG_24))!.origin).toBe('list');
    await discover();
    const f = (await filingOf(db, ORIG_24))!;
    expect(f).toMatchObject({ origin: 'list', isBackfill: false });
    expect((await reportOf(db, ORIG_24))!.isCurrent).toBe(true);
    expect(await countOf(db, 'filing')).toBe(1);
  });
});

describe('M1-3/M1-8: 등록 시 원문 상태 반영 (registerReport)', () => {
  const reg = (rceptNo: string, now = clock.now()) =>
    registerReport(db, {
      rceptNo,
      corpCode: CORP,
      fiscalPeriod: '2024.12',
      now,
      documentFetchMaxAttempts: documentFetchAttempts(),
    });

  async function seedFiling(rceptNo: string) {
    const { persistFiling, toFilingRecord } = await import('@/core/ingestion/persist');
    await persistFiling(db, toFilingRecord(reportItem('2024.12', rceptNo))!, {
      now: clock.now(),
      pollRunId: null,
      isBackfill: true,
      origin: 'report_discovery',
    });
  }

  it('원문이 이미 fetched 면 queued 로 등록하고 document.fetch 를 등록하지 않는다', async () => {
    await seedFiling(ORIG_24);
    await db.execute(
      sql`INSERT INTO filing_document (rcept_no, status) VALUES (${ORIG_24}, 'fetched')`,
    );
    const r = await reg(ORIG_24);
    expect(r).toMatchObject({ indexStatus: 'queued', fetchEnqueued: false });
    expect(await jobsIn(db, 'document.fetch')).toHaveLength(0);
  });

  it.each([
    ['not_found', 'dart_014'],
    ['extract_failed', 'zip_corrupt'],
  ])('원문이 이미 %s(%s) 면 failed + 고정 코드, 작업 없음', async (status, error) => {
    await seedFiling(ORIG_24);
    await db.execute(
      sql`INSERT INTO filing_document (rcept_no, status, error) VALUES (${ORIG_24}, ${status}, ${error})`,
    );
    const r = await reg(ORIG_24);
    expect(r).toMatchObject({ indexStatus: 'failed', fetchEnqueued: false });
    expect(await reportOf(db, ORIG_24)).toMatchObject({ indexStatus: 'failed', errorCode: error });
    expect(await jobsIn(db, 'document.fetch')).toHaveLength(0);
  });

  it('원문이 deferred_cap 이면 waiting_source 로 두고 document.fetch 를 등록한다', async () => {
    await seedFiling(ORIG_24);
    await db.execute(
      sql`INSERT INTO filing_document (rcept_no, status) VALUES (${ORIG_24}, 'deferred_cap')`,
    );
    const r = await reg(ORIG_24);
    expect(r).toMatchObject({ indexStatus: 'waiting_source', fetchEnqueued: true });
  });

  it('같은 접수번호를 두 번 등록해도 report 1행, document.fetch 활성 작업 1건 (멱등)', async () => {
    await seedFiling(ORIG_24);
    await reg(ORIG_24);
    const second = await reg(ORIG_24);
    expect(second.fetchEnqueued).toBe(false);
    expect(await reportsOf(db)).toHaveLength(1);
    expect(await jobsIn(db, 'document.fetch')).toHaveLength(1);
  });

  it('같은 연도에 다른 접수번호를 등록하면 이전 current 가 먼저 내려가 report_current_uq 를 지킨다', async () => {
    await seedFiling(ORIG_24);
    await seedFiling(AMEND_24);
    await reg(ORIG_24);
    const r = await reg(AMEND_24);
    expect(r.superseded).toBe(1);
    expect((await reportsOf(db)).map((x) => [x.rceptNo, x.isCurrent])).toEqual([
      [ORIG_24, false],
      [AMEND_24, true],
    ]);
  });
});

describe('M1-1/M1-7: 보류·실패 처리', () => {
  it('013(빈 목록)은 성공이다: 등록 0건, last_success_at 기록, 연속 실패 0', async () => {
    const { h, discover } = setup();
    h.onList(() => statusJson('013', '조회된 데이터가 없습니다.'));
    const res = await discover();
    expect(res).toMatchObject({ outcome: 'success', items: 0, registered: 0 });
    expect(await reportsOf(db)).toHaveLength(0);
    const s = (await discoveryStateOf(db))!;
    expect(s.lastSuccessAt).not.toBeNull();
    expect(s.consecutiveFailures).toBe(0);
  });

  it('소프트 상한 도달: HTTP 0회, 등록 0건, 연속 실패 수·last_success_at 불변, last_error_class=soft_cap', async () => {
    const { h, discover } = setup({ dartOverrides: { softCap: 1 } });
    await db.insert(apiCallLedger).values({
      calledAt: clock.now(),
      kstDate: '2026-03-03',
      endpoint: 'list.json',
      purpose: 'poll',
      httpStatus: 200,
      dartStatus: '000',
      durationMs: 1,
      errorClass: null,
    });
    await db.execute(sql`
      INSERT INTO report_discovery_state (corp_code, consecutive_failures) VALUES (${CORP}, 2)
    `);
    h.setList(fixtureList());
    const res = await discover();
    expect(res).toMatchObject({ outcome: 'deferred', errorClass: 'soft_cap', registered: 0 });
    expect(h.dart.fetch.calls).toHaveLength(0);
    expect(await ledgerRows(db)).toHaveLength(1); // 시드한 poll 행뿐
    expect(await reportsOf(db)).toHaveLength(0);
    expect(await countOf(db, 'filing')).toBe(0);
    const s = (await discoveryStateOf(db))!;
    expect(s).toMatchObject({
      consecutiveFailures: 2,
      lastErrorClass: 'soft_cap',
      lastSuccessAt: null,
    });
    expect(s.lastAttemptAt).toEqual(clock.now());
  });

  it('DART halt(rate_limited): HTTP 0회, 등록 0건, 연속 실패 수 불변, last_error_class=halted', async () => {
    const { h, discover } = setup();
    await setDartHalt(db, {
      reason: 'rate_limited',
      until: new Date(clock.now().getTime() + 6 * 3_600_000),
      dartStatus: '020',
      dartMessage: '요청 제한',
      keyFingerprint: null,
      now: clock.now(),
    });
    h.setList(fixtureList());
    const res = await discover();
    expect(res).toMatchObject({ outcome: 'deferred', errorClass: 'halted' });
    expect(h.dart.fetch.calls).toHaveLength(0);
    expect(await reportsOf(db)).toHaveLength(0);
    expect(await discoveryStateOf(db)).toMatchObject({
      consecutiveFailures: 0,
      lastErrorClass: 'halted',
      lastSuccessAt: null,
    });
  });

  it('응답 상태 020 (요청 제한): 보류(halted) 로 끝나고 연속 실패로 세지 않는다', async () => {
    const { h, discover } = setup();
    h.onList(() => statusJson('020', '요청 제한'));
    const res = await discover();
    expect(res).toMatchObject({ outcome: 'deferred', errorClass: 'halted' });
    expect((await discoveryStateOf(db))!.consecutiveFailures).toBe(0);
    expect(await reportsOf(db)).toHaveLength(0);
    expect(h.captured.text()).not.toContain('요청 제한');
  });

  it('첫 페이지 DART 서버 오류(5xx 재시도 소진): 연속 실패 +1, 분류 기록, 등록 0건, 작업은 정상 종료', async () => {
    const { h, discover } = setup();
    h.onList(() => new Response('', { status: 500 }));
    const res = await discover();
    expect(res.outcome).toBe('failed');
    expect(res.errorClass).toBeTruthy();
    expect(res.errorClass).not.toBe('partial_list');
    expect(await reportsOf(db)).toHaveLength(0);
    const s = (await discoveryStateOf(db))!;
    expect(s.consecutiveFailures).toBe(1);
    expect(s.lastErrorClass).toBe(res.errorClass);
    expect(s.lastSuccessAt).toBeNull();
  });

  it('두 번째 실패는 연속 실패를 2 로 올리고, 이후 성공하면 0 으로 되돌린다', async () => {
    const { h, discover } = setup();
    h.onList(() => new Response('', { status: 500 }));
    await discover();
    await discover();
    expect((await discoveryStateOf(db))!.consecutiveFailures).toBe(2);
    h.setList([reportItem('2024.12', ORIG_24)]);
    await discover();
    expect(await discoveryStateOf(db)).toMatchObject({
      consecutiveFailures: 0,
      lastErrorClass: null,
    });
  });

  it('페이징 도중 실패: partial_list 로 분류, 연속 실패 +1, 이미 읽은 페이지의 항목도 등록하지 않는다', async () => {
    const { h, discover } = setup({ reports: { pageCount: 1 } });
    h.onList((p) => {
      const page = Number(p.get('page_no'));
      if (page === 1) {
        return listJson([reportItem('2024.12', ORIG_24)], {
          page_no: 1,
          total_page: 2,
          total_count: 2,
          page_count: 1,
        });
      }
      return new Response('', { status: 500 });
    });
    const res = await discover();
    expect(res).toMatchObject({ outcome: 'failed', errorClass: 'partial_list', registered: 0 });
    expect(await reportsOf(db)).toHaveLength(0);
    expect(await countOf(db, 'filing')).toBe(0);
    expect(await discoveryStateOf(db)).toMatchObject({
      consecutiveFailures: 1,
      lastErrorClass: 'partial_list',
    });
  });

  it('응답이 JSON 이 아니면 실패로 분류하고 본문을 로그에 남기지 않는다', async () => {
    const { h, discover } = setup();
    h.onList(() => new Response('<html>SECRET-BODY</html>', { status: 200 }));
    const res = await discover();
    expect(res.outcome).toBe('failed');
    expect(h.captured.text()).not.toContain('SECRET-BODY');
  });

  it('활성 관심 회사가 아니면 OpenDART 호출 없이 건너뛴다 (skipped, 상태 행 없음)', async () => {
    await truncateAll(db);
    await seedReportCorp(db, { to: '2026-03-01T00:00:00Z' }); // 이미 종료된 구성원
    const { h, discover } = setup();
    h.setList(fixtureList());
    const res = await discover();
    expect(res.outcome).toBe('skipped');
    expect(h.dart.fetch.calls).toHaveLength(0);
    expect(await discoveryStateOf(db)).toBeUndefined();
    expect(await reportsOf(db)).toHaveLength(0);
    expect(h.captured.records.some((r) => r.msg === 'report.discover.skipped')).toBe(true);
  });

  it('구성원이 아예 없는 회사도 건너뛴다', async () => {
    await truncateAll(db);
    await seedReportCorp(db, { member: false });
    const { h, discover } = setup();
    expect((await discover()).outcome).toBe('skipped');
    expect(h.dart.fetch.calls).toHaveLength(0);
  });

  it('이미 취소된 신호면 고정 메시지 오류를 던지고 아무것도 등록하지 않는다', async () => {
    const { h, discover } = setup();
    h.setList(fixtureList());
    const ac = new AbortController();
    ac.abort();
    await expect(discover(ac.signal)).rejects.toThrow(REPORT_DISCOVER_ABORTED_MESSAGE);
    expect(await reportsOf(db)).toHaveLength(0);
    expect(await countOf(db, 'filing')).toBe(0);
  });

  // 트랜잭션(등록 단계)만 실패하는 DB 프록시. extra 로 다른 메서드도 실패시킬 수 있다
  const failingDb = (fail: Record<string, () => never | Promise<never>>) =>
    new Proxy(db, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && prop in fail) return fail[prop];
        return Reflect.get(target, prop, receiver) as unknown;
      },
    });
  const boom = (msg: string) => () => Promise.reject(new Error(msg));

  it('예상하지 못한 DB 오류는 삼키지 않고 전파하며 internal_error 로 연속 실패 +1 로 센다', async () => {
    const { h } = setup();
    h.setList(fixtureList());
    const failing = failingDb({ transaction: boom('db boom') });
    await expect(
      runReportDiscovery(
        { db: failing, client: h.dart.client, clock, logger: h.captured.logger },
        h.reportCfg,
        { corpCode: CORP },
      ),
    ).rejects.toThrow('db boom');
    const s = (await discoveryStateOf(db))!;
    expect(s.consecutiveFailures).toBe(1);
    expect(s.lastErrorClass).toBe(INTERNAL_ERROR_CLASS);
    expect(s.lastErrorClass).toBe('internal_error');
    expect(s.lastSuccessAt).toBeNull();
    expect(s.lastAttemptAt).not.toBeNull();
    expect(h.captured.records.some((r) => r.msg === 'report.discover.failed')).toBe(true);
  });

  it('내부 오류가 반복되면 연속 실패가 누적되고, 이후 성공하면 0 과 분류 해제로 되돌아간다', async () => {
    const { h, discover } = setup();
    h.setList(fixtureList());
    const run = () =>
      runReportDiscovery(
        {
          db: failingDb({ transaction: boom('db boom') }),
          client: h.dart.client,
          clock,
          logger: h.captured.logger,
        },
        h.reportCfg,
        { corpCode: CORP },
      );
    await expect(run()).rejects.toThrow('db boom');
    await expect(run()).rejects.toThrow('db boom');
    expect((await discoveryStateOf(db))!.consecutiveFailures).toBe(2);
    await discover();
    expect(await discoveryStateOf(db)).toMatchObject({
      consecutiveFailures: 0,
      lastErrorClass: null,
    });
  });

  it('내부 오류 후 스윕 간격이 늘어난다: 15분 뒤에는 등록하지 않고 1시간 뒤에 다시 등록한다', async () => {
    const { h } = setup();
    h.setList(fixtureList());
    await expect(
      runReportDiscovery(
        {
          db: failingDb({ transaction: boom('db boom') }),
          client: h.dart.client,
          clock,
          logger: h.captured.logger,
        },
        h.reportCfg,
        { corpCode: CORP },
      ),
    ).rejects.toThrow('db boom');
    const attempt = (await discoveryStateOf(db))!.lastAttemptAt!;
    const at = (ms: number) => new Date(attempt.getTime() + ms);
    expect(await enqueueDueReportDiscoveries(db, at(15 * 60_000))).toBe(0);
    expect(await enqueueDueReportDiscoveries(db, at(60 * 60_000 - 1))).toBe(0);
    expect(await enqueueDueReportDiscoveries(db, at(60 * 60_000))).toBe(1);
  });

  it('목록을 받은 뒤 현재 버전 조회(select)가 DB 오류로 실패해도 internal_error 로 센다', async () => {
    const { h } = setup();
    h.setList(fixtureList());
    // 활성 회원 확인(첫 select)은 통과시키고, 현재 버전 조회(이후 select)만 실패시킨다
    let selects = 0;
    const failing = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === 'select') {
          return (...args: unknown[]) => {
            selects += 1;
            if (selects > 1) throw new Error('select boom');
            return (target.select as (...a: unknown[]) => unknown)(...args);
          };
        }
        return Reflect.get(target, prop, receiver) as unknown;
      },
    });
    await expect(
      runReportDiscovery(
        { db: failing, client: h.dart.client, clock, logger: h.captured.logger },
        h.reportCfg,
        { corpCode: CORP },
      ),
    ).rejects.toThrow('select boom');
    const s = (await discoveryStateOf(db))!;
    expect(s.consecutiveFailures).toBe(1);
    expect(s.lastErrorClass).toBe('internal_error');
    expect(await reportsOf(db)).toHaveLength(0);
  });

  it('실패 기록(markFailure) 자체가 실패해도 원래 오류를 그대로 던지고 경고 로그만 남긴다', async () => {
    const { h } = setup();
    h.setList(fixtureList());
    const failing = failingDb({
      transaction: boom('db boom'),
      update: () => {
        throw new Error('mark boom');
      },
    });
    const err = await runReportDiscovery(
      { db: failing, client: h.dart.client, clock, logger: h.captured.logger },
      h.reportCfg,
      { corpCode: CORP },
    ).then(
      () => null,
      (e: unknown) => e as Error,
    );
    expect(err).toBeInstanceOf(Error);
    expect(err!.message).toBe('db boom');
    const s = (await discoveryStateOf(db))!;
    expect(s.consecutiveFailures).toBe(0);
    expect(s.lastErrorClass).toBeNull();
    expect(h.captured.records.some((r) => r.msg === 'report.discover.mark_failure_failed')).toBe(
      true,
    );
    expect(h.captured.text()).not.toContain('mark boom');
  });

  it('취소(이미 취소된 신호)는 연속 실패로 세지 않고 이전 분류도 바꾸지 않는다', async () => {
    const { h, discover } = setup();
    h.onList(() => new Response('', { status: 500 }));
    await discover(); // 연속 실패 1, 분류 기록
    const before = (await discoveryStateOf(db))!;
    expect(before.consecutiveFailures).toBe(1);
    const ac = new AbortController();
    ac.abort();
    await expect(discover(ac.signal)).rejects.toThrow(REPORT_DISCOVER_ABORTED_MESSAGE);
    const after = (await discoveryStateOf(db))!;
    expect(after.consecutiveFailures).toBe(1);
    expect(after.lastErrorClass).toBe(before.lastErrorClass);
    expect(after.lastSuccessAt).toBeNull();
  });

  it('목록을 받은 직후 취소되면 고정 메시지로 끝나고 연속 실패·분류는 그대로다', async () => {
    const { h, discover } = setup();
    h.setList(fixtureList());
    const ac = new AbortController();
    h.onList(() => {
      ac.abort();
      return listJson([reportItem('2024.12', ORIG_24)]);
    });
    await expect(discover(ac.signal)).rejects.toThrow(REPORT_DISCOVER_ABORTED_MESSAGE);
    expect(await discoveryStateOf(db)).toMatchObject({
      consecutiveFailures: 0,
      lastErrorClass: null,
    });
    expect(await reportsOf(db)).toHaveLength(0);
  });
});

describe('핸들러 종단: report.discover 작업 → document.fetch (보고서 모드)', () => {
  it('작업 실행 → 등록 → 원문 수집까지 끝나면 report=queued, 요약·알림·요약 작업·Slack 전송 0건', async () => {
    const { h } = setup();
    h.setList([reportItem('2024.12', ORIG_24)]);
    await enqueueJob(db, 'report.discover', { corpCode: CORP }, { now: clock.now() });
    const n = await h.drain();
    expect(n).toBe(2); // report.discover 1건 + document.fetch 1건
    expect(h.documentRequests()).toBe(1);
    expect((await reportOf(db, ORIG_24))!).toMatchObject({
      indexStatus: 'queued',
      errorCode: null,
    });
    expect((await filingDocumentOf(db, ORIG_24))!.status).toBe('fetched');
    expect(await countOf(db, 'filing_summary')).toBe(0);
    expect(await countOf(db, 'alert')).toBe(0);
    expect(await countOf(db, 'notification_delivery')).toBe(0);
    expect(await jobsIn(db, 'summary.generate')).toHaveLength(0);
    expect(await jobsIn(db, 'notify.slack')).toHaveLength(0);
    // 원장: list.json 은 report_discovery, document.xml 은 document
    const purposes = (await ledgerRows(db)).map((r) => [r.endpoint, r.purpose]);
    expect(purposes).toEqual([
      ['list.json', 'report_discovery'],
      ['document.xml', 'document'],
    ]);
  });

  it('report.discover 작업은 maxAttempts 1 로 한 번 실행되고 DART 실패에도 정상 종료(succeeded)한다', async () => {
    const { h } = setup();
    h.onList(() => new Response('', { status: 500 }));
    await enqueueJob(db, 'report.discover', { corpCode: CORP }, { now: clock.now() });
    await h.drain();
    const jobs = await jobsIn(db, 'report.discover');
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      status: 'succeeded',
      attempts: 1,
      maxAttempts: 1,
      priority: -5,
    });
    expect((await discoveryStateOf(db))!.consecutiveFailures).toBe(1);
  });

  it('원문 수집이 끝내 실패(zip_corrupt)하면 report=failed + 고정 코드, 요약 행은 만들지 않는다', async () => {
    const { h } = setup();
    h.setList([reportItem('2024.12', ORIG_24)]);
    h.onDocument(() => new Response(corruptZip(), { status: 200 }));
    await enqueueJob(db, 'report.discover', { corpCode: CORP }, { now: clock.now() });
    await h.drain();
    expect(await reportOf(db, ORIG_24)).toMatchObject({
      indexStatus: 'failed',
      errorCode: 'zip_corrupt',
    });
    expect(await countOf(db, 'filing_summary')).toBe(0);
  });
});

describe('M1-12: 로그와 작업 오류에 보고서명·URL·키가 없다', () => {
  it('성공·실패 로그 어디에도 report_nm 문구, 요청 URL, API 키가 없다', async () => {
    const { h, discover } = setup();
    h.setList(fixtureList());
    await discover();
    h.onList(() => new Response('', { status: 500 }));
    await discover();
    const text = h.captured.text();
    expect(text).toContain('report.discover.done');
    expect(text).not.toContain('사업보고서');
    expect(text).not.toContain('기재정정');
    expect(text).not.toContain('opendart.test');
    expect(text).not.toContain('list.json');
    expect(text).not.toContain(FAKE_DART_KEY);
    const done = h.captured.records.find((r) =>
      JSON.stringify(r).includes('report.discover.done'),
    )!;
    expect(done).toMatchObject({
      corpCode: CORP,
      items: 5,
      candidates: 1,
      registered: 1,
      superseded: 0,
    });
  });

  it('작업 행(last_error·payload)에도 보고서명·키가 없다', async () => {
    const { h } = setup();
    h.onList(() => new Response('', { status: 500 }));
    await enqueueJob(db, 'report.discover', { corpCode: CORP }, { now: clock.now() });
    await h.drain();
    const dump = JSON.stringify(await allJobs(db));
    expect(dump).not.toContain(FAKE_DART_KEY);
    expect(dump).not.toContain('사업보고서');
  });
});

// P2-M1 M1-4/M1-5/M1-8: 보고서 모드 document.fetch
// - 정상 수집: filing_document fetched + ZIP 보관 + 파일(3개)·문단 행 + report=queued, 요약·알림·전송·요약 작업 0건
// - 문단 상한: 25,000 문단은 보고서로는 성공(기본 40,000)하고 이벤트 공시로는 too_many_paragraphs(20,000). 보고서 상한 초과는 failed
// - 실패 코드(013, 014 오래됨, too_large, zip_corrupt, 재시도 소진 fetch_failed) → report=failed + 고정 코드
// - 보류(소프트 상한·halt)는 report=waiting_source 유지. 014 젊은 공시 재시도 중에도 waiting_source
// - 복구 분기: 이미 fetched/실패인 문서의 대기 보고서를 맞춘다. 이벤트 공시의 요약 동작은 그대로
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { runDocumentFetch } from '@/core/documents/fetch';
import { enqueueJob } from '@/core/jobs/queues';
import { setDartHalt } from '@/core/opendart/guard';
import { persistFiling, toFilingRecord } from '@/core/ingestion/persist';
import { clearRegisteredSecrets } from '@/core/shared/logger';
import { registerReport } from '@/core/reports/discover';
import { apiCallLedger } from '@/db/schema/ops';
import { createFakeClock } from '../../support/clock';
import { statusXml } from '../../support/dart-client';
import { createTestDb, truncateAll } from '../../support/db';
import {
  corruptZip,
  makeZip,
  paragraphsXml,
  validZip,
  type Bytes,
} from '../../support/document-zip';
import {
  CORP,
  REPORT_START,
  countOf,
  createReportHarness,
  documentFetchAttempts,
  filingDocumentOf,
  jobsIn,
  paragraphCount,
  reportItem,
  reportOf,
  seedReportCorp,
} from '../../support/reports';
import {
  documentOf,
  filesOf,
  paragraphsOf,
  seedSummaryAlert,
  summaryOf,
} from '../../support/summary-pipeline';

const { db, close } = createTestDb();
const clock = createFakeClock(REPORT_START);
const OLD = '20250310000001'; // 접수일 2025-03-10 (오래된 공시)
const YOUNG = '20260303000009'; // 접수일 오늘 (젊은 공시)

beforeEach(async () => {
  clearRegisteredSecrets();
  clock.set(REPORT_START);
  await truncateAll(db);
  await seedReportCorp(db);
});
afterAll(async () => close());

/** 보고서 3개 엔트리 ZIP (본문 + 부속 2개) */
function threeEntryZip(): Bytes {
  return makeZip({
    '20250310000001.xml': paragraphsXml(30, '본문'),
    '20250310000001_00760.xml': paragraphsXml(5, '첨부1'),
    '20250310000001_00761.xml': paragraphsXml(4, '첨부2'),
  });
}

/** 숨은 공시 + 보고서 등록(원문 pending + document.fetch 작업, 우선순위 -5) */
async function registerDiscovered(rceptNo: string, period = '2024.12') {
  await persistFiling(db, toFilingRecord(reportItem(period, rceptNo))!, {
    now: clock.now(),
    pollRunId: null,
    isBackfill: true,
    origin: 'report_discovery',
  });
  return registerReport(db, {
    rceptNo,
    corpCode: CORP,
    fiscalPeriod: period,
    now: clock.now(),
    documentFetchMaxAttempts: documentFetchAttempts(),
  });
}

function setup(over: Partial<Parameters<typeof createReportHarness>[0]> = {}) {
  return createReportHarness({ db, clock, ...over });
}

describe('M1-4: 정상 수집 (보고서 모드)', () => {
  it('fetched + ZIP 보관 + 파일 3개 + 문단 행 + report=queued, 요약·알림·전송·요약 작업 0건', async () => {
    const h = setup();
    const zip = threeEntryZip();
    h.onDocument(() => new Response(zip, { status: 200 }));
    await registerDiscovered(OLD);
    expect(await h.run()).toBe('processed');
    expect(h.documentRequests()).toBe(1);

    const doc = (await filingDocumentOf(db, OLD))!;
    expect(doc.status).toBe('fetched');
    expect(doc.zipSize).toBe(zip.byteLength);
    expect(doc.zipBytes?.byteLength).toBe(zip.byteLength);
    expect(doc.zipSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(doc.error).toBeNull();

    const files = await filesOf(db, OLD);
    expect(files).toHaveLength(3);
    expect(await paragraphCount(db, OLD)).toBe(30 + 5 + 4);
    expect((await paragraphsOf(db, OLD)).length).toBe(39);

    expect(await reportOf(db, OLD)).toMatchObject({
      indexStatus: 'queued',
      errorCode: null,
      isCurrent: true,
    });
    expect(await countOf(db, 'filing_summary')).toBe(0);
    expect(await countOf(db, 'alert')).toBe(0);
    expect(await countOf(db, 'notification_delivery')).toBe(0);
    expect(await jobsIn(db, 'summary.generate')).toHaveLength(0);
    expect(await jobsIn(db, 'notify.slack')).toHaveLength(0);
    expect(await countOf(db, 'llm_call')).toBe(0);
    // 원장: document 용도 1행
    const rows = await db.select().from(apiCallLedger);
    expect(rows.map((r) => [r.endpoint, r.purpose])).toEqual([['document.xml', 'document']]);
  });

  it('document.fetched 로그는 report=true 이고 본문·URL·보고서명을 담지 않는다', async () => {
    const h = setup();
    h.onDocument(() => new Response(threeEntryZip(), { status: 200 }));
    await registerDiscovered(OLD);
    await h.run();
    const rec = h.captured.records.find((r) => r.msg === 'document.fetched')!;
    expect(rec).toMatchObject({ rceptNo: OLD, report: true, files: 3, paragraphs: 39 });
    const text = h.captured.text();
    expect(text).not.toContain('opendart.test');
    expect(text).not.toContain('사업보고서');
    expect(text).not.toContain('본문 0001');
  });

  it('같은 보고서를 다시 수집해도 행이 중복되지 않고 report 는 queued 로 유지된다 (재실행 멱등)', async () => {
    const h = setup();
    h.onDocument(() => new Response(threeEntryZip(), { status: 200 }));
    await registerDiscovered(OLD);
    await h.run();
    const first = await paragraphsOf(db, OLD);
    // 문서를 pending 으로 되돌리고 다시 수집한다 (요약 행이 없으므로 report 상태는 건드리지 않는다)
    await db.execute(sql`UPDATE filing_document SET status = 'pending' WHERE rcept_no = ${OLD}`);
    await enqueueJob(db, 'document.fetch', { rceptNo: OLD }, { now: clock.now() });
    await h.run();
    expect((await paragraphsOf(db, OLD)).map((p) => [p.paraId, p.text])).toEqual(
      first.map((p) => [p.paraId, p.text]),
    );
    expect(await filesOf(db, OLD)).toHaveLength(3);
    expect((await reportOf(db, OLD))!.indexStatus).toBe('queued');
    expect(await countOf(db, 'filing_summary')).toBe(0);
  });
});

describe('M1-5: 문단 상한 (보고서 40,000 / 이벤트 공시 20,000)', () => {
  const big = () => makeZip({ '20250310000001.xml': paragraphsXml(25_000) });

  it('25,000 문단 ZIP: 보고서 모드(기본 상한)는 성공한다', async () => {
    const h = setup(); // reportMaxParagraphs 생략 → 기본 40,000
    h.onDocument(() => new Response(big(), { status: 200 }));
    await registerDiscovered(OLD);
    await h.run();
    expect((await filingDocumentOf(db, OLD))!.status).toBe('fetched');
    expect(await paragraphCount(db, OLD)).toBe(25_000);
    expect((await reportOf(db, OLD))!.indexStatus).toBe('queued');
  }, 60_000);

  it('같은 25,000 문단 ZIP 이 이벤트 공시(report 행 없음)로는 too_many_paragraphs 로 실패한다 (20,000 상한 불변)', async () => {
    const h = setup();
    h.onDocument(() => new Response(big(), { status: 200 }));
    const { rceptNo } = await seedSummaryAlert(db, clock);
    await h.run();
    expect((await documentOf(db, rceptNo))!).toMatchObject({
      status: 'extract_failed',
      error: 'too_many_paragraphs',
    });
    expect((await summaryOf(db, rceptNo))!).toMatchObject({
      status: 'no_source',
      errorClass: 'too_many_paragraphs',
    });
    expect(await countOf(db, 'report')).toBe(0);
  }, 60_000);

  it('보고서 상한을 넘으면 report=failed, error_code=too_many_paragraphs, 문서는 extract_failed', async () => {
    const h = setup({ documents: { reportMaxParagraphs: 24_999 } });
    h.onDocument(() => new Response(big(), { status: 200 }));
    await registerDiscovered(OLD);
    await h.run();
    expect((await filingDocumentOf(db, OLD))!).toMatchObject({
      status: 'extract_failed',
      error: 'too_many_paragraphs',
    });
    expect(await reportOf(db, OLD)).toMatchObject({
      indexStatus: 'failed',
      errorCode: 'too_many_paragraphs',
    });
    expect(await paragraphCount(db, OLD)).toBe(0);
  }, 60_000);

  it('보고서 상한과 문단 수가 같으면 성공한다 (경계)', async () => {
    const h = setup({ documents: { reportMaxParagraphs: 25_000 } });
    h.onDocument(() => new Response(big(), { status: 200 }));
    await registerDiscovered(OLD);
    await h.run();
    expect((await reportOf(db, OLD))!.indexStatus).toBe('queued');
  }, 60_000);

  it('이벤트 공시의 상한은 보고서 상한 설정과 무관하다 (reportMaxParagraphs 를 키워도 20,000 그대로)', async () => {
    const h = setup({ documents: { reportMaxParagraphs: 100_000, maxParagraphs: 3 } });
    h.onDocument(() => new Response(validZip(), { status: 200 }));
    const { rceptNo } = await seedSummaryAlert(db, clock);
    await h.run();
    expect((await documentOf(db, rceptNo))!).toMatchObject({
      status: 'extract_failed',
      error: 'too_many_paragraphs',
    });
  });
});

describe('M1-8: 실패 코드는 report=failed + 고정 코드', () => {
  async function expectFailed(rceptNo: string, docStatus: string, code: string) {
    expect((await filingDocumentOf(db, rceptNo))!).toMatchObject({
      status: docStatus,
      error: code,
    });
    expect(await reportOf(db, rceptNo)).toMatchObject({ indexStatus: 'failed', errorCode: code });
    expect(await countOf(db, 'filing_summary')).toBe(0);
    expect(await jobsIn(db, 'summary.generate')).toHaveLength(0);
  }

  it('013 → not_found(dart_013)', async () => {
    const h = setup();
    h.onDocument(() => statusXml('013', '조회된 데이터가 없습니다.'));
    await registerDiscovered(OLD);
    await h.run();
    await expectFailed(OLD, 'not_found', 'dart_013');
  });

  it('014 + 오래된 보고서 → 즉시 not_found(dart_014), 요청 1회', async () => {
    const h = setup();
    h.onDocument(() => statusXml('014', '파일이 존재하지 않습니다.'));
    await registerDiscovered(OLD);
    await h.run();
    await expectFailed(OLD, 'not_found', 'dart_014');
    expect(h.documentRequests()).toBe(1);
  });

  it('응답이 DOCUMENT_MAX_ZIP_MB 를 넘으면 too_large', async () => {
    const h = setup({ dartOverrides: { documentMaxBytes: 1024 * 1024 } });
    const bigBytes = new Uint8Array(2 * 1024 * 1024);
    bigBytes.set([0x50, 0x4b, 0x03, 0x04]);
    h.onDocument(() => new Response(bigBytes, { status: 200 }));
    await registerDiscovered(OLD);
    await h.run();
    await expectFailed(OLD, 'extract_failed', 'too_large');
  });

  it('손상 ZIP → zip_corrupt', async () => {
    const h = setup();
    h.onDocument(() => new Response(corruptZip(), { status: 200 }));
    await registerDiscovered(OLD);
    await h.run();
    await expectFailed(OLD, 'extract_failed', 'zip_corrupt');
  });

  it('문단 0개 ZIP → no_paragraphs', async () => {
    const h = setup();
    h.onDocument(
      () =>
        new Response(makeZip({ 'a.xml': '<DOCUMENT><HEAD><TITLE>빈</TITLE></HEAD></DOCUMENT>' }), {
          status: 200,
        }),
    );
    await registerDiscovered(OLD);
    await h.run();
    await expectFailed(OLD, 'extract_failed', 'no_paragraphs');
  });

  it('재시도 가능 오류가 마지막 시도까지 이어지면 fetch_failed', async () => {
    const h = setup();
    h.onDocument(() => new Response('server error', { status: 503 }));
    await registerDiscovered(OLD);
    await runDocumentFetch(
      {
        db,
        client: h.dart.client,
        clock,
        logger: h.captured.logger,
        job: { attempts: 9, maxAttempts: 9 },
      },
      OLD,
      h.documentCfg,
    );
    await expectFailed(OLD, 'not_found', 'fetch_failed');
  });

  it('재시도 가능 오류가 남은 시도가 있으면 큐 백오프로 재시도하고 report 는 waiting_source 다', async () => {
    const h = setup();
    h.onDocument(() => new Response('server error', { status: 503 }));
    await registerDiscovered(OLD);
    await h.run();
    const job = (await jobsIn(db, 'document.fetch'))[0]!;
    expect(job).toMatchObject({ status: 'queued', attempts: 1, priority: -5 });
    expect((await reportOf(db, OLD))!.indexStatus).toBe('waiting_source');
    expect((await filingDocumentOf(db, OLD))!.status).toBe('pending');
  });

  it('오류 문구(DART 메시지)는 report·문서·작업 행 어디에도 저장되지 않는다', async () => {
    const h = setup();
    h.onDocument(() => statusXml('014', 'SECRET_VENDOR_MESSAGE_가나다'));
    await registerDiscovered(OLD);
    await h.run();
    const dump = JSON.stringify([
      await db.execute(sql`SELECT * FROM report`),
      await db.execute(sql`SELECT rcept_no, status, error FROM filing_document`),
      await db.execute(sql`SELECT * FROM jobs`),
    ]);
    expect(dump).not.toContain('SECRET_VENDOR_MESSAGE');
    expect(h.captured.text()).not.toContain('SECRET_VENDOR_MESSAGE');
  });

  it('report.index_status 는 어떤 경로에서도 닫힌 집합 안에 있다 (CHECK)', async () => {
    const h = setup();
    h.onDocument(() => statusXml('014'));
    await registerDiscovered(OLD);
    await h.run();
    const res = await db.execute(
      sql`SELECT DISTINCT index_status FROM report WHERE index_status NOT IN ('waiting_source','queued','indexing','ready','failed')`,
    );
    expect(res.rows).toHaveLength(0);
  });
});

describe('M1-8: 보류와 젊은 공시 재시도 (waiting_source 유지)', () => {
  it('소프트 상한: HTTP 0, 문서 deferred_cap, report=waiting_source, 작업은 정상 종료', async () => {
    const h = setup({ dartOverrides: { softCap: 1 } });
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
    await registerDiscovered(OLD);
    await h.run();
    expect(h.documentRequests()).toBe(0);
    expect((await filingDocumentOf(db, OLD))!).toMatchObject({
      status: 'deferred_cap',
      error: 'soft_cap',
    });
    expect(await reportOf(db, OLD)).toMatchObject({
      indexStatus: 'waiting_source',
      errorCode: null,
    });
    expect((await jobsIn(db, 'document.fetch'))[0]!.status).toBe('succeeded');
  });

  it('DART halt: HTTP 0, 문서 pending(halted), report=waiting_source', async () => {
    const h = setup();
    await setDartHalt(db, {
      reason: 'rate_limited',
      until: new Date(clock.now().getTime() + 6 * 3_600_000),
      dartStatus: '020',
      dartMessage: '요청 제한',
      keyFingerprint: null,
      now: clock.now(),
    });
    await registerDiscovered(OLD);
    await h.run();
    expect(h.documentRequests()).toBe(0);
    expect((await filingDocumentOf(db, OLD))!).toMatchObject({
      status: 'pending',
      error: 'halted',
    });
    expect((await reportOf(db, OLD))!.indexStatus).toBe('waiting_source');
  });

  it('020 응답: 문서 pending(halted), report=waiting_source (not_found 로 확정하지 않는다)', async () => {
    const h = setup();
    h.onDocument(() => statusXml('020', '요청 제한을 초과하였습니다.'));
    await registerDiscovered(OLD);
    await h.run();
    expect((await filingDocumentOf(db, OLD))!).toMatchObject({
      status: 'pending',
      error: 'halted',
    });
    expect((await reportOf(db, OLD))!).toMatchObject({
      indexStatus: 'waiting_source',
      errorCode: null,
    });
  });

  it('접수 24시간 미만 + 014: 재시도 대기 중에도 report=waiting_source, 일정이 소진되면 failed(dart_014)', async () => {
    const h = setup();
    h.onDocument(() => statusXml('014', '파일이 존재하지 않습니다.'));
    await registerDiscovered(YOUNG, '2025.12');
    await h.run();
    expect((await filingDocumentOf(db, YOUNG))!).toMatchObject({
      status: 'pending',
      error: 'dart_014',
    });
    expect((await reportOf(db, YOUNG))!.indexStatus).toBe('waiting_source');
    // 일정(+10m, +30m, +2h, +6h, +24h)을 따라 모두 소진한다
    for (const min of [10, 30, 120, 360, 1440]) {
      clock.advance(min * 60_000);
      await h.run();
    }
    expect(h.documentRequests()).toBe(6);
    expect(await reportOf(db, YOUNG)).toMatchObject({
      indexStatus: 'failed',
      errorCode: 'dart_014',
    });
    expect((await filingDocumentOf(db, YOUNG))!.status).toBe('not_found');
  });

  it('작업 취소(signal abort): 아무것도 쓰지 않는다 (report=waiting_source, 문서 pending, 파일 0)', async () => {
    const h = setup();
    h.onDocument(() => new Response(threeEntryZip(), { status: 200 }));
    await registerDiscovered(OLD);
    const ctl = new AbortController();
    ctl.abort();
    await expect(
      runDocumentFetch(
        {
          db,
          client: h.dart.client,
          clock,
          logger: h.captured.logger,
          signal: ctl.signal,
          job: { attempts: 1, maxAttempts: 9 },
        },
        OLD,
        h.documentCfg,
      ),
    ).rejects.toThrow();
    expect((await filingDocumentOf(db, OLD))!.status).toBe('pending');
    expect((await reportOf(db, OLD))!.indexStatus).toBe('waiting_source');
    expect(await filesOf(db, OLD)).toHaveLength(0);
  });
});

describe('복구 분기 (이미 확정된 문서의 대기 보고서를 맞춘다)', () => {
  it('문서는 fetched 인데 report 가 waiting_source → 재수집 없이 queued', async () => {
    const h = setup();
    await registerDiscovered(OLD);
    await db.execute(sql`UPDATE filing_document SET status = 'fetched' WHERE rcept_no = ${OLD}`);
    await db.execute(sql`DELETE FROM jobs WHERE queue = 'document.fetch'`);
    await enqueueJob(db, 'document.fetch', { rceptNo: OLD }, { now: clock.now() });
    await h.run();
    expect(h.documentRequests()).toBe(0);
    expect(await reportOf(db, OLD)).toMatchObject({ indexStatus: 'queued', errorCode: null });
  });

  it.each([
    ['not_found', 'dart_013'],
    ['extract_failed', 'zip_corrupt'],
  ])('문서는 %s(%s) 인데 report 가 waiting_source → failed + 같은 코드', async (status, code) => {
    const h = setup();
    await registerDiscovered(OLD);
    await db.execute(
      sql`UPDATE filing_document SET status = ${status}, error = ${code} WHERE rcept_no = ${OLD}`,
    );
    await db.execute(sql`DELETE FROM jobs WHERE queue = 'document.fetch'`);
    await enqueueJob(db, 'document.fetch', { rceptNo: OLD }, { now: clock.now() });
    await h.run();
    expect(h.documentRequests()).toBe(0);
    expect(await reportOf(db, OLD)).toMatchObject({ indexStatus: 'failed', errorCode: code });
  });

  it('이미 failed 인 report 는 원문이 나중에 fetched 여도 덮어쓰지 않는다 (waiting_source 일 때만 전이)', async () => {
    const h = setup();
    await registerDiscovered(OLD);
    await db.execute(sql`UPDATE report SET index_status = 'failed', error_code = 'dart_013'`);
    await db.execute(sql`UPDATE filing_document SET status = 'fetched' WHERE rcept_no = ${OLD}`);
    await db.execute(sql`DELETE FROM jobs WHERE queue = 'document.fetch'`);
    await enqueueJob(db, 'document.fetch', { rceptNo: OLD }, { now: clock.now() });
    await h.run();
    expect(await reportOf(db, OLD)).toMatchObject({ indexStatus: 'failed', errorCode: 'dart_013' });
  });
});

describe('이벤트 공시는 영향받지 않는다 (report 행 없음)', () => {
  it('요약이 있는 이벤트 공시: fetched → 요약 queued + summary.generate 1건, report 행 0', async () => {
    const h = setup();
    const { rceptNo } = await seedSummaryAlert(db, clock);
    await h.run();
    expect((await documentOf(db, rceptNo))!.status).toBe('fetched');
    expect((await summaryOf(db, rceptNo))!.status).toBe('queued');
    expect(await jobsIn(db, 'summary.generate')).toHaveLength(1);
    expect(await countOf(db, 'report')).toBe(0);
    const rec = h.captured.records.find((r) => r.msg === 'document.fetched')!;
    expect(rec.report).toBe(false);
  });
});

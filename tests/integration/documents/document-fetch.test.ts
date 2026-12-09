// M5-5..M5-10: document.fetch 핸들러 — 가짜 OpenDART(document.xml)·가짜 시계·실제 작업 큐/DB.
// 정상 추출 행, 014 일정(+0/+10m/+40m/+2h40m/+8h40m/+32h40m), 013/오류 응답, 추출 실패 코드(제공자 호출 0), 크기·엔트리·이름 한도,
// 소프트 상한·halt 보류(HTTP 0), 재시도 가능 오류, 작업 취소.
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runDocumentFetch } from '@/core/documents/fetch';
import { EXTRACTOR_VERSION } from '@/core/documents/extract';
import { enqueueJob } from '@/core/jobs/queues';
import { setDartHalt } from '@/core/opendart/guard';
import { markWorkerProcess } from '@/core/llm/runtime';
import { clearRegisteredSecrets } from '@/core/shared/logger';
import { alert } from '@/db/schema/alerts';
import { filingDocument } from '@/db/schema/documents';
import { apiCallLedger } from '@/db/schema/ops';
import { createFakeClock } from '../../support/clock';
import { statusXml, zipResponse } from '../../support/dart-client';
import { createTestDb, truncateAll } from '../../support/db';
import {
  bombZip,
  corruptZip,
  makeZip,
  manyEntriesZip,
  twoEntryZip,
  unsafeNameZip,
  validZip,
} from '../../support/document-zip';
import {
  HOUR,
  MIN,
  createPipeline,
  dumpStateText,
  documentOf,
  filesOf,
  jobsOf,
  llmCallsOf,
  paragraphsOf,
  seedSummaryAlert,
  summaryOf,
} from '../../support/summary-pipeline';
import { generateSpy, genResult, validOutput } from '../../support/summary-fixtures';
import { createGate } from '../../support/summary-fixtures';

const { db, close } = createTestDb();
// 화요일 10:00 KST
const START = '2026-03-03T01:00:00.000Z';
const clock = createFakeClock(START);

beforeAll(() => markWorkerProcess());
beforeEach(async () => {
  clearRegisteredSecrets();
  clock.set(START);
  await truncateAll(db);
});
afterAll(async () => close());

/** 요약 알림 + 훅 + 파이프라인 (generate 스파이는 호출되면 안 되는 시나리오에서 0 호출을 검증한다) */
async function setup(
  over: Parameters<typeof createPipeline>[0] extends infer T ? Partial<T> : never = {},
  seed: Parameters<typeof seedSummaryAlert>[2] = {},
) {
  const spy = generateSpy(genResult(validOutput()));
  const p = createPipeline({ db, clock, generate: spy.fn, ...over });
  const { rceptNo, alertId } = await seedSummaryAlert(db, clock, seed);
  return { p, spy, rceptNo, alertId };
}

describe('M5-5: 정상 ZIP → fetched + 행 + summary.generate 1건', () => {
  it('filing_document fetched(zip_sha256·zip_size·extractor_version), 파일·문단 행, 요약 queued, summary.generate 작업 1건 (dedupe summary:{rceptNo})', async () => {
    const { p, rceptNo } = await setup();
    const zip = validZip();
    p.onDocument(() => new Response(zip, { status: 200 }));
    expect(await p.run('dart')).toBe('processed');

    const doc = (await documentOf(db, rceptNo))!;
    expect(doc.status).toBe('fetched');
    expect(doc.zipSize).toBe(zip.byteLength);
    expect(doc.zipSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(doc.extractorVersion).toBe(EXTRACTOR_VERSION);
    expect(doc.error).toBeNull();
    expect(doc.fetchedAt).not.toBeNull();
    expect(doc.zipBytes?.byteLength).toBe(zip.byteLength);

    const files = await filesOf(db, rceptNo);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ fileName: '20260302000001.xml', seq: 0 });
    expect(files[0]!.charCount).toBeGreaterThan(0);

    const paras = await paragraphsOf(db, rceptNo);
    expect(paras.length).toBeGreaterThanOrEqual(6);
    expect(paras.map((x) => x.paraId)).toEqual(
      paras.map((_, i) => `p${String(i).padStart(5, '0')}`),
    );
    expect(new Set(paras.map((x) => x.kind))).toEqual(new Set(['heading', 'para', 'table_row']));
    const fileText = paras.map((x) => x.text).join('\n');
    expect(fileText.length).toBe(files[0]!.charCount);
    for (const x of paras) expect(fileText.slice(x.charStart, x.charEnd)).toBe(x.text);
    expect(paras.find((x) => x.kind === 'table_row' && x.text.includes('발행가액'))?.text).toBe(
      '발행가액 | 5,000원',
    );

    expect((await summaryOf(db, rceptNo))!.status).toBe('queued');
    const sumJobs = await jobsOf(db, 'summary.generate');
    expect(sumJobs).toHaveLength(1);
    expect(sumJobs[0]).toMatchObject({
      status: 'queued',
      dedupeKey: `summary:${rceptNo}`,
      payload: { rceptNo },
      maxAttempts: 1,
    });
    // 문서 요청은 정확히 1회
    expect(p.documentRequests()).toBe(1);
  });

  it('M5-6: 2개 엔트리 ZIP 은 두 파일 모두 저장하고 파일 순서는 해제 크기 내림차순', async () => {
    const { p, rceptNo } = await setup();
    p.onDocument(() => new Response(twoEntryZip(), { status: 200 }));
    await p.run('dart');
    const files = await filesOf(db, rceptNo);
    expect(files.map((f) => f.fileName)).toEqual([
      '20260302000001.xml',
      '20260302000001_00760.xml',
    ]);
    const paras = await paragraphsOf(db, rceptNo);
    expect(
      paras.filter((x) => x.fileName === '20260302000001_00760.xml').map((x) => x.text),
    ).toEqual(['첨부 서류의 한 문단입니다.']);
  });

  it('M5-6: 제외 대상(HEAD·STYLE·META·IMAGE) 내용은 저장되지 않는다', async () => {
    const { p, rceptNo } = await setup();
    p.onDocument(() => new Response(validZip(), { status: 200 }));
    await p.run('dart');
    const all = (await paragraphsOf(db, rceptNo)).map((x) => x.text).join('\n');
    for (const hidden of [
      '숨은 제목',
      '숨은메타',
      '숨은스타일',
      'hidden.jpg',
      '숨은이미지파일명',
    ]) {
      expect(all).not.toContain(hidden);
    }
  });

  it('같은 ZIP 을 두 번 추출하면 행이 같다 (재실행 멱등: 기존 파일·문단을 지우고 다시 삽입)', async () => {
    const { p, rceptNo } = await setup();
    p.onDocument(() => new Response(validZip(), { status: 200 }));
    await p.run('dart');
    const first = await paragraphsOf(db, rceptNo);
    // 상태를 되돌려 다시 수집한다
    await db.execute(
      sql`UPDATE filing_document SET status = 'pending' WHERE rcept_no = ${rceptNo}`,
    );
    await db.execute(
      sql`UPDATE filing_summary SET status = 'waiting_source' WHERE rcept_no = ${rceptNo}`,
    );
    await db.execute(sql`DELETE FROM jobs WHERE queue = 'summary.generate'`);
    await enqueueJob(db, 'document.fetch', { rceptNo }, { now: clock.now() });
    await p.run('dart');
    const second = await paragraphsOf(db, rceptNo);
    expect(second.map((x) => [x.paraId, x.kind, x.text, x.charStart, x.charEnd])).toEqual(
      first.map((x) => [x.paraId, x.kind, x.text, x.charStart, x.charEnd]),
    );
    expect(await filesOf(db, rceptNo)).toHaveLength(1);
    expect(await jobsOf(db, 'summary.generate')).toHaveLength(1);
  });

  it('복구: 이미 fetched 인데 요약이 queued 이고 활성 요약 작업이 없으면 다시 등록한다 (중복 없이)', async () => {
    const { p, rceptNo } = await setup();
    await p.run('dart'); // 기본 정상 ZIP
    await db.execute(sql`DELETE FROM jobs WHERE queue = 'summary.generate'`);
    await enqueueJob(db, 'document.fetch', { rceptNo }, { now: clock.now() });
    await p.run('dart');
    expect(p.documentRequests()).toBe(1); // 다시 내려받지 않는다
    expect(await jobsOf(db, 'summary.generate')).toHaveLength(1);
    // 한 번 더 실행해도 중복 등록되지 않는다
    await enqueueJob(db, 'document.fetch', { rceptNo }, { now: clock.now() });
    await p.run('dart');
    expect(await jobsOf(db, 'summary.generate')).toHaveLength(1);
  });

  it('알림 행은 수집 결과와 무관하게 그대로다 (M5-7: 알림·DART 링크 불변)', async () => {
    const { p, rceptNo, alertId } = await setup();
    const before = (await db.select().from(alert).where(eq(alert.id, alertId)))[0]!;
    p.onDocument(() => statusXml('014', '파일이 존재하지 않습니다.'));
    await p.drain('dart');
    const after = (await db.select().from(alert).where(eq(alert.id, alertId)))[0]!;
    expect(after).toEqual(before);
    expect((await summaryOf(db, rceptNo))!.status).not.toBe('ready');
  });
});

describe('M5-7: 014 재시도 일정 (같은 작업 + RetryJobError)', () => {
  it('접수 24시간 미만: +0, +10m, +40m, +2h40m, +8h40m, +32h40m 에 6번 요청한 뒤 not_found / no_source', async () => {
    const { p, rceptNo, spy } = await setup({}, { rceptDt: '2026-03-03' });
    const callTimes: number[] = [];
    p.onDocument(() => {
      callTimes.push(clock.now().getTime());
      return statusXml('014', '파일이 존재하지 않습니다.');
    });
    const t0 = clock.now().getTime();

    // 각 시도 사이: 지연 전에는 클레임되지 않고(idle), 지연이 지나면 처리된다
    const gaps = [10, 30, 120, 360, 1440].map((m) => m * MIN);
    expect(await p.run('dart')).toBe('processed'); // +0
    for (const [i, gap] of gaps.entries()) {
      const job = (await jobsOf(db, 'document.fetch'))[0]!;
      expect(job.status).toBe('queued');
      expect(job.runAfter.getTime() - clock.now().getTime()).toBe(gap);
      // 문서·요약은 대기 상태이고 시도 횟수가 기록된다
      expect((await documentOf(db, rceptNo))!).toMatchObject({
        status: 'pending',
        error: 'dart_014',
        notFoundAttempts: i + 1,
      });
      expect((await summaryOf(db, rceptNo))!.status).toBe('waiting_source');
      clock.advance(gap - 1);
      expect(await p.run('dart')).toBe('idle'); // 아직 실행 시각 전
      clock.advance(1);
      expect(await p.run('dart')).toBe('processed');
    }

    expect(callTimes.map((t) => t - t0)).toEqual([
      0,
      10 * MIN,
      40 * MIN,
      160 * MIN, // 2h40m
      520 * MIN, // 8h40m
      1960 * MIN, // 32h40m
    ]);
    expect(p.documentRequests()).toBe(6);
    expect(await p.run('dart')).toBe('idle'); // 더 이상 재시도 없음

    expect((await documentOf(db, rceptNo))!).toMatchObject({
      status: 'not_found',
      error: 'dart_014',
      notFoundAttempts: 6,
    });
    const s = (await summaryOf(db, rceptNo))!;
    expect(s).toMatchObject({ status: 'no_source', errorClass: 'dart_014' });
    expect(s.completedAt).not.toBeNull();
    // 작업은 같은 1건이며 정상 종료(dead 아님), 시도 6 ≤ max_attempts 9
    const jobsList = await jobsOf(db, 'document.fetch');
    expect(jobsList).toHaveLength(1);
    expect(jobsList[0]).toMatchObject({ status: 'succeeded', attempts: 6, maxAttempts: 9 });
    expect(spy.calls).toHaveLength(0); // LLM 호출 0
    expect(await jobsOf(db, 'summary.generate')).toHaveLength(0);
    expect(await llmCallsOf(db)).toHaveLength(0);
  });

  it('014 는 클라이언트 안에서 재시도하지 않는다 (시도당 HTTP 1회, 원장 1행)', async () => {
    const { p } = await setup({}, { rceptDt: '2026-03-03' });
    p.onDocument(() => statusXml('014'));
    await p.run('dart');
    expect(p.documentRequests()).toBe(1);
    expect(
      await db.select().from(apiCallLedger).where(eq(apiCallLedger.purpose, 'document')),
    ).toHaveLength(1);
  });

  it('접수 24시간 이상(오래된 공시): 첫 014 에서 바로 not_found / no_source (요청 1회)', async () => {
    const { p, rceptNo } = await setup({}, { rceptDt: '2026-01-01' });
    p.onDocument(() => statusXml('014'));
    await p.run('dart');
    expect(p.documentRequests()).toBe(1);
    expect((await documentOf(db, rceptNo))!).toMatchObject({
      status: 'not_found',
      error: 'dart_014',
      notFoundAttempts: 1,
    });
    expect((await summaryOf(db, rceptNo))!).toMatchObject({
      status: 'no_source',
      errorClass: 'dart_014',
    });
    expect(await p.run('dart')).toBe('idle');
  });

  it('경계: 접수일(rcept_dt) 다음 날 24시간이 막 지난 시각에는 신규로 보지 않는다', async () => {
    // rcept_dt 2026-03-01 → 하루의 끝 03-02 00:00 KST, +24h = 03-03 00:00 KST. 시계: 03-03 10:00 KST → 오래됨
    const { p, rceptNo } = await setup({}, { rceptDt: '2026-03-01' });
    p.onDocument(() => statusXml('014'));
    await p.run('dart');
    expect(p.documentRequests()).toBe(1);
    expect((await documentOf(db, rceptNo))!.status).toBe('not_found');
  });

  it('도중에 014 후 문서가 올라오면 정상 수집한다 (not_found_attempts 가 남고 fetched 로 끝난다)', async () => {
    const { p, rceptNo } = await setup({}, { rceptDt: '2026-03-03' });
    p.onDocument((n) =>
      n < 3 ? statusXml('014') : zipResponse({ 'a.xml': '<P>늦게 올라온 본문 문단입니다</P>' }),
    );
    await p.run('dart');
    clock.advance(10 * MIN);
    await p.run('dart');
    clock.advance(30 * MIN);
    await p.run('dart');
    const doc = (await documentOf(db, rceptNo))!;
    expect(doc.status).toBe('fetched');
    expect(doc.notFoundAttempts).toBe(2);
    expect(p.documentRequests()).toBe(3);
    expect((await summaryOf(db, rceptNo))!.status).toBe('queued');
    expect(await jobsOf(db, 'summary.generate')).toHaveLength(1);
  });

  it('스케줄러 재등록으로 새 작업이 생겨도 not_found_attempts 일정을 이어 간다 (처음부터 다시 세지 않는다)', async () => {
    const { p, rceptNo } = await setup({}, { rceptDt: '2026-03-03' });
    p.onDocument(() => statusXml('014'));
    await p.run('dart');
    // 작업이 사라진 상황 (예: 보존 기간 정리)을 재현하고 새 작업을 등록한다
    await db.execute(sql`DELETE FROM jobs WHERE queue = 'document.fetch'`);
    await enqueueJob(db, 'document.fetch', { rceptNo }, { now: clock.now(), maxAttempts: 9 });
    await p.run('dart');
    expect((await documentOf(db, rceptNo))!.notFoundAttempts).toBe(2);
    const job = (await jobsOf(db, 'document.fetch'))[0]!;
    // 두 번째 지연(30분)이 적용된다
    expect(job.runAfter.getTime() - clock.now().getTime()).toBe(30 * MIN);
  });

  it('작업 시도 한도에 닿으면 dead 가 되지 않고 최종 not_found 로 마무리한다', async () => {
    const { p, rceptNo } = await setup({}, { rceptDt: '2026-03-03' });
    p.onDocument(() => statusXml('014'));
    const ctx = {
      db,
      client: p.dart.client,
      clock,
      logger: p.captured.logger,
      job: { attempts: 9, maxAttempts: 9 },
    };
    // not_found_attempts=0, 젊은 공시이지만 attempts >= maxAttempts → 재시도(throw) 대신 마무리
    await runDocumentFetch(ctx, rceptNo, p.documentCfg);
    expect((await documentOf(db, rceptNo))!.status).toBe('not_found');
    expect((await summaryOf(db, rceptNo))!.status).toBe('no_source');
  });
});

describe('M5-8: 오류 응답·추출 실패 → no_source, LLM 호출 0', () => {
  async function expectFailed(
    p: Awaited<ReturnType<typeof setup>>['p'],
    spy: { calls: unknown[] },
    rceptNo: string,
    docStatus: 'not_found' | 'extract_failed',
    code: string,
  ) {
    expect((await documentOf(db, rceptNo))!).toMatchObject({ status: docStatus, error: code });
    expect((await summaryOf(db, rceptNo))!).toMatchObject({
      status: 'no_source',
      errorClass: code,
    });
    expect(await jobsOf(db, 'summary.generate')).toHaveLength(0);
    expect(await p.drain('llm')).toBe(0);
    expect(spy.calls).toHaveLength(0);
    expect(await llmCallsOf(db)).toHaveLength(0);
    expect(await filesOf(db, rceptNo)).toHaveLength(0);
  }

  it('013 → not_found(dart_013)', async () => {
    const { p, spy, rceptNo } = await setup();
    p.onDocument(() => statusXml('013', '조회된 데이터가 없습니다.'));
    await p.run('dart');
    await expectFailed(p, spy, rceptNo, 'not_found', 'dart_013');
    expect(p.documentRequests()).toBe(1);
  });

  it('손상된 ZIP → extract_failed(zip_corrupt), ZIP 바이트는 보관한다', async () => {
    const { p, spy, rceptNo } = await setup();
    const bad = corruptZip();
    p.onDocument(() => new Response(bad, { status: 200 }));
    await p.run('dart');
    await expectFailed(p, spy, rceptNo, 'extract_failed', 'zip_corrupt');
    const doc = (await documentOf(db, rceptNo))!;
    expect(doc.zipSize).toBe(bad.byteLength);
    expect(doc.zipSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(doc.zipBytes?.byteLength).toBe(bad.byteLength);
  });

  it('문단이 0개인 ZIP → extract_failed(no_paragraphs)', async () => {
    const { p, spy, rceptNo } = await setup();
    p.onDocument(
      () =>
        new Response(makeZip({ 'a.xml': '<DOCUMENT><HEAD><TITLE>빈</TITLE></HEAD></DOCUMENT>' }), {
          status: 200,
        }),
    );
    await p.run('dart');
    await expectFailed(p, spy, rceptNo, 'extract_failed', 'no_paragraphs');
  });

  it('ZIP 도 XML 상태 응답도 아닌 본문 → extract_failed(invalid_response)', async () => {
    const { p, spy, rceptNo } = await setup();
    p.onDocument(() => new Response('<html>점검 중입니다</html>', { status: 200 }));
    await p.run('dart');
    await expectFailed(p, spy, rceptNo, 'extract_failed', 'invalid_response');
  });

  it('재시도 불가 DART 상태(예: 100 요청 오류)는 not_found(dart_100) / no_source', async () => {
    const { p, spy, rceptNo } = await setup();
    p.onDocument(() => statusXml('100', '필드의 부적절한 값'));
    await p.run('dart');
    await expectFailed(p, spy, rceptNo, 'not_found', 'dart_100');
  });
});

describe('M5-9: 크기·엔트리·이름 한도 (디스크에 쓰지 않음)', () => {
  it('응답이 DOCUMENT_MAX_ZIP_MB 를 넘으면 풀지 않고 extract_failed(too_large), ZIP 바이트도 저장하지 않는다', async () => {
    const { p, spy, rceptNo } = await setup({ dartOverrides: { documentMaxBytes: 1024 * 1024 } });
    const big = new Uint8Array(2 * 1024 * 1024);
    big.set([0x50, 0x4b, 0x03, 0x04]);
    p.onDocument(() => new Response(big, { status: 200 }));
    await p.run('dart');
    const doc = (await documentOf(db, rceptNo))!;
    expect(doc).toMatchObject({ status: 'extract_failed', error: 'too_large' });
    expect(doc.zipBytes).toBeNull();
    expect(doc.zipSize).toBeNull();
    expect(p.documentRequests()).toBe(1); // 재시도 없음
    expect((await summaryOf(db, rceptNo))!).toMatchObject({
      status: 'no_source',
      errorClass: 'too_large',
    });
    expect(spy.calls).toHaveLength(0);
  });

  it('엔트리 201개 → extract_failed(too_many_entries), 200개는 통과', async () => {
    const a = await setup();
    a.p.onDocument(() => new Response(manyEntriesZip(201), { status: 200 }));
    await a.p.run('dart');
    expect((await documentOf(db, a.rceptNo))!).toMatchObject({
      status: 'extract_failed',
      error: 'too_many_entries',
    });

    await truncateAll(db);
    const b = await setup();
    b.p.onDocument(() => new Response(manyEntriesZip(200), { status: 200 }));
    await b.p.run('dart');
    expect((await documentOf(db, b.rceptNo))!.status).toBe('fetched');
    expect(await filesOf(db, b.rceptNo)).toHaveLength(200);
  });

  it('압축 해제 총량이 한도를 넘는 폭탄 ZIP → extract_failed(unzipped_too_large)', async () => {
    const { p, spy, rceptNo } = await setup({ documents: { maxUnzippedBytes: 1024 * 1024 } });
    const bomb = bombZip(30 * 1024 * 1024);
    expect(bomb.byteLength).toBeLessThan(200 * 1024); // 압축본은 한도 안
    p.onDocument(() => new Response(bomb, { status: 200 }));
    await p.run('dart');
    expect((await documentOf(db, rceptNo))!).toMatchObject({
      status: 'extract_failed',
      error: 'unzipped_too_large',
    });
    expect(await filesOf(db, rceptNo)).toHaveLength(0);
    expect(spy.calls).toHaveLength(0);
  });

  it.each(['../evil.xml', '/abs/evil.xml', 'sub/dir.xml', 'C:evil.xml', 'ctrl\u0007name.xml'])(
    '위험한 엔트리 이름 %j → extract_failed(unsafe_entry_name), 이름이 document_file 에 도달하지 않는다',
    async (name) => {
      const { p, rceptNo } = await setup();
      p.onDocument(() => new Response(unsafeNameZip(name), { status: 200 }));
      await p.run('dart');
      expect((await documentOf(db, rceptNo))!).toMatchObject({
        status: 'extract_failed',
        error: 'unsafe_entry_name',
      });
      expect(await filesOf(db, rceptNo)).toHaveLength(0);
      expect(await paragraphsOf(db, rceptNo)).toHaveLength(0);
    },
  );

  it('문단 수 상한 초과 → extract_failed(too_many_paragraphs)', async () => {
    const { p, rceptNo } = await setup({ documents: { maxParagraphs: 3 } });
    p.onDocument(() => new Response(validZip(), { status: 200 }));
    await p.run('dart');
    expect((await documentOf(db, rceptNo))!).toMatchObject({
      status: 'extract_failed',
      error: 'too_many_paragraphs',
    });
  });
});

describe('M5-10: 소프트 상한·halt 보류 (HTTP 0)', () => {
  it('소프트 상한 도달: document.xml HTTP 0건, deferred_cap, 요약 waiting_source, 작업은 정상 종료', async () => {
    const { p, spy, rceptNo } = await setup({ dartOverrides: { softCap: 1 } });
    // 오늘(KST) 원장이 이미 상한에 도달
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
    await p.run('dart');
    expect(p.documentRequests()).toBe(0);
    expect((await documentOf(db, rceptNo))!).toMatchObject({
      status: 'deferred_cap',
      error: 'soft_cap',
    });
    expect((await summaryOf(db, rceptNo))!.status).toBe('waiting_source');
    const j = (await jobsOf(db, 'document.fetch'))[0]!;
    expect(j.status).toBe('succeeded');
    expect(spy.calls).toHaveLength(0);
  });

  it('DART halt(rate_limited) 중: HTTP 0건, pending(halted), 요약 waiting_source', async () => {
    const { p, rceptNo } = await setup();
    await setDartHalt(db, {
      reason: 'rate_limited',
      until: new Date(clock.now().getTime() + 6 * HOUR),
      dartStatus: '020',
      dartMessage: '요청 제한',
      keyFingerprint: null,
      now: clock.now(),
    });
    await p.run('dart');
    expect(p.documentRequests()).toBe(0);
    expect((await documentOf(db, rceptNo))!).toMatchObject({ status: 'pending', error: 'halted' });
    expect((await summaryOf(db, rceptNo))!.status).toBe('waiting_source');
    expect((await jobsOf(db, 'document.fetch'))[0]!.status).toBe('succeeded');
  });

  it('응답이 020(요청 제한)이면 클라이언트가 halt 를 걸고 문서는 pending(halted) 으로 보류된다 (not_found 로 확정하지 않는다)', async () => {
    const { p, rceptNo } = await setup();
    p.onDocument(() => statusXml('020', '요청 제한을 초과하였습니다.'));
    await p.run('dart');
    expect(p.documentRequests()).toBe(1);
    expect((await documentOf(db, rceptNo))!).toMatchObject({ status: 'pending', error: 'halted' });
    expect((await summaryOf(db, rceptNo))!.status).toBe('waiting_source');
    // 이후 시도는 HTTP 0건
    await db.execute(sql`DELETE FROM jobs WHERE queue = 'document.fetch'`);
    await enqueueJob(db, 'document.fetch', { rceptNo }, { now: clock.now() });
    await p.run('dart');
    expect(p.documentRequests()).toBe(1);
  });
});

describe('재시도 가능 오류·작업 취소', () => {
  it('5xx 가 계속되면(클라이언트 재시도 후) 시도가 남은 작업은 다시 던져 큐 백오프로 재시도하고 문서 상태는 그대로다', async () => {
    const { p, rceptNo } = await setup();
    p.onDocument(() => new Response('server error', { status: 503 }));
    await p.run('dart');
    const job = (await jobsOf(db, 'document.fetch'))[0]!;
    expect(job.status).toBe('queued');
    expect(job.attempts).toBe(1);
    expect(job.lastError).toBeTruthy();
    expect((await documentOf(db, rceptNo))!.status).toBe('pending');
    expect((await summaryOf(db, rceptNo))!.status).toBe('queued');
  });

  it('마지막 시도(attempts = max_attempts)에서도 실패하면 not_found(fetch_failed) / no_source 로 마무리한다', async () => {
    const { p, rceptNo } = await setup();
    p.onDocument(() => new Response('server error', { status: 503 }));
    await runDocumentFetch(
      {
        db,
        client: p.dart.client,
        clock,
        logger: p.captured.logger,
        job: { attempts: 9, maxAttempts: 9 },
      },
      rceptNo,
      p.documentCfg,
    );
    expect((await documentOf(db, rceptNo))!).toMatchObject({
      status: 'not_found',
      error: 'fetch_failed',
    });
    expect((await summaryOf(db, rceptNo))!).toMatchObject({
      status: 'no_source',
      errorClass: 'fetch_failed',
    });
  });

  it('작업 취소(signal abort): 아무것도 쓰지 않고 고정 메시지 오류를 던진다', async () => {
    const { p, rceptNo } = await setup();
    const gate = createGate();
    p.onDocument(async () => {
      await gate.promise;
      return new Response(validZip(), { status: 200 });
    });
    const ctl = new AbortController();
    const running = runDocumentFetch(
      {
        db,
        client: p.dart.client,
        clock,
        logger: p.captured.logger,
        signal: ctl.signal,
        job: { attempts: 1, maxAttempts: 9 },
      },
      rceptNo,
      p.documentCfg,
    );
    ctl.abort();
    gate.release();
    await expect(running).rejects.toThrow('aborted: worker shutdown or lease lost');
    expect((await documentOf(db, rceptNo))!.status).toBe('pending');
    expect((await summaryOf(db, rceptNo))!.status).toBe('queued');
    expect(await filesOf(db, rceptNo)).toHaveLength(0);
  });

  it('문서 행이 없으면(훅이 만들지 않은 공시) 기록만 하고 끝낸다 — HTTP 0', async () => {
    const { p, rceptNo } = await setup({}, { hookProvider: null });
    await enqueueJob(db, 'document.fetch', { rceptNo }, { now: clock.now() });
    await p.run('dart');
    expect(p.documentRequests()).toBe(0);
    expect(await db.select().from(filingDocument)).toHaveLength(0);
  });
});

describe('M5-30: 오류 코드는 고정 문자열이고 DART 응답 문구·본문은 저장하지 않는다', () => {
  it('013/014 의 메시지 문구가 문서·요약·작업 행 어디에도 남지 않는다', async () => {
    const { p } = await setup({}, { rceptDt: '2026-01-01' });
    p.onDocument(() => statusXml('014', 'SECRET_VENDOR_MESSAGE_가나다'));
    await p.run('dart');
    expect(await dumpStateText(db)).not.toContain('SECRET_VENDOR_MESSAGE');
  });
});

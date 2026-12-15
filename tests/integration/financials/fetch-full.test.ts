// P3-M3 (fin.fetch_full 본체): 호출 수·순서·저장, 멱등 재실행, 정정(P3-6 analog), 013·HTML-200 항목 실패 후 계속(P3-3/P3-4 analog),
// 소프트 상한·halt 중단(실패 기록 없음, 재개), 정기 폴링 양보(YIELD_JOB), 취소, 예상 밖 오류 전파, 로그·last_error 비노출(P3-23 analog).
// 실제 OpenDART 는 호출하지 않는다 (가짜 fetch).
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  runFinFetchFull,
  type FinFetchFullConfig,
  type FinFetchFullDeps,
} from '@/core/financials/fetch-full';
import { enqueueJob } from '@/core/jobs/queues';
import { processNextJob } from '@/core/jobs/runner';
import { jobs } from '@/db/schema/ops';
import { createHandlers } from '@/worker/handlers';
import { FAKE_DART_KEY, ledgerRows, statusJson } from '../../support/dart-client';
import { createTestDb, truncateAll } from '../../support/db';
import {
  FIN_YEAR,
  HTML_SENTINEL,
  createFullHarness,
  fullRceptNo,
  fullRowsFor,
  fullStatements,
  htmlResponse,
  rawStatements,
  type FullHarness,
} from '../../support/fin-full';
import { seedListed } from '../../support/fin-bulk';
import { code } from '../../support/ingestion';

const { db, close } = createTestDb({ max: 12 });
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const CORP = code(7);

beforeEach(async () => {
  await truncateAll(db);
  await seedListed(db, 12);
});
afterAll(async () => close());

const run = (
  h: FullHarness,
  cfg: Partial<FinFetchFullConfig> = {},
  extra: Partial<FinFetchFullDeps> = {},
) =>
  runFinFetchFull(
    { db, client: h.client, clock: h.clock, logger: h.captured.logger, ...extra },
    { corpCode: CORP, reason: 'scheduled', ...cfg },
  );

const keyOf = (q: { bsnsYear: number; fsDiv: string }) => `${q.bsnsYear}/${q.fsDiv}`;
const stateOf = async (year: number, fs: 'CFS' | 'OFS') =>
  (await fullStatements(db)).find((r) => r.bsnsYear === year && r.fsDiv === fs)!;

describe('첫 조회: 호출 수·순서·저장', () => {
  it('회사 1곳 = 정확히 10번 호출(5개 연도 × CFS/OFS), 최신 연도 먼저 CFS 다음 OFS, 11011 만, fs_div 포함', async () => {
    const h = createFullHarness({ db });
    const res = await run(h);
    expect(res).toMatchObject({ outcome: 'completed', stopReason: null });
    expect(res.items).toHaveLength(10);
    expect(res.items.every((i) => i.outcome === 'ok')).toBe(true);
    const qs = h.queries();
    expect(qs.map(keyOf)).toEqual([
      '2025/CFS',
      '2025/OFS',
      '2024/CFS',
      '2024/OFS',
      '2023/CFS',
      '2023/OFS',
      '2022/CFS',
      '2022/OFS',
      '2021/CFS',
      '2021/OFS',
    ]);
    expect(qs.every((q) => q.corpCode === CORP && q.reprtCode === '11011')).toBe(true);
  });

  it('호출마다 원장 1행: purpose fin_full, corp_code 는 이 회사, 총 10행 (P3-1 analog)', async () => {
    const h = createFullHarness({ db });
    await run(h);
    const rows = await ledgerRows(db);
    expect(rows).toHaveLength(10);
    expect(
      rows.every(
        (r) =>
          r.purpose === 'fin_full' &&
          r.corpCode === CORP &&
          r.endpoint === 'fnlttSinglAcntAll.json' &&
          r.dartStatus === '000',
      ),
    ).toBe(true);
  });

  it('스냅숏 10행(ok)을 저장한다: 접수번호·통화·행 수·개수 열, 응답 순서 보존', async () => {
    const h = createFullHarness({ db });
    await run(h);
    const snaps = await fullStatements(db);
    expect(snaps).toHaveLength(10);
    const s = await stateOf(2025, 'CFS');
    const src = fullRowsFor(7, { year: 2025 });
    expect(s).toMatchObject({
      corpCode: CORP,
      reprtCode: '11011',
      status: 'ok',
      rceptNo: fullRceptNo(7, 2025),
      currency: 'KRW',
      rowCount: src.length,
      mainRowCount: src.filter((r) => r.sj_div !== 'SCE').length,
      nonstandardCount: 1,
      rejectedCount: 0,
      consecutiveFailures: 0,
      lastErrorClass: null,
      lastDartStatus: null,
      fetchedAt: h.clock.now(),
      attemptedAt: h.clock.now(),
    });
    const rows = s.rows as Array<{ id: string; sj: string; nm: string }>;
    expect(rows.map((r) => r.id)).toEqual(src.map((r) => r.account_id));
    expect(rows.map((r) => r.sj)).toEqual(src.map((r) => r.sj_div));
    // 연도별 접수번호가 다르다 (연도마다 자기 응답)
    expect(new Set(snaps.map((x) => x.rceptNo)).size).toBe(5);
  });

  it('금액은 JSON 숫자가 아니라 정확 정수 "문자열"로 저장된다 (2^53+1 보존)', async () => {
    const h = createFullHarness({ db });
    h.setRows((q) =>
      fullRowsFor(7, {
        year: q.bsnsYear,
        amounts: { 'ifrs-full_Assets': '9,007,199,254,740,993' },
      }),
    );
    await run(h);
    const r = await db.execute(
      sql`SELECT jsonb_typeof(rows->0->'amt') AS t, rows->0->>'amt' AS v FROM fin_full_statement WHERE bsns_year = 2025 AND fs_div = 'CFS'`,
    );
    expect(r.rows[0]).toEqual({ t: 'string', v: '9007199254740993' });
    const s = await stateOf(2025, 'CFS');
    expect((s.rows as Array<{ amt: string }>)[0]!.amt).toBe('9007199254740993');
    // 모든 행의 amt 는 문자열 또는 null (숫자 타입 없음)
    const bad = await db.execute(
      sql`SELECT count(*)::int AS n FROM fin_full_statement, jsonb_array_elements(rows) e WHERE jsonb_typeof(e->'amt') NOT IN ('string','null')`,
    );
    expect((bad.rows[0] as { n: number }).n).toBe(0);
  });

  it("값 없음('', '-')은 null 로, 형식 오류 금액은 null + rejected_count 로 센다 (0 이 아니다)", async () => {
    const h = createFullHarness({ db });
    h.setRows((q) =>
      fullRowsFor(7, {
        year: q.bsnsYear,
        amounts: {
          'ifrs-full_Assets': '',
          'ifrs-full_Liabilities': '-',
          'ifrs-full_Equity': 'abc',
        },
      }),
    );
    await run(h, {}, {});
    const s = await stateOf(2025, 'CFS');
    const by = Object.fromEntries(
      (s.rows as Array<{ id: string; sj: string; amt: string | null }>)
        .filter((r) => r.sj === 'BS')
        .map((r) => [r.id, r.amt]),
    );
    expect(by['ifrs-full_Assets']).toBeNull();
    expect(by['ifrs-full_Liabilities']).toBeNull();
    expect(by['ifrs-full_Equity']).toBeNull();
    // 'abc' 만 거부 ('' 와 '-' 는 값 없음). ifrs-full_Equity 는 재무상태표 1행 + 자본변동표 2행에 있어 3행이다
    expect(s.rejectedCount).toBe(3);
  });

  it('응답 원본을 fin_raw_statement 에 rcept_no 별 버전으로 저장한다 (body 는 원래 JSON, body_bytes 는 UTF-8 길이)', async () => {
    const h = createFullHarness({ db });
    await run(h);
    const raws = await rawStatements(db);
    expect(raws).toHaveLength(10);
    const raw = raws.find((r) => r.bsnsYear === 2025 && r.fsDiv === 'CFS')!;
    const expected = { status: '000', message: '정상', list: fullRowsFor(7, { year: 2025 }) };
    expect(raw.body).toEqual(expected);
    expect(raw.bodyBytes).toBe(Buffer.byteLength(JSON.stringify(expected), 'utf8'));
    expect(raw.rceptNo).toBe(fullRceptNo(7, 2025));
    expect(raw.firstSeenAt).toEqual(h.clock.now());
    expect(raw.lastSeenAt).toEqual(h.clock.now());
  });

  it('D7: 관심 회사 11곳 첫 조회는 호출 110번 이하다 (회사당 10번)', async () => {
    const h = createFullHarness({ db });
    for (let n = 1; n <= 11; n++) await run(h, { corpCode: code(n) });
    expect(h.queries()).toHaveLength(110);
    expect(await ledgerRows(db)).toHaveLength(110);
    expect((await fullStatements(db)).length).toBe(110);
  });

  it('할 일이 없으면 noop 이고 호출이 없다 (최근에 모두 성공)', async () => {
    const h = createFullHarness({ db });
    await run(h);
    const before = h.queries().length;
    h.clock.advance(60 * MIN);
    const res = await run(h);
    expect(res).toMatchObject({ outcome: 'noop', stopReason: null, items: [] });
    expect(h.queries()).toHaveLength(before);
  });
});

describe('개수 열과 거부 행', () => {
  it('비표준 행·SCE·길이 초과·다른 회사 행의 개수를 스냅숏에 남긴다', async () => {
    const h = createFullHarness({ db });
    h.setRows((q) => [
      ...fullRowsFor(7, { year: q.bsnsYear }),
      { ...fullRowsFor(7, { year: q.bsnsYear })[0]!, corp_code: code(8) }, // 다른 회사
      { ...fullRowsFor(7, { year: q.bsnsYear })[0]!, account_nm: '가'.repeat(201) }, // 길이 초과
    ]);
    await run(h);
    const s = await stateOf(2025, 'CFS');
    const src = fullRowsFor(7, { year: 2025 });
    expect(s.rowCount).toBe(src.length);
    expect(s.mainRowCount).toBe(src.filter((r) => r.sj_div !== 'SCE').length);
    expect(s.nonstandardCount).toBe(1);
    expect(s.rejectedCount).toBe(2);
  });

  it('000 인데 행이 모두 거부되면 no_data 가 아니라 all_rows_rejected 항목 실패이고 원본은 저장하지 않는다', async () => {
    const h = createFullHarness({ db });
    h.setRows((q) =>
      fullRowsFor(8, { year: q.bsnsYear }).map((r) => ({ ...r, corp_code: code(9) })),
    );
    const res = await run(h);
    expect(res.outcome).toBe('completed');
    expect(res.items).toHaveLength(10);
    expect(
      res.items.every((i) => i.outcome === 'failed' && i.errorClass === 'all_rows_rejected'),
    ).toBe(true);
    const snaps = await fullStatements(db);
    expect(snaps).toHaveLength(10);
    for (const s of snaps) {
      expect(s).toMatchObject({
        status: 'failed',
        consecutiveFailures: 1,
        lastErrorClass: 'all_rows_rejected',
        lastDartStatus: null,
        rceptNo: null,
        rows: [],
      });
    }
    expect(await rawStatements(db)).toHaveLength(0);
  });

  it('000 인데 행이 모두 거부돼도 이미 저장된 ok 스냅숏은 지우지 않는다 (rows·rcept_no·fetched_at 유지, 실패 수 +1)', async () => {
    const h = createFullHarness({ db });
    await run(h);
    const before = await stateOf(2025, 'CFS');
    const rawBefore = await rawStatements(db);
    expect(before.status).toBe('ok');
    expect(rawBefore).toHaveLength(10);

    h.clock.advance(60 * MIN);
    h.setRows((q) =>
      fullRowsFor(7, { year: q.bsnsYear }).map((r) => ({ ...r, corp_code: code(9) })),
    );
    const res = await run(h, { reason: 'manual', requestedAt: h.clock.now() });
    expect(res.items).toHaveLength(10);
    expect(
      res.items.every((i) => i.outcome === 'failed' && i.errorClass === 'all_rows_rejected'),
    ).toBe(true);

    const after = await stateOf(2025, 'CFS');
    expect(after.status).toBe('ok');
    expect(after.rows).toEqual(before.rows);
    expect(after.rceptNo).toBe(before.rceptNo);
    expect(after.currency).toBe(before.currency);
    expect(after.rowCount).toBe(before.rowCount);
    expect(after.fetchedAt).toEqual(before.fetchedAt);
    expect(after.updatedAt).toEqual(before.updatedAt);
    expect(after.consecutiveFailures).toBe(before.consecutiveFailures + 1);
    expect(after.lastErrorClass).toBe('all_rows_rejected');
    expect(after.attemptedAt).toEqual(h.clock.now());
    // 원본은 그대로다 (개수·내용·last_seen_at 모두 변경 없음)
    expect(await rawStatements(db)).toEqual(rawBefore);
  });

  it('000 이고 list 가 빈 배열이면 no_data 이고 원본은 저장하지 않는다 (실패가 아니다)', async () => {
    const h = createFullHarness({ db });
    h.onCall(
      () =>
        new Response(JSON.stringify({ status: '000', message: '정상', list: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );
    const res = await run(h);
    expect(res.outcome).toBe('completed');
    expect(res.items).toHaveLength(10);
    expect(res.items.every((i) => i.outcome === 'no_data' && i.errorClass === null)).toBe(true);
    const snaps = await fullStatements(db);
    expect(snaps).toHaveLength(10);
    expect(
      snaps.every(
        (s) => s.status === 'no_data' && s.consecutiveFailures === 0 && s.lastErrorClass === null,
      ),
    ).toBe(true);
    expect(await rawStatements(db)).toHaveLength(0);
  });

  it('응답 본문의 행 밖 필드(message)에 \u0000 이 있어도 그 항목은 ok 이고 행·rcept_no·금액이 깨끗한 응답과 같다 (원본은 정리된 본문)', async () => {
    // 비교 기준: 같은 응답을 \u0000 없이 저장한 결과
    const clean = createFullHarness({ db });
    await run(clean);
    const cleanState = await stateOf(2025, 'CFS');
    expect(cleanState.status).toBe('ok');

    await truncateAll(db);
    await seedListed(db, 12);

    const h = createFullHarness({ db });
    // 첫 항목(2025/CFS)의 응답 본문 행 밖 필드에 NUL 을 넣는다 (예전에는 ::jsonb 저장에서 22P05 로 항목이 실패했다)
    h.onCall((q, i) =>
      i === 0
        ? new Response(
            JSON.stringify({
              status: '000',
              message: '정상\u0000',
              list: fullRowsFor(7, { year: q.bsnsYear }),
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        : undefined,
    );
    const res = await run(h);
    expect(res.outcome).toBe('completed');
    expect(res.stopReason).toBeNull();
    expect(res.items).toHaveLength(10);
    expect(res.items.every((i) => i.outcome === 'ok')).toBe(true);
    expect(
      h.captured.records.some(
        (r) => r.msg === 'fin_full.item_failed' && r.errorClass === 'unstorable_response',
      ),
    ).toBe(false);

    const s = await stateOf(2025, 'CFS');
    expect(s).toMatchObject({
      status: 'ok',
      consecutiveFailures: 0,
      lastErrorClass: null,
    });
    // 스냅숏의 행·rcept_no·통화·개수는 깨끗한 응답과 같다
    expect(s.rows).toEqual(cleanState.rows);
    expect(s.rceptNo).toBe(cleanState.rceptNo);
    expect(s.currency).toBe(cleanState.currency);
    expect(s.rowCount).toBe(cleanState.rowCount);

    // 원본 10건이 모두 저장되고 message 는 정리됐으며 list 는 그대로다
    const raws = await rawStatements(db);
    expect(raws).toHaveLength(10);
    const raw = raws.find((r) => r.bsnsYear === 2025 && r.fsDiv === 'CFS')!;
    const body = raw.body as { status: string; message: string; list: unknown[] };
    expect(body.status).toBe('000');
    expect(body.message).toBe('정상');
    expect(body.list).toEqual(fullRowsFor(7, { year: 2025 }));
    expect(raw.bodyBytes).toBe(Buffer.byteLength(JSON.stringify(raw.body), 'utf8'));

    // 같은 응답으로 다시 받아도 원본은 바뀌지 않는다 (정리 결과가 같아 IS DISTINCT FROM 이 거짓)
    const rawBefore = await rawStatements(db);
    h.clock.advance(60 * MIN);
    h.onCall((q) =>
      q.bsnsYear === 2025 && q.fsDiv === 'CFS'
        ? new Response(
            JSON.stringify({
              status: '000',
              message: '정상\u0000',
              list: fullRowsFor(7, { year: q.bsnsYear }),
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        : undefined,
    );
    const again = await run(h, { reason: 'manual', requestedAt: h.clock.now() });
    expect(again.items.every((i) => i.outcome === 'ok')).toBe(true);
    expect(again.items.find((i) => i.bsnsYear === 2025 && i.fsDiv === 'CFS')).toMatchObject({
      outcome: 'ok',
    });
    // 저장 결과 로그(debug): 다시 받은 2025/CFS 의 원본은 unchanged 이다
    const itemLogs = h.captured.records.filter(
      (r) => r.msg === 'fin_full.item' && r.bsnsYear === 2025 && r.fsDiv === 'CFS',
    );
    expect(itemLogs.at(-1)).toMatchObject({ outcome: 'ok', raw: 'unchanged' });
    expect(await rawStatements(db)).toEqual(rawBefore);
  });

  it('message 의 짝 없는 서로게이트도 정리돼 항목이 ok 이다', async () => {
    const h = createFullHarness({ db });
    h.onCall((q, i) =>
      i === 0
        ? new Response(
            JSON.stringify({
              status: '000',
              message: '정상\uD800',
              list: fullRowsFor(7, { year: q.bsnsYear }),
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        : undefined,
    );
    const res = await run(h);
    expect(res.items[0]).toMatchObject({ bsnsYear: 2025, fsDiv: 'CFS', outcome: 'ok' });
    const raw = (await rawStatements(db)).find((r) => r.bsnsYear === 2025 && r.fsDiv === 'CFS')!;
    expect((raw.body as { message: string }).message).toBe('정상�');
  });

  it('저장할 수 없는 응답(행 안의 \\u0000, 22P05)은 그 항목만 unstorable_response 실패이고 나머지 항목·작업은 정상이다', async () => {
    const h = createFullHarness({ db });
    // 첫 항목(2025/CFS)의 첫 행 계정명에 NUL 을 넣는다 (행 정규화는 trim 뿐이라 통과하고 ::jsonb 저장에서 22P05)
    h.onCall((q, i) =>
      i === 0
        ? new Response(
            JSON.stringify({
              status: '000',
              message: '정상',
              list: fullRowsFor(7, { year: q.bsnsYear }).map((r, k) =>
                k === 0 ? { ...r, account_nm: `${r.account_nm}\u0000` } : r,
              ),
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        : undefined,
    );
    const res = await run(h);
    expect(res.outcome).toBe('completed');
    expect(res.stopReason).toBeNull();
    expect(res.items).toHaveLength(10);
    expect(res.items[0]).toMatchObject({
      bsnsYear: 2025,
      fsDiv: 'CFS',
      outcome: 'failed',
      errorClass: 'unstorable_response',
    });
    expect(res.items.slice(1).every((i) => i.outcome === 'ok')).toBe(true);

    // 롤백됨: 이 항목의 스냅숏은 실패 행뿐이고 rows·rcept_no 없음, 원본도 없음
    const s = await stateOf(2025, 'CFS');
    expect(s).toMatchObject({
      status: 'failed',
      consecutiveFailures: 1,
      lastErrorClass: 'unstorable_response',
      rceptNo: null,
      rows: [],
    });
    const raws = await rawStatements(db);
    expect(raws).toHaveLength(9);
    expect(raws.some((r) => r.bsnsYear === 2025 && r.fsDiv === 'CFS')).toBe(false);
    expect((await fullStatements(db)).filter((x) => x.status === 'ok')).toHaveLength(9);
    // 로그에는 SQLSTATE 만 남고 응답 본문은 없다
    const warn = h.captured.records.find(
      (r) => r.msg === 'fin_full.item_failed' && r.errorClass === 'unstorable_response',
    );
    expect(warn).toMatchObject({ sqlState: '22P05' });
  });

  it('저장할 수 없는 응답(행 안의 \\u0000)이 이미 저장된 ok 스냅숏을 지우지 않는다', async () => {
    const h = createFullHarness({ db });
    await run(h);
    const before = await stateOf(2025, 'CFS');
    const rawBefore = await rawStatements(db);
    h.clock.advance(60 * MIN);
    h.onCall((q) =>
      q.bsnsYear === 2025 && q.fsDiv === 'CFS'
        ? new Response(
            JSON.stringify({
              status: '000',
              message: '정상',
              list: fullRowsFor(7, {
                year: q.bsnsYear,
                amounts: { 'ifrs-full_Assets': '777' },
              }).map((r, k) => (k === 0 ? { ...r, account_nm: `${r.account_nm}\u0000` } : r)),
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        : undefined,
    );
    await run(h, { reason: 'manual', requestedAt: h.clock.now() });
    const after = await stateOf(2025, 'CFS');
    expect(after.status).toBe('ok');
    expect(after.rows).toEqual(before.rows);
    expect(after.rceptNo).toBe(before.rceptNo);
    expect(after.fetchedAt).toEqual(before.fetchedAt);
    expect(after.consecutiveFailures).toBe(1);
    expect(after.lastErrorClass).toBe('unstorable_response');
    expect(await rawStatements(db)).toEqual(rawBefore);
  });

  it('응답 행이 5,000 을 넘으면 그 항목은 too_many_rows 실패이고 다음 항목을 계속한다', async () => {
    const h = createFullHarness({ db });
    h.onCall((_q, i) =>
      i === 0
        ? new Response(
            JSON.stringify({
              status: '000',
              message: '정상',
              list: Array.from({ length: 5001 }, () => fullRowsFor(7)[0]!),
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        : undefined,
    );
    const res = await run(h);
    expect(res.items[0]).toMatchObject({ outcome: 'failed', errorClass: 'too_many_rows' });
    expect(res.items.slice(1).every((i) => i.outcome === 'ok')).toBe(true);
    const s = await stateOf(2025, 'CFS');
    expect(s).toMatchObject({ status: 'failed', lastErrorClass: 'too_many_rows', rows: [] });
    expect(await rawStatements(db)).toHaveLength(9); // 거부한 응답은 원본도 저장하지 않는다
  });
});

describe('멱등 재실행 (같은 응답 → 내용 변경 없음)', () => {
  it('manual 재실행: rows·rcept_no·updated_at 은 그대로이고 fetched_at·attempted_at 만 움직인다. 원본 행도 그대로다', async () => {
    const h = createFullHarness({ db });
    await run(h);
    const before = await fullStatements(db);
    const rawBefore = await rawStatements(db);
    const xminBefore = (
      await db.execute(
        sql`SELECT bsns_year, fs_div, xmin::text AS x FROM fin_raw_statement ORDER BY 1, 2`,
      )
    ).rows;

    h.clock.advance(60 * MIN);
    const res = await run(h, { reason: 'manual', requestedAt: h.clock.now() });
    expect(res.items).toHaveLength(10);
    expect(h.queries()).toHaveLength(20);
    const after = await fullStatements(db);
    expect(after).toHaveLength(10);
    for (const [i, a] of after.entries()) {
      const b = before[i]!;
      expect(a.rows).toEqual(b.rows);
      expect(a.rceptNo).toBe(b.rceptNo);
      expect(a.updatedAt).toEqual(b.updatedAt); // 내용이 같으면 updated_at 이 움직이지 않는다
      expect(a.fetchedAt).toEqual(h.clock.now());
      expect(a.attemptedAt).toEqual(h.clock.now());
    }
    expect(await rawStatements(db)).toEqual(rawBefore); // last_seen_at 포함 변경 없음
    expect(
      (
        await db.execute(
          sql`SELECT bsns_year, fs_div, xmin::text AS x FROM fin_raw_statement ORDER BY 1, 2`,
        )
      ).rows,
    ).toEqual(xminBefore);
  });

  it('응답 내용이 바뀌면 updated_at 이 움직이고 rows 가 교체된다', async () => {
    const h = createFullHarness({ db });
    await run(h);
    const before = await stateOf(2025, 'CFS');
    h.clock.advance(60 * MIN);
    h.setRows((q) => fullRowsFor(7, { year: q.bsnsYear, amounts: { 'ifrs-full_Assets': '777' } }));
    await run(h, { reason: 'manual', requestedAt: h.clock.now() });
    const after = await stateOf(2025, 'CFS');
    expect((after.rows as Array<{ amt: string }>)[0]!.amt).toBe('777');
    expect(after.updatedAt).toEqual(h.clock.now());
    expect(after.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime());
    // 같은 rcept_no 의 원본은 본문이 달라졌으므로 갱신된다 (새 버전이 아니다)
    expect(await rawStatements(db)).toHaveLength(10);
    const raw = (await rawStatements(db)).find((r) => r.bsnsYear === 2025 && r.fsDiv === 'CFS')!;
    expect(raw.lastSeenAt).toEqual(h.clock.now());
    expect(raw.firstSeenAt.getTime()).toBeLessThan(raw.lastSeenAt.getTime());
  });

  it('scheduled 주간 갱신은 최근 2개 연도(4개 항목)만 다시 받는다 (7일 경과)', async () => {
    const h = createFullHarness({ db });
    await run(h);
    h.clock.advance(7 * DAY);
    const before = h.queries().length;
    const res = await run(h);
    expect(h.queries().length - before).toBe(4);
    expect(res.items.map(keyOf)).toEqual(['2025/CFS', '2025/OFS', '2024/CFS', '2024/OFS']);
    expect(res.items.every((i) => i.outcome === 'ok')).toBe(true);
  });
});

describe('P3-6 analog: 정정 공시(새 rcept_no)', () => {
  it('새 접수번호 응답이 스냅숏(rows·rcept_no)을 덮어쓰고 원본은 이전 버전과 새 버전이 모두 남는다', async () => {
    const h = createFullHarness({ db });
    await run(h);
    const original = fullRceptNo(7, 2025);
    const corrected = fullRceptNo(7, 2025, 2);
    h.clock.advance(60 * MIN);
    h.setRows((q) =>
      fullRowsFor(7, {
        year: q.bsnsYear,
        rceptNo: q.bsnsYear === 2025 ? fullRceptNo(7, 2025, 2) : undefined,
        amounts: q.bsnsYear === 2025 ? { 'ifrs-full_Assets': '5,555' } : undefined,
      }),
    );
    await run(h, { reason: 'manual', requestedAt: h.clock.now() });

    const s = await stateOf(2025, 'CFS');
    expect(s.rceptNo).toBe(corrected);
    expect((s.rows as Array<{ amt: string }>)[0]!.amt).toBe('5555');
    expect(s.updatedAt).toEqual(h.clock.now());

    const raws = (await rawStatements(db)).filter((r) => r.bsnsYear === 2025 && r.fsDiv === 'CFS');
    expect(raws.map((r) => r.rceptNo).sort()).toEqual([original, corrected].sort());
    const oldRaw = raws.find((r) => r.rceptNo === original)!;
    expect((oldRaw.body as { list: Array<{ rcept_no: string }> }).list[0]!.rcept_no).toBe(original);
    // 정정이 없는 연도는 그대로다
    expect((await stateOf(2024, 'CFS')).rceptNo).toBe(fullRceptNo(7, 2024));
    // 정정은 CFS·OFS 두 응답 모두에 들어왔으므로 새 버전이 2개 늘어난다 (10 + 2)
    expect((await rawStatements(db)).length).toBe(12);
  });
});

describe('P3-4 analog: 013 은 데이터 없음이지 실패가 아니다', () => {
  it('013 항목은 no_data(rows 빈 배열, rcept_no·currency null)이고 계속 진행하며 원본을 만들지 않는다', async () => {
    const h = createFullHarness({ db });
    h.setRows((q) =>
      q.fsDiv === 'CFS' && q.bsnsYear <= 2023 ? null : fullRowsFor(7, { year: q.bsnsYear }),
    );
    const res = await run(h);
    expect(res.outcome).toBe('completed');
    expect(res.items.map((i) => i.outcome)).toEqual([
      'ok', // 2025 CFS
      'ok',
      'ok', // 2024 CFS
      'ok',
      'no_data', // 2023 CFS
      'ok',
      'no_data',
      'ok',
      'no_data',
      'ok',
    ]);
    const s = await stateOf(2023, 'CFS');
    expect(s).toMatchObject({
      status: 'no_data',
      rows: [],
      rowCount: 0,
      rceptNo: null,
      currency: null,
      consecutiveFailures: 0,
      lastErrorClass: null,
    });
    expect(s.fetchedAt).toEqual(h.clock.now()); // 성공(조회됨)으로 기록
    expect((await ledgerRows(db)).every((r) => r.errorClass === null)).toBe(true);
    expect(await rawStatements(db)).toHaveLength(7);
  });

  it('이전에 ok 였던 항목이 013 으로 바뀌면 no_data 로 갱신하고 행을 비운다 (상태가 사실과 맞는다)', async () => {
    const h = createFullHarness({ db });
    await run(h);
    h.clock.advance(60 * MIN);
    h.setRows((q) =>
      q.bsnsYear === 2025 && q.fsDiv === 'CFS' ? null : fullRowsFor(7, { year: q.bsnsYear }),
    );
    await run(h, { reason: 'manual', requestedAt: h.clock.now() });
    expect(await stateOf(2025, 'CFS')).toMatchObject({
      status: 'no_data',
      rows: [],
      rceptNo: null,
    });
  });
});

describe('P3-3 analog: HTML-200·DART 오류는 그 항목만 실패이고 계속한다', () => {
  it('HTML-200 한 항목: failed/invalid_response 로 기록하고 나머지 9개를 계속 저장한다 (작업 전체 실패 아님)', async () => {
    const h = createFullHarness({ db });
    h.onCall((q) => (q.bsnsYear === 2024 && q.fsDiv === 'OFS' ? htmlResponse() : undefined));
    const res = await run(h);
    expect(res.outcome).toBe('completed');
    expect(h.queries()).toHaveLength(10); // 재시도 없이 1회씩
    expect(res.items.filter((i) => i.outcome === 'failed')).toEqual([
      expect.objectContaining({ bsnsYear: 2024, fsDiv: 'OFS', errorClass: 'invalid_response' }),
    ]);
    expect(res.items.filter((i) => i.outcome === 'ok')).toHaveLength(9);
    const s = await stateOf(2024, 'OFS');
    expect(s).toMatchObject({
      status: 'failed',
      rows: [],
      rceptNo: null,
      fetchedAt: null,
      consecutiveFailures: 1,
      lastErrorClass: 'invalid_response',
      lastDartStatus: null,
      attemptedAt: h.clock.now(),
    });
    expect((await fullStatements(db)).filter((x) => x.status === 'ok')).toHaveLength(9);
    expect(await rawStatements(db)).toHaveLength(9);
  });

  it('021 같은 요청 오류도 그 항목만 실패이고 last_dart_status 에 상태 코드가 남는다', async () => {
    const h = createFullHarness({ db });
    h.onCall((q) => (q.bsnsYear === 2023 && q.fsDiv === 'CFS' ? statusJson('021') : undefined));
    const res = await run(h);
    expect(res.outcome).toBe('completed');
    expect(await stateOf(2023, 'CFS')).toMatchObject({
      status: 'failed',
      lastErrorClass: 'dart_021',
      lastDartStatus: '021',
    });
  });

  it('연속 실패는 쿨다운 후 재시도하며 횟수가 늘고, 성공하면 0 으로 돌아가며 오류 분류가 지워진다', async () => {
    const h = createFullHarness({ db });
    h.onCall((q) => (q.bsnsYear === 2024 && q.fsDiv === 'OFS' ? htmlResponse() : undefined));
    await run(h);

    // 쿨다운(15분) 전에는 건드리지 않는다
    h.clock.advance(14 * MIN);
    let before = h.queries().length;
    expect((await run(h)).outcome).toBe('noop');
    expect(h.queries()).toHaveLength(before);

    // 15분 뒤: 그 항목만 재시도 → 또 실패 → 연속 2회
    h.clock.advance(1 * MIN);
    before = h.queries().length;
    const second = await run(h);
    expect(second.items).toEqual([
      expect.objectContaining({ bsnsYear: 2024, fsDiv: 'OFS', kind: 'retry', outcome: 'failed' }),
    ]);
    expect(h.queries().length - before).toBe(1);
    expect((await stateOf(2024, 'OFS')).consecutiveFailures).toBe(2);

    // 2회 → 쿨다운 1시간
    h.clock.advance(59 * MIN);
    expect((await run(h)).outcome).toBe('noop');
    h.clock.advance(1 * MIN);
    h.onCall(() => undefined); // 이제 정상 응답
    const third = await run(h);
    expect(third.items).toEqual([expect.objectContaining({ outcome: 'ok', kind: 'retry' })]);
    expect(await stateOf(2024, 'OFS')).toMatchObject({
      status: 'ok',
      consecutiveFailures: 0,
      lastErrorClass: null,
      lastDartStatus: null,
    });
  });

  it('이미 받은 행은 이후 갱신 실패로 지워지지 않는다 (status ok 유지, 실패 횟수·분류만 기록)', async () => {
    const h = createFullHarness({ db });
    await run(h);
    const before = await stateOf(2025, 'CFS');
    h.clock.advance(7 * DAY);
    h.onCall((q) => (q.bsnsYear === 2025 && q.fsDiv === 'CFS' ? htmlResponse() : undefined));
    await run(h);
    const after = await stateOf(2025, 'CFS');
    expect(after.status).toBe('ok');
    expect(after.rows).toEqual(before.rows);
    expect(after.rceptNo).toBe(before.rceptNo);
    expect(after.consecutiveFailures).toBe(1);
    expect(after.lastErrorClass).toBe('invalid_response');
    expect(after.fetchedAt).toEqual(before.fetchedAt); // 마지막 성공 시각은 그대로
    expect(after.attemptedAt).toEqual(h.clock.now());
    expect(after.updatedAt).toEqual(before.updatedAt);
  });

  // H3 (P3-M4): 000 이지만 list 키가 없는 응답은 '데이터 없음' 이 아니라 형식 오류다.
  // 예전에는 빈 목록으로 읽어 이미 저장된 ok 스냅숏을 no_data 로 덮어썼다
  const noListResponse = () =>
    new Response(JSON.stringify({ status: '000', message: '정상' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });

  it('H3: 000 인데 list 가 없는 항목은 failed/invalid_response 이고 이미 저장된 ok 스냅숏(rows·rcept_no·fetched_at)을 지우지 않는다', async () => {
    const h = createFullHarness({ db });
    await run(h);
    const before = await stateOf(2025, 'CFS');
    const rawBefore = await rawStatements(db);
    expect(before.status).toBe('ok');
    expect((before.rows as unknown[]).length).toBeGreaterThan(0);

    h.clock.advance(7 * DAY);
    h.onCall((q) => (q.bsnsYear === 2025 && q.fsDiv === 'CFS' ? noListResponse() : undefined));
    const res = await run(h);
    expect(res.items.filter((i) => i.outcome === 'failed')).toEqual([
      expect.objectContaining({ bsnsYear: 2025, fsDiv: 'CFS', errorClass: 'invalid_response' }),
    ]);
    expect(res.items.filter((i) => i.outcome === 'no_data')).toEqual([]);

    const after = await stateOf(2025, 'CFS');
    expect(after.status).toBe('ok'); // no_data 로 바뀌지 않는다
    expect(after.rows).toEqual(before.rows);
    expect(after.rceptNo).toBe(before.rceptNo);
    expect(after.currency).toBe(before.currency);
    expect(after.rowCount).toBe(before.rowCount);
    expect(after.fetchedAt).toEqual(before.fetchedAt);
    expect(after.updatedAt).toEqual(before.updatedAt);
    expect(after.consecutiveFailures).toBe(1);
    expect(after.lastErrorClass).toBe('invalid_response');
    // 원본(fin_raw_statement)도 그대로다
    expect((await rawStatements(db)).map((r) => r.rceptNo).sort()).toEqual(
      rawBefore.map((r) => r.rceptNo).sort(),
    );
  });

  it('H3: list 가 없는 응답이 첫 조회에 오면 no_data 가 아니라 failed 이다 (쿨다운 대상)', async () => {
    const h = createFullHarness({ db });
    h.onCall(() => noListResponse());
    const res = await run(h);
    expect(res.items).toHaveLength(10);
    expect(
      res.items.every((i) => i.outcome === 'failed' && i.errorClass === 'invalid_response'),
    ).toBe(true);
    const snaps = await fullStatements(db);
    expect(snaps.every((s) => s.status === 'failed' && s.consecutiveFailures === 1)).toBe(true);
    expect(snaps.some((s) => s.status === 'no_data')).toBe(false);
    expect(await rawStatements(db)).toHaveLength(0);
  });

  it('H3: list 가 빈 배열(list: [])이면 ok 였던 항목도 정상적으로 no_data 가 된다 (실제 빈 응답은 그대로 반영)', async () => {
    const h = createFullHarness({ db });
    await run(h);
    h.clock.advance(60 * MIN);
    h.onCall((q) =>
      q.bsnsYear === 2025 && q.fsDiv === 'CFS'
        ? new Response(JSON.stringify({ status: '000', message: '정상', list: [] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        : undefined,
    );
    const res = await run(h, { reason: 'manual', requestedAt: h.clock.now() });
    expect(res.items.find((i) => i.bsnsYear === 2025 && i.fsDiv === 'CFS')).toMatchObject({
      outcome: 'no_data',
    });
    expect(await stateOf(2025, 'CFS')).toMatchObject({
      status: 'no_data',
      rows: [],
      rceptNo: null,
      consecutiveFailures: 0,
      lastErrorClass: null,
    });
  });

  it('5xx 재시도가 소진되면(클라이언트 내부 재시도는 원장에 각각 남는다) 그 항목만 실패이다', async () => {
    const h = createFullHarness({ db });
    h.onCall((q) =>
      q.bsnsYear === 2025 && q.fsDiv === 'CFS' ? new Response('x', { status: 500 }) : undefined,
    );
    const res = await run(h);
    expect(res.items[0]).toMatchObject({ outcome: 'failed', errorClass: 'http_5xx' });
    expect(res.items.slice(1).every((i) => i.outcome === 'ok')).toBe(true);
    expect((await ledgerRows(db)).length).toBeGreaterThan(10); // 재시도 시도도 원장에 남는다
  });
});

describe('P3-3 analog: 소프트 상한·halt 는 작업 전체를 멈춘다 (실패 기록 없음, 해제 후 재개)', () => {
  it('소프트 상한에 닿으면 stopped/soft_cap, 이후 HTTP 호출·실패 기록이 없고 다음 KST 날 남은 항목만 이어서 받는다', async () => {
    const h = createFullHarness({ db, overrides: { softCap: 3 } });
    const first = await run(h);
    expect(first).toMatchObject({ outcome: 'stopped', stopReason: 'soft_cap' });
    expect(first.items).toHaveLength(3);
    expect(h.queries()).toHaveLength(3);
    expect((await ledgerRows(db)).length).toBe(3); // 가드 거부는 원장 기록·HTTP 호출이 없다
    const snaps = await fullStatements(db);
    expect(snaps.map((s) => s.status)).toEqual(['ok', 'ok', 'ok']); // failed 행 없음
    expect(snaps.every((s) => s.consecutiveFailures === 0)).toBe(true);

    // 같은 날 다시 실행해도 호출이 늘지 않는다
    h.clock.advance(60 * MIN);
    expect(await run(h)).toMatchObject({ outcome: 'stopped', stopReason: 'soft_cap' });
    expect(h.queries()).toHaveLength(3);

    // 다음 KST 날: 끝낸 3개는 다시 받지 않고 새 항목만 받는다 (하루 상한 3 → 날마다 3개씩, 총 10번에서 끝난다)
    h.clock.set('2026-12-15T15:00:00.000Z'); // 12-16 00:00 KST
    const day2 = await run(h);
    expect(day2).toMatchObject({ outcome: 'stopped', stopReason: 'soft_cap' });
    expect(day2.items.map(keyOf)).toEqual(['2024/OFS', '2023/CFS', '2023/OFS']);
    expect(day2.items.every((i) => i.kind === 'initial')).toBe(true);
    h.clock.set('2026-12-16T15:00:00.000Z');
    await run(h);
    h.clock.set('2026-12-17T15:00:00.000Z');
    const last = await run(h);
    expect(last).toMatchObject({ outcome: 'completed', stopReason: null });
    expect(last.items.map(keyOf)).toEqual(['2021/OFS']);
    expect(h.queries()).toHaveLength(10);
    expect(new Set(h.queries().map(keyOf)).size).toBe(10); // 같은 항목을 두 번 요청하지 않는다
    expect((await fullStatements(db)).every((s) => s.status === 'ok')).toBe(true);
  });

  it('020(호출 한도 초과)이면 stopped/rate_limited, 해당 항목 포함 실패를 기록하지 않고 이후 호출이 없다', async () => {
    const h = createFullHarness({ db });
    h.onCall((_q, i) => (i === 2 ? statusJson('020', '한도') : undefined));
    const res = await run(h);
    expect(res).toMatchObject({ outcome: 'stopped', stopReason: 'rate_limited' });
    expect(res.items).toHaveLength(2);
    expect(h.queries()).toHaveLength(3);
    const snaps = await fullStatements(db);
    expect(snaps).toHaveLength(2);
    expect(snaps.every((s) => s.status === 'ok')).toBe(true);
    // halt 가 설정되어 이후 호출은 가드에서 거부된다
    h.onCall(() => undefined);
    expect(await run(h)).toMatchObject({ outcome: 'stopped' });
    expect(h.queries()).toHaveLength(3);
  });

  it('취소(AbortSignal)하면 stopped/aborted 로 멈추고 이후 호출이 없다', async () => {
    const h = createFullHarness({ db });
    const ac = new AbortController();
    h.onCall((_q, i) => {
      if (i === 1) ac.abort();
      return undefined;
    });
    const res = await run(h, {}, { signal: ac.signal });
    expect(res).toMatchObject({ outcome: 'stopped', stopReason: 'aborted' });
    expect(res.items.length).toBeLessThanOrEqual(2);
    expect(h.queries().length).toBeLessThanOrEqual(2);
    expect((await fullStatements(db)).every((s) => s.status === 'ok')).toBe(true);
  });
});

describe('정기 폴링 양보 (YIELD_JOB)', () => {
  it('shouldYield 가 true 면 첫 항목 뒤에 멈춘다 (stopReason yielded). 첫 항목 전에는 묻지 않는다', async () => {
    const h = createFullHarness({ db });
    let asked = 0;
    const res = await run(
      h,
      {},
      {
        shouldYield: async () => {
          asked++;
          return true;
        },
      },
    );
    expect(res).toMatchObject({ outcome: 'stopped', stopReason: 'yielded' });
    expect(res.items).toHaveLength(1);
    expect(asked).toBe(1);
    expect(h.queries()).toHaveLength(1);
  });

  it('작업 실행기: 대기 중인 poll.run 이 있으면 양보하고 작업은 queued 로 남으며, 폴링이 끝난 뒤 이어서 중복 호출 없이 끝낸다 (manual + requestedAt)', async () => {
    const h = createFullHarness({ db });
    const handlers = createHandlers({ db, client: h.client });
    const runJob = () =>
      processNextJob(
        {
          db,
          clock: h.clock,
          logger: h.captured.logger,
          workerId: 'w-full',
          handlers: { 'fin.fetch_full': handlers['fin.fetch_full']! },
        },
        ['fin.fetch_full'],
      );
    const { id } = await enqueueJob(
      db,
      'fin.fetch_full',
      { corpCode: CORP, reason: 'manual', requestedAt: h.clock.now().toISOString() },
      { now: h.clock.now() },
    );
    await enqueueJob(db, 'poll.run', { kind: 'manual' }, { now: h.clock.now() });

    expect(await runJob()).toBe('processed');
    expect(h.queries()).toHaveLength(1); // 첫 항목 뒤 양보
    const [yielded] = await db.select().from(jobs).where(eq(jobs.id, id!));
    expect(yielded).toMatchObject({ status: 'queued', lastError: null });

    await db.execute(sql`UPDATE jobs SET status = 'succeeded' WHERE queue = 'poll.run'`);
    expect(await runJob()).toBe('processed');
    // 같은 수동 요청 안에서 첫 항목을 다시 받지 않는다 (requestedAt 이후 시도한 항목 제외)
    expect(h.queries().map(keyOf)).toEqual([
      '2025/CFS',
      '2025/OFS',
      '2024/CFS',
      '2024/OFS',
      '2023/CFS',
      '2023/OFS',
      '2022/CFS',
      '2022/OFS',
      '2021/CFS',
      '2021/OFS',
    ]);
    const [done] = await db.select().from(jobs).where(eq(jobs.id, id!));
    expect(done).toMatchObject({ status: 'succeeded', lastError: null });
    expect((await ledgerRows(db)).length).toBe(10);
  });
});

describe('예상 밖 오류는 삼키지 않는다', () => {
  it('DART 오류가 아닌 예외(DB 오류 등)는 다시 던지고 항목 실패로 덮지 않는다', async () => {
    const h = createFullHarness({ db });
    const boom = {
      getFullStatement: async () => {
        throw new Error(`boom crtfc_key=${FAKE_DART_KEY}`);
      },
    };
    await expect(
      runFinFetchFull(
        { db, client: boom, clock: h.clock, logger: h.captured.logger },
        { corpCode: CORP, reason: 'scheduled' },
      ),
    ).rejects.toThrow(/boom/);
    expect(await fullStatements(db)).toHaveLength(0);
  });

  it('작업 실행기 경유: 작업은 dead(maxAttempts 1), last_error 와 로그에 키가 없다', async () => {
    const h = createFullHarness({ db });
    const boom = {
      getFullStatement: async () => {
        throw new Error(`boom crtfc_key=${FAKE_DART_KEY}`);
      },
    };
    const handlers = createHandlers({ db, client: boom as never });
    const { id } = await enqueueJob(
      db,
      'fin.fetch_full',
      { corpCode: CORP, reason: 'manual' },
      { now: h.clock.now() },
    );
    const result = await processNextJob(
      {
        db,
        clock: h.clock,
        logger: h.captured.logger,
        workerId: 'w-full',
        handlers: { 'fin.fetch_full': handlers['fin.fetch_full']! },
      },
      ['fin.fetch_full'],
    );
    expect(result).toBe('processed');
    const [job] = await db.select().from(jobs).where(eq(jobs.id, id!));
    expect(job!.status).toBe('dead');
    expect(job!.lastError).toBeTruthy();
    expect(job!.lastError).not.toContain(FAKE_DART_KEY);
    expect(h.captured.text()).not.toContain(FAKE_DART_KEY);
  });
});

describe('P3-23 analog: 키·본문·이름은 로그와 last_error 에 남지 않는다', () => {
  it('성공·013·HTML 실패·정정이 섞인 실행의 로그에 인증키·HTML 본문·계정명·회사명·URL 이 없다', async () => {
    const h = createFullHarness({ db });
    h.setRows((q) => (q.bsnsYear === 2022 ? null : fullRowsFor(7, { year: q.bsnsYear })));
    h.onCall((q) => (q.bsnsYear === 2024 && q.fsDiv === 'CFS' ? htmlResponse() : undefined));
    await run(h);
    h.clock.advance(7 * DAY);
    await run(h);
    const text = h.captured.text();
    expect(text.length).toBeGreaterThan(0);
    expect(text).toContain('fin_full.');
    for (const secret of [
      FAKE_DART_KEY,
      'crtfc_key',
      HTML_SENTINEL,
      '자산총계',
      '당기순이익',
      '기타자산',
      '회사7',
      'opendart.test',
      'ifrs-full_',
    ]) {
      expect(text, secret).not.toContain(secret);
    }
  });

  it('HTML-200 이 계속 오는 실제 경로를 작업 실행기로 돌려도 작업은 성공 종료하고 last_error·로그·DB 에 본문이 없다', async () => {
    const h = createFullHarness({ db });
    h.onCall(() => htmlResponse());
    const handlers = createHandlers({ db, client: h.client });
    const { id } = await enqueueJob(
      db,
      'fin.fetch_full',
      { corpCode: CORP, reason: 'manual' },
      { now: h.clock.now() },
    );
    const result = await processNextJob(
      {
        db,
        clock: h.clock,
        logger: h.captured.logger,
        workerId: 'w-full',
        handlers: { 'fin.fetch_full': handlers['fin.fetch_full']! },
      },
      ['fin.fetch_full'],
    );
    expect(result).toBe('processed');
    const [job] = await db.select().from(jobs).where(eq(jobs.id, id!));
    expect(job).toMatchObject({ status: 'succeeded', lastError: null });
    expect(h.captured.text()).not.toContain(HTML_SENTINEL);
    expect(h.captured.text()).not.toContain(FAKE_DART_KEY);
    const snaps = await fullStatements(db);
    expect(snaps).toHaveLength(10);
    expect(
      snaps.every((s) => s.status === 'failed' && s.lastErrorClass === 'invalid_response'),
    ).toBe(true);
    expect(JSON.stringify(snaps)).not.toContain(HTML_SENTINEL);
    expect(FIN_YEAR).toBe(2025);
  });
});

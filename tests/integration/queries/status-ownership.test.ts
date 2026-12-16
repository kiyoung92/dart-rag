// P4-M1 (P4-19): getStatus().ownership — 출처별 집계(데이터 있는 회사 수·마지막 성공·실패 항목 수)·작업 상태·마지막 실행은 공개,
// 항목별 실패(회사·출처·연도·오류 코드·OpenDART status·라벨)는 관리자 전용이며 방문자 요청은 그 쿼리를 실행하지 않고 null 이다 (ADR-047).
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { claim } from '@/core/jobs/queue';
import { enqueueJob } from '@/core/jobs/queues';
import { runOwnershipRefresh } from '@/core/ownership/refresh';
import { writeOwnershipRun } from '@/core/ownership/run-state';
import * as schema from '@/db/schema';
import { OWNERSHIP_SOURCES } from '@/lib/ownership';
import { getStatus, readOwnershipStatus } from '@/server/queries/status';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { htmlResponse, seedListed } from '../../support/fin-bulk';
import { seedMember } from '../../support/ingestion';
import { installWebDeps, uninstallWebDeps } from '../../support/web';
import { createOwnHarness, code, statusJsonFor } from '../../support/ownership';

const ADMIN = { includeAdminDetails: true };
const { db, pool, close } = createTestDb();
const clock = createFakeClock('2026-12-15T03:00:00.000Z');

beforeEach(async () => {
  clock.set('2026-12-15T03:00:00.000Z');
  await truncateAll(db);
  await seedListed(db, 12);
  await installWebDeps({ db, clock });
});
afterEach(() => uninstallWebDeps());
afterAll(async () => close());

/** 지정한 회사들의 첫 조회를 가짜 응답으로 실제로 실행한다 */
async function load(corps: number[], customize?: (h: ReturnType<typeof createOwnHarness>) => void) {
  const h = createOwnHarness({ db });
  customize?.(h);
  for (const n of corps) {
    await seedMember(db, { n });
    await runOwnershipRefresh(
      { db, client: h.client, clock: h.clock, logger: h.captured.logger },
      { corpCode: code(n), reason: 'scheduled' },
    );
  }
  return h;
}

describe('빈 상태', () => {
  it('아무것도 적재하지 않았으면 job 0/0, run null, 출처 5개 모두 0·null·0, failures 는 방문자 null·관리자 []', async () => {
    const visitor = (await getStatus(undefined, db)).ownership;
    expect(visitor).toEqual({
      job: { queued: 0, running: 0 },
      run: null,
      sources: OWNERSHIP_SOURCES.map((source) => ({
        source,
        label: expect.any(String),
        corpsWithData: 0,
        lastSuccessAt: null,
        failedItems: 0,
      })),
      failures: null,
    });
    expect((await getStatus(ADMIN, db)).ownership.failures).toEqual([]);
  });

  it('출처는 항상 5개이고 OWNERSHIP_SOURCES 순서다', async () => {
    expect((await getStatus(undefined, db)).ownership.sources.map((s) => s.source)).toEqual([
      'majorstock',
      'd001_list',
      'hyslr',
      'hyslr_chg',
      'stock_tot',
    ]);
  });
});

describe('공개 집계 (방문자)', () => {
  it('회사 2곳을 적재하면 출처별 데이터 있는 회사 수 2, 마지막 성공(ISO), 실패 0 이고 마지막 실행은 completed 이다', async () => {
    await load([1, 2]);
    const s = (await getStatus(undefined, db)).ownership;
    for (const src of s.sources) {
      expect(src, src.source).toMatchObject({
        corpsWithData: 2,
        lastSuccessAt: clock.now().toISOString(),
        failedItems: 0,
      });
    }
    expect(s.run).toMatchObject({
      outcome: 'completed',
      stopReason: null,
      deferredSince: null,
      at: clock.now().toISOString(),
    });
    expect(s.job).toEqual({ queued: 0, running: 0 });
  });

  it('013(no_data)만 받은 출처는 데이터 있는 회사에 세지 않는다', async () => {
    await load([1], (h) => h.policy({ major: () => null, d001: () => null, total: () => null }));
    const s = (await getStatus(undefined, db)).ownership;
    const by = Object.fromEntries(s.sources.map((x) => [x.source, x.corpsWithData]));
    expect(by).toEqual({ majorstock: 0, d001_list: 0, hyslr: 1, hyslr_chg: 1, stock_tot: 0 });
    // 조회는 성공이므로 마지막 성공 시각은 있다
    expect(s.sources.find((x) => x.source === 'majorstock')!.lastSuccessAt).not.toBeNull();
  });

  it('실패 항목 수는 연속 실패 중인 상태 행 수다 (공개 집계는 수만, 코드는 없다)', async () => {
    await load([1], (h) =>
      h.onCall((q) =>
        q.endpoint === 'hyslr_chg' && q.bsnsYear! <= 2024 ? htmlResponse() : undefined,
      ),
    );
    const s = (await getStatus(undefined, db)).ownership;
    expect(s.sources.find((x) => x.source === 'hyslr_chg')).toMatchObject({
      corpsWithData: 1, // 2025 한 해는 ok
      failedItems: 4, // 2024…2021
    });
    expect(s.sources.find((x) => x.source === 'hyslr')!.failedItems).toBe(0);
  });

  it('작업 상태: 대기·실행 중 ownership.refresh 수를 센다', async () => {
    await seedMember(db, { n: 1 });
    await seedMember(db, { n: 2 });
    await enqueueJob(
      db,
      'ownership.refresh',
      { corpCode: code(1), reason: 'scheduled' },
      { now: clock.now() },
    );
    await enqueueJob(
      db,
      'ownership.refresh',
      { corpCode: code(2), reason: 'manual' },
      { now: clock.now() },
    );
    expect((await getStatus(undefined, db)).ownership.job).toEqual({ queued: 2, running: 0 });
    await claim(db, {
      queues: ['ownership.refresh'],
      workerId: 'w',
      now: clock.now(),
      leaseMs: 60_000,
      limit: 1,
    });
    expect((await getStatus(undefined, db)).ownership.job).toEqual({ queued: 1, running: 1 });
  });

  it('마지막 실행(보류 사유·보류 시작)은 공개 필드로 노출된다', async () => {
    const at = clock.now();
    await writeOwnershipRun(
      db,
      { corpCode: code(1), outcome: 'deferred', stopReason: 'soft_cap' },
      at,
    );
    const run = (await getStatus(undefined, db)).ownership.run!;
    expect(run).toEqual({
      outcome: 'deferred',
      stopReason: 'soft_cap',
      at: at.toISOString(),
      deferredSince: at.toISOString(),
    });
    expect(Object.keys(run).sort()).toEqual(['at', 'deferredSince', 'outcome', 'stopReason']);
  });

  it('보류된 수동 요청 기록(pendingManual)이 있어도 공개 필드는 그대로이고 회사 코드·요청 시각이 직렬화되지 않는다', async () => {
    const at = clock.now();
    await writeOwnershipRun(
      db,
      {
        corpCode: code(1),
        outcome: 'deferred',
        stopReason: 'soft_cap',
        pendingManual: { set: '2026-12-15T02:00:00.000Z' },
      },
      at,
    );
    const status = await getStatus(undefined, db);
    const run = status.ownership.run!;
    expect(Object.keys(run).sort()).toEqual(['at', 'deferredSince', 'outcome', 'stopReason']);
    expect(JSON.stringify(status)).not.toContain('pendingManual');
    expect(JSON.stringify(status)).not.toContain('2026-12-15T02:00:00.000Z');
    expect(JSON.stringify(status)).not.toContain(code(1));
  });

  it('pendingManual 이 없는 이전 형식의 ownership_run 값도 그대로 읽는다', async () => {
    await db.execute(sql`
      INSERT INTO system_state (key, value, updated_at) VALUES ('ownership_run',
        ${JSON.stringify({
          at: '2026-12-14T03:00:00.000Z',
          corpCode: code(1),
          outcome: 'deferred',
          stopReason: 'rate_limited',
          deferredSince: '2026-12-14T02:00:00.000Z',
        })}::jsonb, now())`);
    expect((await getStatus(undefined, db)).ownership.run).toEqual({
      outcome: 'deferred',
      stopReason: 'rate_limited',
      at: '2026-12-14T03:00:00.000Z',
      deferredSince: '2026-12-14T02:00:00.000Z',
    });
  });

  it('깨진 ownership_run 값은 예외 없이 run null 로 읽는다', async () => {
    await db.execute(
      sql`INSERT INTO system_state (key, value, updated_at) VALUES ('ownership_run', '{"outcome":"weird"}'::jsonb, now())`,
    );
    expect((await getStatus(undefined, db)).ownership.run).toBeNull();
  });

  it('방문자 DTO 에는 오류 코드·DART status·회사 코드·회사명이 직렬화되지 않는다 (ADR-047)', async () => {
    await load([1], (h) =>
      h.onCall((q) => {
        if (q.endpoint === 'majorstock') return htmlResponse();
        if (q.endpoint === 'stock_tot' && q.bsnsYear === 2024) return statusJsonFor('021');
        return undefined;
      }),
    );
    const s = await getStatus(undefined, db);
    expect(s.ownership.failures).toBeNull();
    const text = JSON.stringify(s.ownership);
    for (const leak of [
      'invalid_response',
      'dart_021',
      '"021"',
      'errorClass',
      'dartStatus',
      'errorLabel',
      code(1),
      '회사1',
      'corpName',
    ]) {
      expect(text, leak).not.toContain(leak);
    }
    expect(s.adminDetails).toBe(false);
  });

  it('DTO 키 집합이 고정되어 있다 (예상 밖 필드가 공개 응답에 새지 않는다)', async () => {
    await load([1]);
    const o = (await getStatus(undefined, db)).ownership;
    expect(Object.keys(o).sort()).toEqual(['failures', 'job', 'run', 'sources']);
    expect(Object.keys(o.job).sort()).toEqual(['queued', 'running']);
    expect(Object.keys(o.sources[0]!).sort()).toEqual([
      'corpsWithData',
      'failedItems',
      'label',
      'lastSuccessAt',
      'source',
    ]);
  });

  it('방문자 읽기는 실패 목록 쿼리를 실행하지 않는다 (own_* 상태를 failed 열과 함께 읽는 SQL 이 없다)', async () => {
    await load([1], (h) =>
      h.onCall((q) => (q.endpoint === 'majorstock' ? htmlResponse() : undefined)),
    );
    const sqls: string[] = [];
    const logged = drizzle({
      client: pool,
      schema,
      logger: { logQuery: (query) => void sqls.push(query) },
    });
    const visitor = await readOwnershipStatus(logged, false);
    expect(visitor.failures).toBeNull();
    const failureSql = (list: string[]) =>
      list.filter((q) => /last_error_class|last_dart_status/.test(q));
    expect(failureSql(sqls)).toEqual([]);

    sqls.length = 0;
    const admin = await readOwnershipStatus(logged, true);
    expect(admin.failures!.length).toBeGreaterThan(0);
    expect(failureSql(sqls).length).toBeGreaterThan(0);
  });
});

describe('관리자 전용 실패 목록', () => {
  it('항목별 실패(회사·출처·연도·보고서·오류 코드·DART status·라벨·연속 실패·시도 시각)를 최근 시도 순으로 받는다', async () => {
    const h = await load([1], (x) =>
      x.onCall((q) => {
        if (q.endpoint === 'majorstock') return htmlResponse();
        if (q.endpoint === 'stock_tot' && q.bsnsYear === 2024) return statusJsonFor('021');
        return undefined;
      }),
    );
    // 두 번째 회사의 실패는 더 나중 시도다
    h.clock.advance(60_000);
    clock.advance(60_000);
    await seedMember(db, { n: 2 });
    h.onCall((q) => (q.endpoint === 'hyslr' && q.bsnsYear === 2025 ? htmlResponse() : undefined));
    await runOwnershipRefresh(
      { db, client: h.client, clock: h.clock, logger: h.captured.logger },
      { corpCode: code(2), reason: 'scheduled' },
    );
    const failures = (await getStatus(ADMIN, db)).ownership.failures!;
    // 최근 시도 순, 같은 시각이면 회사 코드·출처 순
    expect(failures.map((f) => [f.corpCode, f.source, f.bsnsYear])).toEqual([
      [code(2), 'hyslr', 2025],
      [code(1), 'majorstock', null],
      [code(1), 'stock_tot', 2024],
    ]);
    // 최근 시도(회사 2)가 먼저
    expect(failures[0]).toEqual({
      corpCode: code(2),
      corpName: '회사2',
      source: 'hyslr',
      bsnsYear: 2025,
      reprtCode: '11011',
      errorClass: 'invalid_response',
      dartStatus: null,
      errorLabel: '응답 형식 오류',
      consecutiveFailures: 1,
      attemptedAt: h.clock.now().toISOString(),
    });
    const major = failures.find((f) => f.source === 'majorstock')!;
    expect(major).toMatchObject({
      bsnsYear: null,
      reprtCode: null,
      errorClass: 'invalid_response',
    });
    const dart = failures.find((f) => f.source === 'stock_tot')!;
    expect(dart).toMatchObject({
      errorClass: 'dart_021',
      dartStatus: '021',
      errorLabel: 'OpenDART 오류 (상태 코드 021)',
    });
    expect(Object.keys(failures[0]!).sort()).toEqual([
      'attemptedAt',
      'bsnsYear',
      'consecutiveFailures',
      'corpCode',
      'corpName',
      'dartStatus',
      'errorClass',
      'errorLabel',
      'reprtCode',
      'source',
    ]);
  });

  it('지분 전용 오류 코드(dart_db_error·too_many_rows·all_rows_rejected·unstorable_response)는 지분 라벨로, 모르는 코드는 원문 폴백이다', async () => {
    const { ownershipErrorLabel } = await import('@/server/contracts');
    expect(ownershipErrorLabel('dart_db_error')).toMatch(/[가-힣]/);
    expect(ownershipErrorLabel('too_many_rows')).toMatch(/[가-힣]/);
    expect(ownershipErrorLabel('all_rows_rejected')).toMatch(/[가-힣]/);
    expect(ownershipErrorLabel('unstorable_response')).toMatch(/[가-힣]/);
    expect(ownershipErrorLabel('invalid_response')).toBe('응답 형식 오류'); // pollErrorLabel 위임
    expect(ownershipErrorLabel('zzz_unknown')).toContain('zzz_unknown');
    expect(ownershipErrorLabel(null)).toBeNull();
    expect(ownershipErrorLabel('')).toBeNull();
  });

  it('실패 목록은 최대 50건이고 가장 최근 시도부터다', async () => {
    await seedMember(db, { n: 1 });
    // 서로 다른 (출처, 연도) 키 60개: 연도 2000…2059, 연도가 작을수록 최근 시도
    await db.execute(
      sql.raw(
        `INSERT INTO own_period_report (corp_code, source, bsns_year, reprt_code, status, attempted_at, consecutive_failures, last_error_class, updated_at)
         SELECT '${code(1)}', 'hyslr_chg', 2000 + g, '11011', 'failed', now() - (g || ' minutes')::interval, 1, 'http_5xx', now()
         FROM generate_series(0, 59) g`,
      ),
    );
    const failures = (await getStatus(ADMIN, db)).ownership.failures!;
    expect(failures).toHaveLength(50);
    expect(failures[0]!.bsnsYear).toBe(2000);
    expect(failures[49]!.bsnsYear).toBe(2049);
    // 공개 집계는 50건 제한과 무관하게 전체 수를 센다
    const s = (await getStatus(undefined, db)).ownership;
    expect(s.sources.find((x) => x.source === 'hyslr_chg')!.failedItems).toBe(60);
  });

  it('관리자 읽기에서도 연속 실패가 없는 항목은 목록에 없다', async () => {
    await load([1]);
    expect((await getStatus(ADMIN, db)).ownership.failures).toEqual([]);
  });
});

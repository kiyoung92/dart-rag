// P3-M1 (P3-18): getStatus().finBulk — 기간별 회사 수·마지막 완료(ISO)·상태·중단 사유는 공개 집계, 배치 실패 목록은 관리자 전용(방문자는 null,
// 쿼리 단계에서 failures 열을 선택하지 않는다, ADR-047). DTO 키 집합 고정, 깨진 jsonb 허용, 활성 작업 상태.
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { enqueueJob } from '@/core/jobs/queues';
import { claim } from '@/core/jobs/queue';
import * as schema from '@/db/schema';
import { finLoadPeriod } from '@/db/schema/financials';
import { jobs } from '@/db/schema/ops';
import { getStatus, readFinBulkStatus } from '@/server/queries/status';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { installWebDeps, uninstallWebDeps } from '../../support/web';

const ADMIN = { includeAdminDetails: true };
const { db, pool, close } = createTestDb();
const clock = createFakeClock('2026-12-15T03:00:00.000Z');
const AT = new Date('2026-12-14T03:30:00.000Z');

beforeEach(async () => {
  clock.set('2026-12-15T03:00:00.000Z');
  await truncateAll(db);
  await installWebDeps({ db, clock });
});
afterEach(() => uninstallWebDeps());
afterAll(async () => close());

const failure = (over: Record<string, unknown> = {}) => ({
  first: '00100000',
  last: '00199999',
  size: 100,
  errorClass: 'invalid_response',
  dartStatus: null,
  at: '2026-12-14T03:10:00.000Z',
  ...over,
});

async function seedPeriod(
  year: number,
  over: Partial<typeof finLoadPeriod.$inferInsert> = {},
): Promise<void> {
  await db.insert(finLoadPeriod).values({
    bsnsYear: year,
    reprtCode: '11011',
    status: 'completed',
    passStartedAt: AT,
    lastAttemptAt: AT,
    lastCompletedAt: AT,
    corpCount: 3900,
    updatedAt: AT,
    ...over,
  });
}

describe('빈 상태', () => {
  it('적재 기록이 없으면 periods 빈 배열, job null (방문자·관리자 모두)', async () => {
    for (const opts of [undefined, ADMIN]) {
      const s = await getStatus(opts, db);
      expect(s.finBulk).toEqual({ job: null, periods: [] });
    }
  });
});

describe('공개 집계 (방문자)', () => {
  beforeEach(async () => {
    await seedPeriod(2024, { corpCount: 3800, batchesFailed: 0 });
    await seedPeriod(2025, {
      corpCount: 3900,
      status: 'paused',
      stopReason: 'soft_cap',
      batchesFailed: 2,
      failures: [
        failure(),
        failure({ first: '00200000', last: '00299999', errorClass: 'dart_021', dartStatus: '021' }),
      ],
    });
  });

  it('사업연도 내림차순이고 회사 수·마지막 완료(ISO)·상태·중단 사유·실패 배치 수를 돌려준다', async () => {
    const { finBulk } = await getStatus(undefined, db);
    expect(finBulk.periods.map((p) => p.bsnsYear)).toEqual([2025, 2024]);
    expect(finBulk.periods[0]).toEqual({
      bsnsYear: 2025,
      reprtCode: '11011',
      status: 'paused',
      stopReason: 'soft_cap',
      corpCount: 3900,
      lastCompletedAt: AT.toISOString(),
      lastAttemptAt: AT.toISOString(),
      batchesFailed: 2,
      failures: null,
    });
    expect(finBulk.periods[1]).toMatchObject({
      status: 'completed',
      stopReason: null,
      corpCount: 3800,
      batchesFailed: 0,
    });
  });

  it('방문자의 failures 는 항상 null 이고 직렬화한 DTO 에 corp_code 범위·오류 분류 문자열이 없다 (ADR-047)', async () => {
    const s = await getStatus(undefined, db);
    for (const p of s.finBulk.periods) expect(p.failures).toBeNull();
    const text = JSON.stringify(s.finBulk);
    for (const leak of [
      '00100000',
      '00199999',
      '00200000',
      'dart_021',
      'invalid_response',
      '"first"',
    ]) {
      expect(text, leak).not.toContain(leak);
    }
    expect(s.adminDetails).toBe(false);
  });

  it('방문자 읽기는 failures 열을 선택하지 않는다 (실행된 SQL 에 failures 열이 없고, 관리자 읽기에는 있다)', async () => {
    const sqls: string[] = [];
    const logged = drizzle({
      client: pool,
      schema,
      logger: { logQuery: (query) => void sqls.push(query) },
    });
    const visitor = await readFinBulkStatus(logged, false);
    expect(visitor.periods.length).toBeGreaterThan(0);
    const visitorSql = sqls.filter((q) => q.includes('"fin_load_period"'));
    expect(visitorSql).toHaveLength(1);
    expect(visitorSql[0]).not.toMatch(/"failures"/);

    sqls.length = 0;
    const admin = await readFinBulkStatus(logged, true);
    expect(admin.periods[0]!.failures).not.toBeNull();
    const adminSql = sqls.filter((q) => q.includes('"fin_load_period"'));
    expect(adminSql).toHaveLength(1);
    expect(adminSql[0]).toMatch(/"failures"/);
  });

  it('DTO 키 집합이 고정되어 있다 (예상 밖 필드가 공개 응답에 새지 않는다)', async () => {
    const s = await getStatus(undefined, db);
    expect(Object.keys(s.finBulk).sort()).toEqual(['job', 'periods']);
    expect(Object.keys(s.finBulk.periods[0]!).sort()).toEqual([
      'batchesFailed',
      'bsnsYear',
      'corpCount',
      'failures',
      'lastAttemptAt',
      'lastCompletedAt',
      'reprtCode',
      'status',
      'stopReason',
    ]);
  });
});

describe('관리자 전용 실패 목록', () => {
  it('관리자는 최근 순(저장 순서의 역순)으로 실패 배치를 받고 오류 라벨이 붙는다', async () => {
    await seedPeriod(2025, {
      status: 'completed',
      batchesFailed: 3,
      failures: [
        failure({ first: '00000001', last: '00000100', at: '2026-12-14T01:00:00.000Z' }),
        failure({
          first: '00000101',
          last: '00000200',
          errorClass: 'dart_021',
          dartStatus: '021',
          at: '2026-12-14T02:00:00.000Z',
        }),
        failure({
          first: '00000201',
          last: '00000250',
          size: 50,
          errorClass: 'http_5xx',
          at: '2026-12-14T03:00:00.000Z',
        }),
      ],
    });
    const { finBulk, adminDetails } = await getStatus(ADMIN, db);
    expect(adminDetails).toBe(true);
    const list = finBulk.periods[0]!.failures!;
    expect(list.map((f) => f.firstCorpCode)).toEqual(['00000201', '00000101', '00000001']);
    expect(list[0]).toEqual({
      firstCorpCode: '00000201',
      lastCorpCode: '00000250',
      size: 50,
      errorClass: 'http_5xx',
      dartStatus: null,
      errorLabel: 'OpenDART 서버 오류(5xx)',
      failedAt: '2026-12-14T03:00:00.000Z',
    });
    expect(list[1]).toMatchObject({
      errorClass: 'dart_021',
      dartStatus: '021',
      errorLabel: 'OpenDART 오류 (상태 코드 021)',
    });
    expect(list[2]!.errorLabel).toBe('응답 형식 오류');
    expect(Object.keys(list[0]!).sort()).toEqual([
      'dartStatus',
      'errorClass',
      'errorLabel',
      'failedAt',
      'firstCorpCode',
      'lastCorpCode',
      'size',
    ]);
  });

  it('실패가 없는 기간의 failures 는 관리자에게 빈 배열이다 (null 이 아니다)', async () => {
    await seedPeriod(2025);
    expect((await getStatus(ADMIN, db)).finBulk.periods[0]!.failures).toEqual([]);
  });

  it('깨진 jsonb(배열 아님·형식 틀린 항목)는 예외 없이 버리고 올바른 항목만 남긴다', async () => {
    await seedPeriod(2025, { failures: [] });
    await seedPeriod(2024, { failures: [] });
    await db.execute(
      sql`UPDATE fin_load_period SET failures = ${JSON.stringify([
        failure(),
        { first: 'x', last: 'y' },
        'string',
        null,
        failure({ size: 0 }),
        failure({ at: 'not-a-date' }),
        failure({ errorClass: 'BAD CLASS!' }),
        failure({ first: '00000009', last: '00000010', dartStatus: 'abc' }),
      ])}::jsonb WHERE bsns_year = 2025`,
    );
    // 배열 제약(jsonb_typeof = array)이 있으므로 객체는 저장 자체가 거부된다
    await expect(
      db.execute(
        sql`UPDATE fin_load_period SET failures = '{"a":1}'::jsonb WHERE bsns_year = 2024`,
      ),
    ).rejects.toThrow();
    const s = await getStatus(ADMIN, db);
    const p2025 = s.finBulk.periods.find((p) => p.bsnsYear === 2025)!;
    expect(p2025.failures!.map((f) => f.firstCorpCode).sort()).toEqual(['00000009', '00100000']);
    expect(p2025.failures!.find((f) => f.firstCorpCode === '00000009')!.dartStatus).toBeNull();
  });

  it('모르는 중단 사유 코드는 internal_error 로, 모르는 상태 값은 허용하지 않는다(CHECK)', async () => {
    await seedPeriod(2025, { status: 'paused', stopReason: 'some_future_code' as never });
    expect((await getStatus(undefined, db)).finBulk.periods[0]!.stopReason).toBe('internal_error');
    await expect(
      db.execute(sql`UPDATE fin_load_period SET status = 'weird' WHERE bsns_year = 2025`),
    ).rejects.toThrow();
  });
});

describe('활성 작업 상태', () => {
  it('queued → running → 없음(끝남) 으로 job 이 바뀐다', async () => {
    await seedPeriod(2025);
    expect((await getStatus(undefined, db)).finBulk.job).toBeNull();
    const { id } = await enqueueJob(
      db,
      'fin.bulk_load',
      { reason: 'manual' },
      { now: clock.now() },
    );
    expect((await getStatus(undefined, db)).finBulk.job).toBe('queued');
    const [job] = await claim(db, {
      queues: ['fin.bulk_load'],
      workerId: 'w',
      now: clock.now(),
      leaseMs: 60_000,
      limit: 1,
    });
    expect(job!.id).toBe(id);
    expect((await getStatus(undefined, db)).finBulk.job).toBe('running');
    await db
      .update(jobs)
      .set({ status: 'succeeded', lockedBy: null, lockedUntil: null })
      .where(eq(jobs.id, id!));
    expect((await getStatus(undefined, db)).finBulk.job).toBeNull();
  });

  it('다른 큐의 활성 작업은 영향이 없다', async () => {
    await enqueueJob(db, 'master.sync', { reason: 'manual' }, { now: clock.now() });
    expect((await getStatus(undefined, db)).finBulk.job).toBeNull();
  });

  it('작업 상태는 방문자에게도 공개된다 (집계 수준의 정보)', async () => {
    await enqueueJob(db, 'fin.bulk_load', { reason: 'manual' }, { now: clock.now() });
    expect((await getStatus(undefined, db)).finBulk.job).toBe('queued');
  });
});

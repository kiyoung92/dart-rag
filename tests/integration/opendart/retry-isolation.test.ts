// AC17: 네트워크 오류 / HTTP 5xx / 코드 900 이면 해당 회사는 ≤ 3회 재시도(증가하는 지연), 같은 폴링의 다른 회사는 정상 완료,
// 회사별 상태에 오류가 남는다.
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { runPoll } from '@/core/ingestion/poll';
import { companyPollState, filing, pollCompanyRun } from '@/db/schema/filings';
import { getStatus } from '@/server/queries/status';
import { listJson, statusJson } from '../../support/dart-client';
import { createTestDb, truncateAll } from '../../support/db';
import { installWebDeps, uninstallWebDeps } from '../../support/web';
import {
  code,
  createIngestHarness,
  listItem,
  seedCorps,
  seedMember,
} from '../../support/ingestion';

// M6: 상태·배너 읽기는 기본이 방문자 형태라 관리자 상세(진단 정보·설정 배너)가 필요한 단언은 관리자 옵션으로 호출한다
const ADMIN = { includeAdminDetails: true };

const { db, close } = createTestDb();
const POLL = { lookbackDays: 7, pageCount: 100 };

beforeEach(async () => {
  await truncateAll(db);
  await seedCorps(db, 3);
  await seedMember(db, { n: 1, largeHoldingAlert: true });
  await seedMember(db, { n: 2 });
  await seedMember(db, { n: 3 });
});
afterAll(async () => close());

const deps = (h: ReturnType<typeof createIngestHarness>) => ({
  db,
  client: h.client,
  clock: h.clock,
  logger: h.captured.logger,
});

const failures: Array<[string, () => Response | Error, string]> = [
  ['HTTP 500', () => new Response('x', { status: 500 }), 'http_5xx'],
  ['HTTP 503', () => new Response('x', { status: 503 }), 'http_5xx'],
  ['코드 900', () => statusJson('900', '정의되지 않은 오류'), 'dart_900'],
];

describe('AC17: 회사 단위 재시도와 격리', () => {
  it.each(failures)(
    '%s: 첫 회사는 시도 4회(재시도 3회, 지연 증가), 나머지 회사는 정상 완료',
    async (_n, make, errorClass) => {
      const h = createIngestHarness({ db });
      h.onList((q) =>
        q.corpCode === code(1)
          ? (make() as Response)
          : listJson([
              listItem(Number(q.corpCode), { rcept_no: `20260302000${q.corpCode!.slice(-3)}` }),
            ]),
      );
      const res = await runPoll(deps(h), POLL, { kind: 'manual' });
      expect(res).toMatchObject({ status: 'partial', succeeded: 2, failed: 1, stopReason: null });

      const firstCalls = h.listCalls().filter((c) => c.corpCode === code(1));
      expect(firstCalls).toHaveLength(4);
      expect(h.sleep.calls).toHaveLength(3);
      for (let i = 1; i < h.sleep.calls.length; i++) {
        expect(h.sleep.calls[i]).toBeGreaterThan(h.sleep.calls[i - 1]!);
      }

      const runs = await db.select().from(pollCompanyRun).orderBy(pollCompanyRun.corpCode);
      expect(runs.map((r) => [r.corpCode, r.status, r.attempts, r.errorClass])).toEqual([
        [code(1), 'failed', 4, errorClass],
        [code(2), 'success', 1, null],
        [code(3), 'success', 1, null],
      ]);
      expect(await db.select().from(filing)).toHaveLength(2);
    },
  );

  it('네트워크 오류(fetch 예외)도 재시도 후 그 회사만 실패한다', async () => {
    const h = createIngestHarness({ db });
    h.onList((q) => {
      if (q.corpCode === code(1)) throw new TypeError('fetch failed');
      return listJson([]);
    });
    const res = await runPoll(deps(h), POLL, { kind: 'manual' });
    expect(res).toMatchObject({ status: 'partial', succeeded: 2, failed: 1 });
    const [r1] = await db
      .select()
      .from(pollCompanyRun)
      .where(eq(pollCompanyRun.corpCode, code(1)));
    expect(r1).toMatchObject({ status: 'failed', attempts: 4, errorClass: 'network' });
    expect(h.sleep.calls).toHaveLength(3);
  });

  it('회사별 상태가 오류를 보이고(연속 실패 증가), 성공하면 초기화되며 상태 화면에도 반영된다', async () => {
    const h = createIngestHarness({ db });
    await installWebDeps({ db, clock: h.clock });
    try {
      h.onList((q) => (q.corpCode === code(2) ? new Response('x', { status: 502 }) : listJson([])));
      await runPoll(deps(h), POLL, { kind: 'manual' });
      h.clock.advance(600_000);
      await runPoll(deps(h), POLL, { kind: 'manual' });
      let [s2] = await db
        .select()
        .from(companyPollState)
        .where(eq(companyPollState.corpCode, code(2)));
      expect(s2).toMatchObject({
        consecutiveFailures: 2,
        lastErrorClass: 'http_5xx',
        lastSuccessAt: null,
      });
      const status = await getStatus(ADMIN, db);
      const c2 = status.companies.find((c) => c.corpCode === code(2))!;
      expect(c2).toMatchObject({ consecutiveFailures: 2, lastErrorClass: 'http_5xx' });
      expect(status.companies.find((c) => c.corpCode === code(1))).toMatchObject({
        consecutiveFailures: 0,
        lastErrorClass: null,
      });
      h.onList(() => listJson([]));
      h.clock.advance(600_000);
      await runPoll(deps(h), POLL, { kind: 'manual' });
      [s2] = await db
        .select()
        .from(companyPollState)
        .where(eq(companyPollState.corpCode, code(2)));
      expect(s2).toMatchObject({ consecutiveFailures: 0, lastErrorClass: null });
    } finally {
      uninstallWebDeps();
    }
  });

  it('재시도 중 회복하면(2회 실패 후 성공) 그 회사도 성공한다', async () => {
    const h = createIngestHarness({ db });
    let n = 0;
    h.onList((q) => {
      if (q.corpCode === code(1) && n++ < 2) return new Response('x', { status: 500 });
      return listJson([]);
    });
    const res = await runPoll(deps(h), POLL, { kind: 'manual' });
    expect(res).toMatchObject({ status: 'success', failed: 0 });
    const [r1] = await db
      .select()
      .from(pollCompanyRun)
      .where(eq(pollCompanyRun.corpCode, code(1)));
    expect(r1).toMatchObject({ status: 'success', attempts: 3 });
  });

  it('요청 오류(4xx)는 재시도하지 않고 그 회사만 실패한다', async () => {
    const h = createIngestHarness({ db });
    h.onList((q) => (q.corpCode === code(1) ? new Response('bad', { status: 400 }) : listJson([])));
    const res = await runPoll(deps(h), POLL, { kind: 'manual' });
    expect(res).toMatchObject({ status: 'partial', failed: 1, succeeded: 2 });
    expect(h.listCalls().filter((c) => c.corpCode === code(1))).toHaveLength(1);
    expect(h.sleep.calls).toEqual([]);
  });

  it('모든 회사가 실패하면 폴링 상태는 failed', async () => {
    const h = createIngestHarness({ db });
    h.onList(() => new Response('x', { status: 500 }));
    const res = await runPoll(deps(h), POLL, { kind: 'manual' });
    expect(res).toMatchObject({ status: 'failed', succeeded: 0, failed: 3 });
  });
});

// AC13 (013 = 성공/빈 결과), AC14 (020), AC15 (800 점검), AC16 (010/011/012/901) — 폴링 수준의 동작.
// 클라이언트 단위의 halt 기록은 tests/integration/opendart/halts.test.ts 가 다룬다.
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runPoll } from '@/core/ingestion/poll';
import { getDartHalt } from '@/core/opendart/guard';
import { tick } from '@/worker/scheduler';
import { alert } from '@/db/schema/alerts';
import { companyPollState, filing, pollCompanyRun, pollRun } from '@/db/schema/filings';
import { getFeed } from '@/server/queries/feed';
import { getBanners, getStatus } from '@/server/queries/status';
import { parseFeedQuery } from '@/lib/feed-query';
import { FAKE_DART_KEY, statusJson } from '../../support/dart-client';
import { createTestDb, truncateAll } from '../../support/db';
import { installWebDeps, uninstallWebDeps } from '../../support/web';
import {
  SCHEDULE,
  code,
  createDrain,
  createIngestHarness,
  listItem,
  markMasterAndMarketFresh,
  paged,
  queuedJobs,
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
afterEach(() => uninstallWebDeps());
afterAll(async () => close());

const deps = (h: ReturnType<typeof createIngestHarness>) => ({
  db,
  client: h.client,
  clock: h.clock,
  logger: h.captured.logger,
});
const MERGER = '주요사항보고서(회사합병결정)';

describe('AC13: 013 은 성공이다', () => {
  it('013 응답: 회사 상태 OK, last_success_at 갱신, 실패 카운터 0, 피드에 마지막 확인 시각이 노출된다', async () => {
    const h = createIngestHarness({ db }); // 기본 응답 013
    await installWebDeps({ db, clock: h.clock });
    const res = await runPoll(deps(h), POLL, { kind: 'manual' });
    expect(res).toMatchObject({ status: 'success', succeeded: 3, failed: 0 });
    const states = await db.select().from(companyPollState).orderBy(companyPollState.corpCode);
    expect(states).toHaveLength(3);
    for (const s of states) {
      expect(s).toMatchObject({
        lastSuccessAt: h.clock.now(),
        lastAttemptAt: h.clock.now(),
        lastErrorClass: null,
        lastDartStatus: '013',
        consecutiveFailures: 0,
      });
    }
    const runs = await db.select().from(pollCompanyRun);
    expect(runs.every((r) => r.status === 'success' && r.itemsSeen === 0)).toBe(true);

    const feed = await getFeed(parseFeedQuery(new URLSearchParams('')));
    expect(feed.total).toBe(0);
    expect(feed.coverageDays).toBe(90);
    for (const c of feed.companies) {
      expect(c.filingCount).toBe(0);
      expect(c.lastSuccessAt).toBe(h.clock.now().toISOString());
    }
    const status = await getStatus(ADMIN, db);
    expect(
      status.companies.every((c) => c.lastDartStatus === '013' && c.consecutiveFailures === 0),
    ).toBe(true);
  });

  it('이전 실패 후 013 성공이면 연속 실패 수와 오류 분류가 초기화된다', async () => {
    const h = createIngestHarness({ db });
    h.onList((q) =>
      q.corpCode === code(1) ? new Response('x', { status: 500 }) : statusJson('013'),
    );
    await runPoll(deps(h), POLL, { kind: 'manual' });
    let [s1] = await db.select().from(companyPollState).where(eqCorp(1));
    expect(s1).toMatchObject({ consecutiveFailures: 1, lastErrorClass: 'http_5xx' });
    h.onList(() => statusJson('013'));
    h.clock.advance(600_000);
    await runPoll(deps(h), POLL, { kind: 'manual' });
    [s1] = await db.select().from(companyPollState).where(eqCorp(1));
    expect(s1).toMatchObject({
      consecutiveFailures: 0,
      lastErrorClass: null,
      lastSuccessAt: h.clock.now(),
    });
  });
});

const eqCorp = (n: number) => eq(companyPollState.corpCode, code(n));

describe('AC14: 020 요청 한도 초과', () => {
  it('020 이후 어떤 엔드포인트로도 호출 0회, 폴링은 halted, tick 은 작업을 등록하지 않고, 재개 시각 이후 폴링이 재개된다', async () => {
    const h = createIngestHarness({ db });
    await installWebDeps({ db, clock: h.clock });
    await markMasterAndMarketFresh(db, h.clock.now());
    h.onList((q) => (q.corpCode === code(2) ? statusJson('020', '한도 초과') : statusJson('013')));
    const res = await runPoll(deps(h), POLL, { kind: 'manual' });
    expect(res).toMatchObject({ status: 'halted', stopReason: 'rate_limited', succeeded: 1 });
    expect(h.fetch.calls).toHaveLength(2); // 1: 013, 2: 020, 3: 호출 없음
    expect((await db.select().from(pollRun))[0]!.status).toBe('halted');
    const halt = (await getDartHalt(db))!;
    expect(halt).toMatchObject({ reason: 'rate_limited', dartStatus: '020' });

    // 배너: 제한 메시지 + 마지막 성공 시각
    const banners = await getBanners(ADMIN, db);
    const banner = banners.find((b) => b.id === 'dart_rate_limited')!;
    expect(banner.message).toContain('호출 한도');
    expect(banner.detail).toContain('마지막 성공');

    // halt 동안: 모든 엔드포인트 호출 거부 (fetch 0회), tick 도 작업 미등록
    const before = h.fetch.calls.length;
    await expect(h.client.getCompany(code(1), { purpose: 'poll' })).rejects.toMatchObject({
      errorClass: 'halted',
    });
    await expect(h.client.downloadCorpCode()).rejects.toMatchObject({ errorClass: 'halted' });
    h.clock.advance(3600_000);
    await tick({ db, clock: h.clock, logger: h.captured.logger, schedule: SCHEDULE });
    expect(await queuedJobs(db)).toHaveLength(0);
    expect(h.fetch.calls).toHaveLength(before);

    // 재개: halt.until(다음 KST 00:05) 이후 tick 이 halt 를 해제하고 폴링을 등록, 실행하면 호출이 재개된다
    h.onList(
      paged([
        [listItem(1, { rcept_no: '20260304000001', report_nm: MERGER, rcept_dt: '20260304' })],
      ]),
    );
    h.clock.set(new Date(halt.until!));
    await tick({ db, clock: h.clock, logger: h.captured.logger, schedule: SCHEDULE });
    expect(await getDartHalt(db)).toBeNull();
    await createDrain(h, db)();
    expect(h.fetch.calls.length).toBeGreaterThan(before);
    expect((await db.select().from(alert)).map((a) => a.rceptNo)).toEqual(['20260304000001']);
  });
});

describe('AC15: 800 점검', () => {
  it('점검 중에는 "DART 점검 중" 배너와 maintenance 실행 상태, 복구 후 점검 기간 공시가 정확히 한 번씩 알림', async () => {
    const h = createIngestHarness({ db });
    await installWebDeps({ db, clock: h.clock });
    await markMasterAndMarketFresh(db, h.clock.now());
    h.onList(() => statusJson('800', '점검 중'));
    const res = await runPoll(deps(h), POLL, { kind: 'manual' });
    expect(res).toMatchObject({ status: 'maintenance', stopReason: 'maintenance', succeeded: 0 });
    expect((await db.select().from(pollRun))[0]!.status).toBe('maintenance');
    expect((await getBanners(ADMIN, db)).map((b) => b.message)).toContain(
      'DART 점검 중 — 점검이 끝나면 자동으로 다시 수집합니다.',
    );
    expect((await getStatus(ADMIN, db)).halt).toMatchObject({ reason: 'maintenance' });

    // 점검 중 tick 은 작업을 등록하지 않는다
    await tick({ db, clock: h.clock, logger: h.captured.logger, schedule: SCHEDULE });
    expect(await queuedJobs(db)).toHaveLength(0);

    // 복구: 점검 기간(rcept_dt = 오늘) 에 접수된 공시가 나타난다. 같은 응답을 여러 번 폴링해도 알림은 한 번
    const outage = (q: { corpCode: string | null }) => [
      listItem(Number(q.corpCode), {
        rcept_no: `20260303${q.corpCode!.slice(-2)}0001`,
        report_nm: MERGER,
        rcept_dt: '20260303',
      }),
    ];
    h.onList((q) => paged([outage(q)])(q));
    h.clock.advance(11 * 60_000); // 점검 halt(10분) 만료 후
    await tick({ db, clock: h.clock, logger: h.captured.logger, schedule: SCHEDULE });
    expect(await getDartHalt(db)).toBeNull();
    await createDrain(h, db)();
    h.clock.advance(11 * 60_000);
    await tick({ db, clock: h.clock, logger: h.captured.logger, schedule: SCHEDULE });
    await createDrain(h, db)();

    expect((await db.select().from(filing)).length).toBe(3);
    const alerts = await db.select().from(alert);
    expect(alerts.map((a) => a.rceptNo).sort()).toEqual([
      '20260303010001',
      '20260303020001',
      '20260303030001',
    ]);
  });
});

describe('AC16: 010/011/012/901 설정 오류 halt', () => {
  it.each(['010', '011', '012', '901'])(
    '%s: 폴링 중단, 이후 호출 0회, 상태 화면에 코드·메시지, 키는 응답·로그 어디에도 없다',
    async (status) => {
      const h = createIngestHarness({ db });
      await installWebDeps({ db, clock: h.clock });
      await markMasterAndMarketFresh(db, h.clock.now());
      h.onList(() => statusJson(status, `등록되지 않은 키입니다 ${FAKE_DART_KEY}`));
      const res = await runPoll(deps(h), POLL, { kind: 'manual' });
      expect(res).toMatchObject({ status: 'halted', stopReason: 'config_error', succeeded: 0 });
      expect(h.fetch.calls).toHaveLength(1);
      expect(await getDartHalt(db)).toMatchObject({
        reason: 'config_error',
        until: null,
        dartStatus: status,
      });

      // 시간이 지나도(수일) 만료되지 않고 tick 은 작업을 등록하지 않는다
      h.clock.advance(5 * 86_400_000);
      await tick({ db, clock: h.clock, logger: h.captured.logger, schedule: SCHEDULE });
      expect(await getDartHalt(db)).not.toBeNull();
      expect(await queuedJobs(db)).toHaveLength(0);
      const again = await runPoll(deps(h), POLL, { kind: 'manual' });
      expect(again.stopReason).toBe('config_error');
      expect(h.fetch.calls).toHaveLength(1); // 추가 호출 없음

      const statusDto = await getStatus(ADMIN, db);
      expect(statusDto.halt).toMatchObject({ reason: 'config_error', dartStatus: status });
      expect(statusDto.halt!.dartMessage).toBeTruthy();
      const payload = JSON.stringify(statusDto) + JSON.stringify(await getBanners(ADMIN, db));
      expect(payload).not.toContain(FAKE_DART_KEY);
      expect(h.captured.text()).not.toContain(FAKE_DART_KEY);
    },
  );
});

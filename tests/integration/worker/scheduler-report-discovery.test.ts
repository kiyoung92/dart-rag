// P2-M1 M1-7: 스케줄러 스윕이 report.discover 를 등록하는 조건 (D3 자동 트리거)
// 등록: (a) 탐색 성공 기록 없음(새 회사, 업그레이드 시점의 기존 관심 회사 전부) (b) 재추가 (c) 폴링·백필이 새 사업보고서 저장
// 미등록: (d) 트리거 없음 (e) 제외된 회사 (f) halt·소프트 상한 (g) 재시도 간격 이내 (h) schedule.reports 없음(REPORT_DISCOVERY_ENABLED=false)
// 기타: dedupe, 탐색이 넣은 행은 스스로 다시 트리거하지 않음, tick 당 상한, 해제 후 자동 재개
import { sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { persistFiling, toFilingRecord } from '@/core/ingestion/persist';
import { setDartHalt, clearDartHalt } from '@/core/opendart/guard';
import {
  REPORT_DISCOVERY_SWEEP_LIMIT,
  enqueueDueReportDiscoveries,
  reportDiscoveryCooldownMs,
} from '@/core/reports/sweep';
import { clearRegisteredSecrets } from '@/core/shared/logger';
import { apiCallLedger } from '@/db/schema/ops';
import { tick } from '@/worker/scheduler';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import {
  SCHEDULE,
  code,
  markMasterAndMarketFresh,
  queuedJobs,
  seedCorps,
  seedMember,
} from '../../support/ingestion';
import { createCapturedLogger } from '../../support/capture-logger';
import {
  CORP,
  REPORT_START,
  createReportHarness,
  reportItem,
  seedReportCorp,
} from '../../support/reports';
import { NOT_FOUND_SCHEDULE } from '../../support/summary-pipeline';

const { db, close } = createTestDb();
const clock = createFakeClock(REPORT_START);
const MIN = 60_000;
const HOUR = 60 * MIN;

beforeEach(async () => {
  clearRegisteredSecrets();
  clock.set(REPORT_START);
  await truncateAll(db);
});
afterAll(async () => close());

const schedule = (o: { softCap?: number; reports?: boolean } = {}) => ({
  ...SCHEDULE,
  softCap: o.softCap ?? 10_000,
  documents: { notFoundRetryMin: NOT_FOUND_SCHEDULE },
  ...(o.reports === false ? {} : { reports: { notFoundRetryMin: NOT_FOUND_SCHEDULE } }),
});

async function runTick(sched: ReturnType<typeof schedule>) {
  await markMasterAndMarketFresh(db, clock.now());
  await tick({ db, clock, logger: createCapturedLogger().logger, schedule: sched });
}

const discoverJobs = () => queuedJobs(db, 'report.discover');

async function setState(
  corpCode: string,
  o: { success?: Date | null; attempt?: Date | null; failures?: number },
) {
  await db.execute(sql`
    INSERT INTO report_discovery_state (corp_code, last_success_at, last_attempt_at, consecutive_failures)
    VALUES (${corpCode}, ${o.success ?? null}, ${o.attempt ?? null}, ${o.failures ?? 0})
    ON CONFLICT (corp_code) DO UPDATE SET last_success_at = EXCLUDED.last_success_at,
      last_attempt_at = EXCLUDED.last_attempt_at, consecutive_failures = EXCLUDED.consecutive_failures
  `);
}

async function addListFiling(
  rceptNo: string,
  o: {
    reportNm?: string;
    corpCode?: string;
    origin?: 'list' | 'report_discovery';
    firstSeenAt?: Date;
  } = {},
) {
  await persistFiling(
    db,
    toFilingRecord(reportItem('2025.12', rceptNo, { reportNm: o.reportNm, corpCode: o.corpCode }))!,
    {
      now: o.firstSeenAt ?? clock.now(),
      pollRunId: null,
      isBackfill: false,
      origin: o.origin ?? 'list',
    },
  );
}

describe('reportDiscoveryCooldownMs', () => {
  it('연속 실패 0/1/2/3+ 회 = 15분/1시간/6시간/24시간', () => {
    expect([0, 1, 2, 3, 4, 10].map(reportDiscoveryCooldownMs)).toEqual([
      15 * MIN,
      HOUR,
      6 * HOUR,
      24 * HOUR,
      24 * HOUR,
      24 * HOUR,
    ]);
  });
});

describe('M1-7 등록: (a) 탐색 성공 기록 없음', () => {
  it('활성 관심 회사 1곳 → report.discover 1건 (우선순위 -5, dedupe report-discover:{corp}, payload corpCode)', async () => {
    await seedReportCorp(db);
    await runTick(schedule());
    const jobs = await discoverJobs();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      queue: 'report.discover',
      payload: { corpCode: CORP },
      dedupe_key: `report-discover:${CORP}`,
    });
    const row = (
      await db.execute(sql`SELECT priority, max_attempts FROM jobs WHERE queue = 'report.discover'`)
    ).rows[0] as { priority: number; max_attempts: number };
    expect(row).toMatchObject({ priority: -5, max_attempts: 1 });
  });

  it('업그레이드 시점: 이미 있던 관심 회사 전부(탐색 상태 행 없음)가 첫 tick 에 한꺼번에 등록된다', async () => {
    await seedCorps(db, 4);
    for (let n = 1; n <= 4; n++) await seedMember(db, { n });
    await runTick(schedule());
    expect(
      (await discoverJobs()).map((j) => (j.payload as { corpCode: string }).corpCode).sort(),
    ).toEqual([1, 2, 3, 4].map(code));
  });

  it('활성 작업이 있으면 다음 tick 에서도 중복 등록하지 않는다 (dedupe)', async () => {
    await seedReportCorp(db);
    await runTick(schedule());
    clock.advance(30_000);
    await runTick(schedule());
    expect(await discoverJobs()).toHaveLength(1);
  });

  it('상태 행은 있으나 last_success_at 이 비어 있으면(첫 시도 실패 직후) 간격이 지난 뒤 등록한다', async () => {
    await seedReportCorp(db);
    await setState(CORP, {
      success: null,
      attempt: new Date(clock.now().getTime() - 16 * MIN),
      failures: 0,
    });
    await runTick(schedule());
    expect(await discoverJobs()).toHaveLength(1);
  });
});

describe('M1-7 등록: (b) 재추가', () => {
  it('마지막 성공이 구성원 시작(effective_from)보다 이전이면 등록한다', async () => {
    await seedReportCorp(db, { from: '2026-03-01T00:00:00Z' });
    await setState(CORP, {
      success: new Date('2026-02-20T00:00:00Z'),
      attempt: new Date('2026-02-20T00:00:00Z'),
    });
    await runTick(schedule());
    expect(await discoverJobs()).toHaveLength(1);
  });

  it('마지막 성공이 구성원 시작 이후면 등록하지 않는다 (트리거 없음)', async () => {
    await seedReportCorp(db, { from: '2026-01-01T00:00:00Z' });
    await setState(CORP, {
      success: new Date('2026-02-20T00:00:00Z'),
      attempt: new Date('2026-02-20T00:00:00Z'),
    });
    await runTick(schedule());
    expect(await discoverJobs()).toHaveLength(0);
  });
});

describe('M1-7 등록: (c) 폴링·백필이 새 사업보고서를 저장', () => {
  const T_OK = new Date('2026-03-02T00:00:00Z');
  beforeEach(async () => {
    await seedReportCorp(db);
    await setState(CORP, { success: T_OK, attempt: T_OK });
  });

  it('마지막 성공 이후 origin=list 사업보고서가 저장되면 등록한다', async () => {
    await addListFiling('20260303000001', { firstSeenAt: new Date('2026-03-03T00:30:00Z') });
    await runTick(schedule());
    expect(await discoverJobs()).toHaveLength(1);
  });

  it('정정 사업보고서([기재정정])도 트리거다', async () => {
    await addListFiling('20260303000002', {
      reportNm: '[기재정정]사업보고서 (2025.12)',
      firstSeenAt: new Date('2026-03-03T00:30:00Z'),
    });
    await runTick(schedule());
    expect(await discoverJobs()).toHaveLength(1);
  });

  it('마지막 성공 이전에 저장된 사업보고서는 트리거가 아니다', async () => {
    await addListFiling('20260301000001', { firstSeenAt: new Date('2026-03-01T00:00:00Z') });
    await runTick(schedule());
    expect(await discoverJobs()).toHaveLength(0);
  });

  it('탐색이 넣은 숨은 행(origin=report_discovery)은 스스로 다시 트리거하지 않는다', async () => {
    await addListFiling('20260303000003', {
      origin: 'report_discovery',
      firstSeenAt: new Date('2026-03-03T00:30:00Z'),
    });
    await runTick(schedule());
    expect(await discoverJobs()).toHaveLength(0);
  });

  it('사업보고서가 아닌 정기보고서(반기보고서)나 다른 카테고리, 다른 회사의 사업보고서는 트리거가 아니다', async () => {
    const at = new Date('2026-03-03T00:30:00Z');
    await addListFiling('20260303000004', { reportNm: '반기보고서 (2025.06)', firstSeenAt: at });
    await addListFiling('20260303000005', {
      reportNm: '주요사항보고서(유상증자결정)',
      firstSeenAt: at,
    });
    await db.execute(sql`INSERT INTO corp (corp_code, corp_name) VALUES ('00999999', '다른회사')`);
    await addListFiling('20260303000006', { corpCode: '00999999', firstSeenAt: at });
    await runTick(schedule());
    expect(await discoverJobs()).toHaveLength(0);
  });
});

describe('M1-7 미등록: (d)(e)(h)', () => {
  it('(e) 제외된 회사(effective_to 지정)는 등록하지 않는다', async () => {
    await seedReportCorp(db, { to: '2026-03-01T00:00:00Z' });
    await runTick(schedule());
    expect(await discoverJobs()).toHaveLength(0);
  });

  it('(e) 구성원이 아닌 회사(corp 만 있음)는 등록하지 않는다', async () => {
    await seedReportCorp(db, { member: false });
    await runTick(schedule());
    expect(await discoverJobs()).toHaveLength(0);
  });

  it('(h) schedule.reports 가 없으면(REPORT_DISCOVERY_ENABLED=false) 등록하지 않는다', async () => {
    await seedReportCorp(db);
    await runTick(schedule({ reports: false }));
    expect(await discoverJobs()).toHaveLength(0);
  });
});

describe('M1-7 (f): halt·소프트 상한 중에는 등록하지 않고 해제 후 자동 재개한다', () => {
  it('halt 중에는 0건, halt 해제 뒤 첫 tick 에 등록한다', async () => {
    await seedReportCorp(db);
    await setDartHalt(db, {
      reason: 'rate_limited',
      until: new Date(clock.now().getTime() + 6 * HOUR),
      dartStatus: '020',
      dartMessage: 'x',
      keyFingerprint: null,
      now: clock.now(),
    });
    await runTick(schedule());
    expect(await discoverJobs()).toHaveLength(0);
    await clearDartHalt(db);
    clock.advance(MIN);
    await runTick(schedule());
    expect(await discoverJobs()).toHaveLength(1);
  });

  it('소프트 상한 도달 중에는 0건, KST 날짜가 바뀐 뒤 첫 tick 에 등록한다', async () => {
    await seedReportCorp(db);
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
    await runTick(schedule({ softCap: 1 }));
    expect(await discoverJobs()).toHaveLength(0);
    clock.set('2026-03-03T14:59:00.000Z'); // 자정 직전(KST 23:59)
    await runTick(schedule({ softCap: 1 }));
    expect(await discoverJobs()).toHaveLength(0);
    clock.set('2026-03-03T15:01:00.000Z'); // 03-04 00:01 KST
    await runTick(schedule({ softCap: 1 }));
    expect(await discoverJobs()).toHaveLength(1);
  });
});

describe('M1-7 (g): 재시도 간격 (연속 실패 수에 따라 15분/1시간/6시간/24시간)', () => {
  it.each([
    [0, 15 * MIN],
    [1, HOUR],
    [2, 6 * HOUR],
    [3, 24 * HOUR],
    [7, 24 * HOUR],
  ])(
    '연속 실패 %i 회: 간격 직전(−1ms)에는 등록하지 않고, 간격에 닿으면 등록한다',
    async (failures, cooldown) => {
      await seedReportCorp(db);
      const attempt = new Date('2026-03-03T01:00:00.000Z');
      await setState(CORP, { success: null, attempt, failures });
      const before = new Date(attempt.getTime() + cooldown - 1);
      expect(await enqueueDueReportDiscoveries(db, before)).toBe(0);
      expect(await discoverJobs()).toHaveLength(0);
      const at = new Date(attempt.getTime() + cooldown);
      expect(await enqueueDueReportDiscoveries(db, at)).toBe(1);
      expect(await discoverJobs()).toHaveLength(1);
    },
  );

  it('간격 안에서는 tick 으로도 등록되지 않는다', async () => {
    await seedReportCorp(db);
    await setState(CORP, {
      success: null,
      attempt: new Date(clock.now().getTime() - 5 * MIN),
      failures: 0,
    });
    await runTick(schedule());
    expect(await discoverJobs()).toHaveLength(0);
  });
});

describe('스윕 상한과 자기 트리거 방지', () => {
  it('한 번에 최대 REPORT_DISCOVERY_SWEEP_LIMIT 곳만 등록한다', async () => {
    const total = REPORT_DISCOVERY_SWEEP_LIMIT + 10;
    await seedCorps(db, total);
    await db.execute(sql`
      INSERT INTO workspace_member (corp_code, effective_from, backfill_status, created_by)
      SELECT corp_code, '2026-01-01T00:00:00Z', 'done', 't' FROM corp
    `);
    const n = await enqueueDueReportDiscoveries(db, clock.now());
    expect(n).toBe(REPORT_DISCOVERY_SWEEP_LIMIT);
    expect(await discoverJobs()).toHaveLength(REPORT_DISCOVERY_SWEEP_LIMIT);
    // 다음 호출은 남은 회사를 이어서 등록한다
    expect(await enqueueDueReportDiscoveries(db, clock.now())).toBe(10);
  });

  it('탐색이 성공해 숨은 행을 넣은 뒤에는 다시 등록되지 않는다 (루프 없음)', async () => {
    await seedReportCorp(db);
    const h = createReportHarness({ db, clock });
    h.setList([reportItem('2025.12', '20260310002820')]);
    expect(await enqueueDueReportDiscoveries(db, clock.now())).toBe(1);
    await h.drain();
    expect((await db.execute(sql`SELECT count(*)::int AS n FROM report`)).rows[0]).toMatchObject({
      n: 1,
    });
    // 같은 시각, 이후 시각 모두 등록 없음
    expect(await enqueueDueReportDiscoveries(db, clock.now())).toBe(0);
    clock.advance(48 * HOUR);
    expect(await enqueueDueReportDiscoveries(db, clock.now())).toBe(0);
  });

  it('등록 로그에는 작업 ID와 회사 코드만 남는다', async () => {
    await seedReportCorp(db);
    const cap = createCapturedLogger();
    await enqueueDueReportDiscoveries(db, clock.now(), cap.logger);
    const rec = cap.records.find((r) => r.msg === 'scheduler.report_discovery_enqueued')!;
    expect(rec).toMatchObject({ corpCode: CORP });
    expect(Object.keys(rec).sort()).toEqual(['corpCode', 'jobId', 'level', 'msg', 'time']);
  });
});

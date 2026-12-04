// M4 Slack 전송 통합 테스트 공용 헬퍼: 가짜 fetch 기반 SlackWorkerDeps, 알림·전송 행 시드, 작업 실행.
// 실제 Slack 웹훅은 절대 호출하지 않는다 (등록되지 않은 URL 로 나가면 가짜 fetch 가 즉시 던진다).
import { eq } from 'drizzle-orm';
import { classifyReportName } from '@/core/classify/classify';
import { enqueueJob } from '@/core/jobs/queues';
import { processNextJob, queuesForLane, type HandlerRegistry } from '@/core/jobs/runner';
import { createAlertOutboxHook, slackJobMaxAttempts } from '@/core/notifications/outbox';
import { noopSlackPacer, type SlackPacer } from '@/core/notifications/pacer';
import type { SlackWorkerDeps } from '@/core/notifications/types';
import type { OpenDartClient } from '@/core/opendart/client';
import type { Db } from '@/db/client';
import { alert, notificationDelivery, type DeliveryStatus } from '@/db/schema/alerts';
import { filing } from '@/db/schema/filings';
import { jobs } from '@/db/schema/ops';
import { createHandlers } from '@/worker/handlers';
import { createCapturedLogger, type CapturedLogger } from './capture-logger';
import type { FakeClock } from './clock';
import { createFakeFetch, type FakeFetch, type FakeRoute } from './fake-fetch';

/** 테스트 전용 합성 웹훅 URL (hooks.slack.com 이 아닌 사용자 지정 https URL — 로거 패턴 마스킹에 기대지 않는다) */
export const WEBHOOK_URL =
  'https://hooks.example.test/services/T0EXAMPLE/B0EXAMPLE/exampleSlackToken0123456789';
/** hooks.slack.com 형식의 합성 URL (로거 마스킹 패턴이 잡는 형태) */
export const SLACK_STYLE_URL =
  'https://hooks.slack.com/services/T0EXAMPLE/B0EXAMPLE/exampleSlackToken0123456789';
export const WEBHOOK_SECRET_TOKEN = 'exampleSlackToken0123456789';
export const APP_BASE = 'https://app.example.test';
export const VIEWER_TEMPLATE = 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo={rcept_no}';

/** notification_delivery.last_error 고정 코드 형식 (URL·원문·본문은 절대 담기지 않는다) */
export const LAST_ERROR_CODE_RE =
  /^(http_[0-9]{3}(:[a-z_]{1,40})?|network:[A-Z0-9_]{1,40}|timeout|aborted|lease_expired|job_exhausted|retries_exhausted|webhook_unset)$/;

export interface SlackHarnessOptions {
  db: Db;
  clock: FakeClock;
  /** 기본 true. false 면 웹훅 없음 */
  webhook?: string | null;
  maxRetries?: number;
  timeoutMs?: number;
  pacer?: SlackPacer;
  routes?: FakeRoute[];
  fetchImpl?: typeof fetch;
}

export interface SlackHarness {
  db: Db;
  clock: FakeClock;
  fake: FakeFetch;
  captured: CapturedLogger;
  slack: SlackWorkerDeps;
  handlers: HandlerRegistry;
  /** side 레인의 큐 목록 */
  sideQueues: ReturnType<typeof queuesForLane>;
  /** side 레인 작업 1건 실행 */
  runNext(outerSignal?: AbortSignal): Promise<'processed' | 'idle'>;
  /** 실행할 수 있는 작업이 없을 때까지(최대 max 건) 실행. 처리한 건수 */
  drain(max?: number): Promise<number>;
}

/** 웹훅 URL 로 가는 POST 를 모두 같은 라우트로 받는 가짜 fetch 하네스 */
export function createSlackHarness(opts: SlackHarnessOptions): SlackHarness {
  const fake = createFakeFetch(
    opts.routes ?? [
      { match: 'hooks.example.test', respond: () => new Response('ok', { status: 200 }) },
    ],
  );
  const captured = createCapturedLogger();
  const webhook = opts.webhook === undefined ? WEBHOOK_URL : opts.webhook;
  const slack: SlackWorkerDeps = {
    fetch: opts.fetchImpl ?? fake.fetch,
    ...(webhook ? { webhookUrl: webhook } : {}),
    maxRetries: opts.maxRetries ?? 3,
    appBaseUrl: APP_BASE,
    dartViewerTemplate: VIEWER_TEMPLATE,
    timeoutMs: opts.timeoutMs ?? 5000,
    pacer: opts.pacer ?? noopSlackPacer,
  };
  const handlers = createHandlers({ db: opts.db, client: {} as unknown as OpenDartClient, slack });
  const sideQueues = queuesForLane('side', handlers);
  const deps = {
    db: opts.db,
    clock: opts.clock,
    logger: captured.logger,
    workerId: 'test-slack-worker',
    handlers,
  };
  return {
    db: opts.db,
    clock: opts.clock,
    fake,
    captured,
    slack,
    handlers,
    sideQueues,
    runNext: (outerSignal) => processNextJob(deps, sideQueues, outerSignal),
    async drain(max = 50) {
      let n = 0;
      for (let i = 0; i < max; i++) {
        if ((await processNextJob(deps, sideQueues)) === 'idle') return n;
        n++;
      }
      throw new Error('drain: 작업이 끝나지 않습니다');
    },
  };
}

let rceptSeq = 0;
export function nextRceptNo(): string {
  rceptSeq += 1;
  return `20260302${String(rceptSeq).padStart(6, '0')}`;
}

export interface SeedAlertOptions {
  rceptNo?: string;
  corpCode?: string;
  corpName?: string;
  reportNm?: string;
  rceptDt?: string;
  /** 알림 생성 시각 (기본: 시계의 현재 시각) */
  createdAt?: Date;
  /** read_at */
  readAt?: Date | null;
  originalRceptNo?: string | null;
  flrNm?: string;
  isBackfill?: boolean;
}

/** 공시 + 알림만 만든다 (전송 행·작업 없음 = M4 이전 알림) */
export async function seedAlert(
  db: Db,
  clock: FakeClock,
  o: SeedAlertOptions = {},
): Promise<{ alertId: number; rceptNo: string }> {
  const rceptNo = o.rceptNo ?? nextRceptNo();
  const reportNm = o.reportNm ?? '주요사항보고서(유상증자결정)';
  const c = classifyReportName(reportNm);
  const corpCode = o.corpCode ?? '00000001';
  await db.insert(filing).values({
    rceptNo,
    corpCode,
    corpName: o.corpName ?? '테스트회사',
    reportNm,
    reportNmDetail: c.detail,
    baseReportNm: c.base,
    prefixes: c.prefixes,
    isAmendment: c.isAmendment,
    originalRceptNo: o.originalRceptNo ?? null,
    category: c.category,
    classifierVersion: c.classifierVersion,
    flrNm: o.flrNm ?? '제출인',
    rceptDt: o.rceptDt ?? '2026-03-02',
    isBackfill: o.isBackfill ?? false,
    firstSeenAt: clock.now(),
    raw: {},
  });
  const [row] = await db
    .insert(alert)
    .values({
      rceptNo,
      corpCode,
      category: c.category,
      createdAt: o.createdAt ?? clock.now(),
      readAt: o.readAt ?? null,
    })
    .returning({ id: alert.id });
  return { alertId: row!.id, rceptNo };
}

/**
 * 공시 + 알림 + 아웃박스(전송 행 + notify.slack 작업)를 실제 훅(createAlertOutboxHook)으로 한 트랜잭션에 만든다.
 */
export async function seedAlertWithOutbox(
  db: Db,
  clock: FakeClock,
  hook: { slackEnabled: boolean; slackMaxRetries: number },
  o: SeedAlertOptions = {},
): Promise<{ alertId: number; rceptNo: string }> {
  const seeded = await seedAlert(db, clock, o);
  const run = createAlertOutboxHook(hook);
  await db.transaction(async (tx) => {
    await run(tx, {
      alertId: seeded.alertId,
      rceptNo: seeded.rceptNo,
      corpCode: o.corpCode ?? '00000001',
      category: classifyReportName(o.reportNm ?? '주요사항보고서(유상증자결정)').category,
      createdAt: clock.now(),
    });
  });
  return seeded;
}

/** 전송 행을 직접 시드한다 (상태 기계 입력 상태 재현용) */
export async function seedDelivery(
  db: Db,
  alertId: number,
  o: {
    status: DeliveryStatus;
    attempts?: number;
    lastError?: string | null;
    updatedAt: Date;
    createdAt?: Date;
    sentAt?: Date | null;
  },
): Promise<void> {
  await db.insert(notificationDelivery).values({
    alertId,
    channel: 'slack',
    status: o.status,
    attempts: o.attempts ?? 0,
    lastError: o.lastError ?? null,
    sentAt: o.sentAt ?? null,
    createdAt: o.createdAt ?? o.updatedAt,
    updatedAt: o.updatedAt,
  });
}

/** notify.slack 작업 1건 등록 (dedupe 적용) */
export function enqueueSlackJob(
  db: Db,
  clock: FakeClock,
  alertId: number,
  maxRetries = 3,
): ReturnType<typeof enqueueJob> {
  return enqueueJob(
    db,
    'notify.slack',
    { alertId },
    { now: clock.now(), maxAttempts: slackJobMaxAttempts(maxRetries) },
  );
}

export const deliveryOf = async (db: Db, alertId: number) => {
  const [row] = await db
    .select()
    .from(notificationDelivery)
    .where(eq(notificationDelivery.alertId, alertId));
  return row;
};

export const slackJobs = (db: Db) =>
  db.select().from(jobs).where(eq(jobs.queue, 'notify.slack')).orderBy(jobs.id);

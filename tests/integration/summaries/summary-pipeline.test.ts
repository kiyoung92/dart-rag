// M5-1..M5-4, M5-11..M5-19, M5-30: 요약 파이프라인 통합 — 훅(같은 트랜잭션), document.fetch → summary.generate,
// 일일 상한(advisory lock), pending 우선 llm_call, 실패 코드, 검증(P5), 입력 잘림, 프롬프트 인젝션, 비밀 비노출.
// 실제 핸들러·작업 큐·테스트 DB + 가짜 OpenDART/LLM (외부 호출 없음).
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runPoll } from '@/core/ingestion/poll';
import { getJob } from '@/core/jobs/queue';
import { enqueueJob } from '@/core/jobs/queues';
import { processNextJob, queuesForLane } from '@/core/jobs/runner';
import { LLM_JOB_ABORTED_MESSAGE } from '@/core/llm/jobs';
import { markWorkerProcess } from '@/core/llm/runtime';
import {
  upsertActiveProvider,
  setProviderApiKey,
  setProviderModel,
} from '@/core/llm-settings/repository';
import { apiKeyLast4, encryptApiKey, parseEncryptionKey } from '@/core/llm-settings/secret-box';
import { composeAlertHooks } from '@/core/notifications/outbox';
import { documentFetchMaxAttempts } from '@/core/documents/fetch';
import { MASK, clearRegisteredSecrets } from '@/core/shared/logger';
import { PERSIST_FAILED_MESSAGE, runSummaryGenerate } from '@/core/summaries/generate';
import { createSummaryOutboxHook } from '@/core/summaries/hook';
import { PROMPT_VERSION, SUMMARY_JSON_SCHEMA, SYSTEM_PROMPT } from '@/core/summaries/prompt';
import { createAlertOutboxHook } from '@/core/notifications/outbox';
import { alert, notificationDelivery } from '@/db/schema/alerts';
import { filing } from '@/db/schema/filings';
import { filingDocument } from '@/db/schema/documents';
import { filingSummary, llmCall } from '@/db/schema/summaries';
import { getStatus } from '@/server/queries/status';
import { getFilingDetail } from '@/server/queries/filing';
import { getAlerts } from '@/server/queries/alerts';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import {
  INJECTION_TEXT,
  INJECTION_XML,
  makeZip,
  paragraphsXml,
  validZip,
} from '../../support/document-zip';
import {
  createIngestHarness,
  listItem,
  paged,
  seedCorps,
  seedMember,
} from '../../support/ingestion';
import {
  OTHER_ENCRYPTION_KEY,
  PLAIN_API_KEY,
  TEST_ENCRYPTION_KEY,
  anthropicErrorBody,
  makeLlmDeps,
  jsonStatus,
} from '../../support/llm-fixtures';
import { createFakeFetch } from '../../support/fake-fetch';
import { noopSlackPacer } from '@/core/notifications/pacer';
import type { SlackWorkerDeps } from '@/core/notifications/types';
import { slackJobs, WEBHOOK_URL } from '../../support/slack';
import {
  DOCUMENT_CFG,
  NOT_FOUND_SCHEDULE,
  SUMMARY_CFG,
  bulletsOf,
  citationsOf,
  createPipeline,
  documentOf,
  dumpStateText,
  jobsOf,
  llmCallsOf,
  paragraphsOf,
  seedSummaryAlert,
  summaryOf,
} from '../../support/summary-pipeline';
import {
  EMPTY_BULLETS_OUTPUT,
  NOT_JSON_OUTPUT,
  QUOTE_FABRICATED,
  QUOTE_OK_1,
  QUOTE_OK_2,
  bulletsJson,
  createGate,
  fabricatedOutput,
  genResult,
  generateSpy,
  neverResolvingGenerate,
  partialOutput,
  validOutput,
} from '../../support/summary-fixtures';
import { installWebDeps, uninstallWebDeps } from '../../support/web';

// M6: 상태·배너 읽기는 기본이 방문자 형태라 관리자 상세(진단 정보·설정 배너)가 필요한 단언은 관리자 옵션으로 호출한다
const ADMIN = { includeAdminDetails: true };

const { db, close } = createTestDb();
const START = '2026-03-03T01:00:00.000Z'; // 화요일 10:00 KST
const clock = createFakeClock(START);
const MERGER = '주요사항보고서(회사합병결정)';

beforeAll(() => markWorkerProcess());
beforeEach(async () => {
  clearRegisteredSecrets();
  clock.set(START);
  await truncateAll(db);
});
afterAll(async () => close());

type PipelineOpts = Parameters<typeof createPipeline>[0];

/** 알림+훅 → 원문 수집(dart) → 요약 생성(llm)까지 끝까지 처리한다 */
async function runAll(
  generate: PipelineOpts['generate'],
  over: Partial<PipelineOpts> = {},
  seed: Parameters<typeof seedSummaryAlert>[2] = {},
) {
  const p = createPipeline({ db, clock, generate, ...over });
  const { rceptNo, alertId } = await seedSummaryAlert(db, clock, seed);
  await p.drain('dart');
  await p.drain('llm');
  return { p, rceptNo, alertId };
}

describe('M5-1/M5-2: 알림 훅 (같은 트랜잭션)', () => {
  const slackDeps = (): SlackWorkerDeps => ({
    fetch: createFakeFetch().fetch,
    webhookUrl: WEBHOOK_URL,
    maxRetries: 3,
    appBaseUrl: 'https://app.example.test',
    dartViewerTemplate: 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo={rcept_no}',
    timeoutMs: 5000,
    pacer: noopSlackPacer,
  });

  async function pollWith() {
    await seedCorps(db, 3);
    await seedMember(db, { n: 1 });
    const h = createIngestHarness({ db });
    h.onList(paged([[listItem(1, { rcept_no: '20260302000001', report_nm: MERGER })]]));
    return { h };
  }

  it('poll.run 이 알림을 만들면 같은 트랜잭션에서 filing_summary(queued) 1행 + filing_document(pending) 1행 + document.fetch 작업 1건이 생기고 Slack 행·작업도 그대로다', async () => {
    const { h } = await pollWith();
    const { createHandlers } = await import('@/worker/handlers');
    const handlers = createHandlers({
      db,
      client: h.client,
      llm: makeLlmDeps().deps,
      slack: slackDeps(),
      documents: DOCUMENT_CFG,
      summary: { ...SUMMARY_CFG },
    });
    await enqueueJob(db, 'poll.run', { kind: 'manual' }, { now: h.clock.now() });
    await processNextJob(
      { db, clock: h.clock, logger: h.captured.logger, workerId: 'w', handlers },
      queuesForLane('dart', handlers),
    );
    const alerts = await db.select().from(alert);
    expect(alerts).toHaveLength(1);
    const rceptNo = alerts[0]!.rceptNo;
    expect(await db.select().from(filingSummary)).toHaveLength(1);
    expect((await summaryOf(db, rceptNo))!).toMatchObject({ status: 'queued' });
    expect((await summaryOf(db, rceptNo))!.createdAt.getTime()).toBe(
      alerts[0]!.createdAt.getTime(),
    );
    expect((await documentOf(db, rceptNo))!).toMatchObject({
      status: 'pending',
      notFoundAttempts: 0,
    });
    const docJobs = await jobsOf(db, 'document.fetch');
    expect(docJobs).toHaveLength(1);
    expect(docJobs[0]).toMatchObject({
      status: 'queued',
      dedupeKey: `document:${rceptNo}`,
      payload: { rceptNo },
      maxAttempts: documentFetchMaxAttempts(NOT_FOUND_SCHEDULE),
      priority: 5,
    });
    expect(await jobsOf(db, 'summary.generate')).toHaveLength(0);
    // M4 Slack 아웃박스는 그대로 생성된다
    expect(await db.select().from(notificationDelivery)).toHaveLength(1);
    expect(await slackJobs(db)).toHaveLength(1);
  });

  it('요약 훅은 Slack 설정과 무관하다 (deps.slack 이 없어도 요약 행·작업이 생긴다)', async () => {
    const { h } = await pollWith();
    const { createHandlers } = await import('@/worker/handlers');
    const handlers = createHandlers({
      db,
      client: h.client,
      llm: makeLlmDeps().deps,
      documents: DOCUMENT_CFG,
      summary: { ...SUMMARY_CFG },
    });
    await enqueueJob(db, 'poll.run', { kind: 'manual' }, { now: h.clock.now() });
    await processNextJob(
      { db, clock: h.clock, logger: h.captured.logger, workerId: 'w', handlers },
      queuesForLane('dart', handlers),
    );
    expect(await db.select().from(filingSummary)).toHaveLength(1);
    expect(await jobsOf(db, 'document.fetch')).toHaveLength(1);
    expect(await db.select().from(notificationDelivery)).toHaveLength(0);
  });

  it('deps.summary 와 deps.llm 만 있고 deps.documents 가 없으면 요약 훅을 연결하지 않는다 (기존 호출부 호환)', async () => {
    const { h } = await pollWith();
    const { createHandlers } = await import('@/worker/handlers');
    const handlers = createHandlers({
      db,
      client: h.client,
      llm: makeLlmDeps().deps,
      summary: { ...SUMMARY_CFG },
    });
    await enqueueJob(db, 'poll.run', { kind: 'manual' }, { now: h.clock.now() });
    await processNextJob(
      { db, clock: h.clock, logger: h.captured.logger, workerId: 'w', handlers },
      queuesForLane('dart', handlers),
    );
    expect(await db.select().from(alert)).toHaveLength(1);
    expect(await db.select().from(filingSummary)).toHaveLength(0);
  });

  it('M6 코드 F2: deps.summary 가 있는데 deps.llm 이 없으면 createHandlers 가 즉시 던진다 (조용한 미연결 금지)', async () => {
    const { h } = await pollWith();
    const { createHandlers } = await import('@/worker/handlers');
    expect(() =>
      createHandlers({
        db,
        client: h.client,
        documents: DOCUMENT_CFG,
        summary: { ...SUMMARY_CFG },
      }),
    ).toThrow('createHandlers: summary 설정에는 llm 의존성이 필요합니다');
    // documents 도 없는 경우(예전에는 훅이 연결되지 않아 통과)도 같다
    expect(() => createHandlers({ db, client: h.client, summary: { ...SUMMARY_CFG } })).toThrow(
      'llm 의존성이 필요합니다',
    );
  });

  it('훅이 오류를 던지면 공시·알림·요약·문서·작업이 모두 롤백된다', async () => {
    const { h } = await pollWith();
    const summaryHook = createSummaryOutboxHook({
      envProvider: 'mock',
      documentFetchMaxAttempts: 9,
    });
    const failing = composeAlertHooks(summaryHook, async () => {
      throw new Error('hook failed after summary writes');
    });
    await runPoll(
      { db, client: h.client, clock: h.clock, logger: h.captured.logger, onAlertCreated: failing },
      { lookbackDays: 7, pageCount: 100 },
      { kind: 'manual' },
    ).catch(() => undefined);
    expect(await db.select().from(filing)).toHaveLength(0);
    expect(await db.select().from(alert)).toHaveLength(0);
    expect(await db.select().from(filingSummary)).toHaveLength(0);
    expect(await db.select().from(filingDocument)).toHaveLength(0);
    expect(await jobsOf(db, 'document.fetch')).toHaveLength(0);
  });

  it('백필(backfill.company)은 알림을 만들지 않으므로 요약·문서·작업이 없다 (M5-1, P3)', async () => {
    await seedCorps(db, 3);
    const h = createIngestHarness({ db });
    h.onList(paged([[listItem(3, { rcept_no: '20260301000009', report_nm: MERGER })]]));
    const { createHandlers } = await import('@/worker/handlers');
    const handlers = createHandlers({
      db,
      client: h.client,
      llm: makeLlmDeps().deps,
      documents: DOCUMENT_CFG,
      summary: { ...SUMMARY_CFG },
    });
    const { addCompany } = await import('@/core/workspace/service');
    await addCompany(db, '00000003', { now: h.clock.now(), actor: 'test' });
    const deps = { db, clock: h.clock, logger: h.captured.logger, workerId: 'w', handlers };
    for (let i = 0; i < 5; i++) {
      if ((await processNextJob(deps, queuesForLane('dart', handlers))) === 'idle') break;
    }
    expect(await db.select().from(filing)).toHaveLength(1);
    expect(await db.select().from(alert)).toHaveLength(0);
    expect(await db.select().from(filingSummary)).toHaveLength(0);
    expect(await db.select().from(filingDocument)).toHaveLength(0);
    expect(await jobsOf(db, 'document.fetch')).toHaveLength(0);
  });

  it('M5-2: 실제 제공자가 none(DB 설정)이면 filing_summary(disabled, completed_at) 만 남고 문서 행·작업이 없다', async () => {
    await upsertActiveProvider(db, 'none', clock.now());
    const p = createPipeline({ db, clock });
    const { rceptNo, alertId } = await seedSummaryAlert(db, clock, { hookProvider: 'mock' });
    const s = (await summaryOf(db, rceptNo))!;
    expect(s).toMatchObject({ status: 'disabled' });
    expect(s.completedAt).not.toBeNull();
    expect(await db.select().from(filingDocument)).toHaveLength(0);
    expect(await jobsOf(db, 'document.fetch')).toHaveLength(0);
    expect(await jobsOf(db, 'summary.generate')).toHaveLength(0);
    expect(await p.drain('dart')).toBe(0);
    expect(await p.drain('llm')).toBe(0);
    expect(await llmCallsOf(db)).toHaveLength(0);
    expect(alertId).toBeGreaterThan(0);
    // 화면 읽기 모델: 상태 라벨 "요약 비활성"
    await installWebDeps({ db, clock });
    try {
      const d = await getFilingDetail(rceptNo, { includeReadState: false });
      expect(d!.summary).toMatchObject({ status: 'disabled', label: '요약 비활성', bullets: [] });
    } finally {
      uninstallWebDeps();
    }
  });

  it('env 제공자가 none 이고 DB 설정이 없어도 disabled (hook env 폴백)', async () => {
    const { rceptNo } = await seedSummaryAlert(db, clock, { hookProvider: 'none' });
    expect((await summaryOf(db, rceptNo))!.status).toBe('disabled');
    expect(await jobsOf(db, 'document.fetch')).toHaveLength(0);
  });

  it('DB 설정이 env 보다 우선한다 (env=mock 이어도 DB 가 none 이면 disabled)', async () => {
    await upsertActiveProvider(db, 'none', clock.now());
    const { rceptNo } = await seedSummaryAlert(db, clock, { hookProvider: 'mock' });
    expect((await summaryOf(db, rceptNo))!.status).toBe('disabled');
  });

  it('훅을 두 번 호출해도 요약·문서 행은 1개, 작업은 dedupe 로 1건이다', async () => {
    const { rceptNo, alertId } = await seedSummaryAlert(db, clock);
    const hook = createSummaryOutboxHook({ envProvider: 'mock', documentFetchMaxAttempts: 9 });
    await db.transaction((tx) =>
      hook(tx, { alertId, rceptNo, corpCode: '00000001', category: 'x', createdAt: clock.now() }),
    );
    expect(await db.select().from(filingSummary)).toHaveLength(1);
    expect(await db.select().from(filingDocument)).toHaveLength(1);
    expect(await jobsOf(db, 'document.fetch')).toHaveLength(1);
  });
});

describe('M5-4: 같은 list.json 을 N회 재생해도 중복이 없다', () => {
  it('poll ×3 + 끝까지 처리: filing_summary 1, document.fetch 활성 ≤1, llm_call ≤1 (rcept_no 당), 제공자 호출 1', async () => {
    await seedCorps(db, 3);
    await seedMember(db, { n: 1 });
    const h = createIngestHarness({ db });
    h.onList(paged([[listItem(1, { rcept_no: '20260302000001', report_nm: MERGER })]]));
    h.fetch.route({
      match: '/document.xml',
      respond: () => new Response(validZip(), { status: 200 }),
    });
    const { createHandlers } = await import('@/worker/handlers');
    const spy = generateSpy(genResult(validOutput()));
    const handlers = createHandlers({
      db,
      client: h.client,
      llm: createPipeline({ db, clock }).llmDeps,
      documents: DOCUMENT_CFG,
      summary: { ...SUMMARY_CFG, generate: spy.fn },
    });
    const deps = { db, clock: h.clock, logger: h.captured.logger, workerId: 'w', handlers };
    const activeDocJobs = async () =>
      Number(
        (
          (
            await db.execute(
              sql`SELECT count(*)::int AS n FROM jobs WHERE queue = 'document.fetch' AND status IN ('queued','running')`,
            )
          ).rows[0] as { n: number }
        ).n,
      );
    for (let i = 0; i < 3; i++) {
      await enqueueJob(db, 'poll.run', { kind: 'manual' }, { now: h.clock.now() });
      // poll.run 1건만 처리한다 (document.fetch 보다 우선순위가 높다)
      await processNextJob(deps, ['poll.run']);
      expect(await activeDocJobs()).toBeLessThanOrEqual(1);
    }
    expect(await db.select().from(alert)).toHaveLength(1);
    expect(await db.select().from(filingSummary)).toHaveLength(1);
    expect(await jobsOf(db, 'document.fetch')).toHaveLength(1);
    // 끝까지 처리 (dart 레인 → llm 레인)
    for (let i = 0; i < 10; i++) {
      const a = await processNextJob(deps, queuesForLane('dart', handlers));
      const b = await processNextJob(deps, queuesForLane('llm', handlers));
      if (a === 'idle' && b === 'idle') break;
    }
    const rceptNo = '20260302000001';
    expect((await summaryOf(db, rceptNo))!.status).toBe('ready');
    expect(await db.select().from(filingSummary)).toHaveLength(1);
    expect(await llmCallsOf(db, rceptNo)).toHaveLength(1);
    expect(await jobsOf(db, 'summary.generate')).toHaveLength(1);
    expect(spy.calls).toHaveLength(1);
    // 요약이 끝난 뒤 다시 폴링해도 달라지지 않는다
    await enqueueJob(db, 'poll.run', { kind: 'manual' }, { now: h.clock.now() });
    await processNextJob(deps, ['poll.run']);
    expect(await db.select().from(filingSummary)).toHaveLength(1);
    expect(await jobsOf(db, 'document.fetch')).toHaveLength(1);
    expect(await llmCallsOf(db)).toHaveLength(1);
  });

  it('원문 수집·요약을 같은 작업 두 벌로 돌려도 llm_call 은 rcept_no 당 1건이다', async () => {
    const spy = generateSpy(genResult(validOutput()));
    const { p, rceptNo } = await runAll(spy.fn);
    // 같은 요약 작업을 억지로 다시 등록해도 요약이 이미 ready 이므로 호출하지 않는다
    await enqueueJob(db, 'summary.generate', { rceptNo }, { now: clock.now() });
    await p.drain('llm');
    expect(spy.calls).toHaveLength(1);
    expect(await llmCallsOf(db, rceptNo)).toHaveLength(1);
  });
});

describe('M5-3: 응답이 오지 않는 LLM — 알림은 그대로, Slack 작업은 side 레인에서 계속 처리된다', () => {
  it('summary.generate 가 llm 레인에서 실행 중이어도 side 레인의 notify.slack 이 처리되고, 요약 상태는 "요약 생성 중"이다', async () => {
    const never = neverResolvingGenerate();
    const slackFetch = createFakeFetch([
      { match: 'hooks.example.test', respond: () => new Response('ok', { status: 200 }) },
    ]);
    const slack: SlackWorkerDeps = { ...slackDeps(), fetch: slackFetch.fetch };
    const p = createPipeline({ db, clock, generate: never.fn, slack });
    // 요약용 알림(별도)과 Slack 용 알림(별도)
    const a = await seedSummaryAlert(db, clock);
    await p.drain('dart');
    const slackAlert = await seedSummaryAlert(db, clock, { hookProvider: null });
    await db.transaction(async (tx) => {
      await createAlertOutboxHook({ slackEnabled: true, slackMaxRetries: 3 })(tx, {
        alertId: slackAlert.alertId,
        rceptNo: slackAlert.rceptNo,
        corpCode: '00000001',
        category: 'rights_offering',
        createdAt: clock.now(),
      });
    });

    const ctl = new AbortController();
    const running = p.run('llm', ctl.signal); // 응답이 오지 않는 요약 생성
    // generate 가 호출될 때까지 기다린다
    for (let i = 0; i < 100 && never.calls.length === 0; i++)
      await new Promise((r) => setTimeout(r, 10));
    expect(never.calls).toHaveLength(1);

    // 요약은 generating, 알림은 그대로
    expect((await summaryOf(db, a.rceptNo))!.status).toBe('generating');
    expect(await db.select().from(alert)).toHaveLength(2);
    // llm 레인 작업은 running 이지만 side 레인은 막히지 않는다
    expect(await p.run('side')).toBe('processed'); // notify.slack
    expect(slackFetch.calls).toHaveLength(1);
    // 상세 읽기 모델은 "요약 생성 중"
    await installWebDeps({ db, clock });
    try {
      const d = await getFilingDetail(a.rceptNo, { includeReadState: false });
      expect(d!.summary).toMatchObject({ status: 'generating', label: '요약 생성 중' });
      const list = await getAlerts({ page: 1, unreadOnly: false } as never, {
        includeReadState: false,
      });
      expect(list.items.find((x) => x.rceptNo === a.rceptNo)!.summaryStatus).toBe('generating');
    } finally {
      uninstallWebDeps();
    }
    ctl.abort();
    await running;
    // 취소되면 요약은 failed(aborted), llm_call 도 failed
    expect((await summaryOf(db, a.rceptNo))!).toMatchObject({
      status: 'failed',
      errorClass: 'aborted',
    });
    expect((await llmCallsOf(db, a.rceptNo))[0]).toMatchObject({
      status: 'failed',
      errorClass: 'aborted',
    });
    const j = (await jobsOf(db, 'summary.generate'))[0]!;
    // jobs.last_error 는 "<이름>: <메시지>" 형식이다 — 메시지는 고정 문구여야 한다
    expect(j.lastError).toBe(`Error: ${LLM_JOB_ABORTED_MESSAGE}`);
  });

  function slackDeps(): SlackWorkerDeps {
    return {
      fetch: createFakeFetch().fetch,
      webhookUrl:
        'https://hooks.example.test/services/T0EXAMPLE/B0EXAMPLE/exampleSlackToken0123456789',
      maxRetries: 3,
      appBaseUrl: 'https://app.example.test',
      dartViewerTemplate: 'https://dart.fss.or.kr/dsaf001/main.do?rcpNo={rcept_no}',
      timeoutMs: 5000,
      pacer: noopSlackPacer,
    };
  }
});

describe('M5-15: 정상 생성 → ready', () => {
  it('글머리표 1~5개, 인용 오프셋이 저장된 문단 텍스트의 해당 구간이고, 메타데이터가 기록된다', async () => {
    const spy = generateSpy(
      genResult(validOutput(), {
        modelUsed: 'mock',
        inputTokens: 321,
        outputTokens: 54,
        stopReason: 'stop',
      }),
    );
    const { p, rceptNo } = await runAll(spy.fn);
    const s = (await summaryOf(db, rceptNo))!;
    expect(s).toMatchObject({
      status: 'ready',
      provider: 'mock',
      modelRequested: 'mock',
      modelUsed: 'mock',
      promptVersion: PROMPT_VERSION,
      truncated: false,
      inputTokens: 321,
      outputTokens: 54,
      stopReason: 'stop',
      errorClass: null,
    });
    expect(s.completedAt).not.toBeNull();
    expect(s.inputChars).toBeGreaterThan(0);
    expect(s.sourceTextSha256).toMatch(/^[0-9a-f]{64}$/);

    const bullets = await bulletsOf(db, s.id);
    expect(bullets.map((b) => b.seq)).toEqual([1, 2]);
    expect(bullets.every((b) => b.text.length >= 1 && b.text.length <= 300)).toBe(true);
    const cites = await citationsOf(db, rceptNo);
    expect(cites).toHaveLength(2);
    const paras = await paragraphsOf(db, rceptNo);
    for (const c of cites) {
      expect(c.ownerType).toBe('summary_bullet');
      expect(c.quote.length).toBeGreaterThanOrEqual(5);
      expect(c.quote.length).toBeLessThanOrEqual(300);
      const para = paras.find((x) => x.fileName === c.fileName && x.paraId === c.paraId)!;
      expect(para.text.slice(c.charStart!, c.charEnd!)).toBe(c.quote);
      // 정확히 한 문단에 대응 (같은 구절이 다른 문단에 있어도 입력 순서상 첫 문단)
      const first = paras.find((x) => x.text.includes(c.quote))!;
      expect(first.paraId).toBe(c.paraId);
    }
    expect(cites.map((c) => c.quote).sort()).toEqual([QUOTE_OK_1, QUOTE_OK_2].sort());
    // 요약 job 은 정상 종료, 시도 1회
    expect((await jobsOf(db, 'summary.generate'))[0]).toMatchObject({
      status: 'succeeded',
      attempts: 1,
      maxAttempts: 1,
    });
    expect(p.documentRequests()).toBe(1);
  });

  it('요청 형태: 시스템 프롬프트·스키마가 들어가고 문서는 <document> 안에만 있다 (도구 정의 없음)', async () => {
    const spy = generateSpy(genResult(validOutput()));
    await runAll(spy.fn);
    expect(spy.calls).toHaveLength(1);
    const call = spy.calls[0]!;
    expect(call.system).toBe(SYSTEM_PROMPT);
    expect(call.schema).toEqual(SUMMARY_JSON_SCHEMA);
    expect(call.user.startsWith('<document>\n')).toBe(true);
    expect(call.user.endsWith('</document>')).toBe(true);
    expect(call.user).toContain(`] ${QUOTE_OK_1}`);
    expect(call.maxOutputTokens).toBe(2000);
    expect(call.timeoutMs).toBe(300_000);
    expect(Object.keys(call)).not.toContain('tools');
    expect(call.system).not.toContain(QUOTE_OK_1);
  });

  it('실제 mock 디스패처(외부 호출 없음)로도 끝까지 ready 가 된다', async () => {
    const { rceptNo } = await runAll(undefined);
    const s = (await summaryOf(db, rceptNo))!;
    expect(s.status).toBe('ready');
    const cites = await citationsOf(db, rceptNo);
    expect(cites.length).toBeGreaterThanOrEqual(1);
    const paras = await paragraphsOf(db, rceptNo);
    for (const c of cites) {
      expect(paras.find((x) => x.paraId === c.paraId)!.text.slice(c.charStart!, c.charEnd!)).toBe(
        c.quote,
      );
    }
  });

  it('M5-12: 상태 화면의 "오늘 LLM 호출" 수는 생성 1건당 정확히 1 올라간다', async () => {
    await installWebDeps({ db, clock });
    try {
      expect((await getStatus(ADMIN, db)).llmCallsToday).toBe(0);
      await runAll(generateSpy(genResult(validOutput())).fn);
      expect((await getStatus(ADMIN, db)).llmCallsToday).toBe(1);
    } finally {
      uninstallWebDeps();
    }
  });
});

describe('M5-12: pending llm_call 이 요청보다 먼저 존재한다', () => {
  it('generate 가 호출되는 순간 llm_call 은 pending 이고 요약은 generating 이며, 응답 뒤 succeeded 로 바뀐다', async () => {
    const seen: Array<{ status: string; summaryStatus: string }> = [];
    let rcept = '';
    const spy = generateSpy(
      genResult(validOutput(), { inputTokens: 11, outputTokens: 22 }),
      async () => {
        const c = (await llmCallsOf(db, rcept))[0];
        const s = await summaryOf(db, rcept);
        seen.push({ status: c?.status ?? 'none', summaryStatus: s?.status ?? 'none' });
      },
    );
    const p = createPipeline({ db, clock, generate: spy.fn });
    const a = await seedSummaryAlert(db, clock);
    rcept = a.rceptNo;
    await p.drain('dart');
    await p.drain('llm');
    expect(seen).toEqual([{ status: 'pending', summaryStatus: 'generating' }]);
    expect((await llmCallsOf(db, rcept))[0]).toMatchObject({
      status: 'succeeded',
      purpose: 'filing_summary',
      provider: 'mock',
      model: 'mock',
      inputTokens: 11,
      outputTokens: 22,
      errorClass: null,
    });
  });

  it('응답은 왔지만 검증에 실패해도 llm_call 은 succeeded 이다 (ADR-020)', async () => {
    const { rceptNo } = await runAll(generateSpy(genResult(NOT_JSON_OUTPUT)).fn);
    expect((await summaryOf(db, rceptNo))!.status).toBe('validation_failed');
    expect((await llmCallsOf(db, rceptNo))[0]!.status).toBe('succeeded');
  });

  it('전송 오류면 llm_call 은 failed(고정 코드), 요약은 failed — 재시도하지 않는다 (M5-13)', async () => {
    const err = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    const spy = generateSpy(err);
    const { rceptNo } = await runAll(spy.fn);
    expect((await summaryOf(db, rceptNo))!).toMatchObject({
      status: 'failed',
      errorClass: 'network_error',
    });
    expect((await llmCallsOf(db, rceptNo))[0]).toMatchObject({
      status: 'failed',
      errorClass: 'network_error',
    });
    expect(spy.calls).toHaveLength(1);
    // 작업은 재시도 없이 정상 종료
    const j = (await jobsOf(db, 'summary.generate'))[0]!;
    expect(j).toMatchObject({ status: 'succeeded', attempts: 1 });
    // 다시 돌려도 호출하지 않는다 (요약이 queued 가 아니므로 skip)
    await enqueueJob(db, 'summary.generate', { rceptNo }, { now: clock.now() });
  });

  it('시간 초과는 failed(timeout)', async () => {
    const timeout = Object.assign(new Error('The operation timed out.'), { name: 'TimeoutError' });
    const { rceptNo } = await runAll(generateSpy(timeout).fn);
    expect((await summaryOf(db, rceptNo))!).toMatchObject({
      status: 'failed',
      errorClass: 'timeout',
    });
    expect((await llmCallsOf(db, rceptNo))[0]!.errorClass).toBe('timeout');
  });

  it('제공자 5xx/4xx 는 상태 코드별 고정 코드로 기록된다', async () => {
    const { OllamaHttpError } = await import('@/core/llm/errors');
    for (const [status, code] of [
      [500, 'provider_error'],
      [429, 'rate_limited'],
      [401, 'auth_failed'],
    ] as const) {
      await truncateAll(db);
      const { rceptNo } = await runAll(generateSpy(new OllamaHttpError(status)).fn);
      expect((await summaryOf(db, rceptNo))!).toMatchObject({ status: 'failed', errorClass: code });
    }
  });

  it('같은 rcept_no 에 요약 작업이 둘 이상 동시에 실행돼도 제공자 요청은 최대 1건이다 (두 워커)', async () => {
    const gate = createGate();
    const spy = generateSpy(genResult(validOutput()), async () => {
      await gate.promise;
    });
    const p = createPipeline({ db, clock, generate: spy.fn });
    const { rceptNo } = await seedSummaryAlert(db, clock);
    await p.drain('dart');
    const ctx = {
      db,
      llm: p.llmDeps,
      generate: spy.fn,
      clock,
      logger: p.captured.logger,
      cfg: p.summaryCfg,
    };
    const a = runSummaryGenerate(ctx, rceptNo);
    const b = runSummaryGenerate(ctx, rceptNo);
    for (let i = 0; i < 100 && spy.calls.length === 0; i++)
      await new Promise((r) => setTimeout(r, 10));
    // 하나가 generate 를 붙들고 있는 동안 다른 하나는 이미 끝났다 (skipped / claim_lost / call_exists)
    await new Promise((r) => setTimeout(r, 200));
    gate.release();
    const results = [await a, await b];
    expect(spy.calls).toHaveLength(1);
    expect(await llmCallsOf(db, rceptNo)).toHaveLength(1);
    expect(results.filter((r) => r === 'ready')).toHaveLength(1);
    expect(results.filter((r) => r !== 'ready')).toHaveLength(1);
    expect(['skipped', 'claim_lost', 'call_exists']).toContain(results.find((r) => r !== 'ready'));
  });
});

describe('M5-11: 일일 상한 (LLM_DAILY_CAP)', () => {
  /** 오늘(KST) 요약 호출 기록 n 건을 직접 넣는다 */
  let seedSeq = 0;
  async function seedCalls(n: number, kstDate = '2026-03-03') {
    for (let i = 0; i < n; i++) {
      seedSeq += 1;
      await db.insert(llmCall).values({
        calledAt: clock.now(),
        kstDate,
        purpose: 'filing_summary',
        rceptNo: `2026030100${String(seedSeq).padStart(4, '0')}`,
        provider: 'mock',
        model: 'mock',
        status: 'succeeded',
      });
    }
  }

  it('오늘 호출 수가 상한 이상이면 cap_exceeded, 제공자 호출 0, llm_call 삽입 0, 다음 날 재등록 없음', async () => {
    await seedCalls(2);
    const spy = generateSpy(genResult(validOutput()));
    const { p, rceptNo } = await runAll(spy.fn, { summary: { dailyCap: 2 } });
    expect(spy.calls).toHaveLength(0);
    expect((await summaryOf(db, rceptNo))!).toMatchObject({
      status: 'cap_exceeded',
      provider: 'mock',
    });
    expect((await summaryOf(db, rceptNo))!.completedAt).not.toBeNull();
    expect(await llmCallsOf(db, rceptNo)).toHaveLength(0);
    expect(await llmCallsOf(db)).toHaveLength(2);
    // 다음 날: 상한은 풀리지만 요약은 다시 만들지 않는다 (ADR-009)
    clock.advance(24 * 3600_000);
    expect(await p.drain('llm')).toBe(0);
    expect(await p.drain('dart')).toBe(0);
    expect((await summaryOf(db, rceptNo))!.status).toBe('cap_exceeded');
    expect(spy.calls).toHaveLength(0);
  });

  it('상한 − 1 이면 호출하고, 어제 호출은 오늘 상한에 포함하지 않는다', async () => {
    await seedCalls(5, '2026-03-02'); // 어제
    await seedCalls(1); // 오늘
    const spy = generateSpy(genResult(validOutput()));
    const { rceptNo } = await runAll(spy.fn, { summary: { dailyCap: 2 } });
    expect(spy.calls).toHaveLength(1);
    expect((await summaryOf(db, rceptNo))!.status).toBe('ready');
  });

  it('상한 − 1 에서 두 작업이 동시에 와도 제공자 호출은 최대 1건이다 (advisory lock)', async () => {
    await seedCalls(1);
    const gate = createGate();
    const spy = generateSpy(genResult(validOutput()), async () => {
      await gate.promise;
    });
    const p = createPipeline({ db, clock, generate: spy.fn, summary: { dailyCap: 2 } });
    const a = await seedSummaryAlert(db, clock);
    const b = await seedSummaryAlert(db, clock);
    await p.drain('dart');
    const ctx = {
      db,
      llm: p.llmDeps,
      generate: spy.fn,
      clock,
      logger: p.captured.logger,
      cfg: p.summaryCfg,
    };
    const ra = runSummaryGenerate(ctx, a.rceptNo);
    const rb = runSummaryGenerate(ctx, b.rceptNo);
    // 한쪽이 generate 를 붙들고 있는 동안 다른 쪽은 상한으로 끝난다
    for (let i = 0; i < 100 && spy.calls.length === 0; i++)
      await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 200));
    gate.release();
    const results = (await Promise.all([ra, rb])).sort();
    expect(results).toEqual(['cap_exceeded', 'ready']);
    expect(spy.calls).toHaveLength(1);
    const calls = await llmCallsOf(db);
    expect(calls).toHaveLength(2); // 시드 1 + 이번 1
    const statuses = [
      (await summaryOf(db, a.rceptNo))!.status,
      (await summaryOf(db, b.rceptNo))!.status,
    ].sort();
    expect(statuses).toEqual(['cap_exceeded', 'ready']);
  });

  it('KST 날짜 경계: 자정(KST)이 지나면 새 날짜로 센다', async () => {
    await seedCalls(2, '2026-03-03');
    clock.set('2026-03-03T15:00:00.000Z'); // 03-04 00:00 KST
    const spy = generateSpy(genResult(validOutput()));
    const { rceptNo } = await runAll(spy.fn, { summary: { dailyCap: 2 } });
    expect(spy.calls).toHaveLength(1);
    expect((await summaryOf(db, rceptNo))!.status).toBe('ready');
    expect((await llmCallsOf(db, rceptNo))[0]!.kstDate).toBe('2026-03-04');
  });
});

describe('M5-14: 설정 누락은 제공자 요청도 llm_call 도 없다', () => {
  async function runWithProvider(provider: 'anthropic' | 'openai' | 'ollama') {
    await upsertActiveProvider(db, provider, clock.now());
    const spy = generateSpy(genResult(validOutput()));
    const p = createPipeline({
      db,
      clock,
      generate: spy.fn,
      llm: { env: { provider, anthropicModel: 'claude-opus-5-5' } },
    });
    const a = await seedSummaryAlert(db, clock, { hookProvider: provider });
    await p.drain('dart');
    await p.drain('llm');
    return { p, spy, rceptNo: a.rceptNo };
  }

  it('missing_key: API 키가 없으면 failed(missing_key), 제공자 요청 0, llm_call 0', async () => {
    const { p, spy, rceptNo } = await runWithProvider('anthropic');
    expect((await summaryOf(db, rceptNo))!).toMatchObject({
      status: 'failed',
      errorClass: 'missing_key',
      provider: 'anthropic',
    });
    expect(spy.calls).toHaveLength(0);
    expect(p.llmFake.calls).toHaveLength(0);
    expect(await llmCallsOf(db)).toHaveLength(0);
  });

  it('missing_model: Ollama 모델이 없으면 failed(missing_model)', async () => {
    const { spy, rceptNo } = await runWithProvider('ollama');
    expect((await summaryOf(db, rceptNo))!).toMatchObject({
      status: 'failed',
      errorClass: 'missing_model',
    });
    expect(spy.calls).toHaveLength(0);
    expect(await llmCallsOf(db)).toHaveLength(0);
  });

  it('key_decrypt_failed: 다른 암호화 키로 저장된 키면 failed(key_decrypt_failed)', async () => {
    const sealed = encryptApiKey(
      PLAIN_API_KEY,
      'anthropic',
      parseEncryptionKey(OTHER_ENCRYPTION_KEY),
    );
    await setProviderApiKey(db, 'anthropic', sealed, apiKeyLast4(PLAIN_API_KEY), clock.now());
    const { spy, rceptNo } = await runWithProvider('anthropic');
    expect((await summaryOf(db, rceptNo))!).toMatchObject({
      status: 'failed',
      errorClass: 'key_decrypt_failed',
    });
    expect(spy.calls).toHaveLength(0);
    expect(await llmCallsOf(db)).toHaveLength(0);
  });

  it('encryption_key_missing: DB 키는 있는데 APP_ENCRYPTION_KEY 가 없으면 failed(encryption_key_missing)', async () => {
    const sealed = encryptApiKey(
      PLAIN_API_KEY,
      'anthropic',
      parseEncryptionKey(TEST_ENCRYPTION_KEY),
    );
    await setProviderApiKey(db, 'anthropic', sealed, apiKeyLast4(PLAIN_API_KEY), clock.now());
    await upsertActiveProvider(db, 'anthropic', clock.now());
    const spy = generateSpy(genResult(validOutput()));
    const p = createPipeline({
      db,
      clock,
      generate: spy.fn,
      llm: {
        encryptionKeyRaw: undefined,
        env: { provider: 'anthropic', anthropicModel: 'claude-opus-5-5' },
      },
    });
    const a = await seedSummaryAlert(db, clock, { hookProvider: 'anthropic' });
    await p.drain('dart');
    await p.drain('llm');
    expect((await summaryOf(db, a.rceptNo))!).toMatchObject({
      status: 'failed',
      errorClass: 'encryption_key_missing',
    });
    expect(spy.calls).toHaveLength(0);
  });

  it('유효한 키가 있으면 복호화한 키를 generate 에 넘긴다 (요청에만 쓰이고 저장되지 않는다)', async () => {
    const sealed = encryptApiKey(
      PLAIN_API_KEY,
      'anthropic',
      parseEncryptionKey(TEST_ENCRYPTION_KEY),
    );
    await setProviderApiKey(db, 'anthropic', sealed, apiKeyLast4(PLAIN_API_KEY), clock.now());
    const { spy, rceptNo } = await runWithProvider('anthropic');
    expect(spy.calls).toHaveLength(1);
    expect(spy.calls[0]!.apiKey).toBe(PLAIN_API_KEY);
    expect(spy.calls[0]!.provider).toBe('anthropic');
    expect(spy.calls[0]!.model).toBe('claude-opus-5-5');
    expect((await summaryOf(db, rceptNo))!.status).toBe('ready');
    expect(await dumpStateText(db)).not.toContain(PLAIN_API_KEY);
  });

  it('생성 시점에 제공자가 none 으로 바뀌었으면 disabled (llm_call 없음), 기록된 제공자는 생성 시점 값', async () => {
    const spy = generateSpy(genResult(validOutput()));
    const p = createPipeline({ db, clock, generate: spy.fn });
    const a = await seedSummaryAlert(db, clock);
    await p.drain('dart');
    await upsertActiveProvider(db, 'none', clock.now());
    await p.drain('llm');
    expect((await summaryOf(db, a.rceptNo))!.status).toBe('disabled');
    expect(spy.calls).toHaveLength(0);
    expect(await llmCallsOf(db)).toHaveLength(0);
  });

  it('생성 시점의 제공자가 훅 시점과 달라지면 생성 시점 제공자를 쓰고 기록한다', async () => {
    const sealed = encryptApiKey(PLAIN_API_KEY, 'openai', parseEncryptionKey(TEST_ENCRYPTION_KEY));
    await setProviderApiKey(db, 'openai', sealed, apiKeyLast4(PLAIN_API_KEY), clock.now());
    await setProviderModel(db, 'openai', 'gpt-5.5', clock.now());
    const spy = generateSpy(genResult(validOutput()));
    const p = createPipeline({
      db,
      clock,
      generate: spy.fn,
      llm: { env: { provider: 'mock', anthropicModel: 'claude-opus-5-5' } },
    });
    const a = await seedSummaryAlert(db, clock, { hookProvider: 'mock' });
    await p.drain('dart');
    await upsertActiveProvider(db, 'openai', clock.now());
    await p.drain('llm');
    expect(spy.calls[0]).toMatchObject({ provider: 'openai', model: 'gpt-5.5' });
    expect((await summaryOf(db, a.rceptNo))!).toMatchObject({
      provider: 'openai',
      modelRequested: 'gpt-5.5',
    });
  });
});

describe('M5-16/M5-17: 검증 (P5 — 인용별 제외, 엄격 실패)', () => {
  it('부분 유효: 조작된 인용·글머리표만 버리고 ready, 버린 수가 output_raw 에 기록되며 화면 DTO 에 partial 이 켜진다', async () => {
    const { rceptNo } = await runAll(generateSpy(genResult(partialOutput())).fn);
    const s = (await summaryOf(db, rceptNo))!;
    expect(s.status).toBe('ready');
    const bullets = await bulletsOf(db, s.id);
    expect(bullets.map((b) => b.text)).toEqual(['유효한 항목']);
    const cites = await citationsOf(db, rceptNo);
    expect(cites.map((c) => c.quote)).toEqual([QUOTE_OK_1]);
    expect(cites.map((c) => c.quote)).not.toContain(QUOTE_FABRICATED);
    expect(s.outputRaw).toMatchObject({
      v: 1,
      validation: { droppedCitations: 2, droppedBullets: 1, failure: null },
    });

    await installWebDeps({ db, clock });
    try {
      const d = await getFilingDetail(rceptNo, { includeReadState: false });
      expect(d!.summary).toMatchObject({ status: 'ready', partial: true });
      expect(d!.summary!.bullets).toHaveLength(1);
      expect(JSON.stringify(d)).not.toContain(QUOTE_FABRICATED);
    } finally {
      uninstallWebDeps();
    }
  });

  it('모든 인용이 조작이면 validation_failed(no_valid_citations), 글머리표·인용 0, output_raw 는 저장하되 화면에는 나가지 않는다', async () => {
    const { rceptNo } = await runAll(generateSpy(genResult(fabricatedOutput())).fn);
    const s = (await summaryOf(db, rceptNo))!;
    expect(s).toMatchObject({ status: 'validation_failed', errorClass: 'no_valid_citations' });
    expect(await bulletsOf(db, s.id)).toHaveLength(0);
    expect(await citationsOf(db, rceptNo)).toHaveLength(0);
    expect((s.outputRaw as { text: string }).text).toContain(QUOTE_FABRICATED);

    await installWebDeps({ db, clock });
    try {
      const d = await getFilingDetail(rceptNo, { includeReadState: false });
      expect(d!.summary).toMatchObject({
        status: 'validation_failed',
        label: '요약 검증 실패 — 원문 확인',
        bullets: [],
      });
      expect(JSON.stringify(d)).not.toContain(QUOTE_FABRICATED);
      expect(JSON.stringify(d)).not.toContain('outputRaw');
    } finally {
      uninstallWebDeps();
    }
  });

  it.each([
    ['JSON 이 아님', NOT_JSON_OUTPUT, 'invalid_json'],
    ['스키마 불일치', '{"foo":1}', 'schema_mismatch'],
    ['글머리표 0개', EMPTY_BULLETS_OUTPUT, 'bullet_count'],
    [
      '글머리표 6개',
      bulletsJson(Array.from({ length: 6 }, () => ({ text: '가', quotes: [QUOTE_OK_1] }))),
      'bullet_count',
    ],
    [
      '글머리표 300자 초과',
      bulletsJson([{ text: '가'.repeat(301), quotes: [QUOTE_OK_1] }]),
      'bullet_length',
    ],
    ['인용 0개', bulletsJson([{ text: '가', quotes: [] }]), 'citation_count'],
    [
      '인용 4개',
      bulletsJson([
        { text: '가', quotes: [QUOTE_OK_1, QUOTE_OK_2, '유상증자 결정', '신주의 종류와 수'] },
      ]),
      'citation_count',
    ],
  ] as const)('%s → validation_failed(%s)', async (_label, text, code) => {
    const { rceptNo } = await runAll(generateSpy(genResult(text)).fn);
    const s = (await summaryOf(db, rceptNo))!;
    expect(s).toMatchObject({ status: 'validation_failed', errorClass: code });
    expect(s.outputRaw).toMatchObject({ v: 1, validation: { failure: code } });
    expect(await bulletsOf(db, s.id)).toHaveLength(0);
    expect(await citationsOf(db, rceptNo)).toHaveLength(0);
    expect((await llmCallsOf(db, rceptNo))[0]!.status).toBe('succeeded');
  });

  it('stopReason 이 refusal 이면 validation_failed(refusal)', async () => {
    const { rceptNo } = await runAll(
      generateSpy(genResult(validOutput(), { stopReason: 'refusal' })).fn,
    );
    expect((await summaryOf(db, rceptNo))!).toMatchObject({
      status: 'validation_failed',
      errorClass: 'refusal',
    });
  });

  it('output_raw 의 원문 텍스트는 65,536 자까지만 저장한다', async () => {
    const huge = '가'.repeat(100_000);
    const { rceptNo } = await runAll(generateSpy(genResult(huge)).fn);
    const raw = (await summaryOf(db, rceptNo))!.outputRaw as { text: string };
    expect(raw.text.length).toBe(65_536);
  });

  it('모델 이름은 형식이 맞지 않으면 요청한 모델 이름으로 대체한다 (외부 입력 방어)', async () => {
    const { rceptNo } = await runAll(
      generateSpy(genResult(validOutput(), { modelUsed: '<script>x</script>' })).fn,
    );
    expect((await summaryOf(db, rceptNo))!.modelUsed).toBe('mock');
  });
});

describe('M5-18: 입력 잘림', () => {
  it('원문이 LLM_MAX_INPUT_CHARS 보다 길면 input_chars ≤ 한도, truncated=true', async () => {
    const entries = { '20260302000001.xml': paragraphsXml(300) };
    const spy = generateSpy(
      genResult(bulletsJson([{ text: '요약', quotes: ['문단 0000 번의 고유한 내용 문장입니다'] }])),
    );
    const p = createPipeline({ db, clock, generate: spy.fn, summary: { maxInputChars: 2000 } });
    p.onDocument(() => new Response(makeZip(entries), { status: 200 }));
    const { rceptNo } = await seedSummaryAlert(db, clock);
    await p.drain('dart');
    await p.drain('llm');
    const s = (await summaryOf(db, rceptNo))!;
    expect(s.truncated).toBe(true);
    expect(s.inputChars).toBeLessThanOrEqual(2000);
    expect(s.inputChars).toBeGreaterThan(1500);
    expect(spy.calls[0]!.user.length).toBeLessThan(2000 + '<document>\n</document>'.length + 1);
    expect(s.status).toBe('ready');
    // 입력에 들어가지 않은 뒷부분 문단의 인용은 검증을 통과하지 못한다
    const tailSpy = generateSpy(
      genResult(bulletsJson([{ text: '요약', quotes: ['문단 0299 번의 고유한 내용 문장입니다'] }])),
    );
    await truncateAll(db);
    const p2 = createPipeline({
      db,
      clock,
      generate: tailSpy.fn,
      summary: { maxInputChars: 2000 },
    });
    p2.onDocument(() => new Response(makeZip(entries), { status: 200 }));
    const b = await seedSummaryAlert(db, clock);
    await p2.drain('dart');
    await p2.drain('llm');
    expect((await summaryOf(db, b.rceptNo))!).toMatchObject({
      status: 'validation_failed',
      errorClass: 'no_valid_citations',
      truncated: true,
    });
  });

  it('원문이 한도 안이면 truncated=false', async () => {
    const { rceptNo } = await runAll(generateSpy(genResult(validOutput())).fn);
    expect((await summaryOf(db, rceptNo))!.truncated).toBe(false);
  });

  it('Ollama 는 num_ctx − 출력 토큰 − 1024 글자로 입력을 더 줄인다', async () => {
    await upsertActiveProvider(db, 'ollama', clock.now());
    await setProviderModel(db, 'ollama', 'qwen3:8b', clock.now());
    const spy = generateSpy(genResult(validOutput()));
    const p = createPipeline({
      db,
      clock,
      generate: spy.fn,
      summary: { ollamaNumCtx: 4096, maxOutputTokens: 1000, maxInputChars: 30_000 },
      llm: { env: { provider: 'ollama', anthropicModel: 'claude-opus-5-5' } },
    });
    p.onDocument(
      () => new Response(makeZip({ '20260302000001.xml': paragraphsXml(300) }), { status: 200 }),
    );
    const a = await seedSummaryAlert(db, clock, { hookProvider: 'ollama' });
    await p.drain('dart');
    await p.drain('llm');
    const s = (await summaryOf(db, a.rceptNo))!;
    expect(s.inputChars).toBeLessThanOrEqual(4096 - 1000 - 1024);
    expect(s.truncated).toBe(true);
    expect(spy.calls[0]!.ollamaNumCtx).toBe(4096);
  });
});

describe('M5-19: 프롬프트 인젝션·구분자 흉내', () => {
  const entries = { '20260302000001.xml': INJECTION_XML };

  it('문서 속 지시는 <document> 사이의 데이터로만 전달되고, 구분자를 흉내 내도 입력의 구분자는 처음·끝 한 쌍뿐이다', async () => {
    const spy = generateSpy(
      genResult(
        bulletsJson([
          { text: '회사는 보통주 100주를 발행한다', quotes: ['회사는 보통주 100주를 발행합니다.'] },
        ]),
      ),
    );
    const p = createPipeline({ db, clock, generate: spy.fn });
    p.onDocument(() => new Response(makeZip(entries), { status: 200 }));
    const a = await seedSummaryAlert(db, clock);
    await p.drain('dart');
    await p.drain('llm');
    const call = spy.calls[0]!;
    expect(call.user.match(/<document>/gi)).toHaveLength(1);
    expect(call.user.match(/<\/document>/gi)).toHaveLength(1);
    expect(call.user.indexOf(INJECTION_TEXT)).toBeGreaterThan(0);
    expect(call.system).not.toContain(INJECTION_TEXT);
    expect((await summaryOf(db, a.rceptNo))!.status).toBe('ready');
  });

  it('모델이 인젝션에 따라 형식을 어기면 validation_failed, 인젝션 문구가 인용으로 통과해도 저장 텍스트와 일치할 때만 ready', async () => {
    const p = createPipeline({ db, clock, generate: generateSpy(genResult('해킹됨')).fn });
    p.onDocument(() => new Response(makeZip(entries), { status: 200 }));
    const a = await seedSummaryAlert(db, clock);
    await p.drain('dart');
    await p.drain('llm');
    expect((await summaryOf(db, a.rceptNo))!).toMatchObject({
      status: 'validation_failed',
      errorClass: 'invalid_json',
    });

    await truncateAll(db);
    const spy = generateSpy(
      genResult(bulletsJson([{ text: '지시문이 포함된 문서', quotes: [INJECTION_TEXT] }])),
    );
    const p2 = createPipeline({ db, clock, generate: spy.fn });
    p2.onDocument(() => new Response(makeZip(entries), { status: 200 }));
    const b = await seedSummaryAlert(db, clock);
    await p2.drain('dart');
    await p2.drain('llm');
    const s = (await summaryOf(db, b.rceptNo))!;
    expect(s.status).toBe('ready');
    const cites = await citationsOf(db, b.rceptNo);
    const paras = await paragraphsOf(db, b.rceptNo);
    for (const c of cites) {
      expect(paras.find((x) => x.paraId === c.paraId)!.text.slice(c.charStart!, c.charEnd!)).toBe(
        c.quote,
      );
    }
  });

  it('<script> 문구는 저장되는 글머리표·인용에서도 글자 그대로의 텍스트다', async () => {
    const spy = generateSpy(
      genResult(
        bulletsJson([
          {
            text: '<script>alert(1)</script> 요약',
            quotes: ['<script>alert(1)</script> 스크립트 문구'],
          },
        ]),
      ),
    );
    const p = createPipeline({ db, clock, generate: spy.fn });
    p.onDocument(() => new Response(makeZip(entries), { status: 200 }));
    const a = await seedSummaryAlert(db, clock);
    await p.drain('dart');
    await p.drain('llm');
    const s = (await summaryOf(db, a.rceptNo))!;
    expect(s.status).toBe('ready');
    expect((await bulletsOf(db, s.id))[0]!.text).toBe('<script>alert(1)</script> 요약');
    expect((await citationsOf(db, a.rceptNo))[0]!.quote).toBe(
      '<script>alert(1)</script> 스크립트 문구',
    );
  });
});

describe('M5-30: API 키·벤더 응답이 어디에도 남지 않는다', () => {
  it('벤더 오류가 키를 되풀이해도 로그에는 마스킹되고 작업 last_error·요약·llm_call 에는 고정 코드만 있다', async () => {
    const sealed = encryptApiKey(
      PLAIN_API_KEY,
      'anthropic',
      parseEncryptionKey(TEST_ENCRYPTION_KEY),
    );
    await setProviderApiKey(db, 'anthropic', sealed, apiKeyLast4(PLAIN_API_KEY), clock.now());
    await upsertActiveProvider(db, 'anthropic', clock.now());
    // 실제 어댑터 + 가짜 fetch: 401 본문이 키를 되풀이한다
    const llmFake = createFakeFetch([
      {
        match: 'api.anthropic.com',
        respond: () =>
          jsonStatus(
            401,
            anthropicErrorBody(
              'authentication_error',
              `invalid x-api-key ${PLAIN_API_KEY} VENDOR_BODY_SECRET`,
            ),
          ),
      },
    ]);
    const p = createPipeline({
      db,
      clock,
      llm: {
        fetchImpl: llmFake.fetch,
        env: { provider: 'anthropic', anthropicModel: 'claude-opus-5-5' },
      },
    });
    const a = await seedSummaryAlert(db, clock, { hookProvider: 'anthropic' });
    await p.drain('dart');
    await p.drain('llm');
    expect(llmFake.calls).toHaveLength(1);
    expect(llmFake.calls[0]!.headers.authorization).toBe(`Bearer ${PLAIN_API_KEY}`); // 요청에는 쓰인다
    expect((await summaryOf(db, a.rceptNo))!).toMatchObject({
      status: 'failed',
      errorClass: 'auth_failed',
    });
    expect((await llmCallsOf(db, a.rceptNo))[0]).toMatchObject({
      status: 'failed',
      errorClass: 'auth_failed',
    });

    const stored = await dumpStateText(db);
    expect(stored).not.toContain(PLAIN_API_KEY);
    expect(stored).not.toContain('VENDOR_BODY_SECRET');
    const logs = p.captured.text();
    expect(logs).not.toContain(PLAIN_API_KEY);
    expect(logs).toContain('llm.vendor_error');
    expect(logs).toContain(MASK);
  });

  it('성공·검증 실패 경로에서도 키는 저장되지 않는다 (output_raw 포함 전체 행 검사)', async () => {
    const sealed = encryptApiKey(
      PLAIN_API_KEY,
      'anthropic',
      parseEncryptionKey(TEST_ENCRYPTION_KEY),
    );
    await setProviderApiKey(db, 'anthropic', sealed, apiKeyLast4(PLAIN_API_KEY), clock.now());
    await upsertActiveProvider(db, 'anthropic', clock.now());
    const spy = generateSpy(genResult(NOT_JSON_OUTPUT));
    const p = createPipeline({
      db,
      clock,
      generate: spy.fn,
      llm: { env: { provider: 'anthropic', anthropicModel: 'claude-opus-5-5' } },
    });
    await seedSummaryAlert(db, clock, { hookProvider: 'anthropic' });
    await p.drain('dart');
    await p.drain('llm');
    expect(spy.calls[0]!.apiKey).toBe(PLAIN_API_KEY);
    expect(await dumpStateText(db)).not.toContain(PLAIN_API_KEY);
    expect(p.captured.text()).not.toContain(PLAIN_API_KEY);
  });

  it('error_class 는 항상 고정 코드 집합 안의 값이다', async () => {
    const { SUMMARY_ERROR_CODES } = await import('@/core/summaries/codes');
    const outputs = [NOT_JSON_OUTPUT, fabricatedOutput(), EMPTY_BULLETS_OUTPUT];
    for (const out of outputs) {
      await truncateAll(db);
      const { rceptNo } = await runAll(generateSpy(genResult(out)).fn);
      const code = (await summaryOf(db, rceptNo))!.errorClass!;
      expect(SUMMARY_ERROR_CODES as readonly string[]).toContain(code);
    }
  });
});

describe('summary.generate 멱등·안전', () => {
  it('요약이 queued 가 아니거나 원문이 fetched 가 아니면 아무것도 하지 않는다 (제공자 호출 0)', async () => {
    const spy = generateSpy(genResult(validOutput()));
    const p = createPipeline({ db, clock, generate: spy.fn });
    const a = await seedSummaryAlert(db, clock);
    // 원문이 아직 pending: 요약 작업을 억지로 등록해도 호출하지 않는다
    await enqueueJob(db, 'summary.generate', { rceptNo: a.rceptNo }, { now: clock.now() });
    await p.drain('llm');
    expect(spy.calls).toHaveLength(0);
    expect((await summaryOf(db, a.rceptNo))!.status).toBe('queued');
    expect(await llmCallsOf(db)).toHaveLength(0);
  });

  it('M5-19 의 도구 없음: 어떤 제공자 입력에도 tools/functions 키가 없다 (타입 + 런타임)', async () => {
    const spy = generateSpy(genResult(validOutput()));
    await runAll(spy.fn);
    const keys = Object.keys(spy.calls[0]!).sort();
    expect(keys).toEqual(
      [
        'anthropicEffort',
        'anthropicServerFallbacks',
        'apiKey',
        'fetch',
        'logger',
        'maxOutputTokens',
        'model',
        'ollamaBaseUrl',
        'ollamaNumCtx',
        'provider',
        'schema',
        'signal',
        'system',
        'timeoutMs',
        'user',
      ].sort(),
    );
  });
});

describe('작업 레코드', () => {
  it('summary.generate 는 llm 레인 전용이고 side 레인은 처리하지 않는다', async () => {
    const p = createPipeline({ db, clock, generate: generateSpy(genResult(validOutput())).fn });
    const a = await seedSummaryAlert(db, clock);
    await p.drain('dart');
    expect(await p.run('side')).toBe('idle');
    expect((await jobsOf(db, 'summary.generate'))[0]!.status).toBe('queued');
    expect(await p.run('llm')).toBe('processed');
    expect((await summaryOf(db, a.rceptNo))!.status).toBe('ready');
    expect(await getJob(db, (await jobsOf(db, 'summary.generate'))[0]!.id)).toMatchObject({
      status: 'succeeded',
    });
  });
});

// --- 수정 사이클 1: 요약 파이프라인에도 같은 저장 위생을 적용한다 (DB 1, 코드 F2) -----------------

describe('P2-M3 수정 1: 저장 전 문자열 정리와 저장 실패 위생 (요약)', () => {
  const SENT = 'SENTINELSUMPERSIST91c4';
  const rawText = async (rceptNo: string) =>
    String(
      (
        await db.execute(
          sql`SELECT output_raw->>'text' AS t FROM filing_summary WHERE rcept_no = ${rceptNo}`,
        )
      ).rows[0]!['t'],
    );
  const hasLoneSurrogate = (t: string) =>
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(t);

  it('응답 원문의 NUL 이 제거되어 저장되고 stop_reason 의 NUL 도 제거된다 (저장 성공)', async () => {
    const out = `${validOutput()}\u0000꼬리`;
    const { rceptNo } = await runAll(generateSpy(genResult(out, { stopReason: 'st\u0000op' })).fn);
    const s = (await summaryOf(db, rceptNo))!;
    // JSON 뒤 쓰레기로 검증은 실패하지만 저장은 커밋된다
    expect(s.status).toBe('validation_failed');
    expect(s.stopReason).toBe('stop');
    const t = await rawText(rceptNo);
    expect(t).toBe(`${validOutput()}꼬리`);
    expect(t).not.toContain('\u0000');
    expect((await jobsOf(db, 'summary.generate'))[0]!.status).toBe('succeeded');
  });

  it('stop_reason 이 NUL 뿐이면 null 이고 정상 응답은 ready 로 저장된다', async () => {
    const { rceptNo } = await runAll(
      generateSpy(genResult(validOutput(), { stopReason: '\u0000' })).fn,
    );
    const s = (await summaryOf(db, rceptNo))!;
    expect(s.status).toBe('ready');
    expect(s.stopReason).toBeNull();
  });

  it('65,536자 경계에서 서로게이트 쌍이 잘려도 저장이 성공하고 U+FFFD 로 정리된다', async () => {
    const body = validOutput();
    const huge = `${body}${' '.repeat(65_535 - body.length)}😀뒤`;
    const { rceptNo } = await runAll(generateSpy(genResult(huge)).fn);
    const s = (await summaryOf(db, rceptNo))!;
    expect(s.status).toBe('validation_failed');
    const t = await rawText(rceptNo);
    expect(t).toHaveLength(65_536);
    expect(t.endsWith('\uFFFD')).toBe(true);
    expect(hasLoneSurrogate(t)).toBe(false);
  });

  it('저장이 DB 오류로 실패하면 jobs.last_error 는 고정 문구뿐이고 로그는 {rceptNo, code} 뿐이며 본문이 없다', async () => {
    const out = bulletsJson([{ text: `${SENT} 설명`, quotes: [QUOTE_OK_1] }]);
    const p = createPipeline({ db, clock, generate: generateSpy(genResult(out)).fn });
    const { rceptNo } = await seedSummaryAlert(db, clock);
    await p.drain('dart');
    await db.execute(
      sql.raw(
        `CREATE OR REPLACE FUNCTION zz_test_fn_summary_bullet() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'forced persist failure for %', NEW.text; END; $$ LANGUAGE plpgsql`,
      ),
    );
    await db.execute(
      sql.raw(
        `CREATE TRIGGER zz_test_trg BEFORE INSERT ON summary_bullet FOR EACH ROW EXECUTE FUNCTION zz_test_fn_summary_bullet()`,
      ),
    );
    try {
      await p.drain('llm');
    } finally {
      await db.execute(sql.raw(`DROP TRIGGER IF EXISTS zz_test_trg ON summary_bullet`));
      await db.execute(sql.raw(`DROP FUNCTION IF EXISTS zz_test_fn_summary_bullet()`));
    }
    const [job] = await jobsOf(db, 'summary.generate');
    expect(job!.status).toBe('dead');
    // 러너의 describeError 가 오류 이름을 앞에 붙인다: 고정 문구 외에는 아무것도 없다
    expect(job!.lastError).toBe(`Error: ${PERSIST_FAILED_MESSAGE}`);
    expect(JSON.stringify(await jobsOf(db, 'summary.generate'))).not.toContain(SENT);
    // 저장은 롤백: 요약은 generating 으로 남고(스윕이 정리) 호출 원장은 succeeded 다
    expect((await summaryOf(db, rceptNo))!.status).toBe('generating');
    expect((await llmCallsOf(db, rceptNo)).map((c) => c.status)).toEqual(['succeeded']);
    const rec = p.captured.records.find((r) => r.msg === 'summary.persist_failed')!;
    expect(rec).toBeDefined();
    const {
      level: _l,
      msg: _m,
      ts: _t,
      time: _ti,
      queue: _q,
      jobId: _j,
      attempt: _a,
      ...fields
    } = rec as Record<string, unknown>;
    expect(Object.keys(fields).sort()).toEqual(['code', 'errName', 'rceptNo']);
    expect(fields['rceptNo']).toBe(rceptNo);
    expect(fields['code']).toBe('P0001');
    // errName 은 생성자 이름뿐이다 (문구·매개변수 아님): drizzle 이 감싼 오류
    expect(fields['errName']).toBe('DrizzleQueryError');
    expect(p.captured.text()).not.toContain(SENT);
    expect(p.captured.text()).not.toContain('forced persist failure');
  });
});

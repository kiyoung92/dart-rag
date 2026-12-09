// M4-2..M4-5, M4-7..M4-9 (AC33): notify.slack 핸들러의 at-most-once 상태 기계 + 스테일 전송 정리(sweep)
// - 실제 processNextJob + 테스트 DB + 가짜 fetch/시계 (실제 네트워크·Slack 호출 없음)
// - 보내는 것은 pending 행뿐이고, sending 커밋 뒤에만 POST 한다. 결과가 불명확하면 unknown 으로 두고 다시 보내지 않는다.
import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { reapExpiredLeases } from '@/core/jobs/queue';
import {
  SlackPacerAbortedError,
  createSlackPacer,
  type SlackPacer,
} from '@/core/notifications/pacer';
import {
  SLACK_RETRY_BASE_MS,
  SLACK_RETRY_MAX_MS,
  SLACK_STALE_DELIVERY_MS,
  deliverSlackAlert,
  slackAttemptBudget,
  slackRetryDelayMs,
  sweepStaleSlackDeliveries,
} from '@/core/notifications/slack-delivery';
import { alert, notificationDelivery } from '@/db/schema/alerts';
import { corp } from '@/db/schema/master';
import { jobs, systemState } from '@/db/schema/ops';
import { createFakeClock, createFakeSleep } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import {
  APP_BASE,
  LAST_ERROR_CODE_RE,
  SLACK_STYLE_URL,
  WEBHOOK_SECRET_TOKEN,
  WEBHOOK_URL,
  createSlackHarness,
  deliveryOf,
  enqueueSlackJob,
  seedAlert,
  seedAlertWithOutbox,
  seedDelivery,
  slackJobs,
} from '../../support/slack';

const { db, close } = createTestDb();
const clock = createFakeClock('2026-03-02T01:00:00.000Z');
const SEC = 1000;
const MIN = 60 * SEC;

beforeEach(async () => {
  clock.set('2026-03-02T01:00:00.000Z');
  await truncateAll(db);
});
afterAll(async () => close());

const ok = () => new Response('ok', { status: 200 });
const status = (code: number, body = '', headers: Record<string, string> = {}) =>
  new Response(body, { status: code, headers });
const connectError = (code: string) =>
  new TypeError('fetch failed', { cause: Object.assign(new Error('connect failed'), { code }) });

/** 알림 1건 + 아웃박스(전송 행 + 작업)를 만들고 하네스를 돌려준다 */
async function setup(
  opts: {
    routes?: Parameters<typeof createSlackHarness>[0]['routes'];
    maxRetries?: number;
    webhook?: string | null;
    timeoutMs?: number;
    pacer?: SlackPacer;
    fetchImpl?: typeof fetch;
    seed?: Parameters<typeof seedAlert>[2];
  } = {},
) {
  const maxRetries = opts.maxRetries ?? 3;
  const h = createSlackHarness({
    db,
    clock,
    maxRetries,
    ...(opts.routes ? { routes: opts.routes } : {}),
    ...(opts.webhook !== undefined ? { webhook: opts.webhook } : {}),
    ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    ...(opts.pacer ? { pacer: opts.pacer } : {}),
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
  });
  const seeded = await seedAlertWithOutbox(
    db,
    clock,
    { slackEnabled: true, slackMaxRetries: maxRetries },
    opts.seed ?? {},
  );
  return { h, ...seeded };
}

/**
 * 호출 순서대로 소비되는 응답 목록 (마지막 항목 반복).
 * 가짜 fetch 는 Response 를 clone() 해서 돌려주는데, clone 된 본문(tee)은 취소가 다른 가지의 소비를 기다려
 * 2xx 응답 본문을 읽지 않고 cancel() 하는 전송 코드가 멈춘다. 실제 fetch 본문은 tee 가 아니므로,
 * 호출마다 새 Response 를 만드는 응답 함수로 바꿔 준다.
 */
const fresh = (r: Response | Error): Response | Error | (() => Promise<Response>) =>
  r instanceof Error
    ? r
    : async () => new Response(await r.clone().text(), { status: r.status, headers: r.headers });
const route = (...responses: Array<Response | Error>) => [
  { match: 'hooks.example.test', respond: responses.map(fresh) },
];

/** abort 신호가 오기 전까지 끝나지 않는 fetch (요청이 나간 뒤 응답이 오지 않는 상황) */
function hangingFetch() {
  let startedResolve!: () => void;
  const started = new Promise<void>((r) => (startedResolve = r));
  let calls = 0;
  const impl: typeof fetch = (_input, init) =>
    new Promise<Response>((_resolve, reject) => {
      calls += 1;
      startedResolve();
      init?.signal?.addEventListener(
        'abort',
        () => reject(init.signal?.reason ?? new Error('abort')),
        {
          once: true,
        },
      );
    });
  return { impl, started, calls: () => calls };
}

describe('M4-3: 2xx → sent (정확히 1회 POST)', () => {
  it('sent + sent_at + attempts=1, POST 는 웹훅 URL 로 1회, 작업은 succeeded', async () => {
    const { h, alertId } = await setup({ routes: route(ok()) });
    expect(await h.runNext()).toBe('processed');

    expect(h.fake.calls).toHaveLength(1);
    expect(h.fake.calls[0]!.url).toBe(WEBHOOK_URL);
    expect(h.fake.calls[0]!.method).toBe('POST');
    expect(h.fake.calls[0]!.headers['content-type']).toBe('application/json');

    const d = await deliveryOf(db, alertId);
    expect(d).toMatchObject({ status: 'sent', attempts: 1, lastError: null });
    expect(d!.sentAt!.getTime()).toBe(clock.now().getTime());
    const [job] = await slackJobs(db);
    expect(job).toMatchObject({ status: 'succeeded', attempts: 1, lastError: null });
  });

  it('보낸 메시지에는 회사명(마스터 우선)·카테고리·보고서명·접수일·DART 링크·앱 상세 링크가 있다', async () => {
    await db
      .insert(corp)
      .values({ corpCode: '00000001', corpName: '마스터회사명', stockCode: '100001' });
    const { h, rceptNo } = await setup({
      routes: route(ok()),
      seed: { corpName: '공시시점회사명', rceptDt: '2026-03-02' },
    });
    await h.runNext();
    const body = JSON.parse(h.fake.calls[0]!.body!) as {
      text: string;
      unfurl_links: boolean;
      unfurl_media: boolean;
    };
    expect(body.unfurl_links).toBe(false);
    expect(body.unfurl_media).toBe(false);
    expect(body.text).toContain('*마스터회사명*');
    expect(body.text).not.toContain('공시시점회사명');
    expect(body.text).toContain('유상증자');
    expect(body.text).toContain('주요사항보고서(유상증자결정)');
    expect(body.text).toContain('접수일 2026-03-02');
    expect(body.text).toContain(
      `<https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${rceptNo}|DART 원문>`,
    );
    expect(body.text).toContain(`<${APP_BASE}/filings/${rceptNo}|상세 보기>`);
    expect(body.text).not.toContain('[정정]');
  });

  it('정정 공시는 "[정정]" 이 붙는다', async () => {
    const { h } = await setup({
      routes: route(ok()),
      seed: { reportNm: '[기재정정]주요사항보고서(유상증자결정)' },
    });
    await h.runNext();
    expect((JSON.parse(h.fake.calls[0]!.body!) as { text: string }).text).toContain('· [정정]');
  });

  it('마스터에 회사가 없으면 공시 시점 회사명을 쓴다', async () => {
    const { h } = await setup({ routes: route(ok()), seed: { corpName: '공시시점회사명' } });
    await h.runNext();
    expect((JSON.parse(h.fake.calls[0]!.body!) as { text: string }).text).toContain(
      '*공시시점회사명*',
    );
  });

  it('재실행: 같은 알림의 작업을 다시 등록해 돌려도 두 번째 POST 는 없다 (noop)', async () => {
    const { h, alertId } = await setup({ routes: route(ok()) });
    await h.runNext();
    expect(h.fake.calls).toHaveLength(1);

    const again = await enqueueSlackJob(db, clock, alertId);
    expect(again.deduped).toBe(false); // 첫 작업이 끝났으므로 새 작업이 등록된다
    expect(await h.runNext()).toBe('processed');
    expect(h.fake.calls).toHaveLength(1);
    expect(await deliveryOf(db, alertId)).toMatchObject({ status: 'sent', attempts: 1 });
  });

  it('활성 작업이 있는 동안 같은 알림의 작업 재등록은 dedupe 로 무시된다 (notify.slack:{id})', async () => {
    const { alertId } = await setup();
    const dup = await enqueueSlackJob(db, clock, alertId);
    expect(dup.deduped).toBe(true);
    const all = await slackJobs(db);
    expect(all).toHaveLength(1);
    expect(all[0]!.dedupeKey).toBe(`notify.slack:${alertId}`);
  });

  it('sent 행에 대해 핸들러를 직접 다시 호출해도 noop 이고 POST 하지 않는다', async () => {
    const { h, alertId } = await setup({ routes: route(ok()) });
    await h.runNext();
    const outcome = await deliverSlackAlert({ db, slack: h.slack }, alertId, {
      signal: new AbortController().signal,
      clock,
      logger: h.captured.logger,
    });
    expect(outcome).toBe('noop');
    expect(h.fake.calls).toHaveLength(1);
  });
});

describe('M4-4: 재시도 가능한 실패와 예산 (1 + SLACK_MAX_RETRIES)', () => {
  it('5xx 반복: 30s → 60s → 120s 백오프로 재시도하고 4번째 POST 뒤 failed/retries_exhausted (POST 4회)', async () => {
    const { h, alertId } = await setup({
      routes: route(status(500), status(500), status(500), status(500), ok()),
      maxRetries: 3,
    });
    expect(slackAttemptBudget(3)).toBe(4);

    const expectedDelays = [30 * SEC, 60 * SEC, 120 * SEC];
    for (let i = 0; i < 3; i++) {
      expect(await h.runNext()).toBe('processed');
      expect(h.fake.calls).toHaveLength(i + 1);
      const d = await deliveryOf(db, alertId);
      expect(d).toMatchObject({ status: 'pending', attempts: i + 1, lastError: 'http_500' });
      const [job] = await slackJobs(db);
      expect(job).toMatchObject({ status: 'queued', attempts: i + 1 });
      expect(job!.runAfter.getTime()).toBe(clock.now().getTime() + expectedDelays[i]!);
      // 대기 시간이 지나기 전에는 실행되지 않는다
      expect(await h.runNext()).toBe('idle');
      clock.advance(expectedDelays[i]!);
    }
    expect(await h.runNext()).toBe('processed');
    expect(h.fake.calls).toHaveLength(4);
    expect(await deliveryOf(db, alertId)).toMatchObject({
      status: 'failed',
      attempts: 4,
      lastError: 'retries_exhausted',
    });
    const [job] = await slackJobs(db);
    expect(job).toMatchObject({ status: 'succeeded', attempts: 4 });
    // 더 이상 실행할 것이 없다
    clock.advance(60 * MIN);
    expect(await h.runNext()).toBe('idle');
    expect(h.fake.calls).toHaveLength(4);
  });

  it('작업의 max_attempts 는 SLACK_MAX_RETRIES + 2 이고, 전송 예산이 먼저 소진된다', async () => {
    const { alertId } = await setup({ maxRetries: 3 });
    const [job] = await slackJobs(db);
    expect(job!.maxAttempts).toBe(5);
    expect(job!.dedupeKey).toBe(`notify.slack:${alertId}`);
  });

  it('재시도 중 성공하면 sent (POST 2회) 이고 last_error 는 지워진다', async () => {
    const { h, alertId } = await setup({ routes: route(status(503), ok()) });
    await h.runNext();
    expect(await deliveryOf(db, alertId)).toMatchObject({
      status: 'pending',
      lastError: 'http_503',
    });
    clock.advance(30 * SEC);
    await h.runNext();
    expect(h.fake.calls).toHaveLength(2);
    expect(await deliveryOf(db, alertId)).toMatchObject({
      status: 'sent',
      attempts: 2,
      lastError: null,
    });
  });

  it('429: Retry-After(초) 를 따르고 백오프보다 길면 그 값, 짧으면 백오프(30s)를 쓴다', async () => {
    const { h, alertId } = await setup({
      routes: route(
        status(429, 'rate_limited', { 'retry-after': '120' }),
        status(429, '', { 'retry-after': '1' }),
        ok(),
      ),
    });
    await h.runNext();
    expect(await deliveryOf(db, alertId)).toMatchObject({
      status: 'pending',
      lastError: 'http_429:rate_limited',
    });
    let [job] = await slackJobs(db);
    expect(job!.runAfter.getTime()).toBe(clock.now().getTime() + 120 * SEC);
    clock.advance(119 * SEC);
    expect(await h.runNext()).toBe('idle');
    clock.advance(1 * SEC);
    await h.runNext();
    // 두 번째 429: Retry-After 1s < 백오프(attempt 2 = 60s) → 60s
    [job] = await slackJobs(db);
    expect(job!.runAfter.getTime()).toBe(clock.now().getTime() + 60 * SEC);
    clock.advance(60 * SEC);
    await h.runNext();
    expect(h.fake.calls).toHaveLength(3);
    expect(await deliveryOf(db, alertId)).toMatchObject({ status: 'sent', attempts: 3 });
  });

  it('429 의 Retry-After 가 아주 커도 10분으로 제한된다', async () => {
    const { h } = await setup({ routes: route(status(429, '', { 'retry-after': '86400' }), ok()) });
    await h.runNext();
    const [job] = await slackJobs(db);
    expect(job!.runAfter.getTime()).toBe(clock.now().getTime() + 10 * MIN);
  });

  it('slackRetryDelayMs: 백오프 30s·2배·최대 10분, Retry-After 와 큰 쪽(최대 10분)', () => {
    expect(SLACK_RETRY_BASE_MS).toBe(30_000);
    expect(SLACK_RETRY_MAX_MS).toBe(600_000);
    expect([1, 2, 3, 4, 5, 6, 7, 8].map((a) => slackRetryDelayMs(a, null))).toEqual([
      30_000, 60_000, 120_000, 240_000, 480_000, 600_000, 600_000, 600_000,
    ]);
    expect(slackRetryDelayMs(1, 90_000)).toBe(90_000);
    expect(slackRetryDelayMs(3, 10_000)).toBe(120_000);
    expect(slackRetryDelayMs(1, 99_999_999)).toBe(600_000);
  });

  it.each([
    'ECONNREFUSED',
    'ENOTFOUND',
    'EAI_AGAIN',
    'UND_ERR_CONNECT_TIMEOUT',
    'CERT_HAS_EXPIRED',
  ])('요청 전 연결 오류 %s 는 재시도하고 다음 시도에서 성공할 수 있다', async (code) => {
    const { h, alertId } = await setup({ routes: route(connectError(code), ok()) });
    await h.runNext();
    expect(await deliveryOf(db, alertId)).toMatchObject({
      status: 'pending',
      attempts: 1,
      lastError: `network:${code}`,
    });
    clock.advance(30 * SEC);
    await h.runNext();
    expect(await deliveryOf(db, alertId)).toMatchObject({ status: 'sent', attempts: 2 });
    expect(h.fake.calls).toHaveLength(2);
  });

  it('리다이렉트(302)는 따라가지 않고(요청 1회) 재시도 대상이다', async () => {
    const { h, alertId } = await setup({
      routes: route(status(302, '', { location: 'https://elsewhere.example.test/x' }), ok()),
    });
    await h.runNext();
    expect(h.fake.calls).toHaveLength(1);
    expect(h.fake.calls.every((c) => !c.url.includes('elsewhere'))).toBe(true);
    expect(await deliveryOf(db, alertId)).toMatchObject({
      status: 'pending',
      lastError: 'http_302',
    });
  });

  it.each([400, 403, 404, 410])('%i 은 영구 실패: failed, POST 1회, 재시도 없음', async (code) => {
    const { h, alertId } = await setup({ routes: route(status(code, 'no_service'), ok()) });
    await h.runNext();
    expect(h.fake.calls).toHaveLength(1);
    expect(await deliveryOf(db, alertId)).toMatchObject({
      status: 'failed',
      attempts: 1,
      lastError: `http_${code}:no_service`,
    });
    const [job] = await slackJobs(db);
    expect(job).toMatchObject({ status: 'succeeded', attempts: 1 });
    clock.advance(60 * MIN);
    expect(await h.runNext()).toBe('idle');
    expect(h.fake.calls).toHaveLength(1);
  });

  it('SLACK_MAX_RETRIES=0: 5xx 여도 POST 는 1회뿐이고 failed/retries_exhausted', async () => {
    const { h, alertId } = await setup({ routes: route(status(500), ok()), maxRetries: 0 });
    const [job] = await slackJobs(db);
    expect(job!.maxAttempts).toBe(2);
    await h.runNext();
    expect(h.fake.calls).toHaveLength(1);
    expect(await deliveryOf(db, alertId)).toMatchObject({
      status: 'failed',
      attempts: 1,
      lastError: 'retries_exhausted',
    });
    clock.advance(60 * MIN);
    expect(await h.runNext()).toBe('idle');
  });

  it('SLACK_MAX_RETRIES=10: 예산은 11회', async () => {
    const { h, alertId } = await setup({ routes: route(status(500)), maxRetries: 10 });
    for (let i = 0; i < 11; i++) {
      expect(await h.runNext(), `시도 ${i + 1}`).toBe('processed');
      clock.advance(10 * MIN);
    }
    expect(h.fake.calls).toHaveLength(11);
    expect(await deliveryOf(db, alertId)).toMatchObject({ status: 'failed', attempts: 11 });
    expect(await h.runNext()).toBe('idle');
  });

  it('pending 인데 이미 예산을 다 쓴 행(attempts >= 1+SLACK_MAX_RETRIES)은 POST 없이 failed/retries_exhausted', async () => {
    const h = createSlackHarness({ db, clock, maxRetries: 3, routes: route(ok()) });
    const { alertId } = await seedAlert(db, clock);
    await seedDelivery(db, alertId, {
      status: 'pending',
      attempts: 4,
      lastError: 'http_500',
      updatedAt: clock.now(),
    });
    await enqueueSlackJob(db, clock, alertId);
    await h.runNext();
    expect(h.fake.calls).toHaveLength(0);
    expect(await deliveryOf(db, alertId)).toMatchObject({
      status: 'failed',
      attempts: 4,
      lastError: 'retries_exhausted',
    });
  });
});

describe('M4-5: 결과 불명은 unknown 으로 두고 다시 보내지 않는다', () => {
  it.each([
    ['ECONNRESET', 'network:ECONNRESET'],
    ['UND_ERR_SOCKET', 'network:UND_ERR_SOCKET'],
    ['UND_ERR_HEADERS_TIMEOUT', 'network:UND_ERR_HEADERS_TIMEOUT'],
    ['ETIMEDOUT', 'network:ETIMEDOUT'],
  ])('연결 끊김 %s → unknown (%s), POST 1회', async (code, lastError) => {
    const { h, alertId } = await setup({ routes: route(connectError(code), ok()) });
    await h.runNext();
    expect(h.fake.calls).toHaveLength(1);
    expect(await deliveryOf(db, alertId)).toMatchObject({
      status: 'unknown',
      attempts: 1,
      lastError,
    });
    const [job] = await slackJobs(db);
    expect(job).toMatchObject({ status: 'succeeded', attempts: 1 });
    clock.advance(60 * MIN);
    expect(await h.runNext()).toBe('idle');
    expect(h.fake.calls).toHaveLength(1);
  });

  it('알 수 없는 오류(코드 없음)도 unknown (network:UNKNOWN)', async () => {
    const { h, alertId } = await setup({ routes: route(new Error('boom'), ok()) });
    await h.runNext();
    expect(await deliveryOf(db, alertId)).toMatchObject({
      status: 'unknown',
      attempts: 1,
      lastError: 'network:UNKNOWN',
    });
    expect(h.fake.calls).toHaveLength(1);
  });

  it('요청 후 시간 초과 → unknown/timeout, POST 1회', async () => {
    const hang = hangingFetch();
    const { h, alertId } = await setup({ fetchImpl: hang.impl, timeoutMs: 30 });
    await h.runNext();
    expect(hang.calls()).toBe(1);
    expect(await deliveryOf(db, alertId)).toMatchObject({
      status: 'unknown',
      attempts: 1,
      lastError: 'timeout',
    });
  });

  it('전송 중 작업이 중단(종료 신호)되면 unknown/aborted, 작업은 다시 보내지 않는다', async () => {
    const hang = hangingFetch();
    const { h, alertId } = await setup({ fetchImpl: hang.impl, timeoutMs: 60_000 });
    const ac = new AbortController();
    const running = h.runNext(ac.signal);
    await hang.started;
    ac.abort(new Error('worker shutdown'));
    await running;
    expect(await deliveryOf(db, alertId)).toMatchObject({
      status: 'unknown',
      attempts: 1,
      lastError: 'aborted',
    });
    clock.advance(60 * MIN);
    expect(await h.runNext()).toBe('idle');
    expect(hang.calls()).toBe(1);
  });

  it('unknown 이후 같은 알림의 작업을 다시 등록해 돌려도 POST 는 늘지 않고 상태도 그대로다', async () => {
    const { h, alertId } = await setup({ routes: route(connectError('ECONNRESET'), ok(), ok()) });
    await h.runNext();
    for (let i = 0; i < 3; i++) {
      await enqueueSlackJob(db, clock, alertId);
      clock.advance(1 * MIN);
      await h.runNext();
    }
    expect(h.fake.calls).toHaveLength(1);
    expect(await deliveryOf(db, alertId)).toMatchObject({
      status: 'unknown',
      attempts: 1,
      lastError: 'network:ECONNRESET',
    });
  });

  it('sending 상태에서 재진입(크래시·리스 상실 후 재실행)하면 POST 없이 unknown/lease_expired', async () => {
    const h = createSlackHarness({ db, clock, routes: route(ok()) });
    const { alertId } = await seedAlert(db, clock);
    await seedDelivery(db, alertId, { status: 'sending', attempts: 1, updatedAt: clock.now() });
    await enqueueSlackJob(db, clock, alertId);
    await h.runNext();
    expect(h.fake.calls).toHaveLength(0);
    expect(await deliveryOf(db, alertId)).toMatchObject({
      status: 'unknown',
      attempts: 1,
      lastError: 'lease_expired',
    });
  });

  it('리스가 만료된 running 작업이 회수되어 다시 실행돼도(sending 행) 다시 보내지 않는다', async () => {
    const h = createSlackHarness({ db, clock, routes: route(ok()) });
    const { alertId } = await seedAlert(db, clock);
    await seedDelivery(db, alertId, { status: 'sending', attempts: 1, updatedAt: clock.now() });
    const { id } = await enqueueSlackJob(db, clock, alertId);
    // 첫 실행이 sending 으로 만들고 죽은 상황: running + 만료된 리스를 직접 만든다
    await db
      .update(jobs)
      .set({
        status: 'running',
        attempts: 1,
        lockedBy: 'dead-worker',
        lockedUntil: new Date(clock.now().getTime() - MIN),
      })
      .where(eq(jobs.id, id!));
    await reapExpiredLeases(db, { now: new Date(clock.now().getTime() + MIN) });
    clock.advance(2 * MIN);
    await h.runNext();
    expect(h.fake.calls).toHaveLength(0);
    expect(await deliveryOf(db, alertId)).toMatchObject({
      status: 'unknown',
      lastError: 'lease_expired',
    });
  });

  it('펜싱: 응답을 받은 시점에 행이 이미 다른 상태(예: 스위프가 unknown 으로 바꿈)이면 덮어쓰지 않고 fence_lost', async () => {
    let alertIdForFetch = 0;
    const impl: typeof fetch = async () => {
      await db
        .update(notificationDelivery)
        .set({ status: 'unknown', lastError: 'lease_expired' })
        .where(eq(notificationDelivery.alertId, alertIdForFetch));
      return ok();
    };
    const { h, alertId } = await setup({ fetchImpl: impl });
    alertIdForFetch = alertId;
    await h.runNext();
    expect(await deliveryOf(db, alertId)).toMatchObject({
      status: 'unknown',
      lastError: 'lease_expired',
    });
    expect((await deliveryOf(db, alertId))!.sentAt).toBeNull();
    expect(h.captured.records.some((r) => r.msg === 'slack.delivery_fence_lost')).toBe(true);
  });

  it('POST 전에 작업이 이미 중단됐다면(클레임 뒤 신호 abort) 시도를 되돌려 pending 으로 두고 POST 하지 않는다', async () => {
    const ac = new AbortController();
    // 전송 간격 조절기가 풀린 직후 중단되는 상황 (조절기 → 클레임 → 중단 확인 순서)
    const pacer: SlackPacer = {
      async wait() {
        ac.abort(new Error('lease lost'));
      },
    };
    const { h, alertId } = await setup({ routes: route(ok()), pacer });
    await expect(
      deliverSlackAlert({ db, slack: h.slack }, alertId, {
        signal: ac.signal,
        clock,
        logger: h.captured.logger,
      }),
    ).rejects.toThrow();
    expect(h.fake.calls).toHaveLength(0);
    expect(await deliveryOf(db, alertId)).toMatchObject({ status: 'pending', attempts: 0 });
  });

  it('조절기 대기 전에 이미 중단된 신호면 상태를 건드리지 않고 던진다 (pending·attempts 0 유지, POST 없음)', async () => {
    const ac = new AbortController();
    ac.abort();
    const { h, alertId } = await setup({ routes: route(ok()) });
    await expect(
      deliverSlackAlert({ db, slack: h.slack }, alertId, {
        signal: ac.signal,
        clock,
        logger: h.captured.logger,
      }),
    ).rejects.toBeInstanceOf(SlackPacerAbortedError);
    expect(h.fake.calls).toHaveLength(0);
    expect(await deliveryOf(db, alertId)).toMatchObject({ status: 'pending', attempts: 0 });
  });
});

describe('M4-2: 전송 행이 없는 알림 (M4 이전 알림)', () => {
  it('전송 행이 없는 알림 ID 의 작업은 no-op 이다: POST 0회, 행 생성 없음', async () => {
    const h = createSlackHarness({ db, clock, routes: route(ok()) });
    const { alertId } = await seedAlert(db, clock); // 아웃박스 훅을 거치지 않음 = M4 이전
    await enqueueSlackJob(db, clock, alertId);
    expect(await h.runNext()).toBe('processed');
    expect(h.fake.calls).toHaveLength(0);
    expect(await db.select().from(notificationDelivery)).toHaveLength(0);
    expect(h.captured.records.some((r) => r.msg === 'slack.delivery_missing')).toBe(true);
    expect((await slackJobs(db))[0]).toMatchObject({ status: 'succeeded' });
  });

  it('존재하지 않는 알림 ID 의 작업도 no-op 이다', async () => {
    const h = createSlackHarness({ db, clock, routes: route(ok()) });
    await enqueueSlackJob(db, clock, 999_999);
    await h.runNext();
    expect(h.fake.calls).toHaveLength(0);
    expect(await db.select().from(notificationDelivery)).toHaveLength(0);
  });

  it('M4 이후 알림만 보내고, 같은 DB 의 M4 이전 알림은 건드리지 않는다', async () => {
    const h = createSlackHarness({ db, clock, routes: route(ok()) });
    const pre = await seedAlert(db, clock);
    const post = await seedAlertWithOutbox(db, clock, { slackEnabled: true, slackMaxRetries: 3 });
    await h.drain();
    expect(h.fake.calls).toHaveLength(1);
    expect(h.fake.calls[0]!.body).toContain(post.rceptNo);
    expect(h.fake.calls[0]!.body).not.toContain(pre.rceptNo);
    expect(await deliveryOf(db, pre.alertId)).toBeUndefined();
    expect(await deliveryOf(db, post.alertId)).toMatchObject({ status: 'sent' });
  });
});

describe('웹훅이 없을 때 (skipped)', () => {
  it('웹훅 없이 재기동하면 남아 있던 pending 행은 POST 없이 skipped/webhook_unset 이 된다 (조절기도 기다리지 않음)', async () => {
    let paced = 0;
    const pacer: SlackPacer = { wait: async () => void paced++ };
    const { h, alertId } = await setup({ webhook: null, pacer, routes: route(ok()) });
    await h.runNext();
    expect(h.fake.calls).toHaveLength(0);
    expect(paced).toBe(0);
    expect(await deliveryOf(db, alertId)).toMatchObject({
      status: 'skipped',
      attempts: 0,
      lastError: 'webhook_unset',
    });
    expect((await slackJobs(db))[0]).toMatchObject({ status: 'succeeded' });
  });

  it('이미 skipped/sent/failed/unknown 인 행은 웹훅이 있어도 건드리지 않는다 (종료 상태)', async () => {
    const h = createSlackHarness({ db, clock, routes: route(ok()) });
    for (const st of ['skipped', 'sent', 'failed', 'unknown'] as const) {
      const { alertId } = await seedAlert(db, clock);
      await seedDelivery(db, alertId, {
        status: st,
        attempts: 1,
        lastError: st === 'sent' ? null : 'http_404',
        updatedAt: clock.now(),
      });
      await enqueueSlackJob(db, clock, alertId);
      await h.runNext();
      expect(await deliveryOf(db, alertId), st).toMatchObject({ status: st, attempts: 1 });
    }
    expect(h.fake.calls).toHaveLength(0);
  });
});

describe('M4-8: 전송 간격 조절 통합', () => {
  it('알림 3건을 연달아 보내면 POST 시각이 서로 1100ms 이상 떨어진다 (가짜 시계)', async () => {
    const fakeSleep = createFakeSleep(clock);
    const pacer = createSlackPacer({ clock, sleep: fakeSleep.sleep });
    const times: number[] = [];
    const h = createSlackHarness({
      db,
      clock,
      pacer,
      routes: [
        {
          match: 'hooks.example.test',
          respond: () => {
            times.push(clock.now().getTime());
            return ok();
          },
        },
      ],
    });
    for (let i = 0; i < 3; i++) {
      await seedAlertWithOutbox(db, clock, { slackEnabled: true, slackMaxRetries: 3 });
    }
    await h.drain();
    expect(times).toHaveLength(3);
    for (let i = 1; i < times.length; i++) {
      expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(1100);
    }
  });

  it('이미 끝난 알림의 재실행(noop)은 조절기 슬롯을 쓰지 않는다', async () => {
    let paced = 0;
    const pacer: SlackPacer = { wait: async () => void paced++ };
    const { h, alertId } = await setup({ pacer, routes: route(ok()) });
    await h.runNext();
    expect(paced).toBe(1);
    await enqueueSlackJob(db, clock, alertId);
    await h.runNext();
    expect(paced).toBe(1);
  });
});

describe('M4-7: 웹훅 URL·비밀 토큰은 어디에도 남지 않는다', () => {
  it.each([
    ['사용자 지정 https URL', WEBHOOK_URL],
    ['hooks.slack.com 형식 URL', SLACK_STYLE_URL],
  ])(
    '%s: 모든 결과 경로 후 로그·jobs.last_error·last_error·system_state 에 없다 (고정 코드 형식)',
    async (_name, url) => {
      // 로거 마스킹(registerSecret)에 기대지 않고 코드가 URL 을 아예 남기지 않는지 본다
      const leaky = (body: string) => new Response(body, { status: 403 });
      const scenarios: Array<Response | Error> = [
        ok(),
        leaky(url), // 응답 본문에 URL 이 반사됨
        status(500, url), // 5xx + URL 본문
        new Error(`request to ${url} failed`), // 오류 메시지에 URL
        new TypeError(`fetch failed ${url}`, {
          cause: Object.assign(new Error(`connect ${url}`), { code: 'ECONNREFUSED' }),
        }),
        status(404, 'no_service'),
        new TypeError('fetch failed', {
          cause: Object.assign(new Error(`reset ${url}`), { code: 'ECONNRESET' }),
        }),
      ];
      const h = createSlackHarness({
        db,
        clock,
        webhook: url,
        maxRetries: 1,
        routes: [{ match: new URL(url).host, respond: scenarios.map(fresh) }],
      });
      const alerts: number[] = [];
      for (let i = 0; i < scenarios.length; i++) {
        const s = await seedAlertWithOutbox(db, clock, { slackEnabled: true, slackMaxRetries: 1 });
        alerts.push(s.alertId);
      }
      // 재시도(500, ECONNREFUSED)가 모두 소진되도록 충분히 돌린다
      for (let round = 0; round < 6; round++) {
        await h.drain();
        clock.advance(11 * MIN);
      }
      expect(h.fake.calls.length).toBeGreaterThan(scenarios.length - 1);

      const token = url.split('/').pop()!;
      const dump = [
        h.captured.text(),
        JSON.stringify(await db.select({ e: jobs.lastError }).from(jobs)),
        JSON.stringify(await db.select().from(notificationDelivery)),
        JSON.stringify(await db.select().from(systemState)),
      ].join('\n');
      expect(dump).not.toContain(url);
      expect(dump).not.toContain(new URL(url).host);
      expect(dump).not.toContain(token);
      expect(dump).not.toContain('/services/');

      const rows = await db.select().from(notificationDelivery);
      expect(rows.length).toBe(scenarios.length);
      for (const r of rows) {
        if (r.lastError !== null)
          expect(r.lastError, `${r.status}:${r.lastError}`).toMatch(LAST_ERROR_CODE_RE);
      }
      // 모든 알림이 어떤 종료/대기 상태로 정리되었고 sent 가 아닌 것은 코드가 있다
      for (const r of rows) {
        expect(['sent', 'failed', 'unknown']).toContain(r.status);
        if (r.status !== 'sent') expect(r.lastError).not.toBeNull();
      }
    },
  );

  it('재시도용 RetryJobError 의 jobs.last_error 는 고정 문구다 (URL 없음)', async () => {
    const { h } = await setup({ routes: route(status(500, WEBHOOK_URL), ok()) });
    await h.runNext();
    const [job] = await slackJobs(db);
    expect(job!.lastError).not.toBeNull();
    expect(job!.lastError).toContain('Slack 전송 재시도 대기');
    expect(job!.lastError).not.toContain('hooks.example.test');
    expect(job!.lastError).not.toContain(WEBHOOK_SECRET_TOKEN);
  });

  it('Slack 처리 로그에는 {alertId, outcome, code, attempts} 만 있고 err 객체가 없다', async () => {
    const { h } = await setup({ routes: route(new Error(`boom ${WEBHOOK_URL}`)) });
    await h.runNext();
    const deliveryLogs = h.captured.records.filter((r) => r.msg === 'slack.delivery');
    expect(deliveryLogs).toHaveLength(1);
    expect(deliveryLogs[0]).toMatchObject({
      outcome: 'unknown',
      code: 'network:UNKNOWN',
      attempts: 1,
    });
    expect(deliveryLogs[0]).not.toHaveProperty('err');
    expect(h.captured.text()).not.toContain(WEBHOOK_SECRET_TOKEN);
  });

  it('Slack 응답 본문이 길어도 last_error 에는 토큰 형식(^[a-z_]{1,40}$)만 들어간다', async () => {
    const { h, alertId } = await setup({
      routes: route(status(403, `<html>${'x'.repeat(5000)} ${WEBHOOK_URL}</html>`)),
    });
    await h.runNext();
    expect(await deliveryOf(db, alertId)).toMatchObject({
      status: 'failed',
      lastError: 'http_403',
    });
  });
});

describe('M4-9: Slack 실패는 알림(in-app)에 영향을 주지 않는다', () => {
  it.each([
    ['sent', [ok()]],
    ['failed(404)', [status(404)]],
    ['unknown(ECONNRESET)', [connectError('ECONNRESET')]],
    ['retries exhausted(500)', [status(500)]],
  ] as const)(
    '%s: alert 행은 그대로 남는다 (삭제·수정 없음, read_at 도 그대로)',
    async (_name, responses) => {
      const { h, alertId } = await setup({ routes: route(...responses), maxRetries: 1 });
      const before = (await db.select().from(alert).where(eq(alert.id, alertId)))[0]!;
      for (let i = 0; i < 4; i++) {
        await h.drain();
        clock.advance(11 * MIN);
      }
      const after = await db.select().from(alert).where(eq(alert.id, alertId));
      expect(after).toHaveLength(1);
      expect(after[0]).toEqual(before);
      expect(after[0]!.readAt).toBeNull();
    },
  );
});

describe('sweepStaleSlackDeliveries (M4-5)', () => {
  const stale = (extraMs = 1) =>
    new Date(clock.now().getTime() - SLACK_STALE_DELIVERY_MS - extraMs);

  it('임계값은 15분', () => {
    expect(SLACK_STALE_DELIVERY_MS).toBe(15 * MIN);
  });

  it('활성 작업 없이 15분 넘게 남은 sending → unknown/lease_expired, pending → failed/job_exhausted', async () => {
    const a = await seedAlert(db, clock);
    const b = await seedAlert(db, clock);
    await seedDelivery(db, a.alertId, { status: 'sending', attempts: 1, updatedAt: stale() });
    await seedDelivery(db, b.alertId, {
      status: 'pending',
      attempts: 2,
      lastError: 'http_503',
      updatedAt: stale(),
    });
    const result = await sweepStaleSlackDeliveries(db, clock.now());
    expect(result).toEqual({ unknown: 1, failed: 1 });
    expect(await deliveryOf(db, a.alertId)).toMatchObject({
      status: 'unknown',
      lastError: 'lease_expired',
      attempts: 1,
    });
    expect(await deliveryOf(db, b.alertId)).toMatchObject({
      status: 'failed',
      lastError: 'job_exhausted',
      attempts: 2,
    });
    expect((await deliveryOf(db, a.alertId))!.updatedAt.getTime()).toBe(clock.now().getTime());
  });

  it('경계: 정확히 15분 된 행은 건드리지 않고, 1ms 더 오래되면 정리한다', async () => {
    const edge = await seedAlert(db, clock);
    const over = await seedAlert(db, clock);
    await seedDelivery(db, edge.alertId, { status: 'sending', attempts: 1, updatedAt: stale(0) });
    await seedDelivery(db, over.alertId, { status: 'sending', attempts: 1, updatedAt: stale(1) });
    const result = await sweepStaleSlackDeliveries(db, clock.now());
    expect(result).toEqual({ unknown: 1, failed: 0 });
    expect((await deliveryOf(db, edge.alertId))!.status).toBe('sending');
    expect((await deliveryOf(db, over.alertId))!.status).toBe('unknown');
  });

  it('15분이 지나지 않은 행은 그대로다', async () => {
    const a = await seedAlert(db, clock);
    await seedDelivery(db, a.alertId, {
      status: 'sending',
      attempts: 1,
      updatedAt: new Date(clock.now().getTime() - 14 * MIN),
    });
    expect(await sweepStaleSlackDeliveries(db, clock.now())).toEqual({ unknown: 0, failed: 0 });
    expect((await deliveryOf(db, a.alertId))!.status).toBe('sending');
  });

  it('활성(queued 또는 running) notify.slack 작업이 있는 행은 오래되어도 건드리지 않는다', async () => {
    const queued = await seedAlert(db, clock);
    const running = await seedAlert(db, clock);
    await seedDelivery(db, queued.alertId, { status: 'pending', attempts: 1, updatedAt: stale() });
    await seedDelivery(db, running.alertId, { status: 'sending', attempts: 1, updatedAt: stale() });
    await enqueueSlackJob(db, clock, queued.alertId);
    const { id } = await enqueueSlackJob(db, clock, running.alertId);
    await db
      .update(jobs)
      .set({ status: 'running', lockedBy: 'w', lockedUntil: new Date(clock.now().getTime() + MIN) })
      .where(eq(jobs.id, id!));
    expect(await sweepStaleSlackDeliveries(db, clock.now())).toEqual({ unknown: 0, failed: 0 });
    expect((await deliveryOf(db, queued.alertId))!.status).toBe('pending');
    expect((await deliveryOf(db, running.alertId))!.status).toBe('sending');
  });

  it('작업이 끝났거나(succeeded) 죽었으면(dead) 활성이 아니므로 정리 대상이다', async () => {
    const a = await seedAlert(db, clock);
    const b = await seedAlert(db, clock);
    await seedDelivery(db, a.alertId, { status: 'pending', attempts: 1, updatedAt: stale() });
    await seedDelivery(db, b.alertId, { status: 'sending', attempts: 1, updatedAt: stale() });
    const ja = await enqueueSlackJob(db, clock, a.alertId);
    const jb = await enqueueSlackJob(db, clock, b.alertId);
    await db
      .update(jobs)
      .set({ status: 'dead', finishedAt: clock.now() })
      .where(eq(jobs.id, ja.id!));
    await db
      .update(jobs)
      .set({ status: 'succeeded', finishedAt: clock.now() })
      .where(eq(jobs.id, jb.id!));
    expect(await sweepStaleSlackDeliveries(db, clock.now())).toEqual({ unknown: 1, failed: 1 });
  });

  it('종료 상태(sent/failed/unknown/skipped)와 다른 알림의 작업 키는 영향을 주지 않는다', async () => {
    const rows = [];
    for (const st of ['sent', 'failed', 'unknown', 'skipped'] as const) {
      const a = await seedAlert(db, clock);
      await seedDelivery(db, a.alertId, { status: st, attempts: 1, updatedAt: stale(60 * MIN) });
      rows.push({ id: a.alertId, st });
    }
    // 다른 알림의 활성 작업은 이 행을 보호하지 못한다 (키가 알림 ID 별이므로)
    const stalePending = await seedAlert(db, clock);
    const other = await seedAlert(db, clock);
    await seedDelivery(db, stalePending.alertId, {
      status: 'pending',
      attempts: 1,
      updatedAt: stale(),
    });
    await enqueueSlackJob(db, clock, other.alertId);
    expect(await sweepStaleSlackDeliveries(db, clock.now())).toEqual({ unknown: 0, failed: 1 });
    for (const r of rows) expect((await deliveryOf(db, r.id))!.status).toBe(r.st);
  });

  it('재시도 대기 중인 정상 흐름(pending + queued 작업)은 정리되지 않고 이어서 전송된다', async () => {
    const { h, alertId } = await setup({ routes: route(status(500), ok()) });
    await h.runNext();
    clock.advance(10 * MIN); // 백오프(30s) 이후, 아직 15분 전
    expect(await sweepStaleSlackDeliveries(db, clock.now())).toEqual({ unknown: 0, failed: 0 });
    await h.runNext();
    expect(await deliveryOf(db, alertId)).toMatchObject({ status: 'sent', attempts: 2 });
  });

  it('작업이 죽어 남은 행 시나리오: 정리 뒤에는 어떤 작업도 다시 보내지 못한다', async () => {
    const h = createSlackHarness({ db, clock, routes: route(ok()) });
    const { alertId } = await seedAlert(db, clock);
    await seedDelivery(db, alertId, {
      status: 'pending',
      attempts: 1,
      lastError: 'http_500',
      updatedAt: stale(),
    });
    await sweepStaleSlackDeliveries(db, clock.now());
    await enqueueSlackJob(db, clock, alertId);
    await h.runNext();
    expect(h.fake.calls).toHaveLength(0);
    expect((await deliveryOf(db, alertId))!.status).toBe('failed');
  });
});

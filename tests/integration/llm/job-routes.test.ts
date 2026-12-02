// M3: 연결 테스트·모델 목록 새로고침 작업 등록 라우트 (LS3, LS5, LS7) — 웹은 작업만 등록하고 외부 호출은 0회다.
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as getSettings } from '@/app/api/admin/llm/settings/route';
import { PUT as putKey } from '@/app/api/admin/llm/providers/[provider]/api-key/route';
import { POST as postTest } from '@/app/api/admin/llm/providers/[provider]/test/route';
import { POST as postRefresh } from '@/app/api/admin/llm/models/refresh/route';
import { POST as login } from '@/app/api/auth/login/route';
import { claim, complete, fail } from '@/core/jobs/queue';
import { queueDefinitions } from '@/core/jobs/queues';
import { readProviderConfig } from '@/core/llm-settings/repository';
import { clearRegisteredSecrets } from '@/core/shared/logger';
import { jobs } from '@/db/schema/ops';
import type { LlmSettingsDTO } from '@/server/contracts';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import { PLAIN_API_KEY, TEST_ENCRYPTION_KEY } from '../../support/llm-fixtures';
import {
  installWebDeps,
  loginAsAdmin,
  makeRequest,
  uninstallWebDeps,
  type WebTestContext,
} from '../../support/web';

const { db, close } = createTestDb();
const clock = createFakeClock('2026-03-03T01:00:00.000Z');
let cookie: string;
let ctx: WebTestContext;

beforeEach(async () => {
  clearRegisteredSecrets();
  clock.set('2026-03-03T01:00:00.000Z');
  await truncateAll(db);
  ctx = await installWebDeps({ db, clock, appEncryptionKey: TEST_ENCRYPTION_KEY });
  cookie = await loginAsAdmin(login);
});
afterEach(() => {
  uninstallWebDeps();
  vi.restoreAllMocks();
});
afterAll(async () => close());

const params = (provider: string) => ({ params: Promise.resolve({ provider }) });
const testPost = (provider: string, o: Parameters<typeof makeRequest>[2] = { cookie }) =>
  postTest(makeRequest('POST', `/api/admin/llm/providers/${provider}/test`, o), params(provider));
const refreshPost = (o: Parameters<typeof makeRequest>[2] = { cookie }) =>
  postRefresh(makeRequest('POST', '/api/admin/llm/models/refresh', o));
const settings = async () =>
  (await (
    await getSettings(makeRequest('GET', '/api/admin/llm/settings', { cookie }))
  ).json()) as LlmSettingsDTO;
const allJobs = () => db.select().from(jobs).orderBy(jobs.id);

describe('POST /api/admin/llm/providers/{provider}/test (LS7)', () => {
  it.each(['ollama', 'anthropic', 'openai'] as const)(
    '%s: 202 {jobId} 와 llm.connection_test 작업 1건(side 레인 정의, dedupe 키, 최대 1회 시도)',
    async (provider) => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      const res = await testPost(provider);
      expect(res.status).toBe(202);
      const body = (await res.json()) as { jobId: number };
      expect(Object.keys(body)).toEqual(['jobId']);
      const rows = await allJobs();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        id: body.jobId,
        queue: 'llm.connection_test',
        status: 'queued',
        dedupeKey: `llm.connection_test:${provider}`,
        maxAttempts: 1,
        payload: { provider },
      });
      expect(queueDefinitions['llm.connection_test'].lane).toBe('side');
      expect(queueDefinitions['llm.connection_test'].leaseMs).toBe(2 * 60_000);
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  it('작업 등록과 함께 제공자 행이 만들어진다 (워커 revision 가드용) — revision 0, 키·모델 없음', async () => {
    await testPost('anthropic');
    const row = await readProviderConfig(db, 'anthropic');
    expect(row).toMatchObject({
      provider: 'anthropic',
      revision: 0,
      model: null,
      apiKeyCiphertext: null,
    });
  });

  it('이미 있는 제공자 행의 revision·모델·키는 건드리지 않는다', async () => {
    await putKey(
      makeRequest('PUT', '/api/admin/llm/providers/openai/api-key', {
        cookie,
        json: { apiKey: PLAIN_API_KEY },
      }),
      params('openai'),
    );
    const before = (await readProviderConfig(db, 'openai'))!;
    await testPost('openai');
    const after = (await readProviderConfig(db, 'openai'))!;
    expect(after.revision).toBe(before.revision);
    expect(after.apiKeyCiphertext!.equals(before.apiKeyCiphertext!)).toBe(true);
  });

  it('같은 제공자의 테스트가 대기 중이면 409 already_running 이고 작업은 1건 그대로다', async () => {
    expect((await testPost('openai')).status).toBe(202);
    const res = await testPost('openai');
    expect(res.status).toBe(409);
    const err = ((await res.json()) as { error: { code: string; message: string } }).error;
    expect(err.code).toBe('already_running');
    expect(err.message).toMatch(/[가-힣]/);
    expect(await allJobs()).toHaveLength(1);
  });

  it('실행 중에도 409 이고, 완료(성공·실패) 후에는 다시 등록할 수 있다', async () => {
    const first = (await (await testPost('anthropic')).json()) as { jobId: number };
    const [claimed] = await claim(db, {
      queues: ['llm.connection_test'],
      workerId: 'w1',
      now: clock.now(),
      leaseMs: 120_000,
    });
    expect(claimed!.id).toBe(first.jobId);
    expect((await testPost('anthropic')).status).toBe(409);

    await complete(db, claimed!.id, {
      workerId: 'w1',
      attempt: claimed!.attempts,
      now: clock.now(),
    });
    const second = await testPost('anthropic');
    expect(second.status).toBe(202);

    const [c2] = await claim(db, {
      queues: ['llm.connection_test'],
      workerId: 'w1',
      now: clock.now(),
      leaseMs: 120_000,
    });
    await fail(db, c2!.id, {
      workerId: 'w1',
      attempt: c2!.attempts,
      now: clock.now(),
      retryable: false,
      error: new Error('boom'),
      backoffMs: 0,
    });
    expect((await testPost('anthropic')).status).toBe(202);
  });

  it('제공자별로 독립이다: anthropic 테스트가 대기 중이어도 openai·ollama 는 등록되고 새로고침도 가능하다', async () => {
    expect((await testPost('anthropic')).status).toBe(202);
    expect((await testPost('openai')).status).toBe(202);
    expect((await testPost('ollama')).status).toBe(202);
    expect((await refreshPost()).status).toBe(202);
    const queues = (await allJobs()).map((j) => j.queue).sort();
    expect(queues).toEqual([
      'llm.connection_test',
      'llm.connection_test',
      'llm.connection_test',
      'llm.models_refresh',
    ]);
  });

  it('알 수 없는 제공자는 404 이고 작업도 행도 만들지 않는다', async () => {
    for (const p of ['mock', 'none', 'gemini', 'OPENAI']) {
      const res = await testPost(p);
      expect(res.status, p).toBe(404);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('not_found');
    }
    expect(await allJobs()).toHaveLength(0);
    expect((await db.execute(sql`SELECT 1 FROM llm_provider_config`)).rows).toHaveLength(0);
  });

  it('작업 페이로드에는 provider 외에 어떤 값도 없고 키 원문이 어디에도 없다 (LS5)', async () => {
    await putKey(
      makeRequest('PUT', '/api/admin/llm/providers/anthropic/api-key', {
        cookie,
        json: { apiKey: PLAIN_API_KEY },
      }),
      params('anthropic'),
    );
    await testPost('anthropic');
    await refreshPost();
    const rows = await allJobs();
    expect(rows.map((r) => r.payload)).toEqual([{ provider: 'anthropic' }, { reason: 'manual' }]);
    expect(JSON.stringify(rows)).not.toContain(PLAIN_API_KEY);
    expect(JSON.stringify(rows)).not.toContain(PLAIN_API_KEY.slice(-4));
    expect(ctx.captured.text()).not.toContain(PLAIN_API_KEY);
  });

  it('GET 설정에 대기/실행 중인 테스트 작업이 testJob 으로 보인다', async () => {
    const { jobId } = (await (await testPost('openai')).json()) as { jobId: number };
    let body = await settings();
    expect(body.providers.openai.testJob).toEqual({ jobId, status: 'queued' });
    expect(body.providers.anthropic.testJob).toBeNull();
    await claim(db, {
      queues: ['llm.connection_test'],
      workerId: 'w',
      now: clock.now(),
      leaseMs: 1000,
    });
    body = await settings();
    expect(body.providers.openai.testJob).toEqual({ jobId, status: 'running' });
  });

  it('등록 이벤트가 로그에 남는다 (제공자·jobId 만)', async () => {
    const { jobId } = (await (await testPost('openai')).json()) as { jobId: number };
    const rec = ctx.captured.records.find((r) => r.msg === 'llm.connection_test_enqueued');
    expect(rec).toMatchObject({ provider: 'openai', jobId });
  });
});

describe('POST /api/admin/llm/models/refresh (LS3)', () => {
  it('202 {jobId} 와 llm.models_refresh 작업 1건, 외부 fetch 는 0회', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const res = await refreshPost();
    expect(res.status).toBe(202);
    const body = (await res.json()) as { jobId: number };
    expect(Object.keys(body)).toEqual(['jobId']);
    const rows = await allJobs();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: body.jobId,
      queue: 'llm.models_refresh',
      status: 'queued',
      dedupeKey: 'llm.models_refresh',
      maxAttempts: 1,
      payload: { reason: 'manual' },
    });
    expect(queueDefinitions['llm.models_refresh'].lane).toBe('side');
    // B6: 최악의 경우(/api/tags + /api/show 50회 × 10초 ≈ 8.5분)보다 리스가 길어야 한다
    expect(queueDefinitions['llm.models_refresh'].leaseMs).toBe(10 * 60_000);
    expect(queueDefinitions['llm.models_refresh'].leaseMs).toBeGreaterThan((1 + 50) * 10_000 + 1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('대기·실행 중이면 409 already_running, 완료 후에는 다시 202', async () => {
    expect((await refreshPost()).status).toBe(202);
    const dup = await refreshPost();
    expect(dup.status).toBe(409);
    expect(((await dup.json()) as { error: { code: string } }).error.code).toBe('already_running');
    expect(await allJobs()).toHaveLength(1);

    const [c] = await claim(db, {
      queues: ['llm.models_refresh'],
      workerId: 'w1',
      now: clock.now(),
      leaseMs: 120_000,
    });
    expect((await refreshPost()).status).toBe(409);
    await complete(db, c!.id, { workerId: 'w1', attempt: c!.attempts, now: clock.now() });
    expect((await refreshPost()).status).toBe(202);
  });

  it('GET 설정에 진행 중인 새로고침이 refreshJob 으로 보인다', async () => {
    const { jobId } = (await (await refreshPost()).json()) as { jobId: number };
    expect((await settings()).ollamaModels.refreshJob).toEqual({ jobId, status: 'queued' });
  });

  it('등록 이벤트가 로그에 남는다', async () => {
    const { jobId } = (await (await refreshPost()).json()) as { jobId: number };
    expect(ctx.captured.records.find((r) => r.msg === 'llm.models_refresh_enqueued')).toMatchObject(
      {
        jobId,
      },
    );
  });
});

describe('두 작업 모두: 인증 실패 시 작업이 생기지 않는다 (LS10)', () => {
  it('세션 없음 401, 교차 출처·CSRF 헤더 누락 403 → jobs 0건, 제공자 행 0건', async () => {
    expect((await testPost('openai', {})).status).toBe(401);
    expect((await refreshPost({})).status).toBe(401);
    expect((await testPost('openai', { cookie, origin: 'https://evil.example' })).status).toBe(403);
    expect((await refreshPost({ cookie, secFetchSite: 'cross-site' })).status).toBe(403);
    expect((await testPost('openai', { cookie, csrfHeader: false })).status).toBe(403);
    expect((await refreshPost({ cookie, csrfHeader: false })).status).toBe(403);
    expect(await allJobs()).toHaveLength(0);
    expect((await db.execute(sql`SELECT 1 FROM llm_provider_config`)).rows).toHaveLength(0);
  });
});

// H6 (ADR-034): 연결 테스트는 제공자별 1시간 상한 (LLM_CONNECTION_TEST_RATE_LIMIT_PER_HOUR)
describe('H6: 연결 테스트 제공자별 상한', () => {
  async function installWithLimit(perHour: number, adminPerMin?: number) {
    uninstallWebDeps();
    ctx = await installWebDeps({
      db,
      clock,
      appEncryptionKey: TEST_ENCRYPTION_KEY,
      llmConnectionTestRateLimitPerHour: perHour,
      ...(adminPerMin !== undefined ? { adminMutationRateLimitPerMin: adminPerMin } : {}),
    });
  }
  async function finishPendingJobs() {
    for (;;) {
      const [c] = await claim(db, {
        queues: ['llm.connection_test'],
        workerId: 'w1',
        now: clock.now(),
        leaseMs: 120_000,
      });
      if (!c) return;
      await complete(db, c.id, { workerId: 'w1', attempt: c.attempts, now: clock.now() });
    }
  }
  const bucketRows = () =>
    db.execute(sql`SELECT bucket, count FROM rate_limit_bucket ORDER BY bucket`);

  it('상한 1: 첫 요청 후 작업이 끝나도 같은 제공자의 두 번째는 429 이고 작업이 늘지 않는다. 다른 제공자는 202', async () => {
    await installWithLimit(1);
    expect((await testPost('anthropic')).status).toBe(202);
    await finishPendingJobs(); // 409(already_running) 가 아니라 상한 때문에 거부됨을 보이기 위해 작업을 끝낸다
    const jobsBefore = (await allJobs()).length;
    const res = await testPost('anthropic');
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('3600');
    expect(res.headers.get('cache-control')).toBe('no-store');
    const err = ((await res.json()) as { error: { code: string; message: string } }).error;
    expect(err).toEqual({
      code: 'rate_limited',
      message: '요청이 너무 많습니다. 잠시 후 다시 시도하세요.',
    });
    expect(await allJobs()).toHaveLength(jobsBefore);
    // 다른 제공자는 영향 없음
    expect((await testPost('openai')).status).toBe(202);
    expect((await testPost('ollama')).status).toBe(202);
    expect(ctx.captured.records.find((r) => r.msg === 'http.rate_limited')).toMatchObject({
      bucket: 'llm.connection_test:anthropic',
      retryAfterSec: 3600,
    });
  });

  it('1시간 윈도우가 끝나면(window_end 정확히) 다시 허용된다. 직전(1ms 전)까지는 거부', async () => {
    await installWithLimit(1);
    await testPost('openai');
    await finishPendingJobs();
    clock.advance(3_600_000 - 1);
    const early = await testPost('openai');
    expect(early.status).toBe(429);
    expect(early.headers.get('retry-after')).toBe('1');
    clock.advance(1);
    expect((await testPost('openai')).status).toBe(202);
  });

  it('409 already_running 요청도 제공자 상한을 1회 소비한다 (상한 2: 202, 409, 그다음 429)', async () => {
    await installWithLimit(2);
    expect((await testPost('openai')).status).toBe(202);
    expect((await testPost('openai')).status).toBe(409);
    await finishPendingJobs();
    const res = await testPost('openai');
    expect(res.status).toBe(429);
    expect(await allJobs()).toHaveLength(1);
  });

  it('알 수 없는 제공자는 404 이고 새 버킷 행을 만들지 않는다 (관리자 버킷 1행만)', async () => {
    await installWithLimit(1);
    for (const p of ['mock', 'none', 'gemini', 'OPENAI', '../x']) {
      expect((await testPost(p)).status, p).toBe(404);
    }
    expect((await bucketRows()).rows).toEqual([{ bucket: 'admin.mutation', count: 5 }]);
  });

  it('순서: 관리자 전역 상한(429)이 제공자 상한보다 먼저이고, 그때는 제공자 버킷을 소비하지 않는다', async () => {
    await installWithLimit(10, 1);
    expect((await testPost('anthropic')).status).toBe(202); // admin 1/1 소비
    const res = await testPost('openai');
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('60'); // 관리자 윈도우(60초), 제공자 윈도우(3600초)가 아님
    expect((await bucketRows()).rows).toEqual([
      { bucket: 'admin.mutation', count: 2 },
      { bucket: 'llm.connection_test:anthropic', count: 1 },
    ]);
  });

  it('401/403 요청은 제공자 버킷을 소비하지 않는다', async () => {
    await installWithLimit(1);
    expect((await testPost('anthropic', {})).status).toBe(401);
    expect((await testPost('anthropic', { cookie, origin: 'https://evil.example' })).status).toBe(
      403,
    );
    expect((await bucketRows()).rows).toEqual([]);
    expect((await testPost('anthropic')).status).toBe(202);
  });

  it('models/refresh 는 제공자 연결 테스트 버킷을 쓰지 않는다 (관리자 전역 상한만)', async () => {
    await installWithLimit(1);
    expect((await testPost('anthropic')).status).toBe(202);
    expect((await refreshPost()).status).toBe(202);
    expect((await bucketRows()).rows.map((r) => r.bucket)).toEqual([
      'admin.mutation',
      'llm.connection_test:anthropic',
    ]);
  });

  it('상한이 DB 에 있어 deps 재설치(재시작 흉내) 후에도 유지된다', async () => {
    await installWithLimit(1);
    await testPost('ollama');
    await finishPendingJobs();
    await installWithLimit(1);
    expect((await testPost('ollama')).status).toBe(429);
  });
});

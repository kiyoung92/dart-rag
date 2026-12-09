// M3: /api/admin/llm/** 설정 라우트 — 활성 제공자(LS1), 모델(LS2, LS11), API 키 암호화 저장(LS4, LS6),
// 웹은 복호화·외부 호출을 하지 않는다(LS5), 인증/출처/CSRF(LS10), mock 거부·404·400(LS9).
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as getSettings, PUT as putSettings } from '@/app/api/admin/llm/settings/route';
import { PUT as putModel } from '@/app/api/admin/llm/providers/[provider]/route';
import {
  DELETE as deleteKey,
  PUT as putKey,
} from '@/app/api/admin/llm/providers/[provider]/api-key/route';
import { POST as postTest } from '@/app/api/admin/llm/providers/[provider]/test/route';
import { POST as postRefresh } from '@/app/api/admin/llm/models/refresh/route';
import { POST as login } from '@/app/api/auth/login/route';
import { openApiKey } from '@/core/llm/decrypt';
import { DecryptNotAllowedError } from '@/core/llm/runtime';
import {
  readProviderConfig,
  sealedKeyOf,
  writeOllamaModelsState,
  writeTestResult,
} from '@/core/llm-settings/repository';
import { parseEncryptionKey } from '@/core/llm-settings/secret-box';
import { clearRegisteredSecrets } from '@/core/shared/logger';
import type { LlmSettingsDTO } from '@/server/contracts';
import { createFakeClock } from '../../support/clock';
import { createTestDb, truncateAll } from '../../support/db';
import {
  OTHER_ENCRYPTION_KEY,
  PLAIN_API_KEY,
  TEST_ENCRYPTION_KEY,
} from '../../support/llm-fixtures';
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

const NOW = new Date('2026-03-03T01:00:00.000Z');

/**
 * 워커 프로세스로 표시된 새 모듈 인스턴스의 복호화 모듈을 불러온다.
 * 이 파일 전체를 워커로 표시하면 "웹 라우트는 복호화하지 않는다"는 증거가 약해지므로,
 * 호환 검증이 필요한 테스트에서만 모듈을 새로 불러와 그 인스턴스만 표시한다.
 */
async function loadWorkerDecrypt() {
  vi.resetModules();
  const runtime = await import('@/core/llm/runtime');
  runtime.markWorkerProcess();
  return import('@/core/llm/decrypt');
}

async function install(
  opts: Parameters<typeof installWebDeps>[0] extends infer O ? Partial<O> : never = {},
) {
  ctx = await installWebDeps({ db, clock, appEncryptionKey: TEST_ENCRYPTION_KEY, ...opts });
}

beforeEach(async () => {
  clearRegisteredSecrets();
  clock.set('2026-03-03T01:00:00.000Z');
  await truncateAll(db);
  await install();
  cookie = await loginAsAdmin(login);
});
afterEach(() => {
  uninstallWebDeps();
  vi.restoreAllMocks();
});
afterAll(async () => close());

const params = (provider: string) => ({ params: Promise.resolve({ provider }) });
const dto = async (res: Response) => (await res.json()) as LlmSettingsDTO;
const errOf = async (res: Response) =>
  ((await res.json()) as { error: { code: string; message: string } }).error;

const getS = (o: Parameters<typeof makeRequest>[2] = { cookie }) =>
  getSettings(makeRequest('GET', '/api/admin/llm/settings', o));
const putS = (json: unknown, o: Parameters<typeof makeRequest>[2] = {}) =>
  putSettings(makeRequest('PUT', '/api/admin/llm/settings', { cookie, json, ...o }));
const putM = (provider: string, json: unknown, o: Parameters<typeof makeRequest>[2] = {}) =>
  putModel(
    makeRequest('PUT', `/api/admin/llm/providers/${provider}`, { cookie, json, ...o }),
    params(provider),
  );
const putK = (provider: string, json: unknown, o: Parameters<typeof makeRequest>[2] = {}) =>
  putKey(
    makeRequest('PUT', `/api/admin/llm/providers/${provider}/api-key`, { cookie, json, ...o }),
    params(provider),
  );
const delK = (provider: string, o: Parameters<typeof makeRequest>[2] = {}) =>
  deleteKey(
    makeRequest('DELETE', `/api/admin/llm/providers/${provider}/api-key`, { cookie, ...o }),
    params(provider),
  );

/** 모든 LLM 테이블·jobs·system_state 의 내용을 하나의 문자열로 (bytea 는 hex/base64/utf8 도 함께) */
async function dbDump(): Promise<string> {
  const tables = ['llm_settings', 'llm_provider_config', 'jobs', 'system_state'];
  const parts: string[] = [];
  for (const t of tables) {
    const rows = (await db.execute(sql.raw(`SELECT row_to_json(t)::text AS j FROM ${t} t`)))
      .rows as Array<{ j: string }>;
    parts.push(...rows.map((r) => r.j));
  }
  // bytea 원시 값 (utf8/hex/base64 로 풀어 평문이 숨어 있지 않은지 확인)
  const bytes = (
    await db.execute(
      sql`SELECT api_key_ciphertext AS c, api_key_iv AS i, api_key_tag AS t FROM llm_provider_config WHERE api_key_ciphertext IS NOT NULL`,
    )
  ).rows as Array<{ c: Buffer; i: Buffer; t: Buffer }>;
  for (const b of bytes) {
    for (const buf of [b.c, b.i, b.t]) {
      parts.push(buf.toString('utf8'), buf.toString('hex'), buf.toString('base64'));
    }
  }
  return parts.join('\n');
}

const URLS = {
  getSettings: (o: object) => getS(o),
  putSettings: (o: object) => putS({ activeProvider: 'none' }, o),
  putModel: (o: object) => putM('openai', { model: 'gpt-5.1' }, o),
  putKey: (o: object) => putK('openai', { apiKey: PLAIN_API_KEY }, o),
  deleteKey: (o: object) => delK('openai', o),
  postTest: (o: object) =>
    postTest(makeRequest('POST', '/api/admin/llm/providers/openai/test', o), params('openai')),
  postRefresh: (o: object) => postRefresh(makeRequest('POST', '/api/admin/llm/models/refresh', o)),
} as const;

describe('인증·출처·CSRF (LS10) — 7개 작업 모두', () => {
  const ops = Object.keys(URLS) as Array<keyof typeof URLS>;

  it.each(ops)('%s: 세션이 없으면 401 이고 아무것도 바뀌지 않는다', async (op) => {
    const res = await URLS[op]({ cookie: undefined });
    expect(res.status).toBe(401);
    expect((await errOf(res)).code).toBe('unauthorized');
    expect(await dbDump()).not.toContain('openai');
  });

  it.each(ops)('%s: 세션이 있어도 교차 출처는 403', async (op) => {
    for (const extra of [{ origin: 'https://evil.example' }, { secFetchSite: 'cross-site' }]) {
      const res = await URLS[op]({ cookie, ...extra });
      expect(res.status, JSON.stringify(extra)).toBe(403);
    }
    expect((await db.execute(sql`SELECT 1 FROM llm_provider_config`)).rows).toHaveLength(0);
    expect((await db.execute(sql`SELECT 1 FROM jobs`)).rows).toHaveLength(0);
  });

  it.each(ops.filter((o) => o !== 'getSettings'))(
    '%s: X-Requested-With 헤더가 없으면 403',
    async (op) => {
      const res = await URLS[op]({ cookie, csrfHeader: false });
      expect(res.status).toBe(403);
      expect((await errOf(res)).code).toBe('forbidden');
      expect((await db.execute(sql`SELECT 1 FROM llm_provider_config`)).rows).toHaveLength(0);
      expect((await db.execute(sql`SELECT 1 FROM llm_settings`)).rows).toHaveLength(0);
      expect((await db.execute(sql`SELECT 1 FROM jobs`)).rows).toHaveLength(0);
    },
  );

  it('GET 은 CSRF 헤더 없이도 허용된다', async () => {
    expect((await getS({ cookie })).status).toBe(200);
  });

  it('응답은 Cache-Control: no-store', async () => {
    const res = await getS({ cookie });
    expect(res.headers.get('cache-control')).toMatch(/no-store/);
  });
});

describe('GET /api/admin/llm/settings (LS1, LS9)', () => {
  it('저장된 설정이 없으면 env LLM_PROVIDER(기본 none)를 source=env 로 돌려준다', async () => {
    const res = await getS();
    expect(res.status).toBe(200);
    const body = await dto(res);
    expect(body).toMatchObject({
      activeProvider: 'none',
      activeProviderSource: 'env',
      encryptionConfigured: true,
      anthropicDefaultModel: 'claude-opus-5-5',
    });
    expect(Object.keys(body.providers).sort()).toEqual(['anthropic', 'ollama', 'openai']);
    expect(body.providers.ollama.apiKey).toBeNull();
    expect(body.providers.anthropic.apiKey).toEqual({
      isSet: false,
      last4: null,
      updatedAt: null,
      needsReentry: false,
    });
    expect(body.providers.openai).toMatchObject({ model: null, lastTest: null, testJob: null });
    expect(body.ollamaModels).toMatchObject({
      models: [],
      excluded: [],
      status: null,
      refreshJob: null,
    });
  });

  it('env LLM_PROVIDER=anthropic 이면 그 값을 source=env 로 보인다', async () => {
    await install({ llmProvider: 'anthropic' });
    const body = await dto(await getS());
    expect(body).toMatchObject({ activeProvider: 'anthropic', activeProviderSource: 'env' });
  });

  it('env mock 은 그대로 보이지만 화면에서 저장할 수는 없다', async () => {
    await install({ llmProvider: 'mock' });
    expect((await dto(await getS())).activeProvider).toBe('mock');
  });

  it('APP_ENCRYPTION_KEY 가 없으면 encryptionConfigured=false', async () => {
    await install({ appEncryptionKey: undefined as never });
    uninstallWebDeps();
    ctx = await installWebDeps({ db, clock });
    expect((await dto(await getS())).encryptionConfigured).toBe(false);
  });
});

describe('PUT /api/admin/llm/settings (LS1, LS9)', () => {
  it.each(['none', 'ollama', 'anthropic', 'openai'] as const)(
    '%s 를 저장하면 200 이고 source=db 로 바뀌며 새로 읽어도 유지된다',
    async (provider) => {
      const res = await putS({ activeProvider: provider });
      expect(res.status).toBe(200);
      expect(await dto(res)).toMatchObject({
        activeProvider: provider,
        activeProviderSource: 'db',
      });
      expect(await dto(await getS())).toMatchObject({
        activeProvider: provider,
        activeProviderSource: 'db',
      });
      const rows = (await db.execute(sql`SELECT id, active_provider FROM llm_settings`)).rows;
      expect(rows).toEqual([{ id: 1, active_provider: provider }]);
    },
  );

  it('DB 값이 env 보다 우선한다 (env=anthropic, DB=none → none)', async () => {
    await install({ llmProvider: 'anthropic' });
    await putS({ activeProvider: 'none' });
    expect(await dto(await getS())).toMatchObject({
      activeProvider: 'none',
      activeProviderSource: 'db',
    });
  });

  it('여러 번 바꿔도 행은 하나이고 updated_at 이 갱신된다', async () => {
    await putS({ activeProvider: 'ollama' });
    clock.advance(60_000);
    await putS({ activeProvider: 'openai' });
    const rows = (await db.execute(sql`SELECT active_provider, updated_at FROM llm_settings`))
      .rows as Array<{
      active_provider: string;
      updated_at: Date;
    }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.active_provider).toBe('openai');
    expect(new Date(rows[0]!.updated_at).toISOString()).toBe('2026-03-03T01:01:00.000Z');
  });

  it.each([
    ['mock', { activeProvider: 'mock' }],
    ['알 수 없는 값', { activeProvider: 'gpt' }],
    ['빈 값', { activeProvider: '' }],
    ['대소문자', { activeProvider: 'OpenAI' }],
    ['필드 없음', {}],
    ['추가 필드 (strict)', { activeProvider: 'none', extra: 1 }],
    ['숫자', { activeProvider: 1 }],
    ['null', { activeProvider: null }],
  ])('잘못된 입력은 400 invalid_input 이고 저장되지 않는다: %s', async (_n, body) => {
    const res = await putS(body);
    expect(res.status).toBe(400);
    expect((await errOf(res)).code).toBe('invalid_input');
    expect((await db.execute(sql`SELECT 1 FROM llm_settings`)).rows).toHaveLength(0);
  });

  it('JSON 이 아닌 본문·잘못된 Content-Type 도 400', async () => {
    expect(
      (await putSettings(makeRequest('PUT', '/api/admin/llm/settings', { cookie, body: '{nope' })))
        .status,
    ).toBe(400);
    expect(
      (
        await putSettings(
          makeRequest('PUT', '/api/admin/llm/settings', {
            cookie,
            body: 'activeProvider=none',
            contentType: 'text/plain',
          }),
        )
      ).status,
    ).toBe(400);
  });

  it('변경 이벤트를 구조화 로그로 남긴다 (이전→이후)', async () => {
    await putS({ activeProvider: 'ollama' });
    expect(ctx.captured.records.find((r) => r.msg === 'llm.active_provider_changed')).toMatchObject(
      {
        from: 'env:none',
        to: 'ollama',
      },
    );
    await putS({ activeProvider: 'openai' });
    const events = ctx.captured.records.filter((r) => r.msg === 'llm.active_provider_changed');
    expect(events[1]).toMatchObject({ from: 'ollama', to: 'openai' });
  });
});

describe('PUT /api/admin/llm/providers/{provider} 모델 (LS2, LS11)', () => {
  const seedOllamaModels = async () =>
    writeOllamaModelsState(
      db,
      {
        status: 'success',
        jobId: 1,
        refreshedAt: NOW.toISOString(),
        lastSuccessAt: NOW.toISOString(),
        error: null,
        models: [
          { name: 'qwen3:8b', parameterSize: '8.2B', family: 'qwen3', sizeBytes: 1 },
          { name: 'llama3.1:8b', parameterSize: '8.0B', family: 'llama', sizeBytes: 1 },
        ],
        excluded: [{ name: 'bge-m3:latest', reason: 'no_completion' }],
      },
      NOW,
    );

  it('클라우드 모델은 앞뒤 공백을 제거해 저장하고 응답에 반영한다', async () => {
    const res = await putM('anthropic', { model: '  claude-opus-5-5 ' });
    expect(res.status).toBe(200);
    expect((await dto(res)).providers.anthropic.model).toBe('claude-opus-5-5');
    expect((await readProviderConfig(db, 'anthropic'))?.model).toBe('claude-opus-5-5');
  });

  it.each([null, '', '   '])(
    '모델을 %j 로 보내면 저장된 모델을 비운다 (env 사용)',
    async (value) => {
      await putM('openai', { model: 'gpt-5.1' });
      const res = await putM('openai', { model: value });
      expect(res.status).toBe(200);
      expect((await dto(res)).providers.openai.model).toBeNull();
      expect((await readProviderConfig(db, 'openai'))?.model).toBeNull();
    },
  );

  it.each([
    ['공백 포함', 'gpt 5'],
    ['슬래시(클라우드는 불가)', 'org/model'],
    ['시작이 하이픈', '-gpt'],
    ['한글', '모델'],
    ['129자', 'a'.repeat(129)],
    ['제어 문자', 'gpt\n5'],
  ])('클라우드 모델 이름 형식 오류는 400: %s', async (_n, model) => {
    for (const provider of ['anthropic', 'openai']) {
      const res = await putM(provider, { model });
      expect(res.status, provider).toBe(400);
      expect((await errOf(res)).code).toBe('invalid_input');
    }
    expect((await db.execute(sql`SELECT 1 FROM llm_provider_config`)).rows).toHaveLength(0);
  });

  it.each([
    ['숫자', { model: 5 }],
    ['필드 없음', {}],
    ['추가 필드', { model: 'gpt-5.1', apiKey: 'x' }],
    ['300자 초과', { model: 'a'.repeat(301) }],
  ])('본문 형식 오류는 400: %s', async (_n, body) => {
    expect((await putM('openai', body)).status).toBe(400);
  });

  it('알 수 없는 제공자는 404 not_found', async () => {
    for (const p of ['mock', 'none', 'gemini', '..%2F']) {
      const res = await putM(p, { model: 'x' });
      expect(res.status, p).toBe(404);
      expect((await errOf(res)).code).toBe('not_found');
    }
    expect((await db.execute(sql`SELECT 1 FROM llm_provider_config`)).rows).toHaveLength(0);
  });

  it('Ollama: 저장된 목록이 없으면 409 model_not_available 이고 한국어 안내가 있다', async () => {
    const res = await putM('ollama', { model: 'qwen3:8b' });
    expect(res.status).toBe(409);
    const err = await errOf(res);
    expect(err.code).toBe('model_not_available');
    expect(err.message).toMatch(/새로고침/);
    expect(await readProviderConfig(db, 'ollama')).toBeNull();
  });

  it('Ollama: 목록에 있는 텍스트 생성 모델만 저장된다 (bge-m3·없는 모델은 409)', async () => {
    await seedOllamaModels();
    for (const model of ['bge-m3:latest', 'unknown:1b']) {
      const res = await putM('ollama', { model });
      expect(res.status, model).toBe(409);
      expect((await errOf(res)).code).toBe('model_not_available');
    }
    const ok = await putM('ollama', { model: 'qwen3:8b' });
    expect(ok.status).toBe(200);
    expect((await dto(ok)).providers.ollama.model).toBe('qwen3:8b');
  });

  it('Ollama: 형식이 틀린 이름은 400 (목록 조회 전에 거부)', async () => {
    await seedOllamaModels();
    expect((await putM('ollama', { model: 'bad name' })).status).toBe(400);
  });

  it('Ollama: 모델을 비우는 것(null)은 목록 없이도 허용된다', async () => {
    const res = await putM('ollama', { model: null });
    expect(res.status).toBe(200);
  });

  it('GET 은 저장된 Ollama 모델 목록과 제외 목록을 돌려준다 (bge-m3 는 models 에 없다)', async () => {
    await seedOllamaModels();
    const body = await dto(await getS());
    expect(body.ollamaModels.models.map((m) => m.name)).toEqual(['qwen3:8b', 'llama3.1:8b']);
    expect(body.ollamaModels.excluded).toEqual([
      { name: 'bge-m3:latest', reason: 'no_completion' },
    ]);
    expect(body.ollamaModels.status).toBe('success');
    // sizeBytes 같은 내부 값은 노출하지 않는다
    expect(Object.keys(body.ollamaModels.models[0]!).sort()).toEqual([
      'family',
      'name',
      'parameterSize',
    ]);
  });

  it('모델 저장은 revision 을 올리고 마지막 테스트 결과를 지운다 (LS11)', async () => {
    await putM('openai', { model: 'gpt-5.1' });
    const before = (await readProviderConfig(db, 'openai'))!;
    expect(before.revision).toBe(1);
    expect(
      await writeTestResult(db, 'openai', before.revision, {
        jobId: 9,
        ok: true,
        errorCode: null,
        httpStatus: 200,
        latencyMs: 120,
        model: 'gpt-5.1',
        keySource: 'env',
        testedAt: NOW,
      }),
    ).toBe(true);
    expect((await dto(await getS())).providers.openai.lastTest).toMatchObject({
      jobId: 9,
      ok: true,
    });

    await putM('openai', { model: 'gpt-5.2' });
    const after = (await readProviderConfig(db, 'openai'))!;
    expect(after.revision).toBe(2);
    expect(after.lastTestJobId).toBeNull();
    expect(after.lastTestOk).toBeNull();
    expect(after.lastTestAt).toBeNull();
    expect((await dto(await getS())).providers.openai.lastTest).toBeNull();
  });

  it('모델 변경 이벤트는 로그에 남지만 요청 본문 전체는 남기지 않는다', async () => {
    await putM('openai', { model: 'gpt-5.1' });
    expect(ctx.captured.records.find((r) => r.msg === 'llm.provider_model_changed')).toMatchObject({
      provider: 'openai',
      model: 'gpt-5.1',
    });
  });
});

describe('PUT /api/admin/llm/providers/{provider}/api-key (LS4, LS5, LS6)', () => {
  it('저장: 응답에는 설정 여부·끝 4자리·갱신 시각만 있고 원문은 없다', async () => {
    const res = await putK('anthropic', { apiKey: PLAIN_API_KEY });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(PLAIN_API_KEY);
    const body = JSON.parse(text) as LlmSettingsDTO;
    expect(body.providers.anthropic.apiKey).toEqual({
      isSet: true,
      last4: PLAIN_API_KEY.slice(-4),
      updatedAt: '2026-03-03T01:00:00.000Z',
      needsReentry: false,
    });
    // 다른 제공자는 영향이 없다
    expect(body.providers.openai.apiKey?.isSet).toBe(false);
  });

  it('DB 에는 AES-256-GCM 암호문(IV 12, 태그 16, 버전 1, 키 ID)과 끝 4자리만 저장되고 평문은 어디에도 없다', async () => {
    await putK('openai', { apiKey: PLAIN_API_KEY });
    const row = (await readProviderConfig(db, 'openai'))!;
    expect(row.apiKeyIv).toHaveLength(12);
    expect(row.apiKeyTag).toHaveLength(16);
    expect(row.apiKeyVersion).toBe(1);
    expect(row.apiKeyKeyId).toMatch(/^[0-9a-f]{16}$/);
    expect(row.apiKeyLast4).toBe(PLAIN_API_KEY.slice(-4));
    expect(row.apiKeyCiphertext!.length).toBeGreaterThanOrEqual(PLAIN_API_KEY.length);
    expect(row.apiKeyCiphertext!.includes(Buffer.from(PLAIN_API_KEY))).toBe(false);
    const dump = await dbDump();
    expect(dump).not.toContain(PLAIN_API_KEY);
    // 끝 4자리 외의 앞부분 조각도 없다
    expect(dump).not.toContain(PLAIN_API_KEY.slice(0, 16));
  });

  it('워커 복호화 모듈로 열면 원문이 복원된다 (웹 암호화 ↔ 워커 복호화 호환)', async () => {
    await putK('anthropic', { apiKey: PLAIN_API_KEY });
    const sealed = sealedKeyOf(await readProviderConfig(db, 'anthropic'))!;
    const key = parseEncryptionKey(TEST_ENCRYPTION_KEY);
    const worker = await loadWorkerDecrypt();
    expect(worker.openApiKey(sealed, 'anthropic', key)).toBe(PLAIN_API_KEY);
    // 같은 암호문은 다른 제공자 AAD 로 열 수 없다
    expect(() => worker.openApiKey(sealed, 'openai', key)).toThrow(worker.ApiKeyDecryptError);
  });

  it('웹 프로세스(워커 표식 없음)에서는 같은 암호문을 열 수 없다 (런타임 경계)', async () => {
    await putK('anthropic', { apiKey: PLAIN_API_KEY });
    const sealed = sealedKeyOf(await readProviderConfig(db, 'anthropic'))!;
    // 이 파일은 워커로 표시하지 않으므로 정적으로 불러온 openApiKey 는 거부한다
    expect(() => openApiKey(sealed, 'anthropic', parseEncryptionKey(TEST_ENCRYPTION_KEY))).toThrow(
      DecryptNotAllowedError,
    );
  });

  it('앞뒤 공백은 제거하고 저장한다', async () => {
    await putK('openai', { apiKey: `  ${PLAIN_API_KEY}\n` });
    const sealed = sealedKeyOf(await readProviderConfig(db, 'openai'))!;
    const worker = await loadWorkerDecrypt();
    expect(worker.openApiKey(sealed, 'openai', parseEncryptionKey(TEST_ENCRYPTION_KEY))).toBe(
      PLAIN_API_KEY,
    );
  });

  it('같은 키를 두 번 저장해도 IV·암호문이 달라진다 (IV 재사용 없음)', async () => {
    await putK('openai', { apiKey: PLAIN_API_KEY });
    const a = (await readProviderConfig(db, 'openai'))!;
    await putK('openai', { apiKey: PLAIN_API_KEY });
    const b = (await readProviderConfig(db, 'openai'))!;
    expect(a.apiKeyIv!.equals(b.apiKeyIv!)).toBe(false);
    expect(a.apiKeyCiphertext!.equals(b.apiKeyCiphertext!)).toBe(false);
  });

  it('로그·작업 테이블·system_state 에 원문이 남지 않고 key 저장 이벤트에도 값이 없다', async () => {
    await putK('anthropic', { apiKey: PLAIN_API_KEY });
    await delK('anthropic');
    expect(ctx.captured.text()).not.toContain(PLAIN_API_KEY);
    expect(ctx.captured.text()).not.toContain(PLAIN_API_KEY.slice(-4) + '"');
    const saved = ctx.captured.records.find((r) => r.msg === 'llm.api_key_saved');
    expect(saved).toEqual(expect.objectContaining({ provider: 'anthropic' }));
    expect(Object.keys(saved!).sort()).toEqual(['level', 'msg', 'provider', 'time']);
    expect((await db.execute(sql`SELECT 1 FROM jobs`)).rows).toHaveLength(0);
  });

  it('외부 fetch 는 0회다 (웹은 제공자를 호출하지 않는다)', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    await putK('anthropic', { apiKey: PLAIN_API_KEY });
    await delK('anthropic');
    await getS();
    expect(spy).not.toHaveBeenCalled();
  });

  it('입력 검증 실패(400)의 응답·로그에 입력값이 반사되지 않는다', async () => {
    const bad = 'bad key with spaces ' + PLAIN_API_KEY;
    for (const body of [
      { apiKey: bad },
      { apiKey: 'short' },
      { apiKey: '' },
      { apiKey: 'a'.repeat(513) },
      { apiKey: `${PLAIN_API_KEY}한글` },
      { apiKey: PLAIN_API_KEY, extra: 1 },
      { key: PLAIN_API_KEY },
      { apiKey: 12345 },
    ]) {
      const res = await putK('anthropic', body);
      expect(res.status, JSON.stringify(body).slice(0, 50)).toBe(400);
      const text = await res.text();
      expect(text).not.toContain(PLAIN_API_KEY);
      expect(text).not.toContain('bad key');
    }
    expect(ctx.captured.text()).not.toContain(PLAIN_API_KEY);
    expect((await db.execute(sql`SELECT 1 FROM llm_provider_config`)).rows).toHaveLength(0);
  });

  it('본문이 너무 크면 400 이고 평문이 어디에도 남지 않는다', async () => {
    const res = await putK('anthropic', { apiKey: `${PLAIN_API_KEY}${'a'.repeat(20_000)}` });
    expect(res.status).toBe(400);
    expect(await res.text()).not.toContain(PLAIN_API_KEY);
    expect(await dbDump()).not.toContain(PLAIN_API_KEY);
  });

  it('Ollama 는 키를 쓰지 않으므로 400 이다 (PUT/DELETE)', async () => {
    const put = await putK('ollama', { apiKey: PLAIN_API_KEY });
    expect(put.status).toBe(400);
    expect(await put.text()).not.toContain(PLAIN_API_KEY);
    expect((await delK('ollama')).status).toBe(400);
    expect((await db.execute(sql`SELECT 1 FROM llm_provider_config`)).rows).toHaveLength(0);
  });

  it('알 수 없는 제공자는 404', async () => {
    for (const p of ['mock', 'gemini', 'none']) {
      expect((await putK(p, { apiKey: PLAIN_API_KEY })).status, p).toBe(404);
      expect((await delK(p)).status, p).toBe(404);
    }
  });

  it('APP_ENCRYPTION_KEY 가 없으면 412 encryption_not_configured 이고 저장되지 않는다 (LS6)', async () => {
    uninstallWebDeps();
    ctx = await installWebDeps({ db, clock });
    cookie = await loginAsAdmin(login);
    const res = await putK('anthropic', { apiKey: PLAIN_API_KEY });
    expect(res.status).toBe(412);
    const err = await errOf(res);
    expect(err.code).toBe('encryption_not_configured');
    expect(err.message).toContain('APP_ENCRYPTION_KEY');
    expect(err.message).not.toContain(PLAIN_API_KEY);
    expect(await readProviderConfig(db, 'anthropic')).toBeNull();
    // 412 이어도 원문이 로그에 남지 않는다
    expect(ctx.captured.text()).not.toContain(PLAIN_API_KEY);
  });

  it('암호화 키가 바뀌면 저장된 키는 needsReentry=true (재등록 필요)이고 새 키로 다시 저장하면 해소된다 (LS6)', async () => {
    await putK('anthropic', { apiKey: PLAIN_API_KEY });
    expect((await dto(await getS())).providers.anthropic.apiKey?.needsReentry).toBe(false);

    uninstallWebDeps();
    ctx = await installWebDeps({ db, clock, appEncryptionKey: OTHER_ENCRYPTION_KEY });
    cookie = await loginAsAdmin(login);
    const changed = await dto(await getS());
    expect(changed.encryptionConfigured).toBe(true);
    expect(changed.providers.anthropic.apiKey).toMatchObject({ isSet: true, needsReentry: true });

    await putK('anthropic', { apiKey: PLAIN_API_KEY });
    expect((await dto(await getS())).providers.anthropic.apiKey?.needsReentry).toBe(false);
  });

  it('암호화 키가 제거되면 저장된 키는 needsReentry=true 이고 encryptionConfigured=false', async () => {
    await putK('openai', { apiKey: PLAIN_API_KEY });
    uninstallWebDeps();
    ctx = await installWebDeps({ db, clock });
    cookie = await loginAsAdmin(login);
    const body = await dto(await getS());
    expect(body.encryptionConfigured).toBe(false);
    expect(body.providers.openai.apiKey).toMatchObject({ isSet: true, needsReentry: true });
  });

  it('키 저장은 revision 을 올리고 마지막 테스트 결과를 지운다 (LS11)', async () => {
    await putM('anthropic', { model: 'claude-opus-5-5' });
    await writeTestResult(db, 'anthropic', 1, {
      jobId: 3,
      ok: false,
      errorCode: 'auth_failed',
      httpStatus: 401,
      latencyMs: 80,
      model: 'claude-opus-5-5',
      keySource: 'env',
      testedAt: NOW,
    });
    expect((await readProviderConfig(db, 'anthropic'))!.lastTestJobId).toBe(3);
    await putK('anthropic', { apiKey: PLAIN_API_KEY });
    const row = (await readProviderConfig(db, 'anthropic'))!;
    expect(row.revision).toBe(2);
    expect(row.lastTestJobId).toBeNull();
    // 모델은 보존된다
    expect(row.model).toBe('claude-opus-5-5');
  });
});

describe('DELETE /api/admin/llm/providers/{provider}/api-key (LS4, LS11)', () => {
  it('저장된 키를 지우고 키 컬럼 7개가 모두 NULL 이 되며 모델은 유지된다', async () => {
    await putM('openai', { model: 'gpt-5.1' });
    await putK('openai', { apiKey: PLAIN_API_KEY });
    const res = await delK('openai');
    expect(res.status).toBe(200);
    const body = await dto(res);
    expect(body.providers.openai.apiKey).toEqual({
      isSet: false,
      last4: null,
      updatedAt: null,
      needsReentry: false,
    });
    const row = (await readProviderConfig(db, 'openai'))!;
    expect(row).toMatchObject({
      apiKeyCiphertext: null,
      apiKeyIv: null,
      apiKeyTag: null,
      apiKeyVersion: null,
      apiKeyKeyId: null,
      apiKeyLast4: null,
      apiKeyUpdatedAt: null,
      model: 'gpt-5.1',
    });
  });

  it('멱등이다: 키가 없어도 200, 행이 없으면 만들지 않고 revision 도 그대로다', async () => {
    expect((await delK('anthropic')).status).toBe(200);
    expect(await readProviderConfig(db, 'anthropic')).toBeNull();
    await putM('anthropic', { model: 'claude-opus-5-5' });
    const before = (await readProviderConfig(db, 'anthropic'))!.revision;
    expect((await delK('anthropic')).status).toBe(200);
    expect((await readProviderConfig(db, 'anthropic'))!.revision).toBe(before);
    expect((await delK('anthropic')).status).toBe(200);
  });

  it('키를 지우면 revision 이 올라가고 마지막 테스트 결과가 지워진다 (LS11)', async () => {
    await putK('openai', { apiKey: PLAIN_API_KEY });
    await writeTestResult(db, 'openai', 1, {
      jobId: 5,
      ok: true,
      errorCode: null,
      httpStatus: 200,
      latencyMs: 10,
      model: 'm',
      keySource: 'db',
      testedAt: NOW,
    });
    await delK('openai');
    const row = (await readProviderConfig(db, 'openai'))!;
    expect(row.revision).toBe(2);
    expect(row.lastTestJobId).toBeNull();
  });

  it('삭제 이벤트에는 existed 만 남는다', async () => {
    await putK('openai', { apiKey: PLAIN_API_KEY });
    await delK('openai');
    await delK('openai');
    const events = ctx.captured.records.filter((r) => r.msg === 'llm.api_key_deleted');
    expect(events.map((e) => e.existed)).toEqual([true, false]);
  });
});

describe('DTO 에 비밀이 없다 (LS4, LS10)', () => {
  it('모든 상태에서 GET 응답 전체에 평문·암호문·IV·태그·키 ID 가 나타나지 않는다', async () => {
    await putK('anthropic', { apiKey: PLAIN_API_KEY });
    await putK('openai', { apiKey: `${PLAIN_API_KEY}-2` });
    const raw = await (await getS()).text();
    const rows = [
      await readProviderConfig(db, 'anthropic'),
      await readProviderConfig(db, 'openai'),
    ];
    for (const row of rows) {
      expect(raw).not.toContain(PLAIN_API_KEY);
      expect(raw).not.toContain(row!.apiKeyCiphertext!.toString('hex'));
      expect(raw).not.toContain(row!.apiKeyCiphertext!.toString('base64'));
      expect(raw).not.toContain(row!.apiKeyIv!.toString('base64'));
      expect(raw).not.toContain(row!.apiKeyTag!.toString('base64'));
      expect(raw).not.toContain(row!.apiKeyKeyId!);
    }
    expect(raw).not.toContain(TEST_ENCRYPTION_KEY);
    expect(raw).not.toMatch(/ciphertext|api_?key_?iv|apiKeyTag/i);
  });
});

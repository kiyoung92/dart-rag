// M3 LLM 설정 E2E 시드·워커 시뮬레이션: 테스트 DB 에 직접 쓴다 (실제 워커·Ollama·제공자 호출 없음).
// E2E 에는 워커가 없으므로 작업 결과는 같은 jobId 로 결과 행을 쓰고 작업을 완료 처리해 흉내 낸다.
import { sql } from 'drizzle-orm';
import type { Db } from '../../../src/db/client';

/** llm_* 테이블, Ollama 목록 상태, LLM 작업을 모두 비운다 */
export async function resetLlmData(db: Db): Promise<void> {
  await db.execute(sql`TRUNCATE TABLE llm_settings, llm_provider_config RESTART IDENTITY CASCADE`);
  await db.execute(sql`DELETE FROM system_state WHERE key = 'llm_ollama_models'`);
  await db.execute(sql`DELETE FROM jobs WHERE queue LIKE 'llm.%'`);
}

export async function setActiveProvider(db: Db, provider: string): Promise<void> {
  await db.execute(sql`
    INSERT INTO llm_settings (id, active_provider) VALUES (1, ${provider})
    ON CONFLICT (id) DO UPDATE SET active_provider = EXCLUDED.active_provider`);
}

export async function setProviderModelRow(db: Db, provider: string, model: string): Promise<void> {
  await db.execute(sql`
    INSERT INTO llm_provider_config (provider, model, revision) VALUES (${provider}, ${model}, 1)
    ON CONFLICT (provider) DO UPDATE SET model = EXCLUDED.model, revision = llm_provider_config.revision + 1`);
}

/** 실제 Ollama 0.x 구성(4개 텍스트 모델 + bge-m3 임베딩 전용)을 저장된 모델 목록으로 심는다 */
export async function seedOllamaModels(
  db: Db,
  opts: { jobId?: number; status?: 'success' | 'failed'; error?: string | null } = {},
): Promise<void> {
  const value = {
    status: opts.status ?? 'success',
    jobId: opts.jobId ?? 1,
    refreshedAt: '2026-12-02T01:00:00.000Z',
    lastSuccessAt: '2026-12-02T01:00:00.000Z',
    error: opts.error ?? null,
    models: [
      { name: 'exaone3.5:7.8b', parameterSize: '7.8B', family: 'exaone', sizeBytes: 4_800_000_000 },
      { name: 'llama3.1:8b', parameterSize: '8.0B', family: 'llama', sizeBytes: 4_920_753_328 },
      { name: 'qwen2.5:7b', parameterSize: '7.6B', family: 'qwen2', sizeBytes: 4_683_087_332 },
      { name: 'qwen3:8b', parameterSize: '8.2B', family: 'qwen3', sizeBytes: 5_225_388_164 },
    ],
    excluded: [{ name: 'bge-m3:latest', reason: 'no_completion' }],
  };
  await db.execute(sql`
    INSERT INTO system_state (key, value, updated_at)
    VALUES ('llm_ollama_models', ${JSON.stringify(value)}::jsonb, now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`);
}

/** 현재 암호화 키로는 열 수 없는 저장 키 행 (키 ID 불일치 → 재등록 필요 표시용). 암호문은 합성 바이트 */
export async function seedForeignKeyRow(db: Db, provider: 'anthropic' | 'openai'): Promise<void> {
  await db.execute(sql`
    INSERT INTO llm_provider_config
      (provider, revision, api_key_ciphertext, api_key_iv, api_key_tag, api_key_version,
       api_key_key_id, api_key_last4, api_key_updated_at)
    VALUES (${provider}, 1, decode(repeat('ab', 30), 'hex'), decode(repeat('cd', 12), 'hex'),
            decode(repeat('ef', 16), 'hex'), 1, 'ffffffffffffffff', 'wxyz', now())
    ON CONFLICT (provider) DO NOTHING`);
}

/** 작업이 등록될 때까지 기다려 jobId 를 돌려준다 */
export async function waitForJob(
  db: Db,
  queue: string,
  dedupeKey: string,
  timeoutMs = 10_000,
): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await db.execute(
      sql`SELECT id FROM jobs WHERE queue = ${queue} AND dedupe_key = ${dedupeKey} AND status IN ('queued','running') ORDER BY id DESC LIMIT 1`,
    );
    const row = res.rows[0] as { id: number | string } | undefined;
    if (row) return Number(row.id);
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`${queue} 작업이 등록되지 않았습니다`);
}

/** 작업을 성공 상태로 완료 처리한다 (대기·실행 중 → 폴링이 '완료' 로 판단하게) */
export async function completeJob(db: Db, jobId: number): Promise<void> {
  await db.execute(sql`
    UPDATE jobs SET status = 'succeeded', attempts = 1, locked_by = NULL, locked_until = NULL,
                    finished_at = now(), updated_at = now()
    WHERE id = ${jobId}`);
}

/** 연결 테스트 결과를 워커처럼 기록하고 작업을 완료한다 */
export async function finishConnectionTest(
  db: Db,
  jobId: number,
  provider: 'ollama' | 'anthropic' | 'openai',
  result: {
    ok: boolean;
    errorCode?: string | null;
    httpStatus?: number | null;
    latencyMs?: number | null;
    model?: string | null;
    keySource?: 'db' | 'env' | null;
  },
): Promise<void> {
  await db.execute(sql`
    INSERT INTO llm_provider_config (provider) VALUES (${provider}) ON CONFLICT (provider) DO NOTHING`);
  await db.execute(sql`
    UPDATE llm_provider_config SET
      last_test_job_id = ${jobId}, last_test_ok = ${result.ok},
      last_test_error_code = ${result.errorCode ?? null}, last_test_http_status = ${result.httpStatus ?? null},
      last_test_latency_ms = ${result.latencyMs ?? null}, last_test_model = ${result.model ?? null},
      last_test_key_source = ${result.keySource ?? null}, last_test_at = now()
    WHERE provider = ${provider}`);
  await completeJob(db, jobId);
}

/** 모델 목록 새로고침 결과를 워커처럼 기록하고 작업을 완료한다 */
export async function finishModelsRefresh(
  db: Db,
  jobId: number,
  opts: { status?: 'success' | 'failed'; error?: string | null } = {},
): Promise<void> {
  await seedOllamaModels(db, { jobId, status: opts.status, error: opts.error });
  await completeJob(db, jobId);
}

/** 대기 중 작업을 직접 등록한다 (이미 실행 중인 작업이 있는 상태 만들기) */
export async function enqueueRaw(
  db: Db,
  queue: string,
  payload: unknown,
  dedupeKey: string,
): Promise<number> {
  const res = await db.execute(sql`
    INSERT INTO jobs (queue, payload, status, dedupe_key, max_attempts)
    VALUES (${queue}, ${JSON.stringify(payload)}::jsonb, 'queued', ${dedupeKey}, 1)
    RETURNING id`);
  return Number((res.rows[0] as { id: number | string }).id);
}

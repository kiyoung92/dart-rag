// GET /api/admin/llm/settings — LLM 설정 조회 (관리자, LS1)
// PUT /api/admin/llm/settings — 활성 제공자 변경 { activeProvider: 'none'|'ollama'|'anthropic'|'openai' }
// 응답 200 LlmSettingsDTO. 오류: 400 invalid_input ('mock' 포함), 401, 403
import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { upsertActiveProvider } from '@/core/llm-settings/repository';
import { LLM_ACTIVE_PROVIDERS } from '@/lib/llm-settings';
import { requireAdmin } from '@/server/auth/require-admin';
import { jsonResponse, parseJsonBody, runRoute } from '@/server/http';
import { buildLlmSettingsDTO } from '@/server/queries/llm-settings';

// mock 은 env 로만 켤 수 있다 (화면·API 로 저장 불가)
const bodySchema = z.object({ activeProvider: z.enum(LLM_ACTIVE_PROVIDERS) }).strict();

export async function GET(req: NextRequest) {
  return runRoute(async ({ db, webEnv, commonEnv }) => {
    await requireAdmin(req);
    return jsonResponse(await buildLlmSettingsDTO(db, webEnv(), commonEnv()));
  });
}

export async function PUT(req: NextRequest) {
  return runRoute(async ({ db, clock, logger, webEnv, commonEnv }) => {
    await requireAdmin(req);
    const { activeProvider } = await parseJsonBody(req, bodySchema);
    const env = commonEnv();
    const before = await upsertActiveProvider(db, activeProvider, clock.now());
    logger.info('llm.active_provider_changed', {
      from: before ?? `env:${env.LLM_PROVIDER}`,
      to: activeProvider,
    });
    return jsonResponse(await buildLlmSettingsDTO(db, webEnv(), env));
  });
}

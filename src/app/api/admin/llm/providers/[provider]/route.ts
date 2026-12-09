// PUT /api/admin/llm/providers/{provider} — 제공자 모델 저장 (관리자, LS2)
// 요청 { model: string | null } (앞뒤 공백 제거, null 또는 '' 이면 env 설정 사용)
// 응답 200 LlmSettingsDTO
// 오류: 400 (모델 이름 형식), 401, 403, 404 not_found (알 수 없는 제공자),
//       409 model_not_available (Ollama 모델이 저장된 텍스트 생성 모델 목록에 없음)
// 모델을 바꾸면 revision 이 올라가고 마지막 연결 테스트 결과가 지워진다 (LS11)
import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { readOllamaModelsState, setProviderModel } from '@/core/llm-settings/repository';
import { isLlmProviderId, isValidModelName } from '@/lib/llm-settings';
import { requireAdmin } from '@/server/auth/require-admin';
import { HttpError, jsonResponse, parseJsonBody, runRoute } from '@/server/http';
import { buildLlmSettingsDTO } from '@/server/queries/llm-settings';

const bodySchema = z.object({ model: z.string().max(300).nullable() }).strict();

export async function PUT(req: NextRequest, { params }: { params: Promise<{ provider: string }> }) {
  return runRoute(async ({ db, clock, logger, webEnv, commonEnv }) => {
    await requireAdmin(req);
    const provider = (await params).provider;
    if (!isLlmProviderId(provider)) {
      throw new HttpError(404, 'not_found', '알 수 없는 LLM 제공자입니다.');
    }
    const body = await parseJsonBody(req, bodySchema);
    const trimmed = body.model?.trim() ?? '';
    const model = trimmed === '' ? null : trimmed;
    if (model !== null && !isValidModelName(provider, model)) {
      throw new HttpError(400, 'invalid_input', '모델 이름 형식이 올바르지 않습니다.');
    }
    if (provider === 'ollama' && model !== null) {
      // 워커가 읽어 온 텍스트 생성 가능 모델만 저장할 수 있다
      const state = await readOllamaModelsState(db);
      if (!state?.models.some((m) => m.name === model)) {
        throw new HttpError(
          409,
          'model_not_available',
          '선택한 모델이 저장된 Ollama 모델 목록에 없습니다. 목록을 새로고침하세요.',
        );
      }
    }
    await setProviderModel(db, provider, model, clock.now());
    logger.info('llm.provider_model_changed', { provider, model });
    return jsonResponse(await buildLlmSettingsDTO(db, webEnv(), commonEnv()));
  });
}

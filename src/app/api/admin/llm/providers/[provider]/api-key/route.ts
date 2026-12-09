// PUT    /api/admin/llm/providers/{provider}/api-key — API 키 저장 { apiKey } (관리자, LS4)
// DELETE /api/admin/llm/providers/{provider}/api-key — API 키 삭제 (멱등)
// 응답 200 LlmSettingsDTO (키는 끝 4자리만)
// 오류: 400 (키 형식, provider=ollama), 401, 403, 404 not_found (알 수 없는 제공자),
//       412 encryption_not_configured (서버에 APP_ENCRYPTION_KEY 없음, PUT 만)
// 보안
// - 웹은 암호화만 한다 (src/core/llm-settings/secret-box.ts). 원문은 DB·로그·작업 페이로드·응답에 남지 않는다.
// - 요청 본문은 로그에 남기지 않고, 검증 직후 원문을 로거 마스킹 대상으로 등록한다 (방어 심층화).
import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { deleteProviderApiKey, setProviderApiKey } from '@/core/llm-settings/repository';
import { apiKeyLast4, encryptApiKey, parseEncryptionKey } from '@/core/llm-settings/secret-box';
import { registerSecret } from '@/core/shared/logger';
import {
  API_KEY_RE,
  isApiKeyProvider,
  isLlmProviderId,
  type ApiKeyProviderId,
} from '@/lib/llm-settings';
import { requireAdmin } from '@/server/auth/require-admin';
import { HttpError, jsonResponse, parseJsonBody, runRoute } from '@/server/http';
import { buildLlmSettingsDTO } from '@/server/queries/llm-settings';

const bodySchema = z.object({ apiKey: z.string().max(2048) }).strict();

/** 경로의 제공자 검사: 모르는 값 404, Ollama(키 없음) 400 */
async function keyProviderOf(params: Promise<{ provider: string }>): Promise<ApiKeyProviderId> {
  const provider = (await params).provider;
  if (!isLlmProviderId(provider)) {
    throw new HttpError(404, 'not_found', '알 수 없는 LLM 제공자입니다.');
  }
  if (!isApiKeyProvider(provider)) {
    throw new HttpError(400, 'invalid_input', '이 제공자는 API 키를 사용하지 않습니다.');
  }
  return provider;
}

export async function PUT(req: NextRequest, { params }: { params: Promise<{ provider: string }> }) {
  return runRoute(async ({ db, clock, logger, webEnv, commonEnv }) => {
    await requireAdmin(req);
    const provider = await keyProviderOf(params);
    const body = await parseJsonBody(req, bodySchema);
    const apiKey = body.apiKey.trim();
    if (!API_KEY_RE.test(apiKey)) {
      // 입력값은 메시지에 넣지 않는다
      throw new HttpError(
        400,
        'invalid_input',
        'API 키 형식이 올바르지 않습니다 (공백 없는 20–512자).',
      );
    }
    registerSecret(apiKey);

    const env = webEnv();
    if (!env.APP_ENCRYPTION_KEY) {
      throw new HttpError(
        412,
        'encryption_not_configured',
        '서버에 APP_ENCRYPTION_KEY 가 설정되지 않아 API 키를 저장할 수 없습니다.',
      );
    }
    const key = parseEncryptionKey(env.APP_ENCRYPTION_KEY);
    try {
      const sealed = encryptApiKey(apiKey, provider, key);
      await setProviderApiKey(db, provider, sealed, apiKeyLast4(apiKey), clock.now());
    } finally {
      key.fill(0);
    }
    logger.info('llm.api_key_saved', { provider });
    return jsonResponse(await buildLlmSettingsDTO(db, env, commonEnv()));
  });
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ provider: string }> },
) {
  return runRoute(async ({ db, clock, logger, webEnv, commonEnv }) => {
    await requireAdmin(req);
    const provider = await keyProviderOf(params);
    const existed = await deleteProviderApiKey(db, provider, clock.now());
    logger.info('llm.api_key_deleted', { provider, existed });
    return jsonResponse(await buildLlmSettingsDTO(db, webEnv(), commonEnv()));
  });
}

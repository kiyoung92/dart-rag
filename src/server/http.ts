// Route Handler 공용 HTTP 헬퍼.
// - 모든 오류 응답 본문: { error: { code, message(한국어) } }
// - 모든 API 응답은 캐시하지 않는다 (Cache-Control: no-store)
// - 알 수 없는 오류는 500 + 일반 문구만 반환하고, 상세는 마스킹 로거로만 남긴다 (스택/내부 정보 비노출)

import 'server-only';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { isAppError } from '@/core/shared/errors';
import type { Logger } from '@/core/shared/logger';
import type { ApiErrorBody, ApiErrorCode } from './contracts';
import { getServerDeps, type ServerDeps } from './deps';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

/** 요청 본문 최대 크기 (JSON 입력은 매우 작다) */
export const MAX_JSON_BODY_BYTES = 16 * 1024;

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: ApiErrorCode,
    message: string,
    readonly headers?: Record<string, string>,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

export const ERROR_MESSAGES = {
  invalid_input: '입력값이 올바르지 않습니다.',
  unauthorized: '관리자 로그인이 필요합니다.',
  forbidden: '허용되지 않은 요청입니다.',
  internal_error: '서버 오류가 발생했습니다. 잠시 후 다시 시도하세요.',
  config_error: '서버 설정 오류입니다. 관리자에게 문의하세요.',
} as const;

export function jsonResponse<T>(data: T, status = 200, headers?: Record<string, string>) {
  return NextResponse.json(data, { status, headers: { ...NO_STORE, ...headers } });
}

export function noContent(headers?: Record<string, string>) {
  return new NextResponse(null, { status: 204, headers: { ...NO_STORE, ...headers } });
}

export function errorResponse(
  status: number,
  code: ApiErrorCode,
  message: string,
  headers?: Record<string, string>,
) {
  const body: ApiErrorBody = { error: { code, message } };
  return NextResponse.json(body, { status, headers: { ...NO_STORE, ...headers } });
}

/** 예외를 오류 응답으로 변환 */
export function toErrorResponse(err: unknown, logger: Logger) {
  if (err instanceof HttpError) {
    return errorResponse(err.status, err.code, err.message, err.headers);
  }
  if (err instanceof z.ZodError) {
    return errorResponse(400, 'invalid_input', ERROR_MESSAGES.invalid_input);
  }
  if (isAppError(err)) {
    if (err.code === 'config_error') {
      // 설정 오류 상세(키 이름 등)는 로그에만 남긴다
      logger.error('http.config_error', { err });
      return errorResponse(500, 'config_error', ERROR_MESSAGES.config_error);
    }
    if (err.status >= 500) {
      logger.error('http.app_error', { err });
      return errorResponse(500, 'internal_error', ERROR_MESSAGES.internal_error);
    }
    return errorResponse(err.status, err.code as ApiErrorCode, err.message);
  }
  logger.error('http.unhandled_error', { err });
  return errorResponse(500, 'internal_error', ERROR_MESSAGES.internal_error);
}

/**
 * JSON 본문을 읽고 zod 로 검증한다. Content-Type 이 JSON 이 아니거나 크기 초과/파싱 실패/검증 실패면 400.
 */
export async function parseJsonBody<S extends z.ZodType>(
  req: NextRequest | Request,
  schema: S,
): Promise<z.infer<S>> {
  const contentType = req.headers.get('content-type') ?? '';
  if (!/^application\/json\b/i.test(contentType)) {
    throw new HttpError(400, 'invalid_input', 'Content-Type 은 application/json 이어야 합니다.');
  }
  const declared = Number(req.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > MAX_JSON_BODY_BYTES) {
    throw new HttpError(400, 'invalid_input', '요청 본문이 너무 큽니다.');
  }
  const text = await req.text();
  if (text.length > MAX_JSON_BODY_BYTES) {
    throw new HttpError(400, 'invalid_input', '요청 본문이 너무 큽니다.');
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new HttpError(400, 'invalid_input', ERROR_MESSAGES.invalid_input);
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw new HttpError(400, 'invalid_input', ERROR_MESSAGES.invalid_input);
  return parsed.data;
}

/** corp_code 입력 검증 (8자리 숫자) */
export const corpCodeSchema = z
  .string()
  .trim()
  .regex(/^[0-9]{8}$/, 'corp_code 는 8자리 숫자입니다.');

export const corpCodeBodySchema = z.object({ corpCode: corpCodeSchema }).strict();

/** PATCH /api/admin/workspace/companies/{corpCode} 본문 (대량보유 알림 켜기/끄기) */
export const largeHoldingAlertBodySchema = z.object({ largeHoldingAlert: z.boolean() }).strict();

/** 알림 ID 경로 파라미터 (1 이상 정수, 최대 16자리이며 Number.MAX_SAFE_INTEGER 이하) */
export const alertIdParamSchema = z
  .string()
  .regex(/^[1-9][0-9]{0,15}$/, '알림 ID 는 1 이상의 정수입니다.')
  .transform((v) => Number(v))
  .refine((n) => Number.isSafeInteger(n), '알림 ID 가 너무 큽니다.');

/** POST /api/admin/alerts/read-all 본문 (생략 가능, 빈 본문은 {} 로 취급) */
export const markAllReadBodySchema = z
  .object({
    upToId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  })
  .strict();

/**
 * 생략 가능한 JSON 본문을 읽고 zod 로 검증한다. 본문이 비어 있으면 {} 를 검증한다.
 * 본문이 있으면 parseJsonBody 와 같은 규칙(Content-Type, 크기, 파싱, 검증 → 실패 시 400)
 */
export async function parseOptionalJsonBody<S extends z.ZodType>(
  req: NextRequest | Request,
  schema: S,
): Promise<z.infer<S>> {
  const declared = Number(req.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > MAX_JSON_BODY_BYTES) {
    throw new HttpError(400, 'invalid_input', '요청 본문이 너무 큽니다.');
  }
  const text = await req.text();
  if (text.length > MAX_JSON_BODY_BYTES) {
    throw new HttpError(400, 'invalid_input', '요청 본문이 너무 큽니다.');
  }
  let json: unknown = {};
  if (text.trim() !== '') {
    const contentType = req.headers.get('content-type') ?? '';
    if (!/^application\/json\b/i.test(contentType)) {
      throw new HttpError(400, 'invalid_input', 'Content-Type 은 application/json 이어야 합니다.');
    }
    try {
      json = JSON.parse(text);
    } catch {
      throw new HttpError(400, 'invalid_input', ERROR_MESSAGES.invalid_input);
    }
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw new HttpError(400, 'invalid_input', ERROR_MESSAGES.invalid_input);
  return parsed.data;
}

/**
 * Route Handler 본문을 실행하고 예외를 표준 오류 응답으로 바꾼다.
 * 사용: export async function POST(req: NextRequest) { return runRoute(async (deps) => { ... }); }
 */
export async function runRoute(fn: (deps: ServerDeps) => Promise<Response>): Promise<Response> {
  const deps = getServerDeps();
  try {
    return await fn(deps);
  } catch (err) {
    return toErrorResponse(err, deps.logger);
  }
}

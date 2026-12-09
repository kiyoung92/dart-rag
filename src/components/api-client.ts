// 클라이언트 컴포넌트용 동일 출처 JSON API 호출 헬퍼.
// - 서버 오류 본문 { error: { code, message } } 의 message 를 그대로 화면에 표시할 수 있게 돌려준다.
// - 쿠키(세션)는 동일 출처 요청에 자동 포함된다. 다른 출처로는 호출하지 않는다.
import type { ApiErrorBody, ApiErrorCode } from '@/server/contracts';

export type ApiResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; code: ApiErrorCode | null; message: string; aborted: boolean };

const NETWORK_ERROR_MESSAGE =
  '서버에 연결할 수 없습니다. 네트워크 상태를 확인한 뒤 다시 시도하세요.';

function isApiErrorBody(value: unknown): value is ApiErrorBody {
  if (typeof value !== 'object' || value === null || !('error' in value)) return false;
  const err = (value as { error: unknown }).error;
  return (
    typeof err === 'object' &&
    err !== null &&
    typeof (err as { message?: unknown }).message === 'string' &&
    typeof (err as { code?: unknown }).code === 'string'
  );
}

export async function apiRequest<T = null>(
  path: string,
  init: {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    body?: unknown;
    signal?: AbortSignal;
  } = {},
): Promise<ApiResult<T>> {
  // 상대 경로(동일 출처)만 허용
  if (!path.startsWith('/')) throw new Error('apiRequest 는 동일 출처 경로만 허용합니다.');
  let res: Response;
  try {
    res = await fetch(path, {
      method: init.method ?? 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      // X-Requested-With: 변경 요청 CSRF 방어 — 다른 출처에서 이 헤더를 붙이려면 CORS 사전 요청이 필요하다
      headers:
        init.body === undefined
          ? { Accept: 'application/json', 'X-Requested-With': 'fetch' }
          : {
              Accept: 'application/json',
              'Content-Type': 'application/json',
              'X-Requested-With': 'fetch',
            },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: init.signal,
    });
  } catch (err) {
    const aborted = err instanceof DOMException && err.name === 'AbortError';
    return { ok: false, status: 0, code: null, message: NETWORK_ERROR_MESSAGE, aborted };
  }

  if (res.ok) {
    if (res.status === 204) return { ok: true, status: res.status, data: null as T };
    try {
      return { ok: true, status: res.status, data: (await res.json()) as T };
    } catch {
      return { ok: true, status: res.status, data: null as T };
    }
  }

  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (isApiErrorBody(body)) {
    return {
      ok: false,
      status: res.status,
      code: body.error.code,
      message: body.error.message,
      aborted: false,
    };
  }
  return {
    ok: false,
    status: res.status,
    code: null,
    message: `요청을 처리하지 못했습니다. (HTTP ${res.status})`,
    aborted: false,
  };
}

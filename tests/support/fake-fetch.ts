// 주입 가능한 가짜 fetch. 실제 네트워크 호출 없이 응답 시나리오를 재현한다.

export type FetchLike = typeof fetch;

export interface RecordedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | null;
}

export type FakeResponder = (call: RecordedCall) => Response | Promise<Response>;

export interface FakeRoute {
  /** 문자열이면 URL 부분 일치, RegExp 면 정규식 일치, 함수면 직접 판정 */
  match: string | RegExp | ((call: RecordedCall) => boolean);
  /** 단일 응답, 응답 생성 함수, 또는 호출 순서대로 소비되는 응답 목록(마지막 항목 반복) */
  respond: Response | FakeResponder | Array<Response | FakeResponder | Error>;
}

export interface FakeFetch {
  fetch: FetchLike;
  calls: RecordedCall[];
  /** 라우트를 추가한다 (먼저 추가한 것이 우선) */
  route(route: FakeRoute): void;
  reset(): void;
}

/** JSON 응답 헬퍼 */
export function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
    ...init,
  });
}

/** 텍스트 응답 헬퍼 */
export function textResponse(body: string, init: ResponseInit = {}): Response {
  return new Response(body, { status: 200, ...init });
}

function matches(route: FakeRoute, call: RecordedCall): boolean {
  const m = route.match;
  if (typeof m === 'string') return call.url.includes(m);
  if (m instanceof RegExp) return m.test(call.url);
  return m(call);
}

async function readBody(body: BodyInit | null | undefined): Promise<string | null> {
  if (body === null || body === undefined) return null;
  if (typeof body === 'string') return body;
  if (body instanceof URLSearchParams) return body.toString();
  return new Response(body).text();
}

/**
 * 가짜 fetch 생성. 등록되지 않은 URL 로 호출하면 즉시 오류를 던져
 * 테스트가 의도치 않게 외부로 나가지 않도록 한다.
 */
export function createFakeFetch(routes: FakeRoute[] = []): FakeFetch {
  const registered: Array<{ route: FakeRoute; used: number }> = routes.map((route) => ({
    route,
    used: 0,
  }));
  const calls: RecordedCall[] = [];

  const fakeFetch: FetchLike = async (input, init) => {
    const request = input instanceof Request ? input : undefined;
    const url = request ? request.url : String(input);
    const headers: Record<string, string> = {};
    new Headers(init?.headers ?? request?.headers).forEach((v, k) => {
      headers[k] = v;
    });
    const call: RecordedCall = {
      url,
      method: (init?.method ?? request?.method ?? 'GET').toUpperCase(),
      headers,
      body: await readBody(init?.body),
    };
    calls.push(call);

    const entry = registered.find((r) => matches(r.route, call));
    if (!entry) throw new Error(`가짜 fetch: 등록되지 않은 요청 ${call.method} ${maskedUrl(url)}`);

    const { respond } = entry.route;
    let chosen: Response | FakeResponder | Error;
    if (Array.isArray(respond)) {
      const idx = Math.min(entry.used, respond.length - 1);
      chosen = respond[idx] as Response | FakeResponder | Error;
    } else {
      chosen = respond;
    }
    entry.used += 1;

    if (chosen instanceof Error) throw chosen;
    if (typeof chosen === 'function') return chosen(call);
    // Response 본문은 한 번만 읽을 수 있으므로 복제본을 돌려준다
    return chosen.clone();
  };

  return {
    fetch: fakeFetch,
    calls,
    route(route) {
      registered.push({ route, used: 0 });
    },
    reset() {
      calls.length = 0;
      for (const r of registered) r.used = 0;
    },
  };
}

/** 오류 메시지용 URL (쿼리의 인증키는 가린다) */
function maskedUrl(url: string): string {
  return url.replace(/(crtfc_key=)[^&]+/gi, '$1***');
}

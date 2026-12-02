// OpenDART 응답 본문을 상한까지만 읽는다.
// - Content-Length 가 상한을 넘으면 본문을 읽지 않고 즉시 거부한다.
// - 선언이 없거나 거짓이어도 스트리밍으로 누적 바이트를 세어 상한을 넘는 순간 중단한다
//   (상한을 넘는 본문을 메모리에 쌓지 않는다).

/** 응답 본문이 상한을 넘었다 (호출부에서 DartInvalidResponseError 로 변환한다) */
export class ResponseTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`응답 본문이 상한(${maxBytes} 바이트)을 넘었습니다.`);
    this.name = 'ResponseTooLargeError';
  }
}

/** 본문을 최대 maxBytes 까지 읽어 Uint8Array 로 돌려준다. 넘으면 ResponseTooLargeError */
export async function readCappedBytes(res: Response, maxBytes: number): Promise<Uint8Array> {
  const header = res.headers.get('content-length');
  const declared = header === null ? Number.NaN : Number(header);
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => undefined);
    throw new ResponseTooLargeError(maxBytes);
  }
  if (!res.body) return new Uint8Array(0);

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new ResponseTooLargeError(maxBytes);
    }
    chunks.push(value);
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

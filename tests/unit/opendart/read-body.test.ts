// H15 (ADR-034): readCappedBytes 단위 테스트 — 상한 경계, Content-Length 선언, 스트리밍 중단
import { describe, expect, it } from 'vitest';
import { ResponseTooLargeError, readCappedBytes } from '@/core/opendart/read-body';

function streamed(chunks: number[], headers: Record<string, string> = {}) {
  const state = { pulled: 0, cancelled: false };
  let i = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (i >= chunks.length) {
        controller.close();
        return;
      }
      state.pulled++;
      controller.enqueue(new Uint8Array(chunks[i++]!).fill(7));
    },
    cancel() {
      state.cancelled = true;
    },
  });
  return { res: new Response(body, { headers }), state };
}

describe('readCappedBytes', () => {
  it('상한 이하 본문은 이어 붙여 그대로 돌려준다 (정확히 상한이어도 통과)', async () => {
    const { res } = streamed([4, 3, 3]);
    const out = await readCappedBytes(res, 10);
    expect(out.byteLength).toBe(10);
    expect([...out].every((b) => b === 7)).toBe(true);
  });

  it('상한 + 1 바이트면 ResponseTooLargeError 이고 스트림을 취소한다', async () => {
    const { res, state } = streamed([5, 6, 5, 5]);
    await expect(readCappedBytes(res, 10)).rejects.toBeInstanceOf(ResponseTooLargeError);
    expect(state.cancelled).toBe(true);
    expect(state.pulled).toBeLessThanOrEqual(3); // 마지막 청크까지 읽지 않았다
  });

  it('오류에는 상한 값만 담긴다', async () => {
    const { res } = streamed([20]);
    const err = (await readCappedBytes(res, 10).catch((e: unknown) => e)) as ResponseTooLargeError;
    expect(err).toBeInstanceOf(ResponseTooLargeError);
    expect(err.maxBytes).toBe(10);
    expect(err.name).toBe('ResponseTooLargeError');
  });

  it('Content-Length 선언이 상한을 넘으면 본문을 읽지 않고 취소한다', async () => {
    const { res, state } = streamed([1, 1], { 'content-length': '11' });
    await expect(readCappedBytes(res, 10)).rejects.toBeInstanceOf(ResponseTooLargeError);
    expect(state.pulled).toBe(0);
    expect(state.cancelled).toBe(true);
  });

  it('선언이 상한과 같으면(10) 읽는다. 선언이 거짓이어도 실제 바이트로 상한을 적용한다', async () => {
    expect((await readCappedBytes(streamed([10], { 'content-length': '10' }).res, 10)).length).toBe(
      10,
    );
    await expect(
      readCappedBytes(streamed([6, 6], { 'content-length': '3' }).res, 10),
    ).rejects.toBeInstanceOf(ResponseTooLargeError);
  });

  it('숫자가 아닌 Content-Length 는 무시하고 스트림 바이트로 판단한다', async () => {
    expect((await readCappedBytes(streamed([5], { 'content-length': 'abc' }).res, 10)).length).toBe(
      5,
    );
    await expect(
      readCappedBytes(streamed([11], { 'content-length': 'abc' }).res, 10),
    ).rejects.toBeInstanceOf(ResponseTooLargeError);
  });

  it('본문이 없거나 비어 있으면 빈 배열', async () => {
    expect((await readCappedBytes(new Response(null), 10)).byteLength).toBe(0);
    expect((await readCappedBytes(new Response(''), 10)).byteLength).toBe(0);
  });

  it('스트림 읽기 오류는 그대로 전파된다 (상한 오류로 바뀌지 않음)', async () => {
    const res = new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          c.error(new TypeError('terminated'));
        },
      }),
    );
    const err = await readCappedBytes(res, 10).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TypeError);
    expect(err).not.toBeInstanceOf(ResponseTooLargeError);
  });
});

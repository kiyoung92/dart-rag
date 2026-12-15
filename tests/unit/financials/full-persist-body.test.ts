// 이슈 #99 (DB 2라운드 LOW 2): 원본 저장용 응답 본문 정리 — 행 밖 필드의 \u0000·짝 없는 서로게이트만 정리하고 list 는 그대로 둔다
import { describe, expect, it } from 'vitest';
import { sanitizeFullBodyEnvelope } from '@/core/financials/full-persist';

const NUL = '\u0000';
const LONE_HIGH = '\uD800';
const LONE_LOW = '\uDC00';
const REPLACEMENT = '�';

describe('sanitizeFullBodyEnvelope', () => {
  it('message 의 \\u0000 을 제거한다', () => {
    const out = sanitizeFullBodyEnvelope({ status: '000', message: `정상${NUL}`, list: [] });
    expect(out.message).toBe('정상');
    expect(out.status).toBe('000');
  });

  it('짝 없는 서로게이트는 U+FFFD 로 바꾸고 짝이 맞는 서로게이트(이모지)는 그대로 둔다', () => {
    const out = sanitizeFullBodyEnvelope({
      message: `a${LONE_HIGH}b${LONE_LOW}c😀`,
      list: [],
    });
    expect(out.message).toBe(`a${REPLACEMENT}b${REPLACEMENT}c😀`);
  });

  it('중첩 객체·배열 안의 문자열과 키도 깊이 상관없이 정리한다', () => {
    const out = sanitizeFullBodyEnvelope({
      status: '000',
      extra: { note: `x${NUL}y`, deep: [{ [`k${NUL}`]: `v${NUL}` }, [`z${NUL}`]] },
      list: [],
    });
    expect(out.extra).toEqual({ note: 'xy', deep: [{ k: 'v' }, ['z']] });
  });

  it('최상위 키에 \\u0000 이 있으면 키도 정리한다', () => {
    const out = sanitizeFullBodyEnvelope({ [`mess${NUL}age`]: 'm', list: [] });
    expect(Object.keys(out).sort()).toEqual(['list', 'message']);
    expect(out.message).toBe('m');
  });

  it('정리 후 키가 겹치면 원래부터 깨끗한 키가 이긴다 (최상위와 중첩 모두)', () => {
    const out = sanitizeFullBodyEnvelope({
      [`message${NUL}`]: 'dirty',
      message: 'clean',
      inner: { [`a${NUL}`]: 'dirty', a: 'clean' },
    });
    expect(out.message).toBe('clean');
    expect(out.inner).toEqual({ a: 'clean' });
    // 순서가 뒤바뀌어도 같다
    const out2 = sanitizeFullBodyEnvelope({ message: 'clean', [`message${NUL}`]: 'dirty' });
    expect(out2).toEqual({ message: 'clean' });
  });

  it('list 는 같은 참조 그대로이고 안의 \\u0000 도 건드리지 않는다 (행 원문은 바이트 그대로)', () => {
    const list = [{ account_nm: `자산${NUL}`, thstrm_amount: '1' }, { account_nm: LONE_HIGH }];
    const out = sanitizeFullBodyEnvelope({ status: '000', message: `m${NUL}`, list });
    expect(out.list).toBe(list);
    expect(list[0]!.account_nm).toBe(`자산${NUL}`);
    expect(list[1]!.account_nm).toBe(LONE_HIGH);
    expect(out.message).toBe('m');
  });

  it('숫자·불리언·null 은 그대로 둔다', () => {
    const out = sanitizeFullBodyEnvelope({
      n: 12,
      f: 1.5,
      t: true,
      no: false,
      nil: null,
      list: [],
    });
    expect(out).toEqual({ n: 12, f: 1.5, t: true, no: false, nil: null, list: [] });
  });

  it('입력을 바꾸지 않고 새 객체를 돌려준다', () => {
    const nested = { note: `x${NUL}` };
    const input = { status: '000', message: `m${NUL}`, nested, list: [] as unknown[] };
    const out = sanitizeFullBodyEnvelope(input);
    expect(out).not.toBe(input);
    expect(input.message).toBe(`m${NUL}`);
    expect(nested.note).toBe(`x${NUL}`);
    expect(out.nested).not.toBe(nested);
  });

  it('이미 깨끗한 본문은 JSON 직렬화가 입력과 같다 (멱등: 같은 응답을 다시 정리해도 같은 JSON)', () => {
    const body = { status: '000', message: '정상', list: [{ a: '1' }] };
    const once = sanitizeFullBodyEnvelope(body);
    expect(JSON.stringify(once)).toBe(JSON.stringify(body));
    expect(JSON.stringify(sanitizeFullBodyEnvelope(once))).toBe(JSON.stringify(once));
  });

  it('정리한 본문의 JSON 에는 \\u0000 이스케이프가 없다 (jsonb 저장 가능)', () => {
    const out = sanitizeFullBodyEnvelope({
      message: `a${NUL}b`,
      extra: { [`k${NUL}`]: `v${NUL}` },
      list: [],
    });
    expect(JSON.stringify(out)).not.toContain('\\u0000');
  });

  it('__proto__ 키가 있어도 프로토타입을 바꾸지 않는다', () => {
    const body = JSON.parse('{"__proto__":{"polluted":"x"},"message":"m","list":[]}') as Record<
      string,
      unknown
    >;
    const out = sanitizeFullBodyEnvelope(body);
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect((out as { polluted?: unknown }).polluted).toBeUndefined();
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
  });
});

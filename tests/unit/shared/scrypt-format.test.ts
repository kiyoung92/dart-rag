// scrypt 비밀번호 해시 형식·파라미터 범위 테스트
import { describe, expect, it } from 'vitest';
import {
  SCRYPT_BOUNDS,
  SCRYPT_DEFAULTS,
  deriveScryptKey,
  formatScryptHash,
  isScryptParamsInBounds,
  parseScryptHash,
  scryptMaxmem,
} from '@/core/shared/scrypt-format';

// 테스트 속도를 위해 허용 범위의 최솟값 파라미터를 사용한다
const FAST = { N: SCRYPT_BOUNDS.minN, r: 8, p: 1 };
const salt16 = Buffer.alloc(16, 7);
const key64 = Buffer.alloc(64, 9);
const valid = (overrides: Partial<{ N: number; r: number; p: number }> = {}) =>
  formatScryptHash({ ...SCRYPT_DEFAULTS, ...overrides }, salt16, key64);

describe('기본값과 허용 범위', () => {
  it('기본값은 N=2^17, r=8, p=1, key 64바이트, salt 16바이트', () => {
    expect(SCRYPT_DEFAULTS).toEqual({ N: 131072, r: 8, p: 1, keyLen: 64, saltLen: 16 });
  });

  it('기본값은 허용 범위 안이다', () => {
    expect(isScryptParamsInBounds(SCRYPT_DEFAULTS)).toBe(true);
  });

  it.each([
    [{ N: 2 ** 14, r: 8, p: 1 }, true],
    [{ N: 2 ** 20, r: 16, p: 8 }, true],
    [{ N: 2 ** 13, r: 8, p: 1 }, false], // N 너무 작음
    [{ N: 2 ** 21, r: 8, p: 1 }, false], // N 너무 큼
    [{ N: 2 ** 14 + 1, r: 8, p: 1 }, false], // 2의 거듭제곱 아님
    [{ N: 2 ** 14, r: 7, p: 1 }, false],
    [{ N: 2 ** 14, r: 17, p: 1 }, false],
    [{ N: 2 ** 14, r: 8, p: 0 }, false],
    [{ N: 2 ** 14, r: 8, p: 9 }, false],
    [{ N: Number.NaN, r: 8, p: 1 }, false],
    [{ N: 2 ** 14, r: 8.5, p: 1 }, false],
  ])('isScryptParamsInBounds(%j) → %s', (params, expected) => {
    expect(isScryptParamsInBounds(params)).toBe(expected);
  });
});

describe('scryptMaxmem', () => {
  it('최소 256 MiB, 필요량(128·N·r)의 2배 이상', () => {
    expect(scryptMaxmem(FAST)).toBe(256 * 1024 * 1024);
    const big = { N: 2 ** 20, r: 16, p: 1 };
    expect(scryptMaxmem(big)).toBe(2 * 128 * big.N * big.r);
    expect(scryptMaxmem(SCRYPT_DEFAULTS)).toBeGreaterThanOrEqual(
      128 * SCRYPT_DEFAULTS.N * SCRYPT_DEFAULTS.r,
    );
  });
});

describe('formatScryptHash / parseScryptHash', () => {
  it('형식은 scrypt:N:r:p:salt:hash 이고 base64url 만 쓴다 ($ 없음)', () => {
    const h = valid();
    expect(h).toMatch(/^scrypt:131072:8:1:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/);
    expect(h).not.toContain('$');
  });

  it('왕복 변환이 값을 보존한다', () => {
    const parsed = parseScryptHash(valid());
    expect(parsed).not.toBeNull();
    expect(parsed).toMatchObject({ N: 131072, r: 8, p: 1 });
    expect(parsed!.salt.equals(salt16)).toBe(true);
    expect(parsed!.hash.equals(key64)).toBe(true);
  });

  it('앞뒤 공백은 무시한다', () => {
    expect(parseScryptHash(`  ${valid()}\n`)).not.toBeNull();
  });

  it.each([
    ['빈 문자열', ''],
    ['접두어 불일치', valid().replace('scrypt', 'bcrypt')],
    ['필드 부족', 'scrypt:131072:8:1:abc'],
    ['필드 과다', `${valid()}:extra`],
    ['평문 비밀번호', 'example-plain-password'],
    ['숫자가 아닌 파라미터', 'scrypt:abc:8:1:AAAA:BBBB'],
    ['허용 문자 밖(+ /)', valid().replace(/.$/, '+')],
    ['N 이 2의 거듭제곱이 아님', valid({ N: 131073 })],
    ['N 이 범위 초과(과도한 메모리 요구)', valid({ N: 2 ** 21 })],
    ['N 이 범위 미만', valid({ N: 2 ** 13 })],
    ['r 범위 초과', valid({ r: 17 })],
    ['p 범위 초과', valid({ p: 9 })],
  ])('거부: %s', (_name, value) => {
    expect(parseScryptHash(value)).toBeNull();
  });

  it('salt 가 16바이트 미만이거나 key 길이가 32~64바이트 밖이면 거부한다', () => {
    const p = SCRYPT_DEFAULTS;
    expect(parseScryptHash(formatScryptHash(p, Buffer.alloc(15, 1), key64))).toBeNull();
    expect(parseScryptHash(formatScryptHash(p, salt16, Buffer.alloc(31, 1)))).toBeNull();
    expect(parseScryptHash(formatScryptHash(p, salt16, Buffer.alloc(65, 1)))).toBeNull();
    expect(parseScryptHash(formatScryptHash(p, salt16, Buffer.alloc(32, 1)))).not.toBeNull();
  });
});

describe('deriveScryptKey', () => {
  it('같은 입력이면 같은 키, 길이는 keyLen', async () => {
    const a = await deriveScryptKey('correct horse', salt16, 32, FAST);
    const b = await deriveScryptKey('correct horse', salt16, 32, FAST);
    expect(a).toHaveLength(32);
    expect(a.equals(b)).toBe(true);
  });

  it('비밀번호·salt·파라미터가 다르면 키가 다르다', async () => {
    const base = await deriveScryptKey('pw', salt16, 32, FAST);
    expect((await deriveScryptKey('pw2', salt16, 32, FAST)).equals(base)).toBe(false);
    expect((await deriveScryptKey('pw', Buffer.alloc(16, 8), 32, FAST)).equals(base)).toBe(false);
    expect((await deriveScryptKey('pw', salt16, 32, { ...FAST, N: 2 ** 15 })).equals(base)).toBe(
      false,
    );
  });

  it('비밀번호를 NFC 로 정규화한다 (조합형/완성형 한글 동일)', async () => {
    const composed = '한글'; // 한글 (완성형)
    const decomposed = composed.normalize('NFD');
    expect(decomposed).not.toBe(composed);
    const a = await deriveScryptKey(composed, salt16, 32, FAST);
    const b = await deriveScryptKey(decomposed, salt16, 32, FAST);
    expect(a.equals(b)).toBe(true);
  });

  it('허용 범위를 벗어난 파라미터는 계산하지 않고 RangeError 로 거부한다', async () => {
    await expect(deriveScryptKey('pw', salt16, 32, { N: 2 ** 21, r: 8, p: 1 })).rejects.toThrow(
      RangeError,
    );
    await expect(deriveScryptKey('pw', salt16, 32, { N: 1000, r: 8, p: 1 })).rejects.toThrow(
      RangeError,
    );
  });

  it('기본 파라미터(N=2^17)로 해시를 만들고 파싱·재계산하면 일치한다', async () => {
    const key = await deriveScryptKey(
      '테스트 비밀번호',
      salt16,
      SCRYPT_DEFAULTS.keyLen,
      SCRYPT_DEFAULTS,
    );
    const parsed = parseScryptHash(formatScryptHash(SCRYPT_DEFAULTS, salt16, key))!;
    const again = await deriveScryptKey('테스트 비밀번호', parsed.salt, parsed.hash.length, parsed);
    expect(again.equals(parsed.hash)).toBe(true);
    const wrong = await deriveScryptKey('다른 비밀번호', parsed.salt, parsed.hash.length, parsed);
    expect(wrong.equals(parsed.hash)).toBe(false);
  }, 30_000);
});

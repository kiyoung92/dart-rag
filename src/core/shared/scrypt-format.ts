// scrypt 비밀번호 해시 형식·파라미터 정의 (생성: scripts/hash-password.ts, 검증: M1 관리자 로그인).
//
// 형식: scrypt:N:r:p:salt(base64url):hash(base64url)
//  - '$' 를 쓰지 않는다: Next.js 의 .env 로더(dotenv-expand)가 '$' 를 변수 치환으로 해석하기 때문.
//  - 검증 측은 parseScryptHash() 로 파라미터 범위를 확인한 뒤, 같은 파라미터로 deriveScryptKey() 를
//    계산하고 crypto.timingSafeEqual 로 비교한다. 범위를 벗어난 해시는 (조작된 env 로 인한
//    과도한 메모리·CPU 사용을 막기 위해) 계산하지 않고 거부한다.

import { scrypt as scryptCb } from 'node:crypto';

/** 새 해시 생성 기본값 (OWASP 권장 수준: N=2^17, r=8, p=1) */
export const SCRYPT_DEFAULTS = {
  N: 2 ** 17,
  r: 8,
  p: 1,
  keyLen: 64,
  saltLen: 16,
} as const;

/** 검증 시 허용하는 파라미터 범위 */
export const SCRYPT_BOUNDS = {
  minN: 2 ** 14,
  maxN: 2 ** 20,
  minR: 8,
  maxR: 16,
  minP: 1,
  maxP: 8,
  minSaltLen: 16,
  minKeyLen: 32,
  maxKeyLen: 64,
} as const;

export interface ScryptParams {
  N: number;
  r: number;
  p: number;
}

export interface ParsedScryptHash extends ScryptParams {
  salt: Buffer;
  hash: Buffer;
}

const MIN_MAXMEM = 256 * 1024 * 1024;

/** scrypt 계산에 필요한 maxmem (필요량 128·N·r 의 2배, 최소 256 MiB) */
export function scryptMaxmem(params: ScryptParams): number {
  return Math.max(MIN_MAXMEM, 2 * 128 * params.N * params.r);
}

/** 파라미터가 허용 범위 안인지 (N 은 2의 거듭제곱) */
export function isScryptParamsInBounds(params: ScryptParams): boolean {
  const { N, r, p } = params;
  const b = SCRYPT_BOUNDS;
  return (
    Number.isSafeInteger(N) &&
    Number.isSafeInteger(r) &&
    Number.isSafeInteger(p) &&
    N >= b.minN &&
    N <= b.maxN &&
    (N & (N - 1)) === 0 &&
    r >= b.minR &&
    r <= b.maxR &&
    p >= b.minP &&
    p <= b.maxP
  );
}

const HASH_RE = /^scrypt:(\d{1,8}):(\d{1,3}):(\d{1,3}):([A-Za-z0-9_-]+):([A-Za-z0-9_-]+)$/;

/** 해시 문자열을 해석한다. 형식이 틀리거나 범위를 벗어나면 null */
export function parseScryptHash(value: string): ParsedScryptHash | null {
  const m = HASH_RE.exec(value.trim());
  if (!m) return null;
  const params: ScryptParams = { N: Number(m[1]), r: Number(m[2]), p: Number(m[3]) };
  if (!isScryptParamsInBounds(params)) return null;
  const salt = Buffer.from(m[4]!, 'base64url');
  const hash = Buffer.from(m[5]!, 'base64url');
  if (salt.length < SCRYPT_BOUNDS.minSaltLen) return null;
  if (hash.length < SCRYPT_BOUNDS.minKeyLen || hash.length > SCRYPT_BOUNDS.maxKeyLen) return null;
  return { ...params, salt, hash };
}

/** 해시 문자열 생성 */
export function formatScryptHash(params: ScryptParams, salt: Buffer, hash: Buffer): string {
  return `scrypt:${params.N}:${params.r}:${params.p}:${salt.toString('base64url')}:${hash.toString('base64url')}`;
}

/** 비밀번호(NFC 정규화)로 scrypt 키를 계산한다 */
export function deriveScryptKey(
  password: string,
  salt: Buffer,
  keyLen: number,
  params: ScryptParams,
): Promise<Buffer> {
  if (!isScryptParamsInBounds(params)) {
    return Promise.reject(new RangeError('scrypt 파라미터가 허용 범위를 벗어났습니다.'));
  }
  return new Promise((resolve, reject) => {
    scryptCb(
      password.normalize('NFC'),
      salt,
      keyLen,
      { N: params.N, r: params.r, p: params.p, maxmem: scryptMaxmem(params) },
      (err, key) => (err ? reject(err) : resolve(key)),
    );
  });
}

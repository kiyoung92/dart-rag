// 관리자 자격 증명 검증 (scrypt, 상수 시간 비교).
// - ADMIN_PASSWORD_HASH 는 env 파싱 시 parseScryptHash 로 형식·파라미터 범위가 검증된다 (기동 시 실패).
// - scrypt 는 메모리·CPU 를 많이 쓰므로 동시 검증 수를 프로세스 전역으로 제한한다 (기본 2).
//   여유가 없으면 즉시 PasswordVerifierBusyError (라우트에서 503) — 로그인 폭주로 서버가 멈추지 않게 한다.
// - 사용자명이 틀려도 scrypt 를 동일하게 계산해 응답 시간으로 사용자명 존재를 알 수 없게 한다.
// - 비밀번호·해시 원문은 로그/오류 메시지에 포함하지 않는다.

import 'server-only';
import { createHash, timingSafeEqual } from 'node:crypto';
import { ConfigError } from '@/core/shared/errors';
import { deriveScryptKey, parseScryptHash } from '@/core/shared/scrypt-format';

/** 동시에 실행할 수 있는 scrypt 검증 수 */
export const MAX_CONCURRENT_VERIFICATIONS = 2;

/** 입력 비밀번호 최대 길이 (scrypt 입력 과대 방지) */
export const MAX_PASSWORD_LENGTH = 1024;

export class PasswordVerifierBusyError extends Error {
  constructor() {
    super('동시 로그인 검증 한도를 초과했습니다.');
    this.name = 'PasswordVerifierBusyError';
  }
}

let inFlight = 0;

/** 검증 슬롯을 얻어 fn 을 실행한다. 슬롯이 없으면 즉시 PasswordVerifierBusyError */
export async function withVerifierSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (inFlight >= MAX_CONCURRENT_VERIFICATIONS) throw new PasswordVerifierBusyError();
  inFlight++;
  try {
    return await fn();
  } finally {
    inFlight--;
  }
}

/** 테스트 전용: 현재 진행 중인 검증 수 */
export function verificationsInFlight(): number {
  return inFlight;
}

const sha256 = (v: string) => createHash('sha256').update(v.normalize('NFC'), 'utf8').digest();

export interface AdminCredentialConfig {
  ADMIN_USERNAME: string;
  ADMIN_PASSWORD_HASH: string;
}

/**
 * 사용자명·비밀번호 검증. 슬롯 제한은 호출자가 withVerifierSlot 으로 감싼다.
 * 반환: 둘 다 일치하면 true
 */
export async function verifyAdminCredentials(
  config: AdminCredentialConfig,
  username: string,
  password: string,
): Promise<boolean> {
  const parsed = parseScryptHash(config.ADMIN_PASSWORD_HASH);
  if (!parsed) {
    // env 스키마에서 이미 걸러지므로 정상 경로에서는 도달하지 않는다 (값은 메시지에 넣지 않음)
    throw new ConfigError('ADMIN_PASSWORD_HASH 형식이 올바르지 않습니다.');
  }
  const usernameOk = timingSafeEqual(sha256(username), sha256(config.ADMIN_USERNAME));
  const pw =
    password.length > MAX_PASSWORD_LENGTH ? password.slice(0, MAX_PASSWORD_LENGTH) : password;
  const derived = await deriveScryptKey(pw, parsed.salt, parsed.hash.length, parsed);
  const passwordOk = derived.length === parsed.hash.length && timingSafeEqual(derived, parsed.hash);
  return usernameOk && passwordOk;
}

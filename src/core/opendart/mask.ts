// OpenDART 인증키 마스킹 유틸 (AC30).
// 인증키는 crtfc_key 쿼리 파라미터로만 전송되며, 로그·오류·원장·응답 어디에도 원문을 남기지 않는다.

import { createHash } from 'node:crypto';
import { MASK, maskString } from '../shared/logger';

/** URL 의 crtfc_key 값을 가린다 (파싱 실패 시 문자열 패턴으로 가림) */
export function maskDartUrl(url: string | URL): string {
  const text = String(url);
  try {
    const u = new URL(text);
    if (u.searchParams.has('crtfc_key')) u.searchParams.set('crtfc_key', MASK);
    // URLSearchParams 는 '*' 를 그대로 두므로 결과는 crtfc_key=*** 형태가 된다
    return maskString(u.toString());
  } catch {
    return maskString(text);
  }
}

/** 키 지문: sha256(key) 앞 8 hex. 키가 바뀌었는지 판단할 때만 쓴다 (원문 대신 기록). */
export function keyFingerprint(key: string): string {
  return createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 8);
}

const MAX_MESSAGE_LENGTH = 300;

/** OpenDART 응답 message 를 저장·표시용으로 정리 (마스킹 + 길이 제한) */
export function safeDartMessage(message: unknown): string {
  if (typeof message !== 'string') return '';
  return maskString(message.trim()).slice(0, MAX_MESSAGE_LENGTH);
}

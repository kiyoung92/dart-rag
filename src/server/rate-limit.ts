// 웹 요청 상한 가드 (ADR-034). 상태는 DB(rate_limit_bucket)에 있어 재시작·여러 웹 프로세스에서도 유지된다.
// - 상한을 넘으면 429 rate_limited + Retry-After(초) 를 던진다.
// - DB 문장이 실패하면(연결 오류, 테이블 없음 등) 오류를 바꾸지 않고 그대로 던진다 → runRoute 가 500 으로 응답하고
//   핸들러 본문은 실행되지 않는다 (fail closed: 오류를 일으켜 상한을 우회할 수 없게 한다).
// - 로그에는 버킷과 대기 초만 남긴다 (IP·세션 정보 없음).

import 'server-only';
import { consumeRateLimit, type RateLimitBucket } from '@/core/rate-limit/bucket';
import { HttpError } from './http';
import type { ServerDeps } from './deps';

/** 관리자 변경 요청 전역 버킷의 윈도우 (60초) */
export const ADMIN_MUTATION_WINDOW_MS = 60_000;
/** LLM 연결 테스트 제공자별 버킷의 윈도우 (1시간) */
export const LLM_CONNECTION_TEST_WINDOW_MS = 3_600_000;

export const RATE_LIMITED_MESSAGE = '요청이 너무 많습니다. 잠시 후 다시 시도하세요.';

/** 버킷에서 1회를 소비하고, 상한을 넘었으면 HttpError(429) 를 던진다 */
export async function assertRateLimit(
  deps: Pick<ServerDeps, 'db' | 'clock' | 'logger'>,
  bucket: RateLimitBucket,
  limit: number,
  windowMs: number,
): Promise<void> {
  const result = await consumeRateLimit(deps.db, {
    bucket,
    limit,
    windowMs,
    now: deps.clock.now(),
  });
  if (result.allowed) return;
  deps.logger.warn('http.rate_limited', { bucket, retryAfterSec: result.retryAfterSec });
  throw new HttpError(429, 'rate_limited', RATE_LIMITED_MESSAGE, {
    'Retry-After': String(result.retryAfterSec),
  });
}

// DB 기반 고정 윈도우 요청 상한 (rate_limit_bucket, ADR-034).
// - 버킷당 1행. 소비는 INSERT ... ON CONFLICT DO UPDATE ... RETURNING 한 문장(자동 커밋)으로 한다.
//   · 첫 삽입이 동시에 와도 PK 에서 직렬화되고, 진 쪽은 DO UPDATE 경로를 탄다.
//   · DO UPDATE 는 행 잠금을 잡고 최신 커밋 버전을 읽으므로 READ COMMITTED 에서도 증가분이 사라지지 않는다.
//   · 행 잠금은 이 문장 동안만 유지된다 (변경 트랜잭션·워크스페이스 advisory lock 안에서 호출하지 않는다).
// - 윈도우가 끝났으면(window_end <= now) 같은 문장에서 새 윈도우로 초기화한다 → 정리 작업이 없어도 정확하다.
// - 거부된 요청도 횟수를 올리되 limit+1 에서 멈춘다 (정수 증가 방지). 거부는 윈도우를 늘리지 않는다.
// - now 는 앱 시계(Clock)에서 받는다 (DB now() 가 아님) — 테스트가 가짜 시계로 윈도우를 넘길 수 있다.
// - 버킷 이름은 닫힌 TS 유니언이다. 요청 입력으로 새 행을 만들 수 없다 (제공자는 허용 목록 검사 후 사용).
// - IP·세션 등 개인정보는 저장하지 않는다.
// 주의: 웹·워커가 함께 쓰므로 상대 경로만 사용하고 'server-only' 를 import 하지 않는다.

import { lte, sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client';
import { rateLimitBucket } from '../../db/schema/ops';
import type { LlmProviderId } from '../../lib/llm-settings';

/** 버킷 키: 관리자 변경 요청 전역 버킷 + 제공자별 LLM 연결 테스트 버킷 */
export type RateLimitBucket = 'admin.mutation' | `llm.connection_test:${LlmProviderId}`;

export interface ConsumeRateLimitInput {
  bucket: RateLimitBucket;
  /** 윈도우당 허용 횟수 (≥ 1) */
  limit: number;
  /** 윈도우 길이 (ms, > 0) */
  windowMs: number;
  now: Date;
}

export interface ConsumeRateLimitResult {
  allowed: boolean;
  /** 이번 소비 후 현재 윈도우의 횟수 (최대 limit+1) */
  count: number;
  /** 거부 시 다시 시도할 때까지의 초 (≥ 1). 허용이면 0 */
  retryAfterSec: number;
  windowEnd: Date;
}

/** 버킷에서 1회를 소비한다. 한 문장의 원자적 upsert */
export async function consumeRateLimit(
  db: DbOrTx,
  input: ConsumeRateLimitInput,
): Promise<ConsumeRateLimitResult> {
  const { bucket, limit, windowMs, now } = input;
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError('limit 은 1 이상의 정수입니다.');
  if (!Number.isFinite(windowMs) || windowMs <= 0) {
    throw new RangeError('windowMs 는 0 보다 커야 합니다.');
  }
  const nowIso = now.toISOString();
  const endIso = new Date(now.getTime() + windowMs).toISOString();

  const res = await db.execute(sql`
    INSERT INTO rate_limit_bucket AS b (bucket, window_start, window_end, count)
    VALUES (${bucket}, ${nowIso}::timestamptz, ${endIso}::timestamptz, 1)
    ON CONFLICT (bucket) DO UPDATE SET
      window_start = CASE WHEN b.window_end <= ${nowIso}::timestamptz
                          THEN EXCLUDED.window_start ELSE b.window_start END,
      window_end   = CASE WHEN b.window_end <= ${nowIso}::timestamptz
                          THEN EXCLUDED.window_end ELSE b.window_end END,
      count        = CASE WHEN b.window_end <= ${nowIso}::timestamptz
                          THEN 1 ELSE LEAST(b.count + 1, ${limit + 1}::integer) END
    RETURNING count, (extract(epoch FROM window_end) * 1000)::float8 AS window_end_ms
  `);

  const row = (res.rows as Array<Record<string, unknown>>)[0];
  if (!row) throw new Error('rate_limit_bucket upsert 가 행을 반환하지 않았습니다.');
  const count = Number(row.count);
  const windowEnd = new Date(Number(row.window_end_ms));
  const allowed = count <= limit;
  const retryAfterSec = allowed
    ? 0
    : Math.max(1, Math.ceil((windowEnd.getTime() - now.getTime()) / 1000));
  return { allowed, count, retryAfterSec, windowEnd };
}

/** 윈도우가 끝난 버킷 행 정리 (window_end <= now). 반환: 삭제 수 */
export async function purgeExpiredRateLimits(db: DbOrTx, now: Date): Promise<number> {
  const res = await db.delete(rateLimitBucket).where(lte(rateLimitBucket.windowEnd, now));
  return res.rowCount ?? 0;
}

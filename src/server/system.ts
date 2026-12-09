// 관리자 운영 작업 (웹 프로세스의 DB 쓰기, 관리자 Route Handler 전용 — M6, ADR-049).
// - 즉시 폴링: OpenDART 호출 중단 중이 아니면 poll.run(kind 'manual') 작업을 등록한다.
//   폴링 dedupe 키('poll')를 정기 폴링과 공유하므로 대기/실행 중인 폴링이 있으면 등록하지 않는다.
//   수동 실행은 슬롯 중복 검사·duePollSlot 집계 대상이 아니라 정기 슬롯을 소비하지 않는다 (T1).
// - 중단 해제: config_error 중단만 지운다 (rate_limited·maintenance 는 만료 시 자동 해제).
//   워커 가드(assertDartCallAllowed)가 매 호출마다 DB 를 읽으므로 다음 호출부터 바로 반영된다.
// - 실제 변경 1건마다 같은 트랜잭션에서 감사 기록 1행을 남긴다 (ADR-034). 해제할 중단이 없으면 쓰지 않는다.
// - 웹은 OpenDART 모듈을 import 할 수 없으므로 halt 값은 src/db/schema/ops 의 파서로 직접 읽는다.
//   감사 기록·로그에 dartMessage·keyFingerprint 를 넣지 않는다.
// UI 코드는 이 모듈을 import 할 수 없다 (ESLint UI 경계).

import 'server-only';
import { sql } from 'drizzle-orm';
import { recordAdminAudit } from '@/core/audit/admin-audit';
import { enqueueJob } from '@/core/jobs/queues';
import type { DbOrTx } from '@/db/client';
import { SYSTEM_STATE_KEYS, isDartHaltActive, parseDartHaltValue } from '@/db/schema/ops';

export type ManualPollResult = { jobId: number } | 'halted' | 'already_running';

/** 즉시 폴링 등록. 중단 중이면 'halted', 폴링이 대기/실행 중이면 'already_running' (둘 다 쓰기 없음) */
export async function enqueueManualPoll(
  db: DbOrTx,
  now: Date,
  actor: string,
): Promise<ManualPollResult> {
  return db.transaction(async (tx) => {
    const res = await tx.execute(sql`
      SELECT value FROM system_state WHERE key = ${SYSTEM_STATE_KEYS.dartHalt}
    `);
    const row = res.rows[0] as { value?: unknown } | undefined;
    const halt = row ? parseDartHaltValue(row.value) : null;
    // 만료된(아직 정리 전인) rate_limited 행은 중단이 아니다
    if (isDartHaltActive(halt, now)) return 'halted';

    const enq = await enqueueJob(tx, 'poll.run', { kind: 'manual' }, { now });
    if (enq.deduped || enq.id === null) return 'already_running';

    await recordAdminAudit(tx, {
      occurredAt: now,
      actor,
      action: 'poll.run_now',
      target: null,
      detail: { jobId: enq.id },
    });
    return { jobId: enq.id };
  });
}

export type ClearHaltResult =
  { kind: 'cleared'; dartStatus: string | null } | { kind: 'none' } | { kind: 'not_config_error' };

/**
 * config_error 중단 해제. 행을 FOR UPDATE 로 잠가 워커의 동시 갱신과 직렬화한다.
 * 유효한 중단이 없으면 'none' (쓰기·감사 없음), 다른 사유면 'not_config_error' (변경 없음)
 */
export async function clearConfigErrorHalt(
  db: DbOrTx,
  now: Date,
  actor: string,
): Promise<ClearHaltResult> {
  return db.transaction(async (tx) => {
    const res = await tx.execute(sql`
      SELECT value FROM system_state WHERE key = ${SYSTEM_STATE_KEYS.dartHalt} FOR UPDATE
    `);
    const row = res.rows[0] as { value?: unknown } | undefined;
    const halt = row ? parseDartHaltValue(row.value) : null;
    if (!halt || !isDartHaltActive(halt, now)) return { kind: 'none' };
    if (halt.reason !== 'config_error') return { kind: 'not_config_error' };

    await tx.execute(sql`
      DELETE FROM system_state
      WHERE key = ${SYSTEM_STATE_KEYS.dartHalt} AND value->>'reason' = 'config_error'
    `);
    await recordAdminAudit(tx, {
      occurredAt: now,
      actor,
      action: 'dart_halt.clear',
      target: null,
      // dartMessage·keyFingerprint 는 넣지 않는다 (보안)
      detail: { reason: 'config_error', dartStatus: halt.dartStatus, setAt: halt.setAt },
    });
    return { kind: 'cleared', dartStatus: halt.dartStatus };
  });
}

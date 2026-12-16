// system_state['ownership_run'] 읽기/쓰기 (지분 갱신의 마지막 실행 기록, P4-2·P4-19).
// 값 형식은 src/lib/ownership.ts 의 ownershipRunValueSchema 이며 웹 상태 화면이 같은 스키마로 읽는다.
// deferredSince: 보류(deferred)가 이어지는 동안 처음 보류된 시각을 유지하고, completed 로 끝나면 비운다.
// noop·yielded 는 이전 값을 그대로 둔다.
// pendingManual (보류된 수동 갱신 요청, P4-2): 호출자가 회사별로 set(요청 시각 기록)·clear(지움)를 지정하고,
// 지정하지 않으면 이전 값을 그대로 둔다. 다른 회사의 요청은 건드리지 않는다.
// 읽기와 쓰기는 한 트랜잭션에서 행 잠금(SELECT … FOR UPDATE)으로 묶는다. 지분 갱신은 지금 dart 레인(동시성 1)에서만
// 실행되지만, 워커가 늘어나 여러 회사의 실행이 겹쳐도 서로의 pendingManual 항목을 지우지 않도록 하기 위해서다.
// 행이 아직 없으면 INSERT … ON CONFLICT DO NOTHING 으로 만들고, 다른 트랜잭션이 먼저 만들었으면 잠금 후 다시 계산한다.

import { eq } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client';
import { SYSTEM_STATE_KEYS, systemState } from '../../db/schema/ops';
import {
  parseOwnershipRunValue,
  type OwnershipRunOutcome,
  type OwnershipRunValue,
  type OwnershipStopReason,
} from '../../lib/ownership';

export async function readOwnershipRun(db: DbOrTx): Promise<OwnershipRunValue | null> {
  const [row] = await db
    .select({ value: systemState.value })
    .from(systemState)
    .where(eq(systemState.key, SYSTEM_STATE_KEYS.ownershipRun));
  return row ? parseOwnershipRunValue(row.value) : null;
}

/** 마지막 실행 기록 (deferredSince·pendingManual 규칙과 동시성 처리는 파일 머리 주석) */
export async function writeOwnershipRun(
  db: DbOrTx,
  input: {
    corpCode: string;
    outcome: OwnershipRunOutcome;
    stopReason: OwnershipStopReason | null;
    /** 이 회사의 보류된 수동 요청: set = 요청 시각(ISO) 기록, clear = 지움, 생략 = 그대로 */
    pendingManual?: { set: string } | 'clear';
  },
  now: Date,
): Promise<OwnershipRunValue> {
  return db.transaction(async (tx) => {
    // 행이 없을 때 동시에 만든 쪽이 있으면 두 번째 시도에서 그 행을 잠그고 다시 계산한다
    for (let attempt = 0; attempt < 2; attempt++) {
      const [row] = await tx
        .select({ value: systemState.value })
        .from(systemState)
        .where(eq(systemState.key, SYSTEM_STATE_KEYS.ownershipRun))
        .for('update');
      const value = nextOwnershipRunValue(
        row ? parseOwnershipRunValue(row.value) : null,
        input,
        now,
      );
      if (row) {
        await tx
          .update(systemState)
          .set({ value, updatedAt: now })
          .where(eq(systemState.key, SYSTEM_STATE_KEYS.ownershipRun));
        return value;
      }
      const inserted = await tx
        .insert(systemState)
        .values({ key: SYSTEM_STATE_KEYS.ownershipRun, value, updatedAt: now })
        .onConflictDoNothing({ target: systemState.key })
        .returning({ key: systemState.key });
      if (inserted.length > 0) return value;
    }
    // 삭제와 생성이 연달아 겹치는 경우만 여기에 온다 (운영에서는 키를 지우지 않는다)
    throw new Error('system_state[ownership_run] 갱신이 경합으로 실패했습니다.');
  });
}

/** 이전 값과 이번 실행 결과로 새 값을 만든다 (형식이 틀린 이전 값은 null 로 받아 새로 시작한다) */
function nextOwnershipRunValue(
  prev: OwnershipRunValue | null,
  input: Parameters<typeof writeOwnershipRun>[1],
  now: Date,
): OwnershipRunValue {
  let deferredSince: string | null;
  if (input.outcome === 'completed') deferredSince = null;
  else if (input.outcome === 'deferred') deferredSince = prev?.deferredSince ?? now.toISOString();
  else deferredSince = prev?.deferredSince ?? null;
  const pending = new Map(Object.entries(prev?.pendingManual ?? {}));
  if (input.pendingManual === 'clear') pending.delete(input.corpCode);
  else if (input.pendingManual) pending.set(input.corpCode, input.pendingManual.set);
  return {
    at: now.toISOString(),
    corpCode: input.corpCode,
    outcome: input.outcome,
    stopReason: input.stopReason,
    deferredSince,
    ...(pending.size > 0 ? { pendingManual: Object.fromEntries(pending) } : {}),
  };
}

/** 보류된 수동 갱신 요청 (회사 코드 → 요청 시각). 없으면 빈 Map */
export async function readPendingManualOwnership(db: DbOrTx): Promise<Map<string, Date>> {
  const run = await readOwnershipRun(db);
  const out = new Map<string, Date>();
  for (const [corpCode, at] of Object.entries(run?.pendingManual ?? {})) {
    out.set(corpCode, new Date(at));
  }
  return out;
}

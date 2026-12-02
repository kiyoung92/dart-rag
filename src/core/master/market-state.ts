// system_state['market_sync'] 읽기/쓰기 (시장 구분 일괄 갱신의 마지막 실행 기록).
// 별도 테이블 없이 키-값 한 행에 마지막 실행과 마지막 성공 시각(lastSuccessAt)을 함께 보관한다.
// 웹(상태 화면)은 src/db/schema/ops.ts 의 parseMarketSyncValue 로 같은 값을 읽는다.

import { eq } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client';
import {
  SYSTEM_STATE_KEYS,
  parseMarketSyncValue,
  systemState,
  type MarketSyncStateValue,
} from '../../db/schema/ops';

export async function readMarketSyncState(db: DbOrTx): Promise<MarketSyncStateValue | null> {
  const [row] = await db
    .select({ value: systemState.value })
    .from(systemState)
    .where(eq(systemState.key, SYSTEM_STATE_KEYS.marketSync));
  return row ? parseMarketSyncValue(row.value) : null;
}

export async function writeMarketSyncState(
  db: DbOrTx,
  value: MarketSyncStateValue,
  now: Date,
): Promise<void> {
  await db
    .insert(systemState)
    .values({ key: SYSTEM_STATE_KEYS.marketSync, value, updatedAt: now })
    .onConflictDoUpdate({ target: systemState.key, set: { value, updatedAt: now } });
}

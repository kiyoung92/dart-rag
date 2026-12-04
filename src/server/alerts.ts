// 알림 읽음 처리 (웹 프로세스의 DB 쓰기, 관리자 Route Handler 전용 — M4 D3).
// - 읽음 상태는 워크스페이스 단위 1개 (alert.read_at). 처음 읽은 시각을 유지한다 (멱등)
// - "모두 읽음" 은 upToId 이하만 처리해 화면을 본 뒤 도착한 알림을 남긴다
// - 읽음 표시는 설정 변경이 아니므로 감사 기록(ADR-034)을 남기지 않는다 (호출자가 로그만 남김)
// UI 코드는 이 모듈을 import 할 수 없다 (ESLint UI 경계: src/server/queries·auth/session·contracts 만 허용).

import 'server-only';
import { sql } from 'drizzle-orm';
import type { DbOrTx } from '@/db/client';

/** 알림 1건 읽음 처리. 이미 읽었으면 처음 시각을 유지한다. 반환: 알림이 있으면 true */
export async function markAlertRead(db: DbOrTx, id: number, now: Date): Promise<boolean> {
  const res = await db.execute(sql`
    UPDATE alert SET read_at = COALESCE(read_at, ${now}::timestamptz)
    WHERE id = ${id}
    RETURNING id
  `);
  return res.rows.length > 0;
}

/** 읽지 않은 알림 일괄 읽음 처리 (upToId 를 주면 id <= upToId 만). 반환: 처리한 건수 */
export async function markAllAlertsRead(db: DbOrTx, now: Date, upToId?: number): Promise<number> {
  const bound = upToId === undefined ? sql`` : sql`AND id <= ${upToId}`;
  const res = await db.execute(sql`
    UPDATE alert SET read_at = ${now}::timestamptz
    WHERE read_at IS NULL ${bound}
  `);
  return Number(res.rowCount ?? 0);
}

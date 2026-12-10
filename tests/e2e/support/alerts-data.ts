// 알림함·공시 상세·상태 화면 E2E 시드: 테스트 DB 에 알림·읽음 상태·Slack 전송 행을 직접 넣는다 (실제 외부 호출 없음).
// 서버는 시스템 시계를 쓰므로 시각은 현재 기준 상대값으로 만든다.
import { sql } from 'drizzle-orm';
import { classifyReportName } from '../../../src/core/classify/classify';
import type { Db } from '../../../src/db/client';
import { alert, notificationDelivery, type DeliveryStatus } from '../../../src/db/schema/alerts';
import { systemState } from '../../../src/db/schema/ops';
import { addFiling, resetFeedData } from './feed-data';

/** 피드 데이터 + 알림 읽음 상태 + Slack 전송 행/보고 + 로그인 시도·세션을 비운다 */
export async function resetAlertData(db: Db): Promise<void> {
  await resetFeedData(db);
  await db.execute(
    sql`TRUNCATE TABLE notification_delivery, admin_session, login_attempt RESTART IDENTITY CASCADE`,
  );
  await db.execute(sql`DELETE FROM system_state WHERE key = 'slack_notify'`);
}

export interface SeedAlert {
  rceptNo: string;
  corpCode: string;
  corpName: string;
  reportNm: string;
  /** 'YYYY-MM-DD' */
  rceptDt: string;
  /** 알림 생성 시각 (기본: 지금) */
  createdAt?: Date;
  /** 읽은 시각 (기본: 안 읽음) */
  readAt?: Date | null;
  originalRceptNo?: string;
  flrNm?: string;
}

/** 공시 + 알림을 만들고 알림 ID 를 돌려준다 */
export async function addAlert(db: Db, a: SeedAlert): Promise<number> {
  await addFiling(db, {
    rceptNo: a.rceptNo,
    corpCode: a.corpCode,
    corpName: a.corpName,
    reportNm: a.reportNm,
    rceptDt: a.rceptDt,
    originalRceptNo: a.originalRceptNo,
    flrNm: a.flrNm,
    alerted: false,
  });
  const c = classifyReportName(a.reportNm);
  const [row] = await db
    .insert(alert)
    .values({
      rceptNo: a.rceptNo,
      corpCode: a.corpCode,
      category: c.category,
      createdAt: a.createdAt ?? new Date(),
      readAt: a.readAt ?? null,
    })
    .returning({ id: alert.id });
  return row!.id;
}

export async function alertReadAt(db: Db, alertId: number): Promise<Date | null> {
  const res = await db.execute(sql`SELECT read_at FROM alert WHERE id = ${alertId}`);
  const v = (res.rows[0] as { read_at: Date | string | null } | undefined)?.read_at ?? null;
  return v === null ? null : new Date(v);
}

/** 알림을 안 읽음으로 되돌린다 (상세 화면의 자동 읽음 경로를 매 방문마다 다시 타게 한다) */
export async function markAlertUnread(db: Db, alertId: number): Promise<void> {
  await db.execute(sql`UPDATE alert SET read_at = NULL WHERE id = ${alertId}`);
}

export async function unreadCountInDb(db: Db): Promise<number> {
  const res = await db.execute(sql`SELECT count(*)::int AS n FROM alert WHERE read_at IS NULL`);
  return Number((res.rows[0] as { n: number }).n);
}

export async function addDelivery(
  db: Db,
  alertId: number,
  o: { status: DeliveryStatus; lastError?: string | null; updatedAt?: Date; attempts?: number },
): Promise<void> {
  const at = o.updatedAt ?? new Date();
  await db.insert(notificationDelivery).values({
    alertId,
    channel: 'slack',
    status: o.status,
    attempts: o.attempts ?? 1,
    lastError: o.lastError ?? null,
    createdAt: at,
    updatedAt: at,
  });
}

/** 워커가 보고한 Slack 사용 여부 (system_state['slack_notify']) */
export async function setSlackReport(
  db: Db,
  o: { enabled: boolean; maxRetries?: number; reportedAt?: Date },
): Promise<void> {
  const at = o.reportedAt ?? new Date();
  const value = { enabled: o.enabled, maxRetries: o.maxRetries ?? 3, reportedAt: at.toISOString() };
  await db
    .insert(systemState)
    .values({ key: 'slack_notify', value, updatedAt: at })
    .onConflictDoUpdate({ target: systemState.key, set: { value, updatedAt: at } });
}

/** 관리자 세션을 모두 지운다 (세션 만료 재현) */
export async function expireAdminSessions(db: Db): Promise<void> {
  await db.execute(sql`TRUNCATE TABLE admin_session RESTART IDENTITY CASCADE`);
}

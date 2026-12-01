// OpenDART 호출 원장 (api_call_ledger). HTTP 시도 1회당 1행, 재시도 포함 (AC18).
// 인증키·URL 은 저장하지 않는다.

import { and, count, eq, inArray } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client';
import { apiCallLedger, isDartCallPurpose, type DartCallPurpose } from '../../db/schema/ops';
import { toKstDate } from '../shared/kst';
import type { DartEndpoint } from './types';

export interface LedgerEntry {
  calledAt: Date;
  endpoint: DartEndpoint;
  purpose: DartCallPurpose;
  corpCode?: string | null;
  rceptNo?: string | null;
  httpStatus: number | null;
  dartStatus: string | null;
  durationMs: number;
  errorClass: string | null;
}

/** 원장 1행 기록 (kst_date 는 calledAt 의 KST 날짜) */
export async function recordDartCall(db: DbOrTx, entry: LedgerEntry): Promise<void> {
  // purpose 는 DB CHECK 가 없으므로 여기서 검증한다 (알 수 없는 용도는 프로그래밍 오류)
  if (!isDartCallPurpose(entry.purpose)) {
    throw new TypeError(`알 수 없는 OpenDART 호출 용도: ${String(entry.purpose)}`);
  }
  await db.insert(apiCallLedger).values({
    calledAt: entry.calledAt,
    kstDate: toKstDate(entry.calledAt),
    endpoint: entry.endpoint,
    purpose: entry.purpose,
    corpCode: entry.corpCode ?? null,
    rceptNo: entry.rceptNo ?? null,
    httpStatus: entry.httpStatus,
    dartStatus: entry.dartStatus,
    durationMs: Math.max(0, Math.round(entry.durationMs)),
    errorClass: entry.errorClass,
  });
}

/** KST 날짜의 호출 수 (purposes 를 주면 해당 용도만) */
export async function countDartCalls(
  db: DbOrTx,
  kstDate: string,
  purposes?: readonly DartCallPurpose[],
): Promise<number> {
  const where =
    purposes && purposes.length > 0
      ? and(eq(apiCallLedger.kstDate, kstDate), inArray(apiCallLedger.purpose, [...purposes]))
      : eq(apiCallLedger.kstDate, kstDate);
  const [row] = await db.select({ n: count() }).from(apiCallLedger).where(where);
  return Number(row?.n ?? 0);
}

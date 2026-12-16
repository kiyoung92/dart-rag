// OpenDART 호출 가드: 모든 HTTP 시도 직전에 실행된다.
// - halt(rate_limited / config_error / maintenance)가 유효하면 어떤 용도든 호출을 거부한다 (AC14–16).
// - 일일 소프트 상한(오늘 KST 원장 전체 합계)에 도달하면 backfill/document/market_sync/report_discovery/fin_bulk/
//   fin_full/ownership 용도만 거부한다 (AC18, P2-1, P3-1, P4-1).
//   정기 폴링(poll)과 마스터 동기화(master)는 020 을 받을 때까지 계속한다.

import { eq, sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client';
import {
  SYSTEM_STATE_KEYS,
  isDartHaltActive,
  parseDartHaltValue,
  systemState,
  type DartCallPurpose,
  type DartHaltReason,
  type DartHaltValue,
} from '../../db/schema/ops';
import { addKstDays, kstDateTimeToUtc, toKstDate } from '../shared/kst';
import { countDartCalls } from './ledger';
import { DartHaltedError, DartSoftCapError } from './types';

/** 소프트 상한의 영향을 받는 용도 (정기 폴링·마스터 동기화는 계속한다) */
export const SOFT_CAP_PURPOSES: readonly DartCallPurpose[] = [
  'backfill',
  'document',
  'market_sync',
  // 사업보고서 탐색 (P2-M1). 보고서 원문 다운로드는 document 용도로 이미 상한 대상이다
  'report_discovery',
  // 재무 주요계정 일괄 적재 (P3-M1). 상한에 걸리면 멈추고 다음 KST 날짜에 커서부터 이어서 적재한다 (P3-3)
  'fin_bulk',
  // 단일회사 전체 재무제표 조회 (P3-M3). 상한에 걸리면 작업이 멈추고 스케줄러 스윕이 해제 후 다시 등록한다
  'fin_full',
  // 지분·주주 데이터 조회 (P4-M1). 상한에 걸리면 작업이 보류(deferred)로 멈추고 스케줄러 스윕이 해제 후 남은 항목을 다시 등록한다
  'ownership',
];

/** rate_limited 해제 시각에 더하는 여유 (계획: +5분) */
export const RATE_LIMIT_MARGIN_MS = 5 * 60 * 1000;

/** 현재 halt 상태 조회 (만료 여부와 무관하게 저장된 값) */
export async function getDartHalt(db: DbOrTx): Promise<DartHaltValue | null> {
  const [row] = await db
    .select({ value: systemState.value })
    .from(systemState)
    .where(eq(systemState.key, SYSTEM_STATE_KEYS.dartHalt));
  return row ? parseDartHaltValue(row.value) : null;
}

export interface SetHaltInput {
  reason: DartHaltReason;
  until: Date | null;
  dartStatus: string | null;
  dartMessage: string | null;
  keyFingerprint: string | null;
  now: Date;
}

/** halt 기록 (기존 값을 덮어쓴다) */
export async function setDartHalt(db: DbOrTx, input: SetHaltInput): Promise<DartHaltValue> {
  const value: DartHaltValue = {
    reason: input.reason,
    until: input.until ? input.until.toISOString() : null,
    dartStatus: input.dartStatus,
    dartMessage: input.dartMessage,
    keyFingerprint: input.keyFingerprint,
    setAt: input.now.toISOString(),
  };
  await db
    .insert(systemState)
    .values({ key: SYSTEM_STATE_KEYS.dartHalt, value, updatedAt: input.now })
    .onConflictDoUpdate({
      target: systemState.key,
      set: { value, updatedAt: input.now },
    });
  return value;
}

/** halt 해제. reason 을 주면 해당 사유일 때만 해제한다. 반환: 해제했으면 true */
export async function clearDartHalt(db: DbOrTx, reason?: DartHaltReason): Promise<boolean> {
  const res =
    reason === undefined
      ? await db.delete(systemState).where(eq(systemState.key, SYSTEM_STATE_KEYS.dartHalt))
      : await db
          .delete(systemState)
          .where(
            sql`${systemState.key} = ${SYSTEM_STATE_KEYS.dartHalt} and ${systemState.value}->>'reason' = ${reason}`,
          );
  return (res.rowCount ?? 0) > 0;
}

/**
 * 만료된 halt 정리 (스케줄러 tick 용). 반환: 정리했으면 true
 * 조회 후 삭제 사이에 새 halt 가 기록되는 경쟁을 피하도록 조건부 DELETE 한 문장으로 처리한다.
 * until 이 없는 halt(config_error)는 만료되지 않으므로 여기서 지워지지 않는다.
 * (until 형식이 깨진 값은 parseDartHaltValue 가 거부하므로 정상 경로에서는 기록되지 않는다)
 */
export async function clearExpiredDartHalt(db: DbOrTx, now: Date): Promise<boolean> {
  const res = await db.delete(systemState).where(
    sql`${systemState.key} = ${SYSTEM_STATE_KEYS.dartHalt}
        and jsonb_typeof(${systemState.value}->'until') = 'string'
        and (${systemState.value}->>'until')::timestamptz <= ${now.toISOString()}::timestamptz`,
  );
  return (res.rowCount ?? 0) > 0;
}

/**
 * 워커 기동 시 호출: config_error halt 가 다른 키 지문으로 기록되어 있으면(=키가 교체됨) 해제한다.
 * 반환: 해제했으면 true
 */
export async function clearConfigErrorIfKeyChanged(
  db: DbOrTx,
  currentFingerprint: string,
): Promise<boolean> {
  const halt = await getDartHalt(db);
  if (!halt || halt.reason !== 'config_error') return false;
  if (halt.keyFingerprint === currentFingerprint) return false;
  return clearDartHalt(db, 'config_error');
}

/**
 * 020 이후 재개 시각: now 이후 처음 도래하는 KST resetHour:00 + 5분.
 * (초기화 시각이 같은 날 아직 남아 있으면 당일, 지났으면 다음 날)
 */
export function rateLimitHaltUntil(now: Date, resetHourKst: number): Date {
  const today = toKstDate(now);
  let candidate = new Date(kstDateTimeToUtc(today, resetHourKst).getTime() + RATE_LIMIT_MARGIN_MS);
  if (candidate.getTime() <= now.getTime()) {
    candidate = new Date(
      kstDateTimeToUtc(addKstDays(today, 1), resetHourKst).getTime() + RATE_LIMIT_MARGIN_MS,
    );
  }
  return candidate;
}

export interface GuardInput {
  now: Date;
  purpose: DartCallPurpose;
  softCap: number;
}

/**
 * 호출 허용 여부 확인. 거부 시 DartHaltedError / DartSoftCapError 를 던진다.
 * (거부된 호출은 HTTP 시도가 아니므로 원장에 기록하지 않는다)
 */
export async function assertDartCallAllowed(db: DbOrTx, input: GuardInput): Promise<void> {
  const halt = await getDartHalt(db);
  if (halt && isDartHaltActive(halt, input.now)) {
    throw new DartHaltedError(halt.reason, halt.until ? new Date(halt.until) : null);
  }
  if (SOFT_CAP_PURPOSES.includes(input.purpose)) {
    const used = await countDartCalls(db, toKstDate(input.now));
    if (used >= input.softCap) throw new DartSoftCapError(used, input.softCap);
  }
}

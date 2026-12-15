// 전체 재무제표 스냅숏·원본 저장과 상태 읽기 (P3-M3).
// - saveFullOk (항목 1개 = 한 트랜잭션):
//   1. 스냅숏 upsert. 내용 열(status, rcept_no, currency, rows, 개수)이 같으면 바꾸지 않는다
//      (ON CONFLICT … WHERE (내용 열) IS DISTINCT FROM excluded → updated_at 은 내용이 바뀔 때만 움직인다).
//      새 rcept_no(정정)는 행과 출처를 덮어쓴다 (ADR-089).
//   2. 시도 기록: fetched_at·attempted_at 을 지금으로, 연속 실패와 오류 분류를 비운다 (내용 비교와 별도 문장).
//   3. 원본 upsert (rcept_no 별 버전). 같은 접수번호는 본문이 달라졌을 때만 body·body_bytes·last_seen_at 을 바꾼다.
//      정정 공시는 새 행(새 버전)이 되고 이전 버전은 남는다 (U2, 무기한 보관).
//      원본 본문은 저장 전에 sanitizeFullBodyEnvelope 로 행 밖 필드(status·message 등)만 정리한다
//      (U+0000 제거, 짝 없는 서로게이트 → U+FFFD). list(행)는 건드리지 않으므로 행 안의 \u0000 은
//      여전히 jsonb 저장 오류(22P05) → fetch-full.ts 의 unstorable_response 가 된다.
// - saveFullNoData: 013 또는 000 + 빈 목록 → status no_data, rows [] (같은 방식의 내용 비교 + 시도 기록). 원본은 저장하지 않는다.
// - recordFullFailure: 항목 실패. 행이 없으면 status failed 로 새로 만들고, 있으면 status·rows 는 그대로 둔 채
//   연속 실패 수(+1)·오류 분류·OpenDART status·attempted_at 만 바꾼다 (이미 받은 행을 지우지 않는다).
// - 오류 분류·status 는 짧은 코드만 저장한다 (메시지·응답 본문 없음, 관리자 전용 ADR-047).

import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client';
import { finFullStatement, type FinFsDiv, type FinFullStatus } from '../../db/schema/financials';
import { FIN_FETCH_FULL_DEDUPE_PREFIX, type FinFullStoredRow } from '../../lib/fin-full';
import { sanitizeStoredText } from '../summaries/generate';
import { FIN_FULL_REPRT } from './full-plan';
import type { FullRowsResult } from './full-rows';

/** smallint 상한 (개수 열 보호) */
const SMALLINT_MAX = 32767;
const clampSmall = (n: number) => Math.max(0, Math.min(SMALLINT_MAX, Math.trunc(n)));

export interface FullItemRef {
  corpCode: string;
  bsnsYear: number;
  fsDiv: FinFsDiv;
}

export interface FullStateRow {
  bsnsYear: number;
  fsDiv: string;
  status: FinFullStatus;
  fetchedAt: Date | null;
  attemptedAt: Date;
  consecutiveFailures: number;
}

const itemWhere = (k: FullItemRef) =>
  and(
    eq(finFullStatement.corpCode, k.corpCode),
    eq(finFullStatement.bsnsYear, k.bsnsYear),
    eq(finFullStatement.reprtCode, FIN_FULL_REPRT),
    eq(finFullStatement.fsDiv, k.fsDiv),
  );

/** 회사들의 항목 상태 (rows·진단 열은 읽지 않는다). 연도는 대상 창으로 제한한다 */
export async function readFullStates(
  db: DbOrTx,
  corpCodes: readonly string[],
  years: readonly number[],
): Promise<Array<FullStateRow & { corpCode: string }>> {
  if (corpCodes.length === 0 || years.length === 0) return [];
  const rows = await db
    .select({
      corpCode: finFullStatement.corpCode,
      bsnsYear: finFullStatement.bsnsYear,
      fsDiv: finFullStatement.fsDiv,
      status: finFullStatement.status,
      fetchedAt: finFullStatement.fetchedAt,
      attemptedAt: finFullStatement.attemptedAt,
      consecutiveFailures: finFullStatement.consecutiveFailures,
    })
    .from(finFullStatement)
    .where(
      and(
        inArray(finFullStatement.corpCode, [...corpCodes]),
        eq(finFullStatement.reprtCode, FIN_FULL_REPRT),
        inArray(finFullStatement.bsnsYear, [...years]),
      ),
    );
  return rows;
}

interface SnapshotContent {
  status: FinFullStatus;
  rceptNo: string | null;
  currency: string | null;
  rows: FinFullStoredRow[];
  rowCount: number;
  mainRowCount: number;
  nonstandardCount: number;
  rejectedCount: number;
}

/** 스냅숏 내용 upsert + 시도 기록 (같은 트랜잭션 핸들에서). 반환: 내용이 새로 쓰였는지 */
async function upsertSnapshot(
  tx: DbOrTx,
  key: FullItemRef,
  content: SnapshotContent,
  now: Date,
): Promise<'inserted' | 'updated' | 'unchanged'> {
  const res = await tx
    .insert(finFullStatement)
    .values({
      corpCode: key.corpCode,
      bsnsYear: key.bsnsYear,
      reprtCode: FIN_FULL_REPRT,
      fsDiv: key.fsDiv,
      status: content.status,
      rceptNo: content.rceptNo,
      currency: content.currency,
      rows: content.rows,
      rowCount: clampSmall(content.rowCount),
      mainRowCount: clampSmall(content.mainRowCount),
      nonstandardCount: clampSmall(content.nonstandardCount),
      rejectedCount: clampSmall(content.rejectedCount),
      fetchedAt: now,
      attemptedAt: now,
      consecutiveFailures: 0,
      lastErrorClass: null,
      lastDartStatus: null,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [
        finFullStatement.corpCode,
        finFullStatement.bsnsYear,
        finFullStatement.reprtCode,
        finFullStatement.fsDiv,
      ],
      set: {
        status: sql`excluded.status`,
        rceptNo: sql`excluded.rcept_no`,
        currency: sql`excluded.currency`,
        rows: sql`excluded.rows`,
        rowCount: sql`excluded.row_count`,
        mainRowCount: sql`excluded.main_row_count`,
        nonstandardCount: sql`excluded.nonstandard_count`,
        rejectedCount: sql`excluded.rejected_count`,
        updatedAt: sql`excluded.updated_at`,
      },
      setWhere: sql`(${finFullStatement.status}, ${finFullStatement.rceptNo}, ${finFullStatement.currency},
          ${finFullStatement.rows}, ${finFullStatement.rowCount}, ${finFullStatement.mainRowCount},
          ${finFullStatement.nonstandardCount}, ${finFullStatement.rejectedCount})
        IS DISTINCT FROM (excluded.status, excluded.rcept_no, excluded.currency, excluded.rows,
          excluded.row_count, excluded.main_row_count, excluded.nonstandard_count, excluded.rejected_count)`,
    })
    // xmax = 0 이면 새로 삽입된 행 (값이 같아 건너뛴 행은 반환되지 않음)
    .returning({ inserted: sql<boolean>`(xmax = 0)` });
  // 시도 기록은 내용과 무관하게 항상 갱신한다 (updated_at 은 건드리지 않는다)
  await tx
    .update(finFullStatement)
    .set({
      fetchedAt: now,
      attemptedAt: now,
      consecutiveFailures: 0,
      lastErrorClass: null,
      lastDartStatus: null,
    })
    .where(itemWhere(key));
  if (res.length === 0) return 'unchanged';
  return res[0]!.inserted ? 'inserted' : 'updated';
}

export interface FullOkSaveResult {
  snapshot: 'inserted' | 'updated' | 'unchanged';
  raw: 'inserted' | 'updated' | 'unchanged';
}

/** 키·문자열 값을 깊이 상관없이 정리한다. 정리 후 키가 겹치면 원래부터 깨끗한 키가 이긴다 */
function sanitizeJsonValue(value: unknown): unknown {
  if (typeof value === 'string') return sanitizeStoredText(value);
  if (Array.isArray(value)) return value.map((item: unknown) => sanitizeJsonValue(item));
  if (value !== null && typeof value === 'object') {
    return sanitizeEntries(Object.entries(value as Record<string, unknown>), null);
  }
  return value;
}

/**
 * 키를 정리하고 값은 sanitizeJsonValue 로 정리한 새 객체를 만든다.
 * - passthroughKey 와 같은 (원래) 키의 값은 정리하지 않고 같은 참조로 둔다 (null 이면 모두 정리)
 * - 값 정리를 콜백으로 받지 않는다: 인자 하나짜리 함수를 (key, value) 자리에 잘못 넘겨
 *   값 대신 키가 들어가는 실수를 타입 검사가 막지 못하기 때문이다
 * - 깨끗한 키를 먼저 넣고, 정리해서 바뀐 키는 같은 키가 아직 없을 때만 넣는다
 * - Object.fromEntries 를 쓰므로 '__proto__' 키도 일반 속성으로 남는다 (프로토타입을 바꾸지 않는다)
 */
function sanitizeEntries(
  entries: ReadonlyArray<readonly [string, unknown]>,
  passthroughKey: string | null,
): Record<string, unknown> {
  const mapValue = (key: string, value: unknown): unknown =>
    passthroughKey !== null && key === passthroughKey ? value : sanitizeJsonValue(value);
  const out = new Map<string, unknown>();
  const dirty: Array<readonly [string, unknown]> = [];
  for (const [k, v] of entries) {
    const clean = sanitizeStoredText(k);
    if (clean === k) out.set(k, mapValue(k, v));
    else dirty.push([k, v]);
  }
  for (const [k, v] of dirty) {
    const clean = sanitizeStoredText(k);
    if (!out.has(clean)) out.set(clean, mapValue(k, v));
  }
  return Object.fromEntries(out);
}

/**
 * 원본 저장용 응답 본문 정리 (입력은 바꾸지 않고 새 객체를 돌려준다).
 * - 최상위 list 는 같은 참조로 그대로 둔다 (행 원문은 바이트 그대로 보관한다)
 * - 그 밖의 최상위 키와 그 값(깊이 상관없이 모든 문자열과 키)은 sanitizeStoredText 로 정리한다
 * - 숫자·불리언·null 은 그대로 둔다
 */
export function sanitizeFullBodyEnvelope(body: Record<string, unknown>): Record<string, unknown> {
  return sanitizeEntries(Object.entries(body), 'list');
}

/** ok 응답 저장 (스냅숏 + 원본 버전, 한 트랜잭션). normalized.rceptNo 는 null 이 아니어야 한다 */
export async function saveFullOk(
  db: Db,
  input: {
    key: FullItemRef;
    normalized: FullRowsResult & { rceptNo: string };
    body: Record<string, unknown>;
    now: Date;
  },
): Promise<FullOkSaveResult> {
  const { key, normalized, now } = input;
  // 행 밖 필드의 저장 불가 문자 때문에 항목 전체가 실패하지 않도록 정리한 본문을 저장한다
  const bodyJson = JSON.stringify(sanitizeFullBodyEnvelope(input.body));
  const bodyBytes = Buffer.byteLength(bodyJson, 'utf8');
  return db.transaction(async (tx) => {
    const snapshot = await upsertSnapshot(
      tx,
      key,
      {
        status: 'ok',
        rceptNo: normalized.rceptNo,
        currency: normalized.currency,
        rows: normalized.rows,
        rowCount: normalized.rows.length,
        mainRowCount: normalized.mainRowCount,
        nonstandardCount: normalized.nonstandardCount,
        rejectedCount: normalized.rejectedCount,
      },
      now,
    );
    const rawRes = await tx.execute(sql`
      INSERT INTO fin_raw_statement AS r
        (corp_code, bsns_year, reprt_code, fs_div, rcept_no, body, body_bytes, first_seen_at, last_seen_at)
      VALUES (${key.corpCode}, ${key.bsnsYear}, ${FIN_FULL_REPRT}, ${key.fsDiv}, ${normalized.rceptNo},
        ${bodyJson}::jsonb, ${bodyBytes}, ${now}, ${now})
      ON CONFLICT (corp_code, bsns_year, reprt_code, fs_div, rcept_no) DO UPDATE SET
        body = excluded.body,
        body_bytes = excluded.body_bytes,
        last_seen_at = excluded.last_seen_at
      WHERE r.body IS DISTINCT FROM excluded.body
      RETURNING (xmax = 0) AS inserted
    `);
    const rawRow = rawRes.rows[0] as { inserted?: unknown } | undefined;
    const raw =
      rawRow === undefined ? 'unchanged' : rawRow.inserted === true ? 'inserted' : 'updated';
    return { snapshot, raw };
  });
}

/** no_data 저장 (013 또는 000 + 빈 목록). 이전 행은 비운다 */
export async function saveFullNoData(
  db: Db,
  key: FullItemRef,
  now: Date,
): Promise<'inserted' | 'updated' | 'unchanged'> {
  return db.transaction((tx) =>
    upsertSnapshot(
      tx,
      key,
      {
        status: 'no_data',
        rceptNo: null,
        currency: null,
        rows: [],
        rowCount: 0,
        mainRowCount: 0,
        nonstandardCount: 0,
        rejectedCount: 0,
      },
      now,
    ),
  );
}

/** 항목 실패 기록 (규칙은 파일 머리 주석) */
export async function recordFullFailure(
  db: DbOrTx,
  key: FullItemRef,
  info: { errorClass: string; dartStatus: string | null },
  now: Date,
): Promise<void> {
  // 짧은 코드만 저장한다 (형식이 다르면 일반 분류로 바꾼다)
  const errorClass = /^[a-z0-9_]{1,40}$/.test(info.errorClass) ? info.errorClass : 'unknown';
  const dartStatus =
    info.dartStatus !== null && /^[0-9]{3}$/.test(info.dartStatus) ? info.dartStatus : null;
  await db
    .insert(finFullStatement)
    .values({
      corpCode: key.corpCode,
      bsnsYear: key.bsnsYear,
      reprtCode: FIN_FULL_REPRT,
      fsDiv: key.fsDiv,
      status: 'failed',
      attemptedAt: now,
      consecutiveFailures: 1,
      lastErrorClass: errorClass,
      lastDartStatus: dartStatus,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [
        finFullStatement.corpCode,
        finFullStatement.bsnsYear,
        finFullStatement.reprtCode,
        finFullStatement.fsDiv,
      ],
      set: {
        consecutiveFailures: sql`LEAST(${finFullStatement.consecutiveFailures} + 1, ${SMALLINT_MAX})`,
        lastErrorClass: sql`excluded.last_error_class`,
        lastDartStatus: sql`excluded.last_dart_status`,
        attemptedAt: sql`excluded.attempted_at`,
      },
    });
}

// ---------------------------------------------------------------------------
// 스케줄러 스윕 대상
// ---------------------------------------------------------------------------

/** 작업이 실패(failed/dead)로 끝난 뒤 같은 회사를 다시 등록하기 전 최소 간격 (DB 오류 등 반복 방지) */
export const FIN_FULL_JOB_FAILURE_COOLDOWN_MS = 15 * 60 * 1000;

/**
 * 스윕 후보: 활성 관심 회사 중 상장사(stock_code 있음)이고, 활성 fin.fetch_full 작업이 없으며,
 * 최근 FIN_FULL_JOB_FAILURE_COOLDOWN_MS 안에 실패로 끝난 작업이 없는 회사 (corp_code 순).
 * 관심 회사에서 뺀 회사(effective_to 있음)는 대상이 아니다 (저장된 값은 그대로 둔다)
 */
export async function listFullSweepCorps(db: DbOrTx, now: Date): Promise<string[]> {
  const since = new Date(now.getTime() - FIN_FULL_JOB_FAILURE_COOLDOWN_MS);
  const res = await db.execute(sql`
    SELECT DISTINCT m.corp_code
    FROM workspace_member m
    JOIN corp c ON c.corp_code = m.corp_code
    WHERE m.effective_to IS NULL
      AND c.stock_code IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM jobs j
        WHERE j.dedupe_key = ${FIN_FETCH_FULL_DEDUPE_PREFIX} || m.corp_code::text
          AND j.status IN ('queued', 'running')
      )
      AND NOT EXISTS (
        SELECT 1 FROM jobs j
        WHERE j.dedupe_key = ${FIN_FETCH_FULL_DEDUPE_PREFIX} || m.corp_code::text
          AND j.status IN ('failed', 'dead')
          AND j.finished_at > ${since}
      )
    ORDER BY m.corp_code
  `);
  return (res.rows as Array<{ corp_code: string }>).map((r) => String(r.corp_code));
}

// 지분 데이터 저장과 상태 읽기 (P4-3·P4-4·P4-6·P4-25).
// 공통
// - 내용 upsert 는 ON CONFLICT … DO UPDATE … WHERE (내용 열) IS DISTINCT FROM excluded 로 한다. 같은 응답을 다시 받으면
//   내용 열과 updated_at 이 그대로다 (P4-4). 시도 기록(fetched_at·attempted_at·실패 수 초기화)은 별도 문장으로 항상 쓴다.
// - 오류 분류·status 는 짧은 코드만 저장한다 (메시지·응답 본문 없음, 관리자 전용 ADR-047).
// 회사 단위 출처 (own_source_state)
// - saveMajorStockOk (한 트랜잭션): 행 upsert (지우지 않는다, ADR-116) → 정정 최신본 규칙(대체됨 표시) → 상태 기록.
//   정정 최신본 규칙: 응답의 올바른 접수번호 집합 present, 남은 행 중 가장 이른 접수일 minDt 에 대해
//   · superseded_at 이 비어 있고 rcept_dt >= minDt 인데 present 에 없는 저장 행 → superseded_at = now
//     (응답이 덮는 기간 안에서 빠졌으니 정정으로 대체되었거나 철회된 것)
//   · rcept_dt < minDt 인 행은 2년 창 밖으로 밀려난 것이라 그대로 둔다 (절대 지우지 않는다)
//   · present 에 다시 나타난 행은 superseded_at 을 null 로 되돌린다
//   · 남은 행이 0개이거나 같은 회사의 행을 읽지 못해 버렸으면(접수번호·접수일 오류) 표시하지 않는다
//     (일부만 읽은 응답으로 빠짐을 증명할 수 없다)
// - saveFilingMeta (한 트랜잭션): 이전 5% 보고 메타데이터 upsert. 대체됨 표시는 complete(전체 페이지를 받음, 재읽기·잘림·읽지 못한 항목 없음)일 때만
//   고정 조회 범위(OWNERSHIP_LIST_BGN_DE 이후) 전체에 대해 한다. markState 가 false 면 행만 저장한다(부분 실패 시)
// 기간 단위 출처 (own_period_report + 행 테이블)
// - savePeriodOk (한 트랜잭션): 머리 upsert(내용 열 비교, RETURNING) → 머리가 바뀌었을 때만 그 키의 행을 지우고 새로 넣는다
//   (새 rcept_no = 정정이면 값과 출처를 함께 바꾼다, ADR-089·P4-6) → 시도 기록
// no_data (013 또는 000 + 빈 목록)
// - 기존 상태가 ok 면 상태·내용을 그대로 두고 fetched_at·attempted_at 만 찍는다 (P4-3, 로그 ownership.no_data_kept_ok 는 호출자가 남긴다)
// - 그 밖에는 status no_data 로 upsert. 실패로 세지 않는다
// 실패
// - 행이 없으면 failed 로 새로 만들고, 있으면 실패 수 +1·오류 분류·OpenDART status·attempted_at 만 바꾼다 (상태·내용 보존, P4-3)

import { and, eq, inArray, isNotNull, isNull, gte, notInArray, sql, type SQL } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client';
import {
  ownFilingMeta,
  ownHolder,
  ownHolderChange,
  ownMajorHolding,
  ownPeriodReport,
  ownShareTotal,
  ownSourceState,
} from '../../db/schema/ownership';
import {
  OWNERSHIP_LIST_BGN_DE,
  OWNERSHIP_REFRESH_DEDUPE_PREFIX,
  OWNERSHIP_REPRT_CODE,
  type OwnCorpSource,
  type OwnPeriodSource,
} from '../../lib/ownership';
import { fromCompactDate } from '../shared/kst';
import type { OwnershipItemStateLike, OwnershipTrigger } from './plan';
import type {
  FilingMetaRowInput,
  MajorStockRowsResult,
  PeriodHeader,
  PeriodRowsResult,
} from './rows';

const SMALLINT_MAX = 32767;
const INT_MAX = 2147483647;
const clampSmall = (n: number) => Math.max(0, Math.min(SMALLINT_MAX, Math.trunc(n)));
const clampInt = (n: number) => Math.max(0, Math.min(INT_MAX, Math.trunc(n)));

export interface OwnershipFailureInfo {
  errorClass: string;
  dartStatus: string | null;
}

/** 짧은 코드만 저장한다 (형식이 다르면 일반 분류로 바꾼다) */
function sanitizeFailure(info: OwnershipFailureInfo): OwnershipFailureInfo {
  return {
    errorClass: /^[a-z0-9_]{1,40}$/.test(info.errorClass) ? info.errorClass : 'unknown',
    dartStatus:
      info.dartStatus !== null && /^[0-9]{3}$/.test(info.dartStatus) ? info.dartStatus : null,
  };
}

/** 항목 참조: 회사 단위 또는 기간 단위 */
export type OwnershipItemRef =
  | { corpCode: string; source: OwnCorpSource; bsnsYear: null }
  | { corpCode: string; source: OwnPeriodSource; bsnsYear: number };

// ---------------------------------------------------------------------------
// 상태·트리거 읽기
// ---------------------------------------------------------------------------

/** 회사들의 항목 상태 (회사 단위 + 대상 연도의 기간 단위, 사업보고서만) */
export async function readOwnershipStates(
  db: DbOrTx,
  corpCodes: readonly string[],
  years: readonly number[],
): Promise<Array<OwnershipItemStateLike & { corpCode: string }>> {
  if (corpCodes.length === 0) return [];
  const corpRows = await db
    .select({
      corpCode: ownSourceState.corpCode,
      source: ownSourceState.source,
      fetchedAt: ownSourceState.fetchedAt,
      attemptedAt: ownSourceState.attemptedAt,
      consecutiveFailures: ownSourceState.consecutiveFailures,
      status: ownSourceState.status,
    })
    .from(ownSourceState)
    .where(inArray(ownSourceState.corpCode, [...corpCodes]));
  const periodRows =
    years.length === 0
      ? []
      : await db
          .select({
            corpCode: ownPeriodReport.corpCode,
            source: ownPeriodReport.source,
            bsnsYear: ownPeriodReport.bsnsYear,
            fetchedAt: ownPeriodReport.fetchedAt,
            attemptedAt: ownPeriodReport.attemptedAt,
            consecutiveFailures: ownPeriodReport.consecutiveFailures,
            status: ownPeriodReport.status,
          })
          .from(ownPeriodReport)
          .where(
            and(
              inArray(ownPeriodReport.corpCode, [...corpCodes]),
              eq(ownPeriodReport.reprtCode, OWNERSHIP_REPRT_CODE),
              inArray(ownPeriodReport.bsnsYear, [...years]),
            ),
          );
  return [...corpRows.map((r) => ({ ...r, bsnsYear: null })), ...periodRows.map((r) => ({ ...r }))];
}

/** 회사 1곳의 이벤트 트리거 최대 건수 */
export const OWNERSHIP_TRIGGER_LIMIT = 50;

/**
 * 회사 1곳의 이벤트 트리거 후보 공시: Phase 1 수집(origin='list')이 저장한 대량보유 공시와 사업보고서(정정 포함) 중
 * first_seen_at 이 since 보다 늦은 것 (최근 순 최대 OWNERSHIP_TRIGGER_LIMIT 건, filing_corp_* 인덱스).
 * since 는 그 회사 상태 중 가장 이른 fetched_at 이다 (호출자가 정한다)
 */
export async function readOwnershipTriggers(
  db: DbOrTx,
  corpCode: string,
  since: Date,
): Promise<OwnershipTrigger[]> {
  const res = await db.execute(sql`
    SELECT f.category, f.rcept_dt::text AS rcept_dt, f.first_seen_at
    FROM filing f
    WHERE f.corp_code = ${corpCode}
      AND f.origin = 'list'
      AND (
        f.category = 'large_holding'
        OR (f.category = 'periodic_report' AND f.base_report_nm LIKE '사업보고서%')
      )
      AND f.first_seen_at > ${since}
    ORDER BY f.first_seen_at DESC
    LIMIT ${OWNERSHIP_TRIGGER_LIMIT}
  `);
  const out: OwnershipTrigger[] = [];
  for (const r of res.rows as Array<{
    category: string;
    rcept_dt: string;
    first_seen_at: string | Date;
  }>) {
    if (r.category !== 'large_holding' && r.category !== 'periodic_report') continue;
    // date 는 ::text 로 읽어 드라이버의 로컬 시간대 변환을 피한다 ('YYYY-MM-DD')
    const rceptDt = String(r.rcept_dt);
    out.push({
      category: r.category,
      rceptDt,
      firstSeenAt: r.first_seen_at instanceof Date ? r.first_seen_at : new Date(r.first_seen_at),
    });
  }
  return out;
}

/** 상태 목록에서 트리거 조회 기준 시각 (가장 이른 fetched_at). 성공한 항목이 없으면 null (트리거가 필요 없다) */
export function triggerSince(states: readonly OwnershipItemStateLike[]): Date | null {
  let min: Date | null = null;
  for (const s of states) {
    if (s.fetchedAt !== null && (min === null || s.fetchedAt < min)) min = s.fetchedAt;
  }
  return min;
}

/** 활성 관심 회사인지 (관심 회사에서 뺀 회사는 조회하지 않는다, P4-25) */
export async function isActiveOwnershipCorp(db: DbOrTx, corpCode: string): Promise<boolean> {
  const res = await db.execute(sql`
    SELECT EXISTS (
      SELECT 1 FROM workspace_member WHERE corp_code = ${corpCode} AND effective_to IS NULL
    ) AS present
  `);
  return (res.rows[0] as { present?: unknown } | undefined)?.present === true;
}

/** 작업이 실패(failed/dead)로 끝난 뒤 같은 회사를 다시 등록하기 전 최소 간격 */
export const OWNERSHIP_JOB_FAILURE_COOLDOWN_MS = 15 * 60 * 1000;

/**
 * 스윕 후보: 활성 관심 회사(상장 여부와 무관, D1) 중 활성 ownership.refresh 작업이 없고
 * 최근 OWNERSHIP_JOB_FAILURE_COOLDOWN_MS 안에 실패로 끝난 작업이 없는 회사 (corp_code 순)
 */
export async function listOwnershipSweepCorps(db: DbOrTx, now: Date): Promise<string[]> {
  const since = new Date(now.getTime() - OWNERSHIP_JOB_FAILURE_COOLDOWN_MS);
  const res = await db.execute(sql`
    SELECT DISTINCT m.corp_code
    FROM workspace_member m
    WHERE m.effective_to IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM jobs j
        WHERE j.dedupe_key = ${OWNERSHIP_REFRESH_DEDUPE_PREFIX} || m.corp_code::text
          AND j.status IN ('queued', 'running')
      )
      AND NOT EXISTS (
        SELECT 1 FROM jobs j
        WHERE j.dedupe_key = ${OWNERSHIP_REFRESH_DEDUPE_PREFIX} || m.corp_code::text
          AND j.status IN ('failed', 'dead')
          AND j.finished_at > ${since}
      )
    ORDER BY m.corp_code
  `);
  return (res.rows as Array<{ corp_code: string }>).map((r) => String(r.corp_code).trim());
}

// ---------------------------------------------------------------------------
// 회사 단위 상태
// ---------------------------------------------------------------------------

const corpStateWhere = (corpCode: string, source: OwnCorpSource) =>
  and(eq(ownSourceState.corpCode, corpCode), eq(ownSourceState.source, source));

/** 회사 단위 상태 내용 upsert + 시도 기록 */
async function upsertCorpState(
  tx: DbOrTx,
  corpCode: string,
  source: OwnCorpSource,
  content: { status: 'ok' | 'no_data'; rowCount: number; rejectedCount: number },
  now: Date,
): Promise<void> {
  await tx
    .insert(ownSourceState)
    .values({
      corpCode,
      source,
      status: content.status,
      rowCount: clampInt(content.rowCount),
      rejectedCount: clampInt(content.rejectedCount),
      fetchedAt: now,
      attemptedAt: now,
      consecutiveFailures: 0,
      lastErrorClass: null,
      lastDartStatus: null,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [ownSourceState.corpCode, ownSourceState.source],
      set: {
        status: sql`excluded.status`,
        rowCount: sql`excluded.row_count`,
        rejectedCount: sql`excluded.rejected_count`,
        updatedAt: sql`excluded.updated_at`,
      },
      setWhere: sql`(${ownSourceState.status}, ${ownSourceState.rowCount}, ${ownSourceState.rejectedCount})
        IS DISTINCT FROM (excluded.status, excluded.row_count, excluded.rejected_count)`,
    });
  await stampCorpState(tx, corpCode, source, now);
}

/** 성공 시도 기록 (내용·updated_at 은 건드리지 않는다) */
async function stampCorpState(
  tx: DbOrTx,
  corpCode: string,
  source: OwnCorpSource,
  now: Date,
): Promise<void> {
  await tx
    .update(ownSourceState)
    .set({
      fetchedAt: now,
      attemptedAt: now,
      consecutiveFailures: 0,
      lastErrorClass: null,
      lastDartStatus: null,
    })
    .where(corpStateWhere(corpCode, source));
}

// ---------------------------------------------------------------------------
// majorstock
// ---------------------------------------------------------------------------

export interface MajorStockSaveResult {
  /** 새로 넣거나 내용이 바뀐 행 수 */
  changed: number;
  /** 이번에 대체됨으로 표시한 행 수 */
  superseded: number;
  /** 대체됨 표시를 되돌린 행 수 */
  restored: number;
  /** 대체됨 표시를 건너뛰었는지 */
  markSkipped: boolean;
}

/** majorstock ok 응답 저장 (규칙은 파일 머리 주석). normalized.rows 는 1개 이상이어야 한다 */
export async function saveMajorStockOk(
  db: Db,
  corpCode: string,
  normalized: MajorStockRowsResult,
  now: Date,
): Promise<MajorStockSaveResult> {
  return db.transaction(async (tx) => {
    const upserted = await tx
      .insert(ownMajorHolding)
      .values(
        normalized.rows.map((r) => ({
          corpCode,
          rceptNo: r.rceptNo,
          rceptDt: r.rceptDt,
          reportTp: r.reportTp,
          repror: r.repror,
          reprorKey: r.reprorKey,
          stkqy: r.stkqy,
          stkqyIrds: r.stkqyIrds,
          stkrt: r.stkrt,
          stkrtIrds: r.stkrtIrds,
          ctrStkqy: r.ctrStkqy,
          ctrStkrt: r.ctrStkrt,
          reportResn: r.reportResn,
          rejectedFields: clampSmall(r.rejectedFields),
          raw: r.raw,
          firstSeenAt: now,
          updatedAt: now,
        })),
      )
      .onConflictDoUpdate({
        target: [ownMajorHolding.corpCode, ownMajorHolding.rceptNo],
        set: {
          rceptDt: sql`excluded.rcept_dt`,
          reportTp: sql`excluded.report_tp`,
          repror: sql`excluded.repror`,
          reprorKey: sql`excluded.repror_key`,
          stkqy: sql`excluded.stkqy`,
          stkqyIrds: sql`excluded.stkqy_irds`,
          stkrt: sql`excluded.stkrt`,
          stkrtIrds: sql`excluded.stkrt_irds`,
          ctrStkqy: sql`excluded.ctr_stkqy`,
          ctrStkrt: sql`excluded.ctr_stkrt`,
          reportResn: sql`excluded.report_resn`,
          rejectedFields: sql`excluded.rejected_fields`,
          raw: sql`excluded.raw`,
          updatedAt: sql`excluded.updated_at`,
        },
        // numeric 비교는 값 비교다 (12.34 와 12.340 은 같다 → 헛갱신 없음)
        setWhere: sql`(${ownMajorHolding.rceptDt}, ${ownMajorHolding.reportTp}, ${ownMajorHolding.repror},
            ${ownMajorHolding.reprorKey}, ${ownMajorHolding.stkqy}, ${ownMajorHolding.stkqyIrds},
            ${ownMajorHolding.stkrt}, ${ownMajorHolding.stkrtIrds}, ${ownMajorHolding.ctrStkqy},
            ${ownMajorHolding.ctrStkrt}, ${ownMajorHolding.reportResn}, ${ownMajorHolding.rejectedFields},
            ${ownMajorHolding.raw})
          IS DISTINCT FROM (excluded.rcept_dt, excluded.report_tp, excluded.repror, excluded.repror_key,
            excluded.stkqy, excluded.stkqy_irds, excluded.stkrt, excluded.stkrt_irds, excluded.ctr_stkqy,
            excluded.ctr_stkrt, excluded.report_resn, excluded.rejected_fields, excluded.raw)`,
      })
      .returning({ rceptNo: ownMajorHolding.rceptNo });

    const present = normalized.rows.map((r) => r.rceptNo);
    const markSkipped =
      present.length === 0 || normalized.hadUnreadableOwnRow || normalized.minRceptDt === null;
    let superseded = 0;
    let restored = 0;
    if (!markSkipped) {
      const marked = await tx
        .update(ownMajorHolding)
        .set({ supersededAt: now, updatedAt: now })
        .where(
          and(
            eq(ownMajorHolding.corpCode, corpCode),
            isNull(ownMajorHolding.supersededAt),
            gte(ownMajorHolding.rceptDt, normalized.minRceptDt!),
            notInArray(ownMajorHolding.rceptNo, present),
          ),
        )
        .returning({ rceptNo: ownMajorHolding.rceptNo });
      superseded = marked.length;
    }
    if (present.length > 0) {
      const healed = await tx
        .update(ownMajorHolding)
        .set({ supersededAt: null, updatedAt: now })
        .where(
          and(
            eq(ownMajorHolding.corpCode, corpCode),
            isNotNull(ownMajorHolding.supersededAt),
            inArray(ownMajorHolding.rceptNo, present),
          ),
        )
        .returning({ rceptNo: ownMajorHolding.rceptNo });
      restored = healed.length;
    }
    await upsertCorpState(
      tx,
      corpCode,
      'majorstock',
      { status: 'ok', rowCount: normalized.rows.length, rejectedCount: normalized.rejectedCount },
      now,
    );
    return { changed: upserted.length, superseded, restored, markSkipped };
  });
}

// ---------------------------------------------------------------------------
// list.json D001 메타데이터
// ---------------------------------------------------------------------------

export interface FilingMetaSaveResult {
  changed: number;
  superseded: number;
  restored: number;
}

/**
 * 이전 5% 보고 메타데이터 저장 (한 트랜잭션).
 * - complete: 전체 페이지를 받았고(마지막 응답 000) 재읽기·잘림이 없으며 같은 회사의 항목을 읽지 못해 버린 것도 없음 → 대체됨 표시를 한다
 * - state: 상태 기록 (null 이면 행만 저장한다 — 페이징 도중 실패한 부분 결과)
 */
export async function saveFilingMeta(
  db: Db,
  corpCode: string,
  input: {
    rows: readonly FilingMetaRowInput[];
    complete: boolean;
    state: { rowCount: number; rejectedCount: number } | null;
  },
  now: Date,
): Promise<FilingMetaSaveResult> {
  return db.transaction(async (tx) => {
    let changed = 0;
    if (input.rows.length > 0) {
      const upserted = await tx
        .insert(ownFilingMeta)
        .values(
          input.rows.map((r) => ({
            corpCode,
            rceptNo: r.rceptNo,
            rceptDt: r.rceptDt,
            reportNm: r.reportNm,
            baseReportNm: r.baseReportNm,
            isAmendment: r.isAmendment,
            flrNm: r.flrNm,
            firstSeenAt: now,
            updatedAt: now,
          })),
        )
        .onConflictDoUpdate({
          target: [ownFilingMeta.corpCode, ownFilingMeta.rceptNo],
          set: {
            rceptDt: sql`excluded.rcept_dt`,
            reportNm: sql`excluded.report_nm`,
            baseReportNm: sql`excluded.base_report_nm`,
            isAmendment: sql`excluded.is_amendment`,
            flrNm: sql`excluded.flr_nm`,
            updatedAt: sql`excluded.updated_at`,
          },
          setWhere: sql`(${ownFilingMeta.rceptDt}, ${ownFilingMeta.reportNm}, ${ownFilingMeta.baseReportNm},
              ${ownFilingMeta.isAmendment}, ${ownFilingMeta.flrNm})
            IS DISTINCT FROM (excluded.rcept_dt, excluded.report_nm, excluded.base_report_nm,
              excluded.is_amendment, excluded.flr_nm)`,
        })
        .returning({ rceptNo: ownFilingMeta.rceptNo });
      changed = upserted.length;
    }
    let superseded = 0;
    let restored = 0;
    const present = input.rows.map((r) => r.rceptNo);
    if (input.complete && present.length > 0) {
      const marked = await tx
        .update(ownFilingMeta)
        .set({ supersededAt: now, updatedAt: now })
        .where(
          and(
            eq(ownFilingMeta.corpCode, corpCode),
            isNull(ownFilingMeta.supersededAt),
            gte(ownFilingMeta.rceptDt, fromCompactDate(OWNERSHIP_LIST_BGN_DE)),
            notInArray(ownFilingMeta.rceptNo, present),
          ),
        )
        .returning({ rceptNo: ownFilingMeta.rceptNo });
      superseded = marked.length;
    }
    if (present.length > 0) {
      const healed = await tx
        .update(ownFilingMeta)
        .set({ supersededAt: null, updatedAt: now })
        .where(
          and(
            eq(ownFilingMeta.corpCode, corpCode),
            isNotNull(ownFilingMeta.supersededAt),
            inArray(ownFilingMeta.rceptNo, present),
          ),
        )
        .returning({ rceptNo: ownFilingMeta.rceptNo });
      restored = healed.length;
    }
    if (input.state) {
      await upsertCorpState(tx, corpCode, 'd001_list', { status: 'ok', ...input.state }, now);
    }
    return { changed, superseded, restored };
  });
}

// ---------------------------------------------------------------------------
// 기간 단위 출처
// ---------------------------------------------------------------------------

const periodWhere = (corpCode: string, source: OwnPeriodSource, bsnsYear: number) =>
  and(
    eq(ownPeriodReport.corpCode, corpCode),
    eq(ownPeriodReport.source, source),
    eq(ownPeriodReport.bsnsYear, bsnsYear),
    eq(ownPeriodReport.reprtCode, OWNERSHIP_REPRT_CODE),
  );

/** 기간 단위 성공 시도 기록 */
async function stampPeriod(
  tx: DbOrTx,
  corpCode: string,
  source: OwnPeriodSource,
  bsnsYear: number,
  now: Date,
): Promise<void> {
  await tx
    .update(ownPeriodReport)
    .set({
      fetchedAt: now,
      attemptedAt: now,
      consecutiveFailures: 0,
      lastErrorClass: null,
      lastDartStatus: null,
    })
    .where(periodWhere(corpCode, source, bsnsYear));
}

/** 머리 내용 upsert. 반환: 내용이 새로 쓰였는지 (같으면 false) */
async function upsertPeriodHeader(
  tx: DbOrTx,
  corpCode: string,
  source: OwnPeriodSource,
  bsnsYear: number,
  content: {
    status: 'ok' | 'no_data';
    rceptNo: string | null;
    stlmDt: string | null;
    rowCount: number;
    rejectedCount: number;
    contentSha256: string | null;
  },
  now: Date,
): Promise<boolean> {
  const res = await tx
    .insert(ownPeriodReport)
    .values({
      corpCode,
      source,
      bsnsYear,
      reprtCode: OWNERSHIP_REPRT_CODE,
      status: content.status,
      rceptNo: content.rceptNo,
      stlmDt: content.stlmDt,
      rowCount: clampSmall(content.rowCount),
      rejectedCount: clampSmall(content.rejectedCount),
      contentSha256: content.contentSha256,
      fetchedAt: now,
      attemptedAt: now,
      consecutiveFailures: 0,
      lastErrorClass: null,
      lastDartStatus: null,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [
        ownPeriodReport.corpCode,
        ownPeriodReport.source,
        ownPeriodReport.bsnsYear,
        ownPeriodReport.reprtCode,
      ],
      set: {
        status: sql`excluded.status`,
        rceptNo: sql`excluded.rcept_no`,
        stlmDt: sql`excluded.stlm_dt`,
        rowCount: sql`excluded.row_count`,
        rejectedCount: sql`excluded.rejected_count`,
        contentSha256: sql`excluded.content_sha256`,
        updatedAt: sql`excluded.updated_at`,
      },
      setWhere: sql`(${ownPeriodReport.status}, ${ownPeriodReport.rceptNo}, ${ownPeriodReport.stlmDt},
          ${ownPeriodReport.rowCount}, ${ownPeriodReport.rejectedCount}, ${ownPeriodReport.contentSha256})
        IS DISTINCT FROM (excluded.status, excluded.rcept_no, excluded.stlm_dt, excluded.row_count,
          excluded.rejected_count, excluded.content_sha256)`,
    })
    .returning({ corpCode: ownPeriodReport.corpCode });
  return res.length > 0;
}

/** 기간 단위 행 테이블 키 조건 */
function rowKeyWhere(
  table: typeof ownHolder | typeof ownHolderChange | typeof ownShareTotal,
  corpCode: string,
  bsnsYear: number,
): SQL | undefined {
  return and(
    eq(table.corpCode, corpCode),
    eq(table.bsnsYear, bsnsYear),
    eq(table.reprtCode, OWNERSHIP_REPRT_CODE),
  );
}

/** 그 키의 행을 새 행으로 바꾼다 (같은 트랜잭션) */
async function replacePeriodRows(
  tx: DbOrTx,
  corpCode: string,
  bsnsYear: number,
  normalized: PeriodRowsResult,
): Promise<void> {
  const key = { corpCode, bsnsYear, reprtCode: OWNERSHIP_REPRT_CODE };
  switch (normalized.source) {
    case 'hyslr':
      await tx.delete(ownHolder).where(rowKeyWhere(ownHolder, corpCode, bsnsYear));
      if (normalized.rows.length > 0) {
        await tx.insert(ownHolder).values(normalized.rows.map((r) => ({ ...key, ...r })));
      }
      return;
    case 'hyslr_chg':
      await tx.delete(ownHolderChange).where(rowKeyWhere(ownHolderChange, corpCode, bsnsYear));
      if (normalized.rows.length > 0) {
        await tx.insert(ownHolderChange).values(normalized.rows.map((r) => ({ ...key, ...r })));
      }
      return;
    case 'stock_tot':
      await tx.delete(ownShareTotal).where(rowKeyWhere(ownShareTotal, corpCode, bsnsYear));
      if (normalized.rows.length > 0) {
        await tx.insert(ownShareTotal).values(normalized.rows.map((r) => ({ ...key, ...r })));
      }
      return;
  }
}

/**
 * 기간 단위 ok 응답 저장 (규칙은 파일 머리 주석). header.rceptNo·contentSha256 은 null 이 아니어야 한다 (행 1개 이상).
 * 반환: 머리·행이 새로 쓰였는지
 */
export async function savePeriodOk(
  db: Db,
  corpCode: string,
  bsnsYear: number,
  normalized: PeriodRowsResult,
  now: Date,
): Promise<'written' | 'unchanged'> {
  const header: PeriodHeader = normalized.header;
  return db.transaction(async (tx) => {
    const changed = await upsertPeriodHeader(
      tx,
      corpCode,
      normalized.source,
      bsnsYear,
      {
        status: 'ok',
        rceptNo: header.rceptNo,
        stlmDt: header.stlmDt,
        rowCount: header.rowCount,
        rejectedCount: header.rejectedCount,
        contentSha256: header.contentSha256,
      },
      now,
    );
    if (changed) await replacePeriodRows(tx, corpCode, bsnsYear, normalized);
    await stampPeriod(tx, corpCode, normalized.source, bsnsYear, now);
    return changed ? 'written' : 'unchanged';
  });
}

// ---------------------------------------------------------------------------
// no_data·실패 (회사 단위·기간 단위 공통)
// ---------------------------------------------------------------------------

/**
 * no_data 저장 (규칙은 파일 머리 주석). 반환: 'kept_ok' 면 기존 ok 상태를 그대로 두고 시각만 찍었다
 */
export async function saveOwnershipNoData(
  db: Db,
  ref: OwnershipItemRef,
  now: Date,
): Promise<'kept_ok' | 'saved'> {
  return db.transaction(async (tx) => {
    if (ref.bsnsYear === null) {
      const kept = await tx
        .update(ownSourceState)
        .set({
          fetchedAt: now,
          attemptedAt: now,
          consecutiveFailures: 0,
          lastErrorClass: null,
          lastDartStatus: null,
        })
        .where(and(corpStateWhere(ref.corpCode, ref.source), eq(ownSourceState.status, 'ok')))
        .returning({ corpCode: ownSourceState.corpCode });
      if (kept.length > 0) return 'kept_ok';
      await upsertCorpState(
        tx,
        ref.corpCode,
        ref.source,
        { status: 'no_data', rowCount: 0, rejectedCount: 0 },
        now,
      );
      return 'saved';
    }
    const kept = await tx
      .update(ownPeriodReport)
      .set({
        fetchedAt: now,
        attemptedAt: now,
        consecutiveFailures: 0,
        lastErrorClass: null,
        lastDartStatus: null,
      })
      .where(
        and(periodWhere(ref.corpCode, ref.source, ref.bsnsYear), eq(ownPeriodReport.status, 'ok')),
      )
      .returning({ corpCode: ownPeriodReport.corpCode });
    if (kept.length > 0) return 'kept_ok';
    await upsertPeriodHeader(
      tx,
      ref.corpCode,
      ref.source,
      ref.bsnsYear,
      {
        status: 'no_data',
        rceptNo: null,
        stlmDt: null,
        rowCount: 0,
        rejectedCount: 0,
        contentSha256: null,
      },
      now,
    );
    await stampPeriod(tx, ref.corpCode, ref.source, ref.bsnsYear, now);
    return 'saved';
  });
}

/** 항목 실패 기록 (규칙은 파일 머리 주석) */
export async function recordOwnershipFailure(
  db: DbOrTx,
  ref: OwnershipItemRef,
  info: OwnershipFailureInfo,
  now: Date,
): Promise<void> {
  const { errorClass, dartStatus } = sanitizeFailure(info);
  if (ref.bsnsYear === null) {
    await db
      .insert(ownSourceState)
      .values({
        corpCode: ref.corpCode,
        source: ref.source,
        status: 'failed',
        attemptedAt: now,
        consecutiveFailures: 1,
        lastErrorClass: errorClass,
        lastDartStatus: dartStatus,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [ownSourceState.corpCode, ownSourceState.source],
        set: {
          consecutiveFailures: sql`LEAST(${ownSourceState.consecutiveFailures} + 1, ${SMALLINT_MAX})`,
          lastErrorClass: sql`excluded.last_error_class`,
          lastDartStatus: sql`excluded.last_dart_status`,
          attemptedAt: sql`excluded.attempted_at`,
        },
      });
    return;
  }
  await db
    .insert(ownPeriodReport)
    .values({
      corpCode: ref.corpCode,
      source: ref.source,
      bsnsYear: ref.bsnsYear,
      reprtCode: OWNERSHIP_REPRT_CODE,
      status: 'failed',
      attemptedAt: now,
      consecutiveFailures: 1,
      lastErrorClass: errorClass,
      lastDartStatus: dartStatus,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [
        ownPeriodReport.corpCode,
        ownPeriodReport.source,
        ownPeriodReport.bsnsYear,
        ownPeriodReport.reprtCode,
      ],
      set: {
        consecutiveFailures: sql`LEAST(${ownPeriodReport.consecutiveFailures} + 1, ${SMALLINT_MAX})`,
        lastErrorClass: sql`excluded.last_error_class`,
        lastDartStatus: sql`excluded.last_dart_status`,
        attemptedAt: sql`excluded.attempted_at`,
      },
    });
}

// 공시 저장 (항목 1건 = 트랜잭션 1개, AC7).
//   1) 분류 (report_nm 정규화 → 카테고리, 정정 여부, 추정 원본 연결)
//   2) INSERT filing ... ON CONFLICT (rcept_no) DO NOTHING RETURNING
//      → 이미 있던 공시는 아무것도 바꾸지 않는다 (재추가된 관심 회사도 재알림 없음, AC5)
//   3) 새 공시이고 백필이 아니며 알림 대상이면(카테고리·대량보유 알림 설정·활성 구성원) INSERT alert ... ON CONFLICT DO NOTHING
//   4) 새 알림이면 onAlertCreated 훅을 같은 트랜잭션에서 호출한다 (아웃박스 연결 지점).
//      M4: poll.run 이 Slack 아웃박스 훅(src/core/notifications/outbox.ts)을 연결한다
//      (notification_delivery 행 + notify.slack 작업). 백필은 알림을 만들지 않으므로 훅도 호출되지 않는다.
//      M5 에서 요약(summary.generate/document.fetch) 등록 훅이 덧붙는다.
// P2-M1 출처(origin):
//   - 폴링·백필은 origin='list'(기본), 사업보고서 탐색은 origin='report_discovery'(피드에 숨김)로 저장한다.
//   - 승격: origin='list' 저장이 origin='report_discovery' 행과 충돌하면 같은 트랜잭션에서 origin='list' 로 바꾼다
//     (is_backfill 은 이번 수집 값, first_seen_poll_run_id 는 비어 있을 때만 채움, first_seen_at 은 유지).
//     inserted:false 로 돌려주고 알림을 만들지 않는다. 탐색은 사업보고서(periodic_report, 알림 비대상)만 넣으므로
//     원래 경로였어도 알림이 생기지 않는다 (src/core/reports/select.ts 가 이 불변식을 지킨다).
//     폴링 이력의 items_new 는 승격된 행만큼 적게 센다.
// - rcept_dt 는 API 값 그대로 사용하고 rcept_no 에서 유도하지 않는다 (ADR-016)
// - 빈 stock_code 는 NULL 로 정규화한다 (ADR-019)

import { and, eq, isNull, lte, or, gt, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { alert } from '../../db/schema/alerts';
import { filing, type FilingOrigin } from '../../db/schema/filings';
import type { CorpCls } from '../../db/schema/master';
import { workspaceMember } from '../../db/schema/workspace';
import { findOriginalRceptNo } from '../classify/amendments';
import { classifyReportName, isAlertEligible } from '../classify/classify';
import { normalizeCorpCls } from '../master/corp-cls';
import type { DartListItem } from '../opendart/types';
import { fromCompactDate } from '../shared/kst';

/** 검증·정규화된 list.json 항목 */
export interface FilingRecord {
  rceptNo: string;
  corpCode: string;
  corpName: string;
  stockCode: string | null;
  corpCls: CorpCls | null;
  /** 원문 report_nm */
  reportNm: string;
  flrNm: string | null;
  /** KST 'YYYY-MM-DD' */
  rceptDt: string;
  rm: string | null;
  raw: Record<string, unknown>;
}

const RCEPT_NO_RE = /^[0-9]{14}$/;
const CORP_CODE_RE = /^[0-9]{8}$/;
const STOCK_CODE_RE = /^[0-9A-Z]{6}$/;

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const nullIfBlank = (v: unknown) => {
  const s = str(v).trim();
  return s === '' ? null : s;
};

/** 종목코드 정규화: 공백 제거·대문자, 영숫자 6자가 아니면 null */
export function normalizeStockCode(value: unknown): string | null {
  const v = str(value).trim().toUpperCase();
  return STOCK_CODE_RE.test(v) ? v : null;
}

/** list.json 항목 → 저장용 레코드. 필수 값(rcept_no, corp_code, rcept_dt, report_nm)이 틀리면 null */
export function toFilingRecord(item: DartListItem): FilingRecord | null {
  const rceptNo = str(item.rcept_no).trim();
  const corpCode = str(item.corp_code).trim();
  if (!RCEPT_NO_RE.test(rceptNo) || !CORP_CODE_RE.test(corpCode)) return null;
  let rceptDt: string;
  try {
    rceptDt = fromCompactDate(str(item.rcept_dt).trim());
  } catch {
    return null;
  }
  const reportNm = str(item.report_nm);
  if (reportNm.trim() === '') return null;
  return {
    rceptNo,
    corpCode,
    corpName: str(item.corp_name).trim() || corpCode,
    stockCode: normalizeStockCode(item.stock_code),
    corpCls: normalizeCorpCls(item.corp_cls),
    reportNm,
    flrNm: nullIfBlank(item.flr_nm),
    rceptDt,
    rm: nullIfBlank(item.rm),
    raw: { ...item },
  };
}

/**
 * 저장 순서: (rcept_dt, rcept_no) 오름차순.
 * 원본이 정정보다 먼저 저장되어 같은 배치 안에서도 "추정 원본"을 찾을 수 있다.
 */
export function sortForPersist(records: FilingRecord[]): FilingRecord[] {
  return [...records].sort((a, b) =>
    a.rceptDt === b.rceptDt ? a.rceptNo.localeCompare(b.rceptNo) : a.rceptDt < b.rceptDt ? -1 : 1,
  );
}

/** 새 알림 정보 (훅 전달용) */
export interface CreatedAlert {
  alertId: number;
  rceptNo: string;
  corpCode: string;
  category: string;
  /** 알림 생성 시각 (= alert.created_at, 주입 시계의 ctx.now) */
  createdAt: Date;
}

/**
 * 새 알림이 생긴 직후 같은 트랜잭션에서 호출되는 훅 (트랜잭셔널 아웃박스 연결 지점).
 * M4: notify.slack 작업과 notification_delivery 행을 등록한다. M5: filing_summary + document.fetch.
 */
export type AlertCreatedHook = (tx: Tx, created: CreatedAlert) => Promise<void>;

export interface PersistContext {
  now: Date;
  pollRunId: number | null;
  isBackfill: boolean;
  onAlertCreated?: AlertCreatedHook;
  /** 행의 출처 (기본 'list'). 'report_discovery' 는 피드에 숨는다 (P2-M1) */
  origin?: FilingOrigin;
}

export interface PersistResult {
  /** 새로 저장되었는지 (이미 있던 rcept_no 면 false) */
  inserted: boolean;
  /** 새로 생성된 알림 ID */
  alertId: number | null;
}

/** now 시점 활성 구성원 (반개구간: effective_from <= now < effective_to). 없으면 null */
export async function activeMemberAt(
  db: Db | Tx,
  corpCode: string,
  now: Date,
): Promise<{ memberId: number; largeHoldingAlert: boolean } | null> {
  const [row] = await db
    .select({
      memberId: workspaceMember.id,
      largeHoldingAlert: workspaceMember.largeHoldingAlert,
    })
    .from(workspaceMember)
    .where(
      and(
        eq(workspaceMember.corpCode, corpCode),
        lte(workspaceMember.effectiveFrom, now),
        or(isNull(workspaceMember.effectiveTo), gt(workspaceMember.effectiveTo, now)),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** 공시 1건 저장 (트랜잭션 1개) */
export async function persistFiling(
  db: Db,
  record: FilingRecord,
  ctx: PersistContext,
): Promise<PersistResult> {
  const c = classifyReportName(record.reportNm);
  const origin: FilingOrigin = ctx.origin ?? 'list';
  return db.transaction(async (tx) => {
    const originalRceptNo = c.isAmendment
      ? await findOriginalRceptNo(tx, {
          corpCode: record.corpCode,
          baseReportNm: c.base,
          rceptNo: record.rceptNo,
        })
      : null;

    const inserted = await tx
      .insert(filing)
      .values({
        rceptNo: record.rceptNo,
        corpCode: record.corpCode,
        corpName: record.corpName,
        stockCode: record.stockCode,
        corpCls: record.corpCls,
        reportNm: record.reportNm,
        reportNmDetail: c.detail,
        baseReportNm: c.base,
        prefixes: c.prefixes,
        isAmendment: c.isAmendment,
        originalRceptNo,
        category: c.category,
        classifierVersion: c.classifierVersion,
        flrNm: record.flrNm,
        rceptDt: record.rceptDt,
        rm: record.rm,
        isBackfill: ctx.isBackfill,
        firstSeenAt: ctx.now,
        firstSeenPollRunId: ctx.pollRunId,
        raw: record.raw,
        origin,
      })
      .onConflictDoNothing({ target: filing.rceptNo })
      .returning({ rceptNo: filing.rceptNo });
    if (inserted.length === 0) {
      if (origin === 'list') {
        // 탐색으로만 들어온 숨은 행을 Phase 1 수집이 다시 보면 피드에 보이도록 승격한다 (알림 없음, 헤더 주석 참고)
        await tx
          .update(filing)
          .set({
            origin: 'list',
            isBackfill: ctx.isBackfill,
            firstSeenPollRunId: sql`coalesce(${filing.firstSeenPollRunId}, ${ctx.pollRunId})`,
          })
          .where(and(eq(filing.rceptNo, record.rceptNo), eq(filing.origin, 'report_discovery')));
      }
      return { inserted: false, alertId: null };
    }
    if (ctx.isBackfill) return { inserted: true, alertId: null };

    // 처리 시점의 활성 구성원과 그 대량보유 알림 설정으로 판단한다
    // (폴링 도중 구성·설정 변경 반영, 이미 만든 알림은 바꾸지 않음 — AC32)
    const member = await activeMemberAt(tx, record.corpCode, ctx.now);
    if (!isAlertEligible({ category: c.category, member, isBackfill: false })) {
      return { inserted: true, alertId: null };
    }
    const [created] = await tx
      .insert(alert)
      .values({
        rceptNo: record.rceptNo,
        corpCode: record.corpCode,
        category: c.category,
        createdAt: ctx.now,
      })
      .onConflictDoNothing({ target: alert.rceptNo })
      .returning({ id: alert.id });
    if (!created) return { inserted: true, alertId: null };
    if (ctx.onAlertCreated) {
      await ctx.onAlertCreated(tx, {
        alertId: created.id,
        rceptNo: record.rceptNo,
        corpCode: record.corpCode,
        category: c.category,
        createdAt: ctx.now,
      });
    }
    return { inserted: true, alertId: created.id };
  });
}

export interface PersistManySummary {
  /** 유효한 항목 수 */
  seen: number;
  /** 새로 저장된 공시 수 */
  inserted: number;
  /** 새로 생성된 알림 수 */
  alerts: number;
  /** 형식 오류로 버린 항목 수 */
  invalid: number;
}

/** list.json 항목 목록을 정렬해 1건씩 저장한다 */
export async function persistListItems(
  db: Db,
  items: DartListItem[],
  ctx: PersistContext,
): Promise<PersistManySummary> {
  const records: FilingRecord[] = [];
  let invalid = 0;
  for (const item of items) {
    const r = toFilingRecord(item);
    if (r) records.push(r);
    else invalid++;
  }
  const summary: PersistManySummary = { seen: records.length, inserted: 0, alerts: 0, invalid };
  for (const record of sortForPersist(records)) {
    const res = await persistFiling(db, record, ctx);
    if (res.inserted) summary.inserted++;
    if (res.alertId !== null) summary.alerts++;
  }
  return summary;
}

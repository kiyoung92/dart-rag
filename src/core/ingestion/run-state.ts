// 폴링 실행 이력(poll_run, poll_company_run)과 회사별 최근 상태(company_poll_state) 기록.
// company_poll_state 는 상태 화면과 피드의 "최근 N일간 공시 없음 · 마지막 확인 시각" 안내(AC13)에 쓰인다.

import { and, count, eq, gte, sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client';
import {
  companyPollState,
  pollCompanyRun,
  pollRun,
  type PollRunKind,
  type PollRunStatus,
} from '../../db/schema/filings';
import { apiCallLedger, type DartCallPurpose } from '../../db/schema/ops';

export async function startPollRun(
  db: DbOrTx,
  input: { kind: PollRunKind; slotStart: Date | null; now: Date },
): Promise<number> {
  const [row] = await db
    .insert(pollRun)
    .values({
      kind: input.kind,
      slotStart: input.slotStart,
      startedAt: input.now,
      status: 'running',
    })
    .returning({ id: pollRun.id });
  return row!.id;
}

export async function finishPollRun(
  db: DbOrTx,
  id: number,
  status: Exclude<PollRunStatus, 'running'>,
  now: Date,
): Promise<void> {
  await db.update(pollRun).set({ status, finishedAt: now }).where(eq(pollRun.id, id));
}

export type CompanyRunStatus = 'success' | 'failed' | 'halted' | 'paused_cap';

export interface CompanyRunRecord {
  pollRunId: number;
  corpCode: string;
  status: CompanyRunStatus;
  pages: number;
  itemsSeen: number;
  itemsNew: number;
  attempts: number;
  errorClass: string | null;
  dartStatus: string | null;
  startedAt: Date;
  finishedAt: Date;
}

export async function recordCompanyRun(db: DbOrTx, r: CompanyRunRecord): Promise<void> {
  await db
    .insert(pollCompanyRun)
    .values(r)
    .onConflictDoUpdate({
      target: [pollCompanyRun.pollRunId, pollCompanyRun.corpCode],
      set: {
        status: r.status,
        pages: r.pages,
        itemsSeen: r.itemsSeen,
        itemsNew: r.itemsNew,
        attempts: r.attempts,
        errorClass: r.errorClass,
        dartStatus: r.dartStatus,
        startedAt: r.startedAt,
        finishedAt: r.finishedAt,
      },
    });
}

/** 회사 수집 성공 (013 = 데이터 없음도 성공, AC13) */
export async function markCompanySuccess(
  db: DbOrTx,
  corpCode: string,
  now: Date,
  dartStatus: string | null,
): Promise<void> {
  await db
    .insert(companyPollState)
    .values({
      corpCode,
      lastSuccessAt: now,
      lastAttemptAt: now,
      lastErrorClass: null,
      lastDartStatus: dartStatus,
      consecutiveFailures: 0,
    })
    .onConflictDoUpdate({
      target: companyPollState.corpCode,
      set: {
        lastSuccessAt: now,
        lastAttemptAt: now,
        lastErrorClass: null,
        lastDartStatus: dartStatus,
        consecutiveFailures: 0,
      },
    });
}

/** 회사 수집 실패 (연속 실패 수 증가, AC17) */
export async function markCompanyFailure(
  db: DbOrTx,
  corpCode: string,
  now: Date,
  errorClass: string,
  dartStatus: string | null,
): Promise<void> {
  await db
    .insert(companyPollState)
    .values({
      corpCode,
      lastAttemptAt: now,
      lastErrorClass: errorClass,
      lastDartStatus: dartStatus,
      consecutiveFailures: 1,
    })
    .onConflictDoUpdate({
      target: companyPollState.corpCode,
      set: {
        lastAttemptAt: now,
        lastErrorClass: errorClass,
        lastDartStatus: dartStatus,
        consecutiveFailures: sql`${companyPollState.consecutiveFailures} + 1`,
      },
    });
}

/** since 이후 해당 회사·용도의 HTTP 시도 수 (원장 기준, 재시도 포함) */
export async function countCompanyAttempts(
  db: DbOrTx,
  corpCode: string,
  purpose: DartCallPurpose,
  since: Date,
): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(apiCallLedger)
    .where(
      and(
        eq(apiCallLedger.corpCode, corpCode),
        eq(apiCallLedger.purpose, purpose),
        gte(apiCallLedger.calledAt, since),
      ),
    );
  return Number(row?.n ?? 0);
}

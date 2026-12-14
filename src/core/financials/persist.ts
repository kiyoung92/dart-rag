// 재무 주요계정 저장과 기간별 적재 상태 읽기·쓰기 (P3-M1).
// persistFinRows (배치 응답 1건 = 한 트랜잭션):
//   1. 요청한 회사·기간의 형식이 맞는 행만 남긴다 (CHECK 위반으로 배치 전체가 실패하지 않도록 미리 거른다).
//   2. 회사별로 가장 큰 rcept_no 행만 쓴다 (정정 반영, ADR-089).
//   3. (sj_div, account_nm) → 계정 키 (accounts.ts). 같은 키는 ord 가 가장 작은 행 하나로 줄인다
//      (한 INSERT 가 같은 PK 를 두 번 쓰면 ON CONFLICT 가 실패하므로 필수).
//   4. 1,000행 단위 INSERT … ON CONFLICT DO UPDATE … WHERE (원문 열) IS DISTINCT FROM excluded
//      → 같은 응답으로 다시 실행하면 0행이 바뀐다 (updated_at 포함, P3-2). 새 rcept_no 는 값·출처를 덮어쓴다 (P3-6).
//   5. 이번 응답에서 매핑된 행이 1개 이상 나온 (corp_code, fs_div) 조합에 한해 응답에 없는 account_key 행을 지운다.
//      - 응답에 없는 회사(013·실패), 행이 모두 모르는 계정명인 회사·기준(계정명 변경 등)은 지우지 않는다.
//      - 형식 오류로 버린 행이라도 아는 계정명이면 그 키는 지우지 않는다 (마지막으로 받은 정상 값을 유지).

import { sql } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client';
import {
  FIN_FS_DIVS,
  finKeyAccount,
  finLoadPeriod,
  type FinBatchFailure,
  type FinLoadPeriodRow,
} from '../../db/schema/financials';
import type { FinLoadStatus, FinStopReason } from '../../lib/fin-bulk';
import type { DartMultiAcntRow } from '../opendart/types';
import { assignAccountKeys, baseAccountKeyOf, type FinAccountKey } from './accounts';
import { parseDartAmount, parseDartPeriod } from './parse';
import { FIN_FAILURES_KEEP, type FinPeriodKey } from './plan';

/** INSERT 한 문장의 최대 행 수 (15열 × 1,000 = 15,000 매개변수 < 65,535) */
export const FIN_UPSERT_CHUNK = 1000;

const SJ_DIVS: readonly string[] = ['BS', 'IS', 'CIS', 'CF', 'SCE'];
const CORP_CODE_RE = /^[0-9]{8}$/;
const RCEPT_NO_RE = /^[0-9]{14}$/;
const CURRENCY_RE = /^[A-Z]{3}$/;
const ORD_RE = /^[0-9]{1,5}$/;
/** smallint 상한 */
const ORD_MAX = 32767;

export interface FinPersistResult {
  inserted: number;
  updated: number;
  deleted: number;
  /** 값이 같아 건너뛴 행 */
  unchanged: number;
  /** 데이터가 있는 회사 수 (응답에 형식이 맞는 행이 있는 회사) */
  presentCorps: number;
  /** 모르는 계정명이라 버린 행 */
  unknownAccounts: number;
  /** 형식 오류·int64 범위 밖이라 null 로 저장한 금액 */
  amountRejected: number;
  /** 형식이 맞지 않거나 요청하지 않은 회사·기간이라 버린 행 */
  invalidRows: number;
  /** 같은 키가 겹쳐 버린 행, 최신이 아닌 rcept_no 행 */
  droppedRows: number;
}

interface ValidRow {
  corp_code: string;
  fs_div: string;
  sj_div: string;
  account_nm: string;
  ord: number;
  currency: string;
  rcept_no: string;
  thstrm_dt: string;
  thstrm_amount: string;
}

/** 배치 응답 행을 저장한다 (규칙은 파일 머리 주석) */
export async function persistFinRows(
  db: Db,
  input: {
    period: FinPeriodKey;
    codes: readonly string[];
    rows: readonly DartMultiAcntRow[];
    now: Date;
  },
): Promise<FinPersistResult> {
  const { period, now } = input;
  const requested = new Set(input.codes);
  const year = String(period.bsnsYear);
  let invalidRows = 0;
  let droppedRows = 0;

  // 1. 형식 검증과 요청 범위 필터
  const valid: ValidRow[] = [];
  // 형식 오류로 버렸지만 아는 계정명인 행의 키 (정리 삭제에서 제외한다)
  const keepOnInvalid: { corpCode: string; fsDiv: string; accountKey: FinAccountKey }[] = [];
  for (const r of input.rows) {
    const corpCode = r.corp_code.trim();
    const fsDiv = r.fs_div.trim();
    const sjDiv = r.sj_div.trim();
    const ordText = r.ord.trim();
    const currency = r.currency.trim();
    const rceptNo = r.rcept_no.trim();
    const ok =
      CORP_CODE_RE.test(corpCode) &&
      requested.has(corpCode) &&
      r.bsns_year.trim() === year &&
      r.reprt_code.trim() === period.reprtCode &&
      (FIN_FS_DIVS as readonly string[]).includes(fsDiv) &&
      SJ_DIVS.includes(sjDiv) &&
      ORD_RE.test(ordText) &&
      Number(ordText) <= ORD_MAX &&
      CURRENCY_RE.test(currency) &&
      RCEPT_NO_RE.test(rceptNo) &&
      r.account_nm.trim() !== '';
    if (!ok) {
      invalidRows++;
      const base = baseAccountKeyOf(sjDiv, r.account_nm);
      if (base !== undefined) {
        // 당기순이익(손실)은 ord 순위를 알 수 없으므로 두 키를 모두 남긴다
        const keys: FinAccountKey[] =
          base === 'net_income' ? ['net_income', 'net_income_secondary'] : [base];
        for (const accountKey of keys) keepOnInvalid.push({ corpCode, fsDiv, accountKey });
      }
      continue;
    }
    valid.push({
      corp_code: corpCode,
      fs_div: fsDiv,
      sj_div: sjDiv,
      account_nm: r.account_nm.trim(),
      ord: Number(ordText),
      currency,
      rcept_no: rceptNo,
      thstrm_dt: r.thstrm_dt.trim(),
      thstrm_amount: r.thstrm_amount,
    });
  }

  // 2. 회사별 최신 rcept_no 만
  const latest = new Map<string, string>();
  for (const r of valid) {
    const prev = latest.get(r.corp_code);
    if (prev === undefined || r.rcept_no > prev) latest.set(r.corp_code, r.rcept_no);
  }
  const current = valid.filter((r) => latest.get(r.corp_code) === r.rcept_no);
  droppedRows += valid.length - current.length;

  // 3. 계정 키
  const { assigned, unknown, duplicates } = assignAccountKeys(current);
  droppedRows += duplicates;

  // 4. 값 변환
  let amountRejected = 0;
  const values = assigned.map(({ row, key }) => {
    const amount = parseDartAmount(row.thstrm_amount);
    if (amount.rejected) amountRejected++;
    const periodDates = parseDartPeriod(row.thstrm_dt);
    return {
      corpCode: row.corp_code,
      bsnsYear: period.bsnsYear,
      reprtCode: period.reprtCode,
      fsDiv: row.fs_div as (typeof FIN_FS_DIVS)[number],
      accountKey: key,
      sjDiv: row.sj_div,
      accountNm: row.account_nm,
      ord: row.ord,
      currency: row.currency,
      rceptNo: row.rcept_no,
      thstrmDt: row.thstrm_dt,
      periodStart: periodDates.start,
      periodEnd: periodDates.end,
      thstrmAmount: amount.value,
      updatedAt: now,
    };
  });
  const presentCorps = [...latest.keys()];
  // 정리 삭제 범위: 매핑된 행이 있는 (corp_code, fs_div) 조합
  const scope = new Map<string, { corpCode: string; fsDiv: string }>();
  for (const v of values)
    scope.set(`${v.corpCode}|${v.fsDiv}`, { corpCode: v.corpCode, fsDiv: v.fsDiv });
  const scopePairs = [...scope.values()];
  const scopeCorps = [...new Set(scopePairs.map((s) => s.corpCode))];
  // 남길 키: 이번에 쓴 행 + 형식 오류로 버린 아는 계정 행
  const keep = [
    ...values.map((v) => ({ corpCode: v.corpCode, fsDiv: v.fsDiv, accountKey: v.accountKey })),
    ...keepOnInvalid,
  ];

  const counts = await db.transaction(async (tx) => {
    let inserted = 0;
    let changed = 0;
    for (let i = 0; i < values.length; i += FIN_UPSERT_CHUNK) {
      const chunk = values.slice(i, i + FIN_UPSERT_CHUNK);
      const res = await tx
        .insert(finKeyAccount)
        .values(chunk)
        .onConflictDoUpdate({
          target: [
            finKeyAccount.corpCode,
            finKeyAccount.bsnsYear,
            finKeyAccount.reprtCode,
            finKeyAccount.fsDiv,
            finKeyAccount.accountKey,
          ],
          set: {
            sjDiv: sql`excluded.sj_div`,
            accountNm: sql`excluded.account_nm`,
            ord: sql`excluded.ord`,
            currency: sql`excluded.currency`,
            rceptNo: sql`excluded.rcept_no`,
            thstrmDt: sql`excluded.thstrm_dt`,
            periodStart: sql`excluded.period_start`,
            periodEnd: sql`excluded.period_end`,
            thstrmAmount: sql`excluded.thstrm_amount`,
            updatedAt: sql`excluded.updated_at`,
          },
          setWhere: sql`(${finKeyAccount.sjDiv}, ${finKeyAccount.accountNm}, ${finKeyAccount.ord},
              ${finKeyAccount.currency}, ${finKeyAccount.rceptNo}, ${finKeyAccount.thstrmDt},
              ${finKeyAccount.periodStart}, ${finKeyAccount.periodEnd}, ${finKeyAccount.thstrmAmount})
            IS DISTINCT FROM (excluded.sj_div, excluded.account_nm, excluded.ord, excluded.currency,
              excluded.rcept_no, excluded.thstrm_dt, excluded.period_start, excluded.period_end,
              excluded.thstrm_amount)`,
        })
        // xmax = 0 이면 새로 삽입된 행, 아니면 갱신된 행 (값이 같아 건너뛴 행은 반환되지 않음)
        .returning({ inserted: sql<boolean>`(xmax = 0)` });
      for (const r of res) if (r.inserted) inserted++;
      changed += res.length;
    }

    // 5. 매핑된 행이 있는 회사·기준의 사라진 계정 정리 (매개변수 수 고정: 스칼라 2개 + 배열 6개)
    let deleted = 0;
    if (scopePairs.length > 0) {
      const res = await tx.execute(sql`
        DELETE FROM fin_key_account AS f
        WHERE f.bsns_year = ${period.bsnsYear}
          AND f.reprt_code = ${period.reprtCode}
          AND f.corp_code = ANY(${sql.param(scopeCorps)}::char(8)[])
          AND EXISTS (
            SELECT 1
            FROM unnest(
              ${sql.param(scopePairs.map((s) => s.corpCode))}::text[],
              ${sql.param(scopePairs.map((s) => s.fsDiv))}::text[]
            ) AS s(corp_code, fs_div)
            WHERE s.corp_code = f.corp_code::text
              AND s.fs_div = f.fs_div::text
          )
          AND NOT EXISTS (
            SELECT 1
            FROM unnest(
              ${sql.param(keep.map((k) => k.corpCode))}::text[],
              ${sql.param(keep.map((k) => k.fsDiv))}::text[],
              ${sql.param(keep.map((k) => k.accountKey))}::text[]
            ) AS k(corp_code, fs_div, account_key)
            WHERE k.corp_code = f.corp_code::text
              AND k.fs_div = f.fs_div::text
              AND k.account_key = f.account_key
          )
      `);
      deleted = res.rowCount ?? 0;
    }
    return { inserted, updated: changed - inserted, unchanged: values.length - changed, deleted };
  });

  return {
    ...counts,
    presentCorps: presentCorps.length,
    unknownAccounts: unknown,
    amountRejected,
    invalidRows,
    droppedRows,
  };
}

// ---------------------------------------------------------------------------
// 적재 대상 회사 (상장사 = stock_code 있음, ADR-088)
// ---------------------------------------------------------------------------

/** 상장사가 1곳이라도 있는지 */
export async function hasListedCorp(db: DbOrTx): Promise<boolean> {
  const res = await db.execute(
    sql`SELECT EXISTS (SELECT 1 FROM corp WHERE stock_code IS NOT NULL) AS present`,
  );
  return (res.rows[0] as { present?: unknown } | undefined)?.present === true;
}

/** 커서 다음 상장사 corp_code (corp_code 순, keyset). 커서가 null 이면 처음부터 */
export async function listListedCorpBatch(
  db: DbOrTx,
  cursor: string | null,
  limit: number,
): Promise<string[]> {
  const after = cursor === null ? sql`` : sql`AND corp_code > ${cursor}`;
  const res = await db.execute(sql`
    SELECT corp_code FROM corp
    WHERE stock_code IS NOT NULL ${after}
    ORDER BY corp_code
    LIMIT ${limit}
  `);
  return (res.rows as Array<{ corp_code: string }>).map((r) => r.corp_code);
}

// ---------------------------------------------------------------------------
// fin_load_period 읽기·쓰기
// ---------------------------------------------------------------------------

const periodWhere = (p: FinPeriodKey) =>
  sql`${finLoadPeriod.bsnsYear} = ${p.bsnsYear} AND ${finLoadPeriod.reprtCode} = ${p.reprtCode}`;

/** 모든 기간 행 (계획용) */
export async function readFinPeriods(db: DbOrTx): Promise<FinLoadPeriodRow[]> {
  return db.select().from(finLoadPeriod);
}

/** 기간 1개 행 */
export async function readFinPeriod(
  db: DbOrTx,
  p: FinPeriodKey,
): Promise<FinLoadPeriodRow | undefined> {
  const [row] = await db.select().from(finLoadPeriod).where(periodWhere(p));
  return row;
}

/** 데이터 있는 회사 수 (기간별) */
export async function countFinCorps(db: DbOrTx, p: FinPeriodKey): Promise<number> {
  const res = await db.execute(sql`
    SELECT count(DISTINCT corp_code)::int AS n FROM fin_key_account
    WHERE bsns_year = ${p.bsnsYear} AND reprt_code = ${p.reprtCode}
  `);
  return Number((res.rows[0] as { n?: unknown } | undefined)?.n ?? 0);
}

/**
 * 새 패스 시작: 커서·집계·실패 목록을 비우고 running 으로 둔다.
 * last_completed_at 과 corp_count 는 이전 패스 값을 유지한다 (/status 표시)
 */
export async function startFinPass(db: DbOrTx, p: FinPeriodKey, now: Date): Promise<void> {
  const reset = {
    status: 'running' as FinLoadStatus,
    stopReason: null,
    passStartedAt: now,
    lastAttemptAt: now,
    cursorCorpCode: null,
    batchesOk: 0,
    batchesNoData: 0,
    batchesFailed: 0,
    failures: sql`'[]'::jsonb`,
    updatedAt: now,
  };
  await db
    .insert(finLoadPeriod)
    .values({ bsnsYear: p.bsnsYear, reprtCode: p.reprtCode, ...reset })
    .onConflictDoUpdate({ target: [finLoadPeriod.bsnsYear, finLoadPeriod.reprtCode], set: reset });
}

/** 중단된 패스 재개: 커서·집계는 그대로 두고 running 으로 되돌린다 */
export async function resumeFinPass(db: DbOrTx, p: FinPeriodKey, now: Date): Promise<void> {
  await db
    .update(finLoadPeriod)
    .set({ status: 'running', stopReason: null, lastAttemptAt: now, updatedAt: now })
    .where(periodWhere(p));
}

export interface FinBatchProgress {
  /** 이번 배치의 마지막 corp_code (다음 배치는 이보다 큰 코드부터) */
  cursor: string;
  ok: number;
  noData: number;
  failures: readonly FinBatchFailure[];
}

/** 배치 1개를 끝낸 뒤 커서·집계·실패 목록(최근 FIN_FAILURES_KEEP 건)을 한 문장으로 갱신한다 */
export async function recordFinBatch(
  db: DbOrTx,
  p: FinPeriodKey,
  progress: FinBatchProgress,
  now: Date,
): Promise<void> {
  const added = JSON.stringify(progress.failures);
  await db.execute(sql`
    UPDATE fin_load_period SET
      cursor_corp_code = ${progress.cursor},
      batches_ok = batches_ok + ${progress.ok},
      batches_no_data = batches_no_data + ${progress.noData},
      batches_failed = batches_failed + ${progress.failures.length},
      failures = (
        SELECT coalesce(jsonb_agg(t.e ORDER BY t.n), '[]'::jsonb)
        FROM (
          SELECT e, n
          FROM jsonb_array_elements(fin_load_period.failures || ${added}::jsonb) WITH ORDINALITY AS a(e, n)
          ORDER BY n DESC
          LIMIT ${FIN_FAILURES_KEEP}
        ) AS t
      ),
      last_attempt_at = ${now},
      updated_at = ${now}
    WHERE bsns_year = ${p.bsnsYear} AND reprt_code = ${p.reprtCode}
  `);
}

/** 패스 완료: 회사 수를 다시 세고 completed 로 둔다 (커서는 비운다) */
export async function completeFinPass(db: DbOrTx, p: FinPeriodKey, now: Date): Promise<number> {
  const corpCount = await countFinCorps(db, p);
  await db
    .update(finLoadPeriod)
    .set({
      status: 'completed',
      stopReason: null,
      lastCompletedAt: now,
      lastAttemptAt: now,
      cursorCorpCode: null,
      corpCount,
      updatedAt: now,
    })
    .where(periodWhere(p));
  return corpCount;
}

/** 패스 중단: paused(자동 재개) 또는 failed(내부 오류). 커서는 그대로 두고 회사 수를 다시 센다 */
export async function stopFinPass(
  db: DbOrTx,
  p: FinPeriodKey,
  status: Extract<FinLoadStatus, 'paused' | 'failed'>,
  reason: FinStopReason,
  now: Date,
): Promise<number> {
  const corpCount = await countFinCorps(db, p);
  await db
    .update(finLoadPeriod)
    .set({ status, stopReason: reason, lastAttemptAt: now, corpCount, updatedAt: now })
    .where(periodWhere(p));
  return corpCount;
}

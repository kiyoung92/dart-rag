// P3-M2 재무 비교 통합 테스트 공용 시드: 회사, 적재 기간, 주요계정 값, 저장된 공시, 관심 회사.
// 테스트 DB 에만 쓴다 (실제 OpenDART 는 호출하지 않는다).
import { sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { filing } from '@/db/schema/filings';
import { finKeyAccount, finLoadPeriod, type FinFsDiv } from '@/db/schema/financials';
import { corp } from '@/db/schema/master';
import { workspaceMember } from '@/db/schema/workspace';

export const AT = new Date('2026-12-14T03:30:00.000Z');

export const corpCode = (n: number) => String(n).padStart(8, '0');

export async function seedCompany(
  db: Db,
  n: number,
  over: Partial<typeof corp.$inferInsert> = {},
): Promise<string> {
  await db.insert(corp).values({
    corpCode: corpCode(n),
    corpName: `회사${n}`,
    stockCode: String(100_000 + n),
    corpCls: 'Y',
    ...over,
  });
  return corpCode(n);
}

export async function seedFinPeriod(
  db: Db,
  year: number,
  over: Partial<typeof finLoadPeriod.$inferInsert> = {},
): Promise<void> {
  await db.insert(finLoadPeriod).values({
    bsnsYear: year,
    reprtCode: '11011',
    status: 'completed',
    passStartedAt: AT,
    lastAttemptAt: AT,
    lastCompletedAt: AT,
    corpCount: 10,
    updatedAt: AT,
    ...over,
  });
}

/** 계정 키 → 원 단위 정확 정수 (bigint 또는 정수 문자열), null = '-' 값 */
export type FinValues = Record<string, bigint | string | null>;

export interface FinSeed {
  corp: string;
  year: number;
  fs?: FinFsDiv;
  reprt?: '11011' | '11012' | '11013' | '11014';
  currency?: string;
  rceptNo?: string;
  periodEnd?: string | null;
  values: FinValues;
  /** 계정 키 → 원문 계정명 */
  names?: Record<string, string>;
}

export const rceptOf = (corp: string, year: number, serial = 1) =>
  `${year + 1}0301${String(Number(corp) * 10 + serial).padStart(6, '0')}`;

export async function seedFin(db: Db, s: FinSeed): Promise<string> {
  const fs = s.fs ?? 'CFS';
  const rceptNo = s.rceptNo ?? rceptOf(s.corp, s.year);
  const periodEnd = s.periodEnd === undefined ? `${s.year}-12-31` : s.periodEnd;
  const entries = Object.entries(s.values);
  if (entries.length === 0) return rceptNo;
  await db.insert(finKeyAccount).values(
    entries.map(([accountKey, amount], i) => ({
      corpCode: s.corp,
      bsnsYear: s.year,
      reprtCode: s.reprt ?? '11011',
      fsDiv: fs,
      accountKey,
      sjDiv: /revenue|income/.test(accountKey) ? 'IS' : 'BS',
      accountNm: s.names?.[accountKey] ?? accountKey,
      ord: i + 1,
      currency: s.currency ?? 'KRW',
      rceptNo,
      thstrmDt: `${s.year}.12.31 현재`,
      periodEnd,
      thstrmAmount: amount === null ? null : BigInt(amount),
      updatedAt: AT,
    })),
  );
  return rceptNo;
}

/** 공시 목록(filing)에 접수번호를 저장한다 → 출처 링크가 /filings/{rceptNo} 가 된다 */
export async function seedStoredFiling(db: Db, rceptNo: string, corp: string): Promise<void> {
  await db.insert(filing).values({
    rceptNo,
    corpCode: corp,
    corpName: '저장공시',
    stockCode: null,
    reportNm: '사업보고서 (2025.12)',
    baseReportNm: '사업보고서',
    prefixes: [],
    isAmendment: false,
    category: 'periodic',
    classifierVersion: 1,
    flrNm: '제출인',
    rceptDt: '2026-03-01',
    firstSeenAt: AT,
    raw: {},
  });
}

export async function seedWatch(
  db: Db,
  corp: string,
  opts: { ended?: boolean } = {},
): Promise<void> {
  await db.insert(workspaceMember).values({
    corpCode: corp,
    effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
    effectiveTo: opts.ended ? new Date('2026-06-01T00:00:00.000Z') : null,
    backfillStatus: 'done',
    createdBy: 'test',
  });
}

/** public 스키마 모든 테이블의 행 수 (부수 효과 없음 검증용: 읽기 전후 비교) */
export async function tableCounts(db: Db): Promise<Record<string, number>> {
  const list = await db.execute(
    sql`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`,
  );
  const out: Record<string, number> = {};
  for (const r of list.rows as Array<{ tablename: string }>) {
    const c = await db.execute(sql.raw(`SELECT count(*)::int AS n FROM "${r.tablename}"`));
    out[r.tablename] = (c.rows[0] as { n: number }).n;
  }
  return out;
}

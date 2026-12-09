// 피드/상태 E2E 시드: 테스트 DB 에 직접 공시·구성원·수집 상태를 넣는다 (실제 OpenDART 호출 없음).
// 서버는 시스템 시계를 쓰므로 구성원 기간은 충분히 과거/현재 기준으로 만든다.
import { sql } from 'drizzle-orm';
import { classifyReportName } from '../../../src/core/classify/classify';
import type { Db } from '../../../src/db/client';
import { alert } from '../../../src/db/schema/alerts';
import { companyPollState, filing } from '../../../src/db/schema/filings';
import { workspaceMember } from '../../../src/db/schema/workspace';
import { DEMO_CORP_CODES, corpCodeOf } from '../../support/corp-zip';

export const LNF = DEMO_CORP_CODES[0]; // 엘앤에프 (관심 회사, 대량보유 알림 켜짐으로 시드)
export const ECO_BM = DEMO_CORP_CODES[1]; // 에코프로비엠 (관심 회사)
export const POSCO = DEMO_CORP_CODES[2]; // 포스코퓨처엠 (관심 회사)
export const FORMER = DEMO_CORP_CODES[3]; // 코스모신소재 (종료된 관심 회사 = 이전 관심 회사)
export const OUTSIDER = DEMO_CORP_CODES[4]; // 에코프로 (구성원 아님)
export const CAND = (n: number) => ({
  code: corpCodeOf(n),
  name: `후보회사${n}`,
  stock: String(200_000 + n - 1),
});

const DAY = 86_400_000;

/** 피드·구성원·수집 상태·시장 구분을 모두 비운다 (마스터 corp 는 유지) */
export async function resetFeedData(db: Db): Promise<void> {
  await db.execute(
    sql`TRUNCATE TABLE alert, filing, company_poll_state, workspace_member, jobs, poll_run RESTART IDENTITY CASCADE`,
  );
  await db.execute(sql`DELETE FROM system_state WHERE key = 'market_sync'`);
  await db.execute(sql`UPDATE corp SET corp_cls = NULL WHERE corp_cls IS NOT NULL`);
}

export async function addMember(
  db: Db,
  corpCode: string,
  opts: { ended?: boolean; backfill?: 'done' | 'pending'; largeHoldingAlert?: boolean } = {},
) {
  const now = Date.now();
  await db.insert(workspaceMember).values({
    corpCode,
    largeHoldingAlert: opts.largeHoldingAlert ?? false,
    effectiveFrom: new Date(now - 200 * DAY),
    effectiveTo: opts.ended ? new Date(now - 30 * DAY) : null,
    backfillStatus: opts.backfill ?? 'done',
    createdBy: 'e2e',
  });
}

export async function setCorpCls(db: Db, corpCode: string, cls: 'Y' | 'K' | 'N' | 'E' | null) {
  await db.execute(sql`UPDATE corp SET corp_cls = ${cls} WHERE corp_code = ${corpCode}`);
}

export interface SeedFiling {
  rceptNo: string;
  corpCode: string;
  corpName: string;
  reportNm: string;
  /** 'YYYY-MM-DD' */
  rceptDt: string;
  alerted?: boolean;
  isBackfill?: boolean;
  originalRceptNo?: string;
  flrNm?: string;
}

export async function addFiling(db: Db, f: SeedFiling) {
  const c = classifyReportName(f.reportNm);
  await db.insert(filing).values({
    rceptNo: f.rceptNo,
    corpCode: f.corpCode,
    corpName: f.corpName,
    reportNm: f.reportNm,
    reportNmDetail: c.detail,
    baseReportNm: c.base,
    prefixes: c.prefixes,
    isAmendment: c.isAmendment,
    originalRceptNo: f.originalRceptNo ?? null,
    category: c.category,
    classifierVersion: c.classifierVersion,
    flrNm: f.flrNm ?? '제출인',
    rceptDt: f.rceptDt,
    isBackfill: f.isBackfill ?? false,
    firstSeenAt: new Date(),
    raw: {},
  });
  if (f.alerted) {
    await db.insert(alert).values({
      rceptNo: f.rceptNo,
      corpCode: f.corpCode,
      category: c.category,
      createdAt: new Date(),
    });
  }
}

export async function setPollSuccess(db: Db, corpCode: string, at: Date) {
  await db.insert(companyPollState).values({
    corpCode,
    lastSuccessAt: at,
    lastAttemptAt: at,
    lastDartStatus: '013',
    consecutiveFailures: 0,
  });
}

/** 접수번호 규칙: YYYYMMDD + 6자리 일련번호 */
export const rno = (date: string, seq: number) =>
  `${date.replaceAll('-', '')}${String(seq).padStart(6, '0')}`;

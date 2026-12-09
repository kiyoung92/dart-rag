// M5 E2E 시드: 공시 상세·원문 뷰어용 요약·원문·인용을 테스트 DB 에 직접 넣는다 (실제 OpenDART·LLM 호출 없음).
// 화면 상태를 정확히 재현하기 위해 파이프라인을 거치지 않고 행을 만든다.
import { sql } from 'drizzle-orm';
import type { Db } from '../../../src/db/client';
import { resetAlertData } from './alerts-data';
import { LNF, addMember } from './feed-data';
import { addAlert } from './alerts-data';

export { seedDocument, seedSummary } from '../../support/summary-seed';
export type { SeedFile, SeedSummaryOptions } from '../../support/summary-seed';

/** 알림·공시 데이터와 M5 테이블(인용은 FK 가 없으므로 따로)을 모두 비우고 관심 회사 1곳을 만든다 */
export async function resetSummaryData(db: Db): Promise<void> {
  await db.execute(
    sql`TRUNCATE TABLE citation, summary_bullet, document_paragraph, document_file, filing_document, filing_summary, llm_call RESTART IDENTITY CASCADE`,
  );
  await resetAlertData(db);
  await db.execute(
    sql`TRUNCATE TABLE citation, summary_bullet, document_paragraph, document_file, filing_document, filing_summary, llm_call RESTART IDENTITY CASCADE`,
  );
  await addMember(db, LNF.code, { largeHoldingAlert: true });
}

/** 알림이 있는 공시 1건 (엘앤에프) */
export async function addSummaryFiling(
  db: Db,
  rceptNo: string,
  o: { reportNm?: string; rceptDt?: string } = {},
): Promise<number> {
  return addAlert(db, {
    rceptNo,
    corpCode: LNF.code,
    corpName: LNF.name,
    reportNm: o.reportNm ?? '주요사항보고서(유상증자결정)',
    rceptDt: o.rceptDt ?? '2026-02-10',
    createdAt: new Date(Date.now() - 5 * 60_000),
    flrNm: '엘앤에프',
  });
}

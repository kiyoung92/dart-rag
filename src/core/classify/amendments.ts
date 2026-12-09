// 정정 공시의 "추정 원본" 연결 (AC12, 휴리스틱).
// 같은 corp_code + 같은 base_report_nm 을 가진, 더 이른 접수번호의 비정정 공시 중 가장 최근 것.
// 접수번호(rcept_no)는 제출 순서를 따르므로 "더 이른"의 기준으로 쓴다 (rcept_dt 는 시간 외 접수로 밀릴 수 있음).
// 인덱스 filing_corp_base_nm_idx (corp_code, base_report_nm, rcept_no) 를 사용한다.

import { and, desc, eq, lt } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client';
import { filing } from '../../db/schema/filings';

export async function findOriginalRceptNo(
  db: DbOrTx,
  input: { corpCode: string; baseReportNm: string; rceptNo: string },
): Promise<string | null> {
  const [row] = await db
    .select({ rceptNo: filing.rceptNo })
    .from(filing)
    .where(
      and(
        eq(filing.corpCode, input.corpCode),
        eq(filing.baseReportNm, input.baseReportNm),
        lt(filing.rceptNo, input.rceptNo),
        eq(filing.isAmendment, false),
      ),
    )
    .orderBy(desc(filing.rceptNo))
    .limit(1);
  return row?.rceptNo ?? null;
}

// GET /api/compare/companies/search?q=&limit= — 재무 비교용 공개 회사 검색 (방문자 허용, P3-13, ADR-088)
// - 사업보고서 재무 데이터(fin_key_account, 11011)가 있는 회사만 돌려준다. 순위는 관리자 검색과 같다
// - 세션이 필요 없다. 교차 사이트 브라우저 요청은 동일 출처 검사로 403
// - q: 1–50자, limit: 1–20 (기본 20). 오류: 400, 403. 쓰기·외부 호출 없음
import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { searchCompanies } from '@/core/master/search';
import { assertSameOrigin } from '@/server/auth/require-admin';
import {
  COMPANY_SEARCH_MAX_LIMIT,
  COMPANY_SEARCH_QUERY_MAX,
  COMPANY_SEARCH_QUERY_MIN,
  type CompanySearchResponse,
} from '@/server/contracts';
import { HttpError, jsonResponse, runRoute } from '@/server/http';

const querySchema = z.object({
  q: z.string().trim().min(COMPANY_SEARCH_QUERY_MIN).max(COMPANY_SEARCH_QUERY_MAX),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(COMPANY_SEARCH_MAX_LIMIT)
    .default(COMPANY_SEARCH_MAX_LIMIT),
});

export async function GET(req: NextRequest) {
  return runRoute(async ({ db }) => {
    assertSameOrigin(req);
    const params = req.nextUrl.searchParams;
    const parsed = querySchema.safeParse({
      q: params.get('q') ?? '',
      limit: params.get('limit') ?? undefined,
    });
    if (!parsed.success) {
      throw new HttpError(
        400,
        'invalid_input',
        `검색어는 ${COMPANY_SEARCH_QUERY_MIN}~${COMPANY_SEARCH_QUERY_MAX}자, 결과 수는 1~${COMPANY_SEARCH_MAX_LIMIT} 사이여야 합니다.`,
      );
    }
    const items = await searchCompanies(db, parsed.data.q, parsed.data.limit, {
      requireFinancials: true,
    });
    const body: CompanySearchResponse = { items };
    return jsonResponse(body);
  });
}

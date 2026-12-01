// GET /api/admin/companies/search?q=&limit= — 회사 검색 (관리자, AC1)
// q: 1–50자, limit: 1–20 (기본 20). 오류: 400, 401, 403
import type { NextRequest } from 'next/server';
import { z } from 'zod';
import { searchCompanies } from '@/core/master/search';
import { requireAdmin } from '@/server/auth/require-admin';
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
    await requireAdmin(req);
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
    const items = await searchCompanies(db, parsed.data.q, parsed.data.limit);
    const body: CompanySearchResponse = { items };
    return jsonResponse(body);
  });
}

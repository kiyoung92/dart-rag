// GET /api/compare/export?a=&b=&basis= — 재무 비교 표 CSV 내려받기 (방문자 허용, P3-M4 D10/P3-20/S12)
// - /compare 와 같은 읽기(getCompare, REPEATABLE READ 읽기 전용 스냅숏)와 같은 뷰 모델(buildCompareTable)을 쓴다.
//   CSV 값은 화면 셀의 정확값(CompareCell.exact)이다. 금액은 화면 단위와 관계없이 보고 통화의 정확한 정수
// - unit·metric 은 받아도 무시한다 (페이지 쿼리를 그대로 재사용할 수 있게)
// - 세션이 필요 없다. 교차 사이트 브라우저 요청은 동일 출처 검사로 403
// - 오류: 400 invalid_input(회사 코드 형식, 같은 회사, 내보낼 표 없음), 403 forbidden. 쓰기·작업·원장·외부 호출 없음
// - 응답: text/csv; charset=utf-8, UTF-8 BOM, CRLF, Content-Disposition 파일 이름은 ASCII 만 (회사 코드·기준),
//   Cache-Control: no-store, X-Content-Type-Options: nosniff. 요청 상한은 프록시/WAF 몫 (ADR-100)
import type { NextRequest } from 'next/server';
import { buildCompareCsv, compareCsvFilename } from '@/lib/compare-csv';
import { buildCompareTable } from '@/lib/compare-metrics';
import { parseCompareQuery } from '@/lib/compare-query';
import { dartViewerUrl } from '@/lib/dart-viewer';
import { assertSameOrigin } from '@/server/auth/require-admin';
import { HttpError, runRoute } from '@/server/http';
import { getCompare } from '@/server/queries/compare';

export async function GET(req: NextRequest) {
  return runRoute(async ({ commonEnv }) => {
    assertSameOrigin(req);
    const { query, problems } = parseCompareQuery(req.nextUrl.searchParams);
    if (problems.some((p) => p.code === 'invalid_format')) {
      throw new HttpError(400, 'invalid_input', '회사 코드 형식이 올바르지 않습니다 (8자리 숫자).');
    }
    if (problems.some((p) => p.code === 'same_company')) {
      throw new HttpError(400, 'invalid_input', '같은 회사를 두 번 선택할 수 없습니다.');
    }

    const data = await getCompare(query);
    const view = buildCompareTable(data, query, problems);
    if (!view.showTable) {
      throw new HttpError(400, 'invalid_input', '내려받을 재무 비교 표가 없습니다.');
    }

    const template = commonEnv().DART_VIEWER_URL_TEMPLATE;
    const body = buildCompareCsv(view, {
      viewerUrl: (rceptNo) => dartViewerUrl(template, rceptNo),
    });
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${compareCsvFilename(query)}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });
}

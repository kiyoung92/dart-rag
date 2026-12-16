// GET /api/ownership/export?corpCode= — 회사별 지분 현황 CSV 내려받기 (방문자 허용, P4-M3 P4-27/S13)
// - /ownership/{corpCode} 와 같은 읽기(getOwnershipDetail, REPEATABLE READ 읽기 전용 스냅숏)를 쓴다.
//   값은 저장된 정확 문자열(주식 수 bigint::text, 지분율 numeric::text)이다 (buildOwnershipCsv)
// - 세션이 필요 없다. 교차 사이트 브라우저 요청은 동일 출처 검사로 403. 관리자·방문자 응답이 같다
// - 오류: 400 invalid_input(회사 코드 형식), 404 not_found(회사 없음, 관심 회사가 아니고 데이터 없음, 내보낼 행 없음),
//   403 forbidden. 쓰기·작업·원장·외부 호출 없음 (P4-10)
// - 응답: text/csv; charset=utf-8, UTF-8 BOM, CRLF, Content-Disposition 파일 이름은 ASCII 만 (회사 코드·KST 기준일),
//   Cache-Control: no-store, X-Content-Type-Options: nosniff. 요청 상한은 프록시/WAF 몫 (ADR-100/108)
import type { NextRequest } from 'next/server';
import { isCorpCode } from '@/lib/compare-query';
import { dartViewerUrl } from '@/lib/dart-viewer';
import { buildOwnershipCsv, ownershipCsvFilename, ownershipCsvRecords } from '@/lib/ownership-csv';
import { buildOwnershipDetailView } from '@/lib/ownership-view';
import { assertSameOrigin } from '@/server/auth/require-admin';
import { HttpError, runRoute } from '@/server/http';
import { getOwnershipDetail } from '@/server/queries/ownership';

const NOT_FOUND_MESSAGE = '내려받을 지분 데이터가 없습니다.';

export async function GET(req: NextRequest) {
  return runRoute(async ({ commonEnv }) => {
    assertSameOrigin(req);
    const corpCode = req.nextUrl.searchParams.get('corpCode') ?? '';
    if (!isCorpCode(corpCode)) {
      throw new HttpError(400, 'invalid_input', '회사 코드 형식이 올바르지 않습니다 (8자리 숫자).');
    }

    const dto = await getOwnershipDetail(corpCode);
    if (dto.kind !== 'found') throw new HttpError(404, 'not_found', NOT_FOUND_MESSAGE);
    // 상세 화면이 ok 를 그리지 않는 회사(관심 회사가 아니고 데이터 없음)는 내보내지 않는다
    const view = buildOwnershipDetailView(dto, { isAdmin: false });
    if (view.kind !== 'ok') throw new HttpError(404, 'not_found', NOT_FOUND_MESSAGE);

    const template = commonEnv().DART_VIEWER_URL_TEMPLATE;
    const opts = { viewerUrl: (rceptNo: string) => dartViewerUrl(template, rceptNo) };
    if (ownershipCsvRecords(dto, opts).length === 0) {
      throw new HttpError(404, 'not_found', NOT_FOUND_MESSAGE);
    }

    const body = buildOwnershipCsv(dto, opts);
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${ownershipCsvFilename(corpCode, dto.asOfDate)}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  });
}

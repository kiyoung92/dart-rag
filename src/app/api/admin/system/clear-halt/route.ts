// POST /api/admin/system/clear-halt — OpenDART 인증키 설정 오류(config_error) 중단 해제 (관리자, M6)
// 본문 없음. X-Requested-With: fetch 필요. 외부 호출 없음 (워커가 다음 호출 때 인증키를 다시 확인한다).
// 응답 204: config_error 중단을 지움(감사 기록 'dart_halt.clear') 또는 해제할 중단이 없음(쓰기 없음, 멱등)
// 오류 순서: 401 → 403 → 429 rate_limited (admin.mutation 1회 소비) → 409 not_config_error
import type { NextRequest } from 'next/server';
import { requireAdmin } from '@/server/auth/require-admin';
import { HttpError, noContent, runRoute } from '@/server/http';
import { clearConfigErrorHalt } from '@/server/system';

export async function POST(req: NextRequest) {
  return runRoute(async ({ db, clock, logger }) => {
    await requireAdmin(req);
    const result = await clearConfigErrorHalt(db, clock.now(), 'admin');
    if (result.kind === 'not_config_error') {
      throw new HttpError(
        409,
        'not_config_error',
        '인증키 설정 오류로 인한 중단만 해제할 수 있습니다. 한도 초과·점검 중단은 자동으로 풀립니다.',
      );
    }
    if (result.kind === 'cleared') {
      logger.info('system.dart_halt_cleared', { dartStatus: result.dartStatus });
    } else {
      logger.info('system.clear_halt_noop');
    }
    return noContent();
  });
}

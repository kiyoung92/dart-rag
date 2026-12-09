// 로그인 제한 비상 해제 (break-glass).
// 사용법:
//   pnpm auth:clear-throttle          → 현재 15분 창의 실패한 로그인 시도 기록 삭제 (IP·전역 제한 즉시 해제)
//   pnpm auth:clear-throttle --all    → 창과 무관하게 모든 실패 기록 삭제
// 대상 DB: DATABASE_URL (.env). 성공한 시도 기록과 세션은 건드리지 않는다.
// 누군가 전역 실패 상한(15분 100회)을 소진시켜 관리자가 로그인하지 못할 때 서버 셸에서 실행한다.
import { clearFailedLoginAttempts, LOGIN_WINDOW_MS } from '../src/core/auth/maintenance';
import { maskString } from '../src/core/shared/logger';
import { createDb, createPool } from '../src/db/client';

async function main(): Promise<void> {
  const all = process.argv.includes('--all');
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error(
      '[auth:clear-throttle] DATABASE_URL 이 설정되지 않았습니다. .env 를 확인하세요 (.env.example 참고).',
    );
    process.exit(1);
  }
  const pool = createPool(url, { max: 1, applicationName: 'dart-api-clear-throttle' });
  try {
    const deleted = await clearFailedLoginAttempts(createDb(pool), { now: new Date(), all });
    const scope = all ? '전체 실패 기록' : `최근 ${LOGIN_WINDOW_MS / 60_000}분 실패 기록`;
    console.log(`[auth:clear-throttle] ${scope} ${deleted}건 삭제 — 로그인 제한이 해제되었습니다.`);
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.error(`[auth:clear-throttle] 실패: ${maskString(msg)}`);
  process.exit(1);
});

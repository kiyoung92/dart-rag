// Next.js 서버 기동 훅 (instrumentation).
// - Node.js 런타임 서버가 뜰 때 웹 env 를 한 번 검증해, ADMIN_PASSWORD_HASH·SESSION_SECRET 등이 잘못되면
//   첫 로그인 요청이 아니라 기동 시점에 바로 실패(프로세스 종료)하게 한다.
// - `next build` 는 런타임 env 없이도 성공해야 하므로 빌드 단계에서는 검증하지 않는다.
// - Node 전용 API(process.exit)는 Edge 번들에 포함되지 않도록 별도 모듈에서 동적 import 한다.

import { PHASE_PRODUCTION_BUILD } from 'next/constants';

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  if (process.env.NEXT_PHASE === PHASE_PRODUCTION_BUILD) return;
  const { validateWebEnvAtBoot } = await import('./instrumentation-node');
  validateWebEnvAtBoot();
}

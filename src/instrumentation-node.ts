// 웹 서버 기동 시 env 검증 (Node.js 런타임 전용, src/instrumentation.ts 에서 동적 import).
// 오류 메시지에는 키 이름과 사유만 담기며 값은 절대 포함하지 않는다 (env.ts formatIssues).
// Next 는 instrumentation 오류를 기록만 하고 계속 요청을 받으므로, 잘못된 설정으로 떠 있지 않도록 직접 종료한다.

import { getWebEnv } from './core/config/env';
import { maskString } from './core/shared/logger';

export function validateWebEnvAtBoot(): void {
  try {
    getWebEnv();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`[web] 기동 실패: ${maskString(msg)}`);
    process.exit(1);
  }
}

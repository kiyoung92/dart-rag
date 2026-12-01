// 웹 프로세스의 서버 의존성 (DB, 시계, 로거, env) 주입 지점.
// Route Handler 와 읽기 모델 쿼리는 여기서 의존성을 얻는다.
// 테스트는 setServerDepsForTesting() 으로 테스트 DB·가짜 시계·캡처 로거를 주입한다.
//
// 주의: 웹 프로세스는 외부 호출(OpenDART/LLM/Slack)을 하지 않는다. fetch 를 제공하지 않는다 (AC27).

import 'server-only';
import { getCommonEnv, getWebEnv, type CommonEnv, type WebEnv } from '@/core/config/env';
import { systemClock, type Clock } from '@/core/shared/clock';
import { createLogger, type Logger } from '@/core/shared/logger';
import { getDb, type Db } from '@/db/client';

export interface ServerDeps {
  db: Db;
  clock: Clock;
  logger: Logger;
  /** 웹 env (관리자 인증 등). 지연 파싱 — 설정 오류는 호출 시점에 ConfigError */
  webEnv: () => WebEnv;
  /** 공통 env (상태 화면 파라미터, APP_BASE_URL 등) */
  commonEnv: () => CommonEnv;
}

let overrides: Partial<ServerDeps> | undefined;
let defaultLogger: Logger | undefined;

function getDefaultLogger(): Logger {
  if (!defaultLogger) {
    let level: 'debug' | 'info' | 'warn' | 'error' = 'info';
    try {
      level = getCommonEnv().LOG_LEVEL;
    } catch {
      // env 오류는 실제 사용 지점에서 보고된다
    }
    defaultLogger = createLogger({ level, bindings: { proc: 'web' } });
  }
  return defaultLogger;
}

export function getServerDeps(): ServerDeps {
  return {
    db:
      overrides?.db ??
      getDb({ onError: (err) => getDefaultLogger().warn('db.pool_error', { err }) }),
    clock: overrides?.clock ?? systemClock,
    logger: overrides?.logger ?? getDefaultLogger(),
    webEnv: overrides?.webEnv ?? getWebEnv,
    commonEnv: overrides?.commonEnv ?? getCommonEnv,
  };
}

/** 테스트 전용: 의존성 일부를 교체한다 (undefined 를 넘기면 기본값으로 복귀) */
export function setServerDepsForTesting(next: Partial<ServerDeps> | undefined): void {
  overrides = next;
}

// 워커 생존 신호(heartbeat) 파일 기록.
// - 컨테이너 healthcheck 가 이 파일의 수정 시각으로 워커가 살아 있는지 판단한다 (docker-compose.yml worker).
// - 최선 노력: 쓰기에 실패해도 예외를 던지지 않는다. 경고는 연속 실패 구간마다 한 번만 남긴다.
// - 파일에는 현재 시각(ISO 8601)만 쓴다. 비밀값·경로 외 정보는 기록하지 않는다.

import { writeFile } from 'node:fs/promises';
import type { Logger } from '../core/shared/logger';

/** 생존 신호 파일에 now 를 ISO 문자열로 쓴다. 성공하면 true, 실패하면 false (예외 없음) */
export async function writeHeartbeat(path: string, now: Date): Promise<boolean> {
  try {
    await writeFile(path, `${now.toISOString()}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
}

/**
 * 경로·로거를 묶은 생존 신호 기록 함수를 만든다.
 * 실패하면 한 번만 경고하고, 다시 성공하면 경고 상태를 초기화한다.
 */
export function createHeartbeat(
  path: string,
  logger: Pick<Logger, 'warn'>,
): (now: Date) => Promise<void> {
  let warned = false;
  return async (now: Date) => {
    const ok = await writeHeartbeat(path, now);
    if (ok) {
      warned = false;
      return;
    }
    if (!warned) {
      warned = true;
      logger.warn('worker.heartbeat_write_failed', { path });
    }
  };
}

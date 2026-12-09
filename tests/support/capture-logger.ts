// 로그 출력을 메모리에 모으는 로거 (마스킹 검증용). 실제 createLogger 를 쓰므로 마스킹 경로가 동일하다.
import { createLogger, type LogLevel, type Logger } from '@/core/shared/logger';

export interface CapturedLogger {
  logger: Logger;
  /** 출력된 JSON 한 줄(원문) 목록 */
  lines: string[];
  records: Array<Record<string, unknown>>;
  /** 모든 로그를 하나의 문자열로 합친 것 */
  text(): string;
  clear(): void;
}

export function createCapturedLogger(level: LogLevel = 'debug'): CapturedLogger {
  const lines: string[] = [];
  const records: Array<Record<string, unknown>> = [];
  const logger = createLogger({
    level,
    now: () => new Date('2026-03-02T00:00:00.000Z'),
    sink: (_lvl, raw) => {
      lines.push(raw);
      records.push(JSON.parse(raw) as Record<string, unknown>);
    },
  });
  return {
    logger,
    lines,
    records,
    text: () => lines.join('\n'),
    clear() {
      lines.length = 0;
      records.length = 0;
    },
  };
}

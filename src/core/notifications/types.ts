// Slack 전송 의존성 (워커 전용, env 에서 만든다). 테스트는 가짜 fetch·시계·sleep 을 직접 주입한다.
// 웹 프로세스는 이 디렉터리(src/core/notifications)를 import 할 수 없다 (ESLint 경계 규칙).

import type { SlackPacer } from './pacer';

/** Slack 요청 시간 제한 기본값 */
export const DEFAULT_SLACK_TIMEOUT_MS = 10_000;

export interface SlackWorkerDeps {
  fetch: typeof globalThis.fetch;
  /** env SLACK_WEBHOOK_URL (https). 없으면 Slack 전송 비활성 (전송 행은 skipped). 로그·DB 에 절대 남기지 않는다 */
  webhookUrl?: string;
  /** env SLACK_MAX_RETRIES (재시도 횟수, 첫 시도 제외) */
  maxRetries: number;
  /** env APP_BASE_URL (상세 보기 링크) */
  appBaseUrl: string;
  /** env DART_VIEWER_URL_TEMPLATE (DART 원문 링크) */
  dartViewerTemplate: string;
  /** 요청 시간 제한 (기본 DEFAULT_SLACK_TIMEOUT_MS) */
  timeoutMs: number;
  /** 프로세스 단위 전송 간격 조절기 (side 레인 슬롯이 공유) */
  pacer: SlackPacer;
}

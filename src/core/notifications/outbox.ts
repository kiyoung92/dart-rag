// 새 알림의 트랜잭셔널 아웃박스 훅 (poll.run 의 persistFiling 이 알림 INSERT 와 같은 트랜잭션에서 호출).
// - Slack 사용(웹훅 있음): notification_delivery(slack, pending) 행 + notify.slack 작업을 등록한다
//   (dedupe notify.slack:{alertId}, max_attempts = SLACK_MAX_RETRIES + 2 — 인프라 오류용 여유 1회 포함.
//    실제 Slack 재시도 예산은 전송 행 상태 기계가 지킨다)
// - Slack 미사용: skipped(webhook_unset) 행만 남기고 작업은 등록하지 않는다
// - DB 쓰기만 한다. 실패하면 그 공시·알림이 함께 롤백되고 다음 폴링이 다시 처리한다
// - 백필·따라잡기 백필은 알림을 만들지 않으므로 이 훅도 호출되지 않는다. M4 이전 알림에는 전송 행이 생기지 않는다
// - M5 는 composeAlertHooks 로 요약 작업 등록 훅을 덧붙인다

import type { AlertCreatedHook } from '../ingestion/persist';
import { enqueueJob } from '../jobs/queues';
import { notificationDelivery } from '../../db/schema/alerts';
import { SLACK_CHANNEL } from './slack-delivery';

export interface AlertOutboxOptions {
  /** SLACK_WEBHOOK_URL 이 설정되어 있는지 */
  slackEnabled: boolean;
  /** SLACK_MAX_RETRIES */
  slackMaxRetries: number;
}

/** notify.slack 작업의 max_attempts (Slack 시도 예산 1 + 재시도 + 인프라 오류 여유 1) */
export function slackJobMaxAttempts(slackMaxRetries: number): number {
  return Math.max(0, slackMaxRetries) + 2;
}

export function createAlertOutboxHook(options: AlertOutboxOptions): AlertCreatedHook {
  return async (tx, created) => {
    const now = created.createdAt;
    await tx
      .insert(notificationDelivery)
      .values({
        alertId: created.alertId,
        channel: SLACK_CHANNEL,
        status: options.slackEnabled ? 'pending' : 'skipped',
        attempts: 0,
        lastError: options.slackEnabled ? null : 'webhook_unset',
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing({
        target: [notificationDelivery.alertId, notificationDelivery.channel],
      });
    if (!options.slackEnabled) return;
    await enqueueJob(
      tx,
      'notify.slack',
      { alertId: created.alertId },
      { now, maxAttempts: slackJobMaxAttempts(options.slackMaxRetries) },
    );
  };
}

/** 여러 훅을 순서대로 실행하는 훅 (모두 같은 트랜잭션) */
export function composeAlertHooks(...hooks: AlertCreatedHook[]): AlertCreatedHook {
  return async (tx, created) => {
    for (const hook of hooks) await hook(tx, created);
  };
}

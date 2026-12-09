// 워커의 Slack 전송 설정을 system_state['slack_notify'] 에 보고한다 (웹 상태 화면 표시용, M4).
// 웹 프로세스는 env SLACK_WEBHOOK_URL 을 읽지 않으므로 워커가 사용 여부만 알린다. URL 은 절대 저장하지 않는다.

import { SYSTEM_STATE_KEYS, systemState, type SlackNotifyStateValue } from '../../db/schema/ops';
import type { DbOrTx } from '../../db/client';

export async function reportSlackNotifyState(
  db: DbOrTx,
  input: { enabled: boolean; maxRetries: number; now: Date },
): Promise<void> {
  const value: SlackNotifyStateValue = {
    enabled: input.enabled,
    maxRetries: input.maxRetries,
    reportedAt: input.now.toISOString(),
  };
  await db
    .insert(systemState)
    .values({ key: SYSTEM_STATE_KEYS.slackNotify, value, updatedAt: input.now })
    .onConflictDoUpdate({ target: systemState.key, set: { value, updatedAt: input.now } });
}

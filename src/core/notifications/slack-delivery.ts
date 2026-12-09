// notify.slack 작업 처리: notification_delivery 기반 at-most-once 상태 기계 (AC33, M4 D8).
//
// 상태 전이 (채널 'slack', 알림당 1행):
//   pending  ──(클레임: attempts+1 을 커밋한 뒤에만 POST)──▶ sending
//   sending  ──2xx──▶ sent
//   sending  ──재시도 가능(408/429/5xx/3xx, 요청 전 연결 오류), 예산 남음──▶ pending (+ RetryJobError)
//   sending  ──재시도 가능, 예산 소진(attempts >= 1 + SLACK_MAX_RETRIES)──▶ failed (retries_exhausted)
//   sending  ──그 밖의 4xx──▶ failed (http_<status>)
//   sending  ──결과 불명(전송 후 시간 초과·중단·연결 끊김·알 수 없는 오류)──▶ unknown (재전송하지 않음)
//   sending 상태에서 다시 실행됨(크래시·리스 상실 후 재진입) ──▶ unknown (lease_expired), POST 하지 않음
//   pending 인데 웹훅이 없음(URL 없이 재기동) ──▶ skipped (webhook_unset)
//   sent / failed / unknown / skipped 는 종료 상태 — 다시 실행해도 아무것도 하지 않는다
// - POST 할 수 있는 것은 pending 행뿐이다. sending 커밋 후에만 요청하고, 이후 갱신은
//   status='sending' AND attempts=<이번 시도> 조건으로 펜싱한다 (0행이면 경고만 남김).
// - 전송 행이 없는 알림(M4 이전 알림, 삭제된 알림)은 아무것도 하지 않는다.
// - last_error 는 고정 코드만 저장한다. 웹훅 URL·오류 원문·응답 본문은 로그·DB 어디에도 남기지 않는다.
// - 작업이 죽어 pending/sending 으로 남은 행은 스케줄러 tick 의 sweepStaleSlackDeliveries 가 정리한다.

import { and, eq, sql } from 'drizzle-orm';
import type { Db, DbOrTx, Tx } from '../../db/client';
import { notificationDelivery, type DeliveryStatus } from '../../db/schema/alerts';
import { normalizeReportName } from '../classify/normalize';
import { exponentialBackoffMs } from '../jobs/queue';
import { RetryJobError } from '../jobs/runner';
import type { Clock } from '../shared/clock';
import type { Logger } from '../shared/logger';
import { buildSlackMessage, type SlackMessagePayload } from './slack-format';
import { sendSlackMessage, type SlackSendResult } from './slack-sender';
import type { SlackWorkerDeps } from './types';

export const SLACK_CHANNEL = 'slack';
/** 재시도 백오프 (attempt 1 → 30초, 이후 2배, 최대 10분) */
export const SLACK_RETRY_BASE_MS = 30_000;
export const SLACK_RETRY_MAX_MS = 10 * 60_000;
/** 활성 작업 없이 pending/sending 으로 이 시간보다 오래 남은 행을 정리한다 (리스 2분 + 회수 유예보다 충분히 길게) */
export const SLACK_STALE_DELIVERY_MS = 15 * 60_000;

export interface SlackDeliveryDeps {
  db: Db;
  slack: SlackWorkerDeps;
}

export interface SlackDeliveryContext {
  signal: AbortSignal;
  clock: Clock;
  logger: Logger;
}

/** 처리 결과 (로그·테스트용). 재시도 대기는 RetryJobError 로 던진다 */
export type SlackDeliveryOutcome =
  | 'missing'
  | 'noop'
  | 'lease_expired'
  | 'skipped'
  | 'retries_exhausted'
  | 'sent'
  | 'failed'
  | 'unknown'
  | 'fence_lost';

type ClaimResult =
  | { kind: 'missing' }
  | { kind: 'noop'; status: DeliveryStatus }
  | { kind: 'lease_expired'; attempts: number }
  | { kind: 'skipped'; attempts: number }
  | { kind: 'retries_exhausted'; attempts: number }
  | { kind: 'claimed'; id: number; attempt: number; payload: SlackMessagePayload };

/** 총 POST 허용 횟수 (첫 시도 + 재시도) */
export function slackAttemptBudget(maxRetries: number): number {
  return 1 + Math.max(0, maxRetries);
}

interface MessageRow {
  rcept_no: string;
  corp_name: string;
  category: string;
  report_nm: string;
  report_nm_detail: string | null;
  is_amendment: boolean;
  rcept_dt: string;
}

async function loadMessage(
  tx: Tx,
  alertId: number,
  slack: SlackWorkerDeps,
): Promise<SlackMessagePayload> {
  const res = await tx.execute(sql`
    SELECT f.rcept_no, coalesce(c.corp_name, f.corp_name) AS corp_name, a.category,
           f.report_nm, f.report_nm_detail, f.is_amendment,
           to_char(f.rcept_dt, 'YYYY-MM-DD') AS rcept_dt
    FROM alert a
    JOIN filing f ON f.rcept_no = a.rcept_no
    LEFT JOIN corp c ON c.corp_code = f.corp_code
    WHERE a.id = ${alertId}
  `);
  const row = res.rows[0] as MessageRow | undefined;
  // 전송 행은 alert 를 참조(ON DELETE CASCADE)하고 alert 는 filing 을 참조하므로 정상적으로는 항상 있다
  if (!row) throw new Error('알림 또는 공시를 찾을 수 없습니다.');
  const normalized = normalizeReportName(row.report_nm);
  return buildSlackMessage({
    rceptNo: row.rcept_no.trim(),
    corpName: row.corp_name,
    category: row.category,
    reportNm: normalized.display,
    reportNmDetail: row.report_nm_detail ?? normalized.detail,
    isAmendment: row.is_amendment,
    rceptDt: row.rcept_dt,
    appBaseUrl: slack.appBaseUrl,
    dartViewerTemplate: slack.dartViewerTemplate,
  });
}

/** 전송 행을 잠그고 상태를 판정한다. pending 이면 sending 으로 바꿔 커밋한다 (POST 전) */
async function claimDelivery(
  db: Db,
  alertId: number,
  slack: SlackWorkerDeps,
  now: Date,
): Promise<ClaimResult> {
  return db.transaction(async (tx): Promise<ClaimResult> => {
    const [row] = await tx
      .select({
        id: notificationDelivery.id,
        status: notificationDelivery.status,
        attempts: notificationDelivery.attempts,
      })
      .from(notificationDelivery)
      .where(
        and(
          eq(notificationDelivery.alertId, alertId),
          eq(notificationDelivery.channel, SLACK_CHANNEL),
        ),
      )
      .for('update');
    if (!row) return { kind: 'missing' };

    const setTerminal = (status: DeliveryStatus, lastError: string) =>
      tx
        .update(notificationDelivery)
        .set({ status, lastError, updatedAt: now })
        .where(eq(notificationDelivery.id, row.id));

    if (row.status === 'sending') {
      // 이전 시도가 POST 를 보냈는지 알 수 없다 → 절대 다시 보내지 않는다
      await setTerminal('unknown', 'lease_expired');
      return { kind: 'lease_expired', attempts: row.attempts };
    }
    if (row.status !== 'pending') return { kind: 'noop', status: row.status };
    if (!slack.webhookUrl) {
      await setTerminal('skipped', 'webhook_unset');
      return { kind: 'skipped', attempts: row.attempts };
    }
    if (row.attempts >= slackAttemptBudget(slack.maxRetries)) {
      await setTerminal('failed', 'retries_exhausted');
      return { kind: 'retries_exhausted', attempts: row.attempts };
    }
    // 메시지를 먼저 만든다 (실패하면 롤백되어 pending 으로 남는다)
    const payload = await loadMessage(tx, alertId, slack);
    const attempt = row.attempts + 1;
    await tx
      .update(notificationDelivery)
      .set({ status: 'sending', attempts: attempt, updatedAt: now })
      .where(eq(notificationDelivery.id, row.id));
    return { kind: 'claimed', id: row.id, attempt, payload };
  });
}

/** sending 상태의 이번 시도만 갱신한다 (펜싱). 반환: 갱신했는지 */
async function fencedUpdate(
  db: DbOrTx,
  id: number,
  attempt: number,
  set: Partial<{
    status: DeliveryStatus;
    attempts: number;
    lastError: string | null;
    sentAt: Date | null;
    updatedAt: Date;
  }>,
): Promise<boolean> {
  const rows = await db
    .update(notificationDelivery)
    .set(set)
    .where(
      and(
        eq(notificationDelivery.id, id),
        eq(notificationDelivery.status, 'sending'),
        eq(notificationDelivery.attempts, attempt),
      ),
    )
    .returning({ id: notificationDelivery.id });
  return rows.length > 0;
}

/** 재시도 지연: max(Retry-After, 지수 백오프), 최대 10분 */
export function slackRetryDelayMs(attempt: number, retryAfterMs: number | null): number {
  const backoff = exponentialBackoffMs(attempt, SLACK_RETRY_BASE_MS, SLACK_RETRY_MAX_MS);
  return Math.min(SLACK_RETRY_MAX_MS, Math.max(retryAfterMs ?? 0, backoff));
}

/**
 * 알림 1건의 Slack 전송 (notify.slack 핸들러 본체).
 * 재시도할 실패는 전송 행을 pending 으로 되돌리고 RetryJobError(고정 메시지)를 던진다.
 */
export async function deliverSlackAlert(
  deps: SlackDeliveryDeps,
  alertId: number,
  ctx: SlackDeliveryContext,
): Promise<SlackDeliveryOutcome> {
  const { db, slack } = deps;
  const log = (outcome: SlackDeliveryOutcome, code: string | null, attempts: number | null) =>
    ctx.logger[outcome === 'sent' || outcome === 'noop' ? 'info' : 'warn']('slack.delivery', {
      alertId,
      outcome,
      code,
      attempts,
    });

  // 실제로 보낼 행일 때만 전송 간격을 기다린다 (상태 변경 전). 재실행·비활성은 기다리지 않는다
  const [peek] = await db
    .select({ status: notificationDelivery.status })
    .from(notificationDelivery)
    .where(
      and(
        eq(notificationDelivery.alertId, alertId),
        eq(notificationDelivery.channel, SLACK_CHANNEL),
      ),
    );
  if (peek?.status === 'pending' && slack.webhookUrl) {
    await slack.pacer.wait(ctx.signal);
  }

  const claim = await claimDelivery(db, alertId, slack, ctx.clock.now());
  switch (claim.kind) {
    case 'missing':
      ctx.logger.info('slack.delivery_missing', { alertId });
      return 'missing';
    case 'noop':
      log('noop', null, null);
      return 'noop';
    case 'lease_expired':
      log('lease_expired', 'lease_expired', claim.attempts);
      return 'lease_expired';
    case 'skipped':
      log('skipped', 'webhook_unset', claim.attempts);
      return 'skipped';
    case 'retries_exhausted':
      log('retries_exhausted', 'retries_exhausted', claim.attempts);
      return 'retries_exhausted';
    case 'claimed':
      break;
  }

  const { id, attempt, payload } = claim;
  const webhookUrl = slack.webhookUrl;
  if (ctx.signal.aborted || !webhookUrl) {
    // POST 전에 중단됨 → 보내지 않았으므로 시도를 되돌린다
    await fencedUpdate(db, id, attempt, {
      status: 'pending',
      attempts: attempt - 1,
      updatedAt: ctx.clock.now(),
    });
    throw new Error('Slack 전송 전 작업이 중단되었습니다.');
  }

  const result: SlackSendResult = await sendSlackMessage({
    fetch: slack.fetch,
    url: webhookUrl,
    payload,
    timeoutMs: slack.timeoutMs,
    signal: ctx.signal,
    now: ctx.clock.now(),
  });
  const now = ctx.clock.now();

  const finish = async (
    outcome: SlackDeliveryOutcome,
    code: string | null,
    set: Parameters<typeof fencedUpdate>[3],
  ): Promise<boolean> => {
    const ok = await fencedUpdate(db, id, attempt, { ...set, updatedAt: now });
    if (!ok) {
      ctx.logger.warn('slack.delivery_fence_lost', { alertId, outcome, code, attempts: attempt });
      return false;
    }
    log(outcome, code, attempt);
    return true;
  };

  switch (result.kind) {
    case 'sent':
      return (await finish('sent', null, { status: 'sent', sentAt: now, lastError: null }))
        ? 'sent'
        : 'fence_lost';
    case 'permanent':
      return (await finish('failed', result.code, { status: 'failed', lastError: result.code }))
        ? 'failed'
        : 'fence_lost';
    case 'ambiguous':
      return (await finish('unknown', result.code, { status: 'unknown', lastError: result.code }))
        ? 'unknown'
        : 'fence_lost';
    case 'retryable': {
      if (attempt >= slackAttemptBudget(slack.maxRetries)) {
        ctx.logger.warn('slack.delivery_last_error', { alertId, code: result.code });
        return (await finish('retries_exhausted', 'retries_exhausted', {
          status: 'failed',
          lastError: 'retries_exhausted',
        }))
          ? 'retries_exhausted'
          : 'fence_lost';
      }
      const ok = await fencedUpdate(db, id, attempt, {
        status: 'pending',
        lastError: result.code,
        updatedAt: now,
      });
      if (!ok) {
        ctx.logger.warn('slack.delivery_fence_lost', {
          alertId,
          outcome: 'retry',
          code: result.code,
          attempts: attempt,
        });
        return 'fence_lost';
      }
      const delayMs = slackRetryDelayMs(attempt, result.retryAfterMs);
      ctx.logger.warn('slack.delivery', {
        alertId,
        outcome: 'retry',
        code: result.code,
        attempts: attempt,
        retryInMs: delayMs,
      });
      // 고정 메시지 (jobs.last_error 에 URL·원문이 남지 않도록)
      throw new RetryJobError('Slack 전송 재시도 대기', delayMs);
    }
  }
}

export interface SweepResult {
  /** sending → unknown (lease_expired) */
  unknown: number;
  /** pending → failed (job_exhausted) */
  failed: number;
}

/**
 * 활성 notify.slack 작업 없이 오래 남은 전송 행 정리 (스케줄러 tick, DART halt 중에도 실행).
 * sending → unknown(lease_expired), pending → failed(job_exhausted). 활성 작업이 있는 행은 건드리지 않는다
 */
export async function sweepStaleSlackDeliveries(db: DbOrTx, now: Date): Promise<SweepResult> {
  const threshold = new Date(now.getTime() - SLACK_STALE_DELIVERY_MS);
  const res = await db.execute(sql`
    UPDATE notification_delivery d
    SET status     = CASE WHEN d.status = 'sending' THEN 'unknown' ELSE 'failed' END,
        last_error = CASE WHEN d.status = 'sending' THEN 'lease_expired' ELSE 'job_exhausted' END,
        updated_at = ${now}::timestamptz
    WHERE d.channel = ${SLACK_CHANNEL}
      AND d.status IN ('pending', 'sending')
      AND d.updated_at < ${threshold}::timestamptz
      AND NOT EXISTS (
        SELECT 1 FROM jobs j
        WHERE j.dedupe_key = 'notify.slack:' || d.alert_id::text
          AND j.status IN ('queued', 'running')
      )
    RETURNING d.status
  `);
  const result: SweepResult = { unknown: 0, failed: 0 };
  for (const row of res.rows as Array<{ status: string }>) {
    if (row.status === 'unknown') result.unknown++;
    else if (row.status === 'failed') result.failed++;
  }
  return result;
}

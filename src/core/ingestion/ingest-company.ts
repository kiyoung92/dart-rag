// 회사 1곳의 list.json 수집 + 저장 (정기 폴링과 백필이 공유).
// - 기간: bgn_de = 오늘(KST) − days, end_de = 오늘(KST) (rcept_dt 기준, ADR-016)
// - 전체 페이지 수집 → (실패해도) 모은 항목은 저장 → 회사 상태·이력 기록
// - 회사 마스터의 corp_cls 를 응답 항목으로 갱신한다 (값이 바뀐 경우만)
// - 재시도(네트워크/5xx/900, 최대 DART_MAX_RETRIES)는 OpenDART 클라이언트가 HTTP 시도 단위로 수행한다 (AC17)

import type { Db } from '../../db/client';
import { latestCorpClsByCorp, updateCorpCls } from '../master/corp-cls';
import type { OpenDartClient } from '../opendart/client';
import type { DartCallPurpose, DartListItem } from '../opendart/types';
import type { Clock } from '../shared/clock';
import { addKstDays, toCompactDate, toKstDate } from '../shared/kst';
import type { Logger } from '../shared/logger';
import { errorInfoOf, stopReasonOf, type StopReason } from './errors';
import { fetchAllListPages, PartialListError } from './fetch-list';
import { persistListItems, type AlertCreatedHook } from './persist';
import {
  countCompanyAttempts,
  markCompanyFailure,
  markCompanySuccess,
  recordCompanyRun,
  type CompanyRunStatus,
} from './run-state';

export interface IngestDeps {
  db: Db;
  client: Pick<OpenDartClient, 'listFilings'>;
  clock: Clock;
  logger: Logger;
  signal?: AbortSignal;
  onAlertCreated?: AlertCreatedHook;
}

export interface IngestCompanyInput {
  corpCode: string;
  pollRunId: number;
  /** 조회 기간 (오늘 포함 이전 days 일) */
  days: number;
  pageCount: number;
  purpose: Extract<DartCallPurpose, 'poll' | 'backfill'>;
  isBackfill: boolean;
}

export interface IngestCompanyResult {
  status: CompanyRunStatus;
  pages: number;
  itemsSeen: number;
  itemsNew: number;
  alerts: number;
  /** 실행 전체를 멈춰야 하는 사유 (halt, 소프트 상한, 취소) */
  stopReason: StopReason | null;
  errorClass: string | null;
  dartStatus: string | null;
  /** 원래 오류 (stopReason 이 없고 실패한 경우 호출자가 재시도 판단에 사용) */
  error: unknown;
}

/** 조회 기간 계산 (KST 날짜, OpenDART 형식) */
export function listWindow(now: Date, days: number): { bgnDe: string; endDe: string } {
  const today = toKstDate(now);
  return { bgnDe: toCompactDate(addKstDays(today, -days)), endDe: toCompactDate(today) };
}

export async function ingestCompany(
  deps: IngestDeps,
  input: IngestCompanyInput,
): Promise<IngestCompanyResult> {
  const { db, clock, logger } = deps;
  const startedAt = clock.now();
  const { bgnDe, endDe } = listWindow(startedAt, input.days);

  let items: DartListItem[] = [];
  let pages = 0;
  let lastStatus: string | null = null;
  let failure: unknown = null;
  try {
    const res = await fetchAllListPages({
      client: deps.client,
      corpCode: input.corpCode,
      bgnDe,
      endDe,
      pageCount: input.pageCount,
      purpose: input.purpose,
      signal: deps.signal,
    });
    items = res.items;
    pages = res.pages;
    lastStatus = res.status;
  } catch (err) {
    if (err instanceof PartialListError) {
      items = err.partial.items;
      pages = err.partial.pages;
      failure = err.cause;
    } else {
      failure = err;
    }
  }

  // 실패했더라도 이미 받은 항목은 저장한다 (멱등)
  const persisted = await persistListItems(db, items, {
    now: clock.now(),
    pollRunId: input.pollRunId,
    isBackfill: input.isBackfill,
    onAlertCreated: deps.onAlertCreated,
  });
  if (persisted.invalid > 0) {
    logger.warn('ingest.invalid_items', { corpCode: input.corpCode, count: persisted.invalid });
  }
  const clsUpdated = await updateCorpCls(db, latestCorpClsByCorp(items));
  if (clsUpdated > 0) logger.info('ingest.corp_cls_updated', { count: clsUpdated });

  const finishedAt = clock.now();
  const attempts = await countCompanyAttempts(db, input.corpCode, input.purpose, startedAt);
  const stopReason = failure === null ? null : stopReasonOf(failure);
  const info = failure === null ? null : errorInfoOf(failure);

  let status: CompanyRunStatus;
  if (failure === null) status = 'success';
  else if (stopReason === 'soft_cap') status = 'paused_cap';
  else if (stopReason !== null) status = 'halted';
  else status = 'failed';

  if (status === 'success') {
    await markCompanySuccess(db, input.corpCode, finishedAt, lastStatus);
  } else if (stopReason !== 'aborted' && stopReason !== 'soft_cap') {
    // 가드 거부(halt)·HTTP 실패는 회사 상태에 남긴다. 취소·소프트 상한은 회사 문제가 아니므로 남기지 않는다
    await markCompanyFailure(
      db,
      input.corpCode,
      finishedAt,
      info?.errorClass ?? 'internal_error',
      info?.dartStatus ?? null,
    );
  }
  await recordCompanyRun(db, {
    pollRunId: input.pollRunId,
    corpCode: input.corpCode,
    status,
    pages,
    itemsSeen: persisted.seen,
    itemsNew: persisted.inserted,
    attempts,
    errorClass: info?.errorClass ?? null,
    dartStatus: info?.dartStatus ?? lastStatus,
    startedAt,
    finishedAt,
  });

  logger[status === 'success' ? 'info' : 'warn']('ingest.company_done', {
    corpCode: input.corpCode,
    purpose: input.purpose,
    status,
    pages,
    itemsSeen: persisted.seen,
    itemsNew: persisted.inserted,
    alerts: persisted.alerts,
    attempts,
    errorClass: info?.errorClass,
    dartStatus: info?.dartStatus ?? lastStatus ?? undefined,
  });

  return {
    status,
    pages,
    itemsSeen: persisted.seen,
    itemsNew: persisted.inserted,
    alerts: persisted.alerts,
    stopReason,
    errorClass: info?.errorClass ?? null,
    dartStatus: info?.dartStatus ?? lastStatus,
    error: failure,
  };
}

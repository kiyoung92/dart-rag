// 워커 큐 핸들러 레지스트리.
// M1: master.sync (회사 마스터 동기화) 만 등록한다.
// backfill.company 는 의도적으로 등록하지 않는다: 실행기는 핸들러가 있는 큐만 클레임하므로
// 워크스페이스 변경이 등록한 백필 작업은 M2 의 실제 핸들러가 들어올 때까지 queued 로 남는다.
// M2–M4 에서 backfill.company, poll.run, document.fetch, notify.slack, summary.generate 가 추가된다.

import type { HandlerRegistry, JobHandler } from '../core/jobs/runner';
import { NonRetryableJobError } from '../core/jobs/runner';
import { runMasterSync } from '../core/master/sync';
import type { OpenDartClient } from '../core/opendart/client';
import { DartError } from '../core/opendart/types';
import type { Db } from '../db/client';

export interface HandlerDeps {
  db: Db;
  client: OpenDartClient;
}

/** 재시도해도 소용없는 OpenDART 오류(halt, 요청 오류 등)는 즉시 실패로 돌린다 */
function toJobError(err: unknown): unknown {
  if (err instanceof DartError && !err.retryable) {
    return new NonRetryableJobError(`${err.errorClass}: ${err.message}`, { cause: err });
  }
  return err;
}

export function createMasterSyncHandler(deps: HandlerDeps): JobHandler<'master.sync'> {
  return async ({ clock, logger, signal }) => {
    try {
      await runMasterSync({ db: deps.db, client: deps.client, clock, logger, signal });
    } catch (err) {
      throw toJobError(err);
    }
  };
}

export function createHandlers(deps: HandlerDeps): HandlerRegistry {
  return {
    'master.sync': createMasterSyncHandler(deps),
  };
}

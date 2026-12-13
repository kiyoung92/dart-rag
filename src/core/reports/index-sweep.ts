// 사업보고서 색인 스윕 (스케줄러 tick, P2-M2). DART halt 와 무관하게 실행한다 (색인은 OpenDART 를 부르지 않는다).
// REPORT_INDEX_ENABLED=false 면 호출하지 않는다.
// 순서는 중단 → 죽은 queued → 모델·청커 변경 → 재등록이다 (P2-M5 R2-1: 변경을 죽은 queued 앞에 두면 모델이 바뀐
// ready 보고서가 queued 로 바뀐 직후 예전 dead 작업 때문에 같은 tick 에서 failed 가 됐다).
//   1) 중단: 활성 report.index 작업 없이 indexing 으로 남은 현재 보고서 → failed(index_interrupted).
//      양보·재시도 대기 중인 작업은 queued 상태로 활성이라 건드리지 않는다.
//   2) 죽은 queued: 활성 작업 없이 queued 인데 마지막 report.index 작업(dedupe 키 기준 최신 종료 작업)이 dead 인
//      현재 보고서도 failed(index_interrupted) 로 바꾼다 (준비 단계가 계속 실패해 재등록 → dead 가 반복되며 실패가
//      숨는 것을 막는다, S12). 최대 REPORT_INDEX_SWEEP_LIMIT 건, jobs_dedupe_key_terminal_idx 로 최신 종료 작업을 찾는다.
//      그 dead 작업이 보고서가 마지막으로 queued 가 된 뒤(finished_at >= report.updated_at)에 끝났을 때만 본다:
//      queued 로 바꾸는 모든 경로(3)의 변경, 원문 재추출 무효화, 관리자 재색인, 대체 정리, 검증 실패 되돌리기)가
//      updated_at 을 갱신하므로, 3) 이 50건을 넘겨 다음 tick 으로 밀린 보고서가 예전 dead 작업 때문에 실패하지 않는다
//      (P2-M5 리뷰 F3). 준비 단계 실패는 트랜잭션이 되돌려 updated_at 이 그대로라 dead 가 더 나중이므로 계속 잡힌다.
//      다른 이유로 updated_at 만 바뀌면 그 dead 작업은 무시되고 4) 가 한 번 더 등록한다 (실패가 한 주기 늦어질 뿐)
//   3) 모델·청커 변경: 현재 ready 보고서의 embed_model 이 설정 모델과 다르거나 chunker_version 이 CHUNKER_VERSION 과
//      다르면 queued 로 되돌린다. 모델만 바뀌면 청크는 그대로 두고 임베딩만 제자리에서 다시 만들고
//      (P2-M3 은 질문을 설정 모델로 임베딩하므로 다른 모델 벡터는 쓸 수 없다), 청커 버전이 다르면 준비 단계가 청크를 다시 만든다.
//      4) 보다 앞이므로 같은 tick 에 등록되고, 다음 tick 에는 활성 작업이 있어 2) 가 건너뛴다
//   4) 재등록: 활성 작업 없는 현재 queued 보고서(최대 REPORT_INDEX_SWEEP_LIMIT 건)에 report.index 등록
//      (업그레이드 직후 P2-M1 이 남긴 queued, 3)의 모델 변경, 색인을 다시 켠 경우)
// 모든 등록은 dedupe 키 report-index:{reportId} 로 중복이 막힌다.

import { sql } from 'drizzle-orm';
import type { DbOrTx } from '../../db/client';
import { enqueueJob } from '../jobs/queues';
import { CHUNKER_VERSION } from './chunk';
import type { Logger } from '../shared/logger';

/** tick 1회 최대 재등록 수 */
export const REPORT_INDEX_SWEEP_LIMIT = 50;

export interface ReportIndexSweepResult {
  modelChanged: number;
  interrupted: number;
  requeued: number;
}

/** 활성(queued/running) report.index 작업이 없다는 조건 (report 별칭 r) */
const NO_ACTIVE_JOB = sql`NOT EXISTS (
  SELECT 1 FROM jobs j
  WHERE j.dedupe_key = 'report-index:' || r.id::text AND j.status IN ('queued', 'running')
)`;

export async function sweepReportIndex(
  db: DbOrTx,
  now: Date,
  cfg: { embedModel: string },
  logger?: Logger,
): Promise<ReportIndexSweepResult> {
  const interrupted = await db.execute(sql`
    UPDATE report r SET index_status = 'failed', error_code = 'index_interrupted', embed_model = NULL,
        updated_at = ${now}
    WHERE r.is_current AND r.index_status = 'indexing' AND ${NO_ACTIVE_JOB}
    RETURNING r.id
  `);
  const deadQueued = await db.execute(sql`
    UPDATE report SET index_status = 'failed', error_code = 'index_interrupted', embed_model = NULL,
        updated_at = ${now}
    WHERE id IN (
      SELECT r.id FROM report r
      WHERE r.is_current AND r.index_status = 'queued' AND ${NO_ACTIVE_JOB}
        AND EXISTS (
          SELECT 1 FROM (
            SELECT j.status, j.finished_at FROM jobs j
            WHERE j.dedupe_key = 'report-index:' || r.id::text
              AND j.status IN ('succeeded', 'failed', 'dead')
            ORDER BY j.id DESC
            LIMIT 1
          ) t
          WHERE t.status = 'dead' AND t.finished_at >= r.updated_at
        )
      ORDER BY r.id
      LIMIT ${REPORT_INDEX_SWEEP_LIMIT}
    )
    RETURNING id
  `);
  const changed = await db.execute(sql`
    UPDATE report r SET index_status = 'queued', updated_at = ${now}
    WHERE r.is_current AND r.index_status = 'ready'
      AND (r.embed_model IS DISTINCT FROM ${cfg.embedModel}
           OR r.chunker_version IS DISTINCT FROM ${CHUNKER_VERSION})
    RETURNING r.id
  `);
  const due = await db.execute(sql`
    SELECT r.id FROM report r
    WHERE r.is_current AND r.index_status = 'queued' AND ${NO_ACTIVE_JOB}
    ORDER BY r.id
    LIMIT ${REPORT_INDEX_SWEEP_LIMIT}
  `);
  let requeued = 0;
  for (const row of due.rows as Array<{ id: number | string }>) {
    const res = await enqueueJob(db, 'report.index', { reportId: Number(row.id) }, { now });
    if (!res.deduped) requeued += 1;
  }
  const result: ReportIndexSweepResult = {
    modelChanged: changed.rows.length,
    interrupted: interrupted.rows.length + deadQueued.rows.length,
    requeued,
  };
  if (result.modelChanged > 0 || result.interrupted > 0 || result.requeued > 0) {
    logger?.info('scheduler.report_index_swept', { ...result });
  }
  return result;
}

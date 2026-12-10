// 관리자 사업보고서 운영 작업 (웹 프로세스의 DB 쓰기, 관리자 Route Handler 전용 — P2-M2, P2-19).
// - 재색인: 색인에 실패한(failed) 현재 버전 보고서를 queued 로 되돌리고 report.index 를 등록한다.
//   원문이 fetched 여야 한다. 이미 만든 청크·임베딩은 남겨 두고 작업이 이어서 처리한다.
//   ready·waiting_source·대체된 보고서·원문이 없는 보고서는 재색인 대상이 아니다
//   (ready 는 임베딩 모델이 바뀔 때만 스윕이 다시 임베딩한다).
// - 실제 변경 1건마다 같은 트랜잭션에서 감사 기록 1행을 남긴다 (ADR-034). 거부(404·409)는 아무것도 쓰지 않는다.
// - 웹은 임베딩·OpenDART 를 호출하지 않는다 (작업 등록만, 실행은 워커).
// UI 코드는 이 모듈을 import 할 수 없다 (ESLint UI 경계).

import 'server-only';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { recordAdminAudit } from '@/core/audit/admin-audit';
import { enqueueJob, reportIndexDedupeKey } from '@/core/jobs/queues';
import type { DbOrTx } from '@/db/client';

/** 보고서 ID 경로 파라미터 (1 이상 정수, 최대 16자리이며 Number.MAX_SAFE_INTEGER 이하) */
export const reportIdParamSchema = z
  .string()
  .regex(/^[1-9][0-9]{0,15}$/, '보고서 ID 는 1 이상의 정수입니다.')
  .transform((v) => Number(v))
  .refine((n) => Number.isSafeInteger(n), '보고서 ID 가 너무 큽니다.');

export type ReportReindexResult =
  | { kind: 'enqueued'; jobId: number }
  | { kind: 'not_found' }
  | { kind: 'already_indexing' }
  | { kind: 'not_retryable' };

/** 롤백용 내부 표식 (dedupe 경합 시 트랜잭션을 되돌린다) */
class ReindexDedupedError extends Error {
  constructor() {
    super('report.index deduped');
    this.name = 'ReindexDedupedError';
  }
}

/**
 * 재색인 등록. 보고서 행을 FOR UPDATE 로 잠가 워커의 상태 갱신과 직렬화한다.
 * 판정 순서: 없음 → not_found, 색인 대기·진행 중(또는 활성 작업) → already_indexing,
 * ready·waiting_source·대체됨·원문 미수집 → not_retryable, 그 밖(failed) → queued + 작업 + 감사 기록
 */
export async function enqueueReportReindex(
  db: DbOrTx,
  now: Date,
  actor: string,
  reportId: number,
): Promise<ReportReindexResult> {
  try {
    return await db.transaction(async (tx) => {
      const res = await tx.execute(sql`
        SELECT r.id, r.rcept_no, r.is_current, r.index_status, r.error_code, d.status AS doc_status
        FROM report r
        JOIN filing_document d ON d.rcept_no = r.rcept_no
        WHERE r.id = ${reportId}
        FOR UPDATE OF r
      `);
      const row = res.rows[0] as
        | {
            rcept_no: string;
            is_current: boolean;
            index_status: string;
            error_code: string | null;
            doc_status: string;
          }
        | undefined;
      if (!row) return { kind: 'not_found' } as const;

      if (row.index_status === 'queued' || row.index_status === 'indexing') {
        return { kind: 'already_indexing' } as const;
      }
      const active = await tx.execute(sql`
        SELECT 1 FROM jobs
        WHERE dedupe_key = ${reportIndexDedupeKey(reportId)} AND status IN ('queued', 'running')
        LIMIT 1
      `);
      if (active.rows.length > 0) return { kind: 'already_indexing' } as const;

      if (row.index_status !== 'failed' || !row.is_current || row.doc_status !== 'fetched') {
        return { kind: 'not_retryable' } as const;
      }

      await tx.execute(sql`
        UPDATE report SET index_status = 'queued', error_code = NULL, updated_at = ${now}
        WHERE id = ${reportId}
      `);
      const enq = await enqueueJob(tx, 'report.index', { reportId }, { now });
      // 위 확인과 등록 사이에 다른 등록이 끼어든 경우: 되돌리고 already_indexing
      if (enq.deduped || enq.id === null) throw new ReindexDedupedError();
      await recordAdminAudit(tx, {
        occurredAt: now,
        actor,
        action: 'report.reindex',
        target: row.rcept_no,
        detail: { reportId, from: row.error_code, jobId: enq.id },
      });
      return { kind: 'enqueued', jobId: enq.id } as const;
    });
  } catch (err) {
    if (err instanceof ReindexDedupedError) return { kind: 'already_indexing' };
    throw err;
  }
}

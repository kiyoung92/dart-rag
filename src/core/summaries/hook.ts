// 새 알림의 요약 아웃박스 훅 (poll.run 의 알림 INSERT 와 같은 트랜잭션, M5-1/M5-2).
// - 실제 적용 중인 제공자(DB > env)가 none 이면 filing_summary(disabled, completed_at) 만 남긴다 (원문 수집·작업 없음)
// - 그 밖에는 filing_summary(queued) + filing_document(pending) + document.fetch 작업
//   (dedupe document:{rceptNo}, max_attempts = documentFetchMaxAttempts(014 일정))
// - DB 쓰기만 한다. 실패하면 공시·알림이 함께 롤백되고 다음 폴링이 다시 처리한다
// - 백필은 알림을 만들지 않으므로 호출되지 않는다. M5 이전 알림에는 요약 행이 생기지 않는다 (P3)

import { filingDocument } from '../../db/schema/documents';
import { filingSummary } from '../../db/schema/summaries';
import type { AlertCreatedHook } from '../ingestion/persist';
import { enqueueJob } from '../jobs/queues';
import { readEffectiveProvider, type EnvLlmProvider } from '../llm-settings/repository';

export interface SummaryHookOptions {
  /** env LLM_PROVIDER (DB 설정이 없을 때) */
  envProvider: EnvLlmProvider;
  /** document.fetch 작업의 max_attempts (documentFetchMaxAttempts) */
  documentFetchMaxAttempts: number;
}

export function createSummaryOutboxHook(options: SummaryHookOptions): AlertCreatedHook {
  return async (tx, created) => {
    const now = created.createdAt;
    const rceptNo = created.rceptNo;
    const effective = await readEffectiveProvider(tx, options.envProvider);
    if (effective.provider === 'none') {
      await tx
        .insert(filingSummary)
        .values({ rceptNo, status: 'disabled', createdAt: now, completedAt: now })
        .onConflictDoNothing({ target: filingSummary.rceptNo });
      return;
    }
    await tx
      .insert(filingSummary)
      .values({ rceptNo, status: 'queued', createdAt: now })
      .onConflictDoNothing({ target: filingSummary.rceptNo });
    await tx
      .insert(filingDocument)
      .values({ rceptNo, status: 'pending', createdAt: now, updatedAt: now })
      .onConflictDoNothing({ target: filingDocument.rceptNo });
    await enqueueJob(
      tx,
      'document.fetch',
      { rceptNo },
      { now, maxAttempts: options.documentFetchMaxAttempts },
    );
  };
}

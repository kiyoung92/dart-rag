// 큐별 페이로드 계약 (외부 워커와 공유되는 문서 역할도 겸한다).
// 각 큐: 페이로드 zod 스키마, 기본 max_attempts, 기본 dedupe_key 규칙, 실행 레인.
//
// 레인
//   - dart (동시성 1): OpenDART 를 호출하는 모든 작업. 호출을 직렬화해 halt/한도 판단을 단순화한다.
//   - side (동시성 WORKER_SIDE_CONCURRENCY): Slack 전송, LLM 설정 작업(모델 목록 새로고침·연결 테스트).
//   - llm (동시성 1, M5·P2-M2·P2-M3): 사업보고서 질의 응답(질문 임베딩 + 생성), 요약 생성, 사업보고서 색인(임베딩).
//     워커 프로세스당 한 번에 1건만 실행해 로컬 모델을 중복 로드하지 않고 Slack 전송 슬롯을 점유하지 않는다.
//     알림 커밋 이후 별도 레인에서 실행되므로 요약이 알림을 막지 않는다 (AC19).
//     우선순위(D10): 질의 응답(qa.answer, 20) > 요약(summary.generate, 10) > 색인(report.index, 0).
//     색인은 64청크 단위마다 양보(YIELD_JOB)하므로 요약·응답이 한 단위 이상 기다리지 않는다.
//   - fin.bulk_load (dart 레인, P3-M1): 재무 주요계정 일괄 적재. ADR-090: Python 워커 없음.
//     TS 워커는 핸들러가 등록된 큐만 클레임한다 (접두사로 거르지 않는다, runner.ts queuesForLane).
//   - fin.fetch_full (dart 레인, P3-M3): 회사 1곳의 전체 재무제표 조회. dedupe 키로 회사당 활성 작업 최대 1건.
//   - ownership.refresh (dart 레인, P4-M1): 관심 회사 1곳의 지분·주주 데이터 조회. dedupe 키로 회사당 활성 작업 최대 1건.

import { z } from 'zod';
import type { DbOrTx } from '../../db/client';
import { finFetchFullDedupeKey } from '../../lib/fin-full';
import { LLM_PROVIDER_IDS, type LlmProviderId } from '../../lib/llm-settings';
import { ownershipRefreshDedupeKey } from '../../lib/ownership';
import { enqueue, type EnqueueOptions, type EnqueueResult } from './queue';

const corpCode = z.string().regex(/^\d{8}$/, 'corp_code 는 8자리 숫자');
const rceptNo = z.string().regex(/^\d{14}$/, 'rcept_no 는 14자리 숫자');

export const queuePayloadSchemas = {
  /** 회사 마스터(corpCode.xml) 동기화 */
  'master.sync': z.object({
    reason: z.enum(['scheduled', 'manual', 'empty']).default('scheduled'),
  }),
  /** 시장 구분(corp_cls) 일괄 갱신: list.json 시장 전체 + company.json (M2) */
  'master.market_sync': z.object({
    reason: z.enum(['scheduled', 'manual', 'after_master_sync']).default('scheduled'),
  }),
  /** 정기/수동 폴링 1회 */
  'poll.run': z.object({
    kind: z.enum(['scheduled', 'manual']),
    /** 스케줄 슬롯 시작 시각 (ISO 8601, UTC). 수동 실행은 생략 */
    slotStart: z.iso.datetime().optional(),
  }),
  /** 멤버 추가/재추가 시 90일 백필 (알림 생성 안 함, AC4) */
  'backfill.company': z.object({
    corpCode,
    memberId: z.number().int().positive(),
  }),
  /** 공시 원문 ZIP 수집 및 문단 추출 */
  'document.fetch': z.object({
    rceptNo,
  }),
  /** 사업보고서(A001) 탐색과 색인 대상 등록 (P2-M1). 스케줄러 스윕이 회사별로 등록한다 */
  'report.discover': z.object({
    corpCode,
  }),
  /** Slack 알림 전송 (at-most-once 는 notification_delivery 상태로 보장, AC33) */
  'notify.slack': z.object({
    alertId: z.number().int().positive(),
  }),
  /** 사업보고서 청크·임베딩 색인 (P2-M2). 단위(64청크)마다 양보하며 같은 작업이 이어서 실행된다 */
  'report.index': z.object({
    reportId: z.number().int().positive(),
  }),
  /** 재무 주요계정 일괄 적재 (P3-M1). 스케줄러가 주기적으로, 관리자가 수동으로('manual' → 최근 2개 연도 즉시 갱신) 등록한다 */
  'fin.bulk_load': z.object({
    reason: z.enum(['scheduled', 'manual']).default('scheduled'),
    // 수동 요청 시각 (관리자 라우트가 넣는다). 이 시각 이후에 완료한 기간은 강제 갱신하지 않는다.
    // 선택값: 이 필드가 없는 기존 대기 작업도 그대로 처리한다
    requestedAt: z.iso.datetime().optional(),
  }),
  /**
   * 회사 1곳의 전체 재무제표 조회 (P3-M3). 스케줄러 스윕(관심 회사, 'scheduled')과 관리자 버튼('manual' → 대상 창 전체 다시 조회)이 등록한다
   */
  'fin.fetch_full': z.object({
    corpCode,
    reason: z.enum(['scheduled', 'manual']).default('scheduled'),
    // 수동 요청 시각 (관리자 라우트가 넣는다). 이 시각 이후에 시도한 항목은 양보 후 재실행에서 다시 하지 않는다
    requestedAt: z.iso.datetime().optional(),
  }),
  /**
   * 관심 회사 1곳의 지분·주주 데이터 조회 (P4-M1). 스케줄러 스윕('scheduled': 첫 조회·재시도·주간 갱신·새 관련 공시)과
   * 관리자 갱신('manual' → 대상 항목 전체 다시 조회)이 등록한다
   */
  'ownership.refresh': z.object({
    corpCode,
    reason: z.enum(['scheduled', 'manual']).default('scheduled'),
    // 수동 요청 시각 (관리자 라우트가 넣는다). 이 시각 이후에 시도한 항목은 양보 후 재실행에서 다시 하지 않는다
    requestedAt: z.iso.datetime().optional(),
  }),
  /** 사업보고서 질문 답변 생성 (P2-M3, 질문당 LLM 호출 최대 1회, 자동 재시도 없음) */
  'qa.answer': z.object({
    questionId: z.number().int().positive(),
  }),
  /** LLM 요약 생성 (rcept_no 당 최대 1회 호출, AC22) */
  'summary.generate': z.object({
    rceptNo,
  }),
  /** Ollama 모델 목록 새로고침 (M3). 페이로드에 비밀값을 담지 않는다 */
  'llm.models_refresh': z.object({
    reason: z.enum(['manual']).default('manual'),
  }),
  /** LLM 제공자 연결 테스트 (M3). 페이로드는 제공자 이름뿐 — API 키는 워커가 DB/env 에서 읽는다 */
  'llm.connection_test': z.object({
    provider: z.enum(LLM_PROVIDER_IDS),
  }),
} as const;

export type QueueName = keyof typeof queuePayloadSchemas;
export type QueuePayload<Q extends QueueName> = z.infer<(typeof queuePayloadSchemas)[Q]>;
/** 등록 시 입력 타입 (기본값이 있는 필드는 생략 가능) */
export type QueuePayloadInput<Q extends QueueName> = z.input<(typeof queuePayloadSchemas)[Q]>;

export const QUEUE_NAMES = Object.keys(queuePayloadSchemas) as QueueName[];

export type LaneName = 'dart' | 'side' | 'llm';

export interface QueueDefinition<Q extends QueueName> {
  lane: LaneName;
  maxAttempts: number;
  /** 리스 길이 (핸들러는 이보다 오래 걸리면 heartbeat 로 연장된다) */
  leaseMs: number;
  /** 재시도 백오프 기본값 (attempt 는 1부터) */
  backoffBaseMs: number;
  backoffMaxMs: number;
  /** 활성 작업 중복 방지 키. null 이면 중복 허용 */
  dedupeKey: (payload: QueuePayload<Q>) => string | null;
  /** 기본 우선순위 (클수록 먼저 클레임). 생략 시 0 */
  priority?: number;
}

const MIN = 60_000;

/** LLM 설정 작업의 dedupe 키 (웹 읽기 모델이 진행 중 작업을 찾을 때도 쓴다) */
export const LLM_MODELS_REFRESH_DEDUPE_KEY = 'llm.models_refresh';
export function llmConnectionTestDedupeKey(provider: LlmProviderId): string {
  return `llm.connection_test:${provider}`;
}

/** 사업보고서 탐색·보고서 원문 수집 작업의 dart 레인 우선순위 (P2-M1) */
export const REPORT_JOB_PRIORITY = -5;

/** report.discover 의 dedupe 키 (스케줄러 스윕이 활성 작업을 찾을 때도 쓴다) */
export function reportDiscoverDedupeKey(corpCode: string): string {
  return `report-discover:${corpCode}`;
}

/** report.index 의 dedupe 키 (persistExtraction·스윕·관리자 재색인이 활성 작업을 찾을 때도 쓴다) */
export function reportIndexDedupeKey(reportId: number): string {
  return `report-index:${reportId}`;
}

/** qa.answer 의 dedupe 키 (Q&A 스윕이 활성 작업을 찾을 때도 쓴다) */
export function qaAnswerDedupeKey(questionId: number): string {
  return `qa-answer:${questionId}`;
}

/** fin.bulk_load 의 dedupe 키 (활성 작업 최대 1건, P3-19). 관리자 라우트·상태 쿼리도 쓴다 */
export const FIN_BULK_LOAD_DEDUPE_KEY = 'fin.bulk_load';

/** fin.fetch_full 의 dedupe 키 (회사당 활성 작업 최대 1건). 정의는 웹과 공유하는 src/lib/fin-full.ts */
export { finFetchFullDedupeKey };

/** ownership.refresh 의 dedupe 키 (회사당 활성 작업 최대 1건). 정의는 웹과 공유하는 src/lib/ownership.ts */
export { ownershipRefreshDedupeKey };

/** llm 레인 우선순위 (D10): 질의 응답 > 요약 > 색인 */
export const SUMMARY_GENERATE_PRIORITY = 10;
export const REPORT_INDEX_PRIORITY = 0;
/** qa.answer (P2-M3). 대기 중인 요약·색인 단위보다 먼저 클레임된다 */
export const QA_ANSWER_PRIORITY = 20;

export const queueDefinitions: { [Q in QueueName]: QueueDefinition<Q> } = {
  'master.sync': {
    lane: 'dart',
    maxAttempts: 3,
    leaseMs: 10 * MIN,
    backoffBaseMs: 5 * MIN,
    backoffMaxMs: 60 * MIN,
    dedupeKey: () => 'master.sync',
  },
  'master.market_sync': {
    lane: 'dart',
    // 실패해도 스케줄러가 다음 주기(또는 재시도 간격 후)에 다시 등록하므로 큐 재시도는 하지 않는다
    maxAttempts: 1,
    leaseMs: 10 * MIN,
    backoffBaseMs: 5 * MIN,
    backoffMaxMs: 60 * MIN,
    dedupeKey: () => 'master.market_sync',
    // 같은 dart 레인에서 정기 폴링이 먼저 클레임되도록 낮은 우선순위
    priority: -10,
  },
  'poll.run': {
    lane: 'dart',
    // 폴링은 다음 슬롯이 곧 다시 실행되므로 재시도하지 않는다 (회사별 재시도는 클라이언트 내부에서 처리)
    maxAttempts: 1,
    leaseMs: 10 * MIN,
    backoffBaseMs: MIN,
    backoffMaxMs: 10 * MIN,
    dedupeKey: () => 'poll',
    // 정기 폴링이 백필·시장 구분 갱신보다 먼저 클레임되도록 (알림 지연 최소화)
    priority: 10,
  },
  'backfill.company': {
    lane: 'dart',
    maxAttempts: 5,
    leaseMs: 10 * MIN,
    backoffBaseMs: 5 * MIN,
    backoffMaxMs: 6 * 60 * MIN,
    // 멤버 단위로 중복 제거 (같은 회사라도 다른 멤버의 백필은 별도 작업)
    dedupeKey: (p) => `backfill:${p.memberId}`,
  },
  'document.fetch': {
    lane: 'dart',
    // 014(원문 없음) 지연 재시도는 같은 작업이 RetryJobError(DOCUMENT_NOT_FOUND_RETRY_MIN 일정)로 다시 대기한다.
    // 등록하는 쪽(알림 훅·스케줄러 재등록)은 항상 documentFetchMaxAttempts(일정)로 max_attempts 를 덮어쓴다.
    // 아래 값은 덮어쓰지 않은 등록에 대한 안전한 기본값이다
    maxAttempts: 5,
    leaseMs: 5 * MIN,
    backoffBaseMs: 5 * MIN,
    backoffMaxMs: 4 * 60 * MIN,
    dedupeKey: (p) => `document:${p.rceptNo}`,
    // 정기 폴링(10) 다음, 백필(0)·시장 구분 갱신(-10)보다 먼저 (요약이 백필에 밀리지 않도록)
    priority: 5,
  },
  'report.discover': {
    lane: 'dart',
    // 실패해도 스케줄러 스윕이 재시도 간격(연속 실패 수 기준) 후 다시 등록하므로 큐 재시도는 하지 않는다
    maxAttempts: 1,
    leaseMs: 5 * MIN,
    backoffBaseMs: 5 * MIN,
    backoffMaxMs: 60 * MIN,
    dedupeKey: (p) => reportDiscoverDedupeKey(p.corpCode),
    // 정기 폴링(10)·이벤트 원문(5)·백필(0) 다음, 시장 구분 갱신(-10)보다 먼저.
    // 보고서 원문 document.fetch 도 같은 값(REPORT_JOB_PRIORITY)으로 등록한다
    priority: REPORT_JOB_PRIORITY,
  },
  'fin.bulk_load': {
    lane: 'dart',
    // 실패·중단해도 스케줄러가 재시도 간격(30분)·다음 KST 날짜·halt 만료 후 커서부터 다시 등록하므로 큐 재시도는 하지 않는다
    maxAttempts: 1,
    // 실행이 길어지면 heartbeat 가 리스를 연장한다
    leaseMs: 10 * MIN,
    backoffBaseMs: 5 * MIN,
    backoffMaxMs: 60 * MIN,
    dedupeKey: () => FIN_BULK_LOAD_DEDUPE_KEY,
    // 시장 구분 갱신과 같이 가장 낮다: 폴링(10)·원문(5)·백필(0)·보고서(-5)가 먼저 클레임된다
    priority: -10,
  },
  'fin.fetch_full': {
    lane: 'dart',
    // 실패한 항목은 스케줄러 스윕이 재시도 간격 후 다시 등록하므로 큐 재시도는 하지 않는다
    maxAttempts: 1,
    // 항목 최대 10개. 실행이 길어지면 heartbeat 가 리스를 연장한다
    leaseMs: 10 * MIN,
    backoffBaseMs: 5 * MIN,
    backoffMaxMs: 60 * MIN,
    dedupeKey: (p) => finFetchFullDedupeKey(p.corpCode),
    // 주요계정 일괄 적재·시장 구분 갱신과 같이 가장 낮다: 폴링(10)·원문(5)·백필(0)·보고서(-5)가 먼저 클레임된다
    priority: -10,
  },
  'ownership.refresh': {
    lane: 'dart',
    // 실패한 항목은 스케줄러 스윕이 재시도 간격 후 다시 등록하므로 큐 재시도는 하지 않는다
    maxAttempts: 1,
    // 항목 최대 15개 + 목록 페이지 최대 10개. 실행이 길어지면 heartbeat 가 리스를 연장한다
    leaseMs: 10 * MIN,
    backoffBaseMs: 5 * MIN,
    backoffMaxMs: 60 * MIN,
    dedupeKey: (p) => ownershipRefreshDedupeKey(p.corpCode),
    // 전체 재무제표 조회와 같이 가장 낮다: 폴링(10)·원문(5)·백필(0)·보고서(-5)가 먼저 클레임된다
    priority: -10,
  },
  'notify.slack': {
    lane: 'side',
    // Slack 재시도 판단(최대 SLACK_MAX_RETRIES)은 notification_delivery 상태 기계가 한다
    maxAttempts: 4,
    leaseMs: 2 * MIN,
    backoffBaseMs: 30_000,
    backoffMaxMs: 10 * MIN,
    dedupeKey: (p) => `notify.slack:${p.alertId}`,
  },
  'qa.answer': {
    lane: 'llm',
    // P2-18: 숨은 재시도 없음 (질문당 LLM 호출 최대 1회). 실패한 질문은 관리자가 다시 질문한다
    maxAttempts: 1,
    // 임베딩 + 생성(LLM_TIMEOUT_MS). heartbeat 가 리스를 연장한다
    leaseMs: 5 * MIN,
    backoffBaseMs: MIN,
    backoffMaxMs: 10 * MIN,
    dedupeKey: (p) => qaAnswerDedupeKey(p.questionId),
    priority: QA_ANSWER_PRIORITY,
  },
  'summary.generate': {
    lane: 'llm',
    // AC22: LLM 호출은 rcept_no 당 최대 1회 → 큐 재시도 없음
    maxAttempts: 1,
    leaseMs: 5 * MIN,
    backoffBaseMs: MIN,
    backoffMaxMs: 10 * MIN,
    dedupeKey: (p) => `summary:${p.rceptNo}`,
    // D10: 색인(0)보다 먼저. 업그레이드 전에 대기 중이던 행은 0 으로 남는다
    priority: SUMMARY_GENERATE_PRIORITY,
  },
  'report.index': {
    lane: 'llm',
    // 재시도 가능한 임베딩 실패(연결·시간 초과·5xx)만 큐 재시도한다. 양보는 max_attempts 를 1씩 올려 예산을 쓰지 않는다
    maxAttempts: 3,
    leaseMs: 5 * MIN,
    backoffBaseMs: MIN,
    backoffMaxMs: 10 * MIN,
    dedupeKey: (p) => reportIndexDedupeKey(p.reportId),
    priority: REPORT_INDEX_PRIORITY,
  },
  'llm.models_refresh': {
    lane: 'side',
    // 관리자가 다시 누르면 되므로 큐 재시도는 하지 않는다
    maxAttempts: 1,
    // 최악의 경우 /api/tags + /api/show 최대 50회(각 10초) ≈ 8.5분이므로 리스를 그보다 길게 잡는다
    leaseMs: 10 * MIN,
    backoffBaseMs: MIN,
    backoffMaxMs: 10 * MIN,
    dedupeKey: () => LLM_MODELS_REFRESH_DEDUPE_KEY,
  },
  'llm.connection_test': {
    lane: 'side',
    // 유료 호출이 숨은 재시도로 반복되지 않도록 1회만 (관리자가 다시 누르면 재시도)
    maxAttempts: 1,
    leaseMs: 2 * MIN,
    backoffBaseMs: MIN,
    backoffMaxMs: 10 * MIN,
    dedupeKey: (p) => llmConnectionTestDedupeKey(p.provider),
  },
};

export function isQueueName(name: string): name is QueueName {
  return Object.hasOwn(queuePayloadSchemas, name);
}

/** 큐 이름에 맞춰 페이로드를 검증한다 (실패 시 ZodError) */
export function parsePayload<Q extends QueueName>(queue: Q, payload: unknown): QueuePayload<Q> {
  return queuePayloadSchemas[queue].parse(payload) as QueuePayload<Q>;
}

export type EnqueueJobOptions = Pick<EnqueueOptions, 'now' | 'runAfter' | 'priority'> & {
  /** 큐 기본값 대신 사용할 max_attempts */
  maxAttempts?: number;
  /** 큐 기본 dedupe 규칙 대신 사용할 키 (null 이면 중복 허용) */
  dedupeKey?: string | null;
};

/**
 * 타입 안전한 작업 등록. 페이로드를 검증하고 큐 기본값(max_attempts, dedupe_key)을 적용한다.
 * 트랜잭션 핸들을 넘기면 비즈니스 쓰기와 함께 커밋된다.
 */
export async function enqueueJob<Q extends QueueName>(
  db: DbOrTx,
  queue: Q,
  payload: QueuePayloadInput<Q>,
  options: EnqueueJobOptions,
): Promise<EnqueueResult> {
  const parsed = parsePayload(queue, payload);
  const def = queueDefinitions[queue];
  const dedupeKey = options.dedupeKey !== undefined ? options.dedupeKey : def.dedupeKey(parsed);
  return enqueue(db, queue, parsed, {
    now: options.now,
    runAfter: options.runAfter,
    priority: options.priority ?? def.priority,
    maxAttempts: options.maxAttempts ?? def.maxAttempts,
    dedupeKey,
  });
}

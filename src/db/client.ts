// Postgres 연결 풀과 Drizzle 클라이언트.
// 웹·워커가 공용으로 사용하며, 테스트는 createDb(createPool(TEST_DATABASE_URL)) 로 별도 인스턴스를 만든다.

import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { getCommonEnv } from '../core/config/env';
import * as schema from './schema';

export type Schema = typeof schema;
export type Db = NodePgDatabase<Schema>;
/** 트랜잭션 콜백에 전달되는 핸들 */
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
/** 트랜잭션 안/밖 어디서든 쓸 수 있는 실행기 (트랜잭셔널 아웃박스용) */
export type DbOrTx = Db | Tx;

export interface CreatePoolOptions {
  max?: number;
  applicationName?: string;
  /** 새 커넥션 연결 대기 상한(ms). 없으면 pg 기본값(무제한) — 마이그레이션 도구가 멈춘 접속에서 끝없이 기다리지 않도록 쓴다 */
  connectionTimeoutMillis?: number;
  /**
   * 유휴 커넥션 오류 처리기. 오류 메시지에 접속 정보가 담길 수 있으므로
   * 반드시 마스킹하는 로거로 기록한다 (예: logger.warn('db.pool_error', { err })).
   */
  onError?: (err: Error) => void;
}

export function createPool(connectionString: string, options: CreatePoolOptions = {}): pg.Pool {
  const pool = new pg.Pool({
    connectionString,
    max: options.max ?? 10,
    application_name: options.applicationName ?? 'dart-api',
    ...(options.connectionTimeoutMillis !== undefined
      ? { connectionTimeoutMillis: options.connectionTimeoutMillis }
      : {}),
    // 모든 timestamptz 는 UTC 로 저장·비교한다
    options: '-c TimeZone=UTC',
  });
  // 유휴 커넥션 오류로 프로세스가 죽지 않도록 리스너를 항상 등록한다.
  // onError 가 없으면 무시한다 (pg 가 다음 쿼리에서 새 커넥션을 만든다).
  const onError = options.onError;
  pool.on('error', (err) => {
    try {
      onError?.(err);
    } catch {
      // 오류 처리기 자체의 실패로 프로세스가 죽지 않도록 무시
    }
  });
  return pool;
}

export function createDb(pool: pg.Pool): Db {
  return drizzle({ client: pool, schema });
}

let defaultPool: pg.Pool | undefined;
let defaultDb: Db | undefined;

/**
 * DATABASE_URL 기반 기본 클라이언트 (지연 생성, 프로세스당 1개).
 * options 는 최초 생성 시에만 적용된다 (워커는 onError 로 마스킹 로거를 넘긴다).
 */
export function getDb(options: CreatePoolOptions = {}): Db {
  if (!defaultDb) {
    defaultPool = createPool(getCommonEnv().DATABASE_URL, options);
    defaultDb = createDb(defaultPool);
  }
  return defaultDb;
}

/** 기본 풀 종료 (프로세스 종료 시) */
export async function closeDb(): Promise<void> {
  const pool = defaultPool;
  defaultPool = undefined;
  defaultDb = undefined;
  if (pool) await pool.end();
}

export { schema };

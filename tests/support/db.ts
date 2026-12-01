// 통합 테스트용 DB 하네스.
// - 테스트 DB 마이그레이션은 vitest globalSetup(global-setup.ts)에서 1회 수행한다.
// - 각 테스트 전에 truncateAll() 로 모든 앱 테이블을 비운다.
import type pg from 'pg';
import { sql } from 'drizzle-orm';
import { createDb, createPool, type Db } from '@/db/client';
import { runMigrations } from '@/db/migrate';

export const DEFAULT_TEST_DATABASE_URL = 'postgres://dart:dart@localhost:54339/dart_api_test';

export function getTestDatabaseUrl(): string {
  const url = process.env.TEST_DATABASE_URL?.trim();
  return url ? url : DEFAULT_TEST_DATABASE_URL;
}

/** 운영/개발 DB 를 실수로 비우지 않도록 DB 이름이 *_test 인지 확인한다 */
export function assertTestDatabase(url: string): void {
  const dbName = new URL(url).pathname.replace(/^\//, '');
  if (!/_test$/.test(dbName)) {
    throw new Error(`테스트 DB 이름은 _test 로 끝나야 합니다 (현재: ${dbName})`);
  }
}

/** 테스트 DB 마이그레이션 (이미 적용된 것은 건너뜀) */
export async function migrateTestDatabase(url = getTestDatabaseUrl()): Promise<void> {
  assertTestDatabase(url);
  await runMigrations(url);
}

export interface TestDb {
  db: Db;
  pool: pg.Pool;
  close(): Promise<void>;
}

export function createTestDb(options: { max?: number } = {}): TestDb {
  const url = getTestDatabaseUrl();
  assertTestDatabase(url);
  const pool = createPool(url, { max: options.max ?? 10, applicationName: 'dart-api-test' });
  return { db: createDb(pool), pool, close: () => pool.end() };
}

/** public 스키마의 모든 앱 테이블을 비운다 (drizzle 마이그레이션 이력은 별도 스키마라 영향 없음) */
export async function truncateAll(db: Db): Promise<void> {
  const res = await db.execute(sql`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`);
  const tables = (res.rows as Array<{ tablename: string }>).map((r) => `"${r.tablename}"`);
  if (tables.length === 0) return;
  await db.execute(sql.raw(`TRUNCATE TABLE ${tables.join(', ')} RESTART IDENTITY CASCADE`));
}
